import pg from 'pg';
import crypto from 'node:crypto';

let pool;
export function db() {
  // Netlify sets NETLIFY_DB_URL itself; DATABASE_URL is for local tests or another Postgres.
  const url = process.env.DATABASE_URL || process.env.NETLIFY_DB_URL || '';
  pool ??= new pg.Pool({
    connectionString: url.replace(/sslmode=(prefer|require|verify-ca)\b/, 'sslmode=verify-full'),
    ssl: !/@(localhost|127\.0\.0\.1)[:/]/.test(url),
    max: 3,
  });
  return pool;
}
export const q = (text, params) => db().query(text, params);

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

// Dashboard auth: x-pass header, compared as sha256 with DASH_PASS_HASH.
// The daily sync carries "Authorization: Bearer $CRON_SECRET".
export function authed(req) {
  const cron = process.env.CRON_SECRET;
  if (cron && req.headers.get('authorization') === `Bearer ${cron}`) return true;
  const pass = req.headers.get('x-pass') || '';
  const h = crypto.createHash('sha256').update(pass).digest('hex');
  return !!process.env.DASH_PASS_HASH && h === process.env.DASH_PASS_HASH;
}
export const deny = () => json({ error: 'unauthorized' }, 401);

export function normEmail(e) {
  e = String(e || '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null;
}
export function normPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}
export const idKeys = (email, phone) =>
  [email && `e:${email}`, phone && `p:${phone}`].filter(Boolean);

// 'YYYY-MM-DD' IST day boundaries -> timestamptz strings
export const istStart = (d) => `${d}T00:00:00+05:30`;
export const istEnd = (d) => `${d}T23:59:59.999+05:30`;
export function istToday(offsetDays = 0) {
  const t = new Date(Date.now() + 5.5 * 3600e3 + offsetDays * 86400e3);
  return t.toISOString().slice(0, 10);
}

// Paid-social detection for a touch
export function isPaid(t) {
  const src = (t.utm_source || '').toLowerCase();
  return !!(t.ad_id || t.fbclid || /^(fb|facebook|ig|instagram|meta)/.test(src) || t.utm_medium === 'paid');
}

// Ad fields from a landing URL's query string. Growthat ads use utm_id / utm_creative = ad id
// and utm_adset = ad set id; our own template uses campaign_id / adset_id / ad_id.
// Ads may carry "fbclid={{fbclid}}", which Meta does not fill in, followed by the real fbclid: take the last usable value.
export const usable = (x) => (x && !/[{}]/.test(x) ? String(x) : null);
export const lastParam = (u) => (k) => u?.searchParams.getAll(k).filter(usable).at(-1) || null;
export function adParams(get, fallback = {}) {
  const v = (...keys) => {
    for (const k of keys) { const x = usable(get(k)) || usable(fallback[k]); if (x) return String(x).slice(0, 300); }
    return null;
  };
  return {
    utm_source: v('utm_source'), utm_medium: v('utm_medium'), utm_campaign: v('utm_campaign'),
    utm_term: v('utm_term'), utm_content: v('utm_content'),
    campaign_id: v('campaign_id'), adset_id: v('adset_id', 'utm_adset'), ad_id: v('ad_id', 'utm_adid', 'utm_creative'),
    utm_id: v('utm_id'), fbclid: v('fbclid'),
  };
}

// Fill campaign/adset/ad ids from ad_spend: utm_id may be an ad or a campaign id.
export async function resolveAd(t) {
  const num = (x) => (x && /^\d{6,}$/.test(x) ? x : null);
  if (t.utm_id && !t.ad_id && !t.campaign_id) {
    const r = await q(
      `select (select 1 from ad_spend where ad_id=$1 limit 1) is_ad, (select 1 from ad_spend where campaign_id=$1 limit 1) is_camp`,
      [t.utm_id]
    );
    if (r.rows[0].is_camp) t.campaign_id = t.utm_id;
    else if (num(t.utm_id)) t.ad_id = t.utm_id; // Growthat convention: utm_id={{ad.id}}
  }
  if (t.ad_id && (!t.adset_id || !t.campaign_id)) {
    const r = await q('select campaign_id, adset_id from ad_spend where ad_id=$1 limit 1', [t.ad_id]);
    if (r.rows[0]) { t.adset_id ||= r.rows[0].adset_id; t.campaign_id ||= r.rows[0].campaign_id; }
  }
  if (t.adset_id && !t.campaign_id) {
    const r = await q('select campaign_id from ad_spend where adset_id=$1 limit 1', [t.adset_id]);
    if (r.rows[0]) t.campaign_id = r.rows[0].campaign_id;
  }
  if (!t.ad_id) await resolveByNames(t);
  return t;
}

