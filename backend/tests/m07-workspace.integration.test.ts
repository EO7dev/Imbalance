import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
import {M07Dashboard,M07ChatPage,M07Message,M07Replay,M07Preferences,M07Inbox} from '@imbalance/contracts';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL,evaluatorUrl=process.env.TEST_EVALUATOR_DATABASE_URL;
if(!appUrl||!ownerUrl||!workerUrl||!evaluatorUrl)throw new Error('Real disposable M07 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator'],[workerUrl,'imbalance_worker'],[evaluatorUrl,'imbalance_evaluator']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');
}
const pool=new pg.Pool({connectionString:appUrl}),worker=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl}),rawEvaluator=new pg.Pool({connectionString:evaluatorUrl});
const issuer='https://m07-workspace.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,stranger='stranger'+suffix,A='a'+suffix,B='b'+suffix;
type Row=Record<string,unknown>;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x),hash=(v:string)=>createHash('sha256').update(v).digest('hex');
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){
 const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Row>(q,args)).rows[0]?.v)}
async function work(q:string,args:unknown[]=[]){return (await worker.query<Row>(q,args)).rows[0]?.v}

const budget={maxCostMicros:200000,maxTokens:20000,maxToolCalls:100,maxSeconds:600,maxComputeSeconds:4800,maxStorageBytes:200000};
const config={role:'Fixture',instructions:'Test M07 private strategy',responsibilities:['One'],procedures:['One'],capabilities:['research.read','github.read','email.send'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};

const cred=randomUUID();
await owner.connect();
await test('M07 workspace real PostgreSQL journal, message boundaries and inbox',async t=>{
 try {
 await t.test('restricted roles cannot read or write raw journal or invoke internal append',async()=>{
  for(const table of ['m07_event_heads','m07_events','m07_message_links','m07_notification_preferences','m07_inbox_read','m07_commands']){
   for(const client of [pool,worker,rawEvaluator]){
    await assert.rejects(()=>client.query('SELECT * FROM imbalance.'+table),/permission denied/);
    await assert.rejects(()=>client.query('DELETE FROM imbalance.'+table),/permission denied/);
   }
  }
  for(const client of [pool,worker,rawEvaluator])await assert.rejects(()=>client.query("SELECT imbalance.m07_append(NULL,NULL,'task',NULL)"),/permission denied/);
  for(const client of [worker,rawEvaluator])await assert.rejects(()=>client.query('SELECT imbalance.m07_dashboard(NULL,NULL)'),/permission denied/);
 });
 const agent=id(await app(creator,'SELECT imbalance.create_agent($1,$2) v',['Fixture A',randomUUID()]));
 const ca=id((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
 await app(creator,'SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'Fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
 const probe=randomUUID();
 await app(creator,'SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe]);
 await app(creator,"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,json({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
 async function publish(g:string,instruction:string){
  const version=id(await app(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[g,cred,json({...config,instructions:instruction}),randomUUID()]));
  const fp=id((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
  await app(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) v',[g,version,fp]);return {version,fp};
 }
 const {version,fp}=await publish(agent,config.instructions);
 await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,1,'fixture/repo',1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[ca]);
 async function syntheticArtifact(g:string){
  const artifact=randomUUID(),build=randomUUID(),digest=hash(artifact);
  // Explicit synthetic artifact metadata. No actual build/runtime or paid model call.
  await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,1,'fixture/repo',$4,'agent.mjs',$5,'blocked','sandbox_verification_required')",[build,g,ca,'a'.repeat(40),randomUUID()]);
  await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,g,ca,digest,'{}','[]']);
  await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);return {artifact,digest};
 }
 const {artifact,digest}=await syntheticArtifact(agent);
 async function employ(s:string){
  const org=id(await app(s,'SELECT imbalance.create_organization($1,$2) v',['Runtime org',randomUUID()]));
  const consent=hash(randomBytes(32).toString('hex'));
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
 const enqueue=(s:string,e:typeof a)=>app(s,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[e.org,e.emp,e.pin,randomUUID(),json({message:'Confidential synthetic employer assignment'})]);
 const bind=(r:Row)=>[r.runId,r.fence];
 const claim=async(s:string,e:typeof a)=>{
  const task=await enqueue(s,e),r=await work('SELECT imbalance.m03_claim() v') as Row;
  assert.ok(r);assert.equal(r.taskId,task);assert.equal(r.organizationId,e.org);
  assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(r)),true);
  assert.equal(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...bind(r),'synthetic-m07-sandbox']),true);return r;
 };
 const deliverable=(r:Row,body:string)=>work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...bind(r),'synthetic-m07-deliverable',body]);
 const finish=(r:Row,state:string,clean=true)=>work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(r),state,clean?json({maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:1,maxComputeSeconds:1,maxStorageBytes:20000}):null,json({sandboxId:'synthetic-m07-sandbox',cleanupConfirmed:clean,exitCode:clean?state==='submitted'?0:1:null})]);

 const dashboard=(s:string,e:typeof a)=>app(s,'SELECT imbalance.m07_dashboard($1,$2) v',[e.org,e.emp]).then(x=>M07Dashboard.parse(x));
 const replay=(s:string,e:typeof a,c:string|null=null)=>app(s,'SELECT imbalance.m07_replay($1,$2,$3) v',[e.org,e.emp,c]).then(x=>M07Replay.parse(x));
 const chat=(s:string,e:typeof a,c:string|null=null)=>app(s,'SELECT imbalance.m07_chat($1,$2,$3) v',[e.org,e.emp,c]).then(x=>M07ChatPage.parse(x));
 const inbox=(s:string,e:typeof a)=>app(s,'SELECT imbalance.m07_inbox($1,$2) v',[e.org,e.emp]).then(x=>M07Inbox.parse(x));
 const prefs=(s:string,e:typeof a)=>app(s,'SELECT imbalance.m07_preferences($1,$2) v',[e.org,e.emp]).then(x=>M07Preferences.parse(x));
 const setPrefs=(s:string,e:typeof a,b:unknown,k=randomUUID())=>app(s,'SELECT imbalance.m07_set_preferences($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json(b)]).then(x=>M07Preferences.parse(x));
 const send=(s:string,e:typeof a,b:unknown,k:string)=>app(s,'SELECT imbalance.m07_send($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json(b)]).then(x=>M07Message.parse(x));
 const message=(e:typeof a,k=randomUUID(),raw='A workspace message',parent:unknown=null)=>({pinId:e.pin,eventId:k,message:raw,parent});
 const cancel=(s:string,e:typeof a,i:string)=>app(s,'SELECT imbalance.m03_cancel($1,$2,$3) v',[e.org,e.emp,i]);
 const ack=(s:string,e:typeof a,c:string,k=randomUUID())=>app(s,'SELECT imbalance.m07_ack($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json({cursor:c})]).then(x=>M07Inbox.parse(x));
 await t.test('scope-first reads deny creator/foreign employer, opaque cross-scope cursor resets indistinguishably',async()=>{
  for(const s of [creator,B,stranger]){
   for(const f of [dashboard,replay,chat,inbox,prefs])await assert.rejects(()=>f(s,a),/NOT_FOUND/);
   await assert.rejects(()=>send(s,a,message(a),randomUUID()),/NOT_FOUND/);
  }
  const av=await replay(A,a),bv=await replay(B,b);
  assert.ok(av.nextCursor);assert.ok(bv.nextCursor);assert.notEqual(av.nextCursor,bv.nextCursor);
  assert.deepEqual(await replay(A,a,bv.nextCursor),await replay(A,a,randomUUID()));
  assert.equal((await replay(A,a,bv.nextCursor)).resyncRequired,true);
  assert.deepEqual((await replay(A,a,av.nextCursor)).events,[]);
  assert.deepEqual((await dashboard(A,a)).counts,{queued:0,running:0,submitted:0,failed:0,cancelled:0,reconciliation_required:0});
 });
 await t.test('hostile and colliding message commands fail closed; concurrent exact send enqueues once',async()=>{
  const k=randomUUID(),body=message(a,k);
  for(const x of [null,{...body,eventId:'not-a-uuid'},{...body,eventId:randomUUID()},{...body,message:''},{...body,message:'😀'.repeat(1025)},{...body,extra:true}])await assert.rejects(()=>send(A,a,x,k),/INVALID_INPUT/);
  await assert.rejects(()=>send(A,a,{...body,pinId:b.pin},k),/NOT_FOUND|UNAVAILABLE/);
  const [r1,r2]=await Promise.all([send(A,a,body,k),send(A,a,body,k)]);assert.deepEqual(r1,r2);assert.equal(r1.task.state,'queued');
  await assert.rejects(()=>send(A,a,{...body,message:'changed'},k),/IDEMPOTENCY_CONFLICT/);
  assert.equal((await chat(A,a)).items.length,1);assert.deepEqual((await chat(A,a)).items[0],r1);
  await assert.rejects(()=>chat(B,b,r1.task.id),/NOT_FOUND/);
  assert.deepEqual((await chat(B,b)).items,[]);
  const legacyKey=randomUUID(),legacy=id(await app(A,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[a.org,a.emp,a.pin,legacyKey,json({message:'legacy raw text'})]));
  assert.equal((await chat(A,a)).items[0]?.message,'legacy raw text');
  await assert.rejects(()=>send(A,a,message(a,legacyKey,'legacy raw text'),legacyKey),/IDEMPOTENCY_CONFLICT/);
  assert.deepEqual((await Promise.all([cancel(A,a,r1.task.id),cancel(A,a,r1.task.id)])).sort(),[false,true]);
  await cancel(A,a,legacy);
  assert.equal((await dashboard(A,a)).counts.cancelled,2);
 });
 await t.test('transactional deferred journal never skips a late commit; rolled-back events vanish',async()=>{
  const c1=await pool.connect(),c2=await pool.connect();
  const q1=message(a),q2=message(a);const p1=await send(A,a,q1,q1.eventId),p2=await send(A,a,q2,q2.eventId);
  const start=(await dashboard(A,a)).cursor;assert.ok(start);
  try{
   for(const c of [c1,c2]){await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,A]);}
   await c1.query('SELECT imbalance.m03_cancel($1,$2,$3)',[a.org,a.emp,p1.task.id]);
   await c2.query('SELECT imbalance.m03_cancel($1,$2,$3)',[a.org,a.emp,p2.task.id]);
   assert.deepEqual((await replay(A,a,start)).events,[]);
   await c2.query('COMMIT');
   const early=await replay(A,a,start);assert.equal(early.events.length,1);assert.equal(early.events[0]?.subjectId,p2.task.id);
   await c1.query('COMMIT');
   const late=await replay(A,a,early.nextCursor);assert.equal(late.events.length,1);assert.equal(late.events[0]?.subjectId,p1.task.id);
   const q3=message(a);const p3=await send(A,a,q3,q3.eventId);const before=(await dashboard(A,a)).cursor;
   await c1.query('BEGIN');await c1.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,A]);await c1.query('SELECT imbalance.m03_cancel($1,$2,$3)',[a.org,a.emp,p3.task.id]);await c1.query('ROLLBACK');
   assert.deepEqual((await replay(A,a,before)).events,[]);assert.equal((await dashboard(A,a)).counts.queued,1);await cancel(A,a,p3.task.id);
  }finally{await c1.query('ROLLBACK');await c2.query('ROLLBACK');c1.release();c2.release();}
 });
 let terminal!:Row;
 await t.test('follow-up binds exact prior deliverable, rejects unfinished/forged/foreign or overflowing context; worker journal commits',async()=>{
  terminal=await claim(A,a);
  const raw='Synthetic confidential evidence '+ 'x'.repeat(1500);
  assert.equal(await work('SELECT imbalance.m03_record_progress($1,$2,1,$3) v',[...bind(terminal),'private progress']),true);
  assert.equal(await deliverable(terminal,raw),true);
  const parent={taskId:id(terminal.taskId),runId:id(terminal.runId),ordinal:1,digest:hash(raw)};
  let bdy=message(a,randomUUID(),'follow-up',parent);
  await assert.rejects(()=>send(A,a,bdy,bdy.eventId),/INVALID_TRANSITION/);
  assert.equal(await finish(terminal,'submitted'),true);
  for(const v of [{...parent,digest:hash('forged')},{...parent,taskId:randomUUID()},{...parent,ordinal:2}]){
   bdy=message(a,randomUUID(),'follow-up',v);await assert.rejects(()=>send(A,a,bdy,bdy.eventId),/STALE_REVISION|NOT_FOUND/);
  }
  const bad=message(b,randomUUID(),'foreign follow-up',parent);await assert.rejects(()=>send(B,b,bad,bad.eventId),/NOT_FOUND/);
  const big=message(a,randomUUID(),'"'.repeat(4096),parent);await assert.rejects(()=>send(A,a,big,big.eventId),/INVALID_INPUT/);
  const good=message(a,randomUUID(),'the actual follow-up',parent),r=await send(A,a,good,good.eventId);
  assert.equal(r.message,good.message);assert.deepEqual(r.parent,parent);
  const stored=(await owner.query<Row>('SELECT payload FROM imbalance.m03_tasks WHERE id=$1',[r.task.id])).rows[0]?.payload as Row;
  const context=JSON.parse(id(stored.message));assert.equal(context.previousDeliverable.truncated,true);assert.equal(context.previousDeliverable.untrustedData,true);assert.equal(context.previousDeliverable.excerpt,raw.slice(0,1024));assert.deepEqual(context.previousDeliverable.reference,parent);
  await cancel(A,a,r.task.id);
  const feedback=await app(A,'SELECT imbalance.m06_feedback($1,$2,$3,$4::jsonb) v',[a.org,a.emp,randomUUID(),json({runId:parent.runId,ordinal:1,digest:parent.digest,decision:'accepted',expectedRevision:0})]);assert.ok(feedback);
  const events=(await replay(A,a)).events;for(const k of ['progress','deliverable','feedback'])assert.ok(events.some(x=>x.kind===k));
  assert.ok(!JSON.stringify(events).includes('confidential evidence'));assert.ok(!JSON.stringify(events).includes('private progress'));
  const view=await dashboard(A,a);assert.equal(view.counts.submitted,1);assert.equal(view.costs.outstandingReservedMicros,0);
 });
 await t.test('approval journal and dashboard reflect actual M04 transitions, without leaking argument content',async()=>{
  const metadata={provider:'google',name:'Test inbox',resource:'fixture-account',scopes:['https://www.googleapis.com/auth/gmail.send']};
  const conn=await app(A,'SELECT imbalance.m04_create_connection($1,$2,$3::jsonb) v',[a.org,randomUUID(),json(metadata)]) as Row;
  const grant=await app(A,'SELECT imbalance.m04_create_grant($1,$2,$3,$4::jsonb) v',[a.org,a.emp,randomUUID(),json({pinId:a.pin,operation:'email.send',version:1,connectionId:conn.id,connectionRevision:conn.revision,resource:conn.resource})]) as Row;
  // Fixture only: simulate separately verified provider metadata, never dispatch.
  await owner.query("UPDATE imbalance.m04_connections SET state='verified',credential_revision=1 WHERE id=$1",[conn.id]);
  const r=await claim(A,a),privateBody={to:'a@example.org',subject:'test',body:'Confidential approval arguments'};
  const cursor=(await dashboard(A,a)).cursor;
  assert.equal(await work('SELECT imbalance.m03_reserve_effect($1,$2,1,$3,$4::jsonb,$5::jsonb) v',[...bind(r),'email.send',json({operation:'email.send',version:1,grantId:grant.id,arguments:privateBody}),json({toolCalls:4})]),false);
  const proposal=await app(A,'SELECT imbalance.m04_approvals_list($1,$2) v',[a.org,a.emp]) as Row;
  assert.equal(proposal.state,'pending');assert.equal((await dashboard(A,a)).approvalProposals,1);assert.equal((await dashboard(B,b)).approvalProposals,0);
  assert.equal(await work('SELECT imbalance.m03_record_progress($1,$2,1,$3) v',[...bind(r),'no external action taken']),true);
  const deny=await app(A,'SELECT imbalance.m04_approval_decide($1,$2,$3,$4,$5::jsonb) v',[a.org,a.emp,proposal.id,randomUUID(),json({revision:proposal.revision,decision:'deny',digest:proposal.digest})]) as Row;
  assert.equal(deny.state,'denied');assert.equal((await dashboard(A,a)).approvalProposals,0);
  const batch=(await replay(A,a,cursor)).events;assert.equal(batch.filter(x=>x.kind==='approval'&&x.subjectId===proposal.id).length,2);
  assert.ok(!JSON.stringify(batch).includes(privateBody.body));assert.ok(!JSON.stringify(batch).includes(privateBody.to));
  assert.equal(await finish(r,'failed'),true);assert.equal((await dashboard(A,a)).counts.failed,1);
 });
 await t.test('conversation pagination is scoped, stable, and duplicate-free while new messages arrive',async()=>{
  for(let n=0;n<52;n++){const body=message(a,randomUUID(),'pagination '+n),m=await send(A,a,body,body.eventId);await cancel(A,a,m.task.id);}
  const first=await chat(A,a);assert.equal(first.items.length,50);assert.equal(first.next,first.items[49]?.task.id);
  const newest=message(a,randomUUID(),'newer than captured page'),m=await send(A,a,newest,newest.eventId);await cancel(A,a,m.task.id);
  const second=await chat(A,a,first.next);assert.equal(second.next,null);assert.ok(second.items.length>0);
  const ids=[...first.items,...second.items].map(x=>x.task.id);assert.equal(new Set(ids).size,ids.length);assert.ok(!ids.includes(m.task.id));
  await assert.rejects(()=>chat(B,b,first.next),/NOT_FOUND/);
  const all=(await owner.query<Row>("SELECT count(*)::integer n FROM imbalance.m03_tasks WHERE employment_id=$1 AND kind='message'",[a.emp])).rows[0]?.n;
  assert.equal(ids.length,Number(all)-1);
 });
 await t.test('unknown worker costs stay reserved, never appear as settled successful execution',async()=>{
  const r=await claim(B,b);assert.equal(await deliverable(r,'private B evidence'),true);assert.equal(await finish(r,'failed',false),true);
  const view=await dashboard(B,b);assert.equal(view.costs.uncertainRuns,1);assert.ok(view.costs.outstandingReservedMicros>0);assert.equal(view.costs.settledMicros,0);assert.equal(view.counts.reconciliation_required,1);
  const follow=message(b,randomUUID(),'where is the outcome?',{taskId:r.taskId,runId:r.runId,ordinal:1,digest:hash('private B evidence')});await assert.rejects(()=>send(B,b,follow,follow.eventId),/INVALID_TRANSITION/);
 });
 await t.test('quiet hours explicit, no external push, revision and ack cursors fail closed; monotonic ack and scoped schedule event',async()=>{
  const initial=await prefs(A,a);assert.equal(initial.revision,0);assert.equal(initial.externalDelivery,'disabled');
  const {externalDelivery,...input}=initial;assert.equal(externalDelivery,'disabled');
  for(const bad of [{...input,timezone:'invented/zone'},{...input,quietStart:60},{...input,quietStart:60,quietEnd:60},{...input,work:null}])await assert.rejects(()=>setPrefs(A,a,bad),/INVALID_INPUT/);
  const k=randomUUID(),updated={...input,work:false,progress:true,quietStart:1200,quietEnd:360,timezone:'Africa/Lagos'};
  const [p,r]=await Promise.all([setPrefs(A,a,updated,k),setPrefs(A,a,updated,k)]);assert.deepEqual(p,r);assert.equal(p.revision,1);
  await assert.rejects(()=>setPrefs(A,a,updated),/STALE_REVISION/);
  await assert.rejects(()=>setPrefs(A,a,{...updated,work:true},k),/IDEMPOTENCY_CONFLICT/);
  let iv=await inbox(A,a);assert.ok(iv.items.length>0);assert.ok(iv.items.every(x=>x.kind==='progress'||x.kind==='approval'));assert.equal(iv.externalDelivery,'disabled');
  const foreign=(await dashboard(B,b)).cursor;assert.ok(foreign);await assert.rejects(()=>ack(A,a,foreign),/NOT_FOUND/);await assert.rejects(()=>ack(A,a,randomUUID()),/NOT_FOUND/);
  const curr=(await dashboard(A,a)).cursor;assert.ok(curr);const acked=await ack(A,a,curr);assert.equal(acked.unreadCount,0);assert.equal(acked.readCursor,curr);
  assert.equal((await ack(A,a,iv.items[0]!.id)).readCursor,curr);
  await setPrefs(A,a,{...updated,revision:1,work:true});
  const schedule=id(await app(A,'SELECT imbalance.m03_schedule($1,$2,$3,$4,$5,60,$6::jsonb) v',[a.org,a.emp,a.pin,randomUUID(),new Date(Date.now()+180000).toISOString(),json({scheduled:true})]));
  await app(A,'SELECT imbalance.m03_cancel_schedule($1,$2,$3) v',[a.org,a.emp,schedule]);
  iv=await inbox(A,a);assert.equal(iv.items.filter(x=>x.kind==='schedule'&&x.subjectId===schedule).length,2);
 });
 await t.test('bounded retention explicitly resets pruned cursors and reports retained unread history',async()=>{
  const before=(await dashboard(A,a)).cursor;assert.ok(before);
  // Privileged fixture inserts only opaque journal metadata to force retention.
  await owner.query("SELECT imbalance.m07_append($1,$2,'task',gen_random_uuid()) FROM generate_series(1,1030)",[a.org,a.emp]);
  const raw=(await owner.query<Row>('SELECT count(*)::integer n FROM imbalance.m07_events WHERE employment_id=$1',[a.emp])).rows[0];assert.equal(raw?.n,1024);
  const reset=await replay(A,a,before);assert.equal(reset.resyncRequired,true);assert.deepEqual(reset.events,[]);assert.deepEqual(reset,await replay(A,a,null));assert.deepEqual(reset,await replay(A,a,randomUUID()));
  const i=await inbox(A,a);assert.equal(i.retentionTruncated,true);assert.equal(i.unreadCount,1024);assert.equal(i.items.length,100);
  await assert.rejects(()=>ack(A,a,before),/NOT_FOUND/);
 });
 await t.test('suspension prevents new message and preference operations; historical read stays scoped',async()=>{
  await app(A,"SELECT imbalance.transition_employment($1,$2,'suspended',1) v",[a.org,a.emp]);
  const bdy=message(a);await assert.rejects(()=>send(A,a,bdy,bdy.eventId),/INVALID_TRANSITION/);
  const p=await prefs(A,a);const {externalDelivery,...input}=p;assert.equal(externalDelivery,'disabled');await assert.rejects(()=>setPrefs(A,a,input),/INVALID_TRANSITION/);
  assert.ok((await dashboard(A,a)).tasks.length);assert.ok((await chat(A,a)).items.length);
  await app(A,"SELECT imbalance.transition_employment($1,$2,'terminated',2) v",[a.org,a.emp]);assert.ok((await replay(A,a)).resyncRequired);
 });
 }finally{await Promise.all([pool.end(),worker.end(),owner.end(),rawEvaluator.end()]);}
});
