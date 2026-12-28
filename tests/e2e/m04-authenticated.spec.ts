import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
import {z} from 'zod';

async function login(page:Page,actor:'creator'|'friend'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 await page.getByRole('button',{name:'Sign in as '+actor}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function openOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByRole('link',{name:name+' owner',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();await page.getByRole('link',{name:'Manage organisation',exact:true}).click()}
async function createOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByLabel('Organization name').fill(name);await page.getByRole('button',{name:'Create',exact:true}).click();await openOrg(page,name)}
async function layout(page:Page,action:Locator){await expect(action).toBeVisible();const v=page.viewportSize();if(!v)throw new Error('Missing viewport');await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);const b=await action.boundingBox();if(!b)throw new Error('Missing action bounds');expect(b.height).toBeGreaterThanOrEqual(44);expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(v.width+1)}

// Real PostgreSQL, API and OIDC fixture. Connection metadata remains unverified;
// account credentials and sandbox are not enabled in this test. The one lost
// response is injected AFTER the real API handles the mutation, not a mock success.
test('M04 employer metadata, revocation, cross-tenant denial and blocked grant UI',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
 try{
  const [creator,friend]=await Promise.all(contexts.map(c=>c.newPage()));if(!creator||!friend)throw new Error('Missing page');
  await Promise.all([login(creator,'creator'),login(friend,'friend')]);
  const suffix=randomUUID().slice(0,8),ownOrg='M04 first '+suffix,otherOrg='M04 second '+suffix,agentName='M04 agent '+suffix;
  await Promise.all([createOrg(creator,ownOrg),createOrg(friend,otherOrg)]);
  const button=creator.getByRole('button',{name:'Manage application connections'});await layout(creator,button);
  const creatorRead=creator.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/connections'));
  await button.click();const read=await creatorRead;
  const path=new URL(read.url()).pathname,auth=read.headers()['authorization'];if(!auth)throw new Error('Missing bearer');
  const panel=creator.getByLabel('Employer connections');
  await expect(panel.getByText('No application connections registered.')).toBeVisible();
  await expect(panel.getByText(/Live credential verification and OAuth setup are unavailable/)).toBeVisible();
  await panel.getByLabel('Connection provider').selectOption('github');
  await panel.getByLabel('Connection name').fill('Private employer metadata');
  await panel.getByLabel('Exact numeric repository ID').fill('https://invalid.local/private');
  await panel.getByLabel('metadata:read',{exact:true}).check();
  await panel.getByLabel('contents:read',{exact:true}).check();
  const add=panel.getByRole('button',{name:'Register connection metadata'});await layout(creator,add);
  await add.click();await expect(panel.getByText('Check the provider, connection name, resource and scope values.')).toBeVisible();
  const invalidRead=await creator.request.get(path,{headers:{Authorization:auth}});expect((await invalidRead.json()).items).toHaveLength(0);
  await panel.getByLabel('Exact numeric repository ID').fill('12345');
  let attempts=0,status=0;
  await creator.route('**'+path,async route=>{if(route.request().method()!=='POST')return route.continue();attempts++;const response=await route.fetch();status=response.status();await route.abort('failed')});
  await add.click();await expect(panel.getByText(/Outcome unknown/)).toBeVisible();expect(attempts).toBe(1);expect(status).toBeGreaterThanOrEqual(200);expect(status).toBeLessThan(300);await expect(add).toBeDisabled();
  await creator.unroute('**'+path);
  await panel.getByRole('button',{name:'Inspect current managed-tool state'}).click();
  const card=panel.getByRole('article',{name:'Connection Private employer metadata'});
  await expect(card.getByText('Connection unverified. External dispatch is blocked.')).toBeVisible();
  await expect(panel.getByRole('article',{name:'Connection Private employer metadata'})).toHaveCount(1);
  const friendRead=friend.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/connections'));
  await friend.getByRole('button',{name:'Manage application connections'}).click();
  const friendRequest=await friendRead,friendAuth=friendRequest.headers()['authorization'];if(!friendAuth)throw new Error('Missing bearer');
  const denied=await friend.request.get(path,{headers:{Authorization:friendAuth}});expect(denied.status()).toBe(404);
  await expect(friend.getByText('Private employer metadata',{exact:true})).toHaveCount(0);
  await expect(friend.getByText('No application connections registered.')).toBeVisible();
  const own=await creator.request.get(path,{headers:{Authorization:auth}});expect(own.status()).toBe(200);
  const payload=await own.json();expect(payload.items).toHaveLength(1);const connectionId=payload.items[0]?.id;if(typeof connectionId!=='string')throw new Error('Missing connection ID');
  expect(payload.items[0].state).toBe('unverified');expect(payload.items[0].credentialRevision).toBe(0);
  expect(Object.keys(payload.items[0]).sort()).toEqual(['id','organizationId','provider','name','revision','credentialRevision','state','resource','scopes','expiresAt'].sort());
  const deniedRevoke=await friend.request.post(path+'/'+connectionId+'/revoke',{headers:{Authorization:friendAuth,'Idempotency-Key':randomUUID()},data:{revision:payload.items[0].revision}});expect(deniedRevoke.status()).toBe(404);
  creator.once('dialog',dialog=>void dialog.accept());await card.getByRole('button',{name:'Revoke connection'}).click();await expect(card.getByText('Revoked. No new dispatch using this connection.')).toBeVisible();
  await expect(card.getByRole('button',{name:'Revoke connection'})).toHaveCount(0);
  const stale=await creator.request.post(path+'/'+connectionId+'/revoke',{headers:{Authorization:auth,'Idempotency-Key':randomUUID()},data:{revision:payload.items[0].revision}});expect(stale.status()).toBe(409);
  await creator.reload();await login(creator,'creator');await openOrg(creator,ownOrg);await creator.getByRole('button',{name:'Manage application connections'}).click();await expect(creator.getByText('Revoked. No new dispatch using this connection.')).toBeVisible();

  // No current executable pin; grant, approval and activity projections are real
  // and empty. Explicitly assert that the UI cannot offer execution.
  await creator.getByRole('link',{name:'Studio'}).click();await creator.getByLabel('Agent name').fill(agentName);await creator.getByRole('button',{name:'Create',exact:true}).click();
  const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name:agentName,exact:true})});
  const id=await agent.getByLabel('Agent ID').textContent();if(!id)throw new Error('Missing agent');
  await friend.getByLabel('Intended agent ID').fill(id);await friend.getByRole('button',{name:'Generate employment consent'}).click();const code=await friend.getByLabel('Employment consent code').textContent();if(!code)throw new Error('Missing consent');
  await agent.getByLabel('Employment consent code').fill(code);await agent.getByRole('button',{name:'Offer employment'}).click();await expect(agent.getByLabel('Employment consent code')).toHaveValue('');
  await friend.getByRole('button',{name:'Accept offer'}).click();const open=friend.getByRole('button',{name:'Manage capabilities and tool activity'});await layout(friend,open);
  const grantRead=friend.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/capability-grants'));await open.click();const grantPath=new URL((await grantRead).url()).pathname;
  const tools=friend.getByLabel('Employment managed tools');
  await expect(tools.getByText('No capability grants recorded.')).toBeVisible();await expect(tools.getByText('No approval requests.')).toBeVisible();await expect(tools.getByText(/No tool execution receipts/)).toBeVisible();
  await expect(tools.getByText('Live sandbox execution is unavailable. Managed tool dispatch is blocked.')).toBeVisible();
  await expect(tools.getByRole('button',{name:'Register scoped grant'})).toBeDisabled();
  for(const p of [grantPath,grantPath.replace('/capability-grants','/approvals'),grantPath.replace('/capability-grants','/tool-activity')])expect((await creator.request.get(p,{headers:{Authorization:auth}})).status()).toBe(404);
 }finally{await Promise.all(contexts.map(c=>c.close()))}
});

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
 // The creator is a DB-only fixture, never a browser login. Use a distinct
 // identity per case so real M02 per-creator daily probe quotas remain intact
 // when the entire M01–M04 browser suite shares one database.
 const syntheticCreator='m04-test-'+randomUUID();
 const app=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_DATABASE_URL','imbalance_app')});
 const worker=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_WORKER_DATABASE_URL','imbalance_worker')});
 const owner=new pg.Pool({connectionTimeoutMillis:5000,connectionString:disposableUrl('TEST_MIGRATION_DATABASE_URL','imbalance_migrator')});
 const exec=async(actor:'creator'|'friend',statement:string,args:unknown[]=[])=>{
  const db=await app.connect();
  try{await db.query('BEGIN');await db.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,actor==='creator'?syntheticCreator:'fixture-friend']);await db.query('SELECT imbalance.register_actor()');const result=await db.query<Row>(statement,args);await db.query('COMMIT');return result.rows[0]?.v}
  catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
 };
 const close=()=>Promise.all([app.end(),worker.end(),owner.end()]);
 try{
  const key=randomUUID(),agentName='M04 approval fixture '+key.slice(0,8),orgName='M04 grant fixture '+key.slice(0,8);
  const agent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  const cred=randomUUID(),artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40),repository='fixture/m04-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  const grants=['email.send','research.read'],budget={maxCostMicros:100000,maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxComputeSeconds:1200,maxStorageBytes:100000};
  const config={role:'Fixture',instructions:'Test M04 browser controls',responsibilities:['One'],procedures:['One'],capabilities:grants,limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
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
  const connection=C.M04Connection.parse(await exec('friend','SELECT imbalance.m04_create_connection($1,$2,$3::jsonb) v',[org,randomUUID(),JSON.stringify({provider:'google',name:'Synthetic authorization prerequisite',resource:'fixture-account',scopes:['https://www.googleapis.com/auth/gmail.send']})]));
  await owner.query("UPDATE imbalance.m04_connections SET state='verified',credential_revision=1 WHERE id=$1",[connection.id]);
  const work=async(statement:string,args:unknown[]=[])=> (await worker.query<Row>(statement,args)).rows[0]?.v;
  async function startRun(){
   const task=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:'Synthetic browser fixture task'})]));
   const claim=z.object({runId:C.Id,fence:C.Id,taskId:C.Id}).parse(await work('SELECT imbalance.m03_claim() v'));
   expect(claim.taskId).toBe(task);
   expect(await work('SELECT imbalance.m03_begin_provision($1,$2) v',[claim.runId,claim.fence])).toBe(true);
   expect(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[claim.runId,claim.fence,'synthetic-browser-fixture'])).toBe(true);
   return [claim.runId,claim.fence] as const;
  }
  return {org,orgName,employment,pin,connection:connection.id,work,startRun,close};
 }catch(e){await close();throw e;}
}