// Links that carry names (or ids) in utm_campaign / utm_term / utm_content instead of id params.
// Names arrive mangled: Woo keeps "+" for spaces, some links stay URL-encoded (%7C, %E2%80%93) and a
// literal "+" in a name ("GPT + LinkedIn") is lost. So names are compared on letters and digits only.
const decode = (s) => {
  if (!s) return s;
  let x = String(s).replace(/\+/g, ' ');
  try { x = decodeURIComponent(x.replace(/%(?![0-9a-f]{2})/gi, '%25')); } catch {}
  return x.replace(/\s+/g, ' ').trim();
};
const canon = (s) => (s ? decode(s).toLowerCase().replace(/[^a-z0-9]/g, '') : null);
const CANON = (col) => `lower(regexp_replace(${col}, '[^a-zA-Z0-9]', '', 'g'))`;
async function resolveByNames(t) {
  for (const k of ['utm_campaign', 'utm_term', 'utm_content']) if (t[k]) t[k] = decode(t[k]);
  const isNum = (x) => /^\d{6,}$/.test(x || '');
  const c = t.utm_campaign, s = t.utm_term, a = t.utm_content;
  if (!t.campaign_id && c) {
    const r = await q(
      `select campaign_id from ad_spend where ${isNum(c) ? 'campaign_id=$1' : CANON('campaign_name') + '=$1'} order by date desc limit 1`,
      [isNum(c) ? c : canon(c)]);
    if (r.rows[0]) t.campaign_id = r.rows[0].campaign_id;
  }
  if (!t.adset_id && s) {
    const r = await q(
      `select adset_id, campaign_id from ad_spend where ${isNum(s) ? 'adset_id=$1' : CANON('adset_name') + '=$1'}
         and ($2::text is null or campaign_id=$2) order by date desc limit 1`, [isNum(s) ? s : canon(s), t.campaign_id || null]);
    if (r.rows[0]) { t.adset_id = r.rows[0].adset_id; t.campaign_id ||= r.rows[0].campaign_id; }
  }
  if (!t.ad_id && a) {
    const r = await q(
      `select ad_id, adset_id, campaign_id from ad_spend where ${isNum(a) ? 'ad_id=$1' : CANON('ad_name') + '=$1'}
         and ($2::text is null or adset_id=$2) and ($3::text is null or campaign_id=$3) order by date desc limit 1`,
      [isNum(a) ? a : canon(a), t.adset_id || null, t.campaign_id || null]);
    if (r.rows[0]) { t.ad_id = r.rows[0].ad_id; t.adset_id ||= r.rows[0].adset_id; t.campaign_id ||= r.rows[0].campaign_id; }
  }
}

// Funnel steps by amount paid (an import or webhook can force a step, e.g. for 1:1 instalments):
//   frontend = the 51 bootcamp   backend = the 999 offer   program = the 1:1 programme
//   TIER_FRONTEND_AMOUNTS="51,47" exact prices; empty = every amount below TIER_BACKEND_MIN
export const TIERS = {
  feAmounts: (process.env.TIER_FRONTEND_AMOUNTS || '51,47').split(',').map((x) => +x.trim()).filter((x) => x > 0),
  backendMin: +process.env.TIER_BACKEND_MIN || 900,
  programMin: +process.env.TIER_PROGRAM_MIN || 2000,
  labels: Object.fromEntries(['frontend', 'backend', 'program'].map((k, i) =>
    [k, (process.env.TIER_LABELS || '').split('|')[i]?.trim() || ['₹51 bootcamp', '₹999 offer', '1:1 program'][i]])),
};
export function tierFor(amount) {
  const a = Math.round(+amount * 100) / 100;
  if (a >= TIERS.programMin) return 'program';
  if (a >= TIERS.backendMin) return 'backend';
  if (!TIERS.feAmounts.length || TIERS.feAmounts.includes(a)) return 'frontend';
  return 'other';
}

export const LEAD_LABEL = 'TagMango lead'; // imported people without a payment

export async function kvGet(k) {
  const r = await q('select v from kv where k=$1', [k]);
  return r.rows[0]?.v ?? null;
}
export async function kvSet(k, v) {
  await q(
    'insert into kv(k,v,updated_at) values($1,$2,now()) on conflict(k) do update set v=excluded.v, updated_at=now()',
    [k, JSON.stringify(v)]
  );
}
