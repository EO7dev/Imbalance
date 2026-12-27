import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import type {PoolClient} from 'pg';
import {M08Listing,M08Listings,M08Export,M06Evaluation,M06Profile,M03Execution} from '@imbalance/contracts';
import {createDatabase} from '../src/infrastructure/database.js';
import {buildServer} from '../src/http/server.js';
import {generateKeyPair,SignJWT} from 'jose';
import {tokenVerifier} from '../src/modules/identity/auth.js';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!ownerUrl)throw new Error('Real disposable M08 database roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator']] as const){const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing nondisposable database');}
const pool=new pg.Pool({connectionString:appUrl}),owner=new pg.Client({connectionString:ownerUrl});
const issuer='https://m08.identity.invalid/',suffix=randomUUID(),creator='creator'+suffix,stranger='stranger'+suffix,A='a'+suffix,B='b'+suffix;
const json=(x:unknown)=>JSON.stringify(x),id=(x:unknown)=>String(x),hash=(v:string)=>createHash('sha256').update(v).digest('hex');
async function acting<T>(subject:string,fn:(c:PoolClient)=>Promise<T>){const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[issuer,subject]);await c.query('SELECT imbalance.register_actor()');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function app(s:string,q:string,args:unknown[]=[]){return acting(s,async c=>(await c.query<Record<string,unknown>>(q,args)).rows[0]?.v);}
const cfg={issuer,jwksUrl:issuer+'jwks',audience:'https://m08.api.invalid',tokenType:'at+jwt'};
const {publicKey,privateKey}=await generateKeyPair('RS256');
const db=createDatabase(appUrl);await db.check();const http=buildServer(db,tokenVerifier(cfg,async()=>publicKey));await http.ready();
async function token(s:string){return new SignJWT({}).setIssuer(issuer).setAudience(cfg.audience).setSubject(s).setProtectedHeader({alg:'RS256',typ:'at+jwt'}).setIssuedAt().setExpirationTime('20m').sign(privateKey);}
const cred=randomUUID(),config={role:'Fixture',instructions:'Private instructions, never a listing',responsibilities:['research'],procedures:['verify'],capabilities:['research.read'],limits:{maxTokens:10000,maxToolCalls:50,maxSeconds:300,maxCostMicros:100000}};
const terms={title:'Research Associate',responsibilities:'Market research',limitations:'No live verified execution',capabilities:['research.read'],limits:{maxTokens:1000,maxToolCalls:10,maxSeconds:60,maxCostMicros:1000},intervalSeconds:null,computePayer:'creator',price:{currency:'USD',monthlyMinor:5000,settlement:'manual'}};
await owner.connect();
await test('M08 private drafts and release boundaries with real PostgreSQL',async t=>{
try{
 const agent=id(await app(creator,'SELECT imbalance.create_agent($1,$2) v',['Fixture',randomUUID()]));
 const other=id(await app(stranger,'SELECT imbalance.create_agent($1,$2) v',['Other',randomUUID()]));
 const ca=id((await owner.query('SELECT creator_id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.creator_id);
 await app(creator,'SELECT imbalance.m02_create_provider($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[cred,'Fixture','fixture/model','fixture/region','test-key','A'.repeat(16),'B'.repeat(43),'C'.repeat(22),'d'.repeat(64)]);
 const probe=randomUUID();await app(creator,'SELECT imbalance.m02_begin_probe($1,1,$2) v',[cred,probe]);
 await app(creator,"SELECT imbalance.m02_finish_probe($1,1,$2,'ready',NULL,$3::jsonb) v",[cred,probe,json({generationRef:'gen-test-evidence',promptTokens:1,completionTokens:1,totalTokens:2,costUsd:0})]);
 const version=id(await app(creator,'SELECT imbalance.create_agent_version($1,$2,$3::jsonb,$4) v',[agent,cred,json(config),randomUUID()]));
 const fp=id((await owner.query('SELECT fingerprint FROM imbalance.agent_versions WHERE id=$1',[version])).rows[0]?.fingerprint);
 await app(creator,'SELECT imbalance.publish_agent_version($1,$2,$3) v',[agent,version,fp]);
 await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,1,'fixture/repo',1,clock_timestamp(),clock_timestamp()+interval '1 hour')",[ca]);
 const artifact=randomUUID(),build=randomUUID(),digest=hash(artifact);
 await owner.query("INSERT INTO imbalance.m03_artifact_builds(id,agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason) VALUES($1,$2,$3,1,'fixture/repo',$4,'agent.mjs',$5,'blocked','sandbox_verification_required')",[build,agent,ca,'a'.repeat(40),randomUUID()]);
 await owner.query('INSERT INTO imbalance.m03_artifacts(id,build_id,agent_id,creator_id,digest,manifest,files) VALUES($1,$2,$3,$4,$5,$6,$7)',[artifact,build,agent,ca,digest,'{}','[]']);
 await owner.query("UPDATE imbalance.m03_artifact_builds SET status='ready',reason=NULL,artifact_id=$1 WHERE id=$2",[artifact,build]);
 const evaluation=M06Evaluation.parse(await app(creator,'SELECT imbalance.m06_request($1,$2,$3::jsonb) v',[agent,randomUUID(),json({candidate:{versionId:version,artifactId:artifact,snapshotId:null},baseline:null})]));
 const draft={kind:'draft',expectedRevision:0,evaluationId:evaluation.id,terms};
 const command=(s:string,g:string,b:unknown,k=randomUUID())=>app(s,'SELECT imbalance.m08_listing_command($1,$2,$3::jsonb) v',[g,k,json(b)]);
 const listing=(s:string,g=agent)=>app(s,'SELECT imbalance.m08_listings($1) v',[g]).then(v=>M08Listings.parse(v));
 const key=randomUUID();let first!:ReturnType<typeof M08Listing.parse>;
 await t.test('draft validation denies guessed ownership, substituted evaluation, capabilities and resource escalation',async()=>{
  await assert.rejects(()=>pool.query('SELECT * FROM imbalance.m08_listing_revisions'),/permission denied/);
  await assert.rejects(()=>command(stranger,agent,draft),/NOT_FOUND/);
  await assert.rejects(()=>command(creator,other,draft),/NOT_FOUND/);
  await assert.rejects(()=>command(stranger,other,draft),/NOT_FOUND/);
  await assert.rejects(()=>listing(A),/NOT_FOUND/);
  for(const b of [null,{...draft,kind:'publish'},{...draft,terms:{...terms,capabilities:['email.send']}},{...draft,terms:{...terms,limits:{...terms.limits,maxTokens:20000}}},{...draft,terms:{...terms,price:{...terms.price,settlement:'auto'}}},{...draft,terms:{...terms,title:'bad\u202e'}},{...draft,terms:{...terms,price:{...terms.price,monthlyMinor:1.5}}}])await assert.rejects(()=>command(creator,agent,b),/INVALID_INPUT/);
  assert.deepEqual((await listing(creator)).items,[]);
 });
 await t.test('duplicate and competing draft requests preserve a single immutable version',async()=>{
  const [a,b]=await Promise.all([command(creator,agent,draft,key),command(creator,agent,draft,key)]);
  first=M08Listing.parse(a);assert.deepEqual(a,b);assert.equal(first.bindingDigest,evaluation.bindingDigest);
  assert.equal(first.hiringAvailable,false);assert.equal(first.certification,'unverified');
  assert.ok(!json(first).includes(config.instructions));
  await assert.rejects(()=>command(creator,agent,{...draft,terms:{...terms,title:'Different'}},key),/IDEMPOTENCY_CONFLICT/);
  const next={...draft,expectedRevision:1};const competing=await Promise.allSettled([command(creator,agent,next),command(creator,agent,{...next,terms:{...terms,title:'Competing'}})]);
  assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
  const rejected=competing.find(x=>x.status==='rejected');assert.match(String(rejected?.reason),/STALE_REVISION/);
  assert.equal((await listing(creator)).items.length,2);
  await assert.rejects(()=>owner.query("UPDATE imbalance.m08_listing_revisions SET status='withdrawn' WHERE agent_id=$1",[agent]),/immutable|INVALID_TRANSITION/i);
 });
 await t.test('certification unavailable prevents any invite or consume, withdrawal is revision-bound',async()=>{
  const preflight=(s:string,b:unknown)=>app(s,'SELECT imbalance.m08_hire_preflight($1,$2::jsonb) v',[agent,json(b)]);
  const b={expectedRevision:2,bindingDigest:first.bindingDigest,certificateId:randomUUID()};
  const before=(await owner.query('SELECT count(*)::int n FROM imbalance.hiring_invites WHERE agent_id=$1',[agent])).rows[0]?.n;
  await assert.rejects(()=>preflight(stranger,b),/NOT_FOUND/);
  await assert.rejects(()=>preflight(creator,{...b,bindingDigest:'a'.repeat(64)}),/STALE_REVISION/);
  await assert.rejects(()=>preflight(creator,b),/UNAVAILABLE/);
  const consentOrg=id(await app(A,'SELECT imbalance.create_organization($1,$2) v',['Consent only',randomUUID()]));
  const consentCode=randomBytes(32).toString('hex'),consentHash=hash(consentCode);
  await app(A,'SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[consentOrg,agent,consentHash,randomUUID()]);
  const response=await http.inject({method:'POST',url:'/api/v1/agents/'+agent+'/private-listing/hire',headers:{authorization:'Bearer '+await token(creator),'idempotency-key':randomUUID()},payload:{...b,consentCode}});
  assert.equal(response.statusCode,503);assert.equal(response.json().error.code,'UNAVAILABLE');
  assert.equal((await owner.query('SELECT consumed_at FROM imbalance.offer_consents WHERE organization_id=$1 AND agent_id=$2',[consentOrg,agent])).rows[0]?.consumed_at,null);
  assert.equal((await owner.query('SELECT count(*)::int n FROM imbalance.hiring_invites WHERE agent_id=$1',[agent])).rows[0]?.n,before);
  // Synthetic operator receipt only in this disposable database.
  const report={kind:'imbalance.independent.v1',evaluationId:evaluation.id,bindingDigest:first.bindingDigest,
   issuedAt:Date.now(),expiresAt:Date.now()+60000,suite:hash('suite'),evaluator:hash('evaluator'),evidence:hash(randomUUID())};
  await assert.rejects(()=>app(creator,'SELECT imbalance.p04_import($1,$2) v',[json(report),'A'.repeat(86)]),/permission denied/);
  const certificateId=id((await owner.query('SELECT imbalance.p04_import($1,$2) v',[json(report),'A'.repeat(86)])).rows[0]?.v);
  const request=randomUUID();
  const send=async()=>http.inject({method:'POST',url:'/api/v1/agents/'+agent+'/private-listing/hire',headers:{authorization:'Bearer '+await token(creator),'idempotency-key':request},payload:{...b,certificateId,consentCode}});
  const sent=await send();assert.equal(sent.statusCode,200,sent.body);
  const invite=sent.json().inviteId;assert.equal((await send()).json().inviteId,invite);
  const url='/api/v1/organizations/'+consentOrg+'/invites/'+invite+'/terms';
  const headers={authorization:'Bearer '+await token(A)};
  assert.equal((await http.inject({method:'GET',url,headers:{authorization:'Bearer '+await token(B)}})).statusCode,404);
  const review=await http.inject({method:'GET',url,headers});assert.equal(review.statusCode,200,review.body);
  const offer=review.json();assert.equal(offer.certificateId,certificateId);
  await assert.rejects(()=>app(A,'SELECT imbalance.accept_invite($1,$2) v',[invite,consentOrg]),/UNAVAILABLE/);
  const accept=(payload:Record<string,unknown>)=>http.inject({method:'POST',url,headers,payload});
  assert.equal((await accept({...offer,termsDigest:hash('changed')})).statusCode,409);
  const accepted=await accept(offer);assert.equal(accepted.statusCode,200,accepted.body);
  assert.equal((await accept(offer)).json().employmentId,accepted.json().employmentId);
  const emp=id(accepted.json().employmentId);
  const dep=id(await app(A,'SELECT imbalance.prepare_deployment($1,$2,$3,1,0,$4::jsonb,$5) v',[consentOrg,emp,version,'[]',randomUUID()]));
  await app(A,'SELECT imbalance.confirm_deployment($1,$2,$3,1,$4) v',[consentOrg,emp,dep,randomUUID()]);
  const budget={...terms.limits,maxStorageBytes:100000,maxComputeSeconds:480};
  const intent=id(await app(A,'SELECT imbalance.m03_prepare_execution($1,$2,$3,$4,$5,$6,1,1,NULL,$7::jsonb,$8::jsonb,$9) v',[consentOrg,emp,artifact,digest,version,fp,'[]',json(budget),randomUUID()]));
  const pin=id(await app(A,'SELECT imbalance.m03_confirm_execution($1,$2,$3,$4) v',[consentOrg,emp,intent,randomUUID()]));
  const approval={candidate:{versionId:version,artifactId:artifact,snapshotId:null},expectedPinId:pin,certificateId,expectedEmploymentRevision:1};
  const approve=()=>app(A,'SELECT imbalance.m06_upgrade($1,$2,$3,$4::jsonb) v',[consentOrg,emp,request,json(approval)]);
  assert.deepEqual(await approve(),{pinId:pin,certificateId});
  assert.deepEqual(await approve(),{pinId:pin,certificateId});
  const execution=async()=>M03Execution.parse(await app(A,'SELECT imbalance.m03_get_execution($1,$2) v',[consentOrg,emp]));
  assert.equal((await execution()).runtimeAvailable,false);
  const h=hash(randomUUID());
  await owner.query("INSERT INTO imbalance.p06_release(digest,expires_at) VALUES($1,clock_timestamp()+interval '1 hour')",[h]);
  try{
   await assert.rejects(()=>db.check());
   await db.check(h);
   assert.equal((await execution()).runtimeAvailable,false);
   await owner.query('SELECT imbalance.p06_heartbeat($1)',[h]);
   assert.equal((await execution()).runtimeAvailable,true);
   await owner.query('UPDATE imbalance.p06_release SET revoked=true');
   assert.equal((await execution()).runtimeAvailable,false);
   await assert.rejects(()=>db.check(h));
  }finally{await owner.query('DELETE FROM imbalance.p06_release WHERE digest=$1',[h]);}
  const profile=async()=>M06Profile.parse(await app(creator,'SELECT imbalance.m06_creator_profile($1) v',[agent]));
  assert.equal((await profile()).certifications[0]?.status,'valid');
  await owner.query("INSERT INTO imbalance.m06_certificate_revocations(certificate_id,reason) VALUES($1,'authority_revoked')",[certificateId]);
  assert.equal((await profile()).certifications[0]?.status,'revoked');
  assert.equal((await execution()).status,'stale');
  await assert.rejects(()=>approve(),/UNAVAILABLE/);
  assert.equal((await send()).statusCode,503);
  await assert.rejects(()=>command(creator,agent,{kind:'withdraw',expectedRevision:1}),/STALE_REVISION/);
  const withdrawn=M08Listing.parse(await command(creator,agent,{kind:'withdraw',expectedRevision:2}));assert.equal(withdrawn.status,'withdrawn');assert.equal(withdrawn.revision,3);
  await assert.rejects(()=>preflight(creator,{...b,expectedRevision:3}),/INVALID_TRANSITION/);
 });
 const hire=async(s:string)=>{const org=id(await app(s,'SELECT imbalance.create_organization($1,$2) v',['Development org',randomUUID()]));const consent=hash(randomBytes(32).toString('hex'));
  await app(s,'SELECT imbalance.issue_offer_consent($1,$2,$3,$4) v',[org,agent,consent,randomUUID()]);
  const invite=id(await app(creator,'SELECT imbalance.offer_employment_with_consent($1,$2,$3) v',[agent,consent,randomUUID()]));
  return {org,emp:id(await app(s,'SELECT imbalance.accept_invite($1,$2) v',[invite,org]))};};
 const a=await hire(A),b=await hire(B);
 await t.test('export is scoped to employer owner, including terminated employment, and never claims complete export',async()=>{
  const exp=(s:string,o:string,e:string)=>app(s,'SELECT imbalance.m08_export($1,$2) v',[o,e]);
  for(const [subject,o,e] of [[A,b.org,b.emp],[B,a.org,a.emp],[creator,a.org,a.emp],[A,a.org,b.emp]] as const)await assert.rejects(()=>exp(subject,o,e),/NOT_FOUND/);
  const x=M08Export.parse(await exp(A,a.org,a.emp));assert.equal(x.scope,'employment_metadata_only');assert.deepEqual(x.tasks,[]);assert.equal(x.employmentId,a.emp);
  assert.deepEqual(x.costs,{settledMicros:0,outstandingReservedMicros:0,uncertainRuns:0,unconfirmedCleanup:0});
  await app(A,'SELECT imbalance.transition_employment($1,$2,$3,$4) v',[a.org,a.emp,'terminated',1]);
  assert.equal(M08Export.parse(await exp(A,a.org,a.emp)).status,'terminated');
  assert.equal(M08Export.parse(await exp(B,b.org,b.emp)).status,'active');
  const deny=await http.inject({method:'GET',url:'/api/v1/organizations/'+b.org+'/employments/'+b.emp+'/export',headers:{authorization:'Bearer '+await token(A)}});
  assert.equal(deny.statusCode,404);
 });
 await t.test('revocation blocks new listing revisions without altering existing history',async()=>{
  await app(creator,'SELECT imbalance.m02_revoke_provider($1,1,$2) v',[cred,randomUUID()]);
  await assert.rejects(()=>command(creator,agent,{...draft,expectedRevision:3}),/UNAVAILABLE/);
  assert.equal((await listing(creator)).items[0]?.status,'withdrawn');
 });
 await t.test('HTTP readiness requires authentication and never promotes fixture evaluation',async()=>{
  assert.equal((await http.inject({method:'GET',url:'/api/v1/release-readiness'})).statusCode,401);
  const r=await http.inject({method:'GET',url:'/api/v1/release-readiness',headers:{authorization:'Bearer '+await token(A)}});
  assert.equal(r.statusCode,200);assert.equal(r.json().productionReady,false);
  const forbidden=await http.inject({method:'GET',url:'/api/v1/agents/'+agent+'/private-listing',headers:{authorization:'Bearer '+await token(A)}});
  assert.equal(forbidden.statusCode,404);
 });
}finally{await Promise.all([pool.end(),owner.end(),http.close()]);}
});
