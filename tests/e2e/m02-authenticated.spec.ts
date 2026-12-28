import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import * as C from '@imbalance/contracts';
import {projectSetup} from '../../frontend/src/studio-setup-projection.js';

const employees=(page:Page)=>page.locator('article').filter({has:page.getByRole('heading',{name:'Employees',exact:true})});
const offers=(page:Page)=>page.locator('article').filter({has:page.getByRole('heading',{name:'Employment offers',exact:true})});
const credential=(page:Page,name:string)=>page.locator('[aria-label="Provider connection '+name+'"]');
const versionCard=(agent:Locator)=>agent.locator('[aria-label^="Version "]');

async function login(page:Page,account:'creator'|'friend'){
  await page.goto('/');
  await page.getByRole('button',{name:'Sign in securely'}).click();
  await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
  await page.getByRole('button',{name:'Sign in as '+account}).click();
  await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function openOrg(page:Page,name:string){
  await page.getByRole('link',{name:'Organizations'}).click();
  await page.getByRole('link',{name:name+' owner',exact:true}).click();
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
}
async function createOrg(page:Page,name:string){
  await page.getByRole('link',{name:'Organizations'}).click();
  await page.getByLabel('Organization name').fill(name);
  await page.getByRole('button',{name:'Create',exact:true}).click();
  await page.getByRole('link',{name:name+' owner',exact:true}).click();
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
}
async function consent(page:Page,agentId:string){
  await offers(page).getByLabel('Intended agent ID').fill(agentId);
  await offers(page).getByRole('button',{name:'Generate employment consent'}).click();
  const code=offers(page).locator('[aria-label="Employment consent code"]');
  await expect(code).toBeVisible();
  const value=await code.textContent();if(!value||!/^[0-9a-f]{64}$/.test(value))throw new Error('No scoped consent received');
  return value;
}
async function verifyConnection(card:Locator){
  await expect(card.getByRole('button',{name:'Verify credential and model'})).toBeDisabled();
  await card.getByRole('checkbox',{name:/I authorize one bounded model compatibility probe/}).check();
  await card.getByRole('button',{name:'Verify credential and model'}).click();
  await expect(card.getByLabel('Credential status')).toContainText('Ready · compatible model', {timeout:20000});
}
async function noStoredSecret(page:Page,marker:string){
  // Read only the boolean, not credentials or other browser storage.
  expect(await page.evaluate(value=>{
    const contains=(storage:Storage)=>Object.keys(storage).some(key=>(storage.getItem(key)??'').includes(value));
    return contains(localStorage)||contains(sessionStorage)||document.body.innerText.includes(value);
  },marker)).toBe(false);
}
async function assertLayout(page:Page,action:Locator){
  await expect(action).toBeVisible();
  const viewport=page.viewportSize();if(!viewport)throw new Error('Browser viewport missing');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  const bounds=await action.boundingBox();if(!bounds)throw new Error('No action bounds');
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(viewport.width+1);
}
async function selectVersion(page:Page,expectedRole:string){
  const select=employees(page).getByLabel('Published version');
  const option=select.locator('option').filter({hasText:expectedRole});
  await expect(option).toHaveCount(1);
  const value=await option.getAttribute('value');if(!value)throw new Error('No published version ID');
  await select.selectOption(value);
  return value;
}
async function prepare(page:Page,role:string){
  const id=await selectVersion(page,role);
  await employees(page).getByRole('checkbox',{name:/research\.read · metadata only/}).check();
  const button=employees(page).getByRole('button',{name:'Prepare deployment approval'});
  await assertLayout(page,button);
  await button.click();
  await expect(employees(page).locator('[aria-label="Exact deployment approval"]')).toBeVisible();
  await expect(employees(page).getByRole('button',{name:'Confirm configuration'})).toBeDisabled();
  return id;
}
async function confirm(page:Page){
  const panel=employees(page).locator('[aria-label="Exact deployment approval"]');
  await panel.getByRole('checkbox',{name:/I approve this exact immutable version/}).check();
  await panel.getByRole('button',{name:'Confirm configuration'}).click();
  await expect(employees(page).getByText('Employment: active · deployment: configured (no execution)',{exact:true})).toBeVisible({timeout:20000});
}

test('M02 stores no browser secret, reconciles a lost response, isolates two employer pins and rejects stale approval after rotation',async({browser},testInfo)=>{
  // Real application, PostgreSQL, auth fixture and backend provider-port fixture.
  // No browser response is replaced with a mock application entity.
  const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];
  if(!device)throw new Error('Unknown device profile');
  const {defaultBrowserType:_browserType,...settings}=device;
  const contexts=await Promise.all([0,1].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
  try{
    const [creator,friend]=await Promise.all(contexts.map(context=>context.newPage()));
    if(!creator||!friend)throw new Error('Missing independent browser contexts');
    const traffic:Record<string,number>={};
    let rateLimited=0;const versionRequests:string[]=[];
    const providerResponses:{status:number;retryAfter:string|null;method:string}[]=[];
    for(const page of [creator,friend]){
      page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(15000);
      page.on('request',request=>{
        if(page!==creator||request.method()!=='GET')return;
        const match=/^\/api\/v1\/studio\/agents\/([^/]+)\/versions$/.exec(new URL(request.url()).pathname);
        if(match?.[1])versionRequests.push(match[1]);
      });
      page.on('response',response=>{
        const path=new URL(response.url()).pathname;if(!path.startsWith('/api/v1/'))return;
        const status=String(response.status());traffic[status]=(traffic[status]??0)+1;
        if(response.headers()['retry-after']){rateLimited++;console.log('M02 ingress guard response',path.replace(/[a-f0-9-]{36}/g,':id'));}
        if(page===creator&&path==='/api/v1/studio/providers'&&response.request().method()==='GET')providerResponses.push({status:response.status(),retryAfter:response.headers()['retry-after']??null,method:'GET'});
      });
    }
    await Promise.all([login(creator,'creator'),login(friend,'friend')]);
    console.log('M02 browser phase: independent sessions authenticated');
    const suffix=randomUUID().slice(0,8);
    const nameA='M02 owner '+suffix,nameB='M02 employer '+suffix,agentName='M02 agent '+suffix;
    const credentialName='M02 fixture '+suffix,role='Research specialist '+suffix;
    const privateMarker='Private creator strategy '+suffix;
    const secret='synthetic-credential-0001';
    const replacement='synthetic-credential-0002';
    await Promise.all([createOrg(creator,nameA),createOrg(friend,nameB)]);
    console.log('M02 browser phase: organizations created');
    await creator.getByRole('link',{name:'Studio'}).click();
    const provider=creator.locator('[aria-label="Provider connections"]');
    const route=provider.getByLabel('Approved model and endpoint');
    await expect(route.locator('option').filter({hasText:'fixture/tool-model'})).toHaveCount(1);
    const key=await route.locator('option').filter({hasText:'fixture/tool-model'}).getAttribute('value');
    if(!key)throw new Error('Dedicated test provider route missing');
    await route.selectOption(key);
    await provider.getByLabel('Credential name').fill(credentialName);
    const input=provider.getByLabel('OpenRouter API key',{exact:true});
    await input.fill(secret);
    let sent=0,committedStatus=0;
    await creator.route('**/api/v1/studio/providers',async routeHandler=>{
      if(routeHandler.request().method()!=='POST')return routeHandler.continue();
      sent++;
      const actual=await routeHandler.fetch();
      committedStatus=actual.status();
      const responseHasSecret=(await actual.text()).includes(secret);
      expect(responseHasSecret).toBe(false); // Assert a boolean, not response content.
      await routeHandler.abort('failed');
    });
    await provider.getByRole('button',{name:'Store credential'}).click();
    await expect(input).toHaveValue('');
    await expect(provider.getByRole('alert')).toContainText('Outcome unknown.');
    expect(committedStatus).toBeGreaterThanOrEqual(200);expect(committedStatus).toBeLessThan(300);
    await expect(provider.getByRole('button',{name:'Store credential'})).toBeDisabled();
    expect(sent).toBe(1);
    await noStoredSecret(creator,secret);
    await creator.unroute('**/api/v1/studio/providers');
    await provider.getByRole('button',{name:'Refresh and inspect state'}).click();
    const card=credential(creator,credentialName);
    await expect(card).toHaveCount(1);
    await expect(card.getByLabel('Credential status')).toContainText('Stored · not verified');
    await assertLayout(creator,card.getByRole('button',{name:'Verify credential and model'}));
    await verifyConnection(card);
    await noStoredSecret(creator,secret);
    console.log('M02 browser phase: credential readback and provider probe verified');

    // Exercise another real, unopened identity; creator Studio must not
    // automatically fetch versions for every agent card on the page.
    const unopenedName='M02 unopened '+suffix;
    await creator.getByLabel('Agent name').fill(unopenedName);
    await creator.getByRole('button',{name:'Create',exact:true}).click();
    const unopened=creator.locator('article').filter({has:creator.getByRole('heading',{name:unopenedName,exact:true})});
    await expect(unopened).toBeVisible();
    await creator.getByLabel('Agent name').fill(agentName);
    await creator.getByRole('button',{name:'Create',exact:true}).click();
    const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name:agentName,exact:true})});
    await expect(agent).toBeVisible();
    const agentId=await agent.locator('[aria-label="Agent ID"]').textContent();
    if(!agentId)throw new Error('Agent ID missing');
    expect(versionRequests).toHaveLength(0);
    await agent.getByText('Manage configuration and versions',{exact:true}).click();
    const credentialChoice=agent.getByLabel('Creator credential');
    await expect(credentialChoice).toBeVisible();
    await expect(unopened.getByLabel('Creator credential')).toHaveCount(0);
    const option=credentialChoice.locator('option').filter({hasText:credentialName});
    await expect(option).toHaveCount(1);
    const credentialId=await option.getAttribute('value');if(!credentialId)throw new Error('Credential ID missing');
    await credentialChoice.selectOption(credentialId);
    await agent.getByLabel('Professional role').fill(role);
    await agent.getByLabel('Professional instructions').fill(privateMarker);
    await agent.getByLabel('Responsibilities (one per line)').fill('Read public research\nSummarize evidence');
    await agent.getByLabel('Operating procedures (one per line)').fill('Record sources\nStop when evidence is missing');
    await agent.getByRole('checkbox',{name:/research\.read · read/}).check();
    await agent.getByRole('checkbox',{name:/email\.send · write/}).check();
    await agent.getByRole('button',{name:'Create immutable version'}).click();
    const version=versionCard(agent);await expect(version).toHaveCount(1);
    await expect(version.getByText('draft',{exact:true})).toBeVisible();
    creator.once('dialog',dialog=>dialog.accept());
    await version.getByRole('button',{name:'Publish version'}).click();
    await expect(version.getByText('published',{exact:true})).toBeVisible();
    expect([...new Set(versionRequests)]).toEqual([agentId]);
    console.log('M02 browser phase: immutable version published; unopened versions not requested');
    // UI07 resumes from real immutable configuration, not a wizard flag.
    await agent.getByRole('button',{name:'Resume setup',exact:true}).click();
    const guide=agent.getByRole('region',{name:'Guided setup'});
    await expect(guide.getByRole('heading',{name:'Register and verify the package',exact:true})).toBeVisible();
    await expect(guide.getByText('No verified package; register an exact GitHub commit.',{exact:true})).toBeVisible();
    await expect(guide.getByText(/Blocked: live sandbox/)).toBeVisible();
    await expect(guide.getByText(/^Version published for development review/)).toBeVisible();
    await expect(unopened.getByRole('region',{name:'Guided setup'})).toHaveCount(0);
    const go=guide.getByRole('button',{name:'Continue',exact:true});
    await assertLayout(creator,go);await go.click();
    await expect(agent.getByRole('heading',{name:'Executable artifacts',exact:true})).toBeVisible();
    await expect(agent.getByRole('button',{name:'Close Manage executable artifacts',exact:true})).toBeFocused();
    await expect(agent.getByText('No package builds registered.',{exact:true})).toBeVisible();
    // Fail closed on a bounded read failure, then explicitly re-read.
    const buildPattern='**/api/v1/studio/agents/'+agentId+'/artifact-builds';
    await creator.route(buildPattern,async r=>{if(r.request().method()==='GET'){await r.abort('failed');return;}await r.continue();});
    await guide.getByRole('button',{name:'Refresh setup'}).click();
    await expect(guide.getByRole('alert')).toContainText('Current setup could not be verified.');
    await expect(guide.getByRole('list',{name:'Setup milestones'})).toHaveCount(0);
    await creator.unroute(buildPattern);await guide.getByRole('button',{name:'Refresh setup'}).click();
    await expect(guide.getByRole('heading',{name:'Register and verify the package',exact:true})).toBeVisible();
    if(process.env.UI07_PREVIEW==='1')await guide.screenshot({path:testInfo.outputPath('creator-setup.png')});
    expect([...new Set(versionRequests)]).toEqual([agentId]);


    const consentB=await consent(friend,agentId);
    await openOrg(creator,nameA);const consentA=await consent(creator,agentId);
    await creator.getByRole('link',{name:'Studio'}).click();
    for(const code of [consentA,consentB]){
      await agent.getByLabel('Employment consent code').fill(code);
      await agent.getByRole('button',{name:'Offer employment'}).click();
      await expect(agent.getByLabel('Employment consent code')).toHaveValue('');
    }
    await openOrg(creator,nameA);
    const employerRequest=friend.waitForRequest(request=>request.method()==='GET'&&/\/api\/v1\/organizations\/[^/]+\/employments\/[^/]+\/versions$/.test(new URL(request.url()).pathname));
    for(const page of [creator,friend]){
      await offers(page).locator('.item').filter({hasText:agentName}).getByRole('button',{name:'Accept offer'}).click();
      await expect(employees(page).getByText('Employment: active · deployment: draft (no execution)',{exact:true})).toBeVisible();
    }
    // A different employer can review only redacted version metadata. Use the
    // actual browser's in-memory bearer solely for direct adversarial API reads.
    const employerToken=(await employerRequest).headers()['authorization'];
    if(!employerToken)throw new Error('Missing real employer authorization');
    const headers={Authorization:employerToken};
    const forbiddenConfig=await friend.request.get('/api/v1/studio/agents/'+agentId+'/versions',{headers});
    expect(forbiddenConfig.status()).toBe(404);
    const forbiddenText=await forbiddenConfig.text();
    expect(forbiddenText.includes(privateMarker)||forbiddenText.includes(credentialId)||forbiddenText.includes(secret)).toBe(false);
    const ownProviders=await friend.request.get('/api/v1/studio/providers',{headers});
    expect(ownProviders.status()).toBe(200);
    const ownProviderText=await ownProviders.text();
    expect(ownProviderText.includes(credentialId)||ownProviderText.includes(credentialName)||ownProviderText.includes(secret)).toBe(false);
    await expect(friend.getByText(privateMarker,{exact:true})).toHaveCount(0);
    await expect(friend.getByText(credentialName,{exact:true})).toHaveCount(0);
    await noStoredSecret(friend,secret);

    console.log('M02 browser phase: two employments and redacted reads verified');
    await creator.getByRole('link',{name:'Studio'}).click();
    await agent.getByRole('button',{name:'Resume setup',exact:true}).click();
    await expect(guide.getByText('A development offer was accepted. This does not confirm current employment or deployment approval.',{exact:true})).toBeVisible();
    await expect(guide.getByText('Verified only in the employer’s workspace. The creator’s offer is not approval.',{exact:true})).toBeVisible();
    await expect(guide.getByRole('heading',{name:'Register and verify the package',exact:true})).toBeVisible();
    await expect(guide.getByRole('button',{name:'Refresh setup'})).toBeEnabled();

    const versionId=await prepare(friend,role);
    // The employer may not enlarge the exact approval after it was prepared.
    await employees(friend).getByRole('checkbox',{name:/email\.send · metadata only/}).check();
    await expect(employees(friend).locator('[aria-label="Exact deployment approval"]')).toHaveCount(0);
    await employees(friend).getByRole('checkbox',{name:/email\.send · metadata only/}).uncheck();
    await employees(friend).getByRole('button',{name:'Prepare deployment approval'}).click();
    await expect(employees(friend).locator('[aria-label="Exact deployment approval"]')).toBeVisible();

    // Race a real credential revision change against the employer's exact approval.
    await creator.getByRole('link',{name:'Studio'}).click();
    await card.getByRole('button',{name:'Rotate credential'}).click();
    await card.getByLabel('Replacement API key',{exact:true}).fill(replacement);
    await card.getByRole('button',{name:'Save rotation'}).click();
    await expect(card.getByLabel('Credential status')).toContainText('Stored · not verified');
    await expect(card.getByLabel('Replacement API key',{exact:true})).toHaveCount(0);
    await noStoredSecret(creator,replacement);
    console.log('M02 browser phase: credential rotation acknowledged');

    await employees(friend).getByRole('checkbox',{name:/I approve this exact immutable version/}).check();
    await employees(friend).getByRole('button',{name:'Confirm configuration'}).click();
    await expect(employees(friend).getByRole('alert')).toBeVisible();
    await expect(employees(friend).getByText('Employment: active · deployment: configured (no execution)',{exact:true})).toHaveCount(0);
    await expect(employees(friend).getByText('Employment: active · deployment: draft (no execution)',{exact:true})).toBeVisible();
    console.log('M02 browser phase: stale approval rejected');

    // Revocation/rotation never grants fallback; an explicit fresh validation
    // and a second approval are necessary before the exact pin becomes configured.
    await verifyConnection(card);
    // A 503 does not establish whether the command completed. UI must require
    // a fresh authoritative readback rather than retrying the old intent.
    const readback=employees(friend).getByRole('button',{name:'Refresh and inspect state'});
    if(await readback.isVisible())await readback.click();
    await prepare(friend,role);
    await confirm(friend);
    await expect(employees(friend).getByText('Pinned version:',{exact:false})).toContainText(versionId);
    await openOrg(creator,nameA);
    await expect(employees(creator).getByText('Employment: active · deployment: draft (no execution)',{exact:true})).toBeVisible();
    await prepare(creator,role);await confirm(creator);
    await expect(employees(creator).getByText('Pinned version:',{exact:false})).toContainText(versionId);
    const deploymentA=await employees(creator).getByText(/^Deployment [a-f0-9-]+$/).textContent();
    const deploymentB=await employees(friend).getByText(/^Deployment [a-f0-9-]+$/).textContent();
    expect(deploymentA).not.toBe(deploymentB);
    console.log('M02 browser phase: independent employer pins confirmed');

    try{
      // A read-only inventory outage must be visible and safely refreshable,
      // not mistaken for revocation or an empty account. Drop only one GET.
      let droppedRead=false;
      await creator.route('**/api/v1/studio/providers',async routeHandler=>{
        if(routeHandler.request().method()==='GET'&&!droppedRead){droppedRead=true;await routeHandler.abort('failed');return;}
        await routeHandler.continue();
      });
      await creator.getByRole('link',{name:'Studio'}).click();
      await expect(creator).toHaveURL(/\/studio$/);
      await expect(provider.getByRole('alert')).toContainText('The request could not be confirmed.');
      expect(droppedRead).toBe(true);
      await expect(card).toHaveCount(0);
      await creator.unroute('**/api/v1/studio/providers');
      await provider.getByRole('button',{name:'Refresh credential list',exact:true}).click();
      await expect(card.getByLabel('Credential status')).toContainText('Ready · compatible model');
      creator.once('dialog',dialog=>dialog.accept());
      await card.getByRole('button',{name:'Revoke credential'}).click();
      await expect(card.getByLabel('Credential status')).toContainText('Revoked');
    }catch(error){
      const diagnostic=await creator.evaluate(name=>{
        const area=document.querySelector('[aria-label="Provider connections"]');
        const target=Array.from(document.querySelectorAll('[aria-label]')).find(entry=>entry.getAttribute('aria-label')==='Provider connection '+name);
        return {path:location.pathname,heading:document.querySelector('h1')?.textContent??null,providerArea:!!area,
          cardPresent:!!target,buttonPresent:Array.from(target?.querySelectorAll('button')??[]).some(button=>button.textContent==='Revoke credential'),
          alertTexts:Array.from(area?.querySelectorAll('[role="alert"]')??[]).map(alert=>alert.textContent)};
      },credentialName);
      console.log('M02 final Studio diagnostic', JSON.stringify({traffic,providerResponses,diagnostic}));
      throw error;
    }
    await openOrg(creator,nameA);
    await expect(employees(creator).getByText('Employment: active · deployment: stale (no execution)',{exact:true})).toBeVisible({timeout:20000});
    await expect(employees(friend).getByText('Employment: active · deployment: stale (no execution)',{exact:true})).toBeVisible({timeout:22000});
    await noStoredSecret(friend,replacement);
    await expect(friend.getByText(privateMarker,{exact:true})).toHaveCount(0);
    expect([...new Set(versionRequests)]).toEqual([agentId]);
    expect(rateLimited).toBe(0);
    expect(Object.values(traffic).reduce((total,n)=>total+n,0)).toBeLessThan(200);
    console.log('M02 browser API response counts',JSON.stringify({traffic,rateLimited,providerReads:providerResponses.length,versionScopes:new Set(versionRequests).size}));
  }finally{await Promise.all(contexts.map(context=>context.close()));}
});

