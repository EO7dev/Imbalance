import {useCallback,useEffect,useRef,useState} from 'react';
import {Id,M07Event,M07Replay} from '@imbalance/contracts';
import type {z} from 'zod';
import {RequestError} from './api.js';

type Event=z.infer<typeof M07Event>;
type Reset=z.infer<typeof M07Replay>;
export type WorkspaceFrame={kind:'heartbeat'}|{kind:'update';event:Event}|{kind:'reset';replay:Reset};
export type WorkspaceSyncStatus='idle'|'connecting'|'connected'|'reconnecting'|'offline'|'denied'|'degraded';
const MAX_FRAME_BYTES=4096,MAX_CHUNK_BYTES=131072,MAX_SEEN=2048,REFRESH_INTERVAL=3500;
class ProtocolError extends Error{constructor(){super('Invalid or interrupted workspace event stream');}}
class DeniedError extends Error{constructor(){super('Workspace access unavailable');}}
function canonicalId(value:unknown){const id=Id.safeParse(value);if(!id.success)throw new ProtocolError();return id.data.toLowerCase();}
function validatedCursor(value:unknown){return value===null?null:canonicalId(value);}
const encoder=new TextEncoder();
// JSON.parse alone accepts repeated object keys, silently retaining the last.
// On this strict, byte-bounded protocol, ambiguous objects never advance a
// cursor. Tokenize only after the syntax parser succeeds.
function uniqueJsonKeys(raw:string):boolean{
 const frames:(Set<string>|null)[]=[];
 for(const token of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g)){
  const value=token[0];
  if(value==='{')frames.push(new Set<string>());
  else if(value==='[')frames.push(null);
  else if(value==='}'||value===']')frames.pop();
  else if(value.startsWith('"')&&/^\s*:/.test(raw.slice((token.index??0)+value.length))){
   const key:unknown=JSON.parse(value),frame=frames.at(-1);
   if(typeof key!=='string'||!frame||frame.has(key))return false;
   frame.add(key);
  }
 }
 return frames.length===0;
}
/** Strict, bounded protocol subset emitted by the M07 server. No arbitrary
 * event types, partial JSON, unvalidated ids or raw text enter a UI callback. */
export class WorkspaceSseParser{
 private readonly decoder=new TextDecoder('utf-8',{fatal:true});
 private pending='';private bytes=0;private name:string|null=null;private id:string|null=null;private data:string|null=null;private heartbeat=false;
 private readonly employmentId:string;
 constructor(employmentId:string){this.employmentId=canonicalId(employmentId);}
 push(chunk:Uint8Array):WorkspaceFrame[]{if(chunk.byteLength>MAX_CHUNK_BYTES)throw new ProtocolError();return this.consume(this.decoder.decode(chunk,{stream:true}));}
 finish():WorkspaceFrame[]{const frames=this.consume(this.decoder.decode());if(this.pending.length!==0||this.bytes!==0)throw new ProtocolError();return frames;}
 private consume(text:string){
  const frames:WorkspaceFrame[]=[];this.pending+=text;let at=0;
  for(;;){const end=this.pending.indexOf('\n',at);if(end<0)break;const raw=this.pending.slice(at,end);at=end+1;
   this.bytes+=encoder.encode(raw).length+1;if(this.bytes>MAX_FRAME_BYTES)throw new ProtocolError();
   const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
   if(line.includes('\r')||line.includes('\u0000'))throw new ProtocolError();
   if(line===''){
    const frame=this.complete();if(frame)frames.push(frame);this.bytes=0;continue;
   }
   if(line===': heartbeat'){if(this.name!==null||this.id!==null||this.data!==null||this.heartbeat)throw new ProtocolError();this.heartbeat=true;continue;}
   if(this.heartbeat)throw new ProtocolError();
   if(line.startsWith('event: ')){if(this.name!==null)throw new ProtocolError();this.name=line.slice(7);}
   else if(line.startsWith('id: ')){if(this.id!==null)throw new ProtocolError();this.id=canonicalId(line.slice(4));}
   else if(line.startsWith('data: ')){if(this.data!==null)throw new ProtocolError();this.data=line.slice(6);}
   else throw new ProtocolError();
  }
  this.pending=this.pending.slice(at);
  if(this.bytes+encoder.encode(this.pending).length>MAX_FRAME_BYTES)throw new ProtocolError();
  return frames;
 }
 private complete():WorkspaceFrame|null{
  if(this.heartbeat){this.heartbeat=false;return {kind:'heartbeat'};}
  if(this.name===null&&this.id===null&&this.data===null)return null;
  if(this.data===null)throw new ProtocolError();
  let value:unknown;try{value=JSON.parse(this.data);if(!uniqueJsonKeys(this.data))throw new ProtocolError();}catch{throw new ProtocolError();}
  let frame:WorkspaceFrame;
  if(this.name==='update'&&this.id!==null){const event=M07Event.safeParse(value);if(!event.success||event.data.employmentId!==this.employmentId||event.data.id!==this.id)throw new ProtocolError();frame={kind:'update',event:event.data};}
  else if(this.name==='reset'&&this.id===null){const replay=M07Replay.safeParse(value);if(!replay.success||replay.data.employmentId!==this.employmentId||!replay.data.resyncRequired)throw new ProtocolError();frame={kind:'reset',replay:replay.data};}
  else throw new ProtocolError();
  this.name=null;this.id=null;this.data=null;return frame;
 }
}
/** Opaque cursor state lives only in this active scoped synchronization loop.
 * Retained ids exceed the server journal retention; duplicates never rewind it. */
