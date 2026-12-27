import {M03ModelRequest,M03ModelResult,parseM03Frame,encodeM03Frame,M03AgentFrame,M03Response,M03Checkpoint,M03Receipt,M03_MAX_REQUESTS,M04OperationEnvelope,M04OperationRegistry,M04DiscoveryResult,M04EffectResult,M03Json,m04ResultMatchesRequest,M05RetrievalResult,M05ProposalReceipt,m05RetrievalMatchesRequest} from '@imbalance/contracts';
import type {M03RuntimeError,M03CheckpointWrite,M03Deliverable,ToolId,M04OperationEnvelope as ManagedEnvelope,M05Retrieve,M05LessonProposal} from '@imbalance/contracts';

export type Fence={runId:string;fence:string};
export interface RuntimeGatewayStore {
 model?(scope:Fence,ordinal:number,input:M03ModelRequest,signal:AbortSignal):Promise<M03ModelResult>;
 current(scope:Fence):Promise<boolean>;
 checkpointRead(scope:Fence,key:string):Promise<unknown>;
 checkpointWrite(scope:Fence,write:M03CheckpointWrite,format:string):Promise<unknown>;
 progress(scope:Fence,ordinal:number,message:string):Promise<unknown>;
 deliverable(scope:Fence,ordinal:number,deliverable:M03Deliverable):Promise<unknown>;
 discoverManaged?(scope:Fence):Promise<unknown>;
 managedTool?(scope:Fence,ordinal:number,envelope:ManagedEnvelope,signal:AbortSignal):Promise<unknown>;
 experienceRetrieve?(scope:Fence,ordinal:number,input:M05Retrieve):Promise<unknown>;
 experienceDeliveryCurrent?(scope:Fence,ordinal:number):Promise<boolean>;
 experiencePropose?(scope:Fence,ordinal:number,input:M05LessonProposal):Promise<unknown>;
}
export class RuntimeFault extends Error {constructor(readonly code:M03RuntimeError){super(code)}}
export interface GatewayOptions {
 scope:Fence; grants:readonly ToolId[]; deadlineAt:number; checkpointFormat:string;
 store:RuntimeGatewayStore; signal:AbortSignal; now?:()=>number;
}
/** A bridge is minted by the worker for one trusted sandbox and fence. It
 * never takes an actor, employment, run, token, URL or org from sandbox output.
 * A valid frame is only a proposal; all state writes enforce authority in SQL.
 * Absent adapters fail closed. */
