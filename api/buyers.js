// Buyers list (?from&to&amount&search) and one buyer's full journey (?id=).
import { json, q, authed, deny, istStart, istEnd, istToday, idKeys } from './_lib.js';

async function adNames(ids) {
  ids = [...new Set(ids.filter(Boolean))];
  const names = {};
  if (!ids.length) return names;
  const r = await q(
    `select distinct on (ad_id) campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name
     from ad_spend where ad_id = any($1) or adset_id = any($1) or campaign_id = any($1) order by ad_id, date desc`,
    [ids]
  );
  for (const x of r.rows) {
    names[x.campaign_id] = x.campaign_name;
    names[x.adset_id] = x.adset_name;
    names[x.ad_id] = x.ad_name;
  }
  return names;
}

async function journey(id) {
  const p = (await q('select * from payments where id=$1', [id])).rows[0];
  if (!p) return json({ error: 'not found' }, 404);
  // everything this person bought (same email or phone)
  const purchases = (
    await q(
      `select id, source, status, amount::float, created_at, product from payments
       where ($1::text is not null and email=$1) or ($2::text is not null and phone=$2) order by created_at`,
      [p.email, p.phone]
    )
  ).rows;
  const keys = idKeys(p.email, p.phone);
  const idRows = keys.length
    ? (await q('select key, visitor_id, source, created_at from identities where key = any($1)', [keys])).rows
    : [];
  const vids = [...new Set([...(p.visitor_ids || []), ...idRows.map((r) => r.visitor_id)])];
  const touches = vids.length
    ? (
        await q(
          `select id, visitor_id, ts, type, url, path, referrer, utm_source, utm_medium, utm_campaign, utm_term,
                  utm_content, campaign_id, adset_id, ad_id, is_paid, meta
           from touches where visitor_id = any($1) order by ts limit 500`,
          [vids]
        )
      ).rows
    : [];
  const visitors = vids.length
    ? (await q('select id, first_seen, last_seen, ua, ip from visitors where id = any($1)', [vids])).rows
    : [];
  const names = await adNames([p.est_ad_id, p.ft_ad_id, p.lt_ad_id, ...touches.flatMap((t) => [t.campaign_id, t.adset_id, t.ad_id])]);
  const consults = (await q(`select * from consults where entry_id=$1 or ($2::text is not null and phone=$2) order by batch_date`, [id, p.phone])).rows;
  delete p.raw?.notes?.vid;
  return json({ payment: p, purchases, identities: idRows, visitors, touches, names, consults });
}

export async function GET(req) {
  if (!authed(req)) return deny();
  const u = new URL(req.url);
  const id = u.searchParams.get('id');
  if (id) return journey(id);

  const from = u.searchParams.get('from') || istToday(-6);
  const to = u.searchParams.get('to') || istToday();
  const amount = u.searchParams.get('amount');
  const amt = amount && amount !== 'all' ? +amount : null;
  const search = (u.searchParams.get('search') || '').trim();
  const tier = u.searchParams.get('tier') || '';
  const rows = (
    await q(
      `select p.id, p.source, p.status, p.amount::float amount, p.created_at, p.name, p.email, p.phone, p.product,
              p.match_method, p.touch_count, p.first_seen, p.ft_ts, p.ft_campaign_id, p.ft_adset_id, p.ft_ad_id,
              p.ft_utm_campaign, p.ft_utm_content, p.lt_ts, p.lt_campaign_id, p.lt_adset_id, p.lt_ad_id,
              p.lt_utm_campaign, p.lt_utm_content, p.tier, p.est_ad_id, p.est_conf, p.est_alt,
              (select count(*)::int from payments o where o.id<>p.id and o.status='captured'
                 and ((p.email is not null and o.email=p.email) or (p.phone is not null and o.phone=p.phone))) other_purchases
       from payments p
       where p.created_at between $1 and $2 and ($3::numeric is null or p.amount=$3)
         and ($5 = '' or p.tier = $5)
         and ($4 = '' or p.email ilike '%'||$4||'%' or p.phone like '%'||$4||'%' or p.name ilike '%'||$4||'%')
       order by p.created_at desc limit 2000`,
      [istStart(from), istEnd(to), amt, search, tier]
    )
  ).rows;
  const names = await adNames(rows.flatMap((r) => [r.ft_campaign_id, r.ft_ad_id, r.lt_campaign_id, r.lt_adset_id, r.lt_ad_id, r.est_ad_id]));
  return json({ rows, names });
}
