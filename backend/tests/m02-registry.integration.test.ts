import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';

const appUrl=process.env.TEST_DATABASE_URL,migrationUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!migrationUrl)throw new Error('Real disposable test DBs required');
for(const [address,role] of [[appUrl,'imbalance_app'],[migrationUrl,'imbalance_migrator']] as const){
 const url=new URL(address);
 if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/imbalance'||url.username!==role)throw new Error('Refusing non-disposable database');
}
const pool=new pg.Pool({connectionString:appUrl,max:8});
const owner=new pg.Client({connectionString:migrationUrl});
const issuer='https://m02-registry.identity.invalid/';
const runId=randomUUID();
const creator='creator-'+runId,employerA='employer-a-'+runId,employerB='employer-b-'+runId,outsider='other-'+runId;
type Row=Record<string,unknown>;
async function acting<T>(subject:string,work:(c:PoolClient)=>Promise<T>):Promise<T>{
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true),set_config('lock_timeout','5s',true),set_config('statement_timeout','10s',true)",[issuer,subject]);
  await c.query('SELECT imbalance.register_actor()');
  const result=await work(c);await c.query('COMMIT');return result;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function first(subject:string,statement:string,values:unknown[]=[]):Promise<Row>{
 return acting(subject,async c=>{
  const r=await c.query<Row>(statement,values);
  assert.equal(r.rowCount,1);assert.ok(r.rows[0]);return r.rows[0];
 });
}
async function scalarId(subject:string,statement:string,values:unknown[]=[]):Promise<string>{
 const r=await first(subject,statement,values);assert.equal(typeof r.id,'string');return String(r.id);
}
const json=(x:unknown)=>JSON.stringify(x);
const providerId=randomUUID(),foreignProviderId=randomUUID();
const fakeEnvelope=['test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)];
const config={
 role:'Growth Associate',instructions:'Private strategy text. Do not expose to employers.',
 responsibilities:['Research prospects'],procedures:['Verify evidence before claiming a result'],
 capabilities:['research.read','github.read'],
 limits:{maxTokens:2000,maxToolCalls:3,maxSeconds:120,maxCostMicros:4000}
};
const config2={...config,role:'Market Associate',capabilities:['research.read']};
const fingerprint=(r:Row)=>{assert.equal(typeof r.fingerprint,'string');return String(r.fingerprint);};
const versionView=(subject:string,version:string)=>first(subject,'SELECT * FROM imbalance.agent_versions WHERE id=$1',[version]);
const deployment=(subject:string,org:string,emp:string)=>first(subject,'SELECT * FROM imbalance.get_deployment($1,$2)',[org,emp]);
const prepare=(subject:string,org:string,emp:string,version:string,eRev:number,dRev:number,grants:string[],request=randomUUID())=>
 scalarId(subject,'SELECT imbalance.prepare_deployment($1,$2,$3,$4,$5,$6::jsonb,$7) AS id',[org,emp,version,eRev,dRev,json(grants),request]);
const confirm=(subject:string,org:string,emp:string,intent:string,credentialRevision:number,request=randomUUID())=>
 scalarId(subject,'SELECT imbalance.confirm_deployment($1,$2,$3,$4,$5) AS id',[org,emp,intent,credentialRevision,request]);
const check=(subject:string,org:string,emp:string,intent:string)=>
 first(subject,'SELECT * FROM imbalance.activation_preflight($1,$2,$3)',[org,emp,intent]);

async function createProvider(subject:string,id:string){
 await first(subject,'SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,'Fixture only','fixture/model','fixture/region',...fakeEnvelope]);
}
async function readyProvider(subject:string,id:string,revision:number){
 const key=randomUUID();
 await first(subject,'SELECT imbalance.m02_begin_probe($1,$2,$3)',[id,revision,key]);
 const r=await first(subject,'SELECT imbalance.m02_finish_probe($1,$2,$3,\'ready\',NULL,$4::jsonb) AS ok',[id,revision,key,JSON.stringify({generationRef:'gen-test-evidence',promptTokens:10,completionTokens:2,totalTokens:12,costUsd:0})]);
 assert.equal(r.ok,true);
}
async function allowNextProbe(id:string){
 // Move fixture timestamps, not production code or freshness guards. Probe
 // completion itself still uses the real restricted mutation and fresh evidence.
 await owner.query("UPDATE imbalance.provider_probes SET started_at=clock_timestamp()-interval '1 minute' WHERE credential_id=$1",[id]);
}
async function hire(org:string,employer:string,agent:string,agentCreator=creator):Promise<string>{
 const consent=randomBytes(32).toString('hex');
 const hash=createHash('sha256').update(consent).digest('hex');
 await first(employer,'SELECT imbalance.issue_offer_consent($1,$2,$3,$4)',[org,agent,hash,randomUUID()]);
 const invite=await scalarId(agentCreator,'SELECT imbalance.offer_employment_with_consent($1,$2,$3) AS id',[agent,hash,randomUUID()]);
 return scalarId(employer,'SELECT imbalance.accept_invite($1,$2) AS id',[invite,org]);
}
await owner.connect();
await test('M02 real PostgreSQL registry, private immutable versions and inert authority revisions',async t=>{
 try{
  const agent=await scalarId(creator,'SELECT imbalance.create_agent($1,$2) AS id',['Fixture agent',randomUUID()]);
  const otherAgent=await scalarId(outsider,'SELECT imbalance.create_agent($1,$2) AS id',['Other agent',randomUUID()]);
  const orgA=await scalarId(employerA,'SELECT imbalance.create_organization($1,$2) AS id',['A',randomUUID()]);
  const orgB=await scalarId(employerB,'SELECT imbalance.create_organization($1,$2) AS id',['B',randomUUID()]);
  const empA=await hire(orgA,employerA,agent),empB=await hire(orgB,employerB,agent);
  await createProvider(creator,providerId);await createProvider(outsider,foreignProviderId);
  let version='',version2='',hash1='',hash2='',otherVersion='';
  await t.test('reject invalid configuration and foreign resource before draft creation',async()=>{
   for(const bad of [
    {...config,unexpected:true},
    {...config,role:'   '},
    {...config,procedures:[]},
    {...config,capabilities:['research.read','research.read']},
    {...config,capabilities:['shell.execute']},
    {...config,limits:{...config.limits,maxTokens:100001}},
    {...config,limits:{...config.limits,maxToolCalls:1.5}},
    {...config,limits:{...config.limits,unexpected:1}},
    {...config,limits:null}
   ])await assert.rejects(()=>scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(bad),randomUUID()]),/INVALID_INPUT/);
   await assert.rejects(()=>scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,foreignProviderId,json(config),randomUUID()]),/NOT_FOUND/);
   await assert.rejects(()=>scalarId(outsider,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,foreignProviderId,json(config),randomUUID()]),/NOT_FOUND/);
   const count=await first(creator,'SELECT count(*)::int AS n FROM imbalance.agent_versions');
   assert.equal(count.n,0);
  });
  await t.test('canonical config exact replay and immutable draft; unpublished cannot pin',async()=>{
   const request=randomUUID();
   version=await scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(config),request]);
   hash1=fingerprint(await versionView(creator,version));
   const canonical={...config,capabilities:[...config.capabilities].reverse()};
   assert.equal(await scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(canonical),request]),version);
   const duplicate=await scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(canonical),randomUUID()]);
   assert.equal(fingerprint(await versionView(creator,duplicate)),hash1);
   await assert.rejects(()=>scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(config2),request]),/IDEMPOTENCY_CONFLICT/);
   await assert.rejects(()=>acting(creator,c=>c.query("UPDATE imbalance.agent_versions SET config='{}' WHERE id=$1",[version])),/permission denied/i);
   await assert.rejects(owner.query("UPDATE imbalance.agent_versions SET created_at=created_at+interval '1 second' WHERE id=$1",[version]),/INVALID_TRANSITION/);
   const foreign=await acting(employerA,c=>c.query('SELECT * FROM imbalance.agent_versions WHERE id=$1',[version]));
   assert.equal(foreign.rowCount,0);
   const candidates=await acting(employerA,c=>c.query('SELECT * FROM imbalance.list_employment_versions($1,$2,NULL)',[orgA,empA]));
   assert.equal(candidates.rowCount,0);
   await assert.rejects(()=>prepare(employerA,orgA,empA,version,1,0,['research.read']),/NOT_FOUND/);
   await assert.rejects(()=>scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,hash1]),/UNAVAILABLE/);
   assert.equal((await versionView(creator,version)).state,'draft');
  });
  await t.test('only creator can publish exact fingerprint; employer projection is redacted',async()=>{
   await readyProvider(creator,providerId,1);
   await readyProvider(outsider,foreignProviderId,1);
   otherVersion=await scalarId(outsider,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[otherAgent,foreignProviderId,json(config),randomUUID()]);
   const otherHash=fingerprint(await versionView(outsider,otherVersion));
   await scalarId(outsider,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[otherAgent,otherVersion,otherHash]);
   await assert.rejects(()=>scalarId(employerA,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,hash1]),/NOT_FOUND/);
   await assert.rejects(()=>scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,'a'.repeat(64)]),/STALE_REVISION/);
   assert.equal(await scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,hash1]),version);
   assert.equal(await scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,hash1]),version);
   const audit=await owner.query("SELECT count(*)::int n FROM imbalance.audit_events WHERE target_id=$1 AND event_type='agent_version.published_development'",[version]);
   assert.equal(audit.rows[0]?.n,1);
   version2=await scalarId(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',[agent,providerId,json(config2),randomUUID()]);
   hash2=fingerprint(await versionView(creator,version2));assert.notEqual(hash2,hash1);
   await scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version2,hash2]);
   for(const [subject,org,emp] of [[employerA,orgA,empA],[employerB,orgB,empB]] as const){
    const r=await acting(subject,c=>c.query<Row>('SELECT * FROM imbalance.list_employment_versions($1,$2,NULL)',[org,emp]));
    assert.equal(r.rowCount,2);assert.deepEqual(new Set(r.rows.map(x=>x.id)),new Set([version,version2]));
    for(const row of r.rows){
     assert.deepEqual(Object.keys(row).sort(),['id','fingerprint','role','capabilities','limits','created_at','published_at'].sort());
     assert.equal(JSON.stringify(row).includes(config.instructions),false);
    }
   }
   await assert.rejects(()=>acting(employerA,c=>c.query('SELECT * FROM imbalance.list_employment_versions($1,$2,NULL)',[orgB,empB])),/NOT_FOUND/);
   await assert.rejects(()=>prepare(employerA,orgA,empA,otherVersion,1,0,[]),/NOT_FOUND/);
  });
  await t.test('deny by default, exact one-use scoped approval and current non-executable pin',async()=>{
   assert.deepEqual((await deployment(employerA,orgA,empA)).grants,[]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'draft');
   await assert.rejects(()=>prepare(employerA,orgA,empA,version,1,0,['email.send']),/FORBIDDEN/);
   await assert.rejects(()=>prepare(creator,orgA,empA,version,1,0,[]),/NOT_FOUND/);
   await assert.rejects(()=>prepare(employerA,orgB,empB,version,1,0,[]),/NOT_FOUND/);
   const req=randomUUID();
   const intent=await prepare(employerA,orgA,empA,version,1,0,['research.read'],req);
   assert.equal(await prepare(employerA,orgA,empA,version,1,0,['research.read'],req),intent);
   await assert.rejects(()=>prepare(employerA,orgA,empA,version2,1,0,['research.read'],req),/IDEMPOTENCY_CONFLICT/);
   await assert.rejects(()=>check(employerB,orgB,empB,intent),/NOT_FOUND/);
   await assert.rejects(()=>check(creator,orgA,empA,intent),/NOT_FOUND/);
   await assert.rejects(()=>confirm(employerA,orgA,empA,intent,2),/STALE_REVISION/);
   const evidence=await check(employerA,orgA,empA,intent);
   assert.equal(evidence.credential_id,providerId);assert.equal(evidence.credential_revision,1);
   assert.equal(evidence.ciphertext,fakeEnvelope[2]);
   const confirmation=randomUUID(),revId=await confirm(employerA,orgA,empA,intent,1,confirmation);
   assert.equal(await confirm(employerA,orgA,empA,intent,1,confirmation),revId);
   await assert.rejects(()=>confirm(employerA,orgA,empA,intent,1),/CONFLICT/);
   await assert.rejects(()=>check(employerA,orgA,empA,intent),/CONFLICT/);
   const pin=await deployment(employerA,orgA,empA);
   assert.equal(pin.status,'configured');assert.equal(pin.executable,false);assert.equal(pin.version_id,version);
   assert.equal(pin.revision,1);assert.deepEqual(pin.grants,['research.read']);
   const dep=await owner.query('SELECT state FROM imbalance.deployments WHERE id=$1',[pin.deployment_id]);
   assert.equal(dep.rows[0]?.state,'draft');
   assert.equal((await deployment(employerB,orgB,empB)).status,'draft');
   await assert.rejects(()=>deployment(creator,orgA,empA),/NOT_FOUND/);
   await assert.rejects(()=>acting(employerA,c=>c.query('SELECT * FROM imbalance.deployment_intents')),/permission denied/i);
   await assert.rejects(()=>acting(employerA,c=>c.query('SELECT * FROM imbalance.deployment_revisions')),/permission denied/i);
   await assert.rejects(()=>acting(employerA,c=>c.query('SELECT * FROM imbalance.provider_secrets')),/permission denied/i);
   await assert.rejects(owner.query('UPDATE imbalance.deployment_revisions SET grants=$1::jsonb WHERE id=$2',[json([]),revId]),/INVALID_TRANSITION/);
  });
  await t.test('missing current envelope fails closed despite ready metadata and exact approval',async()=>{
   const pending=await prepare(employerA,orgA,empA,version,1,1,[]);
   const removed=await owner.query<Row>('DELETE FROM imbalance.provider_secrets WHERE credential_id=$1 RETURNING *',[providerId]);
   assert.equal(removed.rowCount,1);const saved=removed.rows[0];assert.ok(saved);
   try{
    assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
    await assert.rejects(()=>check(employerA,orgA,empA,pending),/UNAVAILABLE/);
    await assert.rejects(()=>confirm(employerA,orgA,empA,pending,1),/UNAVAILABLE/);
    const unchanged=await first(employerA,'SELECT * FROM imbalance.get_deployment_intent($1,$2,$3)',[orgA,empA,pending]);
    assert.equal(unchanged.consumed_at,null);
   }finally{
    await owner.query('INSERT INTO imbalance.provider_secrets(credential_id,creator_id,revision,key_id,nonce,ciphertext,tag,commitment) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [saved.credential_id,saved.creator_id,saved.revision,saved.key_id,saved.nonce,saved.ciphertext,saved.tag,saved.commitment]);
   }
  });
  await t.test('expiry and rollback cannot consume or duplicate approvals; cross-tenant concurrency isolated',async()=>{
   const expires=await prepare(employerA,orgA,empA,version,1,1,[]);
   // Time-shift the disposable approval fixture; no time sleep or guard bypass.
   await owner.query("UPDATE imbalance.deployment_intents SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '5 minutes' WHERE id=$1",[expires]);
   await assert.rejects(()=>check(employerA,orgA,empA,expires),/CONFLICT/);
   await assert.rejects(()=>confirm(employerA,orgA,empA,expires,1),/CONFLICT/);
   const toRollback=await prepare(employerA,orgA,empA,version2,1,1,[]);
   const request=randomUUID();
   await assert.rejects(()=>acting(employerA,async c=>{
    await c.query('SELECT imbalance.confirm_deployment($1,$2,$3,$4,$5)',[orgA,empA,toRollback,1,request]);
    throw new Error('Injected transaction rollback');
   }),/Injected transaction rollback/);
   assert.equal((await deployment(employerA,orgA,empA)).revision,1);
   await confirm(employerA,orgA,empA,toRollback,1,request);
   assert.equal((await deployment(employerA,orgA,empA)).revision,2);
   assert.equal((await deployment(employerA,orgA,empA)).version_id,version2);
   const first=await prepare(employerA,orgA,empA,version,1,2,[]);
   const second=await prepare(employerA,orgA,empA,version2,1,2,[]);
   const independent=await prepare(employerB,orgB,empB,version,1,0,['github.read']);
   const outcomes=await Promise.allSettled([
     confirm(employerA,orgA,empA,first,1),
     confirm(employerA,orgA,empA,second,1),
     confirm(employerB,orgB,empB,independent,1)
   ]);
   assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,2);
   const rejected=outcomes.find(x=>x.status==='rejected');
   assert.ok(rejected?.status==='rejected');assert.match(String(rejected.reason),/STALE_REVISION/);
   assert.equal((await deployment(employerA,orgA,empA)).revision,3);
   const pinB=await deployment(employerB,orgB,empB);assert.equal(pinB.revision,1);assert.deepEqual(pinB.grants,['github.read']);
  });
  await t.test('expired evidence and re-probe must not revive a stale pin or stale approval',async()=>{
   const staleApproval=await prepare(employerA,orgA,empA,version,1,3,[]);
   await owner.query("UPDATE imbalance.provider_connections SET validated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[providerId]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
   await assert.rejects(()=>check(employerA,orgA,empA,staleApproval),/UNAVAILABLE/);
   await allowNextProbe(providerId);await readyProvider(creator,providerId,1);
   assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
   assert.equal((await deployment(employerB,orgB,empB)).status,'stale');
   await assert.rejects(()=>confirm(employerA,orgA,empA,staleApproval,1),/STALE_REVISION/);
   const fresh=await prepare(employerA,orgA,empA,version,1,3,[]);
   await confirm(employerA,orgA,empA,fresh,1);
   assert.equal((await deployment(employerA,orgA,empA)).status,'configured');
   assert.equal((await deployment(employerB,orgB,empB)).status,'stale');
  });
  await t.test('known live key failure invalidates proof without exposing employer to creator',async()=>{
   const pending=await prepare(employerA,orgA,empA,version,1,4,[]);
   await check(employerA,orgA,empA,pending);
   await assert.rejects(()=>first(employerB,'SELECT imbalance.activation_report_failure($1,$2,$3,$4,$5)',[orgB,empB,pending,1,'invalid_credential']),/NOT_FOUND/);
   const result=await first(employerA,'SELECT imbalance.activation_report_failure($1,$2,$3,$4,$5) AS ok',[orgA,empA,pending,1,'invalid_credential']);
   assert.equal(result.ok,true);assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
   const metadata=await first(creator,'SELECT state,last_failure FROM imbalance.provider_connections WHERE id=$1',[providerId]);
   assert.deepEqual(metadata,{state:'invalid',last_failure:'invalid_credential'});
   await assert.rejects(()=>confirm(employerA,orgA,empA,pending,1),/UNAVAILABLE/);
   const audits=await acting(creator,c=>c.query('SELECT * FROM imbalance.audit_events WHERE event_type=$1',['deployment.provider_check_failed']));
   assert.equal(audits.rowCount,0);
   const employerAudit=await acting(employerA,c=>c.query('SELECT target_id FROM imbalance.audit_events WHERE event_type=$1',['deployment.provider_check_failed']));
   assert.deepEqual(employerAudit.rows,[{target_id:pending}]);
   await allowNextProbe(providerId);await readyProvider(creator,providerId,1);
  });
  await t.test('rotation, suspension/restoration and termination fence delayed approvals; other employer remains isolated',async()=>{
   const old=await prepare(employerA,orgA,empA,version,1,4,[]);
   await check(employerA,orgA,empA,old);
   await scalarId(creator,'SELECT imbalance.m02_rotate_provider($1,$2,$3,$4,$5,$6,$7,$8) AS id',[providerId,1,randomUUID(),...fakeEnvelope]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
   await assert.rejects(()=>confirm(employerA,orgA,empA,old,1),/UNAVAILABLE/);
   await allowNextProbe(providerId);await readyProvider(creator,providerId,2);
   await assert.rejects(()=>confirm(employerA,orgA,empA,old,1),/STALE_REVISION/);
   const fresh=await prepare(employerA,orgA,empA,version,1,4,['research.read']);
   await confirm(employerA,orgA,empA,fresh,2);
   const b=await prepare(employerB,orgB,empB,version,1,1,['github.read']);
   await confirm(employerB,orgB,empB,b,2);
   assert.equal((await deployment(employerB,orgB,empB)).status,'configured');
   const delayed=await prepare(employerA,orgA,empA,version,1,5,[]);
   await first(employerA,'SELECT imbalance.transition_employment($1,$2,\'suspended\',1)',[orgA,empA]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'suspended');
   await assert.rejects(()=>check(employerA,orgA,empA,delayed),/INVALID_TRANSITION/);
   await first(employerA,'SELECT imbalance.transition_employment($1,$2,\'active\',2)',[orgA,empA]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'stale');
   await assert.rejects(()=>confirm(employerA,orgA,empA,delayed,2),/STALE_REVISION/);
   const latest=await prepare(employerA,orgA,empA,version,3,5,[]);
   await first(employerA,'SELECT imbalance.transition_employment($1,$2,\'terminated\',3)',[orgA,empA]);
   assert.equal((await deployment(employerA,orgA,empA)).status,'terminated');
   await assert.rejects(()=>confirm(employerA,orgA,empA,latest,2),/INVALID_TRANSITION/);
   assert.equal((await deployment(employerB,orgB,empB)).status,'configured');
   await scalarId(creator,'SELECT imbalance.revoke_agent_version($1,$2,$3) AS id',[agent,version,hash1]);
   await scalarId(creator,'SELECT imbalance.revoke_agent_version($1,$2,$3) AS id',[agent,version,hash1]);
   assert.equal((await deployment(employerB,orgB,empB)).status,'stale');
   await assert.rejects(()=>prepare(employerB,orgB,empB,version,1,2,[]),/NOT_FOUND/);
   await assert.rejects(()=>scalarId(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) AS id',[agent,version,hash1]),/INVALID_TRANSITION/);
   await scalarId(creator,'SELECT imbalance.m02_revoke_provider($1,$2,$3) AS id',[providerId,2,randomUUID()]);
   await assert.rejects(()=>prepare(employerB,orgB,empB,version2,1,2,[]),/UNAVAILABLE/);
   const secret=await acting(creator,c=>c.query('SELECT * FROM imbalance.m02_secret($1)',[providerId]));assert.equal(secret.rowCount,0);
  });
  await t.test('pilot caps retain immutable evidence and reject new history without replay or pruning',async()=>{
   // Seed large histories only as the disposable fixture owner; the actual
   // boundary operations are invoked by the restricted runtime actor below.
   await owner.query(`INSERT INTO imbalance.agent_versions(agent_id,creator_id,credential_id,provider,model,endpoint,config,fingerprint,request_id)
    SELECT v.agent_id,v.creator_id,v.credential_id,v.provider,v.model,v.endpoint,v.config,v.fingerprint,gen_random_uuid()
    FROM imbalance.agent_versions v CROSS JOIN generate_series(1,99) WHERE v.id=$1`,[otherVersion]);
   await assert.rejects(()=>scalarId(outsider,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) AS id',
    [otherAgent,foreignProviderId,json(config2),randomUUID()]),/UNAVAILABLE/);
   assert.equal((await first(outsider,'SELECT count(*)::int n FROM imbalance.agent_versions WHERE agent_id=$1',[otherAgent])).n,100);

   const org=await scalarId(outsider,'SELECT imbalance.create_organization($1,$2) AS id',['Quota fixture',randomUUID()]);
   const emp=await hire(org,outsider,otherAgent,outsider);
   const request=randomUUID(),intent=await prepare(outsider,org,emp,otherVersion,1,0,[],request);
   const cloneIntent=`INSERT INTO imbalance.deployment_intents(organization_id,employment_id,deployment_id,agent_id,owner_id,version_id,
     fingerprint,employment_revision,deployment_revision,credential_revision,credential_validated_at,grants,request_id,created_at,expires_at)
     SELECT i.organization_id,i.employment_id,i.deployment_id,i.agent_id,i.owner_id,i.version_id,i.fingerprint,i.employment_revision,
      i.deployment_revision,i.credential_revision,i.credential_validated_at,i.grants,gen_random_uuid(),i.created_at,i.expires_at
     FROM imbalance.deployment_intents i CROSS JOIN generate_series(1,$2::int) WHERE i.id=$1`;
   await owner.query(cloneIntent,[intent,63]);
   await assert.rejects(()=>prepare(outsider,org,emp,otherVersion,1,0,[]),/UNAVAILABLE/);
   assert.equal(await prepare(outsider,org,emp,otherVersion,1,0,[],request),intent);
   await owner.query("UPDATE imbalance.deployment_intents SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '2 days'+interval '5 minutes' WHERE organization_id=$1",[org]);
   await owner.query(cloneIntent,[intent,1984]);
   await assert.rejects(()=>prepare(outsider,org,emp,otherVersion,1,0,[]),/UNAVAILABLE/);
   assert.equal(await prepare(outsider,org,emp,otherVersion,1,0,[],request),intent);
   assert.equal((await owner.query('SELECT count(*)::int n FROM imbalance.deployment_intents WHERE organization_id=$1',[org])).rows[0]?.n,2048);

   const otherOrg=await scalarId(outsider,'SELECT imbalance.create_organization($1,$2) AS id',['Revision cap fixture',randomUUID()]);
   const otherEmp=await hire(otherOrg,outsider,otherAgent,outsider);
   const seed=await owner.query<Row>(`INSERT INTO imbalance.deployment_revisions(deployment_id,employment_id,organization_id,agent_id,revision,
    employment_revision,version_id,fingerprint,credential_revision,credential_validated_at,grants,configured_at)
    SELECT d.id,d.employment_id,d.organization_id,e.agent_id,n,e.revision,v.id,v.fingerprint,p.revision,p.validated_at,'[]'::jsonb,clock_timestamp()
    FROM imbalance.deployments d JOIN imbalance.employments e ON e.id=d.employment_id
      JOIN imbalance.agent_versions v ON v.id=$2 JOIN imbalance.provider_connections p ON p.id=v.credential_id
      CROSS JOIN generate_series(1,256) n WHERE d.employment_id=$1 RETURNING id,revision`,[otherEmp,otherVersion]);
   assert.equal(seed.rowCount,256);
   const last=seed.rows.find(x=>x.revision===256);assert.ok(last);
   await owner.query('UPDATE imbalance.deployments SET current_revision_id=$1 WHERE employment_id=$2',[last.id,otherEmp]);
   assert.equal((await deployment(outsider,otherOrg,otherEmp)).revision,256);
   await assert.rejects(()=>prepare(outsider,otherOrg,otherEmp,otherVersion,1,256,[]),/UNAVAILABLE/);
   assert.equal((await deployment(outsider,otherOrg,otherEmp)).revision,256);
  });
  await t.test('tool definitions expose inert scoped metadata, not execution APIs',async()=>{
   const r=await acting(employerA,c=>c.query<Row>('SELECT * FROM imbalance.list_m02_tools()'));
   assert.equal(r.rowCount,7);
   assert.deepEqual(r.rows.map(x=>x.id).sort(),['calendar.read','calendar.write','email.draft','email.read','email.send','github.read','research.read']);
   assert.equal(r.rows.every(x=>x.executable===false),true);
   assert.deepEqual(r.rows.filter(x=>x.requires_approval===true).map(x=>x.id).sort(),['calendar.write','email.send']);
   await assert.rejects(()=>acting(employerA,c=>c.query('SELECT imbalance.m02_config_valid($1::jsonb)',[json(config)])),/permission denied/i);
  });
 }finally{await pool.end();await owner.end();}
});