export class WorkspaceCursor{
 private cursor:string|null;private readonly seen=new Set<string>();private readonly pending=new Set<string>();
 constructor(initial:string|null){this.cursor=validatedCursor(initial);if(this.cursor!==null)this.seen.add(this.cursor);}
 get value(){return this.cursor;}
 stage(event:Event){
  const id=canonicalId(event.id);if(this.seen.has(id)||this.pending.has(id))return false;
  if(this.pending.size>=MAX_SEEN)throw new ProtocolError();
  this.pending.add(id);return true;
 }
 // The latest event is a replay checkpoint only after authoritative readback
 // succeeds. A failed refresh leaves every staged id replayable.
 commit(){for(const id of this.pending){this.seen.add(id);this.cursor=id;if(this.seen.size>MAX_SEEN){const first=this.seen.values().next();if(!first.done)this.seen.delete(first.value);}}this.pending.clear();}
}
export async function readWorkspaceEvents(body:ReadableStream<Uint8Array>,employmentId:string,signal:AbortSignal,onFrame:(frame:WorkspaceFrame)=>Promise<boolean>){
 const reader=body.getReader(),parser=new WorkspaceSseParser(employmentId);let ended=false;
 // Explicitly cancel even a non-fetch test/readable stream when its scope is
 // revoked. A cancellation failure is surfaced as a bounded diagnostic only.
 const cancel=()=>{void reader.cancel().catch(()=>console.warn('Workspace event reader cancellation failed.'));};
 signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 try{
  while(!signal.aborted){
   const part=await reader.read();if(signal.aborted)return 'aborted' as const;
   const frames=part.done?parser.finish():parser.push(part.value);
   for(const frame of frames){if(signal.aborted)return 'aborted' as const;if(!await onFrame(frame))return 'resync' as const;}
   if(part.done){ended=true;return 'eof' as const;}
  }
  return 'aborted' as const;
 }finally{
  signal.removeEventListener('abort',cancel);
  if(!ended){try{await reader.cancel();}catch{console.warn('Workspace event reader cleanup failed.');}}
  reader.releaseLock();
 }
}
function wait(ms:number,signal:AbortSignal){return new Promise<void>(resolve=>{
 const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,ms);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();
});}
function denied(error:unknown){return error instanceof DeniedError||error instanceof RequestError&&[401,403,404].includes(error.status);}
type Refresh=(signal:AbortSignal)=>Promise<string|null>;
type RunnerOptions={token:string;orgId:string;employmentId:string;signal:AbortSignal;refresh:Refresh;onStatus:(status:WorkspaceSyncStatus)=>void;fetcher?:typeof fetch};
/** Revalidate authoritative data on every reconnect. Replay is an invalidation
 * hint, never evidence of a task outcome; reset cursors are established only
 * through a fresh snapshot. No local storage, EventSource URL credentials or
 * persisted bearer token. Stop after bounded consecutive failed connections. */
