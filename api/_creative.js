// Ad creative media for the dashboard popup.
import { q } from './_lib.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
export const CREATIVE_FIELDS =
  'creative.thumbnail_width(720).thumbnail_height(720){id,thumbnail_url,image_url,video_id,body,title,object_story_spec,asset_feed_spec,call_to_action_type}';

// Normalize a Graph `creative` object into media + copy.
export function parseCreative(c = {}) {
  const oss = c.object_story_spec || {};
  const ld = oss.link_data || {}, vd = oss.video_data || {}, pd = oss.photo_data || {};
  const afs = c.asset_feed_spec || {};
  const media = [];
  const add = (m) => { if ((m.url || m.video_id) && !media.some((x) => (x.video_id && x.video_id === m.video_id) || (x.url && x.url === m.url))) media.push(m); };

  if (c.video_id || vd.video_id) add({ type: 'video', video_id: c.video_id || vd.video_id, thumb: vd.image_url || c.thumbnail_url });
  for (const ch of ld.child_attachments || [])
    ch.video_id ? add({ type: 'video', video_id: ch.video_id, thumb: ch.picture }) : add({ type: 'image', url: ch.picture });
  for (const v of afs.videos || []) add({ type: 'video', video_id: v.video_id, thumb: v.thumbnail_url });
  for (const im of afs.images || []) if (im.url) add({ type: 'image', url: im.url });
  if (!media.length) add({ type: 'image', url: c.image_url || ld.picture || pd.url || c.thumbnail_url });

  const kind = afs.videos || afs.images ? 'dynamic' : ld.child_attachments ? 'carousel' : media[0]?.type || 'image';
  return {
    creative_id: c.id || null,
    kind,
    media,
    page_id: oss.page_id || null,
    body: c.body || ld.message || vd.message || pd.caption || afs.bodies?.[0]?.text || null,
    title: c.title || ld.name || vd.title || afs.titles?.[0]?.text || null,
    link: ld.link || vd.call_to_action?.value?.link || afs.link_urls?.[0]?.website_url || null,
    cta: c.call_to_action_type || ld.call_to_action?.type || vd.call_to_action?.type || afs.call_to_action_types?.[0] || null,
  };
}

export async function saveCreative(ad_id, p) {
  await q(
    `insert into ad_creatives (ad_id, creative_id, kind, media, page_id, body, title, link, cta, fetched_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     on conflict (ad_id) do update set creative_id=excluded.creative_id, kind=excluded.kind, media=excluded.media,
       page_id=excluded.page_id, body=excluded.body, title=excluded.title, link=excluded.link, cta=excluded.cta, fetched_at=now()`,
    [ad_id, p.creative_id, p.kind, JSON.stringify(p.media), p.page_id, p.body, p.title, p.link, p.cta]
  );
}

// Fresh fetch from Meta (needs META_ACCESS_TOKEN; video `source` needs the page assigned to that token).
export async function refreshCreative(ad_id) {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) return null;
  const r = await fetch(`${GRAPH}/${ad_id}?fields=${encodeURIComponent(CREATIVE_FIELDS)}&access_token=${token}`);
  const j = await r.json();
  if (j.error || !j.creative) return null;
  const p = parseCreative(j.creative);
  for (const m of p.media.filter((m) => m.type === 'video')) {
    const v = await (await fetch(`${GRAPH}/${m.video_id}?fields=source,picture,length&access_token=${token}`)).json();
    if (!v.error) { m.source = v.source || null; m.thumb = m.thumb || v.picture; m.length = v.length; delete m.error; continue; }
    m.error = `${v.error.code}: ${v.error.message}`.slice(0, 300); // shown in the popup so access problems are visible
    // Fallback that needs only ads_read: the ad account's own video library (videos uploaded in Ads Manager).
    const acct = (await q('select account_id from ad_spend where ad_id=$1 limit 1', [ad_id])).rows[0]?.account_id;
    if (acct) {
      const filter = encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: [m.video_id] }]));
      const lib = await (await fetch(`${GRAPH}/${acct}/advideos?fields=id,source,picture,length&filtering=${filter}&access_token=${token}`)).json();
      const hit = (lib.data || []).find((x) => x.id === m.video_id);
      if (hit?.source) { m.source = hit.source; m.thumb = m.thumb || hit.picture; m.length = hit.length; delete m.error; }
      else if (lib.error) m.error += ` | ad library: ${lib.error.code}: ${lib.error.message}`.slice(0, 200);
      else m.error += ' | not in the ad account video library';
    }
  }
  await saveCreative(ad_id, p);
  return p;
}
