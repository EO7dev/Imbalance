import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {sql} from 'drizzle-orm';
import {createDatabase} from '../src/infrastructure/database.js';

const appUrl=process.env.TEST_DATABASE_URL, migrationUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!migrationUrl)throw new Error('Real disposable test DBs required');
for(const [address,role] of [[appUrl,'imbalance_app'],[migrationUrl,'imbalance_migrator']] as const){
 const url=new URL(address);
 if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/imbalance'||url.username!==role)throw new Error('Refusing non-disposable database');
}
const suffix=randomUUID();
const issuer='https://boundary.identity.invalid/';
const a={issuer,subject:'a-'+suffix},b={issuer,subject:'b-'+suffix},c={issuer,subject:'c-'+suffix};
const owner=new pg.Client({connectionString:migrationUrl});
const raw=new pg.Pool({connectionString:appUrl,max:1});
let db=createDatabase(appUrl);
const makeOrg=(principal:typeof a,name:string,key:string)=>db.asActor(principal,async q=>(await q(sql`SELECT imbalance.create_organization(${name},${key}::uuid) AS id`))[0]?.id);
await owner.connect();
await test('real PostgreSQL database boundary, rollback and restart controls',async t=>{
 try{
  await t.test('restricted role startup accepts only intended catalog permissions',async()=>{
   await db.check();
   const migrator=createDatabase(migrationUrl);try{await assert.rejects(()=>migrator.check(),/Restricted database role/);}finally{await migrator.close();}
   for(const [grant,revoke] of [
    ['GRANT TRUNCATE ON imbalance.organizations TO imbalance_app','REVOKE TRUNCATE ON imbalance.organizations FROM imbalance_app'],
    ['GRANT UPDATE(name) ON imbalance.organizations TO imbalance_app','REVOKE UPDATE(name) ON imbalance.organizations FROM imbalance_app'],
    ['GRANT EXECUTE ON FUNCTION imbalance.audit(uuid,uuid,uuid,text,uuid) TO imbalance_app','REVOKE EXECUTE ON FUNCTION imbalance.audit(uuid,uuid,uuid,text,uuid) FROM imbalance_app'],
    ['GRANT CREATE ON SCHEMA imbalance TO imbalance_app','REVOKE CREATE ON SCHEMA imbalance FROM imbalance_app'],
    ['GRANT SELECT ON imbalance.offer_consents TO imbalance_app','REVOKE SELECT ON imbalance.offer_consents FROM imbalance_app'],
    ['GRANT SELECT ON imbalance.m05_memory TO imbalance_app','REVOKE SELECT ON imbalance.m05_memory FROM imbalance_app']
   ] as const){
    await owner.query(grant);try{await assert.rejects(()=>db.check(),/Restricted database role/);}finally{await owner.query(revoke);}
    await db.check();
   }
  });
  const id1=await makeOrg(a,'Tenant A',randomUUID()),id2=await makeOrg(b,'Tenant B',randomUUID());
  assert.equal(typeof id1,'string');assert.equal(typeof id2,'string');assert.notEqual(id1,id2);
  await t.test('same physical pooled connection loses transaction identity on commit and rollback',async()=>{
   const client=await raw.connect();
   try{
    const pid=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    for(const [principal,expected,end] of [[a,id1,'COMMIT'],[b,id2,'ROLLBACK'],[c,undefined,'COMMIT']] as const){
     await client.query('BEGIN');await client.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[principal.issuer,principal.subject]);
     const visible=(await client.query('SELECT id FROM imbalance.organizations ORDER BY id')).rows.map(x=>x.id);
     assert.deepEqual(visible,expected?[expected]:[]);await client.query(end);
     assert.equal((await client.query('SELECT id FROM imbalance.organizations')).rowCount,0);
     assert.equal((await client.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid,pid);
    }
    await assert.rejects(client.query('TRUNCATE imbalance.organizations'),/permission denied/i);
    await assert.rejects(client.query("SELECT imbalance.audit(NULL,NULL,NULL,'forged',NULL)"),/permission denied/i);
    await assert.rejects(client.query('SELECT * FROM imbalance.offer_consents'),/permission denied/i);
    await assert.rejects(client.query('SELECT * FROM imbalance.member_consents'),/permission denied/i);
    await assert.rejects(client.query('SELECT * FROM imbalance.m05_memory'),/permission denied/i);
    await assert.rejects(client.query('SELECT * FROM imbalance.m05_lessons'),/permission denied/i);
   }finally{client.release();}
   // Independently exercise actual transaction gateway with interleaved actors.
   const outcomes=await Promise.all(Array.from({length:24},(_,i)=>db.asActor(i%2?a:b,async q=>q(sql`SELECT id FROM imbalance.organizations`))));
   for(const [i,rows] of outcomes.entries())assert.deepEqual(rows,[{id:i%2?id1:id2}]);
  });
  await t.test('failure between durable write and ack rolls back resource and audit; exact key safe to reconcile',async()=>{
   const key=randomUUID();
   await assert.rejects(db.asActor(a,async q=>{
    await q(sql`SELECT imbalance.create_organization('Rollback probe',${key}::uuid)`);
    throw new Error('Injected pre-commit failure');
   }),/Injected pre-commit failure/);
   assert.equal((await owner.query('SELECT id FROM imbalance.organizations WHERE request_id=$1',[key])).rowCount,0);
   const recovered=await makeOrg(a,'Rollback probe',key);assert.equal(typeof recovered,'string');
   assert.equal((await owner.query("SELECT id FROM imbalance.audit_events WHERE target_id=$1 AND event_type='organization.created'",[recovered])).rowCount,1);
   assert.equal(await makeOrg(a,'Rollback probe',key),recovered);
  });
  await t.test('connection interruption inside open transaction is not treated as success',async()=>{
   const key=randomUUID();
   const temporary=new pg.Client({connectionString:appUrl});temporary.on('error',()=>{console.error('Observed expected terminated test connection');});await temporary.connect();
   try{
    await temporary.query('BEGIN');
    await temporary.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[a.issuer,a.subject]);
    const pid=(await temporary.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    await temporary.query("SELECT imbalance.create_organization('Connection interruption',$1)",[key]);
    // The app role may terminate its own backend; a distinct restricted session does it.
    assert.equal((await raw.query('SELECT pg_terminate_backend($1) AS terminated',[pid])).rows[0]?.terminated,true);
    await assert.rejects(temporary.query('COMMIT'));
   }finally{await temporary.end();}
   assert.equal((await owner.query('SELECT id FROM imbalance.organizations WHERE request_id=$1',[key])).rowCount,0);
   const reconciled=await makeOrg(a,'Connection interruption',key);assert.equal(typeof reconciled,'string');
   assert.equal((await owner.query("SELECT id FROM imbalance.audit_events WHERE target_id=$1 AND event_type='organization.created'",[reconciled])).rowCount,1);
  });
  await t.test('new DB connection pool reads durable ownership without leaking another tenant',async()=>{
   await db.close();db=createDatabase(appUrl);await db.check();
   assert.deepEqual(await db.asActor(b,async q=>q(sql`SELECT id FROM imbalance.organizations`)),[{id:id2}]);
   const rows=await db.asActor(a,async q=>q(sql`SELECT id FROM imbalance.organizations WHERE id=${id1}::uuid`));
   assert.deepEqual(rows,[{id:id1}]);
  });
 }finally{await db.close();await raw.end();await owner.end();}
});
