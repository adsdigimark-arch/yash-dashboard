// CSV import from the dashboard (parsed in the browser, sent as JSON rows).
// kind=payments: TagMango / other gateway exports.  kind=leads: Zoom registrations,
// lead lists etc. — they become 'event' touches so they show in each buyer's journey.
import crypto from 'node:crypto';
import { json, q, kvSet, authed, deny, normEmail, normPhone, idKeys, isPaid } from './_lib.js';
import { fromGeneric } from './_sources.js';
import { upsertPayment, attributeByKeys } from './_attribute.js';
import { ingestWooOrder } from './_woo.js';
import { parseCreative, saveCreative } from './_creative.js';
import { saveConsults } from './_consults.js';
import { saveInsight } from './sync.js';

const num = (v) => (v == null || v === '' ? null : +String(v).replace(/[^\d.]/g, '') || 0);

const pickCol = (row, re) => {
  for (const [k, v] of Object.entries(row)) if (re.test(k) && v) return String(v).trim();
  return null;
};

export async function POST(req) {
  // ADS_INGEST_KEY belongs to the daily ads update and can only write Meta spend, nothing else
  const ok = authed(req), adsKey = process.env.ADS_INGEST_KEY;
  const adsOnly = !ok && !!adsKey && req.headers.get('x-ads-key') === adsKey;
  if (!ok && !adsOnly) return deny();
  const { kind, source, label, rows, tier: tierIn, carry, account } = await req.json();
  if (adsOnly && kind !== 'meta_insights') return deny();
  if (!Array.isArray(rows) || rows.length > 20000) return json({ error: 'rows missing or too many' }, 400);
  let saved = 0, skipped = 0;

  if (kind === 'meta_insights') {
    // rows exactly as Meta's insights API returns them (level=ad, one row per day)
    if (!/^act_\d+$/.test(account || '')) return json({ error: 'account must look like act_123' }, 400);
    for (const r of rows) {
      if (!r.ad_id || !/^\d{4}-\d{2}-\d{2}$/.test(r.date_start || '') || r.date_stop !== r.date_start) { skipped++; continue; }
      await saveInsight(account, r); saved++;
    }
    if (saved) await kvSet('last_ads_pull', { at: new Date().toISOString(), rows: saved });
    return json({ saved, skipped });
  }

  if (kind === 'payments') {
    // tier=program: every row is a 1:1 payment (full or instalment); label overrides the product name
    const tier = ['frontend', 'backend', 'program'].includes(tierIn) ? tierIn : null;
    for (const r of rows) {
      const p = fromGeneric(r, source === 'tagmango' ? 'tagmango' : 'import');
      if (!p.amount || (!p.email && !p.phone)) { skipped++; continue; }
      if (/fail|pending|cancel|abandon/i.test(pickCol(r, /status/i) || '')) { skipped++; continue; }
      if (tier) p.tier = tier;
      if (label) p.product = String(label).slice(0, 120);
      await upsertPayment(p);
      saved++;
    }
    return json({ saved, skipped });
  }

  if (kind === 'leads') {
    const tag = String(label || source || 'import').slice(0, 120);
    for (const r of rows) {
      const email = normEmail(pickCol(r, /mail/i));
      const phone = normPhone(pickCol(r, /phone|mobile|whatsapp|contact/i));
      if (!email && !phone) { skipped++; continue; }
      const vid = 'imp_' + crypto.createHash('sha1').update(email || phone).digest('hex').slice(0, 16);
      const when = pickCol(r, /registration_?time|created|date|time|joined/i);
      const d = when ? new Date(when) : new Date();
      const ts = isNaN(d) ? new Date() : d;
      const name = pickCol(r, /^(full_?)?name$|first_?name|user_?name/i);
      const t = {
        utm_source: pickCol(r, /utm_source/i), utm_medium: pickCol(r, /utm_medium/i),
        utm_campaign: pickCol(r, /utm_campaign/i), utm_term: pickCol(r, /utm_term/i),
        utm_content: pickCol(r, /utm_content/i), ad_id: pickCol(r, /^ad_id$/i),
      };
      await q(
        `insert into visitors (id, first_seen, email, phone, name) values ($1,$2,$3,$4,$5)
         on conflict (id) do update set email=coalesce(excluded.email, visitors.email),
           phone=coalesce(excluded.phone, visitors.phone), name=coalesce(excluded.name, visitors.name)`,
        [vid, ts, email, phone, name]
      );
      // one event per (visitor, label) so re-importing the same file doesn't duplicate
      const dup = await q(`select 1 from touches where visitor_id=$1 and type='event' and meta->>'label'=$2 limit 1`, [vid, tag]);
      if (!dup.rowCount)
        await q(
          `insert into touches (visitor_id, ts, type, utm_source, utm_medium, utm_campaign, utm_term, utm_content, ad_id, is_paid, meta)
           values ($1,$2,'event',$3,$4,$5,$6,$7,$8,$9,$10)`,
          [vid, ts, t.utm_source, t.utm_medium, t.utm_campaign, t.utm_term, t.utm_content, t.ad_id, isPaid(t),
           JSON.stringify({ label: tag, name })]
        );
      for (const k of idKeys(email, phone))
        await q('insert into identities (key, visitor_id, source) values ($1,$2,$3) on conflict do nothing', [k, vid, tag]);
      await attributeByKeys(email, phone);
      saved++;
    }
    return json({ saved, skipped });
  }
  // the 1:1 consultation sheet (batch dates sit on the first row of each batch, so `carry` continues between chunks)
  if (kind === 'consults') return json(await saveConsults(rows, carry));

  // estimated ad per old order: [{id, ad_id, conf, p, alt}]
  if (kind === 'estimates') {
    for (const r of rows) {
      const x = await q('update payments set est_ad_id=$2, est_conf=$3, est_p=$4, est_alt=$5 where id=$1',
        [r.id, r.ad_id || null, r.conf || null, r.p ?? null, r.alt || null]);
      x.rowCount ? saved++ : skipped++;
    }
    return json({ saved, skipped });
  }

  if (kind === 'creatives') {
    // [{ad_id, creative}] — raw Graph creative objects (pushed from a Meta pull)
    for (const r of rows) {
      if (!r.ad_id || !r.creative) { skipped++; continue; }
      await saveCreative(String(r.ad_id), parseCreative(r.creative));
      if (/^\d+_\d+$/.test(r.post_id || '')) await q('update ad_creatives set post_id=$2 where ad_id=$1', [String(r.ad_id), r.post_id]);
      saved++;
    }
    return json({ saved, skipped });
  }

  if (kind === 'woo') {
    // raw WooCommerce REST order objects (backfill)
    for (const o of rows) (await ingestWooOrder(o, false)) ? saved++ : skipped++;
    return json({ saved, skipped });
  }

  if (kind === 'spend') {
    // our normalized rows, or an Ads Manager export (Day / Ad ID / Amount spent (INR) ...)
    for (const r of rows) {
      const g = (re) => pickCol(r, re);
      const ad_id = r.ad_id || g(/^ad_id$/i);
      const date = r.date || g(/^(day|date|reporting_starts)$/i);
      if (!ad_id || !date) { skipped++; continue; }
      await q(
        `insert into ad_spend (date, account_id, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
           spend, impressions, clicks, meta_purchases, meta_value, outbound_clicks, lpv)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         on conflict (date, ad_id) do update set campaign_name=excluded.campaign_name, adset_name=excluded.adset_name,
           ad_name=excluded.ad_name, spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks,
           meta_purchases=excluded.meta_purchases, meta_value=excluded.meta_value,
           outbound_clicks=coalesce(excluded.outbound_clicks, ad_spend.outbound_clicks), lpv=coalesce(excluded.lpv, ad_spend.lpv)`,
        [date, r.account_id || g(/account_id/i) || 'import', r.campaign_id || g(/^campaign_id$/i), r.campaign_name || g(/^campaign_name$/i),
         r.adset_id || g(/^ad_set_id$|^adset_id$/i), r.adset_name || g(/^ad_set_name$|^adset_name$/i), ad_id,
         r.ad_name || g(/^ad_name$/i), +(r.spend ?? g(/amount_spent|^spend$/i)) || 0, +(r.impressions ?? g(/^impressions$/i)) || 0,
         +(r.clicks ?? g(/link_clicks|^clicks$/i)) || 0, +(r.meta_purchases ?? g(/^purchases$|^results$/i)) || 0,
         +(r.meta_value ?? g(/purchases_conversion_value/i)) || 0,
         num(r.outbound_clicks ?? g(/outbound_clicks/i)), num(r.lpv ?? g(/landing_page_views/i))]
      );
      saved++;
    }
    return json({ saved, skipped });
  }
  return json({ error: 'kind must be payments, leads, consults, estimates, creatives, woo or spend' }, 400);
}
