// Every /api/* address goes to its handler in api/. Files starting with "_" are helpers and are not reachable.
import * as buyers from '../../api/buyers.js';
import * as creative from '../../api/creative.js';
import * as data from '../../api/data.js';
import * as importer from '../../api/import.js';
import * as sync from '../../api/sync.js';
import * as t from '../../api/t.js';
import * as razorpay from '../../api/webhook/razorpay.js';
import * as rp from '../../api/webhook/rp.js';
import * as tagmango from '../../api/webhook/tagmango.js';
import * as woo from '../../api/webhook/woo.js';

const routes = new Map(Object.entries({
  buyers, creative, data, import: importer, sync, t,
  'webhook/razorpay': razorpay, 'webhook/rp': rp, 'webhook/tagmango': tagmango, 'webhook/woo': woo,
}));
const reply = (error, status) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

export default async (req) => {
  const mod = routes.get(new URL(req.url).pathname.replace(/^\/api\/|\/$/g, ''));
  if (!mod) return reply('not found', 404);
  if (!['GET', 'POST', 'OPTIONS'].includes(req.method) || !mod[req.method]) return reply('method not allowed', 405);
  try { return await mod[req.method](req); } catch (e) { console.error(e); return reply('server error', 500); }
};
export const config = { path: '/api/*' };
