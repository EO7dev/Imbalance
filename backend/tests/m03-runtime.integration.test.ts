import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL;
if(!appUrl||!ownerUrl||!workerUrl)throw new Error('Real disposable M03 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator'],[workerUrl,'imbalance_worker']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');
}
const pool=new pg.Pool({connectionString:appUrl}),worker=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl});
const issuer='https://m03-runtime.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,A='a'+suffix,B='b'+suffix;
type Row=Record<string,unknown>;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x);
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){
 const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Row>(q,args)).rows[0]?.v)}
async function work(q:string,args:unknown[]=[]){return (await worker.query<Row>(q,args)).rows[0]?.v}
const budget={maxCostMicros:200000,maxTokens:20000,maxToolCalls:100,maxSeconds:600,maxComputeSeconds:4800,maxStorageBytes:100000};
const used={maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:1,maxComputeSeconds:1,maxStorageBytes:1000};
const config={role:'Fixture',instructions:'Test',responsibilities:['One'],procedures:['One'],capabilities:[],limits:{maxTokens:10000,maxToolCalls:10,maxSeconds:300,maxCostMicros:100000}};
const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40);
await owner.connect();
await test('M03 durable runtime, two tenants, real role isolation and uncertain outcomes',async t=>{
 try{
 const agent=id(await app(creator,'SELECT imbalance.create_agent($1,$2) v',['Fixture',randomUUID()]));
 const ca=id((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
 await app(creator,'SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'Fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
 const probe=randomUUID();
 await app(creator,'SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe]);
 await app(creator,"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,json({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
 const version=id(await app(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,json(config),randomUUID()]));
 const fp=id((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
 await app(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,version,fp]);
 // Synthetic artifact/installation receipts isolate actual database runtime tests:
 // no live sandbox attestation, build or inference is claimed by this fixture.
 await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,1,'fixture/repo',1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[ca]);
 await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,1,'fixture/repo',$4,'agent.mjs',$5,'blocked','sandbox_verification_required')",[build,agent,ca,commit,randomUUID()]);
 await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,agent,ca,digest,'{}','[]']);
 await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);
 async function employ(s:string){
  const org=id(await app(s,'SELECT imbalance.create_organization($1,$2) v',['Runtime org',randomUUID()]));
  const consent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await app(s,'SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[org,agent,consent,randomUUID()]);
  const invite=id(await app(creator,'SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,consent,randomUUID()]));
  const emp=id(await app(s,'SELECT imbalance.accept_invite($1,$2) v',[invite,org]));
  const intent=id(await app(s,'SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[org,emp,version,'[]',randomUUID()]));
  await app(s,'SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[org,emp,intent,randomUUID()]);
  const ei=id(await app(s,'SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[org,emp,artifact,digest,version,fp,'[]',json(budget),randomUUID()]));
  const pin=id(await app(s,'SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[org,emp,ei,randomUUID()]));
  return {org,emp,pin};
 }
 const a=await employ(A),b=await employ(B);
 const body=json({message:'Hello'}),key=randomUUID();
 const enqueue=(s:string,e:typeof a,k=randomUUID())=>app(s,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[e.org,e.emp,e.pin,k,body]);
 let taskA='',taskB='',runA:Row={},runB:Row={};
 const claim=async()=>{const r=await work('SELECT imbalance.m03_claim() v');assert.ok(r&&typeof r==='object');return r as Row};
 const bind=(r:Row)=>[r.runId,r.fence];
 await t.test('deny wrong tenant, raw worker table reads and app worker mutation; idempotent enqueue',async()=>{
  await assert.rejects(()=>enqueue(B,a),/NOT_FOUND/);
  for(const invalid of ['{"message":false}','{"message":"x","scope":"foreign"}','{"message":"x","__proto__":{}}']){
   await assert.rejects(()=>app(A,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[a.org,a.emp,a.pin,randomUUID(),invalid]),/INVALID_INPUT/);
  }
  let deep:unknown={};for(let i=0;i<14;i++)deep={nested:deep};
  await assert.rejects(()=>app(A,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'assignment',$5::jsonb) v",[a.org,a.emp,a.pin,randomUUID(),json({objective:'x',acceptanceCriteria:['y'],payload:deep})]),/INVALID_INPUT/);
  await assert.rejects(()=>worker.query('SELECT * FROM imbalance.m03_tasks'),/permission denied/);
  await assert.rejects(()=>app(A,'SELECT imbalance.m03_claim() v'),/permission denied/);
  const pair=await Promise.all([enqueue(A,a,key),enqueue(A,a,key)]);assert.equal(pair[0],pair[1]);taskA=id(pair[0]);taskB=id(await enqueue(B,b));
  await assert.rejects(()=>app(A,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[a.org,a.emp,a.pin,key,'{"message":"other"}']),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>app(B,'SELECT imbalance.m03_task_detail($1,$2,$3) v',[b.org,b.emp,taskA]),/NOT_FOUND/);
 });
 await t.test('concurrent claims separate employments; forged fence, CAS and duplicate output refused',async()=>{
  runA=await claim();if(runA.taskId!==taskA){runB=runA;runA=await claim();}else runB=await claim();
  assert.equal(runA.taskId,taskA);assert.equal(runB.taskId,taskB);
  assert.deepEqual(runA.reserved,{maxCostMicros:100000,maxTokens:10000,maxToolCalls:10,maxSeconds:300,maxComputeSeconds:2400,maxStorageBytes:100000});
  assert.equal(await work('SELECT imbalance.m03_claim() v'),null);
  await assert.rejects(()=>work('SELECT imbalance.m03_checkpoint_read($1,$2) v',[runA.runId,randomUUID()]),/NOT_FOUND/);
  assert.equal(await work('SELECT imbalance.m03_checkpoint_write($1,$2,0,$3,$4::jsonb) v',[...bind(runA),'format','{"secret":"synthetic A"}']),1);
  assert.equal(await work('SELECT imbalance.m03_checkpoint_read($1,$2) v',bind(runB)),null);
  await assert.rejects(()=>work('SELECT imbalance.m03_checkpoint_write($1,$2,0,$3,$4::jsonb) v',[...bind(runA),'format','{}']),/STALE_REVISION/);
  assert.equal(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...bind(runA),'sample','Delivered']),true);
  assert.equal(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...bind(runA),'sample','Delivered']),true);
  await assert.rejects(()=>work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...bind(runA),'sample','substitution']),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>work('SELECT imbalance.m03_reserve_effect($1,$2,1,$3,$4::jsonb,$5::jsonb) v',[...bind(runA),'research.read','{}',json(used)]),/UNAVAILABLE/);
 });
 await t.test('expired worker fence recovery and durable checkpoint; scheduled dedup no catch-up',async()=>{
  assert.equal(await work('SELECT imbalance.m03_checkpoint_write($1,$2,0,$3,$4::jsonb) v',[...bind(runB),'format','{"counter":1}']),1);
  const old=runB;
  await owner.query("UPDATE imbalance.m03_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[runB.runId]);
  assert.equal(await work('SELECT imbalance.m03_recover() v'),1);
  assert.equal(await work('SELECT imbalance.m03_recover() v'),0);
  await assert.rejects(()=>work('SELECT imbalance.m03_checkpoint_read($1,$2) v',bind(old)),/STALE_REVISION/);
  // Advance only the disposable fixture retry clock, not worker policy.
  await owner.query("UPDATE imbalance.m03_tasks SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1",[taskB]);
  runB=await claim();assert.equal(runB.taskId,taskB);assert.notEqual(runB.runId,old.runId);assert.notEqual(runB.fence,old.fence);
  assert.deepEqual(await work('SELECT imbalance.m03_checkpoint_read($1,$2) v',bind(runB)),{version:1,format:'format',state:{counter:1}});
  const sk=randomUUID(),first=new Date(Date.now()-5000).toISOString();
  const sched=id(await app(B,'SELECT imbalance.m03_schedule($1,$2,$3,$4,$5,60,$6::jsonb) v',[b.org,b.emp,b.pin,sk,first,'{"scheduled":true}']));
  assert.equal(await app(B,'SELECT imbalance.m03_schedule($1,$2,$3,$4,$5,60,$6::jsonb) v',[b.org,b.emp,b.pin,sk,first,'{"scheduled":true}']),sched);
  assert.equal(await work('SELECT imbalance.m03_tick() v'),1);
  assert.equal(await work('SELECT imbalance.m03_tick() v'),0);
  const scheduled=(await owner.query<Row>("SELECT id,schedule_id FROM imbalance.m03_tasks WHERE employment_id=$1 AND kind='scheduled'",[b.emp])).rows;
  assert.equal(scheduled.length,1);assert.equal(scheduled[0]?.schedule_id,sched);
  await app(B,'SELECT imbalance.m03_cancel_schedule($1,$2,$3) v',[b.org,b.emp,sched]);
  await app(B,'SELECT imbalance.m03_cancel($1,$2,$3) v',[b.org,b.emp,scheduled[0]?.id]);
 });
 await t.test('cleanup evidence required, uncertain reservation held, suspended employment stops new work',async()=>{
  assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(runA)),true);
  assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(runA)),false);
  await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...bind(runA),'synthetic-sandbox']);
  const h='a'.repeat(64);
  await assert.rejects(()=>worker.query('SELECT * FROM imbalance.p01_calls'),/permission denied/);
  await assert.rejects(()=>app(A,'SELECT imbalance.p01_route($1,$2) v',bind(runA)),/permission denied/);
  await assert.rejects(()=>work('SELECT imbalance.p01_route($1,$2) v',[runA.runId,randomUUID()]),/NOT_FOUND/);
  const route=await work('SELECT imbalance.p01_route($1,$2) v',bind(runA)) as Row;
  assert.equal(route.model,'fixture/model');
  const reserve=(i:number,n:number)=>work('SELECT imbalance.p01_reserve($1,$2,$3,$4,$5) v',[...bind(runA),i,h,n]);
  await assert.rejects(()=>reserve(3,10001),/BUDGET_EXHAUSTED/);
  assert.equal(await reserve(3,9000),true);
  await assert.rejects(()=>reserve(3,9000),/IDEMPOTENCY_CONFLICT/);
  const settle=(hash:string)=>work('SELECT imbalance.p01_settle($1,$2,3,$3,55,$4) v',[...bind(runA),hash,'gen-'+randomUUID()]);
  assert.equal(await settle('d'.repeat(64)),false);
  assert.equal(await settle(h),true);assert.equal(await settle(h),false);
  await assert.rejects(()=>reserve(4,9946),/BUDGET_EXHAUSTED/);
  assert.equal(await reserve(4,9945),true);
  await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(runA),'failed',null,json({sandboxId:'synthetic-sandbox',cleanupConfirmed:false,exitCode:null})]);
  const detail=await app(A,'SELECT imbalance.m03_task_detail($1,$2,$3) v',[a.org,a.emp,taskA]) as Row;assert.equal(detail.state,'reconciliation_required');
  assert.ok((detail.deliverables as Row[]).every(d=>d.state==='submitted'));
  await enqueue(A,a);assert.equal(await work('SELECT imbalance.m03_claim() v'),null);
  await app(B,"SELECT imbalance.transition_employment($1,$2,'suspended',1) v",[b.org,b.emp]);
  await assert.rejects(()=>work('SELECT imbalance.m03_heartbeat($1,$2) v',bind(runB)),/STALE_REVISION/);
  await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(runB),'cancelled',json(used),json({sandboxId:null,cleanupConfirmed:false,exitCode:null})]);
 });
 await t.test('M08 metadata export retains uncertain usage and cleanup without leaking another employer or checkpoints',async()=>{
  const exported=await app(A,'SELECT imbalance.m08_export($1,$2) v',[a.org,a.emp]) as Row;
  const costs=exported.costs as Row;assert.equal(costs.uncertainRuns,1);assert.equal(costs.outstandingReservedMicros,100000);assert.equal(costs.unconfirmedCleanup,1);
  assert.equal(exported.scope,'employment_metadata_only');assert.ok((exported.tasks as Row[]).some(t=>t.id===taskA));
  assert.ok(!(exported.tasks as Row[]).some(t=>t.id===taskB));assert.ok(!JSON.stringify(exported).includes('synthetic A'));assert.ok(!JSON.stringify(exported).includes('synthetic-sandbox'));
  await assert.rejects(()=>app(B,'SELECT imbalance.m08_export($1,$2) v',[a.org,a.emp]),/NOT_FOUND/);
  await app(A,"SELECT imbalance.transition_employment($1,$2,'terminated',1) v",[a.org,a.emp]);
  const terminal=await app(A,'SELECT imbalance.m08_export($1,$2) v',[a.org,a.emp]) as Row;
  assert.equal(terminal.status,'terminated');assert.deepEqual(terminal.costs,costs);
 });
 }finally{await Promise.all([pool.end(),worker.end(),owner.end()]);}
});
