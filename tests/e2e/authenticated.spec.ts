import {test, expect, devices} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID} from 'node:crypto';

async function assertLayout(page:Page,action:Locator){
  await expect(action).toBeVisible();
  const viewport=page.viewportSize();if(!viewport)throw new Error('Missing actual browser viewport');
  await expect.poll(async()=>page.evaluate(()=>({width:document.documentElement.clientWidth,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth}))).toEqual({width:viewport.width,overflow:0});
  const bounds=await action.boundingBox();
  if(!bounds)throw new Error('Action has no visible layout bounds');
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(viewport.width+1);
}
async function login(page:Page, account:'creator'|'friend'|'collaborator'){
  await page.goto('/');
  await page.getByRole('button',{name:'Sign in securely'}).click();
  await page.getByRole('heading',{name:'Test identity provider'}).waitFor();
  await page.getByRole('button',{name:`Sign in as ${account}`}).click();
  await expect(page.getByRole('heading',{name:'Organizations'})).toBeVisible();
  await assertLayout(page,page.getByRole('button',{name:'Create',exact:true}));
}
async function createOrg(page:Page,name:string){
  await page.getByRole('link',{name:'Organizations'}).click();
  await page.getByLabel('Organization name').fill(name);
  await page.getByRole('button',{name:'Create',exact:true}).click();
  await page.getByRole('link',{name:`${name} owner`}).click();
    await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  await assertLayout(page,page.getByRole('button',{name:'Generate employment consent'}));
  const id=await page.locator('section .panel code').textContent();
  expect(id).toMatch(/^[a-f0-9-]{36}$/i);
  return id!;
}
const employeePanel=(page:Page)=>page.locator('article').filter({has:page.getByRole('heading',{name:'Employees',exact:true})});
const offersPanel=(page:Page)=>page.locator('article').filter({has:page.getByRole('heading',{name:'Employment offers',exact:true})});

