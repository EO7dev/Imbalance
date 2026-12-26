import test from 'node:test';
import assert from 'node:assert/strict';
import {M03AgentFrame,M03HostFrame,M03Json,M03Checkpoint,M03_MAX_REQUESTS,M03_MAX_FRAME_BYTES,parseM03Frame,encodeM03Frame} from '@imbalance/contracts';
const uuid='00000000-0000-4000-8000-000000000001';
const request={v:1,type:'request',requestId:1,op:'checkpoint.put',input:{key:'counter-v1',expectedRevision:0,value:{n:1}}};
const event={v:1,type:'event',event:{kind:'assignment',eventId:uuid,taskId:uuid,objective:'Count',acceptanceCriteria:['Record count'],payload:null},checkpointFormat:'counter-v1',deadlineAt:'2026-12-26T00:45:00Z'};
test('M03 frames accept canonical typed requests and host assignments',()=>{
 const line=encodeM03Frame(M03AgentFrame,request);
 assert.equal(line.at(-1),'\n');
 assert.deepEqual(parseM03Frame(M03AgentFrame,line.slice(0,-1)),request);
 assert.deepEqual(parseM03Frame(M03HostFrame,JSON.stringify(event)),event);
});
test('M03 rejects forged host scope, arbitrary tool/provider fields, protocol substitution',()=>{
 for(const bad of [{...request,employmentId:uuid},{...request,v:2},{...request,requestId:0},{...request,requestId:M03_MAX_REQUESTS+1},{...request,input:{...request.input,runId:uuid}},{v:1,type:'request',requestId:1,op:'tool.request',input:{tool:'system.exec',arguments:null}},{v:1,type:'request',requestId:1,op:'model.request',input:{provider:'other',messages:[{role:'user',content:'hello'}],maxOutputTokens:1}}]){
  assert.equal(M03AgentFrame.safeParse(bad).success,false);
 }
 assert.equal(M03HostFrame.safeParse({...event,organizationId:uuid}).success,false);
 assert.equal(M03HostFrame.safeParse({...event,event:{...event.event,kind:'unknown'}}).success,false);
});
test('M03 rejects malformed JSON, duplicate and smuggled fields, newline and byte overflow',()=>{
 for(const raw of ['{"v":1,"v":1,"type":"terminal","status":"completed"}',JSON.stringify(request)+'\n',JSON.stringify(request)+' ',JSON.stringify(request).replace('1,','1.0,'),'{"a":', 'x'.repeat(M03_MAX_FRAME_BYTES+1)]){
  assert.throws(()=>parseM03Frame(M03AgentFrame,raw));
 }
});
test('M03 checkpoint and JSON values reject malformed depth, prototype pollution, accessors, cycles and unsupported numbers',()=>{
 let nested=null;for(let i=0;i<16;i++)nested={x:nested};
 const cyclic={};cyclic.self=cyclic;
 for(const bad of [nested,cyclic,JSON.parse('{"__proto__":1}'),new Date(),Infinity,NaN,Number.MAX_SAFE_INTEGER+1,'é'.repeat(17000),{get x(){throw Error('accessed')}},Array(3)]){
  assert.equal(M03Json.safeParse(bad).success,false);
 }
 assert.equal(M03Checkpoint.safeParse({revision:0,value:1}).success,false);
 assert.equal(M03Checkpoint.safeParse({revision:1,value:{value:'ok'}}).success,true);
});
test('M03 terminal acknowledgement cannot claim verification or add arbitrary error text',()=>{
 assert.equal(M03AgentFrame.safeParse({v:1,type:'terminal',status:'completed',verified:true}).success,false);
 assert.equal(M03AgentFrame.safeParse({v:1,type:'terminal',status:'failed',error:'password 12345'}).success,false);
 assert.equal(M03AgentFrame.safeParse({v:1,type:'terminal',status:'failed',error:'UNKNOWN_OUTCOME'}).success,true);
});
