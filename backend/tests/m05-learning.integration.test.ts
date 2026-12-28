import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
import {createWorkerStore} from '../src/modules/execution/store.js';
import {M05Memory,M05Lesson,M05Transfer,M05Snapshot,M05Adoption,M05ProposalReceipt,M05RetrievedItem,M05RetrievalResult,SecretaryState,SecretaryGrant} from '@imbalance/contracts';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL;
if(!appUrl||!ownerUrl||!workerUrl)throw new Error('Real disposable M03 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator'],[workerUrl,'imbalance_worker']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');
}
const pool=new pg.Pool({connectionString:appUrl}),worker=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl});
const issuer='https://m05-learning.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,A='a'+suffix,B='b'+suffix;
type Row=Record<string,unknown>;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x);
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){
 const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Row>(q,args)).rows[0]?.v)}
async function work(q:string,args:unknown[]=[]){return (await worker.query<Row>(q,args)).rows[0]?.v}
const budget={maxCostMicros:200000,maxTokens:20000,maxToolCalls:100,maxSeconds:600,maxComputeSeconds:4800,maxStorageBytes:200000};

const config={role:'Fixture',instructions:'Test M05',responsibilities:['One'],procedures:['One'],capabilities:['research.read','github.read'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40);
await owner.connect();
await test('M05 experience isolation and learning lifecycle real PostgreSQL',async t=>{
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
  const intent=id(await app(s,'SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[org,emp,version,json(config.capabilities),randomUUID()]));
  await app(s,'SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[org,emp,intent,randomUUID()]);
  const ei=id(await app(s,'SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[org,emp,artifact,digest,version,fp,json(config.capabilities),json(budget),randomUUID()]));
  const pin=id(await app(s,'SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[org,emp,ei,randomUUID()]));
  return {org,emp,pin};
 }
 const a=await employ(A),b=await employ(B);

 const bind=(r:Row)=>[r.runId,r.fence];
 const enqueue=(s:string,e:typeof a)=>app(s,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[e.org,e.emp,e.pin,randomUUID(),json({message:'Synthetic assignment'})]);
 const claim=async()=>{const result=await work('SELECT imbalance.m03_claim() v');assert.ok(result&&typeof result==='object');const r=result as Row;
  assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(r)),true);
  assert.equal(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...bind(r),'synthetic-m05-sandbox']),true);return r};
 const claimBoth=async()=>{await enqueue(A,a);await enqueue(B,b);let x=await claim(),y=await claim();if(x.organizationId!==a.org)[x,y]=[y,x];assert.equal(x.organizationId,a.org);assert.equal(y.organizationId,b.org);return [x,y] as const};
 const finish=async(r:Row,result='submitted')=>{assert.equal(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(r),result,json({maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:1,maxComputeSeconds:1,maxStorageBytes:20000}),json({sandboxId:'synthetic-m05-sandbox',cleanupConfirmed:true,exitCode:result==='submitted'?0:1})]),true)};
 const memoryBody={key:'shared',kind:'decision',text:'A private employer decision',tags:['research'],expiresAt:null,expectedRevision:0};
 const write=(s:string,e:typeof a,es:string|null,body:unknown,k=randomUUID())=>app(s,'SELECT imbalance.m05_write_memory($1,$2,$3,$4::jsonb) v',[e.org,es,k,json(body)]).then(x=>M05Memory.parse(x));
 const listMemory=(s:string,e:typeof a,es:string|null)=>acting(s,async c=>(await c.query<Row>('SELECT imbalance.m05_list_memory($1,$2) v',[e.org,es])).rows.map(r=>M05Memory.parse(r.v)));
 const retrieveBody={query:'decision',tags:['research'],context:'research',byteBudget:1024,limit:16};
 const retrieve=(r:Row,n:number,body:unknown=retrieveBody)=>work('SELECT imbalance.m05_retrieval_candidates($1,$2,$3,$4::jsonb) v',[...bind(r),n,json(body)]) as Promise<Row>;
 const current=(r:Row,n:number)=>work('SELECT imbalance.m05_retrieval_current($1,$2,$3) v',[...bind(r),n]);
 const getItems=(v:Row)=>{assert.ok(Array.isArray(v.items));return v.items.map(x=>M05RetrievedItem.parse(x))};
 const deliverable=(r:Row,n:number,body:string)=>work('SELECT imbalance.m03_submit_deliverable($1,$2,$3,$4,$5) v',[...bind(r),n,'synthetic-evidence',body]);
 const lessonContent={topic:'evidence-review',applicability:['research'],procedure:['Check sources before concluding'],exceptions:['Do not infer missing evidence'],confidence:85,expiresAt:null};
 const propose=(r:Row,n:number,body:unknown)=>work('SELECT imbalance.m05_propose($1,$2,$3,$4::jsonb) v',[...bind(r),n,json(body)]).then(x=>M05ProposalReceipt.parse(x));
 const review=(s:string,e:typeof a,lid:string,decision:string,rev:number,k=randomUUID())=>app(s,'SELECT imbalance.m05_review_lesson($1,$2,$3,$4,$5::jsonb) v',[e.org,e.emp,lid,k,json({expectedRevision:rev,decision,feedback:'Employer-reviewed synthetic evidence'})]).then(x=>M05Lesson.parse(x));
 const portable={technique:'verify-source',context:'research'};
 const transfer=(s:string,e:typeof a,lid:string,rev:number,content:unknown=portable)=>app(s,'SELECT imbalance.m05_consent_transfer($1,$2,$3,$4::jsonb) v',[e.org,e.emp,randomUUID(),json({lessonId:lid,expectedRevision:rev,content})]).then(x=>M05Transfer.parse(x));
 const decide=(i:string,rev:number,hash:string,decision:string)=>app(creator,'SELECT imbalance.m05_review_transfer($1,$2,$3,$4::jsonb) v',[agent,i,randomUUID(),json({expectedRevision:rev,decision,digest:hash})]).then(x=>M05Transfer.parse(x));
 const snapshot=(ids:string[],previousId:string|null=null)=>app(creator,'SELECT imbalance.m05_publish_snapshot($1,$2,$3::jsonb) v',[agent,randomUUID(),json({transferIds:ids,previousId})]).then(x=>M05Snapshot.parse(x));
 const adopt=(s:string,e:typeof a,snap:string|null,rev:number,k=randomUUID(),pinId=e.pin)=>app(s,'SELECT imbalance.m05_adopt($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json({pinId,snapshotId:snap,expectedRevision:rev})]).then(x=>M05Adoption.parse(x));
 let initialMemory:M05MemoryOut,runA:Row,runB:Row,lessonA:string,lessonB:string;
 type M05MemoryOut=ReturnType<typeof M05Memory.parse>;
 // Negative paths asserted before any learning is activated.
 await t.test('raw tables inaccessible and independent memory revisions fail closed',async()=>{
  await assert.rejects(()=>pool.query('SELECT * FROM imbalance.m05_memory'),/permission denied/);
  await assert.rejects(()=>worker.query('SELECT * FROM imbalance.m05_lessons'),/permission denied/);
  await assert.rejects(()=>pool.query('SELECT imbalance.m05_retrieval_current(NULL,NULL,1)'),/permission denied/);
  await assert.rejects(()=>write(B,a,null,memoryBody),/NOT_FOUND/);
  await assert.rejects(()=>write(creator,a,null,memoryBody),/NOT_FOUND/);
  await assert.rejects(()=>write(A,a,b.emp,memoryBody),/NOT_FOUND/);
  await assert.rejects(()=>write(A,a,null,null),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,text:'x\u200by'}),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,text:'x\u0083y'}),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,expiresAt:'2026-02-30T12:00:00Z'}),/INVALID_INPUT/);
  for(const expiresAt of ['9999-12-31T23:59:59-14:00','2026-01-01T00:00:00+99:59','2026-01-01T24:00:00Z'])await assert.rejects(()=>write(A,a,null,{...memoryBody,expiresAt}),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,expectedRevision:null}),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,tags:['a','a']}),/INVALID_INPUT/);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,owner:b.org}),/INVALID_INPUT/);
  const k=randomUUID();const [m,mReplay]=await Promise.all([write(A,a,null,memoryBody,k),write(A,a,null,memoryBody,k)]);
  assert.deepEqual(m,mReplay);assert.equal(m.revision,1);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,text:'changed'},k),/IDEMPOTENCY_CONFLICT/);
  const race=await Promise.allSettled([write(A,a,null,{...memoryBody,text:'A current decision',expectedRevision:1}),write(A,a,null,{...memoryBody,text:'A concurrent decision',expectedRevision:1})]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.filter(x=>x.status==='rejected'&&String(x.reason).includes('STALE_REVISION')).length,1);
  await assert.rejects(()=>app(A,'SELECT imbalance.m05_revoke_memory($1,NULL,$2,1,$3) v',[a.org,m.id,randomUUID()]),/STALE_REVISION/);
  const latest=(await listMemory(A,a,null))[0];assert.ok(latest);assert.equal(latest.revision,2);
  initialMemory=latest;
  await write(A,a,a.emp,{...memoryBody,text:'A employment-only secret'});
  await write(B,b,null,{...memoryBody,text:'B organization-only secret'});
  await write(B,b,b.emp,{...memoryBody,text:'B employment-only secret'});
  await write(A,a,null,{...memoryBody,key:'expired',text:'Expired secret',expiresAt:'2020-01-01T00:00:00Z'});
  await assert.rejects(()=>listMemory(B,a,null),/NOT_FOUND/);
  assert.equal((await owner.query('SELECT count(*)::integer AS n FROM imbalance.m05_memory WHERE organization_id=$1 AND employment_id IS NULL AND key=$2',[a.org,'shared'])).rows[0]?.n,2);
 });
 // node:test reports subtest failures but the subsequent steps must not trust
 // incomplete setup. Reading the authoritative row also verifies persistence.
 const aMem=(await listMemory(A,a,null)).find(m=>m.key==='shared');assert.ok(aMem);initialMemory=aMem;
 await t.test('secretary slot, current employer grants, bounded retrieval and exact revocation receipt',async()=>{
  const makeInvite=async()=>{const consent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');await app(A,'SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[a.org,agent,consent,randomUUID()]);return id(await app(creator,'SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,consent,randomUUID()]));};
  const one=await makeInvite(),two=await makeInvite();
  const accept=(invite:string)=>app(A,'SELECT imbalance.accept_secretary_invite($1,$2) v',[invite,a.org]);
  const race=await Promise.allSettled([accept(one),accept(two)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.filter(x=>x.status==='rejected'&&String(x.reason).includes('PILOT_LIMIT')).length,1);
  const index=race.findIndex(x=>x.status==='fulfilled'),winner=index===0?one:two;
  const secretary=id(await accept(winner));
  await assert.rejects(()=>app(A,'SELECT imbalance.accept_invite($1,$2) v',[winner,a.org]),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>app(B,'SELECT imbalance.accept_secretary_invite($1,$2) v',[winner,b.org]),/NOT_FOUND/);
  const summary=SecretaryState.parse(await app(A,'SELECT imbalance.m07_secretary($1) v',[a.org]));assert.equal(summary.secretary?.id,secretary);assert.equal(summary.grants.length,0);
  await assert.rejects(()=>app(B,'SELECT imbalance.m07_secretary($1) v',[a.org]),/NOT_FOUND/);
  await assert.rejects(()=>acting(A,c=>c.query('SELECT * FROM imbalance.m05_secretary_grants')),/permission denied/i);
  await assert.rejects(()=>worker.query('SELECT * FROM imbalance.m05_secretary_grants'),/permission denied/i);
  const intent=id(await app(A,'SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[a.org,secretary,version,json(config.capabilities),randomUUID()]));
  await app(A,'SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[a.org,secretary,intent,randomUUID()]);
  const ei=id(await app(A,'SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[a.org,secretary,artifact,digest,version,fp,json(config.capabilities),json(budget),randomUUID()]));
  const pin=id(await app(A,'SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[a.org,secretary,ei,randomUUID()]));
  const messageId=randomUUID(),message={pinId:pin,eventId:messageId,message:'Summarise the organisation decision',parent:null};
  await assert.rejects(()=>app(A,'SELECT imbalance.m07_secretary_send($1,$2,$3,$4::jsonb) v',[a.org,a.emp,messageId,json(message)]),/NOT_FOUND/);
  const queued=await app(A,'SELECT imbalance.m07_secretary_send($1,$2,$3,$4::jsonb) v',[a.org,secretary,messageId,json(message)]);
  assert.deepEqual(await app(A,'SELECT imbalance.m07_secretary_send($1,$2,$3,$4::jsonb) v',[a.org,secretary,messageId,json(message)]),queued);
  const run=await claim();assert.equal(run.employmentId,secretary);
  try{
   const opted={...retrieveBody,includeSecretaryMemory:true};
   const first=getItems(await retrieve(run,1,opted));assert.ok(first.some(x=>x.scope==='organization'));assert.ok(first.every(x=>x.sourceEmployment===undefined));assert.ok(first.every(x=>!x.text.includes('B organization')&&!x.text.includes('A employment-only')));
   const grantBody={secretaryId:secretary,sourceEmploymentId:a.emp,secretaryRevision:1,sourceRevision:1,expectedRevision:0,enabled:true};
   const grant=async(body:unknown,key=randomUUID())=>SecretaryGrant.parse(await app(A,'SELECT imbalance.m05_secretary_grant($1,$2,$3::jsonb) v',[a.org,key,json(body)]));
   await assert.rejects(()=>grant({...grantBody,sourceEmploymentId:b.emp}),/NOT_FOUND/);
   const k=randomUUID(),granted=await grant(grantBody,k);assert.equal(granted.current,true);assert.deepEqual(await grant(grantBody,k),granted);
   await assert.rejects(()=>grant({...grantBody,enabled:false},k),/IDEMPOTENCY_CONFLICT/);
   const old=getItems(await retrieve(run,2));assert.ok(old.every(x=>x.sourceEmployment===undefined));
   const cross=getItems(await retrieve(run,3,opted));assert.ok(cross.some(x=>x.text==='A employment-only secret'&&x.sourceEmployment?.id===a.emp));assert.ok(cross.every(x=>!x.text.includes('B employment')&&!x.text.includes('B organization')));
   assert.equal(await current(run,3),true);
   const revoked=await grant({...grantBody,expectedRevision:1,enabled:false});assert.equal(revoked.current,false);assert.equal(await current(run,3),false);
   await assert.rejects(()=>retrieve(run,3,opted),/FORBIDDEN/);
   const restored=await grant({...grantBody,expectedRevision:2});assert.equal(restored.current,true);assert.equal(await current(run,3),false);
   assert.ok(getItems(await retrieve(run,4,opted)).some(x=>x.sourceEmployment?.id===a.emp));
   await grant({...grantBody,expectedRevision:3,enabled:false});
   assert.equal(await current(run,4),false);
   await assert.rejects(()=>grant({...grantBody,expectedRevision:4,sourceRevision:2}),/STALE_REVISION/);
   await grant({...grantBody,expectedRevision:4});
  }finally{await finish(run,'failed')}
  await app(A,"SELECT imbalance.transition_employment($1,$2,'suspended',1) v",[a.org,secretary]);
  const suspended=SecretaryState.parse(await app(A,'SELECT imbalance.m07_secretary($1) v',[a.org]));assert.equal(suspended.secretary?.status,'suspended');assert.equal(suspended.grants[0]?.current,false);
  await assert.rejects(()=>app(A,'SELECT imbalance.m07_secretary_send($1,$2,$3,$4::jsonb) v',[a.org,secretary,randomUUID(),json({...message,eventId:randomUUID()})]),/NOT_FOUND/);
  await app(A,"SELECT imbalance.transition_employment($1,$2,'active',2) v",[a.org,secretary]);
  const restored=SecretaryState.parse(await app(A,'SELECT imbalance.m07_secretary($1) v',[a.org]));assert.equal(restored.secretary?.revision,3);assert.equal(restored.grants[0]?.current,false);
 });
 await t.test('fenced retrieval scope, budgets and evidence quarantine',async()=>{
  [runA,runB]=await claimBoth();
  await assert.rejects(()=>retrieve({...runA,fence:runB.fence},1),/NOT_FOUND/);
  await assert.rejects(()=>retrieve(runA,1,{...retrieveBody,tags:null}),/INVALID_INPUT/);
  await assert.rejects(()=>retrieve(runA,1,{...retrieveBody,includeSecretaryMemory:true}),/FORBIDDEN/);
  await assert.rejects(()=>retrieve(runA,1,{...retrieveBody,byteBudget:8192}),/BUDGET_EXHAUSTED/);
  const candidates=await retrieve(runA,1),items=getItems(candidates);
  assert.equal(candidates.snapshotId,null);assert.deepEqual(items.map(x=>x.text).sort(),[initialMemory.text,'A employment-only secret'].sort());
  assert.equal(await current(runA,1),true);
  assert.deepEqual(await retrieve(runA,1),candidates);
  await assert.rejects(()=>retrieve(runA,1,{...retrieveBody,query:'new query'}),/IDEMPOTENCY_CONFLICT/);
  const attempts=await Promise.allSettled([retrieve(runA,2,{...retrieveBody,byteBudget:3000}),retrieve(runA,3,{...retrieveBody,byteBudget:3000})]);
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(attempts.filter(x=>x.status==='rejected'&&String(x.reason).includes('BUDGET_EXHAUSTED')).length,1);
  const own=getItems(await retrieve(runB,1));assert.deepEqual(own.map(x=>x.text).sort(),['B organization-only secret','B employment-only secret'].sort());
  assert.equal(await deliverable(runA,10,'A exact synthetic confidential deliverable'),true);
  assert.equal(await deliverable(runB,10,'B exact synthetic confidential deliverable'),true);
  await assert.rejects(()=>propose(runA,11,{content:lessonContent,evidenceOrdinal:9,supersedes:null}),/NOT_FOUND/);
  await assert.rejects(()=>propose(runA,10,{content:lessonContent,evidenceOrdinal:10,supersedes:null}),/INVALID_INPUT/);
  const proposal={content:lessonContent,evidenceOrdinal:10,supersedes:null};
  const pa=await propose(runA,11,proposal);lessonA=pa.id;
  const pb=await propose(runB,11,proposal);lessonB=pb.id;
  assert.deepEqual(await propose(runA,11,proposal),pa);
  await assert.rejects(()=>propose(runA,11,{...proposal,content:{...lessonContent,confidence:0}}),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>propose(runA,12,proposal),/CONFLICT/);
  await assert.rejects(()=>propose(runA,13,{...proposal,supersedes:lessonB}),/NOT_FOUND/);
  await assert.rejects(()=>review(A,a,lessonA,'validate',1),/INVALID_TRANSITION/);
  await assert.rejects(()=>review(B,a,lessonA,'validate',1),/NOT_FOUND/);
  const w=createWorkerStore(worker);
  const scoped=await w.experienceRetrieve!({runId:id(runB.runId),fence:id(runB.fence)},2,{query:'decision',tags:['research'],context:'research',byteBudget:1024,limit:16});
  assert.equal(await w.experienceDeliveryCurrent!({runId:id(runB.runId),fence:id(runB.fence)},2),true);
  const s=JSON.stringify(scoped);assert.ok(!s.includes('A employment-only'));assert.ok(!s.includes('Check sources before concluding'));
  await finish(runA);await finish(runB,'failed');
  await assert.rejects(()=>retrieve(runA,6),/STALE_REVISION/);
 });
 let ta:ReturnType<typeof M05Transfer.parse>,tb:ReturnType<typeof M05Transfer.parse>,sa:ReturnType<typeof M05Snapshot.parse>,sb:ReturnType<typeof M05Snapshot.parse>;
 await t.test('terminal evidence, distinct employer consent and creator review; no cross-employer duplicate oracle',async()=>{
  const la=await review(A,a,lessonA,'validate',1);const lb=await review(B,b,lessonB,'validate',1);
  assert.equal(la.state,'validated');assert.equal(lb.state,'validated');assert.equal(la.evidenceDigest,createHash('sha256').update('A exact synthetic confidential deliverable').digest('hex'));
  await assert.rejects(()=>transfer(A,a,lessonB,2),/NOT_FOUND/);
  await assert.rejects(()=>transfer(A,a,lessonA,1),/STALE_REVISION/);
  await assert.rejects(()=>transfer(A,a,lessonA,2,{...portable,privateText:'hidden'}),/INVALID_INPUT/);
  ta=await transfer(A,a,lessonA,2);tb=await transfer(B,b,lessonB,2);
  assert.equal(ta.digest,tb.digest);assert.notEqual(ta.id,tb.id);
  await assert.rejects(()=>snapshot([ta.id]),/UNAVAILABLE/);
  const caList=await acting(creator,async c=>(await c.query<Row>('SELECT imbalance.m05_creator_transfers($1) v',[agent])).rows.map(r=>M05Transfer.parse(r.v)));
  assert.equal(caList.length,2);assert.ok(!JSON.stringify(caList).includes(lessonA));assert.ok(!JSON.stringify(caList).includes(a.org));assert.ok(!JSON.stringify(caList).includes('confidential'));
  await assert.rejects(()=>app(creator,'SELECT imbalance.m05_list_lessons($1,$2) v',[a.org,a.emp]),/NOT_FOUND/);
  await assert.rejects(()=>app(A,'SELECT imbalance.m05_creator_transfers($1) v',[agent]),/NOT_FOUND/);
  await assert.rejects(()=>decide(ta.id,ta.revision,'0'.repeat(64),'approve'),/STALE_REVISION/);
  ta=await decide(ta.id,ta.revision,ta.digest,'approve');tb=await decide(tb.id,tb.revision,tb.digest,'approve');
  await assert.rejects(()=>snapshot([ta.id,tb.id]),/CONFLICT/);
  await assert.rejects(()=>snapshot([ta.id,ta.id]),/INVALID_INPUT/);
  sa=await snapshot([ta.id]);sb=await snapshot([tb.id],sa.id);
  assert.equal(sa.transferIds[0],ta.id);
  await assert.rejects(()=>owner.query("UPDATE imbalance.m05_snapshots SET digest=$1 WHERE id=$2",['0'.repeat(64),sa.id]),/immutable|INVALID_TRANSITION|revision/i);
  await assert.rejects(()=>adopt(creator,b,sa.id,0),/NOT_FOUND/);
  await assert.rejects(()=>adopt(B,b,sa.id,0,randomUUID(),a.pin),/NOT_FOUND/);
  const k=randomUUID();assert.equal((await adopt(B,b,null,0,k)).revision,0);
  await assert.rejects(()=>adopt(B,b,sa.id,0,k),/IDEMPOTENCY_CONFLICT/);
  assert.equal((await adopt(B,b,sa.id,0)).revision,1);
  await assert.rejects(()=>adopt(B,b,sb.id,0),/STALE_REVISION/);
  assert.equal((await adopt(B,b,sb.id,1)).revision,2);
  assert.equal((await adopt(B,b,sa.id,2)).revision,3);
  const catalog=await acting(B,async c=>(await c.query<Row>('SELECT imbalance.m05_employer_snapshots($1,$2) v',[b.org,b.emp])).rows.map(r=>r.v));
  assert.equal(catalog.length,2);assert.ok(!JSON.stringify(catalog).includes(ta.id));assert.ok(!JSON.stringify(catalog).includes(tb.id));
 });
 await t.test('real SQL shortlist retains approved experience and higher-priority local commitment at both memory quotas',async()=>{
  await enqueue(B,b);runB=await claim();
  const q={query:'confirm evidence',tags:['research'],context:'research' as const,byteBudget:2048,limit:16};
  const w=createWorkerStore(worker),scope={runId:id(runB.runId),fence:id(runB.fence)};
  const sparseStart=performance.now(),sparse=await retrieve(runB,1,q);
  const sparseResult=M05RetrievalResult.parse(await w.experienceRetrieve!(scope,1,q));
  assert.ok(getItems(sparse).some(x=>x.id===ta.id));
  assert.ok(sparseResult.items.some(x=>x.id===ta.id));
  console.log(JSON.stringify({phase:'sparse',candidates:getItems(sparse).length,portableInCandidates:true,portableInResult:true,bytes:sparseResult.bytesUsed,truncated:sparseResult.truncated,ms:performance.now()-sparseStart}));
  for(const memoryScope of [null,b.emp])for(let i=0;i<127;i++){
   await write(B,b,memoryScope,{...memoryBody,key:'decoy-'+i,kind:i===0&&memoryScope===null?'commitment':'fact',text:i===0&&memoryScope===null?'Confirm evidence before publication':'Calendar notes '+i,tags:['research']});
  }
  const start=performance.now(),dense=await retrieve(runB,2,q);
  const ranked=M05RetrievalResult.parse(await w.experienceRetrieve!(scope,2,q));
  const candidates=getItems(dense);
  console.log(JSON.stringify({phase:'dense',candidates:candidates.length,portableInCandidates:candidates.some(x=>x.id===ta.id),portableInResult:ranked.items.some(x=>x.id===ta.id),first:ranked.items[0]?.kind,bytes:ranked.bytesUsed,truncated:ranked.truncated,ms:performance.now()-start}));
  assert.equal(candidates.length,256);
  assert.equal(ranked.items[0]?.kind,'commitment');
  assert.ok(candidates.some(x=>x.id===ta.id),'SQL must retain approved applicable portable experience');
  assert.ok(candidates.some(x=>x.id===lessonB),'SQL must retain applicable local validated lesson');
  assert.ok(ranked.items.some(x=>x.id===ta.id),'host relevance must retain portable experience after shortlist');
  assert.equal(ranked.truncated,true);assert.equal(ranked.bytesUsed,Buffer.byteLength(JSON.stringify(ranked),'utf8'));assert.ok(ranked.bytesUsed<=q.byteBudget);
  assert.equal(await w.experienceDeliveryCurrent!(scope,2),true);
  assert.equal(await deliverable(runB,10,'Synthetic shortlist benchmark completed'),true);
  await finish(runB);
 });
 await t.test('pinned experience and delivery-time revocation; contradiction stays quarantined',async()=>{
  [runA,runB]=await claimBoth();
  const ca=await retrieve(runA,1);assert.equal(ca.snapshotId,null);assert.ok(getItems(ca).some(x=>x.id===lessonA));
  const cb=await retrieve(runB,1);assert.equal(cb.snapshotId,sa.id);
  const items=getItems(cb);assert.ok(items.some(x=>x.id===lessonB));assert.ok(!items.some(x=>x.id===lessonA));assert.ok(items.some(x=>x.scope==='professional'&&x.id===ta.id&&x.text==='verify-source'));
  assert.ok(!JSON.stringify(items).includes('A employment-only'));assert.ok(!JSON.stringify(items).includes('confidential deliverable'));
  assert.equal((await adopt(B,b,sb.id,3)).snapshotId,sb.id); // applies only to future runs
  const before=await retrieve(runB,2);assert.equal(before.snapshotId,sa.id);
  await assert.rejects(()=>app(B,'SELECT imbalance.m05_source_revoke($1,$2,$3,$4,$5::jsonb) v',[b.org,b.emp,ta.id,randomUUID(),json({expectedRevision:ta.revision,digest:ta.digest,decision:'revoke'})]),/NOT_FOUND/);
  assert.equal(M05Transfer.parse(await app(A,'SELECT imbalance.m05_source_revoke($1,$2,$3,$4,$5::jsonb) v',[a.org,a.emp,ta.id,randomUUID(),json({expectedRevision:ta.revision,digest:ta.digest,decision:'revoke'})])).state,'revoked');
  assert.equal(await current(runB,1),false);assert.equal(await current(runB,2),false);
  await assert.rejects(()=>retrieve(runB,1),/FORBIDDEN/);
  const after=await retrieve(runB,3);assert.equal(after.snapshotId,sa.id);assert.ok(!getItems(after).some(x=>x.scope==='professional'));
  await assert.rejects(()=>adopt(B,b,sa.id,4),/UNAVAILABLE/);
  await assert.rejects(()=>snapshot([ta.id]),/UNAVAILABLE/);
  // A mutable fact correction invalidates a staged read even while local pinned
  // lessons remain otherwise unchanged.
  const changed=await write(A,a,null,{...memoryBody,text:'A corrected instruction',expectedRevision:initialMemory.revision});
  initialMemory=changed;assert.equal(await current(runA,1),false);
  assert.ok(!getItems(await retrieve(runA,2)).some(x=>x.text==='A concurrent decision'||x.text==='A current decision'));
  await deliverable(runA,10,'Correction evidence');
  const conflict=await propose(runA,11,{content:{...lessonContent,procedure:['Different conclusion']},evidenceOrdinal:10,supersedes:null});
  const correction=await propose(runA,12,{content:{...lessonContent,procedure:['Check references and exceptions']},evidenceOrdinal:10,supersedes:lessonA});
  await finish(runA);await assert.rejects(()=>review(A,a,conflict.id,'validate',1),/CONFLICT/);
  assert.equal((await review(A,a,correction.id,'validate',1)).state,'validated');
  const old=await app(A,'SELECT imbalance.m05_list_lessons($1,$2) v',[a.org,a.emp]);assert.ok(old);
  assert.equal((await owner.query<Row>('SELECT state FROM imbalance.m05_lessons WHERE id=$1',[lessonA])).rows[0]?.state,'superseded');
  assert.equal((await owner.query<Row>('SELECT count(*)::integer AS n FROM imbalance.m05_lesson_reviews WHERE lesson_id=$1',[lessonA])).rows[0]?.n,2);
  // A source employment having a credentialed connector journal cannot
  // export generalized lessons from that employment, even if a later run is
  // the proposal source. This is a synthetic journal, not live provider use.
  const connection=await app(B,'SELECT imbalance.m04_create_connection($1,$2,$3::jsonb) v',[b.org,randomUUID(),json({provider:'github',name:'Synthetic repository',resource:'1',scopes:['metadata:read']})]) as Row;
  const grant=await app(B,'SELECT imbalance.m04_create_grant($1,$2,$3,$4::jsonb) v',[b.org,b.emp,randomUUID(),json({pinId:b.pin,operation:'github.repository',version:1,connectionId:connection.id,connectionRevision:connection.revision,resource:'1'})]) as Row;
  await owner.query("INSERT INTO imbalance.m04_effects(run_id,fence,ordinal,grant_id,grant_revision,operation,version,arguments,request_digest,state,reserved_units,units) VALUES($1,$2,42,$3,1,'github.repository',1,'{}',$4,'failed',1,1)",[runB.runId,runB.fence,grant.id,'a'.repeat(64)]);
  await assert.rejects(()=>transfer(B,b,lessonB,2,{technique:'validate-input',context:'software'}),/FORBIDDEN/);
  await assert.rejects(()=>snapshot([tb.id]),/UNAVAILABLE/);
  // Controlled advisory-lock wait: terminate the employment while a delivery
  // recheck waits for learning serialization. It must not return stale OK.
  await owner.query('BEGIN');
  try{
   await owner.query('SELECT pg_advisory_xact_lock(505011::bigint)');
   const delayed=current(runB,3);const outcome=assert.rejects(delayed,/STALE_REVISION/);
   const probe=new pg.Client({connectionString:ownerUrl});await probe.connect();
   try{
    const deadline=Date.now()+3000;let waiting=false;
    while(Date.now()<deadline&&!waiting){const q=await probe.query<{waiting:boolean}>("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=505011 AND NOT granted) waiting");waiting=q.rows[0]?.waiting===true;}
    assert.ok(waiting,'worker must be waiting on the learning lock');
    await app(B,"SELECT imbalance.transition_employment($1,$2,'suspended',1) v",[b.org,b.emp]);
   }finally{await probe.end();}
   await owner.query('COMMIT');await outcome;
  }catch(error){await owner.query('ROLLBACK');throw error;}
 });
 await t.test('security revocations still possible after ordinary idempotency quota',async()=>{
  const aid=id((await owner.query<Row>('SELECT owner_id FROM imbalance.organizations WHERE id=$1',[a.org])).rows[0]?.owner_id);
  await owner.query("INSERT INTO imbalance.m05_commands(scope_kind,scope_id,request_id,actor_id,kind,args_digest,result) SELECT 'org',$1,gen_random_uuid(),$2,'fixture',repeat('0',64),'{}' FROM generate_series(1,4096)",[a.org,aid]);
  await assert.rejects(()=>write(A,a,null,{...memoryBody,key:'new-after-limit'}),/UNAVAILABLE/);
  const revoked=M05Memory.parse(await app(A,'SELECT imbalance.m05_revoke_memory($1,NULL,$2,$3,$4) v',[a.org,initialMemory.id,initialMemory.revision,randomUUID()]));
  assert.equal(revoked.revoked,true);assert.equal(revoked.revision,initialMemory.revision+1);
 });
 }finally{await Promise.all([pool.end(),worker.end(),owner.end()]);}
});
