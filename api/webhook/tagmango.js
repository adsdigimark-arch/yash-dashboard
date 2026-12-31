// TagMango purchase webhook (directly or via Pabbly/Zapier):
// POST https://<app>/api/webhook/tagmango?key=<TAGMANGO_WEBHOOK_KEY>[&tier=program][&label=1:1+program]
// with the order JSON (or form fields). tier=program marks every payment from that workflow as the
// 1:1 programme, including instalments. The last payload is kept in kv for field-mapping checks.
import { json, kvSet, q } from '../_lib.js';
import { fromGeneric } from '../_sources.js';
import { upsertPayment } from '../_attribute.js';

export async function POST(req) {
  const u = new URL(req.url);
  if (!process.env.TAGMANGO_WEBHOOK_KEY || u.searchParams.get('key') !== process.env.TAGMANGO_WEBHOOK_KEY)
    return json({ error: 'unauthorized' }, 401);
  const ct = req.headers.get('content-type') || '';
  const text = await req.text();
  let body;
  try { body = ct.includes('json') || /^\s*[{[]/.test(text) ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)); }
  catch { return json({ ok: false, reason: 'body is not JSON or form data' }, 400); }
  if (Array.isArray(body)) body = body[0] || {};

  // order.refund.initiated: a full refund takes the order out of the sales figures, a partial one is left as it is
  if (body.refundAmount != null && body.orderId) {
    await kvSet('last_tagmango_refund', { at: new Date().toISOString(), body });
    const full = !body.isPartialRefund || +body.totalRefunded >= +body.orderAmount;
    const r = full ? await q(`update payments set status='refunded' where id=$1`, [`tm:${body.orderId}`]) : { rowCount: 0 };
    return json({ ok: true, refund: full ? 'full' : 'partial', updated: r.rowCount });
  }

  const p = fromGeneric(body, 'tagmango');
  const tier = u.searchParams.get('tier');
  if (['frontend', 'backend', 'program'].includes(tier)) p.tier = tier;
  if (u.searchParams.get('label')) p.product = u.searchParams.get('label').slice(0, 120);
  const failed = /fail|pending|cancel|abandon/i.test(JSON.stringify(body.status ?? body.payment_status ?? body.order_status ?? ''));
  const parsed = { id: p.id, amount: p.amount, email: p.email, phone: p.phone, name: p.name, product: p.product, created_at: p.created_at, tier: p.tier || null };
  await kvSet('last_tagmango', { at: new Date().toISOString(), body, parsed, failed });

  if (failed) return json({ ok: false, reason: 'payment not successful', parsed });
  if (!p.amount || (!p.email && !p.phone)) return json({ ok: false, reason: 'no amount or contact', parsed });
  await upsertPayment(p);
  return json({ ok: true, parsed });
}
