// Pulls Razorpay payments + Meta ad insights, then re-runs attribution.
// Called daily by netlify/functions/daily-sync.mjs, and by the dashboard's "Sync now" / auto-sync.
import { json, q, authed, deny, istToday, kvSet, kvGet, resolveAd, isPaid, TIERS } from './_lib.js';
import { fromRazorpay } from './_sources.js';
import { upsertPayment, attributePending, attributePayment } from './_attribute.js';
import { ingestWooOrder } from './_woo.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export async function syncRazorpay(days, untilDays = 0) {
  const id = process.env.RAZORPAY_KEY_ID, secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret) return { skipped: 'RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set' };
  const auth = 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64');
  const from = Math.floor(Date.now() / 1000) - days * 86400;
  const to = untilDays ? `&to=${Math.floor(Date.now() / 1000) - untilDays * 86400}` : '';
  let skip = 0, saved = 0, seen = 0;
  for (;;) {
    const r = await fetch(`https://api.razorpay.com/v1/payments?from=${from}${to}&count=100&skip=${skip}`, {
      headers: { authorization: auth },
    });
    if (!r.ok) return { error: `razorpay ${r.status}: ${(await r.text()).slice(0, 200)}`, saved };
    const items = (await r.json()).items || [];
    seen += items.length;
    for (const e of items) {
      if (e.status !== 'captured' && e.status !== 'refunded') continue;
      await upsertPayment(fromRazorpay(e));
      saved++;
    }
    if (items.length < 100) break;
    skip += 100;
  }
  return { seen, saved };
}

// WooCommerce REST (read-only key): orders modified in the window.
export async function syncWoo(days, untilDays = 0) {
  const base = process.env.WOO_URL, ck = process.env.WOO_CK, cs = process.env.WOO_CS;
  if (!base || !ck || !cs) return { skipped: 'WOO_URL / WOO_CK / WOO_CS not set' };
  const auth = 'Basic ' + Buffer.from(`${ck}:${cs}`).toString('base64');
  const after = new Date(Date.now() - days * 86400e3).toISOString();
  const before = untilDays ? `&before=${new Date(Date.now() - untilDays * 86400e3).toISOString()}` : '';
  let page = 1, saved = 0, seen = 0;
  for (;;) {
    const r = await fetch(`${base}/wp-json/wc/v3/orders?${untilDays ? 'after' : 'modified_after'}=${after}${before}&per_page=100&page=${page}&orderby=id&order=asc`, {
      headers: { authorization: auth, 'user-agent': 'ad-sales-tracker' },
    });
    if (!r.ok) return { error: `woo ${r.status}: ${(await r.text()).slice(0, 200)}`, saved };
    const orders = await r.json();
    seen += orders.length;
    for (const o of orders) if (await ingestWooOrder(o, false)) saved++;
    if (orders.length < 100) break;
    page++;
  }
  return { seen, saved };
}

function actionCount(list, type) {
  return +((list || []).find((a) => a.action_type === type)?.value || 0);
}

function purchases(list) {
  const m = Object.fromEntries((list || []).map((a) => [a.action_type, +a.value]));
  return m.omni_purchase ?? m.purchase ?? m['offsite_conversion.fb_pixel_purchase'] ?? 0;
}

// One row of Meta's insights (one ad, one day). Also used by the daily ads update that posts to /api/import.
export async function saveInsight(acct, d) {
  await q(
    `insert into ad_spend (date, account_id, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
       spend, impressions, clicks, meta_purchases, meta_value, outbound_clicks, lpv)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     on conflict (date, ad_id) do update set campaign_name=excluded.campaign_name, adset_name=excluded.adset_name,
       ad_name=excluded.ad_name, spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks,
       meta_purchases=excluded.meta_purchases, meta_value=excluded.meta_value,
       outbound_clicks=excluded.outbound_clicks, lpv=excluded.lpv`,
    [d.date_start, acct, d.campaign_id, d.campaign_name, d.adset_id, d.adset_name, d.ad_id, d.ad_name,
     +d.spend || 0, +d.impressions || 0, +d.inline_link_clicks || 0, purchases(d.actions), purchases(d.action_values),
     actionCount(d.outbound_clicks, 'outbound_click'), actionCount(d.actions, 'landing_page_view')]
  );
}

