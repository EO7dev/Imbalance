import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Agent=z.strictObject({id:C.Id});
const Employment=z.strictObject({orgId:C.Id,employmentId:C.Id});
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)throw new Fault('INVALID_INPUT');return result.data;}
function key(req:FastifyRequest){return parse(C.Id,req.headers['idempotency-key']);}
function one<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):T{if(rows.length!==1)throw new Fault('INTERNAL');return schema.parse(rows[0]?.result);}
export function registerM06(app:FastifyInstance,actor:Actor){
 const agent='/api/v1/agents/:id',emp='/api/v1/organizations/:orgId/employments/:employmentId';
 app.get(agent+'/trust',req=>actor(req,async q=>{const p=parse(Agent,req.params);return one(C.M06Profile,await q(sql`SELECT imbalance.m06_creator_profile(${p.id}::uuid) AS result`));}));
 app.post(agent+'/evaluations',req=>actor(req,async q=>{const p=parse(Agent,req.params),b=parse(C.M06Request,req.body);return one(C.M06Evaluation,await q(sql`SELECT imbalance.m06_request(${p.id}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(emp+'/trust',req=>actor(req,async q=>{const p=parse(Employment,req.params);return one(C.M06Profile,await q(sql`SELECT imbalance.m06_employer_profile(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.get(emp+'/feedback',req=>actor(req,async q=>{const p=parse(Employment,req.params);return C.M06FeedbackList.parse({items:(await q(sql`SELECT imbalance.m06_feedback_list(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)).map(r=>r.result)});}));
 app.post(emp+'/feedback',req=>actor(req,async q=>{const p=parse(Employment,req.params),b=parse(C.M06FeedbackInput,req.body);return one(C.M06Feedback,await q(sql`SELECT imbalance.m06_feedback(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 // Live upgrade execution is deliberately unavailable until independently verified
 // certification and runtime exist. Never present an acknowledged but inert upgrade as success.
 app.post(emp+'/upgrade',req=>actor(req,async q=>{const p=parse(Employment,req.params),b=parse(C.M06UpgradeIntent,req.body);await q(sql`SELECT imbalance.m06_upgrade(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb)`);throw new Fault('UNAVAILABLE');}));
}
