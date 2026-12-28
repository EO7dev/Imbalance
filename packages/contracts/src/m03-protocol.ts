import {z} from 'zod';
import {Id} from './base.js';
import {ToolId} from './m02.js';
import {ArtifactCheckpointFormat} from './m03-artifact.js';
import {M05Retrieve,M05LessonProposal,M05PortableTechnique,M05PortableContext} from './m05.js';
import type {M05RetrievalResult} from './m05.js';

/** M03 sandbox wire contract revision 1. The host derives scope from the
 * transport and durable lease, never from these frames. */
export const M03ProtocolVersion=1;
export const M03_MAX_FRAME_BYTES=65536;
export const M03_MAX_REQUESTS=512;
const size=(s:string)=>new TextEncoder().encode(s).byteLength;
const text=(n:number)=>z.string().min(1).max(n).refine(s=>size(s)<=n&&!/[\p{Cs}]/u.test(s),'Invalid bounded text');
const Key=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/).refine(x=>!x.includes('..')&&!['__proto__','prototype','constructor'].includes(x));
const Revision=z.number().int().min(0).max(2147483646);
const RequestId=z.number().int().min(1).max(M03_MAX_REQUESTS);
const Timestamp=z.iso.datetime({offset:true});
export type M03Json=null|boolean|string|number|M03Json[]|{[key:string]:M03Json};

/** Validate before recursive processing; reject prototypes, cycles, deep or
 * large trees, unsafe keys and non-finite/unsafe-number values. */
