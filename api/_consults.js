// 1:1 consultation sheet rows -> consults table, linked to each person's 51 payment.
import { q, normPhone } from './_lib.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};
// "7th Feb 2026", "28 March 2026", "06-06-2026", "26 -09-2026" (day first) or "2026-06-06"
export function parseBatch(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})\s*(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})/i);
  if (m) { const k = MONTHS.indexOf(m[2].toLowerCase()); return k < 0 ? null : iso(+m[3], k + 1, +m[1]); }
  return null;
}
// "19,999" "40k" "4000 pending" "20k till 6 oct and rest 40k" -> rupees (dates and day counts are ignored)
export function parseMoney(s) {
  let sum = 0;
  for (const m of String(s || '').replace(/(\d),(?=\d)/g, '$1').matchAll(/(\d+(?:\.\d+)?)\s*(k\b|lakhs?\b)?/gi)) {
    const u = (m[2] || '').toLowerCase();
    const v = +m[1] * (u === 'k' ? 1e3 : u ? 1e5 : 1);
    if (u || (v >= 1000 && !/^20[23]\d$/.test(m[1]))) sum += v;
  }
  return sum || null;
}
export const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z ]/g, '').split(/\s+/).filter(Boolean).join(' ');

const col = (r, ...res) => {
  for (const re of res) for (const [k, v] of Object.entries(r)) if (re.test(k) && v != null && String(v).trim()) return String(v).trim();
  return null;
};

async function findEntry(phone, name, batch) {
  // the 51 order must not be later than 2 days after the batch
  const inTime = `created_at < ($2::date + 3)::timestamp at time zone 'Asia/Kolkata'`;
  const entry = `status='captured' and tier='frontend'`;
  if (phone) {
    const r = await q(`select id from payments where phone=$1 and ${entry} and ${inTime} order by created_at limit 1`, [phone, batch]);
    if (r.rows[0]) return [r.rows[0].id, 'phone'];
  }
  const n = nameKey(name);
  if (n.includes(' ')) {
    // only when a single order has this name; with two or more it could be the wrong person
    const r = await q(`select id, ${inTime} ok from payments
      where ${entry} and trim(regexp_replace(regexp_replace(lower(name),'[^a-z ]','','g'),' +',' ','g'))=$1 limit 2`, [n, batch]);
    if (r.rows.length === 1 && r.rows[0].ok) return [r.rows[0].id, 'name'];
  }
  return [null, null];
}

// rows: CSV rows of the sheet (batch date only on the first row of a batch) or our own export (batch_date, entry_id...)
export async function saveConsults(rows, carry = '') {
  let saved = 0, skipped = 0, linked = 0, batch = parseBatch(carry);
  const badDates = [];
  for (const r of rows) {
    const raw = r.batch_date || col(r, /^(batch_)?date$/i);
    if (raw) { const d = parseBatch(raw); if (d) batch = d; else { badDates.push(raw); batch = null; } }
    const name = (col(r, /^paid_members?$/i, /^(full_?)?name$/i) || '').replace(/^-\s*/, '').trim();
    if (!name || /^(na|n\/a|paid members)$/i.test(name)) { if (name) skipped++; continue; }
    if (!batch) { skipped++; continue; }
    const phone = normPhone(col(r, /^contact/i, /^(phone|mobile)/i));
    const paid = col(r, /^paid_for/i, /^paid$/i), pending = col(r, /^pending/i);
    let [entry, how] = r.entry_id ? [r.entry_id, r.link_method] : await findEntry(phone, name, batch);
    const id = `${batch}|${phone || nameKey(name) || name}`;
    await q(
      `insert into consults (id,batch_date,name,phone,industry,attended,meeting_date,service,status,paid_text,paid,pending_text,pending,comment,followup1,followup2,entry_id,link_method,updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now())
       on conflict (id) do update set name=excluded.name, phone=excluded.phone, industry=excluded.industry, attended=excluded.attended,
         meeting_date=excluded.meeting_date, service=excluded.service, status=excluded.status, paid_text=excluded.paid_text, paid=excluded.paid,
         pending_text=excluded.pending_text, pending=excluded.pending, comment=excluded.comment, followup1=excluded.followup1,
         followup2=excluded.followup2, entry_id=coalesce(consults.entry_id, excluded.entry_id),
         link_method=coalesce(consults.link_method, excluded.link_method), updated_at=now()`,
      [id, batch, name, phone, col(r, /^industry/i), col(r, /^did/i, /^attended/i), col(r, /^meeting/i), col(r, /^service/i),
       col(r, /^(lea[ds]_?)?status$/i), paid, parseMoney(paid), pending, parseMoney(pending), col(r, /^comment/i),
       col(r, /^follow_?up_?1$/i), col(r, /^follow_?up_?2$/i), entry, how]);
    saved++; if (entry) linked++;
  }
  return { saved, skipped, linked, badDates: [...new Set(badDates)].slice(0, 5), carry: batch || '' };
}
