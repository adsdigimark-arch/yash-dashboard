// Razorpay Dashboard → Settings → Webhooks → URL https://<app>/api/webhook/razorpay
// Events: payment.captured, refund.processed. Secret = RAZORPAY_WEBHOOK_SECRET.
import crypto from 'node:crypto';
import { json, q } from '../_lib.js';
import { fromRazorpay } from '../_sources.js';
import { upsertPayment } from '../_attribute.js';

export async function POST(req) {
  const raw = await req.text();
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'webhook secret not configured' }, 500);
  const sig = req.headers.get('x-razorpay-signature') || '';
  const want = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)))
    return json({ error: 'bad signature' }, 401);

  const ev = JSON.parse(raw);
  if (ev.event === 'payment.captured') {
    await upsertPayment(fromRazorpay(ev.payload.payment.entity));
  } else if (ev.event === 'refund.processed' || ev.event === 'payment.refunded') {
    const pid = ev.payload.refund?.entity?.payment_id || ev.payload.payment?.entity?.id;
    if (pid) await q(`update payments set status='refunded' where id=$1`, [`rzp:${pid}`]);
  }
  return json({ ok: true });
}
