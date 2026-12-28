import {test,expect} from '@playwright/test';
import type {Page} from '@playwright/test';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
type Row=Record<string,unknown>;
function disposableUrl(variable:string,role:string){
 const raw=process.env[variable];if(!raw)throw new Error('Disposable fixture database required');const u=new URL(raw);
 if(u.protocol!=='postgresql:'||u.username!==role||u.pathname!=='/imbalance'||!['127.0.0.1','localhost'].includes(u.hostname))throw new Error('Refusing non-disposable database');return raw;
}
async function login(page:Page,actor:'collaborator'|'friend'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();await page.getByRole('button',{name:'Sign in as '+actor}).click();await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
async function fixture(){
 const app=new pg.Pool({connectionString:disposableUrl('TEST_DATABASE_URL','imbalance_app')});
 const owner=new pg.Pool({connectionString:disposableUrl('TEST_MIGRATION_DATABASE_URL','imbalance_migrator')});
 const acting=async(actor:'collaborator'|'friend',statement:string,params:unknown[])=>{
  const db=await app.connect();try{await db.query('BEGIN');await db.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",['https://127.0.0.1:3443','fixture-'+actor]);await db.query('SELECT imbalance.register_actor()');const q=await db.query<Row>(statement,params);await db.query('COMMIT');return q.rows[0]?.v;}catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
 };
 try{
  const key=randomUUID(),agentName='M08 draft fixture '+key.slice(0,8),orgName='M08 metadata fixture '+key.slice(0,8);
  const agent=C.Id.parse(await acting('collaborator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  // Reuse a current synthetic fixture connection when the preceding browser
  // suites consumed the creator's probe quota. Never reset the quota.
  const existing=(await owner.query<Row>("SELECT id FROM imbalance.provider_connections WHERE creator_id=$1 AND model='fixture/model' AND endpoint='fixture/region' AND state='ready' AND validated_at>clock_timestamp()-interval '15 minutes' ORDER BY validated_at DESC LIMIT 1",[creator])).rows[0];
  const cred=existing?C.Id.parse(existing.id):randomUUID();
  if(!existing){await acting('collaborator','SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'M08 fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);const probe=randomUUID();expect(await acting('collaborator','SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe])).toBe(true);await acting('collaborator',"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);}
  const version=C.Id.parse(await acting('collaborator','SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,JSON.stringify({role:'Fixture',instructions:'Private browser test fixture',responsibilities:['One'],procedures:['One'],capabilities:['research.read'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}}),randomUUID()]));
  const fp=String((await owner.query<Row>('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
  await acting('collaborator','SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,version,fp]);
  const artifact=randomUUID(),build=randomUUID(),repo='fixture/m08-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,$2,$3,1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[creator,repositoryId,repo]);
  await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,$4,$5,$6,'agent.mjs',$7,'blocked','sandbox_verification_required')",[build,agent,creator,repositoryId,repo,'a'.repeat(40),randomUUID()]);
  await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,agent,creator,'f'.repeat(64),'{}','[]']);
  await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);
  const evaluation=C.M06Evaluation.parse(await acting('collaborator','SELECT imbalance.m06_request($1,$2,$3::jsonb) v',[agent,randomUUID(),JSON.stringify({candidate:{versionId:version,artifactId:artifact,snapshotId:null},baseline:null})]));
  const org=C.Id.parse(await acting('friend','SELECT imbalance.create_organization($1,$2) v',[orgName,randomUUID()]));
  const consent=createHash('sha256').update(randomUUID()).digest('hex');
  await acting('friend','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[org,agent,consent,randomUUID()]);
  const invite=C.Id.parse(await acting('collaborator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,consent,randomUUID()]));
  const employment=C.Id.parse(await acting('friend','SELECT imbalance.accept_invite($1,$2) v',[invite,org]));
  return {agentName,orgName,agent,org,employment,evaluation};
 }finally{await Promise.all([app.end(),owner.end()])}
}
test('M08 private listing draft, withdrawal, readiness and scoped employment metadata',async({page})=>{
 const f=await fixture();await login(page,'collaborator');await page.getByRole('link',{name:'Studio'}).click();await page.getByRole('button',{name:'Release readiness',exact:true}).click();await expect(page.getByText('Production release blocked. Independent live verification required.')).toBeVisible();
 const card=page.locator('article.panel').filter({has:page.getByRole('heading',{name:f.agentName,exact:true})});await card.getByRole('button',{name:'Private hiring drafts',exact:true}).click();
 await expect(card.getByText('No drafts yet.')).toBeVisible();
 await card.getByRole('combobox',{name:'Evaluation',exact:true}).selectOption(f.evaluation.id);
 await card.getByLabel('Listing title').fill('Research associate');await card.getByLabel('Responsibilities',{exact:true}).fill('Market research');await card.getByLabel('Limitations',{exact:true}).fill('No live operation');
 await card.getByLabel('research.read',{exact:true}).check();
 await card.getByLabel('Maximum tokens').fill('1000');await card.getByLabel('Maximum tool calls').fill('5');await card.getByLabel('Maximum seconds').fill('60');await card.getByLabel('Maximum cost (USD micros)').fill('100');await card.getByLabel('Monthly price (USD cents, manual settlement)').fill('500');
 await card.getByRole('button',{name:'Save private draft'}).click();await expect(card.getByText('Revision 1 · draft')).toBeVisible();await expect(card.getByText('Unverified · never published · hiring unavailable')).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
 page.once('dialog',d=>void d.accept());await card.getByRole('button',{name:'Withdraw private draft'}).click();await expect(card.getByText('Revision 2 · withdrawn')).toBeVisible();await expect(card.getByText('Revision 1 · draft')).toBeVisible();
 await page.reload();await login(page,'collaborator');await page.getByRole('link',{name:'Studio'}).click();await card.getByRole('button',{name:'Private hiring drafts',exact:true}).click();await expect(card.getByText('Revision 2 · withdrawn')).toBeVisible();
 // Real OIDC user session must not be allowed to export employer data.
 await page.evaluate(org=>{history.pushState(null,'','/org/'+org);window.dispatchEvent(new PopStateEvent('popstate'))},f.org);await expect(page.getByRole('alert').filter({hasText:'Resource not found or unavailable.'})).toBeVisible();
 await page.getByRole('button',{name:'Sign out'}).click();await login(page,'friend');await page.getByRole('link',{name:f.orgName+' owner',exact:true}).click();await page.getByRole('link',{name:'Manage organisation',exact:true}).click();
 await page.getByRole('button',{name:'Employment metadata export',exact:true}).click();await expect(page.getByText('Employment: active · revision 1 · 0 task summaries.')).toBeVisible();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download employment metadata'}).click()]);expect(download.suggestedFilename()).toBe('employment-metadata-'+f.employment+'.json');
 const stream=await download.createReadStream();const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));const exported=C.M08Export.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));expect(exported.employmentId).toBe(f.employment);expect(exported.organizationId).toBe(f.org);expect(exported.scope).toBe('employment_metadata_only');
});
