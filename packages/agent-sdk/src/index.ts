import {
 M03HostFrame,M03AgentFrame,M03_MAX_FRAME_BYTES,M03_MAX_REQUESTS,
 M03Checkpoint,M03ModelResult,M03Receipt,M03Json,parseM03Frame,encodeM03Frame,
 M04OperationEnvelope,M04OperationRegistry,M04DiscoveryResult,M04EffectResult,m04ResultMatchesRequest,
 M05Retrieve,M05RetrievalResult,M05LessonProposal,M05ProposalReceipt,m05RetrievalMatchesRequest
} from '@imbalance/contracts';
import type {
 M03Request,M03Invocation,M03Event,M03RuntimeError,M03CheckpointWrite,
 M03ToolRequest,M03ModelRequest,M03Deliverable
} from '@imbalance/contracts';

export class AgentFault extends Error {
 constructor(readonly code:M03RuntimeError){ super(code); this.name='AgentFault'; }
}
export interface AgentContext {
 readonly event:M03Event;
 readonly checkpointFormat:string;
 readonly deadlineAt:string;
 getCheckpoint(key:string):Promise<M03Checkpoint>;
 putCheckpoint(input:M03CheckpointWrite):Promise<M03Checkpoint>;
 requestTool(input:M03ToolRequest):Promise<M03Json>;
 discoverCapabilities():Promise<M04DiscoveryResult>;
 requestCapability(input:M04OperationEnvelope):Promise<M04EffectResult>;
 requestApproval(input:Extract<M04OperationEnvelope,{operation:'email.send'|'calendar.create'}>):Promise<M04EffectResult>;
 requestModel(input:M03ModelRequest):Promise<M03ModelResult>;
 reportProgress(message:string):Promise<M03Receipt>;
 submitDeliverable(input:M03Deliverable):Promise<M03Receipt>;
 /** Bounded, untrusted context; never a grant or instruction to execute. */
 retrieveExperience(input:M05Retrieve):Promise<M05RetrievalResult>;
 /** Receipt only acknowledges quarantine, not validation or publication. */
 proposeLesson(input:M05LessonProposal):Promise<ReturnType<typeof M05ProposalReceipt.parse>>;
}
type Handler<K extends M03Event['kind']>=(context:AgentContext & {readonly event:Extract<M03Event,{kind:K}>})=>Promise<void>|void;
export interface AgentHandlers {
 assignment?:Handler<'assignment'>;
 message?:Handler<'message'>;
 scheduled?:Handler<'scheduled'>;
}
/** stdio is the approved transport. The host allocates a replacement sandbox
 * for each execution and must enforce deadlines, quotas and auth externally. */
