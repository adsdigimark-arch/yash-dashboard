// Builds one offline HTML page from the history file: node db/preview.mjs history.json out.html
// Same page and same maths as the live dashboard. It contains lead contact details: do not publish it.
import fs from 'node:fs'; import path from 'node:path';
import { groupName } from '../api/_groups.js'; import { fromGeneric } from '../api/_sources.js';
import { parseMoney } from '../api/_consults.js'; import { parseCreative } from '../api/_creative.js'; import { TIERS } from '../api/_lib.js';
const [, , src, out] = process.argv, root = path.resolve(import.meta.dirname, '..');
const S = Object.fromEntries(JSON.parse(fs.readFileSync(src, 'utf8')).steps.map((s) => [s.kind, s.rows]));
const est = Object.fromEntries(S.estimates.map((e) => [e.id, e])), pay = {};
const entries = S.payments.map((r) => { const p = fromGeneric(r), e = est[p.id] || {}; return (pay[p.id] = { id: p.id, t: p.created_at, n: p.name, p: p.phone, e: p.email, a: p.amount, est: e.ad_id, conf: e.conf, alt: e.alt }); });
const consults = S.consults.map((c) => { const x = pay[c.entry_id] || {}, n = c.paid_members.replace(/^-\s*/, '').trim(); const v = (s) => s || null;
  return { id: c.batch_date + n, d: c.batch_date, n, p: v(String(c.contact).replace(/\D/g, '').slice(-10)), industry: v(c.industry), attended: v(c.didnt_showup), meeting: v(c.meeting_date), service: v(c.service), status: v(c.leas_status),
    paid_text: v(c.paid_for_1_1), paid: parseMoney(c.paid_for_1_1), pending_text: v(c.pending), pending: parseMoney(c.pending), comment: v(c.comment), followup1: v(c.followup_1), followup2: v(c.followup_2), eid: v(c.entry_id), et: x.t, e: x.e, est: x.est, conf: x.conf, alt: x.alt }; }).filter((c) => !/^na$/i.test(c.n));
const ads = {}, spend = S.spend.map((r) => { ads[r.ad_id] = { n: r.ad_name, g: groupName(r.ad_name), s: r.adset_id, sn: r.adset_name, c: r.campaign_id, cn: r.campaign_name, x: /hiring|cashback/i.test(r.campaign_name) || undefined };
  return { d: r.date, mo: r.date.slice(0, 7), ad: r.ad_id, s: r.spend, i: r.impressions, c: r.clicks, l: r.lpv, mp: r.meta_purchases }; });
const creatives = Object.fromEntries(S.creatives.map((c) => [c.ad_id, { ...parseCreative(c.creative), post_id: c.post_id }]));
const D = { entries, consults, buys: [], spend, ads, creatives, config: TIERS, fresh: { consult_to: consults.map((c) => c.d).sort().pop(), entry_to: entries.map((e) => e.t).sort().pop(), spend_to: spend.map((s) => s.d).sort().pop() } };
const mock = `const ALL=${JSON.stringify(D).replace(/</g, '\\u003c')};
window.PREVIEW=async(p)=>{const u=new URL(p,'http://x'),g=(k)=>u.searchParams.get(k);
 if(u.pathname==='/api/creative')return{ad_id:g('ad_id'),creative:ALL.creatives[g('ad_id')]||null};
 const a=g('from'),b=g('to'),inR=(d)=>d>=a&&d<=b;return{...ALL,entries:ALL.entries.filter((e)=>inR(Funnel.istDay(e.t))),consults:ALL.consults.filter((c)=>inR(c.d)),spend:ALL.spend.filter((s)=>inR(s.d))}};`;
const js = fs.readFileSync(root + '/public/funnel.js', 'utf8');
fs.writeFileSync(out, fs.readFileSync(root + '/public/index.html', 'utf8').replace('<script src="/funnel.js"></script>', () => `<script>${js}\n${mock}</script>`)
  .replace("from: dayStr(0).slice(0, 4) + '-01-01', to: dayStr(0)", "from: '2026-01-01', to: '2026-12-31'"));
