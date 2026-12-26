import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
import {createWorkerStore} from '../src/modules/execution/store.js';
import {createRuntimeGateway} from '../src/modules/execution/gateway.js';
import {createSafeTransport} from '../src/modules/managed-tools/network.js';
import {M03Response,M04EffectResult} from '@imbalance/contracts';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL;
if(!appUrl||!ownerUrl||!workerUrl)throw new Error('Real disposable M03 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator'],[workerUrl,'imbalance_worker']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');
}
const pool=new pg.Pool({connectionString:appUrl}),worker=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl});
const issuer='https://m04-runtime.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,A='a'+suffix,B='b'+suffix;
type Row=Record<string,unknown>;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x);
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){
 const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Row>(q,args)).rows[0]?.v)}
async function work(q:string,args:unknown[]=[]){return (await worker.query<Row>(q,args)).rows[0]?.v}
const budget={maxCostMicros:200000,maxTokens:20000,maxToolCalls:100,maxSeconds:600,maxComputeSeconds:4800,maxStorageBytes:200000};

const config={role:'Fixture',instructions:'Test M04',responsibilities:['One'],procedures:['One'],capabilities:['research.read','email.send'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40);
await owner.connect();
await test('M04 managed capability boundary real PostgreSQL',async t=>{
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

 const metadata={provider:'google',name:'Test inbox',resource:'fixture-account',scopes:['https://www.googleapis.com/auth/gmail.send']};
 const connection=(s:string,o:string,k=randomUUID(),body:unknown=metadata)=>app(s,'SELECT imbalance.m04_create_connection($1,$2,$3::jsonb) v',[o,k,json(body)]) as Promise<Row>;
 const makeGrant=(s:string,e:typeof a,operation:string,conn:Row|null,k=randomUUID())=>app(s,'SELECT imbalance.m04_create_grant($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json({pinId:e.pin,operation,version:1,connectionId:conn?.id??null,connectionRevision:conn?.revision??null,resource:conn?.resource??'public-web'})]) as Promise<Row>;
 let caConn:Row={},cbConn:Row={},ga:Row={},gb:Row={},mail:Row={},runA:Row={},runB:Row={};
 const bind=(r:Row)=>[r.runId,r.fence];
 const enqueue=(s:string,e:typeof a)=>app(s,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[e.org,e.emp,e.pin,randomUUID(),json({message:'Fixture'})]);
 const claim=async()=>{const result=await work('SELECT imbalance.m03_claim() v');assert.ok(result&&typeof result==='object');return result as Row};
 const envelope=(g:Row,args:unknown,approvalId?:string)=>({operation:g.operation,version:1,grantId:g.id,arguments:args,...(approvalId?{approvalId}:{})});
 const reserve=(r:Row,n:number,tool:string,body:unknown,units:number)=>work('SELECT imbalance.m03_reserve_effect($1,$2,$3,$4,$5::jsonb,$6::jsonb) v',[...bind(r),n,tool,json(body),json({toolCalls:units})]);
 const dispatch=(r:Row,n:number)=>work('SELECT imbalance.m04_claim_effect($1,$2,$3) v',[...bind(r),n]) as Promise<Row>;
 const current=(r:Row,n:number)=>work('SELECT imbalance.m04_effect_current($1,$2,$3) v',[...bind(r),n]);
 const settle=(r:Row,n:number,outcome:string,units:number|null,result:unknown)=>work('SELECT imbalance.m03_settle_effect($1,$2,$3,$4,$5::jsonb,$6) v',[...bind(r),n,outcome,units===null?null:json({toolCalls:units}),json({result,externalReference:null})]);
 await t.test('owner-only metadata, strict scopes, idempotency and raw secret denial',async()=>{
  const k=randomUUID();
  const pair=await Promise.all([connection(A,a.org,k),connection(A,a.org,k)]);
  assert.deepEqual(pair[0],pair[1]);caConn=pair[0]!;
  assert.equal(caConn.state,'unverified');assert.equal(caConn.credentialRevision,0);
  await assert.rejects(()=>app(A,'SELECT imbalance.m04_revoke_connection($1,$2,NULL,$3) v',[a.org,caConn.id,randomUUID()]),/STALE_REVISION/);
  cbConn=await connection(B,b.org);
  await assert.rejects(()=>connection(B,a.org),/NOT_FOUND/);
  await assert.rejects(()=>connection(creator,a.org),/NOT_FOUND/);
  await assert.rejects(()=>connection(A,a.org,k,{...metadata,name:'different'}),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>connection(A,a.org,randomUUID(),{...metadata,scopes:['actions:read']}),/check constraint|INVALID_INPUT/);
  await assert.rejects(()=>connection(A,a.org,randomUUID(),{...metadata,accessToken:'synthetic forbidden'}),/INVALID_INPUT/);
  await assert.rejects(()=>pool.query('SELECT * FROM imbalance.m04_connection_secrets'),/permission denied/);
  await assert.rejects(()=>worker.query('SELECT * FROM imbalance.m04_connections'),/permission denied/);
  await assert.rejects(()=>app(B,'SELECT imbalance.m04_connections_list($1) v',[a.org]),/NOT_FOUND/);
 });
 await t.test('exact pin and tenant grant, metadata does not imply verified permission',async()=>{
  ga=await makeGrant(A,a,'research.fetch',null);
  gb=await makeGrant(B,b,'research.fetch',null);
  mail=await makeGrant(A,a,'email.send',caConn);
  await assert.rejects(()=>makeGrant(A,a,'email.send',cbConn),/NOT_FOUND/);
  await assert.rejects(()=>makeGrant(B,a,'research.fetch',null),/NOT_FOUND/);
  await assert.rejects(()=>makeGrant(A,a,'github.source',null),/NOT_FOUND|check constraint/);
  await enqueue(A,a);await enqueue(B,b);
  runA=await claim();runB=await claim();if(runA.organizationId!==a.org)[runA,runB]=[runB,runA];
  for(const run of [runA,runB]){assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(run)),true);assert.equal(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...bind(run),'synthetic-m04-sandbox']),true);}
  const discovery=await work('SELECT imbalance.m04_discover($1,$2) v',bind(runA)) as Row;
  assert.deepEqual(discovery.capabilities,[{grantId:ga.id,operation:'research.fetch',version:1,resource:'public-web',approvalRequired:false}]);
  await assert.rejects(()=>reserve(runA,1,'research.read',envelope(gb,{url:'https://example.org/'}),6),/FORBIDDEN/);
  await assert.rejects(()=>reserve(runA,1,'email.send',envelope(mail,{to:'a@example.org',subject:'test',body:'body'}),4),/UNAVAILABLE/);
 });
 await t.test('single reservation/dispatch, substitution denied, exact budget',async()=>{
  const body=envelope(ga,{url:'https://example.org/'});
  await assert.rejects(()=>reserve(runA,1,'research.read',body,1),/INVALID_INPUT/);
  const pair=await Promise.all([reserve(runA,1,'research.read',body,6),reserve(runA,1,'research.read',body,6)]);
  assert.deepEqual(pair.sort(),[false,true]);
  await assert.rejects(()=>reserve(runA,1,'research.read',envelope(ga,{url:'https://different.example/'}),6),/IDEMPOTENCY_CONFLICT/);
  const claimed=await dispatch(runA,1);assert.equal(claimed.operation,'research.fetch');
  await assert.rejects(()=>dispatch(runA,1),/STALE_REVISION/);
  assert.equal(await current(runA,1),true);
  await assert.rejects(()=>settle(runA,1,'completed',1,null),/INVALID_INPUT/);
  await assert.rejects(()=>settle(runA,1,'completed',7,{}),/INVALID_INPUT/);
  const observed={url:'https://example.org/',contentType:'text/plain',text:'fixture',truncated:false,observedAt:new Date().toISOString(),untrusted:true};
  assert.equal(await settle(runA,1,'completed',1,observed),true);
  await assert.rejects(()=>settle(runA,1,'completed',1,observed),/STALE_REVISION/);
  const receipt=await app(A,'SELECT imbalance.m04_effects_list($1,$2) v',[a.org,a.emp]) as Row;
  await assert.rejects(()=>work('SELECT imbalance.m04_effect_status($1,$2,1,$3,$4::jsonb) v',[...bind(runA),ga.id,json({url:'https://wrong.example/'})]),/IDEMPOTENCY_CONFLICT/);
  assert.equal(receipt.id,claimed.id);assert.equal(receipt.state,'completed');assert.equal(receipt.units,1);assert.equal('result' in receipt,false);
  await assert.rejects(()=>app(B,'SELECT imbalance.m04_effects_list($1,$2) v',[a.org,a.emp]),/NOT_FOUND/);
 });
 await t.test('approval is exact, one-use, stale/mismatched rejected; provider remains blocked',async()=>{
  // Only disposable migrator simulates a separately verified provider. This is
  // NOT an authorized live connection or a production activation path.
  await owner.query("UPDATE imbalance.m04_connections SET state='verified',credential_revision=1 WHERE id=$1",[caConn.id]);
  const body={to:'a@example.org',subject:'test',body:'approved content'};
  assert.equal(await reserve(runA,2,'email.send',envelope(mail,body),4),false);
  const pending=await app(A,'SELECT imbalance.m04_approvals_list($1,$2) v',[a.org,a.emp]) as Row;
  assert.equal(pending.state,'pending');assert.deepEqual(pending.arguments,body);
  const decide=(s:string,o:typeof a,digest:unknown,rev:unknown,decision='approve')=>app(s,'SELECT imbalance.m04_approval_decide($1,$2,$3,$4,$5::jsonb) v',[o.org,o.emp,pending.id,randomUUID(),json({revision:rev,decision,digest})]);
  await assert.rejects(()=>decide(B,a,pending.digest,pending.revision),/NOT_FOUND/);
  await assert.rejects(()=>decide(A,a,'a'.repeat(64),pending.revision),/STALE_REVISION/);
  await assert.rejects(()=>decide(A,a,pending.digest,pending.revision,''),/INVALID_INPUT/);
  const approved=await decide(A,a,pending.digest,pending.revision) as Row;assert.equal(approved.state,'approved');
  await assert.rejects(()=>reserve(runA,3,'email.send',envelope(mail,{...body,to:'b@example.org'},String(pending.id)),4),/FORBIDDEN/);
  const race=await Promise.allSettled([reserve(runA,3,'email.send',envelope(mail,body,String(pending.id)),4),reserve(runA,4,'email.send',envelope(mail,body,String(pending.id)),4)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.filter(x=>x.status==='rejected').length,1);
  const effectOrdinal=race[0]?.status==='fulfilled'?3:4;
  await assert.rejects(()=>dispatch(runA,effectOrdinal),/UNAVAILABLE/);
  await owner.query("UPDATE imbalance.m04_approvals SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[pending.id]);
  await assert.rejects(()=>dispatch(runA,effectOrdinal),/FORBIDDEN/);
 });
 await t.test('revoked grant before dispatch and unknown settlement held through finish or lease loss',async()=>{
  const body=envelope(gb,{url:'https://example.org/'});
  assert.equal(await reserve(runB,4,'research.read',body,6),true);
  await assert.rejects(()=>app(B,'SELECT imbalance.m04_revoke_grant($1,$2,$3,NULL,$4) v',[b.org,b.emp,gb.id,randomUUID()]),/STALE_REVISION/);
  let calls=0;
  const publicTransport=createSafeTransport({lookup:async()=>['8.8.8.8'],wire:async()=>{
   calls++;
   if(calls===2){const revoked=await app(B,'SELECT imbalance.m04_revoke_grant($1,$2,$3,$4,$5) v',[b.org,b.emp,gb.id,gb.revision,randomUUID()]) as Row;assert.equal(revoked.status,'revoked');}
   return {status:200,headers:{'content-type':'text/plain'},body:Buffer.from('untrusted fixture evidence')};
  }});
  const bridge=createRuntimeGateway({scope:{runId:String(runB.runId),fence:String(runB.fence)},grants:['research.read'],deadlineAt:Date.parse(String(runB.deadlineAt)),checkpointFormat:'format',store:createWorkerStore(worker,{publicTransport}),signal:new AbortController().signal});
  const frame=async(requestId:number,op:string,input:unknown)=>M03Response.parse(JSON.parse(String(await bridge.handle(json({v:1,type:'request',requestId,op,input})))));
  assert.equal((await frame(1,'tool.discover',{})).ok,true);
  const observed=await frame(2,'tool.request',{tool:'research.read',arguments:body});
  assert.equal(observed.ok,true);if(observed.ok)assert.equal(M04EffectResult.parse(observed.result).status,'completed');
  const refused=await frame(3,'tool.request',{tool:'research.read',arguments:envelope(gb,{url:'https://example.org/second'})});
  assert.deepEqual(refused,{v:1,type:'response',requestId:3,ok:false,error:'DENIED'});assert.equal(calls,2);
  await assert.rejects(()=>dispatch(runB,4),/FORBIDDEN/);
  const used={maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:1,maxComputeSeconds:1,maxStorageBytes:200000};
  assert.equal(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(runB),'failed',json(used),json({sandboxId:'synthetic-m04-sandbox',cleanupConfirmed:true,exitCode:null})]),true);
  assert.equal((await app(B,'SELECT imbalance.m03_task_detail($1,$2,$3) v',[b.org,b.emp,runB.taskId]) as Row).state,'reconciliation_required');
  const again=envelope(ga,{url:'https://example.org/another'});
  assert.equal(await reserve(runA,5,'research.read',again,6),true);await dispatch(runA,5);
  assert.equal(await settle(runA,5,'unknown',null,null),true);
  await owner.query("UPDATE imbalance.m03_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[runA.runId]);
  await work('SELECT imbalance.m03_recover() v');
  assert.equal((await app(A,'SELECT imbalance.m03_task_detail($1,$2,$3) v',[a.org,a.emp,runA.taskId]) as Row).state,'reconciliation_required');
  await assert.rejects(()=>current(runA,5),/STALE_REVISION/);
 });
 }finally{await Promise.all([pool.end(),worker.end(),owner.end()]);}
});
