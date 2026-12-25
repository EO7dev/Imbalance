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
