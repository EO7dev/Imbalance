import Fastify from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';
import * as C from '@imbalance/contracts';
import type { Database, Query } from '../infrastructure/database.js';
import type { Verifier } from '../modules/identity/auth.js';
import { Fault, classify, describe } from './errors.js';
import { canTransition, checkRevision } from '../modules/employment/policy.js';
import {registerM02} from './m02.js';
import {registerM03} from './m03.js';
import {registerM04,registerM04Google} from './m04.js';
import {registerM05} from './m05.js';
import {registerM06} from './m06.js';
import {registerM07} from './m07.js';
import {registerM08} from './m08.js';
import {registerM07Stream} from './m07-stream.js';
import type {M04GoogleServices} from './m04.js';
import type {M02Services} from './m02.js';
const OrgParam=z.strictObject({orgId:C.Id});
const OrgInviteParam=z.strictObject({orgId:C.Id,inviteId:C.Id});
const OrgEmpParam=z.strictObject({orgId:C.Id,employmentId:C.Id});
const OrgMemberParam=z.strictObject({orgId:C.Id,userId:C.Id});
const page=z.strictObject({after:C.Id.optional()});
const size=50;
// M01 is a single API process. Counters are bounded and never evict a live
// bucket to admit a new key. Multi-replica deployments need an ingress-wide
// budget; this local limiter does not claim a distributed quota.
const windowMs=60_000;
class RateLimitFault extends Fault{constructor(){super('UNAVAILABLE')}}
function rateLimiter(limit:number,maxKeys=4096){
 const buckets=new Map<string,{count:number;until:number}>();let nextSweep=0;
 return (key:string)=>{
  const now=performance.now();
  if(now>=nextSweep){for(const [id,bucket] of buckets)if(bucket.until<=now)buckets.delete(id);nextSweep=now+windowMs;}
  const bucket=buckets.get(key);
  if(bucket&&bucket.until>now){if(bucket.count>=limit)throw new RateLimitFault();bucket.count++;return;}
  if(!bucket&&buckets.size>=maxKeys)throw new RateLimitFault();
  buckets.set(key,{count:1,until:now+windowMs});
 };
}
function input<T>(schema:z.ZodType<T>,raw:unknown):T{const parsed=schema.safeParse(raw);if(!parsed.success)throw new Fault('INVALID_INPUT');return parsed.data;}
function command(request:FastifyRequest):string{return input(C.Id,request.headers['idempotency-key']);}
async function firstId(q:Query,statement:SQL):Promise<string>{const rows=await q(statement);const id=rows[0]?.id;if(!id)throw new Fault('INTERNAL');return C.Id.parse(id);}
function list<T>(schema:z.ZodType<T>,rows:unknown[]):{items:T[];next:string|null}{const visible=rows.slice(0,size);const items=z.array(schema).parse(visible);const last=visible[visible.length-1] as {id?:unknown;userId?:unknown}|undefined;return {items,next:rows.length>size?C.Id.parse(last?.id??last?.userId):null};}
function cursor(req:FastifyRequest){return input(page,req.query).after??null;}
async function org(q:Query,id:string){const rows=await q(sql`SELECT id,name,CASE WHEN imbalance.is_owner(id) THEN 'owner' ELSE 'member' END AS role FROM imbalance.organizations WHERE id=${id}::uuid`);if(!rows[0])throw new Fault('NOT_FOUND');return C.Organization.parse(rows[0]);}
async function employment(q:Query,orgId:string,empId:string){const rows=await q(sql`SELECT e.id,e.agent_id AS "agentId",e.agent_name AS "agentName",e.organization_id AS "organizationId",e.status,e.revision,d.id AS "deploymentId" FROM imbalance.employments e JOIN imbalance.deployments d ON d.employment_id=e.id AND d.organization_id=e.organization_id WHERE e.organization_id=${orgId}::uuid AND e.id=${empId}::uuid`);if(!rows[0])throw new Fault('NOT_FOUND');return C.Employment.parse(rows[0]);}
function consentHash(code:string){return createHash('sha256').update(code,'ascii').digest('hex');}
async function issueConsent(q:Query,statement:(hash:string)=>SQL){
 const code=randomBytes(32).toString('hex');
 const row=(await q(statement(consentHash(code))))[0];
 return C.Consent.parse({code,expiresAt:row?.expiresAt});
}
async function member(q:Query,orgId:string,userId:string){
 const row=(await q(sql`SELECT user_id AS "userId",status,revision FROM imbalance.memberships WHERE organization_id=${orgId}::uuid AND user_id=${userId}::uuid`))[0];
 if(!row)throw new Fault('NOT_FOUND');
 return C.Member.parse(row);
}
export function buildServer(database:Database,verify:Verifier,m02?:M02Services,m04?:M04GoogleServices,release?:{digest:string;expiresAt:number}){
 const app=Fastify({logger:false,bodyLimit:32768,requestTimeout:15000,connectionTimeout:15000,trustProxy:false,requestIdHeader:false,genReqId:()=>crypto.randomUUID()});
 const limitIngress=rateLimiter(300),limitMutations=rateLimiter(60);
 // trustProxy is false: never derive the pre-auth bucket from caller-controlled headers.
 app.addHook('onRequest',async req=>{if(req.url.startsWith('/api/')||req.url.split('?')[0]==='/ready')limitIngress(req.ip);});
 if(release)app.addHook('onRequest',async req=>{
  if(req.url==='/health')return;
  if(release.expiresAt<=Date.now())throw new Fault('UNAVAILABLE');
  if(req.method==='POST'&&['/api/v1/agents/:id/invites','/api/v1/organizations/:orgId/invites/:inviteId/accept'].includes(req.routeOptions.url??''))throw new Fault('UNAVAILABLE');
  if(req.url!=='/ready')await database.checkRelease(release.digest);
 });
 app.addHook('onSend',async(_request,reply,payload)=>{reply.header('Cache-Control','no-store');reply.header('X-Content-Type-Options','nosniff');reply.header('Referrer-Policy','no-referrer');return payload;});
 app.setErrorHandler((err,request,reply)=>{const status=err&&typeof err==='object'&&'statusCode' in err?err.statusCode:undefined;const code=status===400||status===413||status===415?'INVALID_INPUT':classify(err);const result=describe(code,request.id);if(err instanceof RateLimitFault)reply.header('Retry-After','60');else if(result.status>=500)console.error(JSON.stringify({requestId:request.id,code}));return reply.status(result.status).send(result.body);});
 app.setNotFoundHandler((req,reply)=>{const r=describe('NOT_FOUND',req.id);return reply.code(r.status).send(r.body);});
 async function actor<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>){
  const principal=await verify(req.headers.authorization);
  if(req.method!=='GET'&&req.method!=='HEAD')limitMutations(createHash('sha256').update(JSON.stringify([principal.issuer,principal.subject])).digest('hex'));
  return database.asActor(principal,work);
 }
 app.get('/health',async()=>({status:'alive'}));
 app.get('/ready',async()=>{try{await database.check(release?.digest);return {status:'ready'};}catch{throw new Fault('UNAVAILABLE');}});
 app.get('/api/v1/me',req=>actor(req,async(_q,id)=>C.User.parse({id})));
 app.post('/api/v1/me/member-consents',req=>actor(req,async q=>{
  const b=input(C.MemberConsentInput,req.body),key=command(req);
  return issueConsent(q,hash=>sql`SELECT to_char(imbalance.issue_member_consent(${b.organizationId}::uuid,${hash},${key}::uuid) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt"`);
 }));
 app.get('/api/v1/organizations',req=>actor(req,async q=>{const after=cursor(req);return list(C.Organization,await q(sql`SELECT id,name,CASE WHEN imbalance.is_owner(id) THEN 'owner' ELSE 'member' END AS role FROM imbalance.organizations WHERE (${after}::uuid IS NULL OR id>${after}::uuid) ORDER BY id LIMIT ${size+1}`));}));
 app.post('/api/v1/organizations',req=>actor(req,async q=>{const b=input(C.CreateName,req.body);const id=await firstId(q,sql`SELECT imbalance.create_organization(${b.name},${command(req)}::uuid) AS id`);return org(q,id);}));
 app.get('/api/v1/organizations/:orgId',req=>actor(req,async q=>org(q,input(OrgParam,req.params).orgId)));
 app.post('/api/v1/organizations/:orgId/offer-consents',req=>actor(req,async q=>{
  const {orgId}=input(OrgParam,req.params),b=input(C.OfferConsentInput,req.body),key=command(req);
  return issueConsent(q,hash=>sql`SELECT to_char(imbalance.issue_offer_consent(${orgId}::uuid,${b.agentId}::uuid,${hash},${key}::uuid) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt"`);
 }));
 app.get('/api/v1/organizations/:orgId/members',req=>actor(req,async q=>{const {orgId}=input(OrgParam,req.params);if((await org(q,orgId)).role!=='owner')throw new Fault('NOT_FOUND');const after=cursor(req);return list(C.Member,await q(sql`SELECT user_id AS "userId",status,revision FROM imbalance.memberships WHERE organization_id=${orgId}::uuid AND (${after}::uuid IS NULL OR user_id>${after}::uuid) ORDER BY user_id LIMIT ${size+1}`));}));
 app.post('/api/v1/organizations/:orgId/members',req=>actor(req,async q=>{
  const {orgId}=input(OrgParam,req.params),b=input(C.MemberInput,req.body);
  const id=await firstId(q,sql`SELECT imbalance.grant_member_with_consent(${orgId}::uuid,${consentHash(b.consentCode)},${command(req)}::uuid) AS id`);
  return member(q,orgId,id);
 }));
 app.delete('/api/v1/organizations/:orgId/members/:userId',req=>actor(req,async q=>{
  const p=input(OrgMemberParam,req.params),b=input(C.RevokeMemberInput,req.body);
  const id=await firstId(q,sql`SELECT imbalance.revoke_member(${p.orgId}::uuid,${p.userId}::uuid,${b.revision}) AS id`);
  return member(q,p.orgId,id);
 }));
 app.get('/api/v1/agents',req=>actor(req,async q=>{const after=cursor(req);return list(C.Agent,await q(sql`SELECT id,name FROM imbalance.agents WHERE (${after}::uuid IS NULL OR id>${after}::uuid) ORDER BY id LIMIT ${size+1}`));}));
 app.post('/api/v1/agents',req=>actor(req,async q=>{const b=input(C.CreateName,req.body);const id=await firstId(q,sql`SELECT imbalance.create_agent(${b.name},${command(req)}::uuid) AS id`);return C.Agent.parse((await q(sql`SELECT id,name FROM imbalance.agents WHERE id=${id}::uuid`))[0]);}));
 app.get('/api/v1/agents/:id/invites',req=>actor(req,async q=>{const {id}=input(C.IdParam,req.params);if(!(await q(sql`SELECT id FROM imbalance.agents WHERE id=${id}::uuid`))[0])throw new Fault('NOT_FOUND');const after=cursor(req);return list(C.Invite,(await q(sql`SELECT id,agent_id AS "agentId",agent_name AS "agentName",organization_id AS "organizationId",status,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt" FROM imbalance.hiring_invites WHERE agent_id=${id}::uuid AND creator_id=imbalance.actor_id() AND (${after}::uuid IS NULL OR id>${after}::uuid) ORDER BY id LIMIT ${size+1}`)));}));
 app.post('/api/v1/agents/:id/invites',req=>actor(req,async q=>{const {id}=input(C.IdParam,req.params);const b=input(C.InviteInput,req.body);const offer=await firstId(q,sql`SELECT imbalance.offer_employment_with_consent(${id}::uuid,${consentHash(b.consentCode)},${command(req)}::uuid) AS id`);const row=(await q(sql`SELECT id,agent_id AS "agentId",agent_name AS "agentName",organization_id AS "organizationId",status,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt" FROM imbalance.hiring_invites WHERE id=${offer}::uuid AND creator_id=imbalance.actor_id()`))[0];if(!row)throw new Fault('INTERNAL');return C.Invite.parse(row);}));
 app.delete('/api/v1/invites/:id',req=>actor(req,async q=>{await q(sql`SELECT imbalance.revoke_invite(${input(C.IdParam,req.params).id}::uuid)`);return {status:'revoked'};}));
 app.get('/api/v1/organizations/:orgId/invites',req=>actor(req,async q=>{const {orgId}=input(OrgParam,req.params);if((await org(q,orgId)).role!=='owner')throw new Fault('NOT_FOUND');const after=cursor(req);return list(C.Invite,(await q(sql`SELECT id,agent_id AS "agentId",agent_name AS "agentName",organization_id AS "organizationId",status,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt" FROM imbalance.hiring_invites WHERE organization_id=${orgId}::uuid AND (${after}::uuid IS NULL OR id>${after}::uuid) ORDER BY id LIMIT ${size+1}`)));}));
 app.post('/api/v1/organizations/:orgId/invites/:inviteId/accept',req=>actor(req,async q=>{input(C.Empty,req.body);const {orgId,inviteId}=input(OrgInviteParam,req.params);const id=await firstId(q,sql`SELECT imbalance.accept_invite(${inviteId}::uuid,${orgId}::uuid) AS id`);return employment(q,orgId,id);}));
 app.get('/api/v1/organizations/:orgId/employments',req=>actor(req,async q=>{const {orgId}=input(OrgParam,req.params);await org(q,orgId);const after=cursor(req);return list(C.Employment,await q(sql`SELECT e.id,e.agent_id AS "agentId",e.agent_name AS "agentName",e.organization_id AS "organizationId",e.status,e.revision,d.id AS "deploymentId" FROM imbalance.employments e JOIN imbalance.deployments d ON d.employment_id=e.id AND d.organization_id=e.organization_id WHERE e.organization_id=${orgId}::uuid AND (${after}::uuid IS NULL OR e.id>${after}::uuid) ORDER BY e.id LIMIT ${size+1}`));}));
 app.post('/api/v1/organizations/:orgId/employments/:employmentId/transition',req=>actor(req,async q=>{const p=input(OrgEmpParam,req.params),b=input(C.TransitionInput,req.body);if((await org(q,p.orgId)).role!=='owner')throw new Fault('NOT_FOUND');const existing=await employment(q,p.orgId,p.employmentId);if(!checkRevision(existing.revision,b.revision))throw new Fault('STALE_REVISION');if(!canTransition(existing.status,b.status))throw new Fault('INVALID_TRANSITION');await q(sql`SELECT imbalance.transition_employment(${p.orgId}::uuid,${p.employmentId}::uuid,${b.status},${b.revision})`);return employment(q,p.orgId,p.employmentId);}));
 registerM02(app,actor,m02);
 registerM03(app,actor);
 registerM04(app,actor);
 registerM05(app,actor);
 registerM06(app,actor);
 registerM07(app,actor);
 registerM08(app,actor,release!==undefined);
 registerM07Stream(app,actor);
 registerM04Google(app,database,async req=>{
  const principal=await verify(req.headers.authorization);
  limitMutations(createHash('sha256').update(JSON.stringify([principal.issuer,principal.subject])).digest('hex'));
  return database.asActor(principal,async(_q,actorId)=>({principal,actorId}));
 },m04);
 app.addHook('onClose',async()=>database.close());
 return app;
}
