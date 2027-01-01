import { q, idKeys, tierFor, resolveAd } from './_lib.js';
import { clickIds } from './_sources.js';

// 1:1 buyers often first bought the 51 bootcamp months earlier, so look back a year
const LOOKBACK_DAYS = 365;

// Links one payment to the visitors that share its email/phone, then records the
// first and last paid-ad touch before the payment.
export async function attributePayment(p) {
  const keys = idKeys(p.email, p.phone);
  const vids = keys.length
    ? (await q('select key, visitor_id from identities where key = any($1)', [keys])).rows
    : [];
  const vidList = [...new Set(vids.map((r) => r.visitor_id))];
  if (p.raw?.notes?.vid) vidList.push(String(p.raw.notes.vid));
  // the checkout link carried the visitor id, the Facebook click id or the ad id itself
  const click = clickIds(p.raw);
  if (click.vid) vidList.push(click.vid);
  if (click.fbclid)
    vidList.push(...(await q('select distinct visitor_id from touches where fbclid=$1', [click.fbclid])).rows.map((r) => r.visitor_id));
  const direct = click.ad_id ? await resolveAd({ ...click }) : null;

  if (!vidList.length && !direct) {
    await q(`update payments set match_method='none', visitor_ids=null, touch_count=0,
      ft_ts=null, ft_campaign_id=null, ft_adset_id=null, ft_ad_id=null, ft_utm_campaign=null, ft_utm_term=null, ft_utm_content=null,
      lt_ts=null, lt_campaign_id=null, lt_adset_id=null, lt_ad_id=null, lt_utm_campaign=null, lt_utm_term=null, lt_utm_content=null,
      first_seen=null, attributed_at=now() where id=$1`, [p.id]);
    return 'none';
  }

  const touches = (
    await q(
      `select * from touches where visitor_id = any($1)
         and ts <= $2::timestamptz + interval '15 minutes'
         and ts >= $2::timestamptz - make_interval(days => $3)
       order by ts`,
      [vidList, p.created_at, LOOKBACK_DAYS]
    )
  ).rows;
  const paid = touches.filter((t) => t.is_paid);
  if (direct && !paid.some((t) => t.ad_id === direct.ad_id)) paid.push({ ...direct, ts: p.created_at });
  const ft = paid[0] || {};
  const lt = paid[paid.length - 1] || {};
  const method = vids.some((r) => r.key.startsWith('e:')) ? 'email' : vids.length ? 'phone' : click.fbclid ? 'fbclid' : direct ? 'ad link' : 'vid';

  await q(
    `update payments set match_method=$2, visitor_ids=$3, touch_count=$4,
       ft_ts=$5, ft_campaign_id=$6, ft_adset_id=$7, ft_ad_id=$8, ft_utm_campaign=$9, ft_utm_term=$10, ft_utm_content=$11,
       lt_ts=$12, lt_campaign_id=$13, lt_adset_id=$14, lt_ad_id=$15, lt_utm_campaign=$16, lt_utm_term=$17, lt_utm_content=$18,
       first_seen=$19, attributed_at=now()
     where id=$1`,
    [
      p.id, method, [...new Set(vidList)], touches.length,
      ft.ts || null, ft.campaign_id || null, ft.adset_id || null, ft.ad_id || null,
      ft.utm_campaign || null, ft.utm_term || null, ft.utm_content || null,
      lt.ts || null, lt.campaign_id || null, lt.adset_id || null, lt.ad_id || null,
      lt.utm_campaign || null, lt.utm_term || null, lt.utm_content || null,
      touches[0]?.ts || null,
    ]
  );
  return method;
}

// Re-run attribution for payments owned by these identity keys (after a new identify).
export async function attributeByKeys(email, phone) {
  if (!email && !phone) return 0;
  const rows = (
    await q('select * from payments where ($1::text is not null and email=$1) or ($2::text is not null and phone=$2)', [
      email || null,
      phone || null,
    ])
  ).rows;
  for (const p of rows) await attributePayment(p);
  return rows.length;
}

// Payments never attributed, or still unmatched, in the last N days.
export async function attributePending(days = 60) {
  const rows = (
    await q(
      `select * from payments where created_at > now() - make_interval(days => $1)
         and (attributed_at is null or match_method='none')`,
      [days]
    )
  ).rows;
  for (const p of rows) await attributePayment(p);
  return rows.length;
}

// Razorpay is the source of truth for money. For a Razorpay-keyed row (rzp:…), status / amount / date
// come only from Razorpay (API sync, webhook or lookup); a WooCommerce order just adds buyer details and
// the ad, and stays 'unconfirmed' — excluded from every sales figure — until Razorpay confirms it.
export async function upsertPayment(p) {
  const fromRzp = p.source === 'razorpay';
  const status = !fromRzp && p.source === 'woo' ? 'unconfirmed' : p.status || 'captured';
  const saved = await q(
    `insert into payments (id, source, status, amount, currency, created_at, email, phone, name, product, method, raw, tier, rzp_confirmed)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (id) do update set
       -- a TagMango order already marked refunded stays refunded when an older CSV is uploaded
       status     = case when payments.source='tagmango' and payments.status='refunded' then payments.status
                         when excluded.rzp_confirmed or not payments.rzp_confirmed then excluded.status else payments.status end,
       amount     = case when excluded.rzp_confirmed or not payments.rzp_confirmed then excluded.amount else payments.amount end,
       created_at = case when excluded.rzp_confirmed or not payments.rzp_confirmed then excluded.created_at else payments.created_at end,
       rzp_confirmed = payments.rzp_confirmed or excluded.rzp_confirmed,
       tier=case when payments.tier='program' then 'program' else excluded.tier end,
       email=coalesce(excluded.email, payments.email), phone=coalesce(excluded.phone, payments.phone),
       -- a Woo order and its Razorpay payment share one row; keep Woo's name/product/attribution
       source=case when payments.source='woo' then 'woo' else excluded.source end,
       name=case when payments.source='woo' then coalesce(payments.name, excluded.name) else coalesce(excluded.name, payments.name) end,
       product=case when payments.source='woo' then coalesce(payments.product, excluded.product) else coalesce(excluded.product, payments.product) end,
       method=coalesce(excluded.method, payments.method),
       raw=case
         when payments.source='woo' and excluded.source='razorpay' then coalesce(payments.raw, '{}'::jsonb) || jsonb_build_object('razorpay', excluded.raw)
         when excluded.source='woo' and payments.source='razorpay' then coalesce(excluded.raw, '{}'::jsonb) || jsonb_build_object('razorpay', payments.raw)
         when excluded.source='woo' and payments.raw ? 'razorpay' then coalesce(excluded.raw, '{}'::jsonb) || jsonb_build_object('razorpay', payments.raw->'razorpay')
         -- the CSV has no ad names, so what TagMango's live message said about the order is kept
         when payments.source='tagmango' and payments.raw ? 'orderId' and not coalesce(excluded.raw, '{}'::jsonb) ? 'orderId' then coalesce(excluded.raw, '{}'::jsonb) || payments.raw
         else excluded.raw end
     returning raw`,
    [p.id, p.source, status, p.amount, p.currency || 'INR', p.created_at, p.email, p.phone,
     p.name, p.product, p.method, p.raw ? JSON.stringify(p.raw) : null, p.tier || tierFor(p.amount), fromRzp]
  );
  // payer email/phone also become an identity link between them
  await attributePayment({ ...p, raw: saved.rows[0]?.raw ?? p.raw });
}
