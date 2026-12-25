import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { generateKeyPair,SignJWT } from 'jose';
import pg from 'pg';
import { createDatabase } from '../src/infrastructure/database.js';
import { buildServer } from '../src/http/server.js';
import { tokenVerifier } from '../src/modules/identity/auth.js';
import * as C from '@imbalance/contracts';
const appUrl=process.env.TEST_DATABASE_URL;
const adminUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!adminUrl)throw new Error('Real migrated test database URLs are required; integration tests cannot be skipped.');
const cfg={issuer:'https://test.identity.invalid/',jwksUrl:'https://test.identity.invalid/jwks',audience:'https://test.api.invalid',tokenType:'at+jwt'};
const {publicKey,privateKey}=await generateKeyPair('RS256');
const verify=tokenVerifier(cfg,async()=>publicKey);
const suffix=randomUUID();
const principals={creator:`creator-${suffix}`,friend:`friend-${suffix}`,member:`member-${suffix}`,third:`third-${suffix}`};
async function jwt(sub:string,options:{aud?:string;iss?:string;typ?:string;expired?:boolean;wrongKey?:boolean}={}){const signingKey=options.wrongKey?(await generateKeyPair('RS256')).privateKey:privateKey;return new SignJWT({}).setProtectedHeader({alg:'RS256',typ:options.typ??'at+jwt'}).setIssuer(options.iss??cfg.issuer).setAudience(options.aud??cfg.audience).setSubject(sub).setIssuedAt().setExpirationTime(options.expired?'30 seconds ago':'5m').sign(signingKey);}
const tokens={creator:await jwt(principals.creator),friend:await jwt(principals.friend),member:await jwt(principals.member),third:await jwt(principals.third)};
const database=createDatabase(appUrl);await database.check();const app=buildServer(database,verify);await app.ready();
const direct=new pg.Pool({connectionString:appUrl});const admin=new pg.Pool({connectionString:adminUrl});
async function req(token:string,method:'GET'|'POST'|'DELETE',url:string,body?:unknown,key?:string){return app.inject({method,url:`/api/v1${url}`,headers:{authorization:`Bearer ${token}`,...(key?{'idempotency-key':key}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},...(body!==undefined?{payload:JSON.stringify(body)}:{})});}
function errorCode(response:{json:()=>unknown},code:string){assert.equal(C.ApiError.parse(response.json()).error.code,code);}
async function newOrg(token:string,name:string){const r=await req(token,'POST','/organizations',{name},randomUUID());assert.equal(r.statusCode,200,r.body);return C.Organization.parse(r.json());}
async function newAgent(name:string){const r=await req(tokens.creator,'POST','/agents',{name},randomUUID());assert.equal(r.statusCode,200,r.body);return C.Agent.parse(r.json());}
async function offerConsent(owner:string,agent:string,org:string,key=randomUUID()){
 const r=await req(owner,'POST',`/organizations/${org}/offer-consents`,{agentId:agent},key);assert.equal(r.statusCode,200,r.body);return C.Consent.parse(r.json());
}
async function memberConsent(token:string,org:string,key=randomUUID()){
 const r=await req(token,'POST','/me/member-consents',{organizationId:org},key);assert.equal(r.statusCode,200,r.body);return C.Consent.parse(r.json());
}
async function redeemOffer(agent:string,consentCode:string,key=randomUUID()){
 return req(tokens.creator,'POST',`/agents/${agent}/invites`,{consentCode},key);
}
async function offer(owner:string,agent:string,org:string){
 const c=await offerConsent(owner,agent,org);const r=await redeemOffer(agent,c.code);assert.equal(r.statusCode,200,r.body);return C.Invite.parse(r.json());
}
async function grant(token:string,org:string,consentCode:string,key=randomUUID()){
 return req(token,'POST',`/organizations/${org}/members`,{consentCode},key);
}
async function revoke(token:string,org:string,id:string,revision:number){
 return req(token,'DELETE',`/organizations/${org}/members/${id}`,{revision});
}
async function accept(token:string,org:string,invite:string){return req(token,'POST',`/organizations/${org}/invites/${invite}/accept`,{});}
async function transition(token:string,emp:C.Employment,status:'active'|'suspended'|'terminated',revision=emp.revision){return req(token,'POST',`/organizations/${emp.organizationId}/employments/${emp.id}/transition`,{status,revision});}
await test('M01 real PostgreSQL, RLS, signed access tokens and HTTP acceptance',async t=>{
 try{
  await t.test('missing, malformed, expired, wrong-audience, wrong-issuer, ID-token type and wrong-signature credentials fail',async()=>{const anonymous=await app.inject({method:'GET',url:'/api/v1/me'});assert.equal(anonymous.statusCode,401);for(const bad of ['not-a-jwt',await jwt(principals.creator,{expired:true}),await jwt(principals.creator,{aud:'other'}),await jwt(principals.creator,{iss:'https://other.invalid/'}),await jwt(principals.creator,{typ:'JWT'}),await jwt(principals.creator,{wrongKey:true})])assert.equal((await req(bad,'GET','/me')).statusCode,401);});
  const creator=C.User.parse((await req(tokens.creator,'GET','/me')).json());const friend=C.User.parse((await req(tokens.friend,'GET','/me')).json());const member=C.User.parse((await req(tokens.member,'GET','/me')).json());assert.notEqual(creator.id,friend.id);
  const quil=await newOrg(tokens.creator,'Pilot A');const other=await newOrg(tokens.friend,'Pilot B');const third=await newOrg(tokens.third,'Pilot C');
  await t.test('unknown request keys, malformed UUIDs and client-provided ownership are rejected',async()=>{const r=await req(tokens.creator,'POST','/organizations',{name:'Test',ownerId:friend.id},randomUUID());assert.equal(r.statusCode,400);assert.equal((await req(tokens.creator,'GET','/organizations/not-a-uuid')).statusCode,400);assert.equal((await req(tokens.creator,'POST','/organizations',{name:'No key'})).statusCode,400);});
  await t.test('concurrent organization creation is idempotent; substitution fails',async()=>{const key=randomUUID();const [a,b]=await Promise.all([req(tokens.creator,'POST','/organizations',{name:'Retry'},key),req(tokens.creator,'POST','/organizations',{name:'Retry'},key)]);assert.equal(a.statusCode,200,a.body);assert.equal(b.statusCode,200,b.body);assert.equal(C.Organization.parse(a.json()).id,C.Organization.parse(b.json()).id);const changed=await req(tokens.creator,'POST','/organizations',{name:'Different'},key);assert.equal(changed.statusCode,409);errorCode(changed,'IDEMPOTENCY_CONFLICT');});
  const agent=await newAgent('Pilot growth');
  await t.test('legacy pending invitation remains visible but cannot bypass new consent acceptance gate',async()=>{
   const legacy=await admin.query<{id:string}>('INSERT INTO imbalance.hiring_invites(agent_id,creator_id,organization_id,agent_name,request_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[agent.id,creator.id,quil.id,agent.name,randomUUID()]);
   const id=legacy.rows[0]?.id;assert.ok(id);
   const denied=await accept(tokens.creator,quil.id,id);assert.equal(denied.statusCode,409);errorCode(denied,'INVITE_UNAVAILABLE');
   assert.equal((await admin.query('SELECT id FROM imbalance.employments WHERE invite_id=$1',[id])).rowCount,0);
   const visible=await req(tokens.creator,'GET',`/organizations/${quil.id}/invites`);
   const offers=visible.json() as {items:unknown[]};assert.ok(offers.items.some(item=>C.Invite.parse(item).id===id));
   assert.equal((await req(tokens.creator,'DELETE',`/invites/${id}`)).statusCode,200);
  });
  await t.test('target consent is required; guessed IDs never authorize or reveal private targets',async()=>{
   assert.equal((await req(tokens.creator,'POST',`/agents/${agent.id}/invites`,{organizationId:other.id},randomUUID())).statusCode,400);
   assert.equal((await req(tokens.creator,'POST',`/organizations/${other.id}/offer-consents`,{agentId:agent.id},randomUUID())).statusCode,404);
   const unknownAgent=randomUUID(),mintKey=randomUUID();
   const nonexistent=await offerConsent(tokens.friend,unknownAgent,other.id,mintKey);
   assert.match(nonexistent.code,/^[0-9a-f]{64}$/);
   const replayMint=await req(tokens.friend,'POST',`/organizations/${other.id}/offer-consents`,{agentId:unknownAgent},mintKey);
   assert.equal(replayMint.statusCode,409);errorCode(replayMint,'INVITE_UNAVAILABLE');
   const wrongTarget=await redeemOffer(agent.id,nonexistent.code),unknownCode=await redeemOffer(agent.id,randomBytes(32).toString('hex'));
   assert.equal(wrongTarget.statusCode,409);assert.equal(unknownCode.statusCode,409);
   errorCode(wrongTarget,'INVITE_UNAVAILABLE');errorCode(unknownCode,'INVITE_UNAVAILABLE');
   assert.equal(C.ApiError.parse(wrongTarget.json()).error.message,C.ApiError.parse(unknownCode.json()).error.message);
   const precise=await offerConsent(tokens.friend,agent.id,other.id);
   const digest=createHash('sha256').update(precise.code,'ascii').digest('hex');
   const stored=await admin.query('SELECT code_hash FROM imbalance.offer_consents WHERE code_hash=$1',[digest]);
   assert.equal(stored.rowCount,1);assert.notEqual(stored.rows[0]?.code_hash,precise.code);
   const wrongAgent=await newAgent('Wrong consent target');
   errorCode(await redeemOffer(wrongAgent.id,precise.code),'INVITE_UNAVAILABLE');
   const outsider=await req(tokens.friend,'POST',`/agents/${agent.id}/invites`,{consentCode:precise.code},randomUUID());
   assert.equal(outsider.statusCode,404);
   // Rejected substitutions cannot burn a legitimate code.
   const key=randomUUID(),[first,duplicate]=await Promise.all([redeemOffer(agent.id,precise.code,key),redeemOffer(agent.id,precise.code,key)]);
   assert.equal(first.statusCode,200,first.body);assert.equal(duplicate.statusCode,200,duplicate.body);
   const invite=C.Invite.parse(first.json());assert.equal(C.Invite.parse(duplicate.json()).id,invite.id);assert.equal(invite.organizationId,other.id);
   const replay=await redeemOffer(agent.id,precise.code);assert.equal(replay.statusCode,409);errorCode(replay,'INVITE_UNAVAILABLE');
   const replacement=await offerConsent(tokens.friend,agent.id,other.id);
   const substitute=await redeemOffer(agent.id,replacement.code,key);errorCode(substitute,'IDEMPOTENCY_CONFLICT');
   assert.equal((await redeemOffer(agent.id,replacement.code)).statusCode,200);
   const expiry=await offerConsent(tokens.friend,agent.id,other.id);
   await admin.query("UPDATE imbalance.offer_consents SET created_at=clock_timestamp()-interval '16 minutes', expires_at=clock_timestamp()-interval '1 second' WHERE code_hash=$1",[createHash('sha256').update(expiry.code,'ascii').digest('hex')]);
   errorCode(await redeemOffer(agent.id,expiry.code),'INVITE_UNAVAILABLE');
  });
  const a=await offer(tokens.creator,agent.id,quil.id),b=await offer(tokens.friend,agent.id,other.id);
  await t.test('targeted offers and creator identity do not grant foreign organization access',async()=>{assert.equal((await req(tokens.creator,'GET',`/organizations/${other.id}`)).statusCode,404);assert.equal((await req(tokens.friend,'GET',`/agents/${agent.id}/invites`)).statusCode,404);assert.equal((await accept(tokens.creator,quil.id,b.id)).statusCode,404);assert.equal((await accept(tokens.friend,quil.id,a.id)).statusCode,404);});
  const [x,duplicate,y]=await Promise.all([accept(tokens.creator,quil.id,a.id),accept(tokens.creator,quil.id,a.id),accept(tokens.friend,other.id,b.id)]);assert.equal(x.statusCode,200,x.body);assert.equal(y.statusCode,200,y.body);assert.equal(duplicate.statusCode,200,duplicate.body);const e1=C.Employment.parse(x.json()),e2=C.Employment.parse(y.json());assert.deepEqual(C.Employment.parse(duplicate.json()),e1);
  await t.test('same agent, different employers and deployment IDs; acceptance replay is safe',async()=>{assert.equal(e1.agentId,e2.agentId);assert.notEqual(e1.id,e2.id);assert.notEqual(e1.deploymentId,e2.deploymentId);const count=await admin.query('SELECT (SELECT count(*)::int FROM imbalance.employments WHERE invite_id=$1) AS employments,(SELECT count(*)::int FROM imbalance.deployments WHERE employment_id=$2) AS deployments,(SELECT count(*)::int FROM imbalance.audit_events WHERE target_id=$2 AND event_type=$3) AS events',[a.id,e1.id,'employment.created']);assert.deepEqual(count.rows[0],{employments:1,deployments:1,events:1});const replay=await accept(tokens.friend,other.id,b.id);assert.equal(C.Employment.parse(replay.json()).id,e2.id);assert.equal((await req(tokens.creator,'GET',`/organizations/${other.id}/employments`)).statusCode,404);assert.equal((await transition(tokens.creator,e2,'terminated')).statusCode,404);});
  await t.test('collaborator consents are scoped, one-use and revision-bound; revocation blocks late grant replay',async()=>{
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}`)).statusCode,404);
   assert.equal((await req(tokens.friend,'POST',`/organizations/${other.id}/members`,{userId:member.id},randomUUID())).statusCode,400);
   const guessed=await memberConsent(tokens.member,randomUUID());assert.match(guessed.code,/^[0-9a-f]{64}$/);
   const attempted=await grant(tokens.friend,other.id,guessed.code),unknown=await grant(tokens.friend,other.id,randomBytes(32).toString('hex'));
   assert.equal(attempted.statusCode,409);assert.equal(unknown.statusCode,409);errorCode(attempted,'INVITE_UNAVAILABLE');errorCode(unknown,'INVITE_UNAVAILABLE');
   assert.equal(C.ApiError.parse(attempted.json()).error.message,C.ApiError.parse(unknown.json()).error.message);
   const c=await memberConsent(tokens.member,other.id),unused=await memberConsent(tokens.member,other.id);
   assert.equal((await grant(tokens.creator,quil.id,c.code)).statusCode,409);
   assert.equal((await grant(tokens.member,other.id,c.code)).statusCode,404);
   const expired=await memberConsent(tokens.member,other.id);
   await admin.query("UPDATE imbalance.member_consents SET created_at=clock_timestamp()-interval '16 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE code_hash=$1",[createHash('sha256').update(expired.code,'ascii').digest('hex')]);
   errorCode(await grant(tokens.friend,other.id,expired.code),'INVITE_UNAVAILABLE');
   const key=randomUUID();
   const [first,retry]=await Promise.all([grant(tokens.friend,other.id,c.code,key),grant(tokens.friend,other.id,c.code,key)]);
   assert.equal(first.statusCode,200,first.body);assert.equal(retry.statusCode,200,retry.body);
   const membership=C.Member.parse(first.json());assert.deepEqual(C.Member.parse(retry.json()),membership);
   assert.deepEqual(membership,{userId:member.id,status:'active',revision:1});
   errorCode(await grant(tokens.friend,other.id,c.code),'INVITE_UNAVAILABLE');
   errorCode(await grant(tokens.friend,other.id,unused.code,key),'IDEMPOTENCY_CONFLICT');
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}/employments`)).statusCode,200);
   assert.equal((await transition(tokens.member,e2,'terminated')).statusCode,404);
   const dead=await revoke(tokens.friend,other.id,member.id,membership.revision);assert.equal(dead.statusCode,200,dead.body);
   assert.equal(C.Member.parse(dead.json()).revision,2);
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}/employments`)).statusCode,404);
   assert.deepEqual(C.Member.parse((await revoke(tokens.friend,other.id,member.id,membership.revision)).json()),C.Member.parse(dead.json()));
   errorCode(await grant(tokens.friend,other.id,c.code,key),'STALE_REVISION');
   errorCode(await grant(tokens.friend,other.id,unused.code),'INVITE_UNAVAILABLE');
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}/employments`)).statusCode,404);
   const fresh=await memberConsent(tokens.member,other.id),again=await grant(tokens.friend,other.id,fresh.code);
   assert.equal(again.statusCode,200,again.body);assert.equal(C.Member.parse(again.json()).revision,3);
   errorCode(await revoke(tokens.friend,other.id,member.id,membership.revision),'STALE_REVISION');
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}/employments`)).statusCode,200);
   assert.equal((await revoke(tokens.friend,other.id,member.id,3)).statusCode,200);
   assert.equal((await req(tokens.member,'GET',`/organizations/${other.id}/employments`)).statusCode,404);
   const audit=await admin.query('SELECT event_type,count(*)::int AS count FROM imbalance.audit_events WHERE organization_id=$1 AND target_id=$2 GROUP BY event_type ORDER BY event_type',[other.id,member.id]);
   assert.deepEqual(audit.rows,[{event_type:'membership.active',count:2},{event_type:'membership.revoked',count:2}]);
  });
  await t.test('restricted role cannot read other employer records, write raw tables or call internal audit helper',async()=>{const c=await direct.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[cfg.issuer,principals.creator]);const visible=await c.query('SELECT id FROM imbalance.employments WHERE organization_id=$1',[other.id]);assert.equal(visible.rowCount,0);assert.equal((await c.query('SELECT id FROM imbalance.deployments WHERE organization_id=$1',[other.id])).rowCount,0);assert.equal((await c.query('SELECT id FROM imbalance.audit_events WHERE organization_id=$1',[other.id])).rowCount,0);await assert.rejects(c.query("UPDATE imbalance.employments SET status='terminated' WHERE id=$1",[e2.id]),/permission denied/i);await c.query('ROLLBACK');await c.query('BEGIN');await assert.rejects(c.query("SELECT imbalance.audit($1,NULL,$1,'forged',$1)",[creator.id]),/permission denied/i);await c.query('ROLLBACK');const unscoped=await c.query('SELECT id FROM imbalance.organizations');assert.equal(unscoped.rowCount,0);
 const oldFunctions=await c.query("SELECT to_regprocedure('imbalance.set_member(uuid,uuid,text)') AS member, to_regprocedure('imbalance.offer_employment(uuid,uuid,uuid)') AS offer");
 assert.deepEqual(oldFunctions.rows[0],{member:null,offer:null});
 for(const table of ['offer_consents','member_consents']){
  const privileges=await c.query('SELECT has_table_privilege(current_user,$1,$2) AS allowed',[`imbalance.${table}`,'SELECT']);
  assert.equal(privileges.rows[0]?.allowed,false);
 }
}finally{await c.query('ROLLBACK').catch(()=>{});c.release();}});
  await t.test('only one accepted employment per organization even under competing requests',async()=>{const second=await newAgent('Second pilot');const i=await offer(tokens.third,agent.id,third.id),j=await offer(tokens.third,second.id,third.id);const results=await Promise.all([accept(tokens.third,third.id,i.id),accept(tokens.third,third.id,j.id)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);errorCode(results.find(r=>r.statusCode===409)!,'PILOT_LIMIT');});
  await t.test('expired and revoked offers cannot be accepted',async()=>{const spare=await newOrg(tokens.friend,'Spare');const expired=await offer(tokens.friend,agent.id,spare.id);await admin.query("UPDATE imbalance.hiring_invites SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);const bad=await accept(tokens.friend,spare.id,expired.id);assert.equal(bad.statusCode,409);errorCode(bad,'INVITE_UNAVAILABLE');const revoked=await offer(tokens.friend,agent.id,spare.id);assert.equal((await req(tokens.creator,'DELETE',`/invites/${revoked.id}`)).statusCode,200);assert.equal((await accept(tokens.friend,spare.id,revoked.id)).statusCode,409);
   const contested=await offer(tokens.friend,agent.id,spare.id);
   const [acceptResult,revokeResult]=await Promise.all([accept(tokens.friend,spare.id,contested.id),req(tokens.creator,'DELETE',`/invites/${contested.id}`)]);
   assert.deepEqual([acceptResult.statusCode,revokeResult.statusCode].sort(),[200,409]);
   const persisted=await admin.query('SELECT status,(SELECT count(*)::int FROM imbalance.employments WHERE invite_id=$1) AS relationships FROM imbalance.hiring_invites WHERE id=$1',[contested.id]);
   assert.deepEqual(persisted.rows[0],acceptResult.statusCode===200?{status:'accepted',relationships:1}:{status:'revoked',relationships:0});
  });
  await t.test('suspend, stale revision, pilot slot, restoration, termination and isolated employment',async()=>{
   const suspended=await transition(tokens.creator,e1,'suspended');assert.equal(suspended.statusCode,200,suspended.body);
   const s=C.Employment.parse(suspended.json());const stale=await transition(tokens.creator,e1,'terminated');assert.equal(stale.statusCode,409);errorCode(stale,'STALE_REVISION');
   const next=await offer(tokens.creator,agent.id,quil.id);errorCode(await accept(tokens.creator,quil.id,next.id),'PILOT_LIMIT');
   assert.equal((await transition(tokens.friend,s,'active')).statusCode,404);
   errorCode(await transition(tokens.creator,s,'active',e1.revision),'STALE_REVISION');
   const restored=await transition(tokens.creator,s,'active');assert.equal(restored.statusCode,200,restored.body);
   const live=C.Employment.parse(restored.json());assert.equal(live.revision,s.revision+1);assert.equal(live.status,'active');
   const resuspended=C.Employment.parse((await transition(tokens.creator,live,'suspended')).json());
   const terminated=await transition(tokens.creator,resuspended,'terminated');assert.equal(terminated.statusCode,200,terminated.body);
   const dead=C.Employment.parse(terminated.json());errorCode(await transition(tokens.creator,dead,'active'),'INVALID_TRANSITION');
   const oldReplay=await accept(tokens.creator,quil.id,a.id);assert.equal(oldReplay.statusCode,200,oldReplay.body);
   assert.deepEqual(C.Employment.parse(oldReplay.json()),dead);
   const replacement=await accept(tokens.creator,quil.id,next.id);assert.equal(replacement.statusCode,200,replacement.body);
   const rival=C.Employment.parse(replacement.json());
   const concurrent=await Promise.all([transition(tokens.creator,rival,'suspended'),transition(tokens.creator,rival,'terminated')]);
   assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409]);
   const winner=concurrent.find(r=>r.statusCode===200),loser=concurrent.find(r=>r.statusCode===409);assert.ok(winner&&loser);
   errorCode(loser,'STALE_REVISION');const outcome=C.Employment.parse(winner.json());assert.equal(outcome.revision,rival.revision+1);
   const audit=await admin.query("SELECT event_type FROM imbalance.audit_events WHERE target_id=$1 AND event_type IN ('employment.suspended','employment.terminated')",[rival.id]);
   assert.deepEqual(audit.rows,[{event_type:`employment.${outcome.status}`}]);
   const foreign=await req(tokens.friend,'GET',`/organizations/${other.id}/employments`);const entries=foreign.json() as {items:unknown[]};assert.equal(C.Employment.parse(entries.items[0]).status,'active');
  });
  await t.test('orphan deployment prevented even for migration fixture owner; durable state observed by fresh connection',async()=>{await assert.rejects(admin.query('INSERT INTO imbalance.deployments(employment_id,organization_id) VALUES($1,$2)',[randomUUID(),quil.id]),/foreign key/i);const state=await admin.query<{state:string}>('SELECT state FROM imbalance.deployments WHERE id=$1',[e2.deploymentId]);assert.equal(state.rows[0]?.state,'draft');const audit=await admin.query('SELECT id FROM imbalance.audit_events WHERE organization_id=$1 AND event_type=$2',[other.id,'employment.created']);assert.equal(audit.rowCount,1);});
  await t.test('bounded pre-auth ingress and authenticated mutation budgets fail closed',async()=>{
   const address='198.51.100.10';
   for(let i=0;i<300;i++){
    const attempt=await app.inject({method:'GET',url:'/api/v1/me',remoteAddress:address,headers:{'x-forwarded-for':`198.51.100.${(i%199)+20}`}});
    assert.equal(attempt.statusCode,401);
   }
   const denied=await app.inject({method:'GET',url:'/api/v1/me',remoteAddress:address,headers:{authorization:`Bearer ${tokens.creator}`}});
   assert.equal(denied.statusCode,503);assert.equal(denied.headers['retry-after'],'60');errorCode(denied,'UNAVAILABLE');
   const token=await jwt(`limited-${suffix}`);
   for(let i=0;i<60;i++){const result=await app.inject({method:'POST',url:'/api/v1/organizations',remoteAddress:'198.51.100.11',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},payload:'{}'});assert.equal(result.statusCode,400);}
   const after=await app.inject({method:'POST',url:'/api/v1/organizations',remoteAddress:'198.51.100.12',headers:{authorization:`Bearer ${token}`,'idempotency-key':randomUUID(),'content-type':'application/json'},payload:JSON.stringify({name:'Blocked'})});
   assert.equal(after.statusCode,503);errorCode(after,'UNAVAILABLE');
   const read=await app.inject({method:'GET',url:'/api/v1/me',remoteAddress:'198.51.100.12',headers:{authorization:`Bearer ${token}`}});
   assert.equal(read.statusCode,200);
  });
 }finally{await app.close();await direct.end();await admin.end();}
});
