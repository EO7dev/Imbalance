import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Agent=z.strictObject({id:C.Id});
const Emp=z.strictObject({orgId:C.Id,employmentId:C.Id});
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);if(!r.success)throw new Fault('INVALID_INPUT');return r.data;}
function one<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):T{if(rows.length!==1)throw new Fault('INTERNAL');return schema.parse(rows[0]?.result);}
export function registerM08(app:FastifyInstance,actor:Actor,enabled=false){
 app.get('/api/v1/release-readiness',req=>actor(req,async()=>C.M08Readiness.parse(enabled?
 {productionReady:false,certification:'verified',sandbox:'verified',provider:'verified',pilot:'pending',reason:'pilot_required'}:
 {productionReady:false,certification:'blocked',sandbox:'blocked',provider:'blocked',pilot:'blocked',reason:'independent_live_verification_required'})));
 const path='/api/v1/agents/:id/private-listing';
 app.get(path,req=>actor(req,async q=>{const p=parse(Agent,req.params);return one(C.M08Listings,await q(sql`SELECT imbalance.m08_listings(${p.id}::uuid) AS result`));}));
 app.post(path,req=>actor(req,async q=>{const p=parse(Agent,req.params),b=parse(C.M08ListingCommand,req.body),k=parse(C.Id,req.headers['idempotency-key']);return one(C.M08Listing,await q(sql`SELECT imbalance.m08_listing_command(${p.id}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.post(path+'/hire',req=>actor(req,async q=>{
  const p=parse(Agent,req.params),b=parse(C.M08HireIntent,req.body),key=parse(C.Id,req.headers['idempotency-key']);
  const hash=createHash('sha256').update(b.consentCode,'ascii').digest('hex');
  return one(C.P05Invitation,await q(sql`SELECT jsonb_build_object('inviteId',imbalance.p05_offer(${p.id}::uuid,${key}::uuid,${b.expectedRevision},${b.bindingDigest},${b.certificateId}::uuid,${hash})) AS result`));
 }));
 const review='/api/v1/organizations/:orgId/invites/:inviteId/terms';
 const params=z.strictObject({orgId:C.Id,inviteId:C.Id});
 app.get(review,req=>actor(req,async q=>{
  const p=parse(params,req.params);
  return one(C.P05Review.nullable(),await q(sql`SELECT imbalance.p05_review(${p.orgId}::uuid,${p.inviteId}::uuid) AS result`));
 }));
 app.post(review,req=>actor(req,async q=>{
  const p=parse(params,req.params),b=parse(C.P05Review,req.body);
  return one(C.P05Accepted,await q(sql`SELECT jsonb_build_object('employmentId',imbalance.p05_accept(${p.orgId}::uuid,${p.inviteId}::uuid,${JSON.stringify(b)}::jsonb)) AS result`));
 }));
 app.get('/api/v1/organizations/:orgId/employments/:employmentId/export',req=>actor(req,async q=>{const p=parse(Emp,req.params);return one(C.M08Export,await q(sql`SELECT imbalance.m08_export(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
}
