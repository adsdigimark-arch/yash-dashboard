// WooCommerce → Settings → Advanced → Webhooks: topics "Order created" + "Order updated",
// delivery URL https://<app>/api/webhook/woo, secret = WOO_WEBHOOK_SECRET.
import crypto from 'node:crypto';
import { json } from '../_lib.js';
import { ingestWooOrder } from '../_woo.js';

export async function POST(req) {
  const raw = await req.text();
  // Woo sends a form-encoded ping (webhook_id=...) when the webhook is saved
  if (!raw.trim().startsWith('{')) return json({ ok: true, ping: true });
  const secret = process.env.WOO_WEBHOOK_SECRET;
  if (!secret) return json({ error: 'webhook secret not configured' }, 500);
  const sig = req.headers.get('x-wc-webhook-signature') || '';
  const want = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)))
    return json({ error: 'bad signature' }, 401);
  const id = await ingestWooOrder(JSON.parse(raw));
  return json({ ok: true, id });
}
