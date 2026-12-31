// Local test server: node db/dev.mjs [port]   (reads .env.local; Netlify does not use this file)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { Readable } from 'node:stream';
const root = path.resolve(import.meta.dirname, '..');
if (fs.existsSync(root + '/.env.local')) process.loadEnvFile(root + '/.env.local');
http.createServer(async (rq, rs) => {
  try {
    const u = new URL(rq.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) {
      const f = path.join(root, u.pathname + '.js');
      if (!f.startsWith(root + '/api/') || path.basename(f)[0] === '_' || !fs.existsSync(f)) return rs.writeHead(404).end();
      const fn = (await import(f))[rq.method]; if (!fn) return rs.writeHead(405).end();
      const r = await fn(new Request(u, { method: rq.method, headers: rq.headers, ...(rq.method === 'POST' ? { body: Readable.toWeb(rq), duplex: 'half' } : {}) }));
      rs.writeHead(r.status, Object.fromEntries(r.headers)); return rs.end(Buffer.from(await r.arrayBuffer()));
    }
    const f = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(root + '/public/') || !fs.existsSync(f)) return rs.writeHead(404).end();
    rs.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' }).end(fs.readFileSync(f));
  } catch (e) { console.error(e); rs.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'server error' })); }
}).listen(+process.argv[2] || 3000, () => console.log('ready'));
