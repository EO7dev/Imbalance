import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import pg from 'pg';
import {createDatabase} from '../src/infrastructure/database.js';
import {buildServer} from '../src/http/server.js';
import {tokenVerifier} from '../src/modules/identity/auth.js';
import {createCredentialVault,createOpenRouterGateway} from '../src/modules/providers/index.js';
import * as C from '@imbalance/contracts';
const appUrl=process.env.TEST_DATABASE_URL,adminUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!adminUrl)throw new Error('Real disposable database required');
for(const [url,role] of [[appUrl,'imbalance_app'],[adminUrl,'imbalance_migrator']] as const){const u=new URL(url);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing non-disposable database')}
const cfg={issuer:'https://m02.identity.invalid/',jwksUrl:'https://m02.identity.invalid/jwks',audience:'https://m02.api.invalid',tokenType:'at+jwt'};
const {publicKey,privateKey}=await generateKeyPair('RS256');
const verify=tokenVerifier(cfg,async()=>publicKey);
async function token(name:string){return new SignJWT({}).setIssuer(cfg.issuer).setAudience(cfg.audience).setSubject(name+'-'+randomUUID()).setProtectedHeader({alg:'RS256',typ:'at+jwt'}).setIssuedAt().setExpirationTime('20m').sign(privateKey)}
const [creator,employerA,employerB,outsider]=await Promise.all([token('creator'),token('a'),token('b'),token('outsider')] as const);
if(!creator||!employerA||!employerB||!outsider)throw new Error('Missing fixture identities');
const model='fixture/tool-model',endpoint='fixture/test',providerResponseName='Fixture';
const original='synthetic-credential-original',rotated='synthetic-credential-rotated',wrong='synthetic-invalid-credential';
const keyData={data:{label:'test-only',is_management_key:false,is_provisioning_key:false,usage:0,limit:1,limit_remaining:1,expires_at:null}};
const catalog={data:{id:model,endpoints:[{tag:endpoint,provider_name:providerResponseName,context_length:4096,pricing:{prompt:'0',completion:'0',request:'0'},supported_parameters:['tools','tool_choice','max_tokens']}]}};
const proposal={id:'call-fixture',type:'function',function:{name:'imbalance_m02_probe',arguments:'{"challenge":"imbalance-m02"}'}};
const success={id:'gen-fixture',model,provider:providerResponseName,choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[proposal]}}],usage:{prompt_tokens:100,completion_tokens:12,total_tokens:112,cost:0}};
let mode:'healthy'|'error200'|'invalid'|'delayed'='healthy',inference=0;
let release:()=>void=()=>{},entered:()=>void=()=>{};
const fetcher:typeof fetch=async(input,init)=>{
 const auth=new Headers(init?.headers).get('authorization');assert.ok(auth?.startsWith('Bearer synthetic-'),'No non-synthetic fixture credential');
 if(String(input).endsWith('/key')){
  if(mode==='invalid'||auth==='Bearer '+wrong)return Response.json({error:{code:401,message:'must-not-leak'}},{status:401});
  return Response.json(keyData)
 }
 if(String(input).endsWith('/endpoints'))return Response.json(catalog);
 if(String(input).endsWith('/chat/completions')){
  inference++;
  if(mode==='error200')return Response.json({error:{code:503,message:original}});
  if(mode==='delayed'){entered();await new Promise<void>(r=>{release=r})}
  return Response.json(success)
 }
 throw new Error('Unexpected fixture path')
};
const vault=createCredentialVault(JSON.stringify({v1:randomBytes(32).toString('base64url')}),'v1');
const gateway=createOpenRouterGateway(JSON.stringify([{model,endpoint,providerResponseName,maxProbeUsd:0}]),fetcher);
const db=createDatabase(appUrl);await db.check();const api=buildServer(db,verify,{vault,gateway});await api.ready();
const admin=new pg.Pool({connectionString:adminUrl}),direct=new pg.Pool({connectionString:appUrl});
type Method='GET'|'POST'|'DELETE';
const request=(who:string,method:Method,path:string,body?:unknown,key?:string)=>api.inject({method,url:'/api/v1'+path,headers:{authorization:'Bearer '+who,...(method==='POST'?{'idempotency-key':key??randomUUID()}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{payload:JSON.stringify(body)})});
async function ok<T>(who:string,method:Method,path:string,schema:import('zod').ZodType<T>,body?:unknown,key?:string){const r=await request(who,method,path,body,key);assert.equal(r.statusCode,200,r.body);assert.ok(!r.body.includes(original)&&!r.body.includes(rotated)&&!r.body.includes(wrong));return schema.parse(r.json())}
const config=C.AgentConfiguration.parse({role:'Research assistant',instructions:'Private creator instructions, never employer visible.',responsibilities:['Research'],procedures:['Verify evidence'],capabilities:['github.read','research.read'],limits:{maxTokens:1000,maxToolCalls:2,maxSeconds:60,maxCostMicros:1000}});
const root='/studio/providers';
await test('M02 actual HTTP, provider gateway and restricted PostgreSQL boundaries',async t=>{
 try{
  const actor=await ok(creator,'GET','/me',C.User);
  const a=await ok(employerA,'POST','/organizations',C.Organization,{name:'Org A'});
  const b=await ok(employerB,'POST','/organizations',C.Organization,{name:'Org B'});
  const agent=await ok(creator,'POST','/agents',C.Agent,{name:'Test researcher'});
  async function hire(who:string,org:string){
   const consent=await ok(who,'POST',`/organizations/${org}/offer-consents`,C.Consent,{agentId:agent.id});
   const offer=await ok(creator,'POST',`/agents/${agent.id}/invites`,C.Invite,{consentCode:consent.code});
   return ok(who,'POST',`/organizations/${org}/invites/${offer.id}/accept`,C.Employment,{})
  }
  const empA=await hire(employerA,a.id),empB=await hire(employerB,b.id);
  const pathA=`/organizations/${a.id}/employments/${empA.id}`,pathB=`/organizations/${b.id}/employments/${empB.id}`;
  const createKey=randomUUID();
  const body={name:'Creator BYOK',model,endpoint,secret:original};
  const c=await ok(creator,'POST',root,C.ProviderConnection,body,createKey);
  await t.test('forged route, cross-tenant access, raw secret and conflicting replay refused',async()=>{
   assert.equal(c.state,'unverified');
   assert.equal((await request(creator,'POST',root,{...body,endpoint:'evil.invalid'})).statusCode,400);
   assert.equal((await request(outsider,'POST',root+'/'+c.id+'/rotate',{revision:1,secret:rotated})).statusCode,404);
   assert.equal((await request(creator,'POST',root,{...body,secret:rotated},createKey)).statusCode,409);
   assert.equal((await ok(creator,'POST',root,C.ProviderConnection,body,createKey)).id,c.id);
   const rows=await admin.query('SELECT ciphertext,nonce,tag,commitment FROM imbalance.provider_secrets WHERE credential_id=$1',[c.id]);
   assert.equal(rows.rowCount,1);assert.ok(!JSON.stringify(rows.rows).includes(original));
   await assert.rejects(direct.query('SELECT * FROM imbalance.provider_secrets'),/permission denied/i);
   await assert.rejects(direct.query("UPDATE imbalance.provider_connections SET state='ready'"),/permission denied/i);
   const foreign=await request(employerA,'GET',root);assert.equal(foreign.statusCode,200);assert.deepEqual(foreign.json(),{items:[],next:null});
  });
  await t.test('real role guard detects illicit secret/approval grants; invalid provider never calls inference',async()=>{
   for(const [grant,revoke] of [
    ['GRANT SELECT(ciphertext) ON imbalance.provider_secrets TO imbalance_app','REVOKE SELECT(ciphertext) ON imbalance.provider_secrets FROM imbalance_app'],
    ['GRANT SELECT ON imbalance.deployment_intents TO imbalance_app','REVOKE SELECT ON imbalance.deployment_intents FROM imbalance_app']
   ] as const){await admin.query(grant);try{await assert.rejects(db.check(),/Restricted database role/)}finally{await admin.query(revoke)}await db.check()}
   const invalid=await ok(outsider,'POST',root,C.ProviderConnection,{name:'Invalid fixture',model,endpoint,secret:wrong});
   const before=inference;const result=await ok(outsider,'POST',root+'/'+invalid.id+'/probe',C.ProviderConnection,{revision:1,allowProbe:true});
   assert.equal(result.state,'invalid');assert.equal(result.lastFailure,'invalid_credential');assert.equal(inference,before);
  });
  await t.test('HTTP 200 error is never ready; exact probe retry cannot resend',async()=>{
   mode='error200';const k=randomUUID(),before=inference;
   const fail=await ok(creator,'POST',root+'/'+c.id+'/probe',C.ProviderConnection,{revision:1,allowProbe:true},k);
   assert.equal(fail.state,'unavailable');assert.equal(fail.lastFailure,'provider_unavailable');assert.equal(fail.validatedAt,null);
   assert.equal(inference,before+1);
   await ok(creator,'POST',root+'/'+c.id+'/probe',C.ProviderConnection,{revision:1,allowProbe:true},k);
   assert.equal(inference,before+1);
  });
  await t.test('delayed successful probe cannot mark rotated credentials ready',async()=>{
   mode='delayed';const started=new Promise<void>(r=>{entered=r});
   const pending=request(creator,'POST',root+'/'+c.id+'/probe',{revision:1,allowProbe:true});
   await Promise.race([started,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('Probe did not dispatch')),2500).unref())]);
   const r=await ok(creator,'POST',root+'/'+c.id+'/rotate',C.ProviderConnection,{revision:1,secret:rotated});
   assert.equal(r.revision,2);assert.equal(r.state,'unverified');
   release();const stale=await pending;assert.equal(stale.statusCode,409,stale.body);
   const staleReceipt=await admin.query("SELECT generation_ref,cost_usd,total_tokens FROM imbalance.provider_probes WHERE credential_id=$1 AND revision=1 AND result='stale'",[c.id]);
   assert.equal(staleReceipt.rows[0]?.generation_ref,'gen-fixture');assert.equal(Number(staleReceipt.rows[0]?.cost_usd),0);assert.equal(staleReceipt.rows[0]?.total_tokens,112);
   mode='healthy';
   const current=await ok(creator,'POST',root+'/'+c.id+'/probe',C.ProviderConnection,{revision:2,allowProbe:true});
   assert.equal(current.state,'ready');assert.ok(current.validatedAt);
   const receipt=await admin.query("SELECT generation_ref,prompt_tokens,completion_tokens,total_tokens,cost_usd FROM imbalance.provider_probes WHERE credential_id=$1 AND revision=2 AND result='ready'",[c.id]);
   assert.deepEqual(receipt.rows.map(r=>[r.generation_ref,r.prompt_tokens,r.completion_tokens,r.total_tokens,Number(r.cost_usd)]),[['gen-fixture',100,12,112,0]]);
  });
  const versionPath='/studio/agents/'+agent.id+'/versions';
  const version=await ok(creator,'POST',versionPath,C.CreatorVersion,{credentialId:c.id,configuration:config});
  await t.test('immutable version and privacy, no publication from forged fingerprint',async()=>{
   assert.equal((await request(outsider,'GET',versionPath)).statusCode,404);
   assert.equal((await request(creator,'POST',versionPath+'/'+version.id+'/publish',{fingerprint:'0'.repeat(64)})).statusCode,409);
   await assert.rejects(direct.query("UPDATE imbalance.agent_versions SET config='{}'"),/permission denied/i);
   const published=await ok(creator,'POST',versionPath+'/'+version.id+'/publish',C.CreatorVersion,{fingerprint:version.fingerprint});assert.equal(published.state,'published');
   const visible=await request(employerA,'GET',pathA+'/versions');
   assert.equal(visible.statusCode,200,visible.body);assert.ok(visible.body.includes(version.id));assert.ok(!visible.body.includes('Private creator instructions'));assert.ok(!visible.body.includes(c.id));
   assert.equal((await request(employerA,'GET',pathB+'/versions')).statusCode,404);
   assert.equal((await request(creator,'GET',pathA+'/versions')).statusCode,404);
  });
  const prep=(who:string,path:string,revision=0,employmentRevision=1,grants:C.ToolId[]=['research.read'])=>ok(who,'POST',path+'/deployment/prepare',C.DeploymentIntent,{versionId:version.id,employmentRevision,deploymentRevision:revision,grants});
  await t.test('exact approval, grant escalation and concurrent activation',async()=>{
   const escalated=await request(employerA,'POST',pathA+'/deployment/prepare',{versionId:version.id,employmentRevision:1,deploymentRevision:0,grants:['email.send']});assert.equal(escalated.statusCode,403);assert.equal(C.ApiError.parse(escalated.json()).error.code,'FORBIDDEN');
   const intentA=await prep(employerA,pathA),intentB=await prep(employerB,pathB);
   assert.equal((await request(employerB,'POST',pathB+'/deployment/confirm',{intentId:intentA.id})).statusCode,404);
   const [x,y]=await Promise.all([request(employerA,'POST',pathA+'/deployment/confirm',{intentId:intentA.id}),request(employerA,'POST',pathA+'/deployment/confirm',{intentId:intentA.id})]);
   assert.equal([x.statusCode,y.statusCode].filter(n=>n===200).length,1);
   const one=await ok(employerA,'GET',pathA+'/deployment',C.Deployment);assert.equal(one.status,'configured');assert.equal(one.revision,1);assert.equal(one.executable,false);
   const two=await ok(employerB,'POST',pathB+'/deployment/confirm',C.Deployment,{intentId:intentB.id});assert.equal(two.status,'configured');assert.notEqual(two.deploymentId,one.deploymentId);
   assert.equal((await request(employerA,'POST',pathA+'/deployment/confirm',{intentId:intentA.id})).statusCode,409);
  });
  await t.test('explicit published version upgrade and rollback preserve immutable history and other employer',async()=>{
   const nextConfig={...config,instructions:'Private second revision'};
   const next=await ok(creator,'POST',versionPath,C.CreatorVersion,{credentialId:c.id,configuration:nextConfig});
   assert.notEqual(next.fingerprint,version.fingerprint);
   await ok(creator,'POST',versionPath+'/'+next.id+'/publish',C.CreatorVersion,{fingerprint:next.fingerprint});
   const upgrade=await ok(employerA,'POST',pathA+'/deployment/prepare',C.DeploymentIntent,{versionId:next.id,employmentRevision:1,deploymentRevision:1,grants:['github.read']});
   const upgraded=await ok(employerA,'POST',pathA+'/deployment/confirm',C.Deployment,{intentId:upgrade.id});
   assert.equal(upgraded.versionId,next.id);assert.equal(upgraded.revision,2);assert.deepEqual(upgraded.grants,['github.read']);
   const rollback=await prep(employerA,pathA,2,1,['research.read']);
   const restored=await ok(employerA,'POST',pathA+'/deployment/confirm',C.Deployment,{intentId:rollback.id});
   assert.equal(restored.versionId,version.id);assert.equal(restored.revision,3);assert.deepEqual(restored.grants,['research.read']);
   const unchanged=await ok(employerB,'GET',pathB+'/deployment',C.Deployment);
   assert.equal(unchanged.versionId,version.id);assert.equal(unchanged.revision,1);
   const history=await admin.query('SELECT revision,version_id FROM imbalance.deployment_revisions WHERE deployment_id=$1 ORDER BY revision',[restored.deploymentId]);
   assert.deepEqual(history.rows.map(r=>[r.revision,r.version_id]),[[1,version.id],[2,next.id],[3,version.id]]);
  });
  await t.test('provider invalidated on activation and terminated employment cannot reactivate',async()=>{
   const reapproval=await prep(employerA,pathA,3,1);mode='invalid';
   const fail=await request(employerA,'POST',pathA+'/deployment/confirm',{intentId:reapproval.id});assert.equal(fail.statusCode,503,fail.body);
   const staleA=await ok(employerA,'GET',pathA+'/deployment',C.Deployment),staleB=await ok(employerB,'GET',pathB+'/deployment',C.Deployment);assert.equal(staleA.status,'stale');assert.equal(staleB.status,'stale');
   await ok(employerA,'POST',pathA+'/transition',C.Employment,{status:'terminated',revision:1});
   assert.equal((await request(employerA,'POST',pathA+'/deployment/prepare',{versionId:version.id,employmentRevision:2,deploymentRevision:3,grants:[]})).statusCode,409);
   const gone=await ok(employerA,'GET',pathA+'/deployment',C.Deployment);assert.equal(gone.status,'terminated');
   mode='healthy';
   const revoke=await ok(creator,'POST',root+'/'+c.id+'/revoke',C.ProviderConnection,{revision:2});
   assert.equal(revoke.state,'revoked');assert.equal((await admin.query('SELECT 1 FROM imbalance.provider_secrets WHERE credential_id=$1',[c.id])).rowCount,0);
   assert.equal((await request(creator,'POST',root+'/'+c.id+'/rotate',{revision:3,secret:original})).statusCode,409);
   const audit=await admin.query('SELECT event_type,actor_id,creator_id,organization_id FROM imbalance.audit_events WHERE creator_id=$1',[actor.id]);
   assert.ok(!JSON.stringify(audit.rows).includes(original));assert.ok(audit.rows.every(r=>r.actor_id===actor.id&&r.organization_id===null));
  });
 }finally{release();await api.close();await admin.end();await direct.end()}
});
