import {test,expect,devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID} from 'node:crypto';

async function login(page:Page,actor:'creator'|'friend'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 await page.getByRole('button',{name:'Sign in as '+actor}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function openOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByRole('link',{name:name+' owner',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();await page.getByRole('link',{name:'Manage organisation',exact:true}).click()}
async function createOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByLabel('Organization name').fill(name);await page.getByRole('button',{name:'Create',exact:true}).click();await openOrg(page,name)}
const agentCard=(page:Page,name:string)=>page.locator('article').filter({has:page.getByRole('heading',{name,exact:true})});
async function layout(page:Page,action:Locator){await expect(action).toBeVisible();const v=page.viewportSize();if(!v)throw new Error('Missing viewport');await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);const b=await action.boundingBox();if(!b)throw new Error('Action bounds missing');expect(b.height).toBeGreaterThanOrEqual(44);expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(v.width+1)}

// Actual backend, PostgreSQL and OIDC fixture. No synthetic ready response is
// ever substituted for actual server state. The live sandbox gate is unverified.
test('M03 scopes package inventory, reports blocked execution and exposes no creator artifact to another employer',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
 try{
  const [creator,friend]=await Promise.all(contexts.map(c=>c.newPage()));if(!creator||!friend)throw new Error('Missing page');
  await Promise.all([login(creator,'creator'),login(friend,'friend')]);
  const suffix=randomUUID().slice(0,8),agentName='M03 agent '+suffix,unopenedName='M03 unopened '+suffix,orgName='M03 employer '+suffix;
  const packageReads:string[]=[];
  creator.on('request',request=>{const p=new URL(request.url()).pathname;if(request.method()==='GET'&&p.endsWith('/artifact-builds'))packageReads.push(p)});
  await creator.getByRole('link',{name:'Studio'}).click();
  for(const name of [agentName,unopenedName]){await creator.getByLabel('Agent name').fill(name);await creator.getByRole('button',{name:'Create',exact:true}).click();await expect(agentCard(creator,name)).toBeVisible()}
  const card=agentCard(creator,agentName);const id=await card.getByLabel('Agent ID').textContent();if(!id)throw new Error('Agent ID missing');
  expect(packageReads).toHaveLength(0);
  await layout(creator,card.getByRole('button',{name:'Manage executable artifacts'}));
  await card.getByRole('button',{name:'Manage executable artifacts'}).click();
  await expect.poll(()=>[...new Set(packageReads)]).toEqual([`/api/v1/studio/agents/${id}/artifact-builds`]);
  await expect(agentCard(creator,unopenedName).getByLabel('Repository ID')).toHaveCount(0);
  // An unapproved repository cannot be treated as built; simulate a lost
  // response only after the real backend has handled the submitted request.
  await card.getByLabel('Repository ID').fill('123456789');
  await card.getByLabel('GitHub owner/repository').fill('synthetic-owner/synthetic-repository');
  await card.getByLabel('Exact commit SHA').fill('a'.repeat(40));
  await card.getByLabel('Node entrypoint').fill('dist/index.js');
  let posted=0,actualStatus=0;const buildPath=`**/api/v1/studio/agents/${id}/artifact-builds`;
  await creator.route(buildPath,async route=>{if(route.request().method()!=='POST')return route.continue();posted++;const response=await route.fetch();actualStatus=response.status();await route.abort('failed');});
  const buildButton=card.getByRole('button',{name:'Request isolated package build'});
  await layout(creator,buildButton);await buildButton.click();await expect(card.getByText(/Outcome unknown/)).toBeVisible();expect(posted).toBe(1);expect(actualStatus).toBeGreaterThanOrEqual(200);expect(actualStatus).toBeLessThan(300);
  await expect(buildButton).toBeDisabled();await creator.unroute(buildPath);
  await card.getByRole('button',{name:'Refresh and inspect execution state'}).click();
  await expect(card.getByText('GitHub repository authorization required.',{exact:true})).toBeVisible();
  await expect(card.getByText('This build has not established executable readiness.',{exact:true})).toBeVisible();
  await expect(card.getByText('Registered immutable artifact.',{exact:false})).toHaveCount(0);

  const ownOrg='M03 creator employer '+suffix;
  await createOrg(creator,ownOrg);
  await creator.getByLabel('Intended agent ID').fill(id);await creator.getByRole('button',{name:'Generate employment consent'}).click();const ownCode=await creator.getByLabel('Employment consent code').textContent();if(!ownCode)throw new Error('Own consent missing');
  await creator.getByRole('link',{name:'Studio'}).click();
  await card.getByLabel('Employment consent code').fill(ownCode);await card.getByRole('button',{name:'Offer employment'}).click();await expect(card.getByLabel('Employment consent code')).toHaveValue('');
  await createOrg(friend,orgName);
  await friend.getByLabel('Intended agent ID').fill(id);await friend.getByRole('button',{name:'Generate employment consent'}).click();const code=await friend.getByLabel('Employment consent code').textContent();if(!code)throw new Error('Consent missing');
  await card.getByLabel('Employment consent code').fill(code);await card.getByRole('button',{name:'Offer employment'}).click();
  await expect(card.getByLabel('Employment consent code')).toHaveValue('');
  await friend.getByRole('button',{name:'Accept offer'}).click();
  await expect(friend.getByText('Employment: active · deployment: draft (no execution)',{exact:true})).toBeVisible();
  const open=friend.getByRole('button',{name:'Manage execution and work'});await layout(friend,open);
  const request=friend.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/execution'));
  await open.click();const auth=(await request).headers()['authorization'];if(!auth)throw new Error('Missing bearer');
  const denied=await friend.request.get(`/api/v1/studio/agents/${id}/artifact-builds`,{headers:{Authorization:auth}});expect(denied.status()).toBe(404);
  await openOrg(creator,ownOrg);await creator.getByRole('button',{name:'Accept offer'}).click();
  const ownExecution=creator.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/execution'));
  await creator.getByRole('button',{name:'Manage execution and work'}).click();
  const ownPath=new URL((await ownExecution).url()).pathname;const friendPath=new URL((await request).url()).pathname;expect(ownPath).not.toBe(friendPath);
  for(const path of [ownPath,ownPath.replace(/\/execution$/,'/tasks'),ownPath.replace(/\/execution$/,'/schedules')]){const response=await friend.request.get(path,{headers:{Authorization:auth}});expect(response.status()).toBe(404)}
  await expect(creator.getByText('Execution is not authorized',{exact:false})).toBeVisible();

  await expect(friend.getByText('Execution is not authorized',{exact:false})).toBeVisible();
  await expect(friend.getByRole('button',{name:'Submit assignment'})).toBeDisabled();
 }finally{await Promise.all(contexts.map(c=>c.close()))}
});
