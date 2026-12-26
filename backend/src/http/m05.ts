import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';

type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Org=z.strictObject({orgId:C.Id}),Emp=Org.extend({employmentId:C.Id});
const Agent=z.strictObject({id:C.Id});
const AgentTransfer=Agent.extend({transferId:C.Id});
const EmpId=Emp.extend({id:C.Id});
const Adoption=Emp.extend({pinId:C.Id});
const Revoke=z.strictObject({expectedRevision:C.M05Revision});
const Catalog=z.strictObject({id:C.Id,digest:C.M05Digest,count:z.number().int().min(0).max(64),createdAt:C.M05Timestamp});
function parse<T>(schema:z.ZodType<T>,v:unknown):T{const r=schema.safeParse(v);if(!r.success)throw new Fault('INVALID_INPUT');return r.data;}
function key(r:FastifyRequest){return parse(C.Id,r.headers['idempotency-key']);}
function one<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):T{if(rows.length!==1)throw new Fault('INTERNAL');return schema.parse(rows[0]?.result);}
function list<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]) {
 return {items:z.array(schema).max(256).parse(rows.map(r=>r.result))};
}
export function registerM05(app:FastifyInstance,actor:Actor){
 const org='/api/v1/organizations/:orgId',emp=org+'/employments/:employmentId',agent='/api/v1/agents/:id';
 for(const [path,employment] of [[org,false],[emp,true]] as const){
  const params=(req:FastifyRequest)=>{
   if(employment){const p=parse(Emp,req.params);return {o:p.orgId,e:p.employmentId};}
   return {o:parse(Org,req.params).orgId,e:null};
  };
  app.get(path+'/memory',req=>actor(req,async q=>{
   const {o,e}=params(req);
   return list(C.M05Memory,await q(sql`SELECT imbalance.m05_list_memory(${o}::uuid,${e}::uuid) AS result`));
  }));
  app.post(path+'/memory',req=>actor(req,async q=>{
   const {o,e}=params(req),body=parse(C.M05MemoryInput,req.body);
   return one(C.M05Memory,await q(sql`SELECT imbalance.m05_write_memory(${o}::uuid,${e}::uuid,${key(req)}::uuid,${JSON.stringify(body)}::jsonb) AS result`));
  }));
  app.post(path+'/memory/:id/revoke',req=>actor(req,async q=>{
   const p=employment?parse(EmpId,req.params):{...parse(Org.extend({id:C.Id}),req.params),employmentId:null};
   const b=parse(Revoke,req.body);
   return one(C.M05Memory,await q(sql`SELECT imbalance.m05_revoke_memory(${p.orgId}::uuid,${p.employmentId}::uuid,${p.id}::uuid,${b.expectedRevision},${key(req)}::uuid) AS result`));
  }));
 }
 app.get(emp+'/lessons',req=>actor(req,async q=>{const p=parse(Emp,req.params);return list(C.M05Lesson,await q(sql`SELECT imbalance.m05_list_lessons(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(emp+'/lessons/:id/review',req=>actor(req,async q=>{const p=parse(EmpId,req.params),b=parse(C.M05Review,req.body);return one(C.M05Lesson,await q(sql`SELECT imbalance.m05_review_lesson(${p.orgId}::uuid,${p.employmentId}::uuid,${p.id}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(emp+'/transfers',req=>actor(req,async q=>{const p=parse(Emp,req.params);return list(C.M05Transfer,await q(sql`SELECT imbalance.m05_list_transfers(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(emp+'/transfers',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M05TransferInput,req.body);return one(C.M05Transfer,await q(sql`SELECT imbalance.m05_consent_transfer(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.post(emp+'/transfers/:id/revoke',req=>actor(req,async q=>{const p=parse(EmpId,req.params),b=parse(C.M05TransferDecision,req.body);if(b.decision!=='revoke')throw new Fault('INVALID_INPUT');return one(C.M05Transfer,await q(sql`SELECT imbalance.m05_source_revoke(${p.orgId}::uuid,${p.employmentId}::uuid,${p.id}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(agent+'/transfers',req=>actor(req,async q=>{const p=parse(Agent,req.params);return list(C.M05Transfer,await q(sql`SELECT imbalance.m05_creator_transfers(${p.id}::uuid) AS result`));}));
 app.post(agent+'/transfers/:transferId/review',req=>actor(req,async q=>{const p=parse(AgentTransfer,req.params),b=parse(C.M05TransferDecision,req.body);return one(C.M05Transfer,await q(sql`SELECT imbalance.m05_review_transfer(${p.id}::uuid,${p.transferId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(agent+'/experience-snapshots',req=>actor(req,async q=>{const p=parse(Agent,req.params);return list(C.M05Snapshot,await q(sql`SELECT imbalance.m05_list_snapshots(${p.id}::uuid) AS result`));}));
 app.post(agent+'/experience-snapshots',req=>actor(req,async q=>{const p=parse(Agent,req.params),b=parse(C.M05SnapshotInput,req.body);return one(C.M05Snapshot,await q(sql`SELECT imbalance.m05_publish_snapshot(${p.id}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(emp+'/experience-snapshots',req=>actor(req,async q=>{const p=parse(Emp,req.params);return list(Catalog,await q(sql`SELECT imbalance.m05_employer_snapshots(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.get(emp+'/experience-adoption/:pinId',req=>actor(req,async q=>{const p=parse(Adoption,req.params);return one(C.M05Adoption,await q(sql`SELECT imbalance.m05_get_adoption(${p.orgId}::uuid,${p.employmentId}::uuid,${p.pinId}::uuid) AS result`));}));
 app.post(emp+'/experience-adoption',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M05AdoptInput,req.body);return one(C.M05Adoption,await q(sql`SELECT imbalance.m05_adopt(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
}
