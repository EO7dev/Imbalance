import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';

const url=process.env.MIGRATION_DATABASE_URL;
if(!url) throw new Error('MIGRATION_DATABASE_URL required');
const directory=fileURLToPath(new URL('../../migrations/',import.meta.url));
const client=new pg.Client({connectionString:url,connectionTimeoutMillis:5000});
let connected=false, transaction=false, commitAttempted=false;
const applied:string[]=[];
try {
 await client.connect(); connected=true;
 const role=await client.query<{safe:boolean}>(`SELECT current_user=session_user AND current_user NOT IN ('imbalance_app','imbalance_worker','imbalance_evaluator')
  AND has_database_privilege(current_user,current_database(),'CREATE') AS safe`);
 if(role.rows[0]?.safe!==true)throw new Error('Migration role is not the authorized database owner');
 await client.query('BEGIN'); transaction=true;
 await client.query("SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='60s'");
 await client.query('SELECT pg_advisory_xact_lock(84910231)');
 await client.query('CREATE TABLE IF NOT EXISTS public.imbalance_migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
 await client.query('REVOKE ALL ON public.imbalance_migrations FROM PUBLIC, imbalance_app');
 const existing=await client.query<{name:string;checksum:string}>('SELECT name,checksum FROM public.imbalance_migrations');
 const entries=await readdir(directory,{withFileTypes:true});
 const migrations=entries.filter(entry=>entry.name.endsWith('.sql'));
 if(migrations.length===0||migrations.some(entry=>!entry.isFile()||!/^\d{3}_[a-z_]+\.sql$/.test(entry.name)))throw new Error('Unexpected migration file or empty migration history');
 const names=migrations.map(entry=>entry.name).sort();
 if(names.some((name,index)=>Number(name.slice(0,3))!==index+1))throw new Error('Migration numbering must be contiguous');
 for(const row of existing.rows) if(!names.includes(row.name)) throw new Error('Applied migration missing');
 for(const name of names){
  const body=await readFile(join(directory,name),'utf8');
  if(!body.trim()||Buffer.byteLength(body)>1048576)throw new Error('Migration size invalid');
  const checksum=createHash('sha256').update(body).digest('hex');
  const prior=existing.rows.find(row=>row.name===name);
  if(prior){if(prior.checksum!==checksum)throw new Error('Applied migration changed');continue;}
  await client.query(body);
  await client.query('INSERT INTO public.imbalance_migrations(name,checksum) VALUES($1,$2)',[name,checksum]);
  applied.push(name);
 }
 commitAttempted=true;
 await client.query('COMMIT'); transaction=false;
 for(const name of applied)console.log(`Applied ${name}`);
 if(applied.length===0)console.log('Migration history verified; no pending files.');
} catch {
 if(transaction){
  try{await client.query('ROLLBACK');}
  catch{console.error('Migration rollback could not be confirmed. Inspect the database before retrying.');}
 }
 console.error(commitAttempted?'Migration commit outcome uncertain. Inspect the ledger and schema before retrying.':'Migration failed; inspect database state using the migration owner. No success claimed.');
 process.exitCode=1;
} finally {
 if(connected){
  try{await client.end();}
  catch{console.error('Migration database connection teardown failed.');process.exitCode=1;}
 }
}