test('two employers share one agent identity, not authority or deployment state',async({browser},testInfo)=>{
  const {defaultBrowserType: _browserType,...device}=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome']!;
  const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({...device,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
  try{
    const [creator,friend,member]=await Promise.all(contexts.map(c=>c.newPage()));
    if(!creator||!friend||!member)throw new Error('Missing browser context');
    await Promise.all([login(creator,'creator'),login(friend,'friend'),login(member,'collaborator')]);
    const suffix=randomUUID().slice(0,8), nameA=`Browser Quil ${suffix}`,nameB=`Browser friend ${suffix}`,agentName=`Browser agent ${suffix}`;
    const [orgA,orgB]=await Promise.all([createOrg(creator,nameA),createOrg(friend,nameB)]);
    expect(orgA).not.toBe(orgB);
    // Foreign organization is absent from the creator's actual API-backed list.
    await creator.getByRole('link',{name:'Organizations'}).click();
    await expect(creator.getByRole('link',{name:`${nameA} owner`})).toBeVisible();
    await expect(creator.getByRole('link',{name:`${nameB} owner`})).toHaveCount(0);
    // Simulate client-side URL manipulation without reloading the in-memory auth session.
    await creator.evaluate(id=>{history.pushState(null,'',`/org/${id}`);window.dispatchEvent(new PopStateEvent('popstate'));},orgB);
    await expect(creator.getByRole('alert')).toContainText('Resource not found or unavailable.');
    await expect(creator.getByRole('heading',{name:nameB})).toHaveCount(0);
    await creator.getByRole('link',{name:'Studio'}).click();
    await creator.getByLabel('Agent name').fill(agentName);
    await creator.getByRole('button',{name:'Create',exact:true}).click();
    const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name:agentName,exact:true})});
    await expect(agent).toBeVisible();
    const agentId=await agent.locator('[aria-label="Agent ID"]').textContent();
    expect(agentId).toMatch(/^[a-f0-9-]{36}$/i);
    const codes:string[]=[];
    // Each employer explicitly consents to this exact agent, without granting
    // the creator any authority to view its workspace or accept its own offer.
    for(const [page,name] of [[creator,nameA],[friend,nameB]] as const){
      await page.getByRole('link',{name:'Organizations'}).click();
      await page.getByRole('link',{name:`${name} owner`}).click();
    await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
      const panel=offersPanel(page);
      await panel.getByLabel('Intended agent ID').fill(agentId!);
      await panel.getByRole('button',{name:'Generate employment consent'}).click();
      await assertLayout(page,panel.getByRole('button',{name:'Copy code'}));
      const code=panel.locator('[aria-label="Employment consent code"]');
      await expect(code).toBeVisible();
      const value=await code.textContent();expect(value).toMatch(/^[a-f0-9]{64}$/);codes.push(value!);
    }
    await creator.getByRole('link',{name:'Studio'}).click();
    for(const [index,target] of [orgA,orgB].entries()){
      await agent.getByLabel('Employment consent code').fill(codes[index]!);
      await agent.getByRole('button',{name:'Offer employment'}).click();
      await expect(agent.getByText(`Organization: ${target}`,{exact:true})).toBeVisible();
    }
    await creator.getByRole('link',{name:'Organizations'}).click();
    await creator.getByRole('link',{name:`${nameA} owner`}).click();
    await creator.getByRole('link',{name:'Manage organisation',exact:true}).click();
    await friend.getByRole('link',{name:'Organizations'}).click();
    await friend.getByRole('link',{name:`${nameB} owner`}).click();
    await friend.getByRole('link',{name:'Manage organisation',exact:true}).click();
    for(const page of [creator,friend]){
      const offers=offersPanel(page); const offer=offers.locator('.item').filter({hasText:agentName});
      await offer.getByRole('button',{name:'Accept offer'}).click();
      await expect(employeePanel(page).getByText(agentName,{exact:true})).toBeVisible();
      await expect(employeePanel(page).getByText('Employment: active · deployment: draft (no execution)',{exact:true})).toBeVisible();
    }
    const aDeployment=await employeePanel(creator).getByText(/^Deployment /).textContent();
    const bDeployment=await employeePanel(friend).getByText(/^Deployment /).textContent();
    expect(aDeployment).toMatch(/^Deployment [a-f0-9-]{36}$/i);expect(bDeployment).toMatch(/^Deployment [a-f0-9-]{36}$/i);expect(aDeployment).not.toBe(bDeployment);
    // A third, read-only account can observe B only after a real grant.
    await member.locator('summary[aria-label="Profile"]').click();
    await expect(member.locator('.identity code')).toBeVisible();
    const memberId=await member.locator('.identity code').textContent();
    expect(memberId).toMatch(/^[a-f0-9-]{36}$/i);
    await member.getByLabel('Organization ID for collaborator consent').fill(orgB);
    await member.getByRole('button',{name:'Generate collaborator consent'}).click();
    const memberCode=member.locator('[aria-label="Collaborator consent code"]');
    await expect(memberCode).toBeVisible();
    const memberCodeValue=await memberCode.textContent();expect(memberCodeValue).toMatch(/^[a-f0-9]{64}$/);
    await friend.getByLabel('Collaborator consent code',{exact:true}).fill(memberCodeValue!);
    await friend.getByRole('button',{name:'Grant access'}).click();
    await expect(member.getByRole('link',{name:`${nameB} member`})).toBeVisible({timeout:22000});
    let memberWorkReads=0;member.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/workspace'))memberWorkReads++;});
    await member.getByRole('link',{name:`${nameB} member`}).click();
    await expect(member.getByRole('article',{name:'Selected employee work status'}).getByText('Work records are available to the organization owner.')).toBeVisible();
    expect(memberWorkReads).toBe(0);
    await expect(member.getByRole('link',{name:'Manage organisation',exact:true})).toHaveCount(0);
    await member.evaluate(id=>{history.pushState(null,'',`/org/${id}/manage`);window.dispatchEvent(new PopStateEvent('popstate'));},orgB);
    await expect(member.getByText('Workspace administration is unavailable.',{exact:true})).toBeVisible();
    await expect(member.getByRole('heading',{name:'Employment offers',exact:true})).toHaveCount(0);
    await member.goBack();
    await expect(employeePanel(member).getByText(agentName,{exact:true})).toBeVisible();
    await expect(employeePanel(member).getByRole('button',{name:'Terminate'})).toHaveCount(0);
    friend.once('dialog',dialog=>dialog.accept());
    await friend.locator('article').filter({has:friend.getByRole('heading',{name:'Collaborators'})}).locator('.item').filter({hasText:memberId!}).getByRole('button',{name:'Revoke'}).click();
    await expect(member.getByRole('heading',{name:nameB})).toHaveCount(0,{timeout:22000});
    await expect(member.getByRole('alert')).toContainText('Resource not found or unavailable.');
    await employeePanel(creator).getByRole('button',{name:'Suspend'}).click();
    await expect(employeePanel(creator).getByText(/Employment: suspended/)).toBeVisible();
    await expect(employeePanel(friend).getByText(/Employment: active/)).toBeVisible();
    await employeePanel(creator).getByRole('button',{name:'Restore'}).click();
    await expect(employeePanel(creator).getByText(/Employment: active/)).toBeVisible();
    await employeePanel(creator).getByRole('button',{name:'Suspend'}).click();
    await expect(employeePanel(creator).getByText(/Employment: suspended/)).toBeVisible();
    creator.once('dialog',dialog=>dialog.accept());
    await employeePanel(creator).getByRole('button',{name:'Terminate'}).click();
    await expect(employeePanel(creator).getByText(/Employment: terminated/)).toBeVisible();
    await expect(employeePanel(friend).getByText(/Employment: active/)).toBeVisible();
    // Independent workspace switching must not present data from the previously
    // selected employer, even when this account owns both.
    const siblingName=`Browser sibling ${suffix}`;
    await createOrg(creator,siblingName);
    await expect(employeePanel(creator).getByText(agentName,{exact:true})).toHaveCount(0);
    await expect(employeePanel(creator).getByText('No employment relationships.')).toBeVisible();
    await creator.getByRole('link',{name:'Organizations'}).click();
    await creator.getByRole('link',{name:`${nameA} owner`}).click();
    await creator.getByRole('link',{name:'Manage organisation',exact:true}).click();
    await expect(employeePanel(creator).getByText(/Employment: terminated/)).toBeVisible();
    // Reload clears the in-memory session; re-authentication must recover the exact
    // persisted relationship and deployment, not create a fresh record.
    await creator.reload();await expect(creator.getByRole('button',{name:'Sign in securely'})).toBeVisible();
    await expect(creator.getByText(nameA,{exact:true})).toHaveCount(0);
    await login(creator,'creator');
    await creator.getByRole('link',{name:`${nameA} owner`}).click();
    await creator.getByRole('link',{name:'Manage organisation',exact:true}).click();
    await expect(employeePanel(creator).getByText(/Employment: terminated/)).toBeVisible();
    await expect(employeePanel(creator).getByText(aDeployment!,{exact:true})).toBeVisible();
    await friend.getByRole('button',{name:'Sign out'}).click();await expect(friend.getByRole('button',{name:'Sign in securely'})).toBeVisible();
    await expect(friend.getByText(nameB,{exact:true})).toHaveCount(0);
  }finally{await Promise.all(contexts.map(context=>context.close()));}
});


