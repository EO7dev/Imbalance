import type {FastifyInstance,FastifyRequest} from 'fastify';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {sql} from 'drizzle-orm';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
import {ProviderFault} from '../modules/providers/index.js';
import type {CredentialVault,ProviderGateway,EncryptedCredential,ProbeEvidence} from '../modules/providers/index.js';

export type M02Services={gateway:ProviderGateway;vault:CredentialVault};
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
type Row=Record<string,unknown>;
const OrgEmp=z.strictObject({orgId:C.Id,employmentId:C.Id});
const VersionParam=z.strictObject({id:C.Id,versionId:C.Id});
const Page=z.strictObject({after:C.Id.optional()});
const Revision=z.number().int().positive().max(2147483646);
const Envelope=z.strictObject({keyId:z.string(),nonce:z.string(),ciphertext:z.string(),tag:z.string()});
const PrivateCredential=Envelope.extend({credentialId:C.Id,creatorId:C.Id,revision:Revision,commitment:z.string().regex(/^[0-9a-f]{64}$/)});
function parse<T>(schema:z.ZodType<T>,raw:unknown):T{const p=schema.safeParse(raw);if(!p.success)throw new Fault('INVALID_INPUT');return p.data;}
function key(req:FastifyRequest){return parse(C.Id,req.headers['idempotency-key']);}
function credentialId(owner:string,request:string){
 const bytes=createHash('sha256').update(JSON.stringify(['imbalance-m02-credential-id',owner,request])).digest().subarray(0,16);
 // UUID v8: deterministic owner-scoped opaque command ID, not caller-selected.
 bytes[6]=(bytes[6]!&0x0f)|0x80;bytes[8]=(bytes[8]!&0x3f)|0x80;
 const h=bytes.toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
function after(req:FastifyRequest){return parse(Page,req.query).after??null}
function single(rows:Row[]):Row{if(rows.length!==1||!rows[0])throw new Fault('NOT_FOUND');return rows[0]}
function iso(raw:unknown):string|null{
 if(raw===null)return null;
 if(typeof raw!=='string'&&!(raw instanceof Date))throw new Fault('INTERNAL');
 const d=new Date(raw);if(!Number.isFinite(d.getTime()))throw new Fault('INTERNAL');return d.toISOString();
}
function page<T extends {id:string}>(rows:Row[],map:(r:Row)=>T){const items=rows.slice(0,50).map(map);return {items,next:rows.length>50?items.at(-1)?.id??null:null}}
function connection(r:Row){
 const validatedAt=iso(r.validated_at);
 const stale=r.state==='ready'&&(!validatedAt||new Date(validatedAt).getTime()<=Date.now()-900000);
 return C.ProviderConnection.parse({id:r.id,name:r.name,provider:r.provider,model:r.model,endpoint:r.endpoint,revision:r.revision,state:stale?'unverified':r.state,validatedAt,lastFailure:stale?'stale':r.last_failure});
}
async function getConnection(q:Query,id:string){return connection(single(await q(sql`SELECT id,name,provider,model,endpoint,revision,state,validated_at,last_failure FROM imbalance.provider_connections WHERE id=${id}::uuid`)))}
function secretRow(r:Row){return PrivateCredential.parse({credentialId:r.credential_id,creatorId:r.creator_id,revision:r.revision,keyId:r.key_id,nonce:r.nonce,ciphertext:r.ciphertext,tag:r.tag,commitment:r.commitment})}
async function getSecret(q:Query,id:string){const rows=await q(sql`SELECT * FROM imbalance.m02_secret(${id}::uuid)`);return rows[0]?secretRow(single(rows)):null}
function creatorVersion(r:Row){return C.CreatorVersion.parse({id:r.id,agentId:r.agent_id,credentialId:r.credential_id,provider:r.provider,model:r.model,endpoint:r.endpoint,configuration:r.config,fingerprint:r.fingerprint,state:r.state,createdAt:iso(r.created_at),publishedAt:iso(r.published_at),revokedAt:iso(r.revoked_at)})}
async function getVersion(q:Query,id:string){return creatorVersion(single(await q(sql`SELECT id,agent_id,credential_id,provider,model,endpoint,config,fingerprint,state,created_at,published_at,revoked_at FROM imbalance.agent_versions WHERE id=${id}::uuid`)))}
function employerVersion(r:Row){return C.EmployerVersion.parse({id:r.id,fingerprint:r.fingerprint,role:r.role,capabilities:r.capabilities,limits:r.limits,createdAt:iso(r.created_at),publishedAt:iso(r.published_at)})}
function deployment(r:Row){return C.Deployment.parse({deploymentId:r.deployment_id,employmentId:r.employment_id,organizationId:r.organization_id,versionId:r.version_id,fingerprint:r.fingerprint,revision:r.revision,employmentRevision:r.employment_revision,status:r.status,grants:r.grants,configuredAt:iso(r.configured_at),executable:r.executable})}
function intent(r:Row){return C.DeploymentIntent.parse({id:r.id,versionId:r.version_id,fingerprint:r.fingerprint,employmentRevision:r.employment_revision,deploymentRevision:r.deployment_revision,grants:r.grants,expiresAt:iso(r.expires_at),consumedAt:iso(r.consumed_at)})}
const envelope=(s:EncryptedCredential)=>({keyId:s.keyId,nonce:s.nonce,ciphertext:s.ciphertext,tag:s.tag});
function safeFailure(e:unknown):C.ProviderFailure{
 if(e instanceof ProviderFault){const p=C.ProviderFailure.safeParse(e.reason);return p.success?p.data:'provider_unavailable'}
 return 'probe_unknown';
}
function newEnvelope(vault:CredentialVault,secret:string,ownerId:string,credentialId:string,revision:number,prior:z.infer<typeof PrivateCredential>|null){
 const binding={ownerId,credentialId,revision};
 // Exact-revision replay uses the existing envelope only for comparison;
 // new revisions always use fresh randomized encryption and the active key.
 if(prior&&prior.revision===revision)return {...envelope(prior),commitment:vault.commitment(secret,binding,prior.keyId)};
 const encrypted=vault.encrypt(secret,binding);
 return {...envelope(encrypted),commitment:vault.commitment(secret,binding,encrypted.keyId)};
}
export function registerM02(app:FastifyInstance,actor:Actor,services?:M02Services){
 const requireServices=()=>{if(!services)throw new Fault('UNAVAILABLE');return services};
 app.get('/api/v1/studio/provider-routes',req=>actor(req,async()=>({items:services?.gateway.routes().map(r=>C.ProviderRoute.parse(r))??[]})));
 app.get('/api/v1/studio/providers',req=>actor(req,async q=>{const a=after(req);return page(await q(sql`SELECT id,name,provider,model,endpoint,revision,state,validated_at,last_failure FROM imbalance.provider_connections WHERE (${a}::uuid IS NULL OR id>${a}::uuid) ORDER BY id LIMIT 51`),connection)}));
 app.post('/api/v1/studio/providers',req=>actor(req,async(q,ownerId)=>{
  const s=requireServices(),b=parse(C.CreateProvider,req.body),id=credentialId(ownerId,key(req));
  if(!s.gateway.configured(b.model,b.endpoint))throw new Fault('INVALID_INPUT');
  const e=newEnvelope(s.vault,b.secret,ownerId,id,1,await getSecret(q,id));
  await q(sql`SELECT imbalance.m02_create_provider(${id}::uuid,${b.name},${b.model},${b.endpoint},${e.keyId},${e.nonce},${e.ciphertext},${e.tag},${e.commitment})`);
  return getConnection(q,id);
 }));
 app.post('/api/v1/studio/providers/:id/rotate',req=>actor(req,async(q,ownerId)=>{
  const s=requireServices(),{id}=parse(C.IdParam,req.params),b=parse(C.RotateProvider,req.body),request=key(req);
  const c=await getConnection(q,id);if(c.state==='revoked')throw new Fault('INVALID_TRANSITION');
  if(!s.gateway.configured(c.model,c.endpoint))throw new Fault('INVALID_INPUT');
  if(b.revision>=2147483646)throw new Fault('INVALID_INPUT');
  const e=newEnvelope(s.vault,b.secret,ownerId,id,b.revision+1,await getSecret(q,id));
  await q(sql`SELECT imbalance.m02_rotate_provider(${id}::uuid,${b.revision},${request}::uuid,${e.keyId},${e.nonce},${e.ciphertext},${e.tag},${e.commitment})`);
  return getConnection(q,id);
 }));
 app.post('/api/v1/studio/providers/:id/revoke',req=>actor(req,async q=>{
  const {id}=parse(C.IdParam,req.params),b=parse(C.RevokeProvider,req.body),request=key(req);
  await q(sql`SELECT imbalance.m02_revoke_provider(${id}::uuid,${b.revision},${request}::uuid)`);return getConnection(q,id)
 }));
 app.post('/api/v1/studio/providers/:id/probe',async req=>{
  const s=requireServices(),{id}=parse(C.IdParam,req.params),b=parse(C.ProbeProvider,req.body),request=key(req);
  const start=await actor(req,async(q,ownerId)=>{
   const c=await getConnection(q,id);if(!s.gateway.configured(c.model,c.endpoint))throw new Fault('INVALID_INPUT');
   const started=single(await q(sql`SELECT imbalance.m02_begin_probe(${id}::uuid,${b.revision},${request}::uuid) AS started`)).started;
   if(started===false)return {started:false as const,connection:c};
   if(started!==true)throw new Fault('INTERNAL');
   const e=await getSecret(q,id);if(!e||e.creatorId!==ownerId||e.revision!==b.revision)throw new Fault('INTERNAL');
   return {started:true as const,connection:c,encrypted:e};
  });
  if(!start.started)return start.connection;
  let result:'ready'|'invalid'|'unavailable'='ready',failure:C.ProviderFailure|null=null,evidence:ProbeEvidence|null=null;
  try{
   const secret=s.vault.decrypt(envelope(start.encrypted),{ownerId:start.encrypted.creatorId,credentialId:id,revision:b.revision});
   // Gateway performs its own metadata and catalog checks; recheck the exact
   // durable reservation and credential immediately before chargeable dispatch.
   evidence=await s.gateway.probe(secret,start.connection.model,start.connection.endpoint,async()=>{
    await actor(req,async(q,ownerId)=>{
     const x=single(await q(sql`SELECT imbalance.m02_probe_current(${id}::uuid,${b.revision},${request}::uuid) AS current`));
     const e=await getSecret(q,id);if(x.current!==true||!e||e.creatorId!==ownerId||e.revision!==b.revision||e.commitment!==start.encrypted.commitment)throw new Fault('STALE_REVISION');
    });
   });
  }catch(e){failure=safeFailure(e);result=failure==='invalid_credential'||failure==='incompatible_model'||failure==='route_mismatch'?'invalid':'unavailable'}
  const completion=await actor(req,async q=>{
   const finished=single(await q(sql`SELECT imbalance.m02_finish_probe(${id}::uuid,${b.revision},${request}::uuid,${result},${failure},${evidence===null?null:JSON.stringify(evidence)}::jsonb) AS finished`)).finished;
   if(finished!==true)return null;
   return getConnection(q,id);
  });
  if(completion===null)throw new Fault('STALE_REVISION');
  return completion;
 });
 app.get('/api/v1/studio/tools',req=>actor(req,async q=>({items:(await q(sql`SELECT * FROM imbalance.list_m02_tools()`)).map(r=>C.ToolDefinition.parse({id:r.id,version:r.version,risk:r.risk,approvalRequired:r.requires_approval,executable:r.executable}))})));
 app.get('/api/v1/studio/agents/:id/versions',req=>actor(req,async q=>{
  const {id}=parse(C.IdParam,req.params),a=after(req);if(!(await q(sql`SELECT id FROM imbalance.agents WHERE id=${id}::uuid`))[0])throw new Fault('NOT_FOUND');
  return page(await q(sql`SELECT id,agent_id,credential_id,provider,model,endpoint,config,fingerprint,state,created_at,published_at,revoked_at FROM imbalance.agent_versions WHERE agent_id=${id}::uuid AND (${a}::uuid IS NULL OR id>${a}::uuid) ORDER BY id LIMIT 51`),creatorVersion)
 }));
 app.post('/api/v1/studio/agents/:id/versions',req=>actor(req,async q=>{
  const {id}=parse(C.IdParam,req.params),b=parse(C.CreateVersion,req.body),request=key(req);
  const c=await getConnection(q,b.credentialId);if(!services?.gateway.configured(c.model,c.endpoint))throw new Fault('UNAVAILABLE');
  const config=JSON.stringify({...b.configuration,capabilities:[...b.configuration.capabilities].sort()});
  const v=single(await q(sql`SELECT imbalance.create_agent_version(${id}::uuid,${b.credentialId}::uuid,${config}::jsonb,${request}::uuid) AS id`));
  return getVersion(q,C.Id.parse(v.id))
 }));
 app.post('/api/v1/studio/agents/:id/versions/:versionId/publish',req=>actor(req,async q=>{
  const p=parse(VersionParam,req.params),b=parse(C.VersionDecision,req.body);key(req);
  const v=await getVersion(q,p.versionId);if(v.agentId!==p.id)throw new Fault('NOT_FOUND');if(!services?.gateway.configured(v.model,v.endpoint))throw new Fault('UNAVAILABLE');
  await q(sql`SELECT imbalance.publish_agent_version(${p.id}::uuid,${p.versionId}::uuid,${b.fingerprint})`);return getVersion(q,p.versionId)
 }));
 app.post('/api/v1/studio/agents/:id/versions/:versionId/revoke',req=>actor(req,async q=>{
  const p=parse(VersionParam,req.params),b=parse(C.VersionDecision,req.body);key(req);
  await q(sql`SELECT imbalance.revoke_agent_version(${p.id}::uuid,${p.versionId}::uuid,${b.fingerprint})`);return getVersion(q,p.versionId)
 }));
 app.get('/api/v1/organizations/:orgId/employments/:employmentId/versions',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),a=after(req);return page(await q(sql`SELECT * FROM imbalance.list_employment_versions(${p.orgId}::uuid,${p.employmentId}::uuid,${a}::uuid)`),employerVersion)
 }));
 const path='/api/v1/organizations/:orgId/employments/:employmentId/deployment';
 app.get(path,req=>actor(req,async q=>{const p=parse(OrgEmp,req.params);return deployment(single(await q(sql`SELECT * FROM imbalance.get_deployment(${p.orgId}::uuid,${p.employmentId}::uuid)`))) }));
 app.post(path+'/prepare',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),b=parse(C.DeploymentPrepare,req.body),request=key(req),grants=JSON.stringify([...b.grants].sort());
  const i=single(await q(sql`SELECT imbalance.prepare_deployment(${p.orgId}::uuid,${p.employmentId}::uuid,${b.versionId}::uuid,${b.employmentRevision},${b.deploymentRevision},${grants}::jsonb,${request}::uuid) AS id`));
  return intent(single(await q(sql`SELECT * FROM imbalance.get_deployment_intent(${p.orgId}::uuid,${p.employmentId}::uuid,${C.Id.parse(i.id)}::uuid)`)))
 }));
 app.post(path+'/confirm',async req=>{
  const s=requireServices(),p=parse(OrgEmp,req.params),b=parse(C.DeploymentConfirm,req.body),request=key(req);
  const current=await actor(req,async q=>{
   const r=single(await q(sql`SELECT * FROM imbalance.activation_preflight(${p.orgId}::uuid,${p.employmentId}::uuid,${b.intentId}::uuid)`));
   const e=secretRow({...r,revision:r.credential_revision});const route=C.ProviderRoute.parse({model:r.model,endpoint:r.endpoint});
   if(!s.gateway.configured(route.model,route.endpoint))throw new Fault('UNAVAILABLE');
   return {...e,route};
  });
  try{const secret=s.vault.decrypt(envelope(current),{ownerId:current.creatorId,credentialId:current.credentialId,revision:current.revision});await s.gateway.checkCompatibility(secret,current.route.model,current.route.endpoint)}
  catch(e){
   const failure=safeFailure(e);
   await actor(req,async q=>q(sql`SELECT imbalance.activation_report_failure(${p.orgId}::uuid,${p.employmentId}::uuid,${b.intentId}::uuid,${current.revision},${failure})`));
   throw new Fault('UNAVAILABLE')
  }
  return actor(req,async q=>{
   await q(sql`SELECT imbalance.confirm_deployment(${p.orgId}::uuid,${p.employmentId}::uuid,${b.intentId}::uuid,${current.revision},${request}::uuid)`);
   return deployment(single(await q(sql`SELECT * FROM imbalance.get_deployment(${p.orgId}::uuid,${p.employmentId}::uuid)`)))
  })
 });
}