test('M04 fixture-backed browser exact grants, approval decisions and uncertainty receipts',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device,context=await browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true});
 const f=await fixture();
 try{
  const page=await context.newPage();await login(page,'friend');await openOrg(page,f.orgName);
  const read=page.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/capability-grants'));
  await page.getByRole('button',{name:'Manage capabilities and tool activity'}).click();
  const auth=(await read).headers()['authorization'];if(!auth)throw new Error('Missing bearer');
  const base='/api/v1/organizations/'+f.org+'/employments/'+f.employment;
  const getGrants=async()=>{const r=await page.request.get(base+'/capability-grants',{headers:{Authorization:auth}});expect(r.status()).toBe(200);return z.strictObject({items:z.array(C.M04Grant)}).parse(await r.json()).items};
  const getApprovals=async()=>{const r=await page.request.get(base+'/approvals',{headers:{Authorization:auth}});expect(r.status()).toBe(200);return z.strictObject({items:z.array(C.M04Approval)}).parse(await r.json()).items};
  const panel=page.getByLabel('Employment managed tools');
  await expect(panel.getByText('Live sandbox execution is unavailable. Managed tool dispatch is blocked.')).toBeVisible();
  const operation=panel.getByLabel('Managed operation'),add=panel.getByRole('button',{name:'Register scoped grant'});
  await operation.selectOption('research.fetch');await layout(page,add);await add.click();
  await expect(panel.getByText('Not effective for live dispatch.')).toHaveCount(1);
  await operation.selectOption('email.send');await panel.getByLabel('Employer connection').selectOption(f.connection);await add.click();
  await expect(panel.getByText('Not effective for live dispatch.')).toHaveCount(2);
  const grants=await getGrants(),mail=grants.find(g=>g.operation==='email.send'),web=grants.find(g=>g.operation==='research.fetch');if(!mail||!web)throw new Error('Fixture grants missing');
  expect(mail.pinId).toBe(f.pin);expect(mail.connectionId).toBe(f.connection);expect(web.resource).toBe('public-web');
  expect(grants).toHaveLength(2);
  const run=await f.startRun();
  const envelope=(g:C.M04Grant,args:unknown,approvalId?:string)=>({operation:g.operation,version:1,grantId:g.id,arguments:args,...(approvalId?{approvalId}:{})});
  const reserve=(ordinal:number,tool:string,body:unknown,units:number)=>f.work('SELECT imbalance.m03_reserve_effect($1,$2,$3,$4,$5::jsonb,$6::jsonb) v',[...run,ordinal,tool,JSON.stringify(body),JSON.stringify({toolCalls:units})]);
  const heartbeat=async()=>expect(await f.work('SELECT imbalance.m03_heartbeat($1,$2) v',[...run])).toBe(true);
  const bodyA={to:'recipient@example.org',subject:'Exact approved fixture',body:'<script>window.__m04Injected=true</script>'};
  const bodyB={to:'recipient@example.org',subject:'Exact denied fixture',body:'Do not send this test message'};
  expect(await reserve(1,'email.send',envelope(mail,bodyA),4)).toBe(false);
  expect(await reserve(2,'email.send',envelope(mail,bodyB),4)).toBe(false);
  const approvals=await getApprovals(),a=approvals.find(x=>JSON.stringify(x.arguments).includes(bodyA.subject)),b=approvals.find(x=>JSON.stringify(x.arguments).includes(bodyB.subject));if(!a||!b)throw new Error('Fixture approvals missing');
  await panel.getByRole('button',{name:'Refresh managed tools'}).click();const cardA=panel.getByRole('article',{name:'Operation approval '+a.id}),cardB=panel.getByRole('article',{name:'Operation approval '+b.id});
  await expect(cardA.getByText(a.digest,{exact:true})).toBeVisible();await expect(cardA.locator('pre')).toContainText(bodyA.body);
  expect(await page.evaluate(()=>Reflect.has(window,'__m04Injected'))).toBe(false);
  const approve=cardA.getByRole('button',{name:'Approve exact operation'});await expect(approve).toBeDisabled();
  // Provider-independent approval is exact, not a permission to send arbitrary arguments.
  const swapped=await page.request.post(base+'/approvals/'+a.id+'/decide',{headers:{Authorization:auth,'Idempotency-Key':randomUUID()},data:{revision:a.revision,decision:'approve',digest:'0'.repeat(64)}});expect(swapped.status()).toBe(409);
  await heartbeat();await cardA.getByLabel('I approve only these exact arguments, digest and run.').check();await layout(page,approve);
  page.once('dialog',dialog=>void dialog.accept());await approve.click();await expect(cardA.getByText('approved',{exact:true})).toBeVisible();
  expect((await getApprovals()).find(x=>x.id===a.id)?.state).toBe('approved');
  await heartbeat();await cardB.getByRole('button',{name:'Deny operation'}).click();await expect(cardB.getByText('denied',{exact:true})).toBeVisible();
  const denied=await getApprovals();expect(denied.find(x=>x.id===b.id)?.state).toBe('denied');
  // Consume the exact approved proposal once through the real worker ledger,
  // but never invoke an external provider. The provider-required claim must fail.
  expect(await reserve(3,'email.send',envelope(mail,bodyA,a.id),4)).toBe(true);
  await expect(f.work('SELECT imbalance.m04_claim_effect($1,$2,$3) v',[...run,3])).rejects.toThrow(/UNAVAILABLE/);
  await expect(reserve(4,'email.send',envelope(mail,bodyB,b.id),4)).rejects.toThrow(/FORBIDDEN/);
  expect(await reserve(5,'research.read',envelope(web,{url:'https://example.org/'}),6)).toBe(true);
  const receipt=z.object({id:C.Id}).parse(await f.work('SELECT imbalance.m04_claim_effect($1,$2,5) v',[...run]));
  // Inject uncertainty in the durable fixture ledger, not by calling a real URL.
  expect(await f.work('SELECT imbalance.m03_settle_effect($1,$2,5,$3,$4::jsonb,$5) v',[...run,'unknown',null,JSON.stringify({result:null,externalReference:null})])).toBe(true);
  await panel.getByRole('button',{name:'Refresh managed tools'}).click();
  await expect(cardA.getByText('consumed',{exact:true})).toBeVisible();
  const unknown=panel.getByRole('article',{name:'Tool receipt '+receipt.id});
  await expect(unknown.getByText('Outcome unknown. Reconciliation required; do not retry blindly.')).toBeVisible();
  await expect(unknown.getByText(/observed units: Not confirmed/)).toBeVisible();
  await expect(panel.getByText('reserved',{exact:true})).toBeVisible();
  await expect(panel.getByText('Shows up to 128 recent receipts; this is not a complete audit export.')).toBeVisible();
  const webCard=panel.getByRole('article',{name:'Capability grant '+web.id});
  page.once('dialog',dialog=>void dialog.accept());await webCard.getByRole('button',{name:'Revoke grant'}).click();await expect(webCard.getByText('revoked',{exact:true})).toBeVisible();
  expect((await getGrants()).find(x=>x.id===web.id)?.status).toBe('revoked');
  await expect(reserve(6,'research.read',envelope(web,{url:'https://example.org/other'}),6)).rejects.toThrow(/FORBIDDEN/);
 }finally{await Promise.all([f.close(),context.close()])}
});
