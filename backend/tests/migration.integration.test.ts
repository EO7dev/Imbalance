import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,mkdir,rm,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

const url=process.env.TEST_MIGRATION_DATABASE_URL;
if(!url)throw new Error('A disposable migration DB is required');
const parsed=new URL(url);
if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname!=='/imbalance'||parsed.username!=='imbalance_migrator')throw new Error('Refusing non-disposable migration test DB');
const root=resolve(import.meta.dirname,'../..');

await test('migration replay, checksum and atomic rollback/recovery',async t=>{
 const owner=new pg.Client({connectionString:url});
 const temp=await mkdtemp(join(root,'.migration-test-'));
 await owner.connect();
 try{
  const source=join(temp,'src/infrastructure');await mkdir(source,{recursive:true});
  await cp(join(root,'backend/src/infrastructure/migrate.ts'),join(source,'migrate.ts'));
  const migrations=join(temp,'migrations');await cp(join(root,'backend/migrations'),migrations,{recursive:true});
  const execute=()=>spawnSync(process.execPath,['--experimental-strip-types',join(source,'migrate.ts')],{env:{...process.env,MIGRATION_DATABASE_URL:url},encoding:'utf8',timeout:30000});
  const ledger=async()=>(await owner.query('SELECT name,checksum FROM public.imbalance_migrations ORDER BY name')).rows;
  const before=await ledger();assert.ok(before.length>0);
  await t.test('checksum mismatch and missing applied file refuse without changes',async()=>{
   const first=join(migrations,'001_identity.sql'),original=await readFile(first,'utf8');
   await writeFile(first,original+'\n-- corruption\n');
   assert.equal(execute().status,1);assert.deepEqual(await ledger(),before);
   await rm(first);assert.equal(execute().status,1);assert.deepEqual(await ledger(),before);
   await writeFile(first,original);
  });
  await t.test('a failing pending migration rolls back both DDL and ledger',async()=>{
   const next=String(before.length+1).padStart(3,'0')+'_rollback_probe.sql';
   await writeFile(join(migrations,next),'CREATE TABLE imbalance.migration_rollback_probe(id integer); SELECT 1/0;');
   const res=execute();assert.equal(res.status,1,res.stderr);
   assert.deepEqual(await ledger(),before);
   assert.equal((await owner.query("SELECT to_regclass('imbalance.migration_rollback_probe') AS relation")).rows[0]?.relation,null);
   await rm(join(migrations,next));const replay=execute();assert.equal(replay.status,0,replay.stderr);
   assert.deepEqual(await ledger(),before);
  });
 }finally{await owner.end();await rm(temp,{recursive:true,force:true});}
});
