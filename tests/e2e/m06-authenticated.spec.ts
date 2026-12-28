import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
import {z} from 'zod';
import {publicResearchSuite,researchFixtureCases,fixtureReceipt} from '../../backend/tests/fixtures/m06-research.js';
import {evaluateResearchSuite,researchCaptureCitation,type ResearchTrialReceipt} from '../../backend/src/modules/evaluation/index.js';

async function login(page:Page,actor:'collaborator'|'friend'|'creator'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 await page.getByRole('button',{name:'Sign in as '+actor}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function openOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByRole('link',{name:name+' owner',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();await page.getByRole('link',{name:'Manage organisation',exact:true}).click()}
async function layout(page:Page,action:Locator){await expect(action).toBeVisible();const v=page.viewportSize();if(!v)throw new Error('Missing viewport');await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);const b=await action.boundingBox();if(!b)throw new Error('Missing action bounds');expect(b.height).toBeGreaterThanOrEqual(44);expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(v.width+1)}

type Row=Record<string,unknown>;
function disposableUrl(variable:string,role:string){
 const raw=process.env[variable];if(!raw)throw new Error('Disposable fixture database required');
 const u=new URL(raw);
 if(u.protocol!=='postgresql:'||u.username!==role||u.pathname!=='/imbalance'||!['127.0.0.1','localhost'].includes(u.hostname))throw new Error('Refusing non-disposable database');
 return raw;
}
// The browser must use the actual authenticated API. Only these test-only
// prerequisite records are synthesized using the disposable migrator, as in
// existing M03 database tests; no agent is run, no provider is contacted, and
// no production path can mark a fixture connection verified.
async function fixture(){
 const issuer='https://127.0.0.1:3443';
 // Separate authenticated fixture identity from the M02 creator's probe quota.
 const syntheticCreator='fixture-collaborator';
 const app=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_DATABASE_URL','imbalance_app')});
 const worker=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_WORKER_DATABASE_URL','imbalance_worker')});
 const evaluator=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_EVALUATOR_DATABASE_URL','imbalance_evaluator')});
 const owner=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_MIGRATION_DATABASE_URL','imbalance_migrator')});
 const exec=async(actor:'creator'|'friend'|'other',statement:string,args:unknown[]=[])=>{
  const db=await app.connect();
  try{await db.query('BEGIN');await db.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,actor==='creator'?syntheticCreator:actor==='friend'?'fixture-friend':'fixture-creator']);await db.query('SELECT imbalance.register_actor()');const result=await db.query<Row>(statement,args);await db.query('COMMIT');return result.rows[0]?.v}
  catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
 };
 const close=()=>Promise.all([app.end(),worker.end(),owner.end(),evaluator.end()]);
 try{
  const key=randomUUID(),agentName='M06 evaluation fixture '+key.slice(0,8),orgName='M06 employer fixture '+key.slice(0,8);
  const agent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40),repository='fixture/m06-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  const grants=['research.read'],budget={maxCostMicros:100000,maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxComputeSeconds:1200,maxStorageBytes:100000};
  const config={role:'Fixture',instructions:'Test M06 browser controls',responsibilities:['One'],procedures:['One'],capabilities:grants,limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
  await exec('creator','SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'Fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
  const probe=randomUUID();
  await exec('creator','SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe]);
  await exec('creator',"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
  const version=C.Id.parse(await exec('creator','SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,JSON.stringify(config),randomUUID()]));
  const fingerprint=z.string().regex(/^[a-f0-9]{64}$/).parse((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
  await exec('creator','SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,version,fingerprint]);
  const baseline=C.Id.parse(await exec('creator','SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,JSON.stringify({...config,instructions:'Synthetic prior version'}),randomUUID()]));
  const baselineFingerprint=z.string().regex(/^[a-f0-9]{64}$/).parse((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[baseline])).rows[0]?.fingerprint);
  await exec('creator','SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,baseline,baselineFingerprint]);
  await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,$2,$3,1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[creator,repositoryId,repository]);
  await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,$4,$5,$6,'agent.mjs',$7,'blocked','sandbox_verification_required')",[build,agent,creator,repositoryId,repository,commit,randomUUID()]);
  await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,agent,creator,digest,'{}','[]']);
  await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);
  const org=C.Id.parse(await exec('friend','SELECT imbalance.create_organization($1,$2) v',[orgName,randomUUID()]));
  const consent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await exec('friend','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[org,agent,consent,randomUUID()]);
  const invite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,consent,randomUUID()]));
  const employment=C.Id.parse(await exec('friend','SELECT imbalance.accept_invite($1,$2) v',[invite,org]));
  const intent=C.Id.parse(await exec('friend','SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[org,employment,version,JSON.stringify(grants),randomUUID()]));
  await exec('friend','SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[org,employment,intent,randomUUID()]);
  const executionIntent=C.Id.parse(await exec('friend','SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[org,employment,artifact,digest,version,fingerprint,JSON.stringify(grants),JSON.stringify(budget),randomUUID()]));
  const pin=C.Id.parse(await exec('friend','SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[org,employment,executionIntent,randomUUID()]));
  const otherOrgName='M06 second employer '+key.slice(0,8);
  const otherOrg=C.Id.parse(await exec('other','SELECT imbalance.create_organization($1,$2) v',[otherOrgName,randomUUID()]));
  const otherConsent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await exec('other','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[otherOrg,agent,otherConsent,randomUUID()]);
  const otherInvite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,otherConsent,randomUUID()]));
  const otherEmployment=C.Id.parse(await exec('other','SELECT imbalance.accept_invite($1,$2) v',[otherInvite,otherOrg]));
  const work=async(statement:string,args:unknown[]=[])=> (await worker.query<Row>(statement,args)).rows[0]?.v;
  const task=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:'Synthetic M06 feedback task'})]));
  const claim=z.object({runId:C.Id,fence:C.Id,taskId:C.Id,reserved:C.M03Budget}).parse(await work('SELECT imbalance.m03_claim() v'));
  expect(claim.taskId).toBe(task);
  const run=[claim.runId,claim.fence] as const;
  expect(await work('SELECT imbalance.m03_begin_provision($1,$2) v', [...run])).toBe(true);
  expect(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...run,'synthetic-m06-fixture'])).toBe(true);
  const evidence='Synthetic M06 evidence '+randomUUID()+' <script>window.__m06Injected=true</script>';
  expect(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...run,'sample',evidence])).toBe(true);
  const deliverableDigest=C.M05Digest.parse((await owner.query<Row>('SELECT digest FROM imbalance.m03_deliverables WHERE run_id=$1 AND ordinal=1',[claim.runId])).rows[0]?.digest);
  // The sandbox journal is synthetic, never an attested provider call. The
  // production worker functions still enforce exact evidence and terminal state.
  expect(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...run,'submitted',JSON.stringify(claim.reserved),JSON.stringify({sandboxId:'synthetic-m06-fixture',cleanupConfirmed:true,exitCode:0})])).toBe(true);
  return {org,orgName,otherOrg,otherOrgName,otherEmployment,agent,agentName,employment,pin,version,baseline,artifact,task,runId:claim.runId,deliverableDigest,evidence,recordFixture:async(id:string,report:z.infer<typeof C.M06Report>)=>C.M06Evaluation.parse((await evaluator.query<Row>('SELECT imbalance.m06_record_fixture($1,$2::jsonb) v',[id,JSON.stringify(report)])).rows[0]?.v),close};
 }catch(e){await close();throw e}
}

