// Disposable offline physical backup drill. Never connects to a configured database.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,cpSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,URL} from 'node:url';
import pg from 'pg';
const root=fileURLToPath(new URL('../',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'imbalance-m08-drill-'));
const original=join(dir,'original'),backup=join(dir,'backup'),restored=join(dir,'restored');
const port=20000+randomBytes(2).readUInt16BE()%20000;
const bin=process.env.PG_BIN?resolve(process.env.PG_BIN):'';
const roles=['imbalance_bootstrap','imbalance_migrator','imbalance_app','imbalance_worker','imbalance_evaluator'];
const secrets=Object.fromEntries(roles.map(role=>[role,randomBytes(32).toString('hex')]));
const url=(role,db='imbalance')=>{const u=new URL('postgresql://127.0.0.1/');u.username=role;u.password=secrets[role];u.port=String(port);u.pathname=db;return u.href;};
const env={...process.env,MIGRATION_DATABASE_URL:url('imbalance_migrator'),TEST_MIGRATION_DATABASE_URL:url('imbalance_migrator'),TEST_DATABASE_URL:url('imbalance_app'),TEST_WORKER_DATABASE_URL:url('imbalance_worker'),TEST_EVALUATOR_DATABASE_URL:url('imbalance_evaluator')};
let active;
function run(cmd,args,options={}){return execFileSync(cmd,args,{cwd:root,env,stdio:'inherit',timeout:180000,...options});}
function pgRun(cmd,args){return run(bin?join(bin,cmd):cmd,args);}
function start(data){
 // pg_ctl starts only the newly initialized data directory; a local port collision is fatal.
 active=data;
 pgRun('pg_ctl',['-D',data,'-l',join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,'-w','-t','15','start']);
}
function stop(){pgRun('pg_ctl',['-D',active,'-m','fast','-w','-t','15','stop']);active=undefined;}
async function using(role,fn,db='imbalance'){
 const client=new pg.Client({connectionString:url(role,db),connectionTimeoutMillis:5000,statement_timeout:10000});
 await client.connect();
 try{return await fn(client);}finally{await client.end();}
}
async function snapshot(){
 return using('imbalance_migrator',async c=>{
  const tables=(await c.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname='imbalance' OR (schemaname='public' AND tablename='imbalance_migrations') ORDER BY 1,2")).rows;
  const result={};
  for(const {schemaname,tablename} of tables){
   assert.match(schemaname,/^[a-z_0-9]+$/);assert.match(tablename,/^[a-z_0-9]+$/);
   const {rows}=await c.query(`SELECT to_jsonb(t)::text AS value FROM "${schemaname}"."${tablename}" t ORDER BY to_jsonb(t)::text COLLATE "C"`);
   result[`${schemaname}.${tablename}`]={count:rows.length,digest:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
  }
  return result;
 });
}
async function scope(c,subject,fn){
 await c.query('BEGIN');
 try{await c.query("SELECT set_config('imbalance.issuer','https://backup.identity.invalid/',true),set_config('imbalance.subject',$1,true)",[subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}
}
try{
 const pw=join(dir,'bootstrap-pw');
 writeFileSync(pw,secrets.imbalance_bootstrap,{mode:0o600});
 pgRun('initdb',['-D',original,'-U','imbalance_bootstrap','-A','scram-sha-256','--pwfile',pw,'--no-locale','-E','UTF8']);
 rmSync(pw);start(original);
 await using('imbalance_bootstrap',async c=>{
  for(const role of roles.slice(1)){await c.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secrets[role]}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);}
  await c.query('CREATE DATABASE imbalance OWNER imbalance_migrator');
 },'postgres');
 run('npm',['run','db:migrate']);
 // The fixture exercises actual runtime functions and retains unknown outcomes.
 // The release test switches this entire disposable database between development
 // and production. Run the suites sequentially as in the integration test job.
 run(process.execPath,['--import','tsx','--test','--test-concurrency=1','backend/tests/m03-runtime.integration.test.ts','backend/tests/m08-hiring.integration.test.ts']);
 const ids=await using('imbalance_app',async c=>{
  const make=subject=>scope(c,subject,async db=>(await db.query("SELECT imbalance.create_organization('Restore probe',$1) id",[randomUUID()])).rows[0].id);
  return {a:await make('a'),b:await make('b')};
 });
 const before=await snapshot();
 assert.ok(before['imbalance.m03_runs'].count>0);
 assert.ok(before['imbalance.m03_checkpoints'].count>0);
 assert.ok(before['imbalance.m03_deliverables'].count>0);
 assert.ok(before['imbalance.m08_listing_revisions'].count>0);
 const held=await using('imbalance_migrator',async c=>Number((await c.query("SELECT count(*) n FROM imbalance.m03_runs WHERE state='reconciliation_required'")).rows[0].n));
 assert.ok(held>0,'Fixture must preserve at least one uncertain run');
 stop();
 cpSync(original,backup,{recursive:true,errorOnExist:true,force:false});
 cpSync(backup,restored,{recursive:true,errorOnExist:true,force:false});
 start(restored);
 run('npm',['run','db:migrate']);
 assert.deepEqual(await snapshot(),before,'Every durable row and migration checksum must match');
 await using('imbalance_app',async c=>{
  const visible=subject=>scope(c,subject,async db=>(await db.query('SELECT id FROM imbalance.organizations ORDER BY id')).rows.map(x=>x.id));
  assert.deepEqual(await visible('a'),[ids.a]);assert.deepEqual(await visible('b'),[ids.b]);
  assert.equal((await c.query('SELECT id FROM imbalance.organizations')).rowCount,0);
  await assert.rejects(c.query('SELECT * FROM imbalance.m03_checkpoints'),/permission denied/);
  await assert.rejects(c.query('SELECT imbalance.m03_claim()'),/permission denied/);
 });
 await using('imbalance_worker',async c=>{await assert.rejects(c.query('SELECT * FROM imbalance.m03_tasks'),/permission denied/);});
 await using('imbalance_bootstrap',async c=>{
  const {rows}=await c.query("SELECT rolname,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication FROM pg_roles WHERE rolname=ANY($1)",[roles.slice(1)]);
  assert.equal(rows.length,4);assert.ok(rows.every(({rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication})=>![rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication].some(Boolean)));
 });
 console.log(`PASS: distinct stopped-cluster restore, ${Object.keys(before).length} durable tables, ${Object.values(before).reduce((n,x)=>n+x.count,0)} rows, ${held} reconciliation-required runs, migration checksum replay, tenant and restricted-role checks.`);
}finally{
 if(active){try{stop();}catch{console.error('Disposable PostgreSQL stop failed; preserving local drill data for manual cleanup.');process.exitCode=1;}}
 if(!active)rmSync(dir,{recursive:true,force:true});
}
