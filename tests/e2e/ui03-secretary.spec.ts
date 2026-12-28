import {test,expect,devices} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {login,openOrg,layout} from './m07-fixture.js';

test('organisation secretary hiring is explicit; missing and unconfigured chat fail closed',async({browser},testInfo)=>{
 const profile=devices[testInfo.project.name==='mobile'?'Pixel 7':'Desktop Chrome'];if(!profile)throw new Error('Missing device');
 const {defaultBrowserType:_type,...settings}=profile;
 const contexts=await Promise.all([0,1].map(()=>browser.newContext({...settings,baseURL:'http://127.0.0.1:5173',ignoreHTTPSErrors:true})));
 try{
  const [employer,creator]=await Promise.all(contexts.map(c=>c.newPage()));if(!employer||!creator)throw new Error('Missing authenticated page');
  await Promise.all([login(employer,'friend'),login(creator,'creator')]);
  const suffix=randomUUID().slice(0,8),org='Secretary Office '+suffix,name='Secretary '+suffix;
  await employer.getByLabel('Organization name').fill(org);await employer.getByRole('button',{name:'Create',exact:true}).click();
  await openOrg(employer,org);await employer.getByRole('link',{name:'Secretary',exact:true}).click();
  await expect(employer.getByRole('heading',{name:'No secretary assigned',exact:true})).toBeVisible();
  await expect(employer.getByLabel('Message',{exact:true})).toHaveCount(0);
  await employer.getByRole('link',{name:'Manage hiring',exact:true}).click();await expect(employer.getByRole('heading',{name:'Employment offers',exact:true})).toBeVisible();
  await creator.getByRole('link',{name:'Studio',exact:true}).click();await creator.getByLabel('Agent name').fill(name);await creator.getByRole('button',{name:'Create',exact:true}).click();
  const agent=creator.locator('article').filter({has:creator.getByRole('heading',{name,exact:true})});const agentId=await agent.getByLabel('Agent ID').textContent();if(!agentId)throw new Error('Missing creator identity');
  await employer.getByLabel('Intended agent ID').fill(agentId);await employer.getByRole('button',{name:'Generate employment consent'}).click();
  const code=await employer.getByLabel('Employment consent code').textContent();if(!code)throw new Error('Missing real consent');
  await agent.getByLabel('Employment consent code').fill(code);await agent.getByRole('button',{name:'Offer employment'}).click();await expect(agent.getByLabel('Employment consent code')).toHaveValue('');
  await employer.getByRole('button',{name:'Refresh offers',exact:true}).click();
  const offer=employer.locator('article').filter({has:employer.getByRole('heading',{name:'Employment offers',exact:true})}).locator('.item').filter({hasText:name});
  const accept=offer.getByRole('button',{name:'Accept as secretary',exact:true});await layout(employer,accept);employer.once('dialog',d=>void d.accept());
  await accept.click();await expect(offer.getByText('accepted',{exact:false})).toBeVisible();
  await employer.getByRole('link',{name:'Secretary',exact:true}).click();
  await expect(employer.getByRole('heading',{name:'Organisation secretary',exact:true})).toBeVisible();
  await expect(employer.getByRole('heading',{name,exact:true})).toBeVisible();
  await expect(employer.getByRole('status',{name:'Live synchronization'})).toHaveText('connected');
  await expect(employer.getByText('Runtime unavailable',{exact:true})).toBeVisible();
  await expect(employer.getByRole('button',{name:'Queue message',exact:true})).toBeDisabled();
  await expect(employer.getByText('A current approved deployment is required before submitting messages.')).toBeVisible();
  await expect(employer.getByText('No other current employees.',{exact:true})).toBeVisible();
  if(process.env.UI03_PREVIEW==='1')await employer.locator('.organisation-workspace').screenshot({path:testInfo.outputPath('secretary-empty-deployment.png')});
 }finally{await Promise.all(contexts.map(c=>c.close()))}
});