export function isM03Json(value:unknown):value is M03Json {
 return boundedJson(value,32768,12,2048);
}
function boundedJson(value:unknown,maxBytes:number,maxDepth:number,maxNodes:number):boolean {
 const stack:{v:unknown,d:number}[]=[{v:value,d:0}],seen=new WeakSet<object>();
 let nodes=0,bytes=0;
 while(stack.length){
  const item=stack.pop();
  if(!item)return false;
  const {v,d}=item;
  if(++nodes>maxNodes||d>maxDepth)return false;
  if(v===null||typeof v==='boolean')continue;
  if(typeof v==='string'){bytes+=size(v);if(bytes>maxBytes||/[\p{Cs}]/u.test(v))return false;continue;}
  if(typeof v==='number'){if(!Number.isFinite(v)||Math.abs(v)>Number.MAX_SAFE_INTEGER)return false;continue}
  if(typeof v!=='object'||v===null||seen.has(v))return false;
  seen.add(v);
  if(Array.isArray(v)){
   if(v.length>512||Object.keys(v).length!==v.length)return false;
   for(let i=0;i<v.length;i++){const descriptor=Object.getOwnPropertyDescriptor(v,String(i));if(!descriptor||!('value' in descriptor))return false;stack.push({v:descriptor.value,d:d+1});}
   continue;
  }
  const proto=Object.getPrototypeOf(v);
  if(proto!==Object.prototype&&proto!==null)return false;
  const keys=Reflect.ownKeys(v);
  if(keys.length>256)return false;
  for(const k of keys){
   if(typeof k!=='string'||k.length<1||size(k)>128||/[\p{Cc}\p{Cs}]/u.test(k)||['__proto__','prototype','constructor'].includes(k))return false;
   const descriptor=Object.getOwnPropertyDescriptor(v,k);
   if(!descriptor||!descriptor.enumerable||!('value' in descriptor))return false;
   bytes+=size(k);if(bytes>maxBytes)return false;
   stack.push({v:descriptor.value,d:d+1});
  }
 }
 // Count serialized bytes, including escaping, separators and numbers.
 return size(JSON.stringify(value))<=maxBytes;
}
export const M03Json=z.custom<M03Json>(isM03Json,'Invalid bounded JSON');
const eventBase={eventId:Id,taskId:Id};
export const M03AssignmentEvent=z.strictObject({...eventBase,kind:z.literal('assignment'),objective:text(4096),acceptanceCriteria:z.array(text(1024)).min(1).max(16),payload:M03Json});
export const M03MessageEvent=z.strictObject({...eventBase,kind:z.literal('message'),message:text(8192)});
export const M03ScheduledEvent=z.strictObject({...eventBase,kind:z.literal('scheduled'),scheduleId:Id,occurrenceAt:Timestamp,payload:M03Json});
export const M03Event=z.discriminatedUnion('kind',[M03AssignmentEvent,M03MessageEvent,M03ScheduledEvent]);
export const M03Invocation=z.strictObject({v:z.literal(1),type:z.literal('event'),event:M03Event,checkpointFormat:ArtifactCheckpointFormat,deadlineAt:Timestamp});
const ReqBase={v:z.literal(1),type:z.literal('request'),requestId:RequestId};
export const M03CheckpointRead=z.strictObject({key:ArtifactCheckpointFormat});
export const M03CheckpointWrite=z.strictObject({key:ArtifactCheckpointFormat,expectedRevision:Revision,value:M03Json});
export const M03Checkpoint=z.strictObject({revision:Revision,value:M03Json}).refine(x=>x.revision!==0||x.value===null);
export const M03ToolRequest=z.strictObject({tool:ToolId,arguments:M03Json});
export const M03ModelRequest=z.strictObject({messages:z.array(z.strictObject({role:z.enum(['system','user','assistant']),content:text(8192)})).min(1).max(16),maxOutputTokens:z.number().int().min(1).max(8192)});
export const M03ModelResult=z.strictObject({text:z.string().max(32768).refine(s=>size(s)<=32768&&!/[\p{Cs}]/u.test(s)),toolProposals:z.array(M03ToolRequest).max(8)});
export const M03Progress=z.strictObject({message:text(1024)});
export const M03Deliverable=z.strictObject({name:Key,mediaType:z.enum(['text/plain','application/json']),content:M03Json}).refine(x=>x.mediaType!=='text/plain'||typeof x.content==='string');
export const M03Receipt=z.strictObject({id:Id});
export const M03Request=z.discriminatedUnion('op',[
 z.strictObject({...ReqBase,op:z.literal('checkpoint.get'),input:M03CheckpointRead}),
 z.strictObject({...ReqBase,op:z.literal('checkpoint.put'),input:M03CheckpointWrite}),
 z.strictObject({...ReqBase,op:z.literal('tool.request'),input:M03ToolRequest}),
 z.strictObject({...ReqBase,op:z.literal('tool.discover'),input:z.strictObject({})}),
 z.strictObject({...ReqBase,op:z.literal('model.request'),input:M03ModelRequest}),
 z.strictObject({...ReqBase,op:z.literal('progress.report'),input:M03Progress}),
 z.strictObject({...ReqBase,op:z.literal('deliverable.submit'),input:M03Deliverable}),
 // Additive v1 learning operations carry no employer, agent, run or snapshot selector.
 z.strictObject({...ReqBase,op:z.literal('experience.retrieve'),input:M05Retrieve}),
 z.strictObject({...ReqBase,op:z.literal('experience.propose'),input:M05LessonProposal})
]);
export const M03RuntimeError=z.enum(['DENIED','INVALID_INPUT','STALE','UNAVAILABLE','BUDGET_EXHAUSTED','APPROVAL_REQUIRED','CANCELLED','UNKNOWN_OUTCOME','DEADLINE_EXCEEDED','CORRUPT_CHECKPOINT','PROTOCOL_ERROR','HANDLER_FAILED']);
const responseBase={v:z.literal(1),type:z.literal('response'),requestId:RequestId};
export const M03Response=z.discriminatedUnion('ok',[
 z.strictObject({...responseBase,ok:z.literal(true),result:M03Json}),
 z.strictObject({...responseBase,ok:z.literal(false),error:M03RuntimeError})
]);
export const M03Terminal=z.discriminatedUnion('status',[
 z.strictObject({v:z.literal(1),type:z.literal('terminal'),status:z.literal('completed')}),
 z.strictObject({v:z.literal(1),type:z.literal('terminal'),status:z.literal('failed'),error:M03RuntimeError})
]);
export const M03HostFrame=z.union([M03Invocation,M03Response]);
export const M03AgentFrame=z.union([M03Request,M03Terminal]);
export type M03Event=z.infer<typeof M03Event>;
export type M03Invocation=z.infer<typeof M03Invocation>;
export type M03Request=z.infer<typeof M03Request>;
export type M03Response=z.infer<typeof M03Response>;
export type M03HostFrame=z.infer<typeof M03HostFrame>;
export type M03AgentFrame=z.infer<typeof M03AgentFrame>;
export type M03RuntimeError=z.infer<typeof M03RuntimeError>;
export type M03Checkpoint=z.infer<typeof M03Checkpoint>;
export type M03CheckpointWrite=z.infer<typeof M03CheckpointWrite>;
export type M03ToolRequest=z.infer<typeof M03ToolRequest>;
export type M03ModelRequest=z.infer<typeof M03ModelRequest>;
export type M03ModelResult=z.infer<typeof M03ModelResult>;
export type M03Deliverable=z.infer<typeof M03Deliverable>;
export type M03Receipt=z.infer<typeof M03Receipt>;
/** Frames are compact JSON.stringify UTF-8, without delimiters. Reject
 * duplicate names, noncanonical representations and newline injection. */
