// Ad creative for the popup: GET ?ad_id=  → media + copy (+ spend/sales summary)
//                             GET ?ad_id=&dl=<media index> → the file itself, as a download
import { json, q, authed, deny } from './_lib.js';
import { refreshCreative } from './_creative.js';

const STALE_MS = 12 * 3600e3;
const MEDIA_HOST = /(^|\.)(fbcdn\.net|facebook\.com|cdninstagram\.com)$/;

async function load(ad_id) {
  let row = (await q('select * from ad_creatives where ad_id=$1', [ad_id])).rows[0];
  const needsVideo = row?.media?.some((m) => m.type === 'video' && !m.source);
  if (process.env.META_ACCESS_TOKEN && (!row || Date.now() - new Date(row.fetched_at) > STALE_MS || needsVideo)) {
    if (await refreshCreative(ad_id).catch(() => null))
      row = (await q('select * from ad_creatives where ad_id=$1', [ad_id])).rows[0];
  }
  return row;
}

export async function GET(req) {
  if (!authed(req)) return deny();
  const u = new URL(req.url);
  const ad_id = u.searchParams.get('ad_id');
  if (!/^\d{6,}$/.test(ad_id || '')) return json({ error: 'ad_id required' }, 400);
  const row = await load(ad_id);

  const dl = u.searchParams.get('dl');
  if (dl != null) {
    const m = row?.media?.[+dl];
    const src = m && (m.type === 'video' ? m.source : m.url);
    if (!src) return json({ error: 'no downloadable file for this media' }, 404);
    let host = '';
    try { host = new URL(src).hostname; } catch {}
    if (!MEDIA_HOST.test(host)) return json({ error: 'unexpected media host' }, 400);
    const up = await fetch(src);
    if (!up.ok) return json({ error: `Meta returned ${up.status}; the link may have expired` }, 502);
    const type = up.headers.get('content-type') || (m.type === 'video' ? 'video/mp4' : 'image/jpeg');
    const ext = type.includes('mp4') ? 'mp4' : type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
    return new Response(up.body, {
      headers: {
        'content-type': type,
        'content-disposition': `attachment; filename="ad_${ad_id}_${+dl + 1}.${ext}"`,
        'cache-control': 'no-store',
      },
    });
  }

  const stats = (
    await q(
      `select max(campaign_name) campaign_name, max(adset_name) adset_name, max(ad_name) ad_name, max(account_id) account_id,
              sum(spend)::float spend, sum(impressions)::float impressions, sum(clicks)::float clicks,
              sum(meta_purchases)::float meta_purchases, min(date) first_day, max(date) last_day
       from ad_spend where ad_id=$1`,
      [ad_id]
    )
  ).rows[0];
  const sales = (
    await q(
      `select amount::float amount, coalesce(tier,'other') tier, count(*)::int n from payments
       where status='captured' and (lt_ad_id=$1 or ft_ad_id=$1 or (lt_ts is null and est_ad_id=$1 and est_conf in ('high','medium'))) group by 1,2 order by 3 desc`,
      [ad_id]
    )
  ).rows;
  return json({ ad_id, creative: row || null, stats, sales, canRefresh: !!process.env.META_ACCESS_TOKEN });
}
