import {test,expect} from '@playwright/test';
import {fixture,login,openOrg,layout} from './m07-fixture.js';

test('UI02 named employee and compact spatial status rows and direct detail links',async({page},testInfo)=>{
 const f=await fixture(testInfo.project.name);
 try{
  const base='/api/v1/organizations/'+f.org+'/employments/'+f.employment;
  const titleReads:string[]=[];let rateLimited=0;
  page.on('request',r=>{const p=new URL(r.url()).pathname;if(r.method()==='GET'&&p.startsWith(base+'/tasks/'))titleReads.push(p)});
  page.on('response',r=>{if(r.status()===503&&r.headers()['retry-after'])rateLimited++});
  await login(page,'friend');await openOrg(page,f.orgName);
  // Greeting is presentation-only, and the circular profile control
  // preserves the existing authorized identity and consent disclosure.
  const greeting=page.locator('.workspace-greeting'),profile=page.locator('summary[aria-label="Profile"]');
  await expect(greeting).toHaveText(await page.evaluate(()=>{const h=new Date().getHours();return h<12?'Good morning':h<18?'Good afternoon':'Good evening'}));
  await layout(page,profile);
  const alignment=await profile.evaluate(el=>{const r=el.getBoundingClientRect(),header=el.closest('.workspace-account')!.getBoundingClientRect(),g=el.closest('.workspace-account')!.querySelector('.workspace-greeting')!.getBoundingClientRect();return {circle:Math.abs(r.width-r.height)<1&&getComputedStyle(el).borderRadius==='50%',right:Math.abs(r.right-header.right)<1,apart:g.right<=r.left}});
  expect(alignment).toEqual({circle:true,right:true,apart:true});
  await expect(page.locator('.identity code')).not.toBeVisible();
  await profile.focus();await profile.press('Enter');
  await expect(page.locator('.identity code')).toHaveText(/^[a-f0-9-]{36}$/i);
  await expect(page.getByLabel('Organization ID for collaborator consent')).toBeVisible();
  await profile.press('Enter');
  await expect(page.locator('.identity code')).not.toBeVisible();
  const overview=page.getByRole('article',{name:'Selected employee work status'});
  await expect(overview.locator('.employee-name')).toHaveText(f.agentName);
  await expect(overview.locator('.employee-role')).toHaveText('Growth & Research Associate');
  const incomplete=overview.getByRole('region',{name:'Incomplete',exact:true});
  const pending=overview.getByRole('region',{name:'Pending',exact:true});
  const completed=overview.getByRole('region',{name:'Completed execution',exact:true});
  await expect(incomplete.getByText('7 of 9 tasks incomplete',{exact:true})).toBeVisible();
  await expect(pending.getByText('1 of 9 tasks pending',{exact:true})).toBeVisible();
  await expect(completed.getByText('1 of 9 tasks completed',{exact:true})).toBeVisible();
  expect(await completed.locator('.band-count').evaluate(el=>getComputedStyle(el).color)).toBe('rgb(34, 102, 69)');
  await expect(incomplete.locator('.band-icon')).toHaveCSS('color','rgb(150, 45, 50)');
  await expect(pending.locator('.band-icon')).toHaveCSS('color','rgb(168, 117, 0)');
  await expect(completed.locator('.band-icon')).toHaveCSS('color','rgb(34, 102, 69)');
  const surface=await overview.evaluate(el=>getComputedStyle(el).backgroundColor);
  const tones=await Promise.all([incomplete,pending,completed].map(el=>el.evaluate(e=>getComputedStyle(e).backgroundColor)));
  expect(tones).toEqual([surface,surface,surface]);
  for(const category of [incomplete,pending,completed]){
   await expect(category).toHaveCSS('border-bottom-width','0px');
   await expect(category.locator('.band-count')).toHaveCSS('border-top-width','0px');
   await expect(category.locator('.band-count')).toHaveCSS('text-align','right');
   await expect(category.locator('.task-list li').first()).toHaveCSS('border-bottom-width','0px');
   const geometry=await category.evaluate(el=>{const header=el.querySelector('.band-header')!.getBoundingClientRect(),list=el.querySelector('.task-list')!.getBoundingClientRect(),count=el.querySelector('.band-count')!,heading=el.querySelector('h3')!,row=el.querySelector('.home-task')!,title=row.querySelector('.task-title')!.getBoundingClientRect(),status=row.querySelector('.task-meta')!.getBoundingClientRect(),link=row.querySelector('.task-detail-link')!.getBoundingClientRect(),date=row.querySelector('time')!.getBoundingClientRect();return {stacked:list.top>=header.bottom,indent:title.left-heading.getBoundingClientRect().left,dateAligned:Math.abs(title.left-date.left)<1,ratio:parseFloat(getComputedStyle(count).fontSize)/parseFloat(getComputedStyle(heading).fontSize),right:count.getBoundingClientRect().left>=heading.getBoundingClientRect().right,firstLine:Math.abs(title.top-status.top)<8&&Math.abs(status.top-link.top)<8&&title.right<=status.left&&status.right<=link.left,onlyDateBelow:date.top>=Math.max(title.bottom,status.bottom,link.bottom)}});
   expect(geometry.stacked&&geometry.dateAligned).toBe(true);
   expect(geometry.indent).toBeGreaterThan(4);
   expect(geometry.indent).toBeLessThan(13);
   expect(geometry.ratio).toBeLessThan(1);
   expect(geometry.right).toBe(true);
   expect(geometry.firstLine&&geometry.onlyDateBelow).toBe(true);
  }
  expect(await overview.locator('.work-bands').evaluate(el=>parseFloat(getComputedStyle(el).rowGap))).toBeGreaterThanOrEqual(32);
  // UI06: both sections share one surface and their category counts share an
  // exact right edge. A flat section must not become a stack of nested cards.
  const countEdges=await overview.locator('.band-count').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().right));
  expect(Math.max(...countEdges)-Math.min(...countEdges)).toBeLessThan(1.5);
  await expect(overview).toHaveCSS('box-shadow','none');
  await expect(page.getByRole('article',{name:'Organization structure'})).toHaveCSS('box-shadow','none');
  await expect(page.locator('.organization-overview')).toHaveCSS('background-color','rgb(255, 255, 255)');

  await expect(incomplete.locator('.task-list li')).toHaveCount(7);
  await expect(incomplete.getByRole('link',{name:/View details/})).toHaveCount(7);
  await expect(pending.locator('.task-list li')).toHaveCount(1);
  await expect(completed.locator('.task-list li')).toHaveCount(1);
  await expect(pending.getByText('Prepare a market intelligence briefing.',{exact:true})).toBeVisible();
  await expect(completed.getByText('Review competitor positioning.',{exact:true})).toBeVisible();
  await expect(completed.getByText('Submitted',{exact:true})).toBeVisible();
  await expect(completed.getByRole('link',{name:/Submitted · not independently verified/})).toHaveCount(1);
  await expect(completed.getByText('Cancelled',{exact:true})).toHaveCount(0);
  const scroll=incomplete.getByRole('list',{name:'Incomplete tasks'});
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
  await expect(incomplete.getByText('Inspect repository evidence',{exact:true})).toBeVisible();
  expect(new Set(titleReads).size).toBeLessThan(7);
  const first=incomplete.getByRole('link',{name:/Inspect repository evidence/});
  await layout(page,first);
  await expect(first.locator('.task-detail-link')).toHaveCSS('color','rgb(22, 85, 168)');
  await expect(first.locator('.task-detail-link')).toHaveText('View details');
  const header=overview.locator('.overview-heading');
  await expect(header.getByRole('link',{name:'View all work'})).toBeVisible();
  await expect(overview.getByRole('link',{name:'View all work'})).toHaveCount(1);
  if(process.env.UI02_PREVIEW==='1'){await profile.evaluate(el=>(el as HTMLElement).blur());await page.screenshot({path:testInfo.outputPath('ui02-greeting.png')});await page.locator('.organization-overview').screenshot({path:testInfo.outputPath('ui02-refined.png')});}
  // Reach the last record with a keyboard scroll, no category pagination.
  await scroll.focus();await scroll.press('End');
  await expect.poll(()=>scroll.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await expect(incomplete.getByText('Review research sources',{exact:true})).toBeInViewport();
  await expect(incomplete.getByRole('link',{name:/Review research sources/})).toBeVisible();
  await scroll.press('Home');
  await expect.poll(()=>scroll.evaluate(el=>el.scrollTop)).toBe(0);
  await expect(incomplete.getByText('Inspect repository evidence',{exact:true})).toBeInViewport();
  expect(titleReads.filter(p=>p===titleReads[0])).toHaveLength(1);
  await page.evaluate(()=>document.documentElement.style.fontSize='200%');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  // Task-level blue links open the exact master-detail record immediately.
  await completed.getByRole('link',{name:/Review competitor positioning.*View details/}).click();
  const list=page.getByRole('region',{name:'Work records'}).getByRole('region',{name:'Task list',exact:true});
  const details=page.getByRole('region',{name:'Task details'});
  await expect(list.getByRole('button',{name:'All work',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(details.getByRole('heading',{name:'Task evidence'})).toBeVisible();
  await expect(details.getByText(f.evidence,{exact:true})).toBeVisible();
  await expect(details.getByRole('button',{name:'Back to tasks'})).toBeVisible();
  await expect(list.getByRole('button',{name:'Inspect work: Review competitor positioning.'})).toHaveAttribute('aria-current','true');
  if(process.env.UI02_PREVIEW==='1')await page.locator('.work-browser').screenshot({path:testInfo.outputPath('ui02-full-work.png')});
  await details.getByRole('button',{name:'Back to tasks'}).click();
  await expect(list.getByRole('heading',{name:'Task list'})).toBeFocused();
  await expect(details.getByRole('heading',{name:'Task evidence'})).toHaveCount(0);
  await list.getByRole('button',{name:'Incomplete',exact:true}).click();
  await expect(list.locator('.work-list-record')).toHaveCount(7);
  await list.getByRole('button',{name:'Inspect work: Inspect repository evidence'}).click();
  await expect(details.getByText('No run has started.',{exact:true})).toBeVisible();
  await expect(details.getByText(f.evidence,{exact:true})).toHaveCount(0);
  await list.getByRole('button',{name:'Inspect work: Prepare lead criteria'}).click();
  await expect(details.getByText('Prepare lead criteria',{exact:true})).toBeVisible();
  await expect(details.getByText('Inspect repository evidence',{exact:true})).toHaveCount(0);
  await details.getByRole('button',{name:'Back to tasks'}).click();
  await list.getByRole('button',{name:'All work',exact:true}).click();
  await expect(list.locator('.work-list-record')).toHaveCount(8);
  await list.getByRole('button',{name:'Next task page'}).click();
  await expect(list.locator('.work-list-record')).toHaveCount(1);
  await list.getByRole('button',{name:'Previous task page'}).click();
  await expect(list.locator('.work-list-record')).toHaveCount(8);
  await page.evaluate(()=>document.documentElement.style.fontSize='200%');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  await page.getByRole('link',{name:'← '+f.orgName,exact:true}).click();
  await expect(page.getByRole('article',{name:'Selected employee work status'})).toBeVisible();
  await page.getByRole('article',{name:'Selected employee work status'}).getByRole('link',{name:'View all work'}).click();
  await expect(page.getByRole('region',{name:'Task list',exact:true}).getByRole('button',{name:'All work',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('link',{name:'← '+f.orgName,exact:true}).click();
  await expect(page.getByRole('article',{name:'Selected employee work status'})).toBeVisible();
  const guessed='00000000-0000-4000-8000-000000000001';
  await page.evaluate(path=>{history.pushState(null,'',path);window.dispatchEvent(new PopStateEvent('popstate'));},'/org/'+f.org+'/employee/'+f.employment+'?view=work&task='+guessed);
  await expect(page.getByText('This task is not in the authorized recent work window.',{exact:false})).toBeVisible();
  expect(titleReads.some(path=>path.endsWith(guessed))).toBe(false);
  expect(rateLimited).toBe(0);
 }finally{await page.close();await f.close()}
});
