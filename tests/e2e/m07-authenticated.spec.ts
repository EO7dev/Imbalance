import {test,expect,devices} from '@playwright/test';
import {randomUUID} from "node:crypto";
import * as C from '@imbalance/contracts';
import {workGroupRecords} from '../../frontend/src/work-hierarchy.js';

import {fixture,login,openOrg,layout} from './m07-fixture.js';

test('M07 real employer records, exact follow-up reconciliation, notifications, offline and scope isolation',async({browser},testInfo)=>{
 const device=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!device)throw new Error('Unknown profile');
 const {defaultBrowserType:_type,...settings}=device;
 const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true,serviceWorkers:'block'})));
 const f=await fixture(undefined,undefined,true);
 try{
  const [employer,other,creator]=await Promise.all(contexts.map(c=>c.newPage()));if(!employer||!other||!creator)throw new Error('Missing browser page');
  let rateLimited=0;for(const page of [employer,other,creator])page.on('response',r=>{if(r.status()===503&&r.headers()['retry-after']){rateLimited++;console.log('M07 browser ingress guard response',new URL(r.url()).pathname,r.headers()['retry-after']);}});
  const base='/api/v1/organizations/'+f.org+'/employments/'+f.employment,workspace='/org/'+f.org+'/employee/'+f.employment,secretaryBase='/api/v1/organizations/'+f.org+'/secretary/'+f.employment;
  const otherMe=other.waitForRequest(r=>new URL(r.url()).pathname==='/api/v1/me'),creatorMe=creator.waitForRequest(r=>new URL(r.url()).pathname==='/api/v1/me');
  await Promise.all([login(employer,'friend'),login(other,'creator'),login(creator,'collaborator')]);
  const otherToken=(await otherMe).headers()['authorization'],creatorToken=(await creatorMe).headers()['authorization'];if(!otherToken||!creatorToken)throw new Error('Missing authenticated identities');
  // Capture authentication from the actual application requests, never invent a token.
  const current=employer.waitForRequest(r=>new URL(r.url()).pathname===base+'/workspace');
  await openOrg(employer,f.orgName);
  const overview=employer.getByRole('article',{name:'Selected employee work status'});
  const tree=employer.getByRole('article',{name:'Organization structure'});
  {const selector=tree.getByRole('button',{name:new RegExp(f.agentName)});await expect(selector).toBeVisible();if(await selector.getAttribute('aria-pressed')!=='true')await selector.click();}
  await expect(tree.getByRole('button',{name:new RegExp(f.agentName)})).toHaveAttribute('aria-pressed','true');
  await expect(tree.getByRole('button',{name:new RegExp(f.agentName)}).getByText('Active employment',{exact:true})).toBeVisible();
  await expect(overview.getByText('1 of 5 tasks completed',{exact:true})).toBeVisible();
  await expect(overview.getByText('4 of 5 tasks incomplete',{exact:true})).toBeVisible();
  const incomplete=overview.getByRole('region',{name:'Incomplete',exact:true});
  await expect(incomplete.locator('.task-list li')).toHaveCount(4);
  await expect(incomplete.getByRole('link',{name:/View details/})).toHaveCount(4);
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
  await expect(overview.getByText('1 of 5 tasks completed',{exact:true})).toHaveCount(0);
  await overview.getByRole('button',{name:'Refresh work status'}).click();
  await expect(overview.getByText('1 of 5 tasks completed',{exact:true})).toBeVisible();
  await contexts[0]!.setOffline(true);
  await expect(employer.getByText('Offline. Workspace records are hidden until you reconnect.')).toBeVisible();
  await expect(tree).toHaveCount(0);await expect(overview).toHaveCount(0);
  await contexts[0]!.setOffline(false);{const selector=tree.getByRole('button',{name:new RegExp(f.agentName)});await expect(selector).toBeVisible();if(await selector.getAttribute('aria-pressed')!=='true')await selector.click();}await expect(overview.getByText('1 of 5 tasks completed',{exact:true})).toBeVisible();
  await employer.getByRole('link',{name:'Secretary',exact:true}).click();
  const token=(await current).headers()['authorization'];if(!token)throw new Error('Missing bearer authorization');
  await expect(employer.getByText('Runtime unavailable',{exact:true})).toBeVisible();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await layout(employer,employer.getByRole('button',{name:'Chat',exact:true}));
  const chatNav=employer.getByRole('button',{name:'Chat',exact:true});await chatNav.focus();await expect(chatNav).toBeFocused();await chatNav.press('Enter');
  await expect(chatNav).toHaveAttribute('aria-current','page');
  await expect(employer.getByText('Synthetic M07 feedback task',{exact:true})).toBeVisible();
  const memory=employer.getByRole('heading',{name:'Memory access',exact:true});await expect(memory).toBeVisible();
  const source=employer.locator('.secretary-memory-row').filter({hasText:'Research worker'});await expect(source.getByText('Not shared',{exact:true})).toBeVisible();
  employer.once('dialog',d=>void d.accept());await source.getByRole('button',{name:'Grant access'}).click();await expect(source.getByText('Access granted',{exact:true})).toBeVisible();
  await expect(source.getByText('Access granted',{exact:true})).toHaveAttribute('data-granted','true');
  const messageState=employer.locator('.conversation-state').filter({hasText:'Submitted'});
  await expect(messageState).toHaveAttribute('data-tone','submitted');
  await expect(messageState.locator('svg')).toBeVisible();
  await expect(employer.locator('.m07-message').first()).toHaveCSS('border-radius','0px');
  await expect(employer.getByRole('button',{name:'View response and evidence',exact:true})).toHaveCSS('text-decoration-line','underline');
  await expect(employer.getByRole('button',{name:'View response and evidence',exact:true})).toHaveCSS('color','rgb(22, 85, 168)');
  await expect(employer.locator('.organisation-runtime')).toHaveCSS('background-color','rgb(255, 246, 223)');
  await expect(employer.locator('.secretary-memory')).toHaveCSS('box-shadow','none');


  if(process.env.UI05_PREVIEW==='1')await employer.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('secretary-conversation.png')});
  employer.once('dialog',d=>void d.accept());await source.getByRole('button',{name:'Revoke access'}).click();await expect(source.getByText('Not shared',{exact:true})).toBeVisible();

  await employer.getByRole('button',{name:'View response and evidence',exact:true}).click();
  await expect(employer.getByText(f.evidence,{exact:true})).toBeVisible();
  const inspector=employer.getByRole('region',{name:'Response details'});await expect(inspector.getByText('Agent-submitted evidence; not an independent verification.',{exact:true})).toBeVisible();
  if(testInfo.project.name==='mobile')await expect(employer.locator('.conversation-main')).not.toBeVisible();else await expect(employer.locator('.conversation-main')).toBeVisible();
  await expect(inspector.getByText('Recorded request data',{exact:true})).not.toBeVisible();
  await inspector.getByText('Technical details',{exact:true}).click();await expect(inspector.getByText(f.deliverableDigest,{exact:true})).toBeVisible();
  await inspector.getByText('Technical details',{exact:true}).click();
  if(process.env.UI05_PREVIEW==='1')await employer.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('secretary-evidence.png')});
  expect(await employer.evaluate(()=>('__m07Injected' in window))).toBe(false);
  await employer.getByRole('button',{name:'Use as follow-up',exact:true}).click();
  await expect(employer.getByText('Follow-up evidence: '+f.deliverableDigest,{exact:true})).toBeVisible();
  await employer.getByLabel('Message',{exact:true}).fill('Please clarify the submitted evidence.');
  const send=employer.getByRole('button',{name:'Queue message',exact:true});
  await expect(send).toBeEnabled();
  // Simulate a lost response after the real server committed. Do not mock the operation.
  const sent:{key:string|undefined;body:string|null}[]=[];
  await employer.route('**'+secretaryBase+'/conversation',async route=>{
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
  const records=await employer.request.get(secretaryBase+'/conversation',{headers:{authorization:token}});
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
  {const selector=tree.getByRole('button',{name:new RegExp(f.agentName)});await expect(selector).toBeVisible();if(await selector.getAttribute('aria-pressed')!=='true')await selector.click();}
  await expect(overview.getByText('1 of 6 tasks pending',{exact:true})).toBeVisible();
  const pendingBand=overview.getByRole('region',{name:'Pending',exact:true});
  await expect(pendingBand.getByText('Title unavailable',{exact:true})).toBeVisible();
  await expect(pendingBand.getByRole('link',{name:/Queued · not executed · Title unavailable/})).toHaveCount(1);
  await expect(pendingBand.getByText('Substituted title',{exact:true})).toHaveCount(0);
  await overview.getByRole('button',{name:'Refresh work status'}).click();
  const pendingTask=overview.getByRole('link',{name:/Please clarify the submitted evidence/});
  await expect(pendingTask.locator('.task-title')).toHaveText('Please clarify the submitted evidence.');
  await expect(pendingBand.getByText(/previousDeliverable/)).toHaveCount(0);
  if(process.env.UI02_PREVIEW==='1')await employer.locator('.organization-overview').screenshot({path:testInfo.outputPath('ui02-pending.png')});
  await pendingTask.click();
  await expect(employer.getByRole('button',{name:'Tasks',exact:true})).toHaveAttribute('aria-current','page');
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
   const deniedSecretary=await unauthorized.request.get(secretaryBase+'/conversation',{headers:{authorization:auth}});expect(deniedSecretary.status()).toBe(404);
   for(const path of ['/workspace','/conversation','/notifications','/events']){
    const response=await unauthorized.request.get(base+path,{headers:{authorization:auth},timeout:10000});
    expect(response.status()).toBe(404);
   }
   await expect(unauthorized.getByText(f.evidence,{exact:true})).toHaveCount(0);
  }
  // Real API history survives application reload, and no fake response appears.
  await employer.reload();await expect(employer.getByRole('button',{name:'Sign in securely'})).toBeVisible();
  await login(employer,'friend');await openOrg(employer,f.orgName);await employer.getByRole('link',{name:'Secretary',exact:true}).click();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await employer.getByRole('button',{name:'Chat',exact:true}).click();
  await expect(employer.getByText('Please clarify the submitted evidence.',{exact:true})).toHaveCount(1);
  await employer.getByRole('link',{name:'← '+f.orgName,exact:true}).click();
  {const selector=tree.getByRole('button',{name:new RegExp(f.agentName)});await expect(selector).toBeVisible();if(await selector.getAttribute('aria-pressed')!=='true')await selector.click();}
  await expect(overview.getByText('5 of 6 tasks incomplete',{exact:true})).toBeVisible();
  await expect(overview.getByText('0 of 6 tasks pending',{exact:true})).toBeVisible();
  await expect(overview.getByText('1 of 6 tasks completed',{exact:true})).toBeVisible();
  await expect(overview.getByRole('link',{name:/Please clarify the submitted evidence/}).locator('.task-title')).toHaveText('Please clarify the submitted evidence.');
  if(process.env.UI02_PREVIEW==='1')await employer.locator('.organization-overview').screenshot({path:testInfo.outputPath('ui02-incomplete.png')});
  expect(rateLimited).toBe(0);
 }finally{await Promise.all(contexts.map(c=>c.close()));await f.close();}
});


test('UI02 mixed task states preserve server recency except unresolved reconciliation',()=>{
 const row=(state:C.M03TaskSummary['state'],day:number):C.M03TaskSummary=>{const at=new Date(Date.UTC(2026,11,day)).toISOString();return C.M03TaskSummary.parse({id:randomUUID(),pinId:randomUUID(),eventId:randomUUID(),kind:'assignment',state,createdAt:at,updatedAt:at,cancelRequested:false})};
 const queued=row('queued',27),running1=row('running',26),running2=row('running',25),running3=row('running',24);
 const cancelled=row('cancelled',23),failed=row('failed',22),cancelled2=row('cancelled',21),uncertain=row('reconciliation_required',20);
 const records=[queued,running1,running2,running3,cancelled,failed,cancelled2,uncertain];
 expect(workGroupRecords(records,'pending').map(t=>t.id)).toEqual([queued.id,running1.id,running2.id,running3.id]);
 expect(workGroupRecords(records,'incomplete').map(t=>t.id)).toEqual([uncertain.id,cancelled.id,failed.id,cancelled2.id]);
});
