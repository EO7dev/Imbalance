import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Org=z.strictObject({orgId:C.Id}), OrgId=Org.extend({id:C.Id});
const Emp=Org.extend({employmentId:C.Id}), EmpId=Emp.extend({id:C.Id});
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);if(!r.success)throw new Fault('INVALID_INPUT');return r.data;}
function cmd(req:FastifyRequest){return parse(C.Id,req.headers['idempotency-key']);}
function result<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):T{if(rows.length!==1)throw new Fault('INTERNAL');return schema.parse(rows[0]?.result);}
function items<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):{items:T[]}{return {items:z.array(schema).max(128).parse(rows.map(r=>r.result))};}
export function registerM04(app:FastifyInstance,actor:Actor){
 const org='/api/v1/organizations/:orgId',emp=org+'/employments/:employmentId';
 app.get(org+'/connections',req=>actor(req,async q=>{const p=parse(Org,req.params);return items(C.M04Connection,await q(sql`SELECT imbalance.m04_connections_list(${p.orgId}::uuid) AS result`));}));
 app.post(org+'/connections',req=>actor(req,async q=>{const p=parse(Org,req.params),b=parse(C.M04ConnectionInput,req.body),k=cmd(req);return result(C.M04Connection,await q(sql`SELECT imbalance.m04_create_connection(${p.orgId}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.post(org+'/connections/:id/revoke',req=>actor(req,async q=>{const p=parse(OrgId,req.params),b=parse(C.M04RevokeInput,req.body),k=cmd(req);return result(C.M04Connection,await q(sql`SELECT imbalance.m04_revoke_connection(${p.orgId}::uuid,${p.id}::uuid,${b.revision},${k}::uuid) AS result`));}));
 app.get(emp+'/capability-grants',req=>actor(req,async q=>{const p=parse(Emp,req.params);return items(C.M04Grant,await q(sql`SELECT imbalance.m04_grants_list(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(emp+'/capability-grants',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M04GrantInput,req.body),k=cmd(req);return result(C.M04Grant,await q(sql`SELECT imbalance.m04_create_grant(${p.orgId}::uuid,${p.employmentId}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.post(emp+'/capability-grants/:id/revoke',req=>actor(req,async q=>{const p=parse(EmpId,req.params),b=parse(C.M04RevokeInput,req.body),k=cmd(req);return result(C.M04Grant,await q(sql`SELECT imbalance.m04_revoke_grant(${p.orgId}::uuid,${p.employmentId}::uuid,${p.id}::uuid,${b.revision},${k}::uuid) AS result`));}));
 app.get(emp+'/approvals',req=>actor(req,async q=>{const p=parse(Emp,req.params);return items(C.M04Approval,await q(sql`SELECT imbalance.m04_approvals_list(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(emp+'/approvals/:id/decide',req=>actor(req,async q=>{const p=parse(EmpId,req.params),b=parse(C.M04ApprovalDecision,req.body),k=cmd(req);return result(C.M04Approval,await q(sql`SELECT imbalance.m04_approval_decide(${p.orgId}::uuid,${p.employmentId}::uuid,${p.id}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(emp+'/tool-activity',req=>actor(req,async q=>{const p=parse(Emp,req.params);return items(C.M04Receipt,await q(sql`SELECT imbalance.m04_effects_list(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
}

import {GoogleCallbackInputSchema,createGoogleConnectionService} from '../modules/managed-tools/connection-service.js';
import type {GoogleConnectionActor} from '../modules/managed-tools/connection-service.js';
import type {EmployerVault} from '../modules/managed-tools/vault.js';
import type {GoogleOAuthConfig} from '../modules/managed-tools/oauth.js';
import {GoogleConnectorFault} from '../modules/managed-tools/google-http.js';
import type {Database,Principal} from '../infrastructure/database.js';
import {createGoogleConnectionStore} from '../infrastructure/m04-oauth-store.js';
export interface M04GoogleServices{vault:EmployerVault;config:GoogleOAuthConfig}
type Authenticate=(req:FastifyRequest)=>Promise<{principal:Principal;actorId:string}>;
export function registerM04Google(app:FastifyInstance,db:Database,authenticate:Authenticate,services?:M04GoogleServices){
 app.get('/api/v1/connectors/google',async req=>{
  await authenticate(req);
  return {configured:services!==undefined&&new URL(services.config.redirectUri).pathname==='/google-callback.html'};
 });
 const base='/api/v1/organizations/:orgId/connections/:id/google';
 async function scoped(req:FastifyRequest,revision:number){
  const p=parse(OrgId,req.params);cmd(req);
  const {principal,actorId}=await authenticate(req);
  if(!services)throw new Fault('UNAVAILABLE');
  const actor:GoogleConnectionActor={organizationId:p.orgId,connectionId:p.id,actorId,revision};
  const service=createGoogleConnectionService({...services,store:createGoogleConnectionStore(db,principal)});
  return {actor,service};
 }
 async function reliable<T>(run:()=>Promise<T>):Promise<T>{
  try{return await run();}catch(e){
   if(e instanceof GoogleConnectorFault){
    // Never advertise a replay as safe after a token exchange/refresh outcome
    // is uncertain; connection remains held and must be explicitly reconciled.
    if(e.outcome==='unknown')throw new Fault('CONFLICT');
    if(e.reason==='denied')throw new Fault('NOT_FOUND');
    if(e.reason==='invalid_input')throw new Fault('INVALID_INPUT');
    throw new Fault('UNAVAILABLE');
   }
   throw e;
  }
 }
 app.post(base+'/begin',req=>reliable(async()=>{const b=parse(C.M04RevokeInput,req.body),{actor,service}=await scoped(req,b.revision);return service.begin(actor);}));
 app.post(base+'/finish',req=>reliable(async()=>{
  const b=parse(GoogleCallbackInputSchema.extend({revision:z.number().int().min(1).max(2147483646)}),req.body);
  const {actor,service}=await scoped(req,b.revision);const {revision:_,...input}=b;void _;
  return service.finish(actor,input,AbortSignal.timeout(12000));
 }));
 app.post(base+'/refresh',req=>reliable(async()=>{const b=parse(C.M04RevokeInput,req.body),{actor,service}=await scoped(req,b.revision);return service.refresh(actor,AbortSignal.timeout(12000));}));
}