export function createRuntimeGateway(options:GatewayOptions) {
 const {scope,store,signal}=options;
 const grants=new Set(options.grants);
 let ordinal=0, terminal:'completed'|'failed'|null=null,busy=false,poisoned=false;
 const now=options.now??Date.now;
 function currentDeadline(){
  if(signal.aborted)throw new RuntimeFault('CANCELLED');
  if(now()>=options.deadlineAt)throw new RuntimeFault('DEADLINE_EXCEEDED');
 }
 async function current(){
  currentDeadline();
  if(!await store.current(scope))throw new RuntimeFault('STALE');
  currentDeadline();
 }
 async function handle(raw:string):Promise<string|null>{
  if(poisoned||busy||terminal!==null){poisoned=true;throw new RuntimeFault('PROTOCOL_ERROR')}
  busy=true;
  try {
   let frame;
   try {frame=parseM03Frame(M03AgentFrame,raw)} catch {poisoned=true;throw new RuntimeFault('PROTOCOL_ERROR')}
   await current();
   if(frame.type==='terminal'){terminal=frame.status;return null}
   if(frame.requestId!==ordinal+1||ordinal>=M03_MAX_REQUESTS){poisoned=true;throw new RuntimeFault('PROTOCOL_ERROR')}
   ordinal=frame.requestId;
   const response=(result:M03Json)=>encodeM03Frame(M03Response,{v:1,type:'response',requestId:ordinal,ok:true,result});
   const refusal=(error:M03RuntimeError)=>encodeM03Frame(M03Response,{v:1,type:'response',requestId:ordinal,ok:false,error});
   try{
    switch(frame.op){
     case 'checkpoint.get': {
      if(frame.input.key!==options.checkpointFormat)throw new RuntimeFault('DENIED');
      const value=await store.checkpointRead(scope,frame.input.key);
      const parsed=M03Checkpoint.safeParse(value);
      if(!parsed.success)throw new RuntimeFault('CORRUPT_CHECKPOINT');
      return response(parsed.data)
     }
     case 'checkpoint.put': {
      if(frame.input.key!==options.checkpointFormat)throw new RuntimeFault('DENIED');
      const v=await store.checkpointWrite(scope,frame.input,options.checkpointFormat);
      const parsed=M03Checkpoint.safeParse(v);
      if(!parsed.success||parsed.data.revision!==frame.input.expectedRevision+1)throw new RuntimeFault('CORRUPT_CHECKPOINT');
      return response(parsed.data)
     }
     case 'progress.report':return response(M03Receipt.parse(await store.progress(scope,ordinal,frame.input.message)));
     case 'deliverable.submit':return response(M03Receipt.parse(await store.deliverable(scope,ordinal,frame.input)));
     case 'tool.discover': {
      if(!store.discoverManaged)return refusal('UNAVAILABLE');
      const result=M04DiscoveryResult.parse(await store.discoverManaged(scope));
      if(result.capabilities.some(c=>!grants.has(M04OperationRegistry[c.operation].tool)))throw new RuntimeFault('DENIED');
      return response(M03Json.parse(result));
     }
     case 'tool.request': {
      if(!grants.has(frame.input.tool))return refusal('DENIED');
      const parsed=M04OperationEnvelope.safeParse(frame.input.arguments);
      // Legacy metadata-only requests remain unavailable as before.
      if(!parsed.success||!store.managedTool)return refusal('UNAVAILABLE');
      if(M04OperationRegistry[parsed.data.operation].tool!==frame.input.tool)return refusal('DENIED');
      const result=M04EffectResult.parse(await store.managedTool(scope,ordinal,parsed.data,signal));
      if(!m04ResultMatchesRequest(parsed.data,result))throw new RuntimeFault('UNKNOWN_OUTCOME');
      if(result.status==='unknown'){poisoned=true;return refusal('UNKNOWN_OUTCOME');}
      await current();
      return response(M03Json.parse(result));
     }
     case 'experience.retrieve': {
      if(!store.experienceRetrieve||!store.experienceDeliveryCurrent)return refusal('UNAVAILABLE');
      const result=M05RetrievalResult.parse(await store.experienceRetrieve(scope,ordinal,frame.input));
      if(!m05RetrievalMatchesRequest(frame.input,result))throw new RuntimeFault('UNKNOWN_OUTCOME');
      await current();
      // A separate durable check protects against revocation since candidate
      // staging. Do not await anything else before serializing the result.
      if(await store.experienceDeliveryCurrent(scope,ordinal)!==true)throw new RuntimeFault('DENIED');
      currentDeadline();
      return response(M03Json.parse(result));
     }
     case 'experience.propose': {
      if(!store.experiencePropose)return refusal('UNAVAILABLE');
      const receipt=M05ProposalReceipt.parse(await store.experiencePropose(scope,ordinal,frame.input));
      currentDeadline();
      return response(M03Json.parse(receipt));
     }
     case 'model.request': {
      if(!store.model)return refusal('UNAVAILABLE');
      const result=M03ModelResult.parse(await store.model(scope,ordinal,frame.input,signal));
      await current();
      return response(M03Json.parse(result));
     }
    }
   }catch(e){
    if(e instanceof RuntimeFault){if(e.code==='UNKNOWN_OUTCOME')poisoned=true;return refusal(e.code);}
    // DB errors may hide a committed write; do not replay or claim failure.
    poisoned=true;return refusal('UNKNOWN_OUTCOME');
   }
  }finally{busy=false}
 }
 return {handle,terminalStatus:()=>poisoned?'invalid' as const:terminal,poisoned:()=>poisoned};
}
