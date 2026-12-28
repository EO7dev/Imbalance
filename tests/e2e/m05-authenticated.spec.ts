import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
import {z} from 'zod';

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
 const owner=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_MIGRATION_DATABASE_URL','imbalance_migrator')});
 const exec=async(actor:'creator'|'friend'|'other',statement:string,args:unknown[]=[])=>{
  const db=await app.connect();
  try{await db.query('BEGIN');await db.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,actor==='creator'?syntheticCreator:actor==='friend'?'fixture-friend':'fixture-creator']);await db.query('SELECT imbalance.register_actor()');const result=await db.query<Row>(statement,args);await db.query('COMMIT');return result.rows[0]?.v}
  catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
 };
 const close=()=>Promise.all([app.end(),worker.end(),owner.end()]);
 try{
  const key=randomUUID(),agentName='M05 approval fixture '+key.slice(0,8),orgName='M05 grant fixture '+key.slice(0,8);
  const agent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40),repository='fixture/m05-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  const grants=['research.read'],budget={maxCostMicros:100000,maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxComputeSeconds:1200,maxStorageBytes:100000};
  const config={role:'Fixture',instructions:'Test M05 browser controls',responsibilities:['One'],procedures:['One'],capabilities:grants,limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
  await exec('creator','SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'Fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
  const probe=randomUUID();
  await exec('creator','SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe]);
  await exec('creator',"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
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
  const otherOrgName='M05 second employer '+key.slice(0,8);
  const otherOrg=C.Id.parse(await exec('other','SELECT imbalance.create_organization($1,$2) v',[otherOrgName,randomUUID()]));
  const otherConsent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await exec('other','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[otherOrg,agent,otherConsent,randomUUID()]);
  const otherInvite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,otherConsent,randomUUID()]));
  const otherEmployment=C.Id.parse(await exec('other','SELECT imbalance.accept_invite($1,$2) v',[otherInvite,otherOrg]));
  const work=async(statement:string,args:unknown[]=[])=> (await worker.query<Row>(statement,args)).rows[0]?.v;
  const task=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:'Synthetic learning fixture task'})]));
  const claim=z.object({runId:C.Id,fence:C.Id,taskId:C.Id,reserved:C.M03Budget}).parse(await work('SELECT imbalance.m03_claim() v'));
  expect(claim.taskId).toBe(task);
  const run=[claim.runId,claim.fence] as const;
  expect(await work('SELECT imbalance.m03_begin_provision($1,$2) v', [...run])).toBe(true);
  expect(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...run,'synthetic-learning-fixture'])).toBe(true);
  const privateProcedure='Synthetic private procedure <script>window.__m05Injected=true</script>';
  const evidence='Synthetic source evidence '+randomUUID();
  expect(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...run,'sample',evidence])).toBe(true);
  const receipt=C.M05ProposalReceipt.parse(await work('SELECT imbalance.m05_propose($1,$2,2,$3::jsonb) v',[...run,JSON.stringify({content:{topic:'source-validation',applicability:['research'],procedure:[privateProcedure],exceptions:['Unknown inputs'],confidence:70,expiresAt:null},evidenceOrdinal:1,supersedes:null})]));
  // The sandbox journal is synthetic, never an attested provider call. The
  // production worker functions still enforce exact evidence and terminal state.
  expect(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...run,'submitted',JSON.stringify(claim.reserved),JSON.stringify({sandboxId:'synthetic-learning-fixture',cleanupConfirmed:true,exitCode:0})])).toBe(true);
  return {org,orgName,otherOrg,otherOrgName,otherEmployment,agent,agentName,employment,pin,lesson:receipt.id,privateProcedure,evidence,close};
 }catch(e){await close();throw e}
}