export async function syncMeta(days) {
  const token = process.env.META_ACCESS_TOKEN;
  const accounts = (process.env.META_AD_ACCOUNTS || 'act_633132499457726').split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || !accounts.length) return { skipped: 'META_ACCESS_TOKEN / META_AD_ACCOUNTS not set' };
  const since = istToday(-(days - 1)), until = istToday();
  const out = {};
  for (const acct of accounts) {
    let url = `${GRAPH}/${acct}/insights?` + new URLSearchParams({
      level: 'ad',
      time_increment: '1',
      time_range: JSON.stringify({ since, until }),
      fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,inline_link_clicks,outbound_clicks,actions,action_values',
      limit: '500',
      access_token: token,
    });
    let rows = 0;
    while (url) {
      const r = await fetch(url);
      const j = await r.json();
      if (j.error) { out[acct] = { error: j.error.message, rows }; break; }
      for (const d of j.data || []) {
        await saveInsight(acct, d);
        rows++;
      }
      url = j.paging?.next || null;
    }
    out[acct] ??= { rows };
  }
  return out;
}

// Maintenance: ?only=fixtouches re-resolves paid touches missing ids (after matching rules improve);
// ?only=reattr&days=&until= re-runs attribution for every payment in that window.
async function maintenance(u) {
  const only = u.searchParams.get('only');
  const started = Date.now();
  if (only === 'fixtouches') {
    const rows = (await q(`select * from touches where ad_id is null and (utm_campaign is not null or utm_content is not null)
      and id > $2 order by id limit $1`, [+u.searchParams.get('limit') || 3000, +u.searchParams.get('after') || 0])).rows;
    let fixed = 0;
    for (const t of rows) {
      const r = await resolveAd({ ...t });
      if (r.ad_id || r.campaign_id !== t.campaign_id || r.utm_campaign !== t.utm_campaign) {
        await q(`update touches set campaign_id=$2, adset_id=$3, ad_id=$4, utm_campaign=$5, utm_term=$6, utm_content=$7, is_paid=$8 where id=$1`,
          [t.id, r.campaign_id, r.adset_id, r.ad_id, r.utm_campaign, r.utm_term, r.utm_content, isPaid(r)]);
        if (r.ad_id) fixed++;
      }
    }
    return json({ scanned: rows.length, fixed, last_id: rows.at(-1)?.id || null, ms: Date.now() - started });
  }
  if (only === 'retier') {
    // recompute tiers after changing TIER_* env; keeps imports that were forced to 'program' below the threshold
    const r = await q(
      `update payments set tier = case when amount >= $1 then 'program' when amount >= $2 then 'backend'
         when cardinality($3::numeric[]) = 0 or round(amount, 2) = any($3::numeric[]) then 'frontend' else 'other' end
       where not (coalesce(tier, '') = 'program' and amount < $1)`,
      [TIERS.programMin, TIERS.backendMin, TIERS.feAmounts]);
    return json({ retiered: r.rowCount, config: TIERS, ms: Date.now() - started });
  }
  const days = +u.searchParams.get('days') || 30, until = +u.searchParams.get('until') || 0;
  const rows = (await q(`select * from payments where created_at > now() - make_interval(days => $1)
    and created_at <= now() - make_interval(days => $2)`, [days, until])).rows;
  for (const p of rows) await attributePayment(p);
  return json({ reattributed: rows.length, ms: Date.now() - started });
}

async function run(req) {
  if (!authed(req)) return deny();
  const u = new URL(req.url);
  if (['fixtouches', 'reattr', 'retier'].includes(u.searchParams.get('only'))) return maintenance(u);
  const days = Math.min(400, Math.max(1, +u.searchParams.get('days') || 3));
  // ?only=woo|razorpay|meta runs one source (used for long backfills that would time out together)
  const only = u.searchParams.get('only');
  const want = (s) => !only || only === s;
  // auto-sync from the dashboard is skipped if a sync ran in the last 20 minutes
  if (u.searchParams.get('auto')) {
    const last = await kvGet('last_sync');
    if (last && Date.now() - new Date(last.at).getTime() < 20 * 60e3) return json({ skipped: 'recent', last });
  }
  const started = Date.now();
  const razorpay = want('razorpay') ? await syncRazorpay(days, +u.searchParams.get('until') || 0).catch((e) => ({ error: e.message })) : { skipped: 'only=' + only };
  const woo = want('woo') ? await syncWoo(days, +u.searchParams.get('until') || 0).catch((e) => ({ error: e.message })) : { skipped: 'only=' + only };
  const meta = want('meta') ? await syncMeta(only === 'meta' ? days : Math.min(days, 90)).catch((e) => ({ error: e.message })) : { skipped: 'only=' + only };
  const reattributed = await attributePending(Math.max(60, days));
  const result = { at: new Date().toISOString(), days, razorpay, woo, meta, reattributed, ms: Date.now() - started };
  if (!only) await kvSet('last_sync', result);
  return json(result);
}
export const GET = run;
export const POST = run;
