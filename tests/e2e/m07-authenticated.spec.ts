import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
import {z} from 'zod';
import {selectRecentWork} from '../../frontend/src/work-hierarchy.js';

async function login(page:Page,actor:'collaborator'|'friend'|'creator'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 await page.getByRole('button',{name:'Sign in as '+actor}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function openOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByRole('link',{name:name+' owner',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()}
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
 const owner=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_MIGRATION_DATABASE_URL','imbalance_migrator')});
 const exec=async(actor:'creator'|'friend'|'other',statement:string,args:unknown[]=[])=>{
  const db=await app.connect();
  try{await db.query('BEGIN');await db.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,actor==='creator'?syntheticCreator:actor==='friend'?'fixture-friend':'fixture-creator']);await db.query('SELECT imbalance.register_actor()');const result=await db.query<Row>(statement,args);await db.query('COMMIT');return result.rows[0]?.v}
  catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
 };
 const close=()=>Promise.all([app.end(),worker.end(),owner.end()]);
 try{
  const key=randomUUID(),agentName='Research Associate '+key.slice(0,8),orgName='Northstar Research '+key.slice(0,8);
  const agent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  const artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40),repository='fixture/m07-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  const grants=['research.read'],budget={maxCostMicros:100000,maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxComputeSeconds:1200,maxStorageBytes:100000};
  const config={role:'Growth & Research',instructions:'Test M07 browser controls',responsibilities:['One'],procedures:['One'],capabilities:grants,limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
  // M05/M06 already consumed four probes for this real synthetic creator in
  // the full regression database. M07's two independent viewport identities
  // can legitimately share the same creator-owned, currently validated fixture
  // provider connection. Do not bypass, reset or weaken the five-probe limit.
  const available=await owner.query<Row>("SELECT id FROM imbalance.provider_connections WHERE creator_id=$1 AND name='M07 Workspace Fixture Provider' AND provider='openrouter' AND model='fixture/model' AND endpoint='fixture/region' AND revision=1 AND state='ready' AND validated_at<=clock_timestamp() AND validated_at>clock_timestamp()-interval '15 minutes'",[creator]);
  if(available.rows.length>1)throw new Error('Ambiguous verified M07 fixture provider');
  const cred=available.rows[0]?C.Id.parse(available.rows[0].id):randomUUID();
  if(available.rows.length===0){
   await exec('creator','SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'M07 Workspace Fixture Provider','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
   const probe=randomUUID();
   expect(await exec('creator','SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe])).toBe(true);
   await exec('creator',"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
  }
  const probes=(await owner.query<Row>("SELECT count(*)::integer AS n FROM imbalance.provider_probes WHERE creator_id=$1 AND started_at>=clock_timestamp()-interval '1 day'",[creator])).rows[0]?.n;
  expect(typeof probes).toBe('number');expect(Number(probes)).toBeLessThanOrEqual(5);
  const version=C.Id.parse(await exec('creator','SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,JSON.stringify(config),randomUUID()]));
  const fingerprint=z.string().regex(/^[a-f0-9]{64}$/).parse((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
  await exec('creator','SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,version,fingerprint]);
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
  const otherOrgName='M07 second employer '+key.slice(0,8);
  const otherOrg=C.Id.parse(await exec('other','SELECT imbalance.create_organization($1,$2) v',[otherOrgName,randomUUID()]));
  const otherConsent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await exec('other','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[otherOrg,agent,otherConsent,randomUUID()]);
  const otherInvite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,otherConsent,randomUUID()]));
  const otherEmployment=C.Id.parse(await exec('other','SELECT imbalance.accept_invite($1,$2) v',[otherInvite,otherOrg]));
  const work=async(statement:string,args:unknown[]=[])=> (await worker.query<Row>(statement,args)).rows[0]?.v;
  const task=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:'Synthetic M07 feedback task'})]));
  const claim=z.object({runId:C.Id,fence:C.Id,taskId:C.Id,reserved:C.M03Budget}).parse(await work('SELECT imbalance.m03_claim() v'));
  expect(claim.taskId).toBe(task);
  const run=[claim.runId,claim.fence] as const;
  expect(await work('SELECT imbalance.m03_begin_provision($1,$2) v', [...run])).toBe(true);
  expect(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...run,'synthetic-m07-fixture'])).toBe(true);
  const evidence='Synthetic M07 evidence '+randomUUID()+' <script>window.__m07Injected=true</script>';
  expect(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...run,'sample',evidence])).toBe(true);
  const deliverableDigest=C.M05Digest.parse((await owner.query<Row>('SELECT digest FROM imbalance.m03_deliverables WHERE run_id=$1 AND ordinal=1',[claim.runId])).rows[0]?.digest);
  // The sandbox journal is synthetic, never an attested provider call. The
  // production worker functions still enforce exact evidence and terminal state.
  expect(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...run,'submitted',JSON.stringify(claim.reserved),JSON.stringify({sandboxId:'synthetic-m07-fixture',cleanupConfirmed:true,exitCode:0})])).toBe(true);
  // Four real cancelled tasks exercise the UI02 three-row cap without
  // leaving pending work that could interfere with the next fixture's claim.
  for(const objective of ['Review research sources','Check the briefing outline','Prepare lead criteria','Inspect repository evidence']){
   const cancelled=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'assignment',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({objective,acceptanceCriteria:['Fixture only'],payload:{}})]));
   expect(await exec('friend','SELECT imbalance.m03_cancel($1,$2,$3) v',[org,employment,cancelled])).toBe(true);
  }
  return {org,orgName,otherOrg,otherOrgName,otherEmployment,agent,agentName,employment,pin,version,artifact,task,runId:claim.runId,deliverableDigest,evidence,close};
 }catch(e){await close();throw e}
}

