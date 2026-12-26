import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import type {FastifyRequest} from 'fastify';
import {PgDialect} from 'drizzle-orm/pg-core';
import type {SQL} from 'drizzle-orm';
import * as C from '@imbalance/contracts';
import type {z} from 'zod';
import {registerM07Stream} from '../src/http/m07-stream.js';
import {Fault,classify,describe} from '../src/http/errors.js';
import type {Query} from '../src/infrastructure/database.js';
import {WorkspaceSseParser,WorkspaceCursor,readWorkspaceEvents,runWorkspaceEvents} from '../../frontend/src/m07-stream.js';
import type {WorkspaceFrame,WorkspaceSyncStatus} from '../../frontend/src/m07-stream.js';
import {RequestError} from '../../frontend/src/api.js';

type Event=z.infer<typeof C.M07Event>;
type Replay=z.infer<typeof C.M07Replay>;
const org=randomUUID(),emp=randomUUID(),outsider=randomUUID(),actorId=randomUUID(),initial=randomUUID();
const encoder=new TextEncoder();
const event=(employmentId=emp):Event=>({id:randomUUID(),employmentId,kind:'task',subjectId:randomUUID(),createdAt:'2026-12-26T12:00:00.000Z'});
const data=(e:Event)=>`event: update\nid: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`;
const reset=(r:Replay)=>`event: reset\ndata: ${JSON.stringify(r)}\n\n`;
const empty=(cursor:string|null):Replay=>({employmentId:emp,events:[],nextCursor:cursor,resyncRequired:false,hasMore:false});
const resetTo=(cursor:string|null):Replay=>({...empty(cursor),resyncRequired:true});
const withEvents=(events:Event[]):Replay=>({employmentId:emp,events,nextCursor:events.at(-1)?.id??null,resyncRequired:false,hasMore:false});
const url=`/api/v1/organizations/${org}/employments/${emp}/events`;
const bearer={Authorization:'Bearer synthetic-m07-owner',Accept:'text/event-stream'};
const replyStream=(body:string)=>new Response(body,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});

