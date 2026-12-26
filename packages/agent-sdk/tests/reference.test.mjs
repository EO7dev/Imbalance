import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath,URL} from 'node:url';
import {M03AgentFrame,parseM03Frame,encodeM03Frame,M03HostFrame} from '@imbalance/contracts';
const id='00000000-0000-4000-8000-000000000001';
const id2='00000000-0000-4000-8000-000000000002';
const fixtureUrl=name=>new URL('../../../examples/'+name+'/agent.mjs',import.meta.url);
// Execute only the two repository-authored synthetic reference programs.
// This test verifies actual SDK stdio plumbing, never provider isolation.
// Arbitrary creator code must be executed only within the attested sandbox.
async function runFixture(name,event,checkpointFormat,checkpoint={revision:0,value:null}){
 const child=spawn(process.execPath,[fileURLToPath(fixtureUrl(name))],{stdio:['pipe','pipe','pipe'],timeout:5000,env:{PATH:process.env.PATH??''}});
 let lines=0,terminal=null,deliverable=null;
 const close=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
 const reader=createInterface({input:child.stdout,crlfDelay:Infinity});
 const write=frame=>new Promise((resolve,reject)=>child.stdin.write(encodeM03Frame(M03HostFrame,frame),error=>error?reject(error):resolve()));
 const reply=(requestId,result)=>write({v:1,type:'response',requestId,ok:true,result});
 try{
  await write({v:1,type:'event',event,checkpointFormat,deadlineAt:new Date(Date.now()+30000).toISOString()});
  for await(const line of reader){
   assert(++lines<=8);
   const frame=parseM03Frame(M03AgentFrame,line);
   if(frame.type==='terminal'){terminal=frame;break;}
   assert.equal(frame.requestId,lines);
   if(frame.op==='checkpoint.get'){assert.equal(frame.input.key,checkpointFormat);await reply(frame.requestId,checkpoint);}
   else if(frame.op==='checkpoint.put'){
    assert.equal(frame.input.key,checkpointFormat);assert.equal(frame.input.expectedRevision,checkpoint.revision);
    checkpoint={revision:checkpoint.revision+1,value:frame.input.value};
    await reply(frame.requestId,checkpoint);
   }else if(frame.op==='progress.report'){await reply(frame.requestId,{id});}
   else if(frame.op==='deliverable.submit'){deliverable=frame.input;await reply(frame.requestId,{id});}
   else assert.fail('unexpected operation');
  }
  assert.deepEqual(await close,{code:0,signal:null});
  assert.deepEqual(terminal,{v:1,type:'terminal',status:'completed'});
  assert.ok(deliverable);
  return {checkpoint,deliverable};
 }finally{reader.close();child.kill();}
}
test('counter reference entrypoint receives assignment and resumes durably through a schedule frame',async()=>{
 const event={kind:'assignment',eventId:id,taskId:id,objective:'Count',acceptanceCriteria:['Count shown'],payload:null};
 const first=await runFixture('agent-counter',event,'counter-v1');
 assert.deepEqual(first.deliverable.content,{count:1});
 const tick={kind:'scheduled',eventId:id2,taskId:id,scheduleId:id,occurrenceAt:'2026-12-26T01:00:00Z',payload:null};
 const resumed=await runFixture('agent-counter',tick,'counter-v1',first.checkpoint);
 assert.deepEqual(resumed.deliverable.content,{count:2});
 const duplicate=await runFixture('agent-counter',tick,'counter-v1',resumed.checkpoint);
 assert.deepEqual(duplicate.checkpoint,resumed.checkpoint);
 assert.deepEqual(duplicate.deliverable.content,{count:2});
});
test('independent ledger reference entrypoint resumes and deduplicates a message event',async()=>{
 const event={kind:'message',eventId:id,taskId:id,message:'Independent message'};
 const first=await runFixture('agent-ledger',event,'ledger-v1');
 const second=await runFixture('agent-ledger',event,'ledger-v1',first.checkpoint);
 assert.deepEqual(first.checkpoint,second.checkpoint);
 assert.deepEqual(second.deliverable.content,[{id,text:event.message}]);
});
