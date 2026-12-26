import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {makeManifest,artifactDigest} from '../src/modules/artifacts/index.js';
import {createRuntimeGateway,runOne} from '../src/modules/execution/index.js';
import type {WorkerStore} from '../src/modules/execution/index.js';
import type {SandboxProvider} from '../src/modules/sandbox/index.js';
const frame=(id:number,op:string,input:unknown)=>JSON.stringify({v:1,type:'request',requestId:id,op,input});
const terminal=JSON.stringify({v:1,type:'terminal',status:'completed'});
const uuid=randomUUID;
const scope={runId:uuid(),fence:uuid()};
const sampleBudget={maxCostMicros:100000,maxTokens:0,maxToolCalls:0,maxSeconds:120,maxComputeSeconds:120,maxStorageBytes:1000000};
const bytes=(s:string)=>new TextEncoder().encode(s);
const files=[{path:'main.mjs',bytes:bytes('export {};')},{path:'package-lock.json',bytes:bytes('{}')}];
const image='b'.repeat(64);
const manifest=makeManifest({source:{repositoryId:1,repository:'tenant/project',commit:'a'.repeat(40),tree:'b'.repeat(40)},lockfileDigest:createHash('sha256').update(files[1]?.bytes??bytes('')).digest('hex'),entrypoint:'main.mjs',checkpointFormat:'v1',buildImageDigest:image},files);
const registration={manifest,artifactDigest:artifactDigest(manifest)};
function fixtures(){
 const calls:string[]=[];let allowed=true,fail=false,unknown=false;
 const claim={...scope,taskId:uuid(),organizationId:uuid(),employmentId:uuid(),pinId:uuid(),artifactId:uuid(),artifactDigest:registration.artifactDigest,versionId:uuid(),versionFingerprint:'c'.repeat(64),kind:'assignment',eventId:uuid(),payload:{objective:'check',acceptanceCriteria:['one'],payload:null},scheduleId:null,occurrenceAt:null,deadlineAt:new Date(Date.now()+100000).toISOString(),reserved:sampleBudget,grants:['research.read']};
 const store:WorkerStore={
  claim:async()=>{calls.push('claim');return claim},
  heartbeat:async()=>allowed,current:async()=>allowed,
  beginProvision:async()=>{calls.push('journal');return allowed},
  markProvision:async()=>{calls.push('mark');return true},
  artifact:async()=>{calls.push('artifact');return {registration,files}},
  checkpointRead:async()=>({revision:0,value:null}),
  checkpointWrite:async()=>{if(fail)throw new Error('network failure');return {revision:1,value:'ok'}},
  progress:async()=>{calls.push('progress');return {id:uuid()}},
  deliverable:async()=>{calls.push('deliverable');return {id:uuid()}},
  finish:async(_s,outcome,usage,proof)=>{calls.push('finish:'+outcome+':'+String(usage===null)+':'+String(proof.cleanupConfirmed));return true},
  tick:async()=>0,recover:async()=>0
 };
 const provider:SandboxProvider={
  ready:async()=>({provider:'e2b',evidenceDigest:'d'.repeat(64),templateId:'template',imageDigest:image,validUntil:Date.now()+300000,cpuCount:1,memoryMB:256,diskMB:100,maxRateMicrosPerSecond:10,maxProvisionMillis:1000}),
  provision:async(spec)=>{calls.push('provision');if(unknown)throw new Error('lost response');return {id:'sandbox',runId:spec.runId,deadlineAt:spec.deadlineAt}},
  stage:async()=>{calls.push('stage')},
  start:async(_h,_entry,_initial,handle)=>{calls.push('start');const response=await handle(frame(1,'deliverable.submit',{name:'out',mediaType:'text/plain',content:'ok'}));assert.equal(JSON.parse(response??'null').ok,true);await handle(terminal);return {exitCode:0,stdoutBytes:100,stderrBytes:0}},
  inspect:async()=>'running',
  cleanup:async()=>{calls.push('cleanup');return 'absent'},
  reconcile:async()=>{calls.push('reconcile');return {state:'unknown',handles:[]}}
 };
 return {calls,claim,store,provider,revoke(){allowed=false},loseWrite(){fail=true},loseProvision(){unknown=true}}
}
function gateway(f:ReturnType<typeof fixtures>){
 return createRuntimeGateway({scope,grants:['research.read'],deadlineAt:Date.now()+30000,checkpointFormat:'v1',signal:new AbortController().signal,store:f.store})
}
test('hostile injected scope and duplicate ordinal poison run',async()=>{
 const f=fixtures(),g=gateway(f);
 await assert.rejects(g.handle(JSON.stringify({...JSON.parse(frame(1,'progress.report',{message:'a'})),organizationId:uuid()})),/PROTOCOL_ERROR/);
 assert.equal(g.poisoned(),true);assert.deepEqual(f.calls,[]);
 const h=gateway(f);
 await h.handle(frame(1,'progress.report',{message:'a'}));
 await assert.rejects(h.handle(frame(1,'progress.report',{message:'b'})),/PROTOCOL_ERROR/);
 assert.deepEqual(f.calls,['progress'])
});
test('denied or unavailable capabilities never send external effects',async()=>{
 const f=fixtures(),g=gateway(f);
 for(const [n,tool,expected] of [[1,'email.send','DENIED'],[2,'research.read','UNAVAILABLE']] as const){
  const result=await g.handle(frame(n,'tool.request',{tool,arguments:{recipient:'unsafe'}}));
  assert.equal(JSON.parse(result??'null').error,expected);
 }
 assert.equal(JSON.parse(await g.handle(frame(3,'model.request',{messages:[{role:'user',content:'x'}],maxOutputTokens:1}))??'null').error,'UNAVAILABLE');
 assert.deepEqual(f.calls,[]);
});
test('lost checkpoint write response is unknown, retry prohibited',async()=>{
 const f=fixtures(),g=gateway(f);f.loseWrite();
 const result=await g.handle(frame(1,'checkpoint.put',{key:'v1',expectedRevision:0,value:'ok'}));
 assert.equal(JSON.parse(result??'null').error,'UNKNOWN_OUTCOME');
 assert.equal(g.terminalStatus(),'invalid');
 await assert.rejects(g.handle(terminal),/PROTOCOL_ERROR/);
});
test('revocation refuses even new local state and terminal',async()=>{
 const f=fixtures(),g=gateway(f);f.revoke();
 await assert.rejects(g.handle(frame(1,'progress.report',{message:'x'})),/STALE/);
 await assert.rejects(g.handle(terminal),/STALE/);
 assert.deepEqual(f.calls,[])
});
test('unattested provider never claims; wrong digest never provisions',async()=>{
 const f=fixtures();
 f.provider.ready=async()=>{throw new Error('BLOCKED')};
 await assert.rejects(runOne({...f,signal:new AbortController().signal}),/BLOCKED/);
 assert.deepEqual(f.calls,[]);
 const t=fixtures();t.claim.artifactDigest='0'.repeat(64);
 await runOne({...t,signal:new AbortController().signal});
 assert.deepEqual(t.calls,['claim','artifact','finish:failed:false:true'])
});
test('durable intent precedes create; lost create is never blindly retried',async()=>{
 const f=fixtures();f.loseProvision();
 await runOne({...f,signal:new AbortController().signal});
 assert.deepEqual(f.calls,['claim','artifact','journal','provision','reconcile','finish:reconciliation_required:true:false']);
});
test('actual bill remains unknown even after submitted delivery and confirmed cleanup',async()=>{
 const f=fixtures();
 await runOne({...f,signal:new AbortController().signal});
 assert.deepEqual(f.calls,['claim','artifact','journal','provision','mark','stage','start','deliverable','cleanup','finish:reconciliation_required:true:true']);
});
test('resource reservation and attestation lifetime are hard pre-provision gates',async()=>{
 const f=fixtures();f.claim.reserved={...sampleBudget,maxCostMicros:1};
 await runOne({...f,signal:new AbortController().signal});
 assert.deepEqual(f.calls,['claim','artifact','finish:failed:false:true']);
 const t=fixtures(),ready=await t.provider.ready();
 t.provider.ready=async()=>({...ready,validUntil:Date.now()+20000});
 await runOne({...t,signal:new AbortController().signal});
 assert.deepEqual(t.calls,['claim','artifact','finish:failed:false:true'])
});
test('checkpoint format cannot be selected by creator at invocation time',async()=>{
 const f=fixtures(),g=gateway(f);
 assert.equal(JSON.parse(await g.handle(frame(1,'checkpoint.get',{key:'another'}))??'null').error,'DENIED');
 assert.equal(JSON.parse(await g.handle(frame(2,'checkpoint.put',{key:'another',expectedRevision:0,value:'x'}))??'null').error,'DENIED');
 assert.deepEqual(f.calls,[])
});
test('invalid returned provider scope is never cleaned up using another tenant ID',async()=>{
 const f=fixtures();
 f.provider.provision=async spec=>({id:'foreign',runId:uuid(),deadlineAt:spec.deadlineAt});
 await runOne({...f,signal:new AbortController().signal});
 assert.deepEqual(f.calls,['claim','artifact','journal','reconcile','finish:reconciliation_required:true:false'])
});
