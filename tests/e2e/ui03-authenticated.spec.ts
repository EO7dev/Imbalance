import {test,expect} from '@playwright/test';
import {fixture,login,openOrg,layout} from './m07-fixture.js';
import * as C from '@imbalance/contracts';

test('Organisation roster, contextual conversation evidence and real delegation across viewports',async({page},testInfo)=>{
 const mobile=testInfo.project.name==='mobile',f=await fixture(undefined,{agentName:mobile?'Jordan':'Riley',orgName:mobile?'Meridian Strategy Studio':'Harbor Research Studio'});
 try{
  const base='/api/v1/organizations/'+f.org+'/employments/'+f.employment,workspace='/org/'+f.org+'/employee/'+f.employment;
  let rateLimited=0;page.on('response',r=>{if(r.status()===503&&r.headers()['retry-after'])rateLimited++});
  await login(page,'friend');await openOrg(page,f.orgName);
  await expect(page.getByRole('heading',{name:'Employment offers',exact:true})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Collaborators',exact:true})).toHaveCount(0);
  const management=page.getByRole('link',{name:'Manage organisation',exact:true});
  await layout(page,management);
  await management.click();
  await expect(page.getByRole('heading',{name:'Employment offers',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Collaborators',exact:true})).toBeVisible();
  await expect(page.getByRole('article',{name:'Selected employee work status'})).toHaveCount(0);
  await page.getByRole('link',{name:'← Dashboard'}).click();
  await expect(page.getByRole('article',{name:'Selected employee work status'})).toBeVisible();
  const open=page.getByRole('link',{name:'Open organisation'});await layout(page,open);
  // A real scoped response with a substituted employer must never expose the roster.
  let substitutedRoster=false;
  const rosterPattern='**/organizations/'+f.org+'/employments';
  await page.route(rosterPattern,async route=>{
   // The dashboard may still have its own legitimate refetch in flight.
   // Substitute only the destination roster request, not the dashboard read.
   if(!new URL(page.url()).pathname.endsWith('/organisation')||substitutedRoster){await route.continue();return;}
   substitutedRoster=true;
   const real=await route.fetch();expect(real.ok()).toBe(true);
   const body=await real.json();await route.fulfill({response:real,json:{...body,items:body.items.map((e:unknown)=>({...C.Employment.parse(e),organizationId:f.otherOrg}))}});
  });
  await open.click();await expect(page.getByText('Workspace unavailable.',{exact:true})).toBeVisible();
  expect(substitutedRoster).toBe(true);await page.unroute(rosterPattern);
  await expect(page.getByRole('complementary',{name:'Organisation employees'})).toHaveCount(0);
  await page.goBack();await expect(open).toBeVisible();await open.click();
  await expect(page.getByRole('heading',{name:'Organisation',exact:true})).toBeVisible();
  const roster=page.getByRole('complementary',{name:'Organisation employees'}),employee=roster.getByRole('link',{name:new RegExp(f.agentName)});
  await expect(roster).toBeVisible();await layout(page,employee);
  await expect(employee.getByText('Active employment',{exact:true})).toBeVisible();
  await expect(page.getByRole('status',{name:'Live synchronization'})).toHaveCount(0);
  if(process.env.UI03_PREVIEW==='1')await page.screenshot({path:testInfo.outputPath('organisation-directory.png')});
  const request=page.waitForRequest(r=>new URL(r.url()).pathname===base+'/workspace');
  await employee.focus();await employee.press('Enter');
  const authorization=(await request).headers()['authorization'];if(!authorization)throw new Error('Missing real session');
  await expect(page.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await expect(page.getByRole('button',{name:'Chat',exact:true})).toHaveAttribute('aria-current','page');
  await expect(page.getByRole('heading',{name:f.agentName,exact:true})).toBeVisible();
  await expect(page.locator('.organisation-employee-heading')).toContainText('Growth & Research');
  if(mobile){await expect(roster).not.toBeVisible();await layout(page,page.getByRole('link',{name:'Employees',exact:true}));}
  else{await expect(roster).toBeVisible();await expect(employee).toHaveAttribute('aria-current','page');}
  const conversation=page.locator('.organisation-chat');
  await expect(conversation.getByText('Synthetic M07 feedback task',{exact:true})).toBeVisible();
  if(process.env.UI03_PREVIEW==='1')await page.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('organisation-conversation.png')});
  await conversation.getByRole('button',{name:'View response and evidence',exact:true}).click();
  const inspector=page.getByRole('region',{name:'Response details'});
  await expect(inspector.getByText(f.evidence,{exact:true})).toBeVisible();
  await expect(inspector.getByText('Agent-submitted evidence; not an independent verification.')).toBeVisible();
  await expect(inspector.getByText('Work submitted',{exact:true}).first()).toBeVisible();
  await expect(inspector.getByRole('region',{name:'Deliverables'})).toContainText(f.evidence);
  await expect(inspector.getByText('Recorded request data',{exact:true})).not.toBeVisible();
  await expect(inspector.getByText(f.deliverableDigest,{exact:true})).not.toBeVisible();
  await inspector.getByText('Technical details',{exact:true}).click();
  await expect(inspector.getByText('Recorded request data',{exact:true})).toBeVisible();
  await expect(inspector.getByText(f.deliverableDigest,{exact:true})).toBeVisible();
  await inspector.getByText('Technical details',{exact:true}).click();
  expect(await page.evaluate(()=>('__m07Injected' in window))).toBe(false);
  if(mobile)await expect(conversation.locator('.conversation-main')).not.toBeVisible();
  else await expect(conversation.locator('.conversation-main')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  if(process.env.UI03_PREVIEW==='1')await page.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('organisation-evidence.png')});
  await inspector.getByRole('button',{name:'Back to conversation'}).click();
  await expect(conversation.getByRole('button',{name:'View response and evidence'})).toBeFocused();
  await expect(inspector).toHaveCount(0);
  // Use the canonical assignment form; assert real durable queued state, not fake execution.
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  const taskList=page.getByRole('region',{name:'Task list',exact:true});
  await expect(taskList.getByRole('button',{name:'All tasks',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(taskList.locator('.work-list-record')).toHaveCount(4);
  await expect(taskList.getByText('Synthetic M07 feedback task',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'New task',exact:true})).toBeVisible();
  if(process.env.UI03_PREVIEW==='1')await page.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('organisation-tasks.png')});
  await page.getByLabel('Assignment objective').fill('Compare three product positioning claims.');
  await page.getByLabel('Acceptance criteria').fill('List sources and mark unsupported claims.');
  const assignment=page.getByRole('button',{name:'Queue assignment',exact:true});
  await layout(page,assignment);await expect(assignment).toBeEnabled();
  // Simulate acknowledgement loss after the actual database committed.
  // The newly introduced roster navigation must not silently discard uncertainty.
  const submissions:{key:string|undefined;body:string|null}[]=[];
  let committed:C.M03TaskDetail|undefined;
  await page.route('**'+base+'/tasks',async route=>{
   if(route.request().method()!=='POST'){await route.continue();return;}
   submissions.push({key:route.request().headers()['idempotency-key'],body:route.request().postData()});
   if(submissions.length===1){const real=await route.fetch();expect(real.ok()).toBe(true);committed=C.M03TaskDetail.parse(await real.json());await route.abort('failed');return;}
   await route.continue();
  });
  await assignment.click();await expect(page.getByText('Submission outcome unknown.',{exact:false})).toBeVisible();
  expect(submissions).toHaveLength(1);expect(submissions[0]?.key).toBeTruthy();
  const back=mobile?page.getByRole('link',{name:'Employees',exact:true}):roster.getByRole('link',{name:'All employees'});
  page.once('dialog',d=>void d.dismiss());await back.click();
  await expect(page.getByRole('button',{name:'Tasks',exact:true})).toHaveAttribute('aria-current','page');
  await expect(page.getByText('Submission outcome unknown.',{exact:false})).toBeVisible();
  page.once('dialog',d=>void d.accept());
  const sent=page.waitForResponse(r=>new URL(r.url()).pathname===base+'/tasks'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Reconcile exact request'}).click();
  const response=await sent;expect(response.ok()).toBe(true);
  const record=C.M03TaskDetail.parse(await response.json());expect(record.state).toBe('queued');expect(committed?.id).toBe(record.id);
  expect(submissions).toHaveLength(2);expect(submissions[1]).toEqual(submissions[0]);
  await expect(taskList.locator('.work-list-record')).toHaveCount(5);
  await expect(taskList.getByText('Synthetic M07 feedback task',{exact:true})).toHaveCount(0);
  await expect(page.getByText('Request acknowledged.',{exact:false})).toBeVisible();
  const read=await page.request.get(base+'/tasks/'+record.id,{headers:{authorization}});expect(read.ok()).toBe(true);
  const persisted=C.M03TaskDetail.parse(await read.json());expect(persisted.id).toBe(record.id);expect(persisted.state).toBe('queued');expect(persisted.runs).toHaveLength(0);
  // Dispose of the test's exact queued assignment through the real authorized UI,
  // rather than leave a claimable job for another fixture or delete durable evidence.
  page.once('dialog',d=>void d.accept());
  await page.getByRole('button',{name:'Cancel work',exact:true}).click();
  const cancelled=await page.request.get(base+'/tasks/'+record.id,{headers:{authorization}});
  expect(cancelled.ok()).toBe(true);
  await expect.poll(async()=>{const refreshed=await page.request.get(base+'/tasks/'+record.id,{headers:{authorization}});if(!refreshed.ok())throw new Error('Cancelled work read unavailable');return C.M03TaskDetail.parse(await refreshed.json()).state;}).toBe('cancelled');
  await back.click();await expect(roster).toBeVisible();await expect(page.getByRole('status',{name:'Live synchronization'})).toHaveCount(0);
  await page.evaluate(()=>document.documentElement.style.fontSize='200%');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  await page.context().setOffline(true);await expect(roster).toHaveCount(0);
  await expect(page.getByText('Offline. Workspace records are hidden; no requests can be submitted.',{exact:false})).toBeVisible();
  await page.context().setOffline(false);await expect(roster).toBeVisible();
  // No guessed scope reads. A legitimate roster cannot authorize an arbitrary employee.
  const guessed='00000000-0000-4000-8000-000000000001';let guessedReads=0;
  page.on('request',r=>{if(new URL(r.url()).pathname.includes('/employments/'+guessed+'/'))guessedReads++});
  await page.evaluate(path=>{history.pushState(null,'',path);window.dispatchEvent(new PopStateEvent('popstate'));},workspace.replace(f.employment,guessed));
  await expect(page.getByText('Workspace unavailable.',{exact:true})).toBeVisible();
  expect(guessedReads).toBe(0);expect(rateLimited).toBe(0);
 }finally{await page.close();await f.close()}
});
