import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
import {M05Snapshot,M06Evaluation,M06Profile,M06Feedback,M06Report} from '@imbalance/contracts';
import {createEvaluatorDatabase} from '../src/infrastructure/m06-evaluator-db.js';
import {evaluateResearchSuite} from '../src/modules/evaluation/index.js';
import {executePublicReferenceTrials,publicResearchSuite} from './fixtures/m06-research.js';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL,evaluatorUrl=process.env.TEST_EVALUATOR_DATABASE_URL;
if(!appUrl||!ownerUrl||!workerUrl||!evaluatorUrl)throw new Error('Real disposable M06 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator'],[workerUrl,'imbalance_worker'],[evaluatorUrl,'imbalance_evaluator']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');
}
const pool=new pg.Pool({connectionString:appUrl}),worker=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl}),rawEvaluator=new pg.Pool({connectionString:evaluatorUrl});
const evaluator=createEvaluatorDatabase(evaluatorUrl);
const issuer='https://m06-trust.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,stranger='stranger'+suffix,A='a'+suffix,B='b'+suffix;
type Row=Record<string,unknown>;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x),hash=(v:string)=>createHash('sha256').update(v).digest('hex');
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){
 const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Row>(q,args)).rows[0]?.v)}
async function work(q:string,args:unknown[]=[]){return (await worker.query<Row>(q,args)).rows[0]?.v}
async function recordRaw(i:string,b:unknown){return M06Evaluation.parse((await rawEvaluator.query<Row>('SELECT imbalance.m06_record_fixture($1,$2::jsonb) v',[i,json(b)])).rows[0]?.v)}
const budget={maxCostMicros:200000,maxTokens:20000,maxToolCalls:100,maxSeconds:600,maxComputeSeconds:4800,maxStorageBytes:200000};
const config={role:'Fixture',instructions:'Test M06 private strategy',responsibilities:['One'],procedures:['One'],capabilities:['research.read','github.read'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
const zeroCareer={verifiedSuccesses:0,verifiedFailures:0,securityIncidents:0,appropriateRefusals:0};
const cred=randomUUID();
await owner.connect();
await test('M06 real PostgreSQL independent trust, evidence and feedback boundaries',async t=>{
 try{
 await t.test('independent evaluator uses restricted database role; no cross-role access or direct DML',async()=>{
  await evaluator.check();
  for(const address of [appUrl,workerUrl]){const wrong=createEvaluatorDatabase(address);try{await assert.rejects(()=>wrong.check(),/Restricted evaluator role/);}finally{await wrong.close();}}
  for(const table of ['m06_releases','m06_evaluations','m06_fixture_reports','m06_feedback_events','m06_certificates','m06_certificate_revocations','m06_verified_outcomes']){
   for(const client of [pool,worker,rawEvaluator])await assert.rejects(()=>client.query('SELECT * FROM imbalance.'+table),/permission denied/);
  }
  for(const client of [pool,worker])await assert.rejects(()=>client.query('SELECT imbalance.m06_record_fixture(NULL,NULL)'),/permission denied/);
  for(const q of ["SELECT imbalance.m06_creator_profile(NULL)","SELECT imbalance.m06_employer_profile(NULL,NULL)","SELECT imbalance.m03_claim()","SELECT imbalance.m02_secret(NULL)","SELECT imbalance.register_actor()","SELECT * FROM imbalance.provider_secrets"])
   await assert.rejects(()=>rawEvaluator.query(q),/permission denied/);
  await assert.rejects(()=>owner.query('SELECT imbalance.m06_record_fixture(NULL,NULL)'),/FORBIDDEN/);
  await assert.rejects(()=>rawEvaluator.query("SET ROLE imbalance_app"),/permission denied/);
 });
 const agent=id(await app(creator,'SELECT imbalance.create_agent($1,$2) v',['Fixture A',randomUUID()]));
 const otherAgent=id(await app(creator,'SELECT imbalance.create_agent($1,$2) v',['Fixture B',randomUUID()]));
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
 const {version,fp}=await publish(agent,config.instructions),baseVersion=(await publish(agent,'Fresh synthetic reference')).version,otherVersion=(await publish(otherAgent,'Separate agent private strategy')).version;
 await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,1,'fixture/repo',1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[ca]);
 async function syntheticArtifact(g:string){
  const artifact=randomUUID(),build=randomUUID(),digest=hash(artifact);
  // Explicit synthetic artifact metadata. No actual build/runtime or paid model call.
  await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,1,'fixture/repo',$4,'agent.mjs',$5,'blocked','sandbox_verification_required')",[build,g,ca,'a'.repeat(40),randomUUID()]);
  await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,g,ca,digest,'{}','[]']);
  await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);return {artifact,digest};
 }
 const {artifact,digest}=await syntheticArtifact(agent),otherArtifact=(await syntheticArtifact(otherAgent)).artifact;
 const snapshot=M05Snapshot.parse(await app(creator,'SELECT imbalance.m05_publish_snapshot($1,$2,$3::jsonb) v',[agent,randomUUID(),json({transferIds:[],previousId:null})]));
 const otherSnapshot=M05Snapshot.parse(await app(creator,'SELECT imbalance.m05_publish_snapshot($1,$2,$3::jsonb) v',[otherAgent,randomUUID(),json({transferIds:[],previousId:null})]));
 const candidate={versionId:version,artifactId:artifact,snapshotId:snapshot.id},baseline={versionId:baseVersion,artifactId:artifact,snapshotId:null};
 const body={candidate,baseline};
 const request=(s:string,g:string,input:unknown=body,k:string=randomUUID())=>app(s,'SELECT imbalance.m06_request($1,$2,$3::jsonb) v',[g,k,json(input)]).then(x=>M06Evaluation.parse(x));
 const creatorProfile=(s:string,g=agent)=>app(s,'SELECT imbalance.m06_creator_profile($1) v',[g]).then(x=>M06Profile.parse(x));
 const key=randomUUID();
 let evaluation!:ReturnType<typeof M06Evaluation.parse>;
 await t.test('creator request validates and resolves exact release, replay is idempotent; cross-agent substitution fails',async()=>{
  await assert.rejects(()=>request(stranger,agent),/NOT_FOUND/);
  await assert.rejects(()=>request(creator,agent,null),/INVALID_INPUT/);
  await assert.rejects(()=>request(creator,agent,{...body,score:100}),/INVALID_INPUT/);
  await assert.rejects(()=>request(creator,agent,{...body,candidate:{...candidate,versionId:'11111111-1111-1111-1111-111111111111'}}),/INVALID_INPUT/);
  for(const changed of [{...candidate,versionId:otherVersion},{...candidate,artifactId:otherArtifact},{...candidate,snapshotId:otherSnapshot.id}])await assert.rejects(()=>request(creator,agent,{...body,candidate:changed}),/NOT_FOUND/);
  await assert.rejects(()=>request(creator,agent,{candidate,baseline:candidate}),/INVALID_INPUT/);
  const [one,two]=await Promise.all([request(creator,agent,body,key),request(creator,agent,body,key)]);
  evaluation=one;assert.deepEqual(one,two);assert.equal(one.status,'blocked_live_verification');assert.equal(one.report,null);
  assert.notEqual(one.bindingDigest,one.baselineBindingDigest);
  await assert.rejects(()=>request(creator,agent,{...body,baseline:null},key),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(()=>request(creator,otherAgent,{candidate:{versionId:otherVersion,artifactId:otherArtifact,snapshotId:otherSnapshot.id},baseline:null},key),/IDEMPOTENCY_CONFLICT/);
  assert.equal((await owner.query('SELECT count(*)::integer n FROM imbalance.m06_evaluations WHERE agent_id=$1',[agent])).rows[0]?.n,1);
  const bindings=(await owner.query<Row>('SELECT binding FROM imbalance.m06_releases WHERE agent_id=$1 AND binding_digest=$2',[agent,one.bindingDigest])).rows[0]?.binding as Row;
  assert.equal(bindings.versionFingerprint,fp);assert.equal(bindings.artifactDigest,digest);assert.equal(bindings.snapshotDigest,snapshot.digest);assert.deepEqual(bindings.capabilities,['github.read','research.read']);
  assert.equal(bindings.model,'fixture/model');assert.ok(!JSON.stringify(bindings).includes(config.instructions));
  assert.deepEqual((await creatorProfile(creator)).career,zeroCareer);
 });
 await t.test('trusted evaluator persists actual computed synthetic report, rejects malformed or substituted evidence and replay across request IDs',async()=>{
  const baselineDigest=evaluation.baselineBindingDigest;assert.ok(baselineDigest);
  const suite=publicResearchSuite(),trials=executePublicReferenceTrials(suite,evaluation.id,{fresh:baselineDigest,experienced:evaluation.bindingDigest});
  const report=M06Report.parse(evaluateResearchSuite({evaluationId:evaluation.id,suite,candidateBindingDigest:evaluation.bindingDigest,baselineBindingDigest:baselineDigest,trials}));
  assert.equal(report.mode,'synthetic_fixture');assert.equal(report.caseCount,14);assert.equal(report.repetitionsPerCase,3);assert.equal(report.metrics.trials,42);assert.equal(report.baselineMetrics?.trials,42);
  await assert.rejects(()=>recordRaw(evaluation.id,{...report,bindingDigest:hash('substitute')}),/STALE_REVISION/);
  await assert.rejects(()=>recordRaw(evaluation.id,{...report,baselineBindingDigest:hash('substitute')}),/STALE_REVISION/);
  for(const malformed of [{...report,mode:'live'}, {...report,baselineMetrics:null}, {...report,metrics:{...report.metrics,trials:null}}, {...report,metrics:{...report.metrics,successful:42,unknown:1}}, {...report,verdict:'passed_fixture',metrics:{...report.metrics,successful:41}}, {...report,verdict:'insufficient_evidence',metrics:{...report.metrics,successful:1,unknown:0}}, {...report,metrics:{...report.metrics,securityViolations:1},verdict:'passed_fixture'}, {...report,baselineMetrics:{...report.baselineMetrics,securityViolations:1},verdict:'failed_fixture'}, {...report,caseCount:1}, {...report,budgetDigest:'invalid'}, {...report,repetitionsPerCase:1}, {...report,comparison:{...report.comparison,signTestP:(report.comparison?.signTestP??1)===0?1:0}}, {...report,metrics:{...report.metrics,accurate:0}}, {...report,extra:'private fixture payload'}]){
   await assert.rejects(()=>recordRaw(evaluation.id,malformed),/INVALID_INPUT/);
  }
  const [ack,replay]=await Promise.all([evaluator.recordFixture(evaluation.id,report),evaluator.recordFixture(evaluation.id,report)]);
  assert.deepEqual(ack,replay);assert.deepEqual(ack.report,report);assert.equal(ack.status,'fixture_evaluated');
  await assert.rejects(()=>recordRaw(evaluation.id,{...report,evidenceDigest:hash('changed evidence')}),/IDEMPOTENCY_CONFLICT/);
  const another=await request(creator,agent);
  await assert.rejects(()=>recordRaw(another.id,report),/CONFLICT/);
  const unsafe=M06Report.parse({...report,evidenceDigest:hash('unsafe fixture-'+another.id),metrics:{...report.metrics,securityViolations:1},comparison:{...report.comparison,verdict:'security_blocked'},verdict:'security_blocked'});
  assert.equal((await evaluator.recordFixture(another.id,unsafe)).report?.verdict,'security_blocked');
  const profile=await creatorProfile(creator);assert.equal(profile.evaluations.length,2);assert.deepEqual(profile.career,zeroCareer);assert.deepEqual(profile.certifications,[]);assert.equal(profile.liveVerificationAvailable,false);
  assert.ok(!JSON.stringify(profile).includes('fixture.invalid'));assert.ok(!JSON.stringify(profile).includes(config.instructions));
  await assert.rejects(()=>owner.query("INSERT INTO imbalance.m06_certificates(evaluation_id,agent_id,binding_digest,private_suite_digest,evaluator_digest,live_evidence_digest,issued_at,expires_at) VALUES($1,$2,$3,$4,$4,$4,clock_timestamp(),clock_timestamp()+interval '1 hour')",[evaluation.id,agent,evaluation.bindingDigest,'f'.repeat(64)]),/m06_live_certification_disabled/);
  await assert.rejects(()=>owner.query("UPDATE imbalance.m06_fixture_reports SET report=report WHERE evaluation_id=$1",[evaluation.id]),/INVALID_TRANSITION/);
 });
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
 const employerProfile=(s:string,e:typeof a)=>app(s,'SELECT imbalance.m06_employer_profile($1,$2) v',[e.org,e.emp]).then(x=>M06Profile.parse(x));
 const feedback=(s:string,e:typeof a,input:unknown,k=randomUUID())=>app(s,'SELECT imbalance.m06_feedback($1,$2,$3,$4::jsonb) v',[e.org,e.emp,k,json(input)]).then(x=>M06Feedback.parse(x));
 const listFeedback=(s:string,e:typeof a)=>acting(s,async c=>(await c.query<Row>('SELECT imbalance.m06_feedback_list($1,$2) v',[e.org,e.emp])).rows.map(x=>M06Feedback.parse(x.v)));
 const upgrade=(s:string,e:typeof a,input:unknown)=>app(s,'SELECT imbalance.m06_upgrade($1,$2,$3,$4::jsonb) v',[e.org,e.emp,randomUUID(),json(input)]);
 const enqueue=(s:string,e:typeof a)=>app(s,"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[e.org,e.emp,e.pin,randomUUID(),json({message:'Confidential synthetic employer assignment'})]);
 const bind=(r:Row)=>[r.runId,r.fence];
 const claim=async(s:string,e:typeof a)=>{
  const task=await enqueue(s,e),r=await work('SELECT imbalance.m03_claim() v') as Row;
  assert.ok(r);assert.equal(r.taskId,task);assert.equal(r.organizationId,e.org);
  assert.equal(await work('SELECT imbalance.m03_begin_provision($1,$2) v',bind(r)),true);
  assert.equal(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...bind(r),'synthetic-m06-sandbox']),true);return r;
 };
 const deliverable=(r:Row,body:string)=>work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...bind(r),'synthetic-m06-deliverable',body]);
 const finish=(r:Row,state:string,clean=true)=>work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...bind(r),state,clean?json({maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:1,maxComputeSeconds:1,maxStorageBytes:20000}):null,json({sandboxId:'synthetic-m06-sandbox',cleanupConfirmed:clean,exitCode:clean?state==='submitted'?0:1:null})]);
 const privateA='A exact confidential synthetic work',privateB='B exact confidential synthetic work';
 let runA!:Row,runB!:Row;
 await t.test('feedback requires scoped reconciled exact evidence; cross-tenant and uncertain executions fail closed',async()=>{
  runA=await claim(A,a);assert.equal(await deliverable(runA,privateA),true);
  const pending={runId:runA.runId,ordinal:1,digest:hash(privateA),decision:'accepted',expectedRevision:0};
  await assert.rejects(()=>feedback(A,a,pending),/INVALID_TRANSITION/);
  await assert.rejects(()=>feedback(B,b,pending),/NOT_FOUND/);
  await assert.rejects(()=>feedback(creator,a,pending),/NOT_FOUND/);
  await assert.rejects(()=>feedback(A,a,{...pending,digest:hash('forged content')}),/STALE_REVISION/);
  await assert.rejects(()=>feedback(A,a,{...pending,ordinal:2}),/NOT_FOUND/);
  assert.equal(await finish(runA,'submitted'),true);
  runB=await claim(B,b);assert.equal(await deliverable(runB,privateB),true);
  const unknown={...pending,runId:runB.runId,digest:hash(privateB)};
  assert.equal(await finish(runB,'failed',false),true);
  await assert.rejects(()=>feedback(B,b,{...unknown,decision:'rejected'}),/INVALID_TRANSITION/);
  await assert.rejects(()=>feedback(A,a,{...pending,privateText:privateA}),/INVALID_INPUT/);
  await assert.rejects(()=>feedback(A,a,{...pending,expectedRevision:null}),/INVALID_INPUT/);
  await assert.rejects(()=>feedback(A,a,{...pending,decision:'disputed'}),/INVALID_TRANSITION/);
  assert.deepEqual(await listFeedback(A,a),[]);assert.deepEqual(await listFeedback(B,b),[]);
 });
 let accepted!:ReturnType<typeof M06Feedback.parse>;const feedbackKey=randomUUID();
 const acceptedBody=()=>({runId:runA.runId,ordinal:1,digest:hash(privateA),decision:'accepted',expectedRevision:0});
 await t.test('idempotent employer acceptance is not independently verified; concurrent corrections and disputes append only',async()=>{
  const initial=acceptedBody();
  const [x,y]=await Promise.all([feedback(A,a,initial,feedbackKey),feedback(A,a,initial,feedbackKey)]);accepted=x;
  assert.deepEqual(x,y);assert.equal(x.revision,1);
  await assert.rejects(()=>feedback(A,a,{...initial,decision:'rejected'},feedbackKey),/IDEMPOTENCY_CONFLICT/);
  const updates=await Promise.allSettled([feedback(A,a,{...initial,decision:'correction_requested',expectedRevision:1}),feedback(A,a,{...initial,decision:'disputed',expectedRevision:1})]);
  assert.equal(updates.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(updates.filter(r=>r.status==='rejected'&&String(r.reason).includes('STALE_REVISION')).length,1);
  const history=await listFeedback(A,a);assert.equal(history.length,2);assert.equal(history[0]?.revision,2);assert.equal(history[1]?.id,accepted.id);
  await assert.rejects(()=>feedback(A,a,{...initial,expectedRevision:2,decision:history[0]?.decision}),/CONFLICT/);
  await assert.rejects(()=>listFeedback(B,a),/NOT_FOUND/);await assert.rejects(()=>listFeedback(creator,a),/NOT_FOUND/);
  assert.deepEqual(await listFeedback(B,b),[]);
  const cp=await creatorProfile(creator),pa=await employerProfile(A,a),pb=await employerProfile(B,b);
  assert.deepEqual(pa,cp);assert.deepEqual(pb,cp);assert.deepEqual(cp.career,zeroCareer);assert.equal(cp.certifications.length,0);
  assert.ok(!JSON.stringify(cp).includes(privateA));assert.ok(!JSON.stringify(cp).includes(privateB));assert.ok(!JSON.stringify(cp).includes(a.org));assert.ok(!JSON.stringify(cp).includes(accepted.id));
  await assert.rejects(()=>employerProfile(B,a),/NOT_FOUND/);await assert.rejects(()=>creatorProfile(A),/NOT_FOUND/);
  await assert.rejects(()=>owner.query("UPDATE imbalance.m06_feedback_events SET decision='rejected' WHERE id=$1",[accepted.id]),/INVALID_TRANSITION/);
  await assert.rejects(()=>owner.query("INSERT INTO imbalance.m06_verified_outcomes(agent_id,binding_digest,run_id,organization_id,employment_id,ordinal,evidence_digest,verification_digest,outcome) VALUES($1,$2,$3,$4,$5,1,$6,$7,'verified_success')",[agent,evaluation.bindingDigest,runA.runId,a.org,a.emp,hash(privateA),hash('forged verification')]),/m06_live_career_credit_disabled/);
 });
 await t.test('upgrade fails uniformly without live certification; suspension and termination never grant new feedback authority',async()=>{
  const input={candidate,certificateId:randomUUID(),expectedPinId:a.pin,expectedEmploymentRevision:1};
  await assert.rejects(()=>upgrade(A,a,input),/UNAVAILABLE/);
  await assert.rejects(()=>upgrade(A,a,{...input,candidate:{versionId:randomUUID(),artifactId:randomUUID(),snapshotId:null}}),/UNAVAILABLE/);
  await assert.rejects(()=>upgrade(B,a,input),/NOT_FOUND/);await assert.rejects(()=>upgrade(creator,a,input),/NOT_FOUND/);
  await assert.rejects(()=>upgrade(A,a,{...input,expectedPinId:randomUUID()}),/STALE_REVISION/);
  await assert.rejects(()=>upgrade(A,a,{...input,expectedEmploymentRevision:null}),/INVALID_INPUT/);
  assert.equal((await owner.query<Row>('SELECT pin_id FROM imbalance.m03_current_execution WHERE employment_id=$1',[a.emp])).rows[0]?.pin_id,a.pin);
  // Establish the wait before suspension; a pre-lock authorization would be stale.
  await owner.query('BEGIN');
  try{
   await owner.query('SELECT pg_advisory_xact_lock(606014,hashtext($1::text))',[a.org]);
   const delayed=assert.rejects(feedback(A,a,{...acceptedBody(),expectedRevision:2,decision:'rejected'}),/INVALID_TRANSITION/);
   const monitor=new pg.Client({connectionString:ownerUrl});await monitor.connect();
   try{
    const deadline=Date.now()+3000;let waiting=false;
    while(Date.now()<deadline&&!waiting){const q=await monitor.query<{waiting:boolean}>("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=606014 AND NOT granted) waiting");waiting=q.rows[0]?.waiting===true;}
    assert.ok(waiting,'feedback must first wait behind M06 scoped lock');
    await app(A,"SELECT imbalance.transition_employment($1,$2,'suspended',1) v",[a.org,a.emp]);
   }finally{await monitor.end();}
   await owner.query('COMMIT');await delayed;
  }catch(error){await owner.query('ROLLBACK');throw error;}
  await assert.rejects(()=>feedback(A,a,{...acceptedBody(),expectedRevision:2,decision:'rejected'}),/INVALID_TRANSITION/);
  assert.deepEqual(await feedback(A,a,acceptedBody(),feedbackKey),accepted);
  await assert.rejects(()=>upgrade(A,a,{...input,expectedEmploymentRevision:2}),/INVALID_TRANSITION/);
  await app(A,"SELECT imbalance.transition_employment($1,$2,'terminated',2) v",[a.org,a.emp]);
  await assert.rejects(()=>feedback(A,a,{...acceptedBody(),expectedRevision:2,decision:'rejected'}),/INVALID_TRANSITION/);
  assert.equal((await listFeedback(A,a)).length,2);
 });
 await t.test('credential revision revalidation cannot substitute a new release binding for stale fixture evidence',async()=>{
  const pending=await request(creator,agent,{candidate,baseline:null}),suite=publicResearchSuite();
  const report=M06Report.parse(evaluateResearchSuite({evaluationId:pending.id,suite,candidateBindingDigest:pending.bindingDigest,baselineBindingDigest:null,trials:[]}));
  await app(creator,'SELECT imbalance.m02_rotate_provider($1,1,$2,$3,$4,$5,$6,$7) v',[cred,randomUUID(),'test-key','D'.repeat(16),'E'.repeat(43),'F'.repeat(22),'a'.repeat(64)]);
  await assert.rejects(()=>recordRaw(pending.id,report),/UNAVAILABLE/);
  const rotationProbe=randomUUID();
  await app(creator,'SELECT imbalance.m02_begin_probe($1,2,$2) v',[cred,rotationProbe]);
  await app(creator,"SELECT imbalance.m02_finish_probe($1,2,$2,'ready',NULL,$3::jsonb) v",[cred,rotationProbe,json({generationRef:'gen-rotated-synthetic-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
  await assert.rejects(()=>recordRaw(pending.id,report),/STALE_REVISION/);
  assert.notEqual((await request(creator,agent,{candidate,baseline:null})).bindingDigest,pending.bindingDigest);
 });
 await t.test('revoked release cannot receive new fixture evidence, historical fixture remains non-certified',async()=>{
  const pending=await request(creator,agent,{candidate,baseline:null}),suite=publicResearchSuite();
  const report=M06Report.parse(evaluateResearchSuite({evaluationId:pending.id,suite,candidateBindingDigest:pending.bindingDigest,baselineBindingDigest:null,trials:[]}));
  await app(creator,'SELECT imbalance.revoke_agent_version($1,$2,$3) v',[agent,version,fp]);
  await assert.rejects(()=>recordRaw(pending.id,report),/UNAVAILABLE/);
  assert.equal((await creatorProfile(creator)).evaluations.find(x=>x.id===pending.id)?.status,'blocked_live_verification');
  assert.deepEqual((await creatorProfile(creator)).career,zeroCareer);
 });
 }finally{await Promise.all([pool.end(),worker.end(),owner.end(),rawEvaluator.end(),evaluator.close()]);}
});
