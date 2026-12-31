// Once a day (6:00 AM India time): pull the last 3 days of Meta spend and re-check orders without an ad.
import crypto from 'node:crypto';
import { GET } from '../../api/sync.js';

export default async () => {
  process.env.CRON_SECRET ||= crypto.randomUUID();
  const r = await GET(new Request('https://internal/api/sync?days=3', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
  console.log('daily sync', r.status, await r.text());
};
export const config = { schedule: '30 0 * * *' };
