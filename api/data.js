// Everything the Overview / Ads / Leads tabs need for a date range. The browser does the adding up (public/funnel.js).
//   entries  51 payments, by payment date          consults  999 buyers from the 1:1 sheet, by batch date
//   buys     999 / 1:1 payments, by payment date   spend     Meta spend per ad per month
// Each person carries an exact ad (ft_/lt_, from tracking) or an estimated one (est_), never mixed.
import { json, q, authed, deny, istStart, istEnd, istToday, kvGet, TIERS, LEAD_LABEL } from './_lib.js';
import { groupName } from './_groups.js';

const EST = `est_ad_id, est_conf, est_alt`;

export async function GET(req) {
  if (!authed(req)) return deny();
  const u = new URL(req.url);
  const day = (k, d) => (/^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get(k) || '') ? u.searchParams.get(k) : d);
  const from = day('from', istToday().slice(0, 4) + '-01-01'), to = day('to', istToday());
  const m = u.searchParams.get('model') === 'first' ? 'ft' : 'lt';
  const AD = (t) => `case when ${t}.${m}_ts is not null then coalesce(${t}.${m}_ad_id, '?') end ad, ${t}.est_ad_id est, ${t}.est_conf conf, ${t}.est_alt alt`;
  const range = [istStart(from), istEnd(to)];

  const [entries, consults, buys, spend, ads, lastSync, bounds, unpaid] = await Promise.all([
    q(`select p.id, p.created_at t, p.name n, p.phone p, p.email e, p.amount::float a, ${AD('p')} from payments p
       where p.status='captured' and p.tier='frontend' and p.created_at between $1 and $2 order by p.created_at desc`, range),
    q(`select c.id, c.batch_date::text d, c.name n, c.phone p, c.industry, c.attended, c.meeting_date meeting, c.service, c.status,
              c.paid_text, c.paid::float paid, c.pending_text, c.pending::float pending, c.comment, c.followup1, c.followup2,
              c.entry_id eid, c.link_method link, x.created_at et, x.email e, ${AD('x')}
       from consults c left join payments x on x.id=c.entry_id
       where c.batch_date between $1 and $2 order by c.batch_date desc, c.name`, [from, to]),
    // 999 / 1:1 payments; the ad comes from the payment itself, else from the person's first 51 payment
    q(`select b.id, b.created_at t, b.name n, b.phone p, b.email e, b.amount::float a, b.tier, f.id eid, f.created_at et,
              case when b.${m}_ts is not null then coalesce(b.${m}_ad_id,'?') when f.${m}_ts is not null then coalesce(f.${m}_ad_id,'?') end ad,
              f.est_ad_id est, f.est_conf conf, f.est_alt alt,
              (select c.id from consults c where (b.phone is not null and c.phone=b.phone) or (f.id is not null and c.entry_id=f.id) order by c.batch_date limit 1) cid
       from payments b left join lateral (select id, created_at, ft_ts, lt_ts, ft_ad_id, lt_ad_id, ${EST} from payments f where f.tier='frontend' and f.status='captured'
            and f.created_at <= b.created_at and ((b.phone is not null and f.phone=b.phone) or (b.email is not null and f.email=b.email)) order by f.created_at limit 1) f on true
       where b.status='captured' and b.tier in ('backend','program') and b.created_at between $1 and $2 order by b.created_at desc`, range),
    q(`select to_char(date,'YYYY-MM') mo, ad_id ad, sum(spend)::float s, sum(impressions)::float i, sum(clicks)::float c, sum(lpv)::float l, sum(meta_purchases)::float mp
       from ad_spend where date between $1 and $2 group by 1,2`, [from, to]),
    q(`select distinct on (ad_id) ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name from ad_spend order by ad_id, date desc`),
    kvGet('last_sync'),
    q(`select (select max(batch_date)::text from consults) consult_to, (select max(updated_at) from consults) consult_at,
              (select max(created_at) from payments where tier='frontend') entry_to, (select max(date)::text from ad_spend) spend_to,
              (select count(*)::int from touches where url is not null) touches, (select max(ts) from touches where url is not null) touch_at,
              (select jsonb_build_object('at', v->'at', 'failed', v->'failed', 'status', v->'body'->'status', 'keys', (select jsonb_agg(k) from jsonb_object_keys(v->'body') k),
                 'amount', v->'parsed'->'amount', 'saved', exists(select 1 from payments where id = v->'parsed'->>'id')) from kv where k='last_tagmango') hook,
              (select v->>'at' from kv where k='last_ads_pull') ads_at`),
    // imported TagMango leads with no successful payment yet
    q(`select distinct on (v.id) v.id, t.ts t, v.name n, v.phone p, v.email e, t.ad_id ad
       from touches t join visitors v on v.id=t.visitor_id
       where t.type='event' and t.meta->>'label'=$3 and t.ts between $1 and $2
         and not exists (select 1 from payments p where p.status='captured' and ((v.phone is not null and p.phone=v.phone) or (v.email is not null and p.email=v.email)))
       order by v.id, t.ts desc`, [...range, LEAD_LABEL]),
  ]);
  // campaigns that are not part of this funnel (hiring, other launches) are left out of the cost figures
  const skip = (process.env.EXCLUDE_CAMPAIGNS || 'hiring,cashback').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const names = {};
  for (const a of ads.rows)
    names[a.ad_id] = { n: a.ad_name, g: groupName(a.ad_name), s: a.adset_id, sn: a.adset_name, c: a.campaign_id, cn: a.campaign_name,
      x: skip.some((k) => (a.campaign_name || '').toLowerCase().includes(k)) || undefined };
  return json({ from, to, model: m, entries: entries.rows, consults: consults.rows, buys: buys.rows, unpaid: unpaid.rows, spend: spend.rows, ads: names,
    config: TIERS, lastSync, fresh: bounds.rows[0], today: istToday() });
}
