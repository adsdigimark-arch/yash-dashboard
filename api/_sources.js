// Normalizers that turn a payment-provider record into our payments row.
import { normEmail, normPhone } from './_lib.js';

function pick(obj, re) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [k, v] of Object.entries(obj)) if (re.test(k) && v != null && v !== '') return String(v);
  return null;
}

export function fromRazorpay(e) {
  const notes = Array.isArray(e.notes) ? {} : e.notes || {};
  return {
    id: `rzp:${e.id}`,
    source: 'razorpay',
    status: e.status === 'captured' ? (e.amount_refunded > 0 ? 'refunded' : 'captured') : e.status,
    amount: (e.amount || 0) / 100,
    currency: e.currency || 'INR',
    created_at: new Date((e.created_at || Date.now() / 1000) * 1000).toISOString(),
    email: normEmail(e.email) || normEmail(pick(notes, /mail/i)),
    phone: normPhone(e.contact) || normPhone(pick(notes, /phone|mobile|contact|whatsapp/i)),
    name: pick(notes, /^(full_?)?name$|customer_name|billing_name/i),
    product: e.description || pick(notes, /product|course|plan|item/i) || null,
    method: e.method || null,
    raw: { id: e.id, order_id: e.order_id, invoice_id: e.invoice_id, notes, description: e.description },
  };
}

// Dates from exports: unix seconds, ISO, or Indian day-first "27/09/2026 14:05"
export function parseWhen(w) {
  if (!w) return new Date();
  if (/^\d{10}$/.test(w)) return new Date(+w * 1000);
  const m = String(w).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i);
  if (m) {
    let h = +(m[4] || 0);
    if (m[7]) h = (h % 12) + (/pm/i.test(m[7]) ? 12 : 0);
    return new Date(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T${String(h).padStart(2, '0')}:${m[5] || '00'}:${m[6] || '00'}+05:30`);
  }
  return new Date(w);
}

// TagMango (via their webhook / Pabbly / Zapier) — field names vary, so match loosely.
export function fromGeneric(b, source = 'tagmango') {
  const flat = {};
  (function walk(o, pre) {
    for (const [k, v] of Object.entries(o || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, pre + k + '.');
      else flat[pre + k] = v;
    }
  })(b, '');
  const f = (re) => pick(flat, re);
  // TagMango's own export has many amount/date-like columns (TDS Amount, Refund Amount, TAN Validated...),
  // so its exact columns are tried first and the misleading ones are never used.
  const g = (re) => pick(Object.fromEntries(Object.entries(flat).filter(([k]) => !/tds|refund|discount|gst|commission|convenience|validated|updated/i.test(k))), re);
  // TagMango's webhook sends amount (before discount) and amountPayable (what was really paid)
  const money = f(/^amount_received_sub_?$/i) || f(/^amountPayable$/) || g(/(^|[._])(amount|price|total|amount_?paid|paid_?amount|final_?amount|amount_?received)(_inr|_rs)?$/i) || g(/mango_?price/i);
  let amount = parseFloat(String(money || '0').replace(/[^\d.]/g, '')) || 0;
  if (flat.amountPayable != null && +flat.exchangeRate > 0) amount = Math.round(amount * flat.exchangeRate * 100) / 100;
  if (/paise/i.test(Object.keys(flat).join(' '))) amount /= 100;
  const when = f(/^orderTime$/) || g(/order_?date|created|paid_?at|payment_?date|transaction_?date/i) || g(/(^|[._])(date|time|timestamp)/i);
  const d = parseWhen(when);
  const id = f(/(order|payment|transaction|txn)_?id$|^id$|\.id$/i) || `${f(/mail/i)}-${amount}-${d.toISOString().slice(0, 16)}`;
  // a Razorpay dashboard export: key by payment id so it merges with API/Woo rows later
  const rzp = /^pay_\w+$/.test(id);
  return {
    id: rzp ? `rzp:${id}` : `${source === 'tagmango' ? 'tm' : 'imp'}:${id}`,
    source: rzp ? 'razorpay' : source,
    status: /refund/i.test(g(/status/i) || '') ? 'refunded' : 'captured',
    amount,
    currency: f(/currency/i) || 'INR',
    created_at: isNaN(d) ? new Date().toISOString() : d.toISOString(),
    email: normEmail(f(/mail/i)),
    phone: normPhone(f(/phone|mobile|contact|whatsapp/i)),
    name: f(/(^|\.)(full_?)?name$|customer_?name|user_?name/i),
    product: f(/offering|product|course|plan|title|mango/i),
    method: f(/method|gateway/i),
    raw: b,
  };
}

// Look one payment up on Razorpay (used when a WooCommerce order arrives, so it is confirmed at once).
export async function fetchRazorpayPayment(payId) {
  const id = process.env.RAZORPAY_KEY_ID, secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret || !/^pay_\w+$/.test(payId)) return null;
  const r = await fetch(`https://api.razorpay.com/v1/payments/${payId}`, {
    headers: { authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64') },
  });
  return r.ok ? r.json() : null;
}

// Click ids that reached the checkout with the order (t.js adds them to checkout links).
export function clickIds(raw) {
  const out = {};
  (function walk(o) {
    if (typeof o === 'string' && /^https?:\/\/.*[?&](fbclid|ast_vid|ad_id|utm_adid)=/.test(o)) {
      try { new URL(o).searchParams.forEach((v, k) => take(k, v)); } catch {}
    }
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { take(k, v); walk(v); }
  })(raw);
  function take(k, v) {
    k = String(k).toLowerCase();
    if (typeof v !== 'string' && typeof v !== 'number') return;
    v = String(v);
    if (k === 'utm_adid') k = 'ad_id';
    if (k === 'fbclid' && v.length > 15 && !/[{}]/.test(v)) out.fbclid ||= v;
    if (k === 'ast_vid' && /^[\w-]{6,64}$/.test(v)) out.vid ||= v;
    if (['ad_id', 'adset_id', 'campaign_id'].includes(k) && /^\d{10,}$/.test(v)) out[k] ||= v;
  }
  return out;
}
