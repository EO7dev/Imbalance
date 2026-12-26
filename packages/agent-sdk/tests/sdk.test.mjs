import {Buffer} from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgent,AgentFault} from '../dist/index.js';
const id='00000000-0000-4000-8000-000000000001';
const deadline=()=>new Date(Date.now()+60000).toISOString();
const input={v:1,type:'event',event:{kind:'assignment',eventId:id,taskId:id,objective:'Count',acceptanceCriteria:['Record count'],payload:null},checkpointFormat:'counter-v1',deadlineAt:deadline()};
const ok=(requestId,result)=>({v:1,type:'response',requestId,ok:true,result});
const fail=(requestId,error)=>({v:1,type:'response',requestId,ok:false,error});
function fixture(frames){
 const sent=[];
 const inbound=(async function*(){
  for(const frame of frames){const b=Buffer.from(JSON.stringify(frame)+'\n');yield b.subarray(0,3);yield b.subarray(3);}
 })();
 return {sent,transport:{inbound,write:async raw=>sent.push(JSON.parse(raw))}};
}
test('SDK serial checkpoint CAS, progress, deliverable and terminal frame; no tenant or secret sent',async()=>{
 const {sent,transport}=fixture([input,ok(1,{revision:0,value:null}),ok(2,{revision:1,value:{n:1}}),ok(3,{id}),ok(4,{id})]);
 const result=await runAgent({assignment:async c=>{
  const before=await c.getCheckpoint(c.checkpointFormat);
  assert.deepEqual(before,{revision:0,value:null});
  await c.putCheckpoint({key:c.checkpointFormat,expectedRevision:before.revision,value:{n:1}});
  await c.reportProgress('Applied');
  await c.submitDeliverable({name:'a.json',mediaType:'application/json',content:{n:1}});
 }},transport);
 assert.equal(result,'completed');
 assert.deepEqual(sent.map(x=>x.op??x.status),['checkpoint.get','checkpoint.put','progress.report','deliverable.submit','completed']);
 assert.deepEqual(sent.slice(0,4).map(x=>x.requestId),[1,2,3,4]);
});
test('SDK fails closed on wrong response ordinal, even when handler catches it',async()=>{
 const {sent,transport}=fixture([input,ok(2,{revision:0,value:null})]);
 assert.equal(await runAgent({assignment:async c=>{await assert.rejects(c.getCheckpoint(c.checkpointFormat),{code:'PROTOCOL_ERROR'})}},transport),'failed');
 assert.deepEqual(sent.at(-1),{v:1,type:'terminal',status:'failed',error:'PROTOCOL_ERROR'});
});
test('SDK refuses mismatched checkpoint key and absent handlers',async()=>{
 const {sent,transport}=fixture([input]);
 assert.equal(await runAgent({assignment:async c=>{await c.getCheckpoint('foreign')}},transport),'failed');
 assert.equal(sent.length,1);assert.equal(sent[0].error,'INVALID_INPUT');
 const f=fixture([input]);
 assert.equal(await runAgent({},f.transport),'failed');
 assert.equal(f.sent[0].error,'INVALID_INPUT');
});
test('SDK unknown effect cannot be swallowed into completed event',async()=>{
 const {sent,transport}=fixture([input,fail(1,'UNKNOWN_OUTCOME')]);
 assert.equal(await runAgent({assignment:async c=>{try{await c.requestTool({tool:'research.read',arguments:{query:'hi'}})}catch(error){assert(error instanceof AgentFault)}}},transport),'failed');
 assert.equal(sent.at(-1).error,'UNKNOWN_OUTCOME');
});
test('SDK handler exception emits fixed error only; expired deadline refuses dispatch',async()=>{
 const {sent,transport}=fixture([input]);
 assert.equal(await runAgent({assignment:()=>{throw Error('private value')}},transport),'failed');
 assert.equal(sent[0].error,'HANDLER_FAILED');
 assert(!JSON.stringify(sent).includes('private value'));
 const f=fixture([{...input,deadlineAt:'2000-01-01T00:00:00Z'}]);
 assert.equal(await runAgent({assignment:()=>assert.fail('must not dispatch')},f.transport),'failed');
 assert.equal(f.sent[0].error,'DEADLINE_EXCEEDED');
});
test('SDK malformed result and truncated/incomplete transport are not successful',async()=>{
 const {sent,transport}=fixture([input,ok(1,{revision:0,value:1})]);
 assert.equal(await runAgent({assignment:async c=>{await c.getCheckpoint(c.checkpointFormat)}},transport),'failed');
 assert.equal(sent.at(-1).error,'PROTOCOL_ERROR');
 const f=fixture([input]);
 assert.equal(await runAgent({assignment:async c=>{await c.reportProgress('x')}},f.transport),'failed');
 assert.equal(f.sent.at(-1).error,'PROTOCOL_ERROR');
});
test('SDK refuses concurrent requests without emitting an overlapping frame',async()=>{
 const {sent,transport}=fixture([input,ok(1,{revision:0,value:null})]);
 assert.equal(await runAgent({assignment:async c=>{
  const settled=await Promise.allSettled([c.getCheckpoint(c.checkpointFormat),c.reportProgress('overlap')]);
  assert.equal(settled.every(x=>x.status==='rejected'),true);
 }},transport),'failed');
 assert.deepEqual(sent.map(x=>x.op??x.status),['checkpoint.get','failed']);
 assert.equal(sent.at(-1).error,'PROTOCOL_ERROR');
});
test('SDK refuses invalid UTF-8, unbounded frame and non-terminated frame',async()=>{
 for(const raw of [Buffer.from([0xff,10]),Buffer.from('x'.repeat(65537)+'\n'),Buffer.from(JSON.stringify(input))]){
  const sent=[];
  async function* inbound(){yield raw;}
  assert.equal(await runAgent({assignment:()=>assert.fail('bad frame dispatched')},{inbound:inbound(),write:async raw=>sent.push(JSON.parse(raw))}),'failed');
  assert.deepEqual(sent,[{v:1,type:'terminal',status:'failed',error:'PROTOCOL_ERROR'}]);
 }
});
const capability={operation:'research.fetch',version:1,grantId:id,arguments:{url:'https://example.org/'}};
const fetchResult={receiptId:id,operation:'research.fetch',version:1,status:'completed',result:{url:'https://example.org/',contentType:'text/plain',text:'Observed content',observedAt:'2026-12-26T07:00:00Z',truncated:false,untrusted:true}};
test('SDK discovers and invokes M04 through existing framed authority gateway only',async()=>{
 const {sent,transport}=fixture([input,ok(1,{capabilities:[{grantId:id,operation:'research.fetch',version:1,resource:'public-web',approvalRequired:false}]}),ok(2,fetchResult)]);
 assert.equal(await runAgent({assignment:async c=>{
  const discovery=await c.discoverCapabilities();assert.equal(discovery.capabilities[0].grantId,id);
  const result=await c.requestCapability(capability);assert.deepEqual(result,fetchResult);
 }},transport),'completed');
 assert.deepEqual(sent[0],{v:1,type:'request',requestId:1,op:'tool.discover',input:{}});
 assert.deepEqual(sent[1],{v:1,type:'request',requestId:2,op:'tool.request',input:{tool:'research.read',arguments:capability}});
});
test('SDK rejects malformed managed arguments without dispatch and refuses substituted outcomes',async()=>{
 const invalid=fixture([input]);
 assert.equal(await runAgent({assignment:async c=>{await c.requestCapability({...capability,arguments:{...capability.arguments,organizationId:id}})}},invalid.transport),'failed');
 assert.deepEqual(invalid.sent,[{v:1,type:'terminal',status:'failed',error:'INVALID_INPUT'}]);
 const substitute=fixture([input,ok(1,{...fetchResult,operation:'github.repository',result:{repositoryId:'1',fullName:'owner/repo',defaultBranch:'main',private:false,observedAt:'2026-12-26T07:00:00Z',untrusted:true}})]);
 assert.equal(await runAgent({assignment:async c=>{await assert.rejects(c.requestCapability(capability),{code:'PROTOCOL_ERROR'})}},substitute.transport),'failed');
 assert.equal(substitute.sent.at(-1).error,'PROTOCOL_ERROR');
});
test('SDK managed unknown outcome poisons the invocation even if caught, including legacy generic requestTool API',async()=>{
 for(const typed of [true,false]){
  const f=fixture([input,ok(1,{...fetchResult,status:'unknown',result:null})]);
  assert.equal(await runAgent({assignment:async c=>{
   const work=typed?c.requestCapability(capability):c.requestTool({tool:'research.read',arguments:capability});
   await assert.rejects(work,{code:'UNKNOWN_OUTCOME'});
  }},f.transport),'failed');
  assert.equal(f.sent.at(-1).error,'UNKNOWN_OUTCOME');
 }
});
test('SDK approval request binds exact write inputs and cannot be interpreted as dispatch receipt',async()=>{
 const send={operation:'email.send',version:1,grantId:id,arguments:{to:'me@example.org',subject:'Hello',body:'Test'}};
 const pending={receiptId:null,operation:'email.send',version:1,status:'approval_required',result:null,approvalId:id};
 const f=fixture([input,ok(1,pending)]);
 assert.equal(await runAgent({assignment:async c=>{const result=await c.requestApproval(send);assert.deepEqual(result,pending)}},f.transport),'completed');
 assert.deepEqual(f.sent[0].input,{tool:'email.send',arguments:send});
 const substitute=fixture([input,ok(1,{...pending,receiptId:id})]);
 assert.equal(await runAgent({assignment:async c=>{await c.requestApproval(send)}},substitute.transport),'failed');
 assert.equal(substitute.sent.at(-1).error,'PROTOCOL_ERROR');
 const approved=fixture([input]);
 assert.equal(await runAgent({assignment:async c=>{await c.requestApproval({...send,approvalId:id})}},approved.transport),'failed');
 assert.equal(approved.sent.length,1);
 assert.equal(approved.sent[0].error,'INVALID_INPUT');
});

