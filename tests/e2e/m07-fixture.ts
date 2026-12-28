import {expect} from '@playwright/test';
import type {Page,Locator} from '@playwright/test';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import * as C from '@imbalance/contracts';
import {z} from 'zod';

export async function login(page:Page,actor:'collaborator'|'friend'|'creator'){
 await page.goto('/');await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 await page.getByRole('button',{name:'Sign in as '+actor}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}
export async function openOrg(page:Page,name:string){await page.getByRole('link',{name:'Organizations'}).click();await page.getByRole('link',{name:name+' owner',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()}
export async function layout(page:Page,action:Locator){await expect(action).toBeVisible();const v=page.viewportSize();if(!v)throw new Error('Missing viewport');await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);const b=await action.boundingBox();if(!b)throw new Error('Missing action bounds');expect(b.height).toBeGreaterThanOrEqual(44);expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(v.width+1)}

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
export async function fixture(device?:string,display?:{agentName:string;orgName:string},asSecretary=false){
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
  const key=randomUUID(),agentName=display?.agentName??(device?(device==='mobile'?'Morgan':'Avery'):'Research Associate '+key.slice(0,8)),orgName=display?.orgName??(device?(device==='mobile'?'Meridian Research Studio':'Northstar Research Studio'):'Northstar Research '+key.slice(0,8));
  const agent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',[agentName,randomUUID()]));
  const creator=C.Id.parse((await owner.query<Row>('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
  const artifact=randomUUID(),build=randomUUID(),digest='f'.repeat(64),commit='a'.repeat(40),repository='fixture/m07-ui',repositoryId=Number.parseInt(key.replace(/-/g,'').slice(0,10),16)+1;
  const grants=['research.read'],budget={maxCostMicros:100000,maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxComputeSeconds:1200,maxStorageBytes:100000};
  const config={role:device?'Growth & Research Associate':'Growth & Research',instructions:'Test M07 browser controls',responsibilities:['One'],procedures:['One'],capabilities:grants,limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
  // M05/M06 already consumed four probes for this real synthetic creator in
  // the full regression database. M07's two independent viewport identities
  // can legitimately share the same creator-owned, currently validated fixture
  // provider connection. Do not bypass, reset or weaken the five-probe limit.
  const available=await owner.query<Row>("SELECT id FROM imbalance.provider_connections WHERE creator_id=$1 AND name='M07 Workspace Fixture Provider' AND provider='openrouter' AND model='fixture/model' AND endpoint='fixture/region' AND revision=1 AND state='ready' AND validated_at<=clock_timestamp() AND validated_at>clock_timestamp()-interval '15 minutes'",[creator]);
  if(available.rows.length>1)throw new Error('Ambiguous verified M07 fixture provider');
  const cred=available.rows[0]?C.Id.parse(available.rows[0].id):randomUUID();
  if(available.rows.length===0){
   await exec('creator','SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'M07 Workspace Fixture Provider','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
   const probe=randomUUID();
   expect(await exec('creator','SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe])).toBe(true);
   await exec('creator',"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
  }
  const probes=(await owner.query<Row>("SELECT count(*)::integer AS n FROM imbalance.provider_probes WHERE creator_id=$1 AND started_at>=clock_timestamp()-interval '1 day'",[creator])).rows[0]?.n;
  expect(typeof probes).toBe('number');expect(Number(probes)).toBeLessThanOrEqual(5);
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
  const employment=C.Id.parse(await exec('friend',asSecretary?'SELECT imbalance.accept_secretary_invite($1,$2) v':'SELECT imbalance.accept_invite($1,$2) v',[invite,org]));
  const intent=C.Id.parse(await exec('friend','SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[org,employment,version,JSON.stringify(grants),randomUUID()]));
  await exec('friend','SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[org,employment,intent,randomUUID()]);
  const executionIntent=C.Id.parse(await exec('friend','SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[org,employment,artifact,digest,version,fingerprint,JSON.stringify(grants),JSON.stringify(budget),randomUUID()]));
  const pin=C.Id.parse(await exec('friend','SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[org,employment,executionIntent,randomUUID()]));
  let sourceEmployment:string|null=null;
  if(asSecretary){
   const sourceAgent=C.Id.parse(await exec('creator','SELECT imbalance.create_agent($1,$2) v',['Research worker',randomUUID()]));
   const sourceConsent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
   await exec('friend','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[org,sourceAgent,sourceConsent,randomUUID()]);
   const sourceInvite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[sourceAgent,sourceConsent,randomUUID()]));
   sourceEmployment=C.Id.parse(await exec('friend','SELECT imbalance.accept_invite($1,$2) v',[sourceInvite,org]));
  }
  const otherOrgName='M07 second employer '+key.slice(0,8);
  const otherOrg=C.Id.parse(await exec('other','SELECT imbalance.create_organization($1,$2) v',[otherOrgName,randomUUID()]));
  const otherConsent=createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex');
  await exec('other','SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[otherOrg,agent,otherConsent,randomUUID()]);
  const otherInvite=C.Id.parse(await exec('creator','SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,otherConsent,randomUUID()]));
  const otherEmployment=C.Id.parse(await exec('other','SELECT imbalance.accept_invite($1,$2) v',[otherInvite,otherOrg]));
  const work=async(statement:string,args:unknown[]=[])=> (await worker.query<Row>(statement,args)).rows[0]?.v;
  const task=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:device?'Review competitor positioning.':'Synthetic M07 feedback task'})]));
  const claim=z.object({runId:C.Id,fence:C.Id,taskId:C.Id,reserved:C.M03Budget}).parse(await work('SELECT imbalance.m03_claim() v'));
  expect(claim.taskId).toBe(task);
  const run=[claim.runId,claim.fence] as const;
  expect(await work('SELECT imbalance.m03_begin_provision($1,$2) v', [...run])).toBe(true);
  expect(await work('SELECT imbalance.m03_mark_provision($1,$2,$3) v',[...run,'synthetic-m07-fixture'])).toBe(true);
  const evidence=device?'Reviewed three sample market sources. Identified two research gaps and drafted a follow-up brief. Test evidence; no live agent executed.':'Synthetic M07 evidence '+randomUUID()+' <script>window.__m07Injected=true</script>';
  expect(await work('SELECT imbalance.m03_submit_deliverable($1,$2,1,$3,$4) v',[...run,'sample',evidence])).toBe(true);
  const deliverableDigest=C.M05Digest.parse((await owner.query<Row>('SELECT digest FROM imbalance.m03_deliverables WHERE run_id=$1 AND ordinal=1',[claim.runId])).rows[0]?.digest);
  // The sandbox journal is synthetic, never an attested provider call. The
  // production worker functions still enforce exact evidence and terminal state.
  expect(await work('SELECT imbalance.m03_finish($1,$2,$3,$4::jsonb,$5::jsonb) v',[...run,'submitted',JSON.stringify(claim.reserved),JSON.stringify({sandboxId:'synthetic-m07-fixture',cleanupConfirmed:true,exitCode:0})])).toBe(true);
  // Seven real cancelled tasks exercise the three-row preview and paged detail disclosure without
  // leaving pending work that could interfere with the next fixture's claim.
  for(const objective of (device?['Review research sources','Compare candidate suppliers','Draft competitor review','Validate market assumptions','Check the briefing outline','Prepare lead criteria','Inspect repository evidence']:['Review research sources','Check the briefing outline','Prepare lead criteria','Inspect repository evidence'])){
   const cancelled=C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'assignment',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({objective,acceptanceCriteria:['Fixture only'],payload:{}})]));
   expect(await exec('friend','SELECT imbalance.m03_cancel($1,$2,$3) v',[org,employment,cancelled])).toBe(true);
  }
  const pendingTask=device?C.Id.parse(await exec('friend',"SELECT imbalance.m03_enqueue($1,$2,$3,$4,'message',$5::jsonb) v",[org,employment,pin,randomUUID(),JSON.stringify({message:'Prepare a market intelligence briefing.'})])):null;
  const finish=async()=>{try{if(pendingTask)expect(await exec('friend','SELECT imbalance.m03_cancel($1,$2,$3) v',[org,employment,pendingTask])).toBe(true)}finally{await close()}};
  return {org,orgName,sourceEmployment,otherOrg,otherOrgName,otherEmployment,agent,agentName,employment,pin,version,artifact,task,runId:claim.runId,deliverableDigest,evidence,pendingTask,close:finish};
 }catch(e){await close();throw e}
}
