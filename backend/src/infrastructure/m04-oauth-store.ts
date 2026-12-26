import type {SQL} from 'drizzle-orm';
import {sql} from 'drizzle-orm';
import {M04Connection} from '@imbalance/contracts';
import {GoogleConsumedStateSchema,GoogleRefreshClaimSchema,type GoogleConnectionActor,type GoogleConnectionStore} from '../modules/managed-tools/connection-service.js';
import type {Database,Principal} from './database.js';
import {Fault} from '../http/errors.js';
/** Each OAuth transition runs in its own authorized transaction. External token
 * exchange never occurs inside a transaction or before committed state consumption. */
export function createGoogleConnectionStore(db:Database,principal:Principal):GoogleConnectionStore{
 async function call(actor:GoogleConnectionActor,statement:SQL):Promise<unknown>{
  return db.asActor(principal,async(q,id)=>{
   if(id!==actor.actorId)throw new Fault('FORBIDDEN');
   const rows=await q(statement);
   if(rows.length!==1)throw new Fault('INTERNAL');
   return rows[0]?.result;
  });
 }
 async function ack(actor:GoogleConnectionActor,statement:SQL):Promise<void>{if(await call(actor,statement)!==true)throw new Fault('STALE_REVISION');}
 return {
  inspect:async a=>M04Connection.parse(await call(a,sql`SELECT imbalance.m04_oauth_inspect(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision}) AS result`)),
  storeState:(a,b)=>ack(a,sql`SELECT imbalance.m04_oauth_store(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${JSON.stringify(b)}::jsonb) AS result`),
  consumeState:async(a,d)=>GoogleConsumedStateSchema.parse(await call(a,sql`SELECT imbalance.m04_oauth_consume(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${d}) AS result`)),
  finishState:async(a,d,b)=>M04Connection.parse(await call(a,sql`SELECT imbalance.m04_oauth_finish(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${d},${JSON.stringify(b)}::jsonb) AS result`)),
  failState:(a,d,outcome)=>ack(a,sql`SELECT imbalance.m04_oauth_fail(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${d},${outcome}) AS result`),
  claimRefresh:async a=>GoogleRefreshClaimSchema.parse(await call(a,sql`SELECT imbalance.m04_refresh_claim(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision}) AS result`)),
  finishRefresh:async(a,h,b)=>M04Connection.parse(await call(a,sql`SELECT imbalance.m04_refresh_finish(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${h}::uuid,${JSON.stringify(b)}::jsonb) AS result`)),
  failRefresh:(a,h,outcome)=>ack(a,sql`SELECT imbalance.m04_refresh_fail(${a.organizationId}::uuid,${a.connectionId}::uuid,${a.revision},${h}::uuid,${outcome}) AS result`)
 };
}