test('UI07 setup projection rejects wrong scope and never turns published or accepted into executable readiness',()=>{
 const id=randomUUID(),credentialId=randomUUID(),now=Date.parse('2026-12-28T08:00:00Z'),ts=new Date(now).toISOString();
 const provider=C.ProviderConnection.parse({id:credentialId,name:'Fixture',provider:'openrouter',model:'fixture/model',endpoint:'fixture/route',revision:1,state:'ready',validatedAt:ts,lastFailure:null});
 const version=C.CreatorVersion.parse({id:randomUUID(),agentId:id,credentialId,provider:'openrouter',model:provider.model,endpoint:provider.endpoint,configuration:{role:'Research',instructions:'Use sources',responsibilities:['Research'],procedures:['Review'],capabilities:[],limits:{maxTokens:100,maxToolCalls:0,maxSeconds:60,maxCostMicros:100}},fingerprint:'a'.repeat(64),state:'published',createdAt:ts,publishedAt:ts,revokedAt:null});
 const offer=C.Invite.parse({id:randomUUID(),agentId:id,agentName:'Example',organizationId:randomUUID(),status:'accepted',expiresAt:ts});
 const release=C.M08Readiness.parse({productionReady:false,certification:'blocked',sandbox:'blocked',provider:'blocked',pilot:'blocked',reason:'independent_live_verification_required'});
 const state={providers:{items:[provider],next:null},versions:{items:[version],next:null},builds:{items:[]},offers:{items:[offer],next:null},release};
 const result=projectSetup(id,state,now);
 expect(result.destination).toBe('package');
 expect(result.milestones.find(m=>m.label==='Employer approval')?.tone).toBe('unknown');
 expect(result.milestones.find(m=>m.label==='Live execution')?.tone).toBe('blocked');
 expect(projectSetup(id,state,now+15*60*1000).destination).toBe('provider');
 expect(()=>projectSetup(id,{...state,versions:{items:[{...version,agentId:randomUUID()}],next:null}},now)).toThrow('inconsistent');
 expect(()=>projectSetup(id,{...state,offers:{items:[offer,offer],next:null}},now)).toThrow('inconsistent');
 const incomplete=projectSetup(id,{...state,providers:{items:[],next:randomUUID()}},now);
 expect(incomplete.hasUnknown).toBe(true);expect(incomplete.milestones.find(m=>m.label==='Model access')?.tone).toBe('unknown');
});