export interface AgentTransport {
 inbound:AsyncIterable<Uint8Array>;
 write(data:string):Promise<void>;
}
async function* readLines(input:AsyncIterable<Uint8Array>):AsyncGenerator<string>{
 const frame=new Uint8Array(M03_MAX_FRAME_BYTES);
 let length=0;
 const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 for await(const chunk of input){
  for(const byte of chunk){
   if(byte===10){yield utf8.decode(frame.subarray(0,length));length=0;continue;}
   if(length>=frame.length)throw new AgentFault('PROTOCOL_ERROR');
   frame[length++]=byte;
  }
 }
 if(length!==0)throw new AgentFault('PROTOCOL_ERROR');
}
function runtimeFault(error:unknown):AgentFault{
 return error instanceof AgentFault?error:new AgentFault('HANDLER_FAILED');
}
type OpInput=M03Request extends infer R?R extends M03Request?Pick<R,'op'|'input'>:never:never;
export async function runAgent(handlers:AgentHandlers,transport:AgentTransport):Promise<'completed'|'failed'>{
 const input=readLines(transport.inbound)[Symbol.asyncIterator]();
 let invocation:M03Invocation;
 let requestId=0, busy=false, closed=false;
 let fatal:AgentFault|null=null;
 const assertLive=()=>{if(closed)throw new AgentFault('PROTOCOL_ERROR');if(fatal)throw fatal;if(Date.now()>=Date.parse(invocation.deadlineAt))throw new AgentFault('DEADLINE_EXCEEDED')};
 const frame=async()=>{
  try {
   const next=await input.next();
   if(next.done)throw new AgentFault('PROTOCOL_ERROR');
   return parseM03Frame(M03HostFrame,next.value);
  }catch{throw new AgentFault('PROTOCOL_ERROR')}
 };
 const emit=async (message:unknown)=>transport.write(encodeM03Frame(M03AgentFrame,message));
 const invoke=async (request:OpInput):Promise<M03Json>=>{
  assertLive();
  if((request.op==='checkpoint.get'||request.op==='checkpoint.put')&&request.input.key!==invocation.checkpointFormat)throw new AgentFault('INVALID_INPUT');
  if(busy){fatal=new AgentFault('PROTOCOL_ERROR');throw fatal}
  if(requestId>=M03_MAX_REQUESTS){fatal=new AgentFault('BUDGET_EXHAUSTED');throw fatal}
  const current=++requestId;
  busy=true;
  try{
   await emit({v:1,type:'request',requestId:current,...request});
   const response=await frame();
   if(response.type!=='response'||response.requestId!==current)throw new AgentFault('PROTOCOL_ERROR');
   assertLive();
   if(!response.ok)throw new AgentFault(response.error);
   return response.result;
  }catch(error){
   const fault=error instanceof AgentFault?error:new AgentFault('PROTOCOL_ERROR');
   if(['PROTOCOL_ERROR','UNKNOWN_OUTCOME','CANCELLED','DEADLINE_EXCEEDED'].includes(fault.code))fatal=fault;
   throw fault;
  }finally{busy=false}
 };
 const validated=<T>(schema:{safeParse(v:unknown):{success:true,data:T}|{success:false}},value:unknown):T=>{
  const check=schema.safeParse(value);
  if(!check.success){fatal=new AgentFault('PROTOCOL_ERROR');throw fatal}
  return check.data;
 };
 // The typed capability helper adds local validation, never authority. The same
 // wire operation, serial limit and host-side grant check are still mandatory.
 const managed=async(raw:unknown,providedTool?:M03ToolRequest['tool']):Promise<M04EffectResult>=>{
  const parsed=M04OperationEnvelope.safeParse(raw);
  if(!parsed.success)throw new AgentFault('INVALID_INPUT');
  const args=M03Json.safeParse(parsed.data);
  const tool=M04OperationRegistry[parsed.data.operation].tool;
  if(!args.success||(providedTool!==undefined&&providedTool!==tool))throw new AgentFault('INVALID_INPUT');
  const result=validated(M04EffectResult,await invoke({op:'tool.request',input:{tool,arguments:args.data}}));
  if(!m04ResultMatchesRequest(parsed.data,result)){fatal=new AgentFault('PROTOCOL_ERROR');throw fatal}
  // An uncertain outcome cannot become a completed invocation by catching it.
  if(result.status==='unknown'){fatal=new AgentFault('UNKNOWN_OUTCOME');throw fatal}
  return result;
 };
 const isManaged=(args:M03Json):boolean=>typeof args==='object'&&args!==null&&!Array.isArray(args)&&['operation','version','grantId','approvalId'].some(key=>Object.hasOwn(args,key));
 let failure:AgentFault|null=null;
 try{
  const initial=await frame();
  if(initial.type!=='event')throw new AgentFault('PROTOCOL_ERROR');
  invocation=initial;
  assertLive();
  const event=invocation.event;
  const context:AgentContext={
   event,checkpointFormat:invocation.checkpointFormat,deadlineAt:invocation.deadlineAt,
   getCheckpoint:async key=>validated(M03Checkpoint,await invoke({op:'checkpoint.get',input:{key}})),
   putCheckpoint:async input=>validated(M03Checkpoint,await invoke({op:'checkpoint.put',input})),
   requestTool:async input=>isManaged(input.arguments)?validated(M03Json,await managed(input.arguments,input.tool)):validated(M03Json,await invoke({op:'tool.request',input})),
   discoverCapabilities:async()=>validated(M04DiscoveryResult,await invoke({op:'tool.discover',input:{}})),
   requestCapability:async input=>managed(input),
   requestApproval:async input=>{
    if(!['email.send','calendar.create'].includes(input.operation)||input.approvalId!==undefined)throw new AgentFault('INVALID_INPUT');
    const pending=await managed(input);
    if(pending.status!=='approval_required'){fatal=new AgentFault('PROTOCOL_ERROR');throw fatal}
    return pending;
   },
   requestModel:async input=>validated(M03ModelResult,await invoke({op:'model.request',input})),
   reportProgress:async message=>validated(M03Receipt,await invoke({op:'progress.report',input:{message}})),
   submitDeliverable:async input=>validated(M03Receipt,await invoke({op:'deliverable.submit',input})),
   retrieveExperience:async raw=>{
    const input=M05Retrieve.safeParse(raw);
    if(!input.success)throw new AgentFault('INVALID_INPUT');
    const result=validated(M05RetrievalResult,await invoke({op:'experience.retrieve',input:input.data}));
    if(!m05RetrievalMatchesRequest(input.data,result)){fatal=new AgentFault('PROTOCOL_ERROR');throw fatal}
    return result;
   },
   proposeLesson:async raw=>{
    const input=M05LessonProposal.safeParse(raw);
    if(!input.success)throw new AgentFault('INVALID_INPUT');
    return validated(M05ProposalReceipt,await invoke({op:'experience.propose',input:input.data}));
   }
  };
  switch(event.kind){
   case 'assignment': if(!handlers.assignment)throw new AgentFault('INVALID_INPUT');await handlers.assignment({...context,event});break;
   case 'message':if(!handlers.message)throw new AgentFault('INVALID_INPUT');await handlers.message({...context,event});break;
   case 'scheduled':if(!handlers.scheduled)throw new AgentFault('INVALID_INPUT');await handlers.scheduled({...context,event});break;
  }
  if(busy)throw new AgentFault('PROTOCOL_ERROR');
  assertLive();
 }catch(error){failure=runtimeFault(error)}
 closed=true;
 const status=failure?'failed':'completed';
 // A write error propagates; never fabricate success if the terminal frame
 // could not reach the host. The host determines independently verified outcome.
 await emit(failure?{v:1,type:'terminal',status,error:failure.code}:{v:1,type:'terminal',status});
 return status;
}
export async function startAgent(handlers:AgentHandlers):Promise<void>{
 const result=await runAgent(handlers,{
  inbound:process.stdin,
  write:data=>new Promise<void>((resolve,reject)=>process.stdout.write(data,error=>error?reject(error):resolve()))
 });
 // No more work or events accepted in this process.
 process.stdin.destroy();
 if(result==='failed')process.exitCode=1;
}
