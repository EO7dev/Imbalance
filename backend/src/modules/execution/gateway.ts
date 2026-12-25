import {parseM03Frame,encodeM03Frame,M03AgentFrame,M03Response,M03Checkpoint,M03Receipt,M03_MAX_REQUESTS} from '@imbalance/contracts';
import type {M03RuntimeError,M03Json,M03CheckpointWrite,M03Deliverable,ToolId} from '@imbalance/contracts';

export type Fence={runId:string;fence:string};
export interface RuntimeGatewayStore {
 current(scope:Fence):Promise<boolean>;
 checkpointRead(scope:Fence,key:string):Promise<unknown>;
 checkpointWrite(scope:Fence,write:M03CheckpointWrite,format:string):Promise<unknown>;
 progress(scope:Fence,ordinal:number,message:string):Promise<unknown>;
 deliverable(scope:Fence,ordinal:number,deliverable:M03Deliverable):Promise<unknown>;
}
export class RuntimeFault extends Error {constructor(readonly code:M03RuntimeError){super(code)}}
export interface GatewayOptions {
 scope:Fence; grants:readonly ToolId[]; deadlineAt:number; checkpointFormat:string;
 store:RuntimeGatewayStore; signal:AbortSignal; now?:()=>number;
}
/** A bridge is minted by the worker for one trusted sandbox and fence. It
 * never takes an actor, employment, run, token, URL or org from sandbox output.
 * A valid frame is only a proposal; all state writes enforce authority in SQL.
 * M03 has no verified external tool or model adapter, so it fails closed. */
export function createRuntimeGateway(options:GatewayOptions) {
 const {scope,store,signal}=options;
 const grants=new Set(options.grants);
 let ordinal=0, terminal:'completed'|'failed'|null=null,busy=false,poisoned=false;
 const now=options.now??Date.now;
 async function current(){
  if(signal.aborted)throw new RuntimeFault('CANCELLED');
  if(now()>=options.deadlineAt)throw new RuntimeFault('DEADLINE_EXCEEDED');
  if(!await store.current(scope))throw new RuntimeFault('STALE');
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
     case 'tool.request':
      // A grant is only a ceiling. No resource grant, verified connector or
      // exact approval is available in M03 for these metadata-only tools.
      return refusal(grants.has(frame.input.tool)?'UNAVAILABLE':'DENIED');
     case 'model.request':
      // M02 only supports an inert preflight probe, NOT billable model work.
      return refusal('UNAVAILABLE');
    }
   }catch(e){
    if(e instanceof RuntimeFault)return refusal(e.code);
    // DB errors may hide a committed write; do not replay or claim failure.
    poisoned=true;return refusal('UNKNOWN_OUTCOME');
   }
  }finally{busy=false}
 }
 return {handle,terminalStatus:()=>poisoned?'invalid' as const:terminal,poisoned:()=>poisoned};
}