export function parseM03Frame<T>(schema:z.ZodType<T>,raw:string):T {
 if(size(raw)>M03_MAX_FRAME_BYTES||raw.includes('\n')||raw.includes('\r'))throw new Error('M03_INVALID_FRAME');
 const value:unknown=JSON.parse(raw);
 if(!boundedJson(value,M03_MAX_FRAME_BYTES,16,4096)||JSON.stringify(value)!==raw)throw new Error('M03_INVALID_FRAME');
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new Error('M03_INVALID_FRAME');
 return parsed.data;
}
export function encodeM03Frame<T>(schema:z.ZodType<T>,frame:unknown):string {
 const value=schema.parse(frame);
 const raw=JSON.stringify(value);
 if(size(raw)>M03_MAX_FRAME_BYTES)throw new Error('M03_INVALID_FRAME');
 return raw+'\n';
}

/** Verify a schema-parsed M05 result against its request before delivery or
 * consumption. bytesUsed includes the entire serialized result, not merely
 * its text. This cannot establish tenant authority: the fenced DB must do so. */
export function m05RetrievalMatchesRequest(input:M05Retrieve,result:M05RetrievalResult):boolean {
 if(result.items.length>input.limit||result.bytesUsed>input.byteBudget||result.bytesUsed!==size(JSON.stringify(result)))return false;
 const ids=new Set<string>(),digests=new Set<string>();
 for(const item of result.items){
  if(item.sourceEmployment!==undefined&&input.includeSecretaryMemory!==true)return false;
  if(ids.has(item.id)||digests.has(item.digest))return false;
  ids.add(item.id);digests.add(item.digest);
  if(item.scope==='professional'){
   // Only finite, generalized techniques travel across employers.
   if(result.snapshotId===null||item.kind!=='procedure'||item.confidence!==null||item.expiresAt!==null
      ||!M05PortableTechnique.safeParse(item.text).success||item.tags.length>1
      ||item.tags.some(tag=>tag==='general'||!M05PortableContext.safeParse(tag).success||tag!==input.context))return false;
  }else if(item.kind==='procedure'){
   if(item.scope!=='employment'||item.confidence===null||item.tags.some(tag=>tag!==input.context&&!input.tags.includes(tag)))return false;
  }else if(item.confidence!==null)return false;
 }
 return true;
}
