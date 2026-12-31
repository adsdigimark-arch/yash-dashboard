// node db/migrate.cjs  — applies db/schema.sql using DATABASE_URL from .env.local
const fs=require('fs'),{Client}=require('pg');
for(const l of fs.readFileSync(__dirname+'/../.env.local','utf8').split('\n')){const m=l.match(/^(\w+)=(.*)$/);if(m)process.env[m[1]]??=m[2].replace(/^"|"$/g,'')}
(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},connectionTimeoutMillis:15000});
await c.connect();await c.query(fs.readFileSync(__dirname+'/schema.sql','utf8'));
console.log((await c.query("select table_name from information_schema.tables where table_schema='public' order by 1")).rows.map(r=>r.table_name).join(', '));await c.end()})().catch(e=>{console.error(e.message);process.exit(1)});