test('M07 real employer records, exact follow-up reconciliation, notifications, offline and scope isolation',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true,serviceWorkers:'block'})));
 const f=await fixture();
 try{
  const [employer,other,creator]=await Promise.all(contexts.map(c=>c.newPage()));if(!employer||!other||!creator)throw new Error('Missing browser page');
  const base='/api/v1/organizations/'+f.org+'/employments/'+f.employment,workspace='/org/'+f.org+'/employee/'+f.employment;
  const otherMe=other.waitForRequest(r=>new URL(r.url()).pathname==='/api/v1/me'),creatorMe=creator.waitForRequest(r=>new URL(r.url()).pathname==='/api/v1/me');
  await Promise.all([login(employer,'friend'),login(other,'creator'),login(creator,'collaborator')]);
  const otherToken=(await otherMe).headers()['authorization'],creatorToken=(await creatorMe).headers()['authorization'];if(!otherToken||!creatorToken)throw new Error('Missing authenticated identities');
  // Capture authentication from the actual application requests, never invent a token.
  const current=employer.waitForRequest(r=>new URL(r.url()).pathname===base+'/workspace');
  await openOrg(employer,f.orgName);
  const overview=employer.getByRole('article',{name:'Selected employee work status'});
  const tree=employer.getByRole('article',{name:'Organization structure'});
  await expect(tree.getByRole('button',{name:new RegExp(f.agentName)})).toHaveAttribute('aria-pressed','true');
  await expect(tree.getByText('Active employment',{exact:true})).toBeVisible();
  await expect(overview.getByLabel('Completed execution: 1')).toBeVisible();
  await expect(overview.getByLabel('Incomplete: 4')).toBeVisible();
  const incomplete=overview.getByRole('region',{name:'Incomplete',exact:true});
  await expect(incomplete.locator('.task-list li')).toHaveCount(3);
  await expect(incomplete.getByRole('link',{name:'View all recent work'})).toBeVisible();
  await expect(overview.getByText('Submitted, not independently verified.',{exact:true})).toBeVisible();
  await expect(overview.getByText('Execution unavailable',{exact:true})).toBeVisible();
  const node=tree.getByRole('button',{name:new RegExp(f.agentName)});await layout(employer,node);
  await node.focus();await expect(node).toBeFocused();await node.press('Enter');await expect(node).toHaveAttribute('aria-pressed','true');
  await employer.evaluate(()=>document.documentElement.style.fontSize='200%');
  await expect.poll(()=>employer.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  await employer.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  // A returned dashboard for another employment must be hidden even though it
  // otherwise has a valid shape. The genuine scoped API response is modified
  // only in the browser transport for this adversarial check.
  await employer.route('**'+base+'/workspace',async r=>{const real=await r.fetch();expect(real.ok()).toBe(true);const original=C.M07Dashboard.parse(await real.json());await r.fulfill({response:real,json:{...original,employmentId:f.otherEmployment}})}, {times:1});
  await overview.getByRole('button',{name:'Refresh work status'}).click();
  await expect(overview.getByText('Work status could not be refreshed.')).toBeVisible();
  await expect(overview.getByLabel('Completed execution: 1')).toHaveCount(0);
  await overview.getByRole('button',{name:'Refresh work status'}).click();
  await expect(overview.getByLabel('Completed execution: 1')).toBeVisible();
  await contexts[0]!.setOffline(true);
  await expect(employer.getByText('Offline. Workspace records are hidden until you reconnect.')).toBeVisible();
  await expect(tree).toHaveCount(0);await expect(overview).toHaveCount(0);
  await contexts[0]!.setOffline(false);await expect(overview.getByLabel('Completed execution: 1')).toBeVisible();
  await employer.getByRole('link',{name:'Open employee workspace',exact:true}).click();
  const token=(await current).headers()['authorization'];if(!token)throw new Error('Missing bearer authorization');
  await expect(employer.getByText('Runtime unavailable',{exact:true})).toBeVisible();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await layout(employer,employer.getByRole('button',{name:'Chat',exact:true}));
  const chatNav=employer.getByRole('button',{name:'Chat',exact:true});await chatNav.focus();await expect(chatNav).toBeFocused();await chatNav.press('Enter');
  await expect(chatNav).toHaveAttribute('aria-current','page');
  await expect(employer.getByText('Synthetic M07 feedback task',{exact:true})).toBeVisible();
  await employer.getByRole('button',{name:'View response and evidence',exact:true}).click();
  await expect(employer.getByText(f.evidence,{exact:true})).toBeVisible();
  expect(await employer.evaluate(()=>('__m07Injected' in window))).toBe(false);
  await employer.getByRole('button',{name:'Use as follow-up',exact:true}).click();
  await expect(employer.getByText('Follow-up evidence: '+f.deliverableDigest,{exact:true})).toBeVisible();
  await employer.getByLabel('Message',{exact:true}).fill('Please clarify the submitted evidence.');
  const send=employer.getByRole('button',{name:'Queue message',exact:true});
  await expect(send).toBeEnabled();
  // Simulate a lost response after the real server committed. Do not mock the operation.
  const sent:{key:string|undefined;body:string|null}[]=[];
  await employer.route('**'+base+'/conversation',async route=>{
   if(route.request().method()!=='POST'){await route.continue();return;}
   sent.push({key:route.request().headers()['idempotency-key'],body:route.request().postData()});
   if(sent.length===1){const response=await route.fetch();expect(response.ok()).toBe(true);await route.abort('failed');return;}
   await route.continue();
  });
  await send.click();
  await expect(employer.getByText('Submission outcome unknown.',{exact:false})).toBeVisible();
  expect(sent).toHaveLength(1);expect(sent[0]?.key).toBeTruthy();
  const body=C.M07Send.parse(JSON.parse(sent[0]!.body!));
  expect(body.parent).toEqual({taskId:f.task,runId:f.runId,ordinal:1,digest:f.deliverableDigest});
  employer.once('dialog',d=>void d.accept());
  await employer.getByRole('button',{name:'Reconcile exact request'}).click();
  await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);
  await expect(employer.getByText('Please clarify the submitted evidence.',{exact:true})).toHaveCount(1);
  await expect(employer.getByText('Queued — not executed',{exact:true})).toBeVisible();
  const records=await employer.request.get(base+'/conversation',{headers:{authorization:token}});
  expect(records.ok()).toBe(true);
  const data=C.M07ChatPage.parse(await records.json());
  const committed=data.items.find(m=>m.task.eventId===body.eventId);expect(committed).toBeDefined();
  expect(data.items.filter(m=>m.task.eventId===body.eventId)).toHaveLength(1);
  // No local queued writes when disconnected; real SSE must re-establish authority.
  await contexts[0]!.setOffline(true);
  await expect(employer.getByText('Offline. Workspace records are hidden',{exact:false})).toBeVisible();
  await expect(employer.getByText('Please clarify the submitted evidence.',{exact:true})).toHaveCount(0);
  await contexts[0]!.setOffline(false);
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected',{timeout:20000});
  expect(sent).toHaveLength(2);
  await employer.getByRole('button',{name:'Notifications',exact:true}).click();
  await expect(employer.getByRole('heading',{name:'Notifications',exact:true})).toBeVisible();
  await expect(employer.getByText('External notification delivery is disabled.',{exact:false})).toBeVisible();
  const prefs=employer.getByRole('button',{name:'Save notification preferences'});
  await employer.getByLabel('Time zone',{exact:true}).fill('Africa/Lagos');
  await prefs.click();await expect(employer.getByText('Request acknowledged.',{exact:false})).toBeVisible();
  await expect(employer.getByLabel('Time zone',{exact:true})).toHaveValue('Africa/Lagos');
  const mark=employer.getByRole('button',{name:'Mark displayed notifications read'});await expect(mark).toBeEnabled();await mark.click();
  await expect(employer.getByText('0 unread',{exact:true})).toBeVisible();
  if(!committed)throw new Error('No committed follow-up.');
  const exactTask=committed.task.id;
  // A schema-valid conversation response with a substituted event identity
  // may not supply this task's title. Recovery must read the original record.
  await employer.route('**'+base+'/conversation',async route=>{const real=await route.fetch();expect(real.ok()).toBe(true);const original=C.M07ChatPage.parse(await real.json());await route.fulfill({response:real,json:{...original,items:original.items.map(record=>record.task.id===exactTask?{...record,task:{...record.task,eventId:randomUUID()},message:'Substituted title'}:record)}})},{times:1});
  await employer.getByRole('link',{name:'← '+f.orgName,exact:true}).click();
  await expect(overview.getByLabel('Pending: 1')).toBeVisible();
  const pendingBand=overview.getByRole('region',{name:'Pending',exact:true});
  await expect(pendingBand.getByText('Queued · not executed · Title unavailable',{exact:true})).toBeVisible();
  await expect(pendingBand.getByText('Substituted title',{exact:true})).toHaveCount(0);
  await overview.getByRole('button',{name:'Refresh work status'}).click();
  const pendingTask=overview.getByRole('link',{name:/Please clarify the submitted evidence/});
  await expect(pendingTask.locator('.task-title')).toHaveText('Please clarify the submitted evidence.');
  await expect(pendingBand.getByText(/previousDeliverable/)).toHaveCount(0);
  if(process.env.UI02_PREVIEW==='1')await employer.locator('.organization-overview').screenshot({path:testInfo.outputPath('ui02-pending.png')});
  await pendingTask.click();
  await expect(employer.getByRole('button',{name:'Work',exact:true})).toHaveAttribute('aria-current','page');
  await expect(employer.getByRole('heading',{name:'Task evidence',exact:true})).toBeVisible();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  const work=employer.locator('.m02-card').filter({hasText:'message · Queued — not executed'});
  await expect(work).toHaveCount(1);
  employer.once('dialog',d=>void d.accept());await work.getByRole('button',{name:'Cancel work'}).click();
  await expect(employer.getByText('message · Cancelled',{exact:true})).toBeVisible();
  await employer.getByRole('button',{name:'Review employee trust profile'}).click();
  await employer.getByRole('button',{name:'Review deliverables and feedback'}).click();
  const feedback=employer.getByLabel('Employer deliverable feedback');
  await expect(feedback.getByText('No employer feedback records.')).toBeVisible();
  await feedback.getByLabel('Terminal task').selectOption(f.task);
  await feedback.getByRole('combobox',{name:/^Exact deliverable/}).selectOption(f.runId+':1:'+f.deliverableDigest);
  await expect(feedback.getByLabel('Exact feedback evidence').getByText(f.evidence,{exact:true})).toBeVisible();
  await feedback.getByLabel('Feedback decision').selectOption('correction_requested');
  const feedbackWrite=feedback.getByRole('button',{name:'Record employer feedback'});
  await expect(feedbackWrite).toBeDisabled();
  await feedback.getByLabel(/I reviewed this exact deliverable/).check();
  await layout(employer,feedbackWrite);
  employer.once('dialog',d=>void d.accept());await feedbackWrite.click();
  await expect(feedback.getByText('Correction requested · revision 1',{exact:true})).toBeVisible();
  await expect(feedback.getByText('Employer assessment, not independently verified credit.',{exact:false})).toBeVisible();
  const feedbackResponse=await employer.request.get(base+'/feedback',{headers:{authorization:token}});expect(feedbackResponse.ok()).toBe(true);
  const feedbackRecords=C.M06FeedbackList.parse(await feedbackResponse.json());
  expect(feedbackRecords.items).toHaveLength(1);
  expect(feedbackRecords.items[0]).toMatchObject({runId:f.runId,ordinal:1,digest:f.deliverableDigest,decision:'correction_requested',revision:1});

  // Ensure other employer and creator cannot read scoped records or SSE endpoints.
  for(const [unauthorized,auth] of [[other,otherToken],[creator,creatorToken]] as const){
   // The application uses in-memory access tokens; a full navigation signs the
   // actor out. Manipulate the client route while their real session is active.
   await unauthorized.evaluate(path=>{history.pushState(null,'',path);window.dispatchEvent(new PopStateEvent('popstate'));},workspace);
   await expect(unauthorized.getByText('Workspace unavailable.',{exact:true})).toBeVisible();
   for(const path of ['/workspace','/conversation','/notifications','/events']){
    const response=await unauthorized.request.get(base+path,{headers:{authorization:auth},timeout:10000});
    expect(response.status()).toBe(404);
   }
   await expect(unauthorized.getByText(f.evidence,{exact:true})).toHaveCount(0);
  }
  // Real API history survives application reload, and no fake response appears.
  await employer.reload();await expect(employer.getByRole('button',{name:'Sign in securely'})).toBeVisible();
  await login(employer,'friend');await openOrg(employer,f.orgName);await employer.getByRole('link',{name:'Open employee workspace',exact:true}).click();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await employer.getByRole('button',{name:'Chat',exact:true}).click();
  await expect(employer.getByText('Please clarify the submitted evidence.',{exact:true})).toHaveCount(1);
  await employer.getByRole('link',{name:'← '+f.orgName,exact:true}).click();
  await expect(overview.getByLabel('Incomplete: 5')).toBeVisible();
  await expect(overview.getByLabel('Pending: 0')).toBeVisible();
  await expect(overview.getByLabel('Completed execution: 1')).toBeVisible();
  await expect(overview.getByRole('link',{name:/Please clarify the submitted evidence/}).locator('.task-title')).toHaveText('Please clarify the submitted evidence.');
  if(process.env.UI02_PREVIEW==='1')await employer.locator('.organization-overview').screenshot({path:testInfo.outputPath('ui02-incomplete.png')});
 }finally{await Promise.all(contexts.map(c=>c.close()));await f.close();}
});


test('UI02 mixed task states preserve server recency except unresolved reconciliation',()=>{
 const row=(state:C.M03TaskSummary['state'],day:number):C.M03TaskSummary=>{const at=new Date(Date.UTC(2026,11,day)).toISOString();return C.M03TaskSummary.parse({id:randomUUID(),pinId:randomUUID(),eventId:randomUUID(),kind:'assignment',state,createdAt:at,updatedAt:at,cancelRequested:false})};
 const queued=row('queued',27),running1=row('running',26),running2=row('running',25),running3=row('running',24);
 const cancelled=row('cancelled',23),failed=row('failed',22),cancelled2=row('cancelled',21),uncertain=row('reconciliation_required',20);
 const records=[queued,running1,running2,running3,cancelled,failed,cancelled2,uncertain];
 expect(selectRecentWork(records,['running','queued'],false).map(t=>t.id)).toEqual([queued.id,running1.id,running2.id]);
 expect(selectRecentWork(records,['reconciliation_required','failed','cancelled'],true).map(t=>t.id)).toEqual([uncertain.id,cancelled.id,failed.id]);
});
