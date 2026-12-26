import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as C from '../dist/index.js';
const id=randomUUID(), stamp='2026-12-26T07:00:00Z';
const req={operation:'github.source',version:1,grantId:id,arguments:{path:'src/index.ts',commit:'a'.repeat(40)}};
test('M04 rejects capability abuse, unbound resource substitutions and malformed arguments before dispatch',()=>{
 for(const patch of [{version:2},{operation:'github.commit'},{arguments:{...req.arguments,repositoryId:'2'}},{arguments:{...req.arguments,path:'../private'}},{arguments:{...req.arguments,path:'%2e%2e/x'}},{arguments:{...req.arguments,commit:'HEAD'}},{runId:id},{approvalId:'unknown'}])assert.equal(C.M04OperationEnvelope.safeParse({...req,...patch}).success,false);
 assert.ok(C.M04OperationEnvelope.safeParse(req).success);
 assert.equal(C.M04OperationRegistry['github.source'].tool,'github.read');
 assert.equal(C.M04OperationRegistry['email.send'].approvalRequired,true);
 assert.equal(C.M04OperationRegistry['calendar.create'].approvalRequired,true);
 assert.equal(C.M04OperationRegistry['email.read'].tool,'email.read');
 const write={operation:'email.send',version:1,grantId:id,arguments:{to:'test@example.org',subject:'Subject',body:'Content'}};
 assert.ok(C.M04OperationEnvelope.safeParse(write).success);
 for(const to of ['test@example.org,bcc@example.org','test@example.org\r\nBcc:evil@example.org','Name <test@example.org>'])assert.equal(C.M04OperationEnvelope.safeParse({...write,arguments:{...write.arguments,to}}).success,false);
 assert.equal(C.M04OperationEnvelope.safeParse({...write,arguments:{...write.arguments,subject:'header\nInjected: yes'}}).success,false);
});
test('M04 public connection projection and metadata registration refuse secret and arbitrary scope',()=>{
 const input={provider:'github',name:'Org repo',resource:'123',scopes:['contents:read']};
 assert.ok(C.M04ConnectionInput.safeParse(input).success);
 for(const p of [{resource:'https://evil.test'},{scopes:['contents:write']},{scopes:['contents:read','contents:read']},{refreshToken:'fake'},{secret:'fake'},{provider:'arbitrary'}])assert.equal(C.M04ConnectionInput.safeParse({...input,...p}).success,false);
 const projection={...input,id,organizationId:id,revision:1,credentialRevision:0,state:'unverified',expiresAt:null};
 assert.ok(C.M04Connection.safeParse(projection).success);
 assert.equal(C.M04Connection.safeParse({...projection,state:'verified'}).success,false);
 for(const k of ['secret','accessToken','ciphertext','credential'])assert.equal(C.M04Connection.safeParse({...projection,[k]:'fake'}).success,false);
});
test('M04 grants cannot invent connection-free provider operations or resource scope',()=>{
 const fetch={pinId:id,operation:'research.fetch',version:1,connectionId:null,connectionRevision:null,resource:'public-web'};
 assert.ok(C.M04GrantInput.safeParse(fetch).success);
 for(const p of [{resource:'private-web'},{operation:'email.draft'},{connectionId:id},{connectionRevision:1}])assert.equal(C.M04GrantInput.safeParse({...fetch,...p}).success,false);
 const gh={...fetch,operation:'github.source',resource:'123',connectionId:id,connectionRevision:1};
 assert.ok(C.M04GrantInput.safeParse(gh).success);
 assert.equal(C.M04GrantInput.safeParse({...gh,resource:'owner/repo'}).success,false);
});
test('M04 result evidence requires exact operation-specific payload and no false delivery claim',()=>{
 const email={receiptId:id,operation:'email.send',version:1,status:'completed',result:{messageId:'abc',threadId:'def',rfcMessageId:'<id@example.org>',accepted:true,delivered:false}};
 assert.ok(C.M04EffectResult.safeParse(email).success);
 assert.equal(C.M04EffectResult.safeParse({...email,result:{...email.result,delivered:true}}).success,false);
 assert.equal(C.M04EffectResult.safeParse({...email,operation:'calendar.create'}).success,false);
 assert.equal(C.M04EffectResult.safeParse({...email,status:'unknown'}).success,false);
 assert.ok(C.M04EffectResult.safeParse({...email,status:'unknown',result:null}).success);
 const ci={repositoryId:'123',headSha:'a'.repeat(40),runId:'12',attempt:1,status:'completed',conclusion:'success',workflowId:'2',jobs:[{jobId:'456',name:'test',status:'completed',conclusion:'success',steps:5}],totalJobs:2,observedJobs:1,observedSteps:5,complete:true,observedAt:stamp,untrusted:true};
 assert.equal(C.M04OperationRegistry['github.ci'].output.safeParse(ci).success,false);
 assert.ok(C.M04OperationRegistry['github.ci'].output.safeParse({...ci,complete:false}).success);
});
test('M04 wire discovery is additive and legacy request remains parseable',()=>{
 assert.ok(C.M03Request.safeParse({v:1,type:'request',requestId:1,op:'tool.request',input:{tool:'research.read',arguments:{query:'old'}}}).success);
 assert.ok(C.M03Request.safeParse({v:1,type:'request',requestId:2,op:'tool.discover',input:{}}).success);
 assert.equal(C.M03Request.safeParse({v:1,type:'request',requestId:2,op:'tool.discover',input:{org:id}}).success,false);
});
test('M04 incomplete observation cannot be labeled complete; exact result bindings reject substitution',()=>{
 const ci={repositoryId:'123',headSha:'a'.repeat(40),runId:'12',attempt:1,status:'completed',conclusion:'success',workflowId:'2',jobs:[],totalJobs:2,observedJobs:0,observedSteps:0,complete:false,observedAt:stamp,untrusted:true};
 const response={receiptId:id,operation:'github.ci',version:1,status:'completed',result:ci};
 assert.equal(C.M04EffectResult.safeParse(response).success,false);
 const partial={...response,status:'partial'};
 assert.ok(C.M04EffectResult.safeParse(partial).success);
 assert.ok(C.M04ObservedPartial('github.ci',ci));
 const request={operation:'github.ci',version:1,grantId:id,arguments:{headSha:ci.headSha,runId:'12',attempt:1}};
 assert.equal(C.m04ResultMatchesRequest(request,partial),true);
 for(const args of [{headSha:'b'.repeat(40),runId:'12',attempt:1},{headSha:ci.headSha,runId:'13',attempt:1},{headSha:ci.headSha,runId:'12',attempt:2}])assert.equal(C.m04ResultMatchesRequest({...request,arguments:args},partial),false);
 const approval={receiptId:null,operation:'email.send',version:1,status:'approval_required',result:null,approvalId:id};
 assert.ok(C.M04EffectResult.safeParse(approval).success);
 assert.equal(C.M04EffectResult.safeParse({...approval,receiptId:id}).success,false);
});
test('M04 registry is exhaustive and preserves the explicit new email read ceiling',()=>{
 assert.deepEqual(Object.keys(C.M04OperationRegistry).sort(),[...C.M04Operation.options].sort());
 for(const operation of C.M04Operation.options){
  const def=C.M04OperationRegistry[operation];
  assert.ok(C.ToolId.safeParse(def.tool).success);
  assert.equal(def.approvalRequired,def.risk==='write');
  assert.ok(def.maxUnits>=1&&def.maxUnits<=16);
  if(def.scope!==null)assert.ok(C.M04ProviderScopes[def.provider].includes(def.scope));
 }
 const deployment={deploymentId:id,employmentId:id,organizationId:id,versionId:id,fingerprint:'a'.repeat(64),revision:1,employmentRevision:1,status:'configured',grants:C.ToolId.options,configuredAt:stamp,executable:false};
 assert.ok(C.Deployment.safeParse(deployment).success);
 assert.equal(C.Deployment.safeParse({...deployment,executable:true}).success,false);
});
test('M04 rejects unsafe URL syntax, unbounded pagination, calendar aliases and invalid dates',()=>{
 const fetch={operation:'research.fetch',version:1,grantId:id,arguments:{url:'https://example.org'}};
 for(const url of ['http://example.org','https://u:p@example.org','https://example.org:444/','https://example.org/#frag','https://example.org/\n','https://example.org\\evil','https://example.org/\u200b'])assert.equal(C.M04OperationEnvelope.safeParse({...fetch,arguments:{url}}).success,false);
 const calendar={pinId:id,operation:'calendar.get',version:1,connectionId:id,connectionRevision:1,resource:'alice@example.org'};
 assert.ok(C.M04GrantInput.safeParse(calendar).success);
 for(const resource of ['primary','../private','https://evil.test','one%2Ftwo'])assert.equal(C.M04GrantInput.safeParse({...calendar,resource}).success,false);
 const list={operation:'calendar.list',version:1,grantId:id,arguments:{timeMin:stamp,timeMax:'2026-12-27T07:00:00Z',limit:1}};
 assert.ok(C.M04OperationEnvelope.safeParse(list).success);
 for(const p of [{limit:11},{pageToken:'x'.repeat(1025)},{timeMax:'2026-12-25T07:00:00Z'},{timeMax:'2027-04-01T00:00:00Z'},{calendarId:'other'}])assert.equal(C.M04OperationEnvelope.safeParse({...list,arguments:{...list.arguments,...p}}).success,false);
});

test('M04 Tavily search evidence requires bounded provider request reference',()=>{
 const output=C.M04OperationRegistry['research.search'].output;
 const evidence={query:'Public information',results:[],credits:1,requestId:'fixture-request_123',observedAt:stamp,untrusted:true};
 assert.ok(output.safeParse(evidence).success);
 const {requestId,...missing}=evidence;
 assert.equal(output.safeParse(missing).success,false);
 for(const value of ['',requestId+'\n','x'.repeat(257),'id with space'])assert.equal(output.safeParse({...evidence,requestId:value}).success,false);
});