test('OAuth callback without a matching state fails closed in the actual browser',async({page})=>{
  await page.goto('/auth/callback?code=bogus&state=missing');
  await expect(page.getByRole('alert')).toContainText('Sign-in failed.');
  await expect(page.getByRole('heading',{name:'Organizations'})).toHaveCount(0);
  await page.getByRole('button',{name:'Sign in securely'}).click();
  await page.getByRole('heading',{name:'Test identity provider'}).waitFor();
  // A genuine redirect transaction now exists, but this callback state is not it.
  await page.goto('http://127.0.0.1:5173/auth/callback?code=bogus&state=unrecognized');
  await expect(page.getByRole('alert')).toContainText('Sign-in failed.');
  await expect(page.getByRole('heading',{name:'Organizations'})).toHaveCount(0);
});

test('lost creation response locks the exact command until real backend reconciliation',async({page})=>{
  await login(page,'creator');
  const name='Reconcile workspace '+randomUUID().slice(0,8);
  const seen:{key:string|undefined;body:string|null}[]=[];
  let committedStatus:number|undefined;
  await page.route('**/api/v1/organizations',async route=>{
    const request=route.request();
    if(request.method()!=='POST')return route.continue();
    seen.push({key:request.headers()['idempotency-key'],body:request.postData()});
    if(seen.length===1){
      // Forward to the genuine API + PostgreSQL, then lose only the browser reply.
      // No fake application data or success response is supplied.
      const actual=await route.fetch();committedStatus=actual.status();await route.abort('failed');
    }else await route.continue();
  });
  const input=page.getByLabel('Organization name');
  await input.fill(name);
  await page.getByRole('button',{name:'Create',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Outcome unknown.');
  await expect(page.getByRole('status').filter({hasText:'Created.'})).toHaveCount(0);
  expect(committedStatus).toBe(200);
  await expect(input).toBeDisabled();
  await expect(input).toHaveValue(name);
  await expect(page.getByRole('button',{name:'Reconcile same request'})).toBeEnabled();
  await page.getByRole('button',{name:'Reconcile same request'}).click();
  await expect(page.getByRole('status').filter({hasText:'Created.'})).toBeVisible();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('');
  await expect(page.getByRole('link',{name:name+' owner'})).toHaveCount(1);
  expect(seen).toHaveLength(2);expect(seen[0]?.key).toMatch(/^[a-f0-9-]{36}$/i);expect(seen[1]).toEqual(seen[0]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('UI01 navigates the workstation with visible focus and acknowledges a real create',async({page})=>{
 await login(page,'creator');
 const organizations=page.getByRole('link',{name:'Organizations',exact:true});
 const studio=page.getByRole('link',{name:'Studio',exact:true});
 await expect(organizations).toHaveAttribute('aria-current','page');
 await expect(studio).not.toHaveAttribute('aria-current','page');
 await studio.focus();await expect(studio).toBeFocused();
 expect(await studio.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe('none');
 await page.keyboard.press('Enter');await expect(page.getByRole('heading',{name:'Studio',exact:true})).toBeVisible();
 await expect(studio).toHaveAttribute('aria-current','page');await organizations.click();
 const name=`UI01 ${randomUUID().slice(0,8)}`;
 await page.getByLabel('Organization name').fill(name);
 await page.getByRole('button',{name:'Create',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Created.'})).toBeVisible();
 const card=page.getByRole('link',{name:`${name} owner`,exact:true});await expect(card).toBeVisible();
 await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
 await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
 await card.click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
 await expect(organizations).toHaveAttribute('aria-current','page');
 await expect(page.getByRole('heading',{name:'Employment offers',exact:true})).toHaveCount(0);
 await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
 await assertLayout(page,page.getByRole('button',{name:'Generate employment consent'}));
});

test('UI01 substituted creation acknowledgement cannot produce success feedback',async({page})=>{
 await login(page,'creator');
 for(const target of ['organizations','agents'] as const){
  if(target==='agents'){await page.getByRole('link',{name:'Studio',exact:true}).click();}
  const name=`UI01 acknowledgement ${target==='organizations'?'scope':'identity'} ${randomUUID().slice(0,8)}`;
  const input=page.getByLabel(target==='organizations'?'Organization name':'Agent name');
  const calls:{key:string|undefined;body:string|null}[]=[];
  const pattern=`**/api/v1/${target}`;
  await page.route(pattern,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   calls.push({key:route.request().headers()['idempotency-key'],body:route.request().postData()});
   if(calls.length!==1)return route.continue();
   const response=await route.fetch();expect(response.status()).toBe(200);
   // The real backend committed. Substitute only the browser acknowledgement,
   // so a mismatched but otherwise well-formed response can never show success.
   const actual:unknown=await response.json();if(typeof actual!=='object'||actual===null)throw new Error('Malformed creation response');
   await route.fulfill({response,json:{...actual,name:'Substituted record'}});
  });
  await input.fill(name);await page.getByRole('button',{name:'Create',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Outcome unknown.');
  await expect(page.getByRole('status').filter({hasText:'Created.'})).toHaveCount(0);
  await expect(input).toBeDisabled();await expect(input).toHaveValue(name);
  await page.getByRole('button',{name:'Reconcile same request'}).click();
  await expect(page.getByRole('status').filter({hasText:'Created.'})).toBeVisible();
  expect(calls).toHaveLength(2);expect(calls[0]?.key).toMatch(/^[a-f0-9-]{36}$/i);expect(calls[1]).toEqual(calls[0]);
  await page.unroute(pattern);
 }
});