const experienceQuery={query:'verify source',tags:['source'],context:'research',byteBudget:1024,limit:2};
const lessonProposal={content:{topic:'research',applicability:['source'],procedure:['Verify independent evidence'],exceptions:[],confidence:80,expiresAt:null},evidenceOrdinal:1,supersedes:null};
const experienceItem={id,scope:'employment',text:'Verify independent evidence',tags:['source'],confidence:80,kind:'procedure',expiresAt:null,digest:'e'.repeat(64)};
function experienceResult(items,snapshotId=null){
 const result={snapshotId,items,bytesUsed:0,truncated:false};
 while(result.bytesUsed!==Buffer.byteLength(JSON.stringify(result),'utf8'))result.bytesUsed=Buffer.byteLength(JSON.stringify(result),'utf8');
 return result;
}
test('SDK M05 rejects injected scope and invalid proposal input without dispatch',async()=>{
 for(const op of [c=>c.retrieveExperience({...experienceQuery,organizationId:id}),c=>c.proposeLesson({...lessonProposal,sourceRunId:id})]){
  const f=fixture([input]);
  assert.equal(await runAgent({assignment:async c=>await op(c)},f.transport),'failed');
  assert.deepEqual(f.sent,[{v:1,type:'terminal',status:'failed',error:'INVALID_INPUT'}]);
 }
});
test('SDK M05 rejects invalid returned context and a substituted approved proposal even if caught',async()=>{
 const adversarial=[
  {...experienceResult([experienceItem]),bytesUsed:0},
  experienceResult([experienceItem,experienceItem]),
  experienceResult([{...experienceItem,scope:'professional'}]),
  experienceResult([{...experienceItem,scope:'professional',confidence:null}],id),
  experienceResult([{...experienceItem,scope:'professional',confidence:null,text:'verify-source',tags:['software']}],id),
  experienceResult([{...experienceItem,tags:['software']}]),
  experienceResult([{...experienceItem,text:'x'.repeat(2000)}]),
  experienceResult([{...experienceItem,sourceRunId:id}])
 ];
 for(const result of adversarial){
  const f=fixture([input,ok(1,result)]);
  assert.equal(await runAgent({assignment:async c=>{await assert.rejects(c.retrieveExperience(experienceQuery),{code:'PROTOCOL_ERROR'})}},f.transport),'failed');
  assert.equal(f.sent.at(-1).error,'PROTOCOL_ERROR');
 }
 const f=fixture([input,ok(1,{id,state:'validated'})]);
 assert.equal(await runAgent({assignment:async c=>{await assert.rejects(c.proposeLesson(lessonProposal),{code:'PROTOCOL_ERROR'})}},f.transport),'failed');
 assert.equal(f.sent.at(-1).error,'PROTOCOL_ERROR');
});
test('SDK M05 unknown proposal outcome cannot become completed by catching the error',async()=>{
 const f=fixture([input,fail(1,'UNKNOWN_OUTCOME')]);
 assert.equal(await runAgent({assignment:async c=>{await assert.rejects(c.proposeLesson(lessonProposal),{code:'UNKNOWN_OUTCOME'})}},f.transport),'failed');
 assert.equal(f.sent.at(-1).error,'UNKNOWN_OUTCOME');
});
test('SDK M05 additive retrieval and proposal do not change checkpoint API or send tenant scope',async()=>{
 const result=experienceResult([experienceItem]),receipt={id,state:'quarantined'};
 const f=fixture([input,ok(1,result),ok(2,receipt),ok(3,{revision:0,value:null})]);
 assert.equal(await runAgent({assignment:async c=>{
  assert.deepEqual(await c.retrieveExperience(experienceQuery),result);
  assert.deepEqual(await c.proposeLesson(lessonProposal),receipt);
  assert.deepEqual(await c.getCheckpoint(c.checkpointFormat),{revision:0,value:null});
 }},f.transport),'completed');
 assert.deepEqual(f.sent[0],{v:1,type:'request',requestId:1,op:'experience.retrieve',input:experienceQuery});
 assert.deepEqual(f.sent[1],{v:1,type:'request',requestId:2,op:'experience.propose',input:lessonProposal});
 assert.equal(f.sent[2].op,'checkpoint.get');
});