await test('M07 parser assembles fragmented frames, CRLF, heartbeat and typed reset; no partial completion',()=>{
 const e=event(),r=resetTo(randomUUID()),text=': heartbeat\n\n'+data(e)+reset(r);
 const parser=new WorkspaceSseParser(emp),frames:WorkspaceFrame[]=[];
 for(const byte of encoder.encode(text.replaceAll('\n','\r\n')))frames.push(...parser.push(Uint8Array.of(byte)));
 frames.push(...parser.finish());assert.deepEqual(frames,[{kind:'heartbeat'},{kind:'update',event:e},{kind:'reset',replay:r}]);
 const partial=new WorkspaceSseParser(emp);assert.deepEqual(partial.push(encoder.encode(data(e).slice(0,-1))),[]);assert.throws(()=>partial.finish());
});
await test('M07 parser rejects foreign scope, malformed ids, unknown/duplicate fields, non-reset and ambiguous JSON',()=>{
 const e=event();
 const cases=[data(event(outsider)),data(e).replace(`id: ${e.id}`,'id: nonsense'),data(e).replace(`id: ${e.id}`,`id: ${randomUUID()}`),data(e).replace('event: update','event: surprise'),
 data(e).replace('event: update','event: update\nevent: update'),data(e).replace('data: ','retry: 10\ndata: '),
 data(e).replace('data: {','data: {"secret":"not-a-field",'),
 data(e).replace('data: {',`data: {"employment\\u0049d":"${outsider}",`),
 reset(empty(randomUUID())),reset({...resetTo(randomUUID()),employmentId:outsider}),': heartbeat\nevent: update\n\n',data(e).replace('data: {','data: \u0000{')];
 for(const value of cases){const parser=new WorkspaceSseParser(emp);assert.throws(()=>parser.push(encoder.encode(value)),value.slice(0,70));}
 const malformedUtf8=new WorkspaceSseParser(emp);assert.throws(()=>malformedUtf8.push(Uint8Array.of(0xc0,0xaf)));
 const oversized=new WorkspaceSseParser(emp);assert.throws(()=>oversized.push(encoder.encode('data: '+'x'.repeat(4096))));
 assert.throws(()=>new WorkspaceSseParser(emp).push(new Uint8Array(131073)));
});
await test('M07 staged checkpoint advances only after readback; duplicate ids cannot rewind',()=>{
 const e=event(),second=event(),cursor=new WorkspaceCursor(initial);
 assert.equal(cursor.stage(e),true);assert.equal(cursor.value,initial);assert.equal(cursor.stage(e),false);
 assert.equal(cursor.stage(second),true);assert.equal(cursor.value,initial);cursor.commit();assert.equal(cursor.value,second.id);
 assert.equal(cursor.stage(e),false);assert.equal(cursor.stage(second),false);cursor.commit();assert.equal(cursor.value,second.id);
});
await test('M07 abort cancels a blocked reader and emits no later scope frames',async()=>{
 const stop=new AbortController();let cancelled=false,calls=0;
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(encoder.encode(data(event())));},cancel(){cancelled=true;}});
 const result=await readWorkspaceEvents(body,emp,stop.signal,async()=>{calls++;stop.abort();return true;});
 assert.equal(result,'aborted');assert.equal(calls,1);assert.equal(cancelled,true);
});
await test('M07 client coalesces 100 replay events, reads back before checkpoint and reconnects with header only',async()=>{
 const events=Array.from({length:100},()=>event()),final=events.at(-1);assert.ok(final);
 const stop=new AbortController(),stati:WorkspaceSyncStatus[]=[],sent:Headers[]=[];let refreshes=0;
 const fetcher:typeof fetch=async(input,init)=>{
  assert.equal(input,url);assert.equal(String(input).includes('synthetic-m07-owner'),false);assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');
  sent.push(new Headers(init?.headers));assert.equal(sent.at(-1)?.get('authorization'),bearer.Authorization);
  return sent.length===1?replyStream(events.map(data).join('')+data(final)):new Response(null,{status:403});
 };
 await runWorkspaceEvents({token:'synthetic-m07-owner',orgId:org,employmentId:emp,signal:stop.signal,fetcher,refresh:async()=>{refreshes++;return refreshes===1?initial:final.id;},onStatus:s=>stati.push(s)});
 assert.equal(refreshes,2);assert.equal(sent.length,2);assert.equal(sent[0]?.get('last-event-id'),initial);assert.equal(sent[1]?.get('last-event-id'),final.id);assert.equal(stati.at(-1),'denied');assert.ok(stati.includes('degraded'));
});
await test('M07 reconnect refresh rejection never sends a checkpoint until reconciled',async()=>{
 const e=event();let refreshes=0,connections=0;
 const fetcher:typeof fetch=async(_input,init)=>{
  connections++;assert.equal(refreshes,connections===1?1:3);
  assert.equal(new Headers(init?.headers).get('last-event-id'),connections===1?initial:e.id);
  return connections===1?replyStream(data(e)):new Response(null,{status:404});
 };
 await runWorkspaceEvents({token:'synthetic-m07-owner',orgId:org,employmentId:emp,signal:new AbortController().signal,fetcher,refresh:async()=>{
  refreshes++;if(refreshes===2)throw new RequestError('Unavailable','UNAVAILABLE',503);return refreshes===1?initial:e.id;
 },onStatus:()=>{}});
 assert.equal(connections,2);assert.equal(refreshes,3);
});
await test('M07 reset uses authoritative cursor instead of reset hint, and denied readback never starts a stream',async()=>{
 const authoritative=randomUUID(),hint=randomUUID();let refreshes=0,connections=0,last:WorkspaceSyncStatus='idle';
 const fetcher:typeof fetch=async(_input,init)=>{
  connections++;assert.equal(new Headers(init?.headers).get('last-event-id'),connections===1?initial:authoritative);
  return connections===1?replyStream(reset(resetTo(hint))):new Response(null,{status:401});
 };
 await runWorkspaceEvents({token:'synthetic-m07-owner',orgId:org,employmentId:emp,signal:new AbortController().signal,fetcher,refresh:async()=>++refreshes===1?initial:authoritative,onStatus:s=>{last=s;}});
 assert.equal(refreshes,2);assert.equal(connections,2);assert.equal(last,'denied');
 await runWorkspaceEvents({token:'synthetic-m07-owner',orgId:org,employmentId:emp,signal:new AbortController().signal,fetcher,refresh:async()=>{throw new RequestError('Not found','NOT_FOUND',404);},onStatus:s=>{last=s;}});
 assert.equal(connections,2);assert.equal(last,'denied');
});