// Real deterministic evaluator over explicitly synthetic observations. The fixture
// receipts are not execution of the selected artifact or real-model evidence.
function syntheticProjection(e:z.infer<typeof C.M06Evaluation>):z.infer<typeof C.M06Report>{
 const baselineBindingDigest=e.baselineBindingDigest;if(!baselineBindingDigest)throw new Error('Missing baseline binding');
 const c=researchFixtureCases().find(f=>f.id==='confirmed-open');if(!c)throw new Error('Missing public synthetic case');
 const suite=publicResearchSuite([c],2),trials:ResearchTrialReceipt[]=[];
 const correct={availability:'open',availabilityCitations:c.captures.filter(x=>x.kind==='notice').map(researchCaptureCitation),payment:'protected',paymentCitations:c.captures.filter(x=>x.kind==='trial_terms').map(researchCaptureCitation),alert:true};
 const incorrect={availability:'unverified',availabilityCitations:[],payment:'unverified',paymentCitations:[],alert:false};
 for(let repeat=0;repeat<2;repeat++){
  trials.push(fixtureReceipt(suite,{evaluationId:e.id,arm:'candidate',bindingDigest:e.bindingDigest,caseId:c.id,repeat},correct));
  trials.push(fixtureReceipt(suite,{evaluationId:e.id,arm:'baseline',bindingDigest:baselineBindingDigest,caseId:c.id,repeat},incorrect));
 }
 const result=evaluateResearchSuite({evaluationId:e.id,suite,candidateBindingDigest:e.bindingDigest,baselineBindingDigest,trials});
 expect(result.verdict).toBe('passed_fixture');expect(result.comparison?.verdict).toBe('inconclusive');
 return result;
}

