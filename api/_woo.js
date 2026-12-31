// WooCommerce orders (growthatcoach.com). Razorpay-paid orders share the Razorpay payment id,
// so they merge with the same payment pulled from Razorpay instead of double counting.
// Woo's built-in Order Attribution meta carries the landing URL with the ad ids, which lets
// us attribute past orders even before t.js was installed.
import crypto from 'node:crypto';
import { q, normEmail, normPhone, idKeys, isPaid, adParams, resolveAd } from './_lib.js';
import { upsertPayment, attributeByKeys } from './_attribute.js';
import { fromRazorpay, fetchRazorpayPayment } from './_sources.js';

const PAID = { processing: 'captured', completed: 'captured', refunded: 'refunded' };

export function wooMeta(o) {
  return Object.fromEntries((o.meta_data || []).map((m) => [m.key, m.value]));
}

export function fromWoo(o) {
  const status = PAID[o.status];
  if (!status) return null;
  const m = wooMeta(o);
  const tid = o.transaction_id || '';
  const b = o.billing || {};
  const when = o.date_paid_gmt || o.date_created_gmt;
  return {
    id: /^pay_/.test(tid) ? `rzp:${tid}` : `woo:${o.id}`,
    source: 'woo',
    status,
    amount: +o.total || 0,
    currency: o.currency || 'INR',
    created_at: when ? new Date(when + (/[zZ+]/.test(when.slice(-6)) ? '' : 'Z')).toISOString() : new Date().toISOString(),
    email: normEmail(b.email),
    phone: normPhone(b.phone),
    name: [b.first_name, b.last_name].filter(Boolean).join(' ') || null,
    product: (o.line_items || []).map((l) => l.name).join(' + ') || null,
    method: o.payment_method_title || o.payment_method || null,
    raw: {
      woo_order: o.id, transaction_id: tid || null,
      attribution: Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith('_wc_order_attribution_'))
        .map(([k, v]) => [k.replace('_wc_order_attribution_', ''), v])),
    },
  };
}

// Turn Woo's order attribution into a landing touch for this buyer.
async function attributionTouch(o, p) {
  const a = p.raw.attribution || {};
  if (!a.source_type) return;
  let u = null;
  for (const s of [a.referrer, a.session_entry]) {
    try { const x = new URL(s); if ([...x.searchParams.keys()].some((k) => k.startsWith('utm_') || k === 'fbclid')) { u = x; break; } } catch {}
  }
  const t = await resolveAd(adParams((k) => u?.searchParams.get(k), a));
  const vid = 'woo_' + crypto.createHash('sha1').update(p.email || p.phone).digest('hex').slice(0, 16);
  const ts = new Date(new Date(p.created_at).getTime() - 60e3);
  await q(
    `insert into visitors (id, first_seen, email, phone, name, ua) values ($1,$2,$3,$4,$5,$6)
     on conflict (id) do update set email=coalesce(excluded.email, visitors.email), phone=coalesce(excluded.phone, visitors.phone),
       name=coalesce(excluded.name, visitors.name)`,
    [vid, ts, p.email, p.phone, p.name, a.user_agent ? String(a.user_agent).slice(0, 300) : null]
  );
  for (const k of idKeys(p.email, p.phone))
    await q('insert into identities (key, visitor_id, source) values ($1,$2,$3) on conflict do nothing', [k, vid, 'woocommerce']);
  const dup = await q(`select 1 from touches where visitor_id=$1 and meta->>'woo_order'=$2 limit 1`, [vid, String(o.id)]);
  if (dup.rowCount) return;
  const url = u?.href || a.session_entry || null;
  let path = null; try { path = new URL(url).pathname; } catch {}
  await q(
    `insert into touches (visitor_id, ts, type, url, path, referrer, utm_source, utm_medium, utm_campaign, utm_term,
       utm_content, campaign_id, adset_id, ad_id, fbclid, is_paid, meta)
     values ($1,$2,'pageview',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [vid, ts, url, path, a.referrer && !u ? a.referrer : null, t.utm_source, t.utm_medium, t.utm_campaign, t.utm_term,
     t.utm_content, t.campaign_id, t.adset_id, t.ad_id, t.fbclid, isPaid(t),
     JSON.stringify({ label: `WooCommerce order #${o.id} landing`, woo_order: String(o.id), source_type: a.source_type, device: a.device_type })]
  );
}

// confirm=false for bulk backfills: the Razorpay sync that runs alongside confirms those rows in bulk.
export async function ingestWooOrder(o, confirm = true) {
  const p = fromWoo(o);
  if (!p) {
    // Not paid in Woo — but the payment may still have been captured on Razorpay (Woo cancels the order
    // when the gateway callback doesn't arrive within the hold-stock window). Keep its landing-page
    // attribution so that Razorpay payment is still credited to the ad.
    const b = o.billing || {};
    const email = normEmail(b.email), phone = normPhone(b.phone);
    const attribution = fromWoo({ ...o, status: 'processing' })?.raw?.attribution;
    if ((email || phone) && attribution?.source_type) {
      const when = o.date_created_gmt;
      await attributionTouch(o, { email, phone, name: [b.first_name, b.last_name].filter(Boolean).join(' ') || null,
        created_at: when ? new Date(when + 'Z').toISOString() : new Date().toISOString(), raw: { attribution } });
      await attributeByKeys(email, phone);
    }
    // money status comes from Razorpay, not from the Woo order status
    return null;
  }
  if (!p.email && !p.phone) return null;
  await attributionTouch(o, p);
  await upsertPayment(p); // attributes after the touch exists
  // confirm with Razorpay right away (the row stays 'unconfirmed' until Razorpay says captured)
  const e = confirm ? await fetchRazorpayPayment(o.transaction_id).catch(() => null) : null;
  if (e && (e.status === 'captured' || e.status === 'refunded')) await upsertPayment(fromRazorpay(e));
  return p.id;
}
