import {M03Invocation,M03Event,M03Budget,M03TaskState,ToolId,Id,ArtifactDigest,encodeM03Frame} from '@imbalance/contracts';
import type {M03Budget as Budget} from '@imbalance/contracts';
import {z} from 'zod';
import {verifyArtifact} from '../artifacts/index.js';
import type {ArtifactBytes} from '../artifacts/index.js';
import {SandboxFault} from '../sandbox/index.js';
import type {SandboxProvider,SandboxHandle} from '../sandbox/index.js';
import {createRuntimeGateway} from './gateway.js';
import type {Fence,RuntimeGatewayStore} from './gateway.js';

export const RunClaim=z.strictObject({
 runId:Id,fence:Id,taskId:Id,organizationId:Id,employmentId:Id,pinId:Id,
 artifactId:Id,artifactDigest:ArtifactDigest,versionId:Id,versionFingerprint:ArtifactDigest,
 kind:z.enum(['assignment','message','scheduled']),eventId:Id,payload:z.unknown(),scheduleId:Id.nullable(),occurrenceAt:z.iso.datetime({offset:true}).nullable(),deadlineAt:z.iso.datetime({offset:true}),reserved:M03Budget,grants:z.array(ToolId).max(7)
});
export type RunClaim=z.infer<typeof RunClaim>;
export type RunOutcome=Extract<z.infer<typeof M03TaskState>,'submitted'|'failed'|'cancelled'|'reconciliation_required'>;
export interface WorkerStore extends RuntimeGatewayStore {
 claim():Promise<unknown>;
 heartbeat(scope:Fence):Promise<boolean>;
 beginProvision(scope:Fence):Promise<boolean>;
 markProvision(scope:Fence,id:string):Promise<boolean>;
 artifact(scope:Fence):Promise<{registration:unknown;files:readonly ArtifactBytes[]}>;
 finish(scope:Fence,outcome:RunOutcome,usage:Budget|null,receipt:{sandboxId:string|null;cleanupConfirmed:boolean;exitCode:number|null},receiptDigest?:string):Promise<boolean>;
 tick():Promise<unknown>;
 recover():Promise<unknown>;
}
const zeroUsage:Budget={maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:0,maxComputeSeconds:0,maxStorageBytes:0};
export interface WorkerOptions {store:WorkerStore;provider:SandboxProvider;signal:AbortSignal;now?:()=>number;
 finalUsage?:(binding:{runId:string;sandboxId:string;artifactDigest:string;policyDigest:string})=>Promise<{usage:Budget;digest:string}>;
}
export async function runOne({store,provider,signal,finalUsage,now=Date.now}:WorkerOptions):Promise<'idle'|'processed'> {
 // No claim occurs until provider account/strict isolation/rate/TTL is actually
 // attested. A fixture must be separately injected by test code only.
 const readiness=await provider.ready();
 if(signal.aborted||readiness.validUntil<=now())return 'idle';
 const raw=await store.claim();if(raw===null)return 'idle';
 const claim=RunClaim.parse(raw);
 const scope={runId:claim.runId,fence:claim.fence};
 const deadline=Date.parse(claim.deadlineAt);
 let handle:SandboxHandle|null=null,journaledId:string|null=null,started=false,exitCode:number|null=null,cleanupConfirmed=false;
 let outcome:RunOutcome='failed';
 const ctl=new AbortController();
 const stop=()=>ctl.abort();
 signal.addEventListener('abort',stop,{once:true});
 if(signal.aborted)stop();
 // Heartbeats renew fenced authority only while the worker is alive. A lost
 // heartbeat aborts transport; never continue to dispatch with unknown state.
 let heartbeat:Promise<void>|null=null;
 const heartbeatTimer=setInterval(()=>{
  if(heartbeat!==null)return;
  heartbeat=store.heartbeat(scope).then(ok=>{if(!ok)stop()},()=>{stop()}).finally(()=>{heartbeat=null});
 },2000);
 heartbeatTimer.unref();
 const deadlineTimer=setTimeout(stop,Math.max(0,Math.min(2147483647,deadline-now())));
 deadlineTimer.unref();
 const assertLive=async()=>{if(ctl.signal.aborted||deadline<=now()||!await store.current(scope))throw new Error('M03_STALE')};
 try {
  const common={kind:claim.kind,eventId:claim.eventId,taskId:claim.taskId};
  const payload=z.object({objective:z.unknown(),acceptanceCriteria:z.unknown(),payload:z.unknown()}).strict();
  const message=z.object({message:z.unknown()}).strict();
  const event=M03Event.parse(claim.kind==='assignment'?{...common,...payload.parse(claim.payload)}:claim.kind==='message'?{...common,...message.parse(claim.payload)}:{...common,scheduleId:claim.scheduleId,occurrenceAt:claim.occurrenceAt,payload:claim.payload});
  await assertLive();
  const {registration,files}=await store.artifact(scope);
  const pinned=verifyArtifact(registration,files);
  if(pinned.artifactDigest!==claim.artifactDigest||pinned.manifest.buildImageDigest!==readiness.imageDigest)throw new Error('M03_WRONG_ARTIFACT');
  const storage=files.reduce((n,f)=>n+f.bytes.byteLength,0);
  const seconds=Math.ceil(Math.max(0,deadline-now())/1000);
  const cost=seconds*readiness.maxRateMicrosPerSecond;
  if(deadline>readiness.validUntil||deadline-now()<=readiness.maxProvisionMillis+1000||!Number.isSafeInteger(cost)||cost>claim.reserved.maxCostMicros||seconds>claim.reserved.maxSeconds||seconds*readiness.cpuCount>claim.reserved.maxComputeSeconds||storage>claim.reserved.maxStorageBytes)throw new Error('M03_BUDGET');
  const runtimeFrame=encodeM03Frame(M03Invocation,{v:1,type:'event',event,checkpointFormat:pinned.manifest.checkpointFormat,deadlineAt:claim.deadlineAt});
  const bridge=createRuntimeGateway({scope,grants:claim.grants,deadlineAt:deadline,checkpointFormat:pinned.manifest.checkpointFormat,store,signal:ctl.signal,now});
  await assertLive();
  if(!await store.beginProvision(scope))throw new Error('M03_PROVISION_DENIED');
  // A committed provisioning journal is required before the first attempt,
  // even if a provider creation response is lost.
  started=true;
  await assertLive();
  handle=await provider.provision({runId:claim.runId,deadlineAt:deadline,cpuCount:readiness.cpuCount,memoryMB:readiness.memoryMB,diskMB:readiness.diskMB});
  if(handle.runId!==claim.runId||handle.deadlineAt!==deadline){handle=null;throw new Error('M03_SANDBOX_BINDING')}
  if(!await store.markProvision(scope,handle.id))throw new Error('M03_PROVISION_JOURNAL');
  journaledId=handle.id;
  await assertLive();
  const digests=new Map(pinned.manifest.files.map(m=>[m.path,m.sha256]));
  await provider.stage(handle,files.map(f=>{const digest=digests.get(f.path);if(!digest)throw new Error('M03_WRONG_ARTIFACT');return {path:f.path,contents:f.bytes,sha256:digest}}));
  await assertLive();
  const result=await provider.start(handle,pinned.manifest.entrypoint,runtimeFrame.slice(0,-1),async line=>(await bridge.handle(line))?.slice(0,-1)??null,ctl.signal);
  exitCode=result.exitCode;
  if(bridge.poisoned())outcome='reconciliation_required';
  else if(ctl.signal.aborted)outcome='cancelled';
  else if(exitCode===0&&bridge.terminalStatus()==='completed')outcome='submitted';
 }catch(error) {
  // Provision can report a known provider ID even when its policy readback
  // failed; retain only an exactly scoped valid identifier for cleanup.
  if(started&&handle===null&&error instanceof SandboxFault&&error.handle?.runId===scope.runId&&error.handle.deadlineAt===deadline){
   handle=error.handle;
   try{if(await store.markProvision(scope,handle.id))journaledId=handle.id}catch{outcome='reconciliation_required'}
  }
  if(ctl.signal.aborted)outcome='cancelled';
 }finally{
  // Disallow further privileged transport while cleaning up; keep fence
  // renewals active so actual cleanup has a chance to be recorded.
  stop();
  try{
   if(handle!==null&&handle.runId===scope.runId)cleanupConfirmed=await provider.cleanup(handle)==='absent';
   else if(started){
    const known=await provider.reconcile(scope.runId);
    if(known.state==='absent')cleanupConfirmed=true;
    else if(known.state==='found'&&known.handles.every(h=>h.runId===scope.runId)){
     const results=await Promise.all(known.handles.map(h=>provider.cleanup(h)));
     cleanupConfirmed=results.every(r=>r==='absent');
    }
   }else cleanupConfirmed=true;
  }catch{cleanupConfirmed=false}
  clearInterval(heartbeatTimer);clearTimeout(deadlineTimer);
  await heartbeat;
  signal.removeEventListener('abort',stop);
 }
 let usage:Budget|null=started?null:zeroUsage;
 let receiptDigest:string|undefined;
 if(started&&journaledId&&cleanupConfirmed&&finalUsage&&outcome!=='reconciliation_required'){
  try{
   const receipt=await finalUsage({runId:claim.runId,sandboxId:journaledId,artifactDigest:claim.artifactDigest,policyDigest:readiness.evidenceDigest});
   const actual=M03Budget.parse(receipt.usage);
   for(const key of Object.keys(actual) as (keyof Budget)[]){
    if(actual[key]>claim.reserved[key])throw Error('Usage exceeds reservation');
   }
   receiptDigest=ArtifactDigest.parse(receipt.digest);
   usage=actual;
  }catch{usage=null;}
 }
 if(!cleanupConfirmed||usage===null)outcome='reconciliation_required';
 if(!await store.finish(scope,outcome,usage,{sandboxId:journaledId,cleanupConfirmed,exitCode},receiptDigest))throw new Error('M03_FINISH_NOT_COMMITTED');
 return 'processed';
}