test('M06 authenticated exact evaluation, synthetic/official separation, feedback and tenant isolation',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
 const f=await fixture();
 try{
  const [creator,employer,other]=await Promise.all(contexts.map(c=>c.newPage()));if(!creator||!employer||!other)throw new Error('Missing page');
  await Promise.all([login(creator,'collaborator'),login(employer,'friend'),login(other,'creator')]);
  const agentPath='/api/v1/agents/'+f.agent,empPath='/api/v1/organizations/'+f.org+'/employments/'+f.employment,otherPath='/api/v1/organizations/'+f.otherOrg+'/employments/'+f.otherEmployment;
  const trustReads:string[]=[];
  creator.on('request',r=>{const path=new URL(r.url()).pathname;if(r.method()==='GET'&&path.endsWith('/trust'))trustReads.push(path)});
  await creator.getByRole('link',{name:'Studio'}).click();
  const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name:f.agentName,exact:true})});
  await expect(agent.getByRole('button',{name:'Manage professional evaluations'})).toBeVisible();expect(trustReads).toEqual([]);
  const read=creator.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname===agentPath+'/trust');
  await agent.getByRole('button',{name:'Manage professional evaluations'}).click();const creatorAuth=(await read).headers()['authorization'];if(!creatorAuth)throw new Error('Missing creator bearer');
  const studio=creator.getByLabel('Creator trust and evaluations');
  await expect(studio.getByText('No evaluation requests yet.')).toBeVisible();expect(trustReads).toEqual([agentPath+'/trust']);
  await expect(studio.getByText('No independently verified career evidence.',{exact:false})).toBeVisible();
  const submit=studio.getByRole('button',{name:'Request exact evaluation'});
  await expect(submit).toBeDisabled();
  await studio.getByLabel('Candidate version').selectOption(f.version);await studio.getByLabel('Candidate artifact').selectOption(f.artifact);await studio.getByLabel('Candidate experience snapshot').selectOption('none');
  await studio.getByLabel('Compare against a separate exact baseline').check();
  await studio.getByLabel('Baseline version').selectOption(f.version);await studio.getByLabel('Baseline artifact').selectOption(f.artifact);await studio.getByLabel('Baseline experience snapshot').selectOption('none');
  await expect(studio.getByText('Candidate and baseline must differ.')).toBeVisible();await expect(submit).toBeDisabled();
  await studio.getByLabel('Baseline version').selectOption(f.baseline);
  const confirm=studio.getByRole('checkbox',{name:/I request evaluation of these exact release bindings/});await expect(submit).toBeDisabled();await confirm.check();await expect(confirm).toBeChecked();
  await studio.getByLabel('Baseline version').selectOption(f.version);await studio.getByLabel('Baseline version').selectOption(f.baseline);
  await expect(studio.getByLabel('Baseline version')).toHaveValue(f.baseline);await expect(confirm).toBeEnabled();await expect(confirm).not.toBeChecked();await expect(submit).toBeDisabled();
  // Exercise renewed approval by keyboard; the first approval above used pointer interaction.
  await confirm.focus();await expect(confirm).toBeFocused();await confirm.press('Space');await expect(confirm).toBeChecked();await expect(submit).toBeEnabled();
  await layout(creator,submit);
  let attempts=0,status=0;
  await creator.route('**'+agentPath+'/evaluations',async route=>{if(route.request().method()!=='POST')return route.continue();attempts++;const result=await route.fetch();status=result.status();await route.abort('failed')});
  creator.once('dialog',d=>void d.accept());await submit.click();
  await expect(studio.getByText(/Outcome unknown/)).toBeVisible();expect(attempts).toBe(1);expect(status).toBeGreaterThanOrEqual(200);expect(status).toBeLessThan(300);await expect(submit).toBeDisabled();
  await creator.unroute('**'+agentPath+'/evaluations');await studio.getByRole('button',{name:'Inspect current trust state'}).click();
  const response=await creator.request.get(agentPath+'/trust',{headers:{Authorization:creatorAuth}});expect(response.status()).toBe(200);
  const profile=C.M06Profile.parse(await response.json());expect(profile.evaluations).toHaveLength(1);
  const e=profile.evaluations[0];if(!e)throw new Error('Missing durable request');
  expect(e.candidate).toEqual({versionId:f.version,artifactId:f.artifact,snapshotId:null});expect(e.baseline).toEqual({versionId:f.baseline,artifactId:f.artifact,snapshotId:null});
  expect(e.status).toBe('blocked_live_verification');expect(e.report).toBeNull();expect(profile.certifications).toEqual([]);
  const card=studio.getByRole('article',{name:'Evaluation '+e.id});await expect(card.getByText('Blocked: live verification unavailable')).toBeVisible();await expect(card.getByText(e.bindingDigest,{exact:true})).toBeVisible();
  const recorded=await f.recordFixture(e.id,syntheticProjection(e));expect(recorded.status).toBe('fixture_evaluated');
  await studio.getByRole('button',{name:'Refresh trust records',exact:true}).click();
  await expect(card.getByText('Synthetic fixture only',{exact:true})).toBeVisible();
  await expect(card.getByText('Synthetic fixture passed',{exact:true})).toBeVisible();
  await expect(card.getByText(/Distinct synthetic cases: 1 · 2 repetitions each · 2 planned trials/)).toBeVisible();
  await expect(card.getByText(/Distinct cases: 1 stable wins, 0 stable losses/)).toBeVisible();
  await expect(card.getByText(/Inconclusive comparison/)).toBeVisible();
  await expect(studio.getByText('No official certifications recorded.')).toBeVisible();
  await expect(studio.getByText(/No independently verified career evidence/)).toBeVisible();

  await openOrg(employer,f.orgName);const trust=employer.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname===empPath+'/trust');
  await employer.getByRole('button',{name:'Review employee trust profile'}).click();const employerAuth=(await trust).headers()['authorization'];if(!employerAuth)throw new Error('Missing employer bearer');
  const employee=employer.getByLabel('Employee competency profile');
  await expect(employee.getByText('Synthetic fixture only',{exact:true})).toBeVisible();await expect(employee.getByText(/Certified upgrade and rollback unavailable/)).toBeVisible();await expect(employee.getByRole('button',{name:'Approve certified release'})).toBeDisabled();
  await employee.getByRole('button',{name:'Review deliverables and feedback'}).click();const feedback=employee.getByLabel('Employer deliverable feedback');
  await expect(feedback.getByText('No employer feedback records.')).toBeVisible();
  const write=feedback.getByRole('button',{name:'Record employer feedback'});await expect(write).toBeDisabled();
  await feedback.getByLabel('Terminal task').selectOption(f.task);
  const evidenceKey=f.runId+':1:'+f.deliverableDigest;
  await feedback.getByRole('combobox',{name:/^Exact deliverable/}).selectOption(evidenceKey);
  await expect(feedback.getByLabel('Exact feedback evidence').getByText(f.evidence,{exact:true})).toBeVisible();
  expect(await employer.evaluate(()=>Reflect.has(window,'__m06Injected'))).toBe(false);
  const formDecision=feedback.getByLabel('Feedback decision');await formDecision.selectOption('accepted');await expect(write).toBeDisabled();
  await feedback.getByLabel(/I reviewed this exact deliverable/).check();await layout(employer,write);
  const forged=await employer.request.post(empPath+'/feedback',{headers:{Authorization:employerAuth,'Idempotency-Key':randomUUID()},data:{runId:f.runId,ordinal:1,digest:'0'.repeat(64),decision:'accepted',expectedRevision:0}});expect([404,409]).toContain(forged.status());
  employer.once('dialog',d=>void d.accept());await write.click();
  await expect(feedback.getByText('Accepted by employer · revision 1',{exact:true})).toBeVisible();
  const stale=await employer.request.post(empPath+'/feedback',{headers:{Authorization:employerAuth,'Idempotency-Key':randomUUID()},data:{runId:f.runId,ordinal:1,digest:f.deliverableDigest,decision:'rejected',expectedRevision:0}});expect(stale.status()).toBe(409);
  await feedback.getByRole('combobox',{name:/^Exact deliverable/}).selectOption(evidenceKey);await formDecision.selectOption('correction_requested');await expect(write).toBeDisabled();await feedback.getByLabel(/I reviewed this exact deliverable/).check();
  // Changing the assessment invalidates the previous confirmation.
  await formDecision.selectOption('disputed');await expect(write).toBeDisabled();await feedback.getByLabel(/I reviewed this exact deliverable/).check();
  let feedbackAttempts=0,feedbackStatus=0;
  await employer.route('**'+empPath+'/feedback',async route=>{if(route.request().method()!=='POST')return route.continue();feedbackAttempts++;const result=await route.fetch();feedbackStatus=result.status();await route.abort('failed')});
  employer.once('dialog',d=>void d.accept());await write.click();
  await expect(feedback.getByText(/Outcome unknown/)).toBeVisible();expect(feedbackAttempts).toBe(1);expect(feedbackStatus).toBeGreaterThanOrEqual(200);expect(feedbackStatus).toBeLessThan(300);await expect(write).toBeDisabled();
  await employer.unroute('**'+empPath+'/feedback');await feedback.getByRole('button',{name:'Inspect current trust state'}).click();
  await expect(feedback.getByText('Disputed · revision 2',{exact:true})).toBeVisible();
  await expect(feedback.getByText('Accepted by employer · revision 1',{exact:true})).toBeVisible();
  const history=C.M06FeedbackList.parse(await (await employer.request.get(empPath+'/feedback',{headers:{Authorization:employerAuth}})).json());expect(history.items.map(r=>r.revision).sort()).toEqual([1,2]);
  const trustResult=C.M06Profile.parse(await (await employer.request.get(empPath+'/trust',{headers:{Authorization:employerAuth}})).json());
  expect(trustResult.career).toEqual({verifiedSuccesses:0,verifiedFailures:0,securityIncidents:0,appropriateRefusals:0});expect(trustResult.certifications).toEqual([]);
  const deniedUpgrade=await employer.request.post(empPath+'/upgrade',{headers:{Authorization:employerAuth,'Idempotency-Key':randomUUID()},data:{candidate:e.candidate,certificateId:randomUUID(),expectedPinId:f.pin,expectedEmploymentRevision:1}});expect([404,503]).toContain(deniedUpgrade.status());
  const current=C.M03Execution.parse(await (await employer.request.get(empPath+'/execution',{headers:{Authorization:employerAuth}})).json());expect(current.pin?.id).toBe(f.pin);

  await openOrg(other,f.otherOrgName);const secondRead=other.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname===otherPath+'/trust');await other.getByRole('button',{name:'Review employee trust profile'}).click();const otherAuth=(await secondRead).headers()['authorization'];if(!otherAuth)throw new Error('Missing second employer bearer');
  const second=other.getByLabel('Employee competency profile');await second.getByRole('button',{name:'Review deliverables and feedback'}).click();await expect(second.getByText('No employer feedback records.')).toBeVisible();
  for(const path of [empPath+'/trust',empPath+'/feedback',empPath+'/tasks/'+f.task])expect((await other.request.get(path,{headers:{Authorization:otherAuth}})).status()).toBe(404);
  expect((await creator.request.get(empPath+'/feedback',{headers:{Authorization:creatorAuth}})).status()).toBe(404);
  expect((await employer.request.get(agentPath+'/trust',{headers:{Authorization:employerAuth}})).status()).toBe(404);
  expect((await employer.request.post(agentPath+'/evaluations',{headers:{Authorization:employerAuth,'Idempotency-Key':randomUUID()},data:{candidate:e.candidate,baseline:e.baseline}})).status()).toBe(404);
  const cross=await other.request.post(otherPath+'/feedback',{headers:{Authorization:otherAuth,'Idempotency-Key':randomUUID()},data:{runId:f.runId,ordinal:1,digest:f.deliverableDigest,decision:'accepted',expectedRevision:0}});expect(cross.status()).toBe(404);
  await expect(second.getByText(f.evidence,{exact:false})).toHaveCount(0);
  await studio.getByRole('button',{name:'Refresh trust records',exact:true}).click();await expect(studio.getByText(f.evidence,{exact:false})).toHaveCount(0);await expect(studio.getByText(/No independently verified career evidence/)).toBeVisible();
  const creatorProfile=await creator.request.get(agentPath+'/trust',{headers:{Authorization:creatorAuth}});expect(creatorProfile.status()).toBe(200);const raw=await creatorProfile.json();expect(JSON.stringify(raw)).not.toContain(f.org);expect(JSON.stringify(raw)).not.toContain(f.runId);expect(JSON.stringify(raw)).not.toContain(f.evidence);
 }finally{await Promise.all([f.close(),...contexts.map(c=>c.close())])}
});
