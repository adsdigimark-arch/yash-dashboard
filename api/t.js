// Public collector for public/t.js. Body is text/plain JSON (sendBeacon, no CORS preflight).
import { q, normEmail, normPhone, idKeys, isPaid, adParams, resolveAd } from './_lib.js';
import { attributeByKeys } from './_attribute.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};
const ok = () => new Response(null, { status: 204, headers: CORS });
const cut = (s, n = 500) => (s == null ? null : String(s).slice(0, n));

export function OPTIONS() {
  return ok();
}

export async function POST(req) {
  let b;
  try {
    const text = await req.text();
    if (text.length > 16000) return ok();
    b = JSON.parse(text);
  } catch {
    return ok();
  }
  const vid = cut(b.vid, 64);
  if (!vid || !/^[\w-]+$/.test(vid)) return ok();

  let u = null;
  try { u = new URL(b.url); } catch {}
  // Ad params come from the landing URL, or from the session copy t.js keeps
  // so that later pages on the same visit still carry them.
  const t = await resolveAd(adParams((k) => u?.searchParams.get(k), b.ad || {}));
  const email = normEmail(b.email);
  const phone = normPhone(b.phone);
  const name = cut(b.name, 120);
  const ip = cut(req.headers.get('x-forwarded-for')?.split(',')[0], 60);
  const ua = cut(req.headers.get('user-agent'), 300);

  await q(
    `insert into visitors (id, email, phone, name, fbp, fbc, ip, ua) values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (id) do update set last_seen=now(),
       email=coalesce(excluded.email, visitors.email), phone=coalesce(excluded.phone, visitors.phone),
       name=coalesce(excluded.name, visitors.name), fbp=coalesce(excluded.fbp, visitors.fbp),
       fbc=coalesce(excluded.fbc, visitors.fbc), ip=excluded.ip, ua=excluded.ua`,
    [vid, email, phone, name, cut(b.fbp, 120), cut(b.fbc, 300), ip, ua]
  );

  const type = ['pageview', 'identify', 'checkout', 'event'].includes(b.type) ? b.type : 'event';
  await q(
    `insert into touches (visitor_id, type, url, path, referrer, utm_source, utm_medium, utm_campaign, utm_term,
       utm_content, campaign_id, adset_id, ad_id, fbclid, is_paid, meta)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [vid, type, cut(b.url, 1000), cut(u?.pathname, 300), cut(b.ref, 1000), t.utm_source, t.utm_medium,
     t.utm_campaign, t.utm_term, t.utm_content, t.campaign_id, t.adset_id, t.ad_id, t.fbclid,
     isPaid(t), b.data ? JSON.stringify(b.data).slice(0, 4000) : null]
  );

  const keys = idKeys(email, phone);
  if (keys.length) {
    for (const k of keys)
      await q('insert into identities (key, visitor_id, source) values ($1,$2,$3) on conflict do nothing', [
        k, vid, cut(u?.hostname + (u?.pathname || ''), 200),
      ]);
    await attributeByKeys(email, phone);
  }
  return ok();
}
