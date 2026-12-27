import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {M03Invocation,M03AssignmentEvent,ArtifactDigest,Id,encodeM03Frame,M03Deliverable} from '@imbalance/contracts';
import {verifyArtifact} from '../artifacts/index.js';
import type {ArtifactBytes} from '../artifacts/index.js';
import type {SandboxProvider,SandboxHandle} from '../sandbox/index.js';
import {createRuntimeGateway,RuntimeFault} from './gateway.js';

// This deliberately has no employment store, tenant credentials, connector grants,
// memory, certificate write access or fallback to local code execution.
export const Ticket=z.strictObject({
 kind:z.enum(['development','evaluation']),runId:Id,artifactDigest:ArtifactDigest,policyDigest:ArtifactDigest,
 deadlineAt:z.number().int().positive(),maxComputeMicros:z.number().int().positive().max(100000000),
 assignment:M03AssignmentEvent,
});
export type TrialTicket=z.infer<typeof Ticket>;
export interface TrialJournal{
 // Implementations durably consume a single ticket and reserve its full budget.
 reserve(ticket:TrialTicket):Promise<boolean>;
 current(ticket:TrialTicket):Promise<boolean>;
 provisioned(ticket:TrialTicket,sandbox:string):Promise<boolean>;
 close(ticket:TrialTicket,outcome:{sandbox:string|null;cleanup:boolean;completed:boolean;outputDigest:string|null}):Promise<boolean>;
}
export async function runTrial(raw:TrialTicket,registration:unknown,files:readonly ArtifactBytes[],provider:SandboxProvider,journal:TrialJournal,signal:AbortSignal){
 const ticket=Ticket.parse(raw);
 const pinned=verifyArtifact(registration,files);
 const policy=await provider.ready();
 const remaining=ticket.deadlineAt-Date.now();
 if(signal.aborted||ticket.policyDigest!==policy.evidenceDigest||pinned.artifactDigest!==ticket.artifactDigest||
  pinned.manifest.buildImageDigest!==policy.imageDigest||ticket.deadlineAt>policy.validUntil||remaining<=policy.maxProvisionMillis+1000||
  remaining>900000||Math.ceil(remaining/1000)*policy.maxRateMicrosPerSecond>ticket.maxComputeMicros)throw Error('Trial policy mismatch');
 const frame=encodeM03Frame(M03Invocation,{v:1,type:'event',event:ticket.assignment,checkpointFormat:pinned.manifest.checkpointFormat,deadlineAt:new Date(ticket.deadlineAt).toISOString()});
 const scope={runId:ticket.runId,fence:randomUUID()};
 const denied=async():Promise<never>=>{throw new RuntimeFault('DENIED');};
 const outputs:z.infer<typeof M03Deliverable>[]=[];
 const current=async()=>!signal.aborted&&Date.now()<ticket.deadlineAt&&await journal.current(ticket);
 const bridge=createRuntimeGateway({scope,grants:[],checkpointFormat:pinned.manifest.checkpointFormat,deadlineAt:ticket.deadlineAt,signal,
  store:{current,checkpointRead:denied,checkpointWrite:denied,progress:async()=>({id:randomUUID()}),
   deliverable:async(_scope,_ordinal,d)=>{
    if(outputs.length>0)throw new RuntimeFault('DENIED');
    outputs.push(M03Deliverable.parse(d));return {id:randomUUID()};
   }}});
 let recorded=false;
 let handle:SandboxHandle|undefined,cleanup=false,completed=false,outputDigest:string|null=null,attempted=false;
 if(!await journal.reserve(ticket))throw Error('Unavailable trial');
 try{
  if(!await current())throw Error();
  attempted=true;
  const h=await provider.provision({runId:ticket.runId,deadlineAt:ticket.deadlineAt,cpuCount:policy.cpuCount,memoryMB:policy.memoryMB,diskMB:policy.diskMB});
  if(h.runId!==ticket.runId||h.deadlineAt!==ticket.deadlineAt)throw Error();
  handle=h;
  if(!await journal.provisioned(ticket,h.id)||!await current())throw Error();
  const hashes=new Map(pinned.manifest.files.map(x=>[x.path,x.sha256]));
  await provider.stage(h,files.map(x=>({path:x.path,contents:x.bytes,sha256:ArtifactDigest.parse(hashes.get(x.path))})));
  if(!await current())throw Error();
  const result=await provider.start(h,pinned.manifest.entrypoint,frame.slice(0,-1),async line=>(await bridge.handle(line))?.slice(0,-1)??null,signal);
  completed=result.exitCode===0&&bridge.terminalStatus()==='completed'&&outputs.length===1&&await current();
  if(completed)outputDigest=createHash('sha256').update(JSON.stringify([ticket,outputs[0]])).digest('hex');
 }finally{
  try{cleanup=handle?await provider.cleanup(handle)==='absent':!attempted;}
  catch{cleanup=false;}
  recorded=await journal.close(ticket,{sandbox:handle?.id??null,cleanup,completed:completed&&cleanup,outputDigest});
 }
 if(!recorded||!cleanup||!completed||!outputDigest||!outputs[0])throw Error('No verified trial output');
 return {kind:ticket.kind,runId:ticket.runId,output:outputs[0],outputDigest};
}