test('M05 authenticated private memory, quarantined lesson review, generalized transfer and explicit snapshot adoption',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
 const f=await fixture();
 try{
  const [creator,employer,other]=await Promise.all(contexts.map(c=>c.newPage()));if(!creator||!employer||!other)throw new Error('Missing page');
  await Promise.all([login(creator,'collaborator'),login(employer,'friend'),login(other,'creator')]);
  await openOrg(employer,f.orgName);
  // Exercise the real API, including a lost reply after actual commit.
  const orgPath='/api/v1/organizations/'+f.org+'/memory',empBase='/api/v1/organizations/'+f.org+'/employments/'+f.employment;
  const orgRead=employer.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname===orgPath);
  await employer.getByRole('button',{name:'Manage organization memory'}).click();
  const auth=(await orgRead).headers()['authorization'];if(!auth)throw new Error('Missing employer bearer');
  const orgPanel=employer.getByLabel('Organization memory controls');
  await expect(orgPanel.getByText('No memory records.')).toBeVisible();
  const secret='Synthetic private office decision '+randomUUID();
  await orgPanel.getByLabel('Memory key').fill('business-decision');
  await orgPanel.getByLabel('Memory kind').selectOption('decision');
  await orgPanel.getByLabel('Memory text').fill(secret);
  await orgPanel.getByLabel('Memory tags (comma separated)').fill('planning');
  const add=orgPanel.getByRole('button',{name:'Create memory',exact:true});await layout(employer,add);
  let attempts=0,status=0;
  await employer.route('**'+orgPath,async route=>{if(route.request().method()!=='POST')return route.continue();attempts++;const response=await route.fetch();status=response.status();await route.abort('failed')});
  await add.click();await expect(orgPanel.getByText(/Outcome unknown/)).toBeVisible();expect(attempts).toBe(1);expect(status).toBeGreaterThanOrEqual(200);expect(status).toBeLessThan(300);await expect(add).toBeDisabled();
  await employer.unroute('**'+orgPath);await orgPanel.getByRole('button',{name:'Inspect current learning state'}).click();
  const record1=orgPanel.getByRole('article',{name:'Memory business-decision revision 1'});await expect(record1.getByText(secret,{exact:true})).toBeVisible();
  const getMemory=async(path:string)=>{const response=await employer.request.get(path,{headers:{Authorization:auth}});expect(response.status()).toBe(200);return z.strictObject({items:z.array(C.M05Memory)}).parse(await response.json()).items};
  const initial=(await getMemory(orgPath))[0];if(!initial)throw new Error('No durable memory record');expect(initial.revision).toBe(1);
  await record1.getByRole('button',{name:'Correct memory'}).click();await orgPanel.getByLabel('Memory text').fill(secret+' corrected');await orgPanel.getByRole('button',{name:'Save corrected memory'}).click();
  const record2=orgPanel.getByRole('article',{name:'Memory business-decision revision 2'});await expect(record2.getByText(secret+' corrected',{exact:true})).toBeVisible();
  const stale=await employer.request.post(orgPath+'/'+initial.id+'/revoke',{headers:{Authorization:auth,'Idempotency-Key':randomUUID()},data:{expectedRevision:1}});expect([404,409]).toContain(stale.status());
  employer.once('dialog',d=>void d.accept());await record2.getByRole('button',{name:'Revoke memory'}).click();await expect(orgPanel.getByRole('article',{name:'Memory business-decision revision 3'}).getByText('revoked',{exact:true})).toBeVisible();
  const m=(await getMemory(orgPath))[0];expect(m?.revision).toBe(3);expect(m?.revoked).toBe(true);
  await employer.getByRole('button',{name:'Manage employment memory'}).click();const empPanel=employer.getByLabel('Employment memory controls');await expect(empPanel.getByText('No memory records.')).toBeVisible();
  await empPanel.getByLabel('Memory key').fill('working-note');await empPanel.getByLabel('Memory text').fill('Synthetic employment-only working note');await empPanel.getByRole('button',{name:'Create memory',exact:true}).click();
  await expect(empPanel.getByRole('article',{name:'Memory working-note revision 1'})).toBeVisible();expect((await getMemory(empBase+'/memory'))[0]?.scope).toBe('employment');

  await openOrg(other,f.otherOrgName);const otherBase='/api/v1/organizations/'+f.otherOrg+'/employments/'+f.otherEmployment;
  const otherRead=other.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname===otherBase+'/memory');
  await other.getByRole('button',{name:'Manage employment memory'}).click();const otherAuth=(await otherRead).headers()['authorization'];if(!otherAuth)throw new Error('Missing second employer bearer');
  const otherPanel=other.getByLabel('Employment memory controls');await expect(otherPanel.getByText('No memory records.')).toBeVisible();
  for(const url of [orgPath,empBase+'/memory',empBase+'/lessons',empBase+'/transfers'])expect((await other.request.get(url,{headers:{Authorization:otherAuth}})).status()).toBe(404);
  await expect(otherPanel.getByText('Synthetic employment-only working note',{exact:true})).toHaveCount(0);
  const offerReads:string[]=[];
  creator.on('request',r=>{const path=new URL(r.url()).pathname;if(r.method()==='GET'&&/^\/api\/v1\/agents\/[^/]+\/invites$/.test(path))offerReads.push(path);});
  await creator.getByRole('link',{name:'Studio'}).click();
  const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name:f.agentName,exact:true})});
  const creatorRead=creator.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname==='/api/v1/agents/'+f.agent+'/transfers');
  await agent.getByRole('button',{name:'Manage professional experience'}).click();
  const creatorAuth=(await creatorRead).headers()['authorization'];if(!creatorAuth)throw new Error('Missing creator bearer');
  const studio=creator.getByLabel('Creator experience management');await expect(studio.getByText('No generalized knowledge transfers.')).toBeVisible();
  // Studio must not eagerly load all historical agent invitation lists.
  expect(offerReads).toEqual([]);
  const exactOffers='/api/v1/agents/'+f.agent+'/invites';
  const readOffer=creator.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===exactOffers);
  await agent.getByRole('button',{name:'View employment offer history'}).click();
  expect((await readOffer).status()).toBe(200);
  expect(offerReads).toEqual([exactOffers]);
  for(const url of [orgPath,empBase+'/memory',empBase+'/lessons',empBase+'/transfers'])expect((await creator.request.get(url,{headers:{Authorization:creatorAuth}})).status()).toBe(404);
  await expect(studio.getByText(secret,{exact:false})).toHaveCount(0);
  await expect(studio.getByText(f.privateProcedure,{exact:false})).toHaveCount(0);

  // The UI displays the untrusted lesson literally, with no script execution.
  await employer.getByRole('button',{name:'Review local lessons and transfers'}).click();
  const lessonPanel=employer.getByLabel('Employment lesson review'),lesson=lessonPanel.getByRole('article',{name:'Lesson '+f.lesson});
  await expect(lesson.getByText('quarantined',{exact:true})).toBeVisible();
  await expect(lesson.getByText(f.privateProcedure,{exact:true})).toBeVisible();
  expect(await employer.evaluate(()=>Reflect.has(window,'__m05Injected'))).toBe(false);
  await lesson.getByLabel('Review feedback').fill('Inspected synthetic source evidence; narrowly applicable.');
  const validate=lesson.getByRole('button',{name:'Validate local lesson'});await expect(validate).toBeDisabled();
  await lesson.getByLabel(/I inspected the exact source run and evidence/).check();await layout(employer,validate);
  employer.once('dialog',d=>void d.accept());await validate.click();await expect(lesson.getByText('validated',{exact:true})).toBeVisible();
  await lessonPanel.getByLabel('Validated source lesson').selectOption(f.lesson);await lessonPanel.getByLabel('Generalized technique').selectOption('verify-source');await lessonPanel.getByLabel('Generalized context').selectOption('research');
  const consent=lessonPanel.getByRole('button',{name:'Consent to transfer'});await expect(consent).toBeDisabled();await lessonPanel.getByLabel(/I have checked confidentiality/).check();
  // A changed selection must require renewed explicit consent.
  await lessonPanel.getByLabel('Generalized context').selectOption('general');await expect(consent).toBeDisabled();await lessonPanel.getByLabel('Generalized context').selectOption('research');await lessonPanel.getByLabel(/I have checked confidentiality/).check();
  employer.once('dialog',d=>void d.accept());await consent.click();await expect(lessonPanel.getByText('consented',{exact:true})).toBeVisible();
  const transferPath='/api/v1/agents/'+f.agent+'/transfers';
  const transferResponse=await creator.request.get(transferPath,{headers:{Authorization:creatorAuth}});expect(transferResponse.status()).toBe(200);
  const data=await transferResponse.json();expect(JSON.stringify(data)).not.toContain(f.privateProcedure);expect(JSON.stringify(data)).not.toContain(f.evidence);expect(JSON.stringify(data)).not.toContain(f.org);
  const transfer=z.strictObject({items:z.array(C.M05Transfer)}).parse(data).items[0];if(!transfer)throw new Error('Missing consented transfer');
  const tampered=await creator.request.post(transferPath+'/'+transfer.id+'/review',{headers:{Authorization:creatorAuth,'Idempotency-Key':randomUUID()},data:{expectedRevision:transfer.revision,digest:'0'.repeat(64),decision:'approve'}});expect(tampered.status()).toBe(409);
  await studio.getByRole('button',{name:'Refresh learning records'}).click();const card=studio.getByRole('article',{name:'Knowledge transfer '+transfer.id});
  await expect(card.getByText(transfer.digest,{exact:true})).toBeVisible();
  const approve=card.getByRole('button',{name:'Approve generalized knowledge'});await expect(approve).toBeDisabled();await card.getByLabel(/I reviewed this exact generic technique/).check();creator.once('dialog',d=>void d.accept());await approve.click();await expect(card.getByText('approved',{exact:true})).toBeVisible();
  const publish=studio.getByRole('button',{name:'Publish experience snapshot'});await expect(publish).toBeDisabled();
  await studio.getByLabel(new RegExp('verify-source · research · '+transfer.digest)).check();await studio.getByLabel(/Publish only these explicitly selected/).check();creator.once('dialog',d=>void d.accept());await publish.click();
  await expect(studio.getByText(/1 generalized entries/)).toBeVisible();
  const snapResponse=await creator.request.get('/api/v1/agents/'+f.agent+'/experience-snapshots',{headers:{Authorization:creatorAuth}});expect(snapResponse.status()).toBe(200);const snap=z.strictObject({items:z.array(C.M05Snapshot)}).parse(await snapResponse.json()).items[0];if(!snap)throw new Error('Missing snapshot');
  await employer.getByRole('button',{name:'Manage experience adoption'}).click();const adopter=employer.getByLabel('Experience snapshot adoption');
  await expect(adopter.getByText('Live sandbox execution is unavailable. Adoption records configuration only.')).toBeVisible();
  await expect(adopter.getByRole('article',{name:'Available experience snapshot '+snap.id})).toBeVisible();
  const adoptionPath=empBase+'/experience-adoption';
  const catalog=await employer.request.get(empBase+'/experience-snapshots',{headers:{Authorization:auth}});expect(catalog.status()).toBe(200);expect(JSON.stringify(await catalog.json())).not.toContain(transfer.id);
  const otherCatalog=await other.request.get(otherBase+'/experience-snapshots',{headers:{Authorization:otherAuth}});expect(otherCatalog.status()).toBe(200);expect(JSON.stringify(await otherCatalog.json())).not.toContain(f.org);
  const pick=adopter.getByRole('combobox',{name:/Experience snapshot/});await pick.selectOption(snap.id);const apply=adopter.getByRole('button',{name:'Apply experience selection'});await expect(apply).toBeDisabled();await adopter.getByLabel(/I opt in to this exact snapshot/).check();employer.once('dialog',d=>void d.accept());await apply.click();
  await expect(adopter.getByText(/Adoption revision 1/)).toBeVisible();
  const adoption=await employer.request.get(adoptionPath+'/'+f.pin,{headers:{Authorization:auth}});expect(adoption.status()).toBe(200);expect(C.M05Adoption.parse(await adoption.json()).snapshotId).toBe(snap.id);
  await lessonPanel.getByRole('button',{name:'Refresh learning records'}).click();const sourceCard=lessonPanel.getByRole('article',{name:'Knowledge transfer '+transfer.id});await expect(sourceCard.getByText('approved',{exact:true})).toBeVisible();employer.once('dialog',d=>void d.accept());await sourceCard.getByRole('button',{name:'Revoke transfer'}).click();await expect(sourceCard.getByText('revoked',{exact:true})).toBeVisible();
  await studio.getByRole('button',{name:'Refresh learning records'}).click();await expect(card.getByText('revoked',{exact:true})).toBeVisible();
  await adopter.getByRole('button',{name:'Refresh learning records'}).click();await expect(adopter.getByRole('article',{name:'Available experience snapshot '+snap.id})).toHaveCount(0);
  // Historical adoption is still visible; the revoked snapshot cannot be selected anew.
  await expect(adopter.getByText(/Adoption revision 1/)).toBeVisible();await expect(pick.getByRole('option',{name:'Previously selected snapshot unavailable; choose again'})).toHaveCount(1);await pick.selectOption('');await adopter.getByLabel(/I opt in to this exact snapshot/).check();employer.once('dialog',d=>void d.accept());await apply.click();await expect(adopter.getByText(/Adoption revision 2/)).toBeVisible();
  const noSelection=await employer.request.get(adoptionPath+'/'+f.pin,{headers:{Authorization:auth}});expect(C.M05Adoption.parse(await noSelection.json()).snapshotId).toBeNull();
  const refused=await employer.request.post(adoptionPath,{headers:{Authorization:auth,'Idempotency-Key':randomUUID()},data:{pinId:f.pin,snapshotId:snap.id,expectedRevision:2}});expect(refused.status()).toBe(503);
 }finally{await Promise.all([f.close(),...contexts.map(c=>c.close())])}
});