export async function runWorkspaceEvents({token,orgId,employmentId,signal,refresh,onStatus,fetcher=fetch}:RunnerOptions){
 const org=canonicalId(orgId),emp=canonicalId(employmentId),path=`/api/v1/organizations/${org}/employments/${emp}/events`;
 let cursor:WorkspaceCursor|null=null,failures=0,first=true,lastRefresh=0;
 const status=(s:WorkspaceSyncStatus)=>{if(!signal.aborted)onStatus(s);};
 const readback=async(readSignal:AbortSignal)=>{const bounded=AbortSignal.any([readSignal,AbortSignal.timeout(20_000)]);const value=validatedCursor(await refresh(bounded));if(bounded.aborted)throw new ProtocolError();cursor?.commit();lastRefresh=performance.now();return value;};
 while(!signal.aborted&&failures<5){
  status(first?'connecting':'reconnecting');first=false;
  try{
   const snapshot=await readback(signal);if(cursor===null)cursor=new WorkspaceCursor(snapshot);
   if(signal.aborted)return;
   const headers:Record<string,string>={Authorization:`Bearer ${token}`,Accept:'text/event-stream'};
   if(cursor.value!==null)headers['Last-Event-ID']=cursor.value;
   const started=performance.now(),readSignal=AbortSignal.any([signal,AbortSignal.timeout(22_000)]);
   const response=await fetcher(path,{method:'GET',headers,signal:readSignal,cache:'no-store',credentials:'omit',redirect:'error'});
   const content=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
   if(!response.ok||content!=='text/event-stream'||response.body===null){
    try{await response.body?.cancel();}catch{console.warn('Workspace event response cleanup failed.');}
    if([401,403,404].includes(response.status))throw new DeniedError();
    throw new ProtocolError();
   }
   if(signal.aborted)return;
   status('connected');let dirty=false,updates=0;
   const activeCursor=cursor;
   const result=await readWorkspaceEvents(response.body,emp,readSignal,async frame=>{
    if(frame.kind==='reset')return false;
    if(frame.kind==='update'){updates++;if(activeCursor.stage(frame.event))dirty=true;}
    // Coalesce multiple live events into a bounded authoritative read. A
    // heartbeat flushes a dirty projection even when no further events arrive.
    if(dirty&&performance.now()-lastRefresh>=REFRESH_INTERVAL){await readback(readSignal);dirty=false;}
    return true;
   });
   if(signal.aborted)return;
   if(result==='resync'){
    cursor=null;failures++;status('reconnecting');
   }else if(result==='aborted'||performance.now()-started<2000&&updates<200){throw new ProtocolError();}
   else {failures=0;status('reconnecting');}
   if(failures>=5){status('degraded');return;}
   await wait(failures===0?750:Math.min(12_000,1000*2**(failures-1)),signal);
  }catch(error){
   if(signal.aborted)return;
   if(denied(error)){status('denied');return;}
   failures++;status('degraded');if(failures>=5)return;
   await wait(Math.min(12_000,1000*2**(failures-1)),signal);
  }
 }
}
export function useWorkspaceEvents({token,orgId,employmentId,enabled,refresh}:{token:string;orgId:string;employmentId:string;enabled:boolean;refresh:Refresh}){
 const scope=`${orgId}:${employmentId}`;
 const [state,setState]=useState<{scope:string;status:WorkspaceSyncStatus}>({scope,status:'idle'});
 const [epoch,setEpoch]=useState(0),refreshRef=useRef(refresh);refreshRef.current=refresh;
 const reconnect=useCallback(()=>setEpoch(n=>n+1),[]);
 useEffect(()=>{
  const stop=new AbortController();
  if(!enabled){setState({scope,status:'idle'});return ()=>stop.abort();}
  const online=()=>reconnect();const offline=()=>{stop.abort();setState({scope,status:'offline'});};
  window.addEventListener('online',online);window.addEventListener('offline',offline);
  if(!navigator.onLine)offline();
  else void runWorkspaceEvents({token,orgId,employmentId,signal:stop.signal,refresh:s=>refreshRef.current(s),onStatus:status=>{if(!stop.signal.aborted)setState({scope,status});}}).catch(()=>{if(!stop.signal.aborted)setState({scope,status:'degraded'});});
  return ()=>{stop.abort();window.removeEventListener('online',online);window.removeEventListener('offline',offline);};
 },[token,orgId,employmentId,enabled,scope,epoch,reconnect]);
 return {status:enabled&&state.scope===scope?state.status:'idle',reconnect};
}