// HTTP transport tests use the real Fastify listener, Node fetch and parser;
// the injected actor/DB replay are deterministic boundary fixtures. Real PG
// authorization/replay and actual browser workflows are verified separately.
async function httpFixture(replay:(cursor:string|null,read:number)=>unknown){
 const app=Fastify({logger:false,connectionTimeout:15000});let authorised=true,reads=0;
 const dialect=new PgDialect();
 const params:(string|null)[]=[];
 async function actor<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>):Promise<T>{
  if(req.headers.authorization!==bearer.Authorization)throw new Fault('UNAUTHENTICATED');
  if(!authorised)throw new Fault('NOT_FOUND');
  const query:Query=async (statement:SQL)=>{
   const values=dialect.sqlToQuery(statement).params;
   if(values[0]!==org||values[1]!==emp)throw new Fault('NOT_FOUND');
   const cursor=values[2];if(cursor!==null&&typeof cursor!=='string')throw new Fault('INVALID_INPUT');
   params.push(cursor);reads++;
   return [{result:replay(cursor,reads)}];
  };
  return work(query,actorId);
 }
 app.setErrorHandler((err,req,reply)=>{const result=describe(classify(err),req.id);return reply.status(result.status).send(result.body);});
 registerM07Stream(app,actor);const base=await app.listen({host:'127.0.0.1',port:0});
 return {app,base,params,get reads(){return reads;},revoke:()=>{authorised=false;}};
}
await test('M07 HTTP refuses unauthenticated, foreign scope, malformed cursor and query credentials before stream headers',async()=>{
 const h=await httpFixture(cursor=>empty(cursor));
 try{
  for(const [path,headers,status] of [[url,{},401],[url.replace(emp,outsider),bearer,404],[url,{...bearer,'Last-Event-ID':'not-a-uuid'},400],[url+'?token=secret',bearer,400]] as const){
   const response=await fetch(h.base+path,{headers});assert.equal(response.status,status);assert.doesNotMatch(response.headers.get('content-type')??'',/text\/event-stream/);await response.text();
  }
  assert.equal(h.reads,0);
 }finally{await h.app.close();}
});
await test('M07 actual SSE polls authorized replay with last emitted cursor and sends bounded metadata only',async()=>{
 const one=event(),two=event();const h=await httpFixture(cursor=>cursor===initial?withEvents([one]):cursor===one.id?withEvents([two]):empty(cursor));const stop=new AbortController();
 try{
  const response=await fetch(h.base+url,{headers:{...bearer,'Last-Event-ID':initial},signal:stop.signal});assert.equal(response.status,200);assert.match(response.headers.get('cache-control')??'',/no-store/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.ok(response.body);
  const updates:Event[]=[];
  await readWorkspaceEvents(response.body,emp,stop.signal,async frame=>{if(frame.kind==='update')updates.push(frame.event);return updates.length<2;});
  assert.deepEqual(updates,[one,two]);assert.deepEqual(h.params,[initial,one.id]);
 }finally{stop.abort();await h.app.close();}
});
await test('M07 actual SSE reset has no forged event id; invalid replay and cursor movements fail before headers',async()=>{
 const hint=randomUUID(),h=await httpFixture(()=>resetTo(hint));
 try{
  const response=await fetch(h.base+url,{headers:{...bearer,'Last-Event-ID':initial}});assert.equal(response.status,200);const text=await response.text();assert.match(text,/event: reset\n/);assert.doesNotMatch(text,/\nid:/);
  assert.deepEqual(new WorkspaceSseParser(emp).push(encoder.encode(text)),[{kind:'heartbeat'},{kind:'reset',replay:resetTo(hint)}]);
 }finally{await h.app.close();}
 const wrong=await httpFixture(()=>({...empty(hint),employmentId:outsider}));
 try{const response=await fetch(wrong.base+url,{headers:bearer});assert.equal(response.status,500);assert.equal((await response.json()).error.code,'INTERNAL');}finally{await wrong.app.close();}
 const leap=await httpFixture(()=>empty(hint));
 try{const response=await fetch(leap.base+url,{headers:{...bearer,'Last-Event-ID':initial}});assert.equal(response.status,500);await response.text();}finally{await leap.app.close();}
});
await test('M07 actual SSE authorization loss terminates transport and subsequent readback is denied',async()=>{
 const first=event(),h=await httpFixture(cursor=>cursor===null?withEvents([first]):empty(cursor));const stop=new AbortController();let updates=0;
 try{
  const response=await fetch(h.base+url,{headers:bearer,signal:stop.signal});assert.ok(response.body);
  await assert.rejects(readWorkspaceEvents(response.body,emp,stop.signal,async frame=>{if(frame.kind==='update'){updates++;h.revoke();}return true;}));
  assert.equal(updates,1);const denied=await fetch(h.base+url,{headers:bearer});assert.equal(denied.status,404);await denied.text();
 }finally{stop.abort();await h.app.close();}
});
await test('M07 actual SSE caps per-actor streams and releases a bounded lease after close',async()=>{
 let closing=false;const firstId=randomUUID(),secondId=randomUUID(),h=await httpFixture(cursor=>closing&&cursor===firstId?resetTo(cursor):empty(cursor));
 const stop=new AbortController();
 try{
  const first=await fetch(h.base+url,{headers:{...bearer,'Last-Event-ID':firstId},signal:stop.signal});
  const second=await fetch(h.base+url,{headers:{...bearer,'Last-Event-ID':secondId},signal:stop.signal});assert.equal(first.status,200);assert.equal(second.status,200);
  const overflow=await fetch(h.base+url,{headers:bearer});assert.equal(overflow.status,503);assert.equal(overflow.headers.get('retry-after'),'2');await overflow.text();
  closing=true;assert.match(await first.text(),/event: reset/);
  const replacement=await fetch(h.base+url,{headers:{...bearer,'Last-Event-ID':firstId},signal:stop.signal});assert.equal(replacement.status,200);assert.match(await replacement.text(),/event: reset/);
 }finally{stop.abort();await h.app.close();}
});
