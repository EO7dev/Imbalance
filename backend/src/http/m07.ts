import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Emp=z.strictObject({orgId:C.Id,employmentId:C.Id});
const Page=z.strictObject({after:C.Id.optional()});
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);if(!r.success)throw new Fault('INVALID_INPUT');return r.data;}
function key(req:FastifyRequest){return parse(C.Id,req.headers['idempotency-key']);}
function one<T>(schema:z.ZodType<T>,rows:Record<string,unknown>[]):T{if(rows.length!==1)throw new Fault('INTERNAL');return schema.parse(rows[0]?.result);}
export function registerM07(app:FastifyInstance,actor:Actor){
 const base='/api/v1/organizations/:orgId/employments/:employmentId';
 const org='/api/v1/organizations/:orgId',Org=z.strictObject({orgId:C.Id});
 const secretary=org+'/secretary/:employmentId';
 app.get(org+'/secretary',req=>actor(req,async q=>{const p=parse(Org,req.params);return one(C.SecretaryState,await q(sql`SELECT imbalance.m07_secretary(${p.orgId}::uuid) AS result`));}));
 app.post(org+'/secretary/grants',req=>actor(req,async q=>{const p=parse(Org,req.params),b=parse(C.SecretaryGrantInput,req.body);return one(C.SecretaryGrant,await q(sql`SELECT imbalance.m05_secretary_grant(${p.orgId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(secretary+'/conversation',req=>actor(req,async q=>{const p=parse(Emp,req.params),page=parse(Page,req.query);return one(C.M07ChatPage,await q(sql`SELECT imbalance.m07_secretary_chat(${p.orgId}::uuid,${p.employmentId}::uuid,${page.after??null}::uuid) AS result`));}));
 app.post(secretary+'/conversation',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M07Send,req.body),k=key(req);if(k!==b.eventId)throw new Fault('INVALID_INPUT');return one(C.M07Message,await q(sql`SELECT imbalance.m07_secretary_send(${p.orgId}::uuid,${p.employmentId}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(base+'/workspace',req=>actor(req,async q=>{const p=parse(Emp,req.params);return one(C.M07Dashboard,await q(sql`SELECT imbalance.m07_dashboard(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.get(base+'/conversation',req=>actor(req,async q=>{const p=parse(Emp,req.params),page=parse(Page,req.query);return one(C.M07ChatPage,await q(sql`SELECT imbalance.m07_chat(${p.orgId}::uuid,${p.employmentId}::uuid,${page.after??null}::uuid) AS result`));}));
 app.post(base+'/conversation',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M07Send,req.body),k=key(req);if(k!==b.eventId)throw new Fault('INVALID_INPUT');return one(C.M07Message,await q(sql`SELECT imbalance.m07_send(${p.orgId}::uuid,${p.employmentId}::uuid,${k}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(base+'/notification-preferences',req=>actor(req,async q=>{const p=parse(Emp,req.params);return one(C.M07Preferences,await q(sql`SELECT imbalance.m07_preferences(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(base+'/notification-preferences',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M07PreferenceInput,req.body);return one(C.M07Preferences,await q(sql`SELECT imbalance.m07_set_preferences(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
 app.get(base+'/notifications',req=>actor(req,async q=>{const p=parse(Emp,req.params);return one(C.M07Inbox,await q(sql`SELECT imbalance.m07_inbox(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`));}));
 app.post(base+'/notifications/ack',req=>actor(req,async q=>{const p=parse(Emp,req.params),b=parse(C.M07Acknowledge,req.body);return one(C.M07Inbox,await q(sql`SELECT imbalance.m07_ack(${p.orgId}::uuid,${p.employmentId}::uuid,${key(req)}::uuid,${JSON.stringify(b)}::jsonb) AS result`));}));
}
