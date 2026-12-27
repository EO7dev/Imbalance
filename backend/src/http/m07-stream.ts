import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import type {ServerResponse} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';
import {Fault,classify} from './errors.js';
import type {Query} from '../infrastructure/database.js';

type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
const Scope=z.strictObject({orgId:C.Id,employmentId:C.Id});
const NoQuery=z.strictObject({});
const Replay=C.M07Replay;
const LIFE_MS=15_000,POLL_MS=1500,DRAIN_MS=2000,MAX_STREAMS=16,MAX_ACTOR_STREAMS=2,MAX_EVENTS=200;
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)throw new Fault('INVALID_INPUT');return result.data;}
function replayValue(rows:Record<string,unknown>[],employmentId:string,cursor:string|null){
 if(rows.length!==1)throw new Fault('INTERNAL');
 const r=Replay.safeParse(rows[0]?.result);
 if(!r.success||r.data.employmentId!==employmentId)throw new Fault('INTERNAL');
 const batch=r.data;
 if(!batch.resyncRequired&&((batch.events.length===0&&(batch.nextCursor!==cursor||batch.hasMore))||batch.events.some(event=>event.id===cursor)))throw new Fault('INTERNAL');
 return batch;
}
// Wait for a slow receiver only to a fixed deadline. Close/error/abort handlers
// are removed on every exit; no further reads while the transport is blocked.
async function send(raw:ServerResponse,frame:string,signal:AbortSignal){
 if(signal.aborted||raw.destroyed||raw.writableEnded)throw new Fault('UNAVAILABLE');
 if(raw.write(frame))return;
 await new Promise<void>((resolve,reject)=>{
  const clean=()=>{clearTimeout(timer);raw.off('drain',drain);raw.off('close',closed);raw.off('error',closed);signal.removeEventListener('abort',closed);};
  const drain=()=>{clean();resolve();};
  const closed=()=>{clean();reject(new Fault('UNAVAILABLE'));};
  const timer=setTimeout(closed,DRAIN_MS);
  raw.once('drain',drain);raw.once('close',closed);raw.once('error',closed);signal.addEventListener('abort',closed,{once:true});
  if(signal.aborted||raw.destroyed||raw.writableEnded)closed();
 });
}
// Keep the admission lease until the bounded response flush finishes (or
// destroy the slow/disconnected transport). Deadline can call end earlier.
async function finish(raw:ServerResponse){
 if(raw.destroyed||raw.writableFinished)return;
 await new Promise<void>(resolve=>{
  const done=()=>{clearTimeout(timer);raw.off('finish',done);raw.off('close',done);raw.off('error',done);resolve();};
  const timer=setTimeout(()=>{if(!raw.destroyed)raw.destroy();done();},DRAIN_MS);
  raw.once('finish',done);raw.once('close',done);raw.once('error',done);
  if(!raw.writableEnded&&!raw.destroyed)raw.end();
  if(raw.destroyed||raw.writableFinished)done();
 });
}
export function registerM07Stream(app:FastifyInstance,actor:Actor){
 // Process-local cap, as with existing ingress limits. Multi-replica release
 // needs an ingress-wide cap. Never hold a database transaction over a poll.
 const active=new Map<string,number>();let total=0;
 app.get('/api/v1/organizations/:orgId/employments/:employmentId/events',async(req,reply)=>{
  parse(NoQuery,req.query);
  const p=parse(Scope,req.params),orgId=p.orgId.toLowerCase(),employmentId=p.employmentId.toLowerCase();
  const header=req.headers['last-event-id'];let cursor=header===undefined?null:parse(C.Id,header).toLowerCase();
  const stop=new AbortController(),raw=reply.raw;let admitted:string|null=null,deadline:ReturnType<typeof setTimeout>|undefined;
  const disconnected=()=>stop.abort();
  raw.once('close',disconnected);req.raw.once('aborted',disconnected);
  try{
   const read=()=>actor(req,async(q,id)=>{
    if(admitted!==null&&id!==admitted)throw new Fault('UNAUTHENTICATED');
    const rows=await q(sql`SELECT imbalance.m07_replay(${orgId}::uuid,${employmentId}::uuid,${cursor}::uuid) AS result`);
    return {id,batch:replayValue(rows,employmentId,cursor)};
   });
   // Authenticate and apply tenant authorization before leasing a socket or
   // sending an SSE response; pre-stream failures retain typed HTTP errors.
   let result=await read();
   if(stop.signal.aborted)throw new Fault('UNAVAILABLE');
   const count=active.get(result.id)??0;
   if(total>=MAX_STREAMS||count>=MAX_ACTOR_STREAMS){reply.header('Retry-After','2');throw new Fault('UNAVAILABLE');}
   admitted=result.id;active.set(admitted,count+1);total++;
   reply.hijack();
   raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Accel-Buffering':'no'});
   raw.flushHeaders();
   // Deadline ends the response even if a database read is in progress. The
   // connection lease stays occupied until that read exits; its normal DB
   // timeouts apply. An abandoned reader cannot write after deadline/close.
   deadline=setTimeout(()=>{stop.abort();if(!raw.destroyed&&!raw.writableEnded)raw.end();},LIFE_MS);
   let sent=0;
   await send(raw,': heartbeat\n\n',stop.signal);
   for(;;){
    if(stop.signal.aborted)break;
    const batch=result.batch;
    if(batch.resyncRequired){await send(raw,`event: reset\ndata: ${JSON.stringify(batch)}\n\n`,stop.signal);break;}
    for(const event of batch.events){
     if(sent>=MAX_EVENTS||stop.signal.aborted)break;
     await send(raw,`event: update\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`,stop.signal);
     cursor=event.id;sent++;
    }
    if(sent>=MAX_EVENTS||stop.signal.aborted)break;
    if(!batch.hasMore)await sleep(POLL_MS,undefined,{signal:stop.signal});
    if(stop.signal.aborted)break;
    // The actor re-verifies the bearer token and uses a new scoped DB
    // transaction on each read, including heartbeats after permission loss.
    result=await read();
    if(stop.signal.aborted)break;
    if(!result.batch.resyncRequired&&result.batch.events.length===0)await send(raw,': heartbeat\n\n',stop.signal);
   }
  }catch(error){
   if(!reply.sent)throw error;
   // Headers are already committed. Report no false normal success or private
   // error payload: an abrupt disconnect forces authoritative client readback.
   if(!stop.signal.aborted){console.error(JSON.stringify({requestId:req.id,code:classify(error)}));if(!raw.destroyed)raw.destroy();}
  }finally{
   if(deadline!==undefined)clearTimeout(deadline);
   stop.abort();raw.off('close',disconnected);req.raw.off('aborted',disconnected);
   if(admitted!==null){
    await finish(raw);
    total--;const current=active.get(admitted)??1;if(current<=1)active.delete(admitted);else active.set(admitted,current-1);
   }
  }
 });
}
