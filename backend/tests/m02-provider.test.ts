import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCredentialVault,createOpenRouterGateway,ProviderFault} from '../src/modules/providers/index.js';
import type {ProviderFailureReason} from '../src/modules/providers/index.js';

const secret='synthetic-inference-token-not-a-real-key';
const model='sample/review-model';
const endpoint='sample-provider/tier';
const responseName='Sample Provider Tier';
const rules=JSON.stringify([{model,endpoint,providerResponseName:responseName,maxProbeUsd:0.01}]);
const keyData={data:{label:'synthetic',is_management_key:false,is_provisioning_key:false,usage:0,limit:1,limit_remaining:1,expires_at:null,effective_budget:null}};
const endpointData={tag:endpoint,provider_name:responseName,context_length:4096,pricing:{prompt:'0',completion:'0',request:'0'},supported_parameters:['tools','tool_choice','max_tokens']};
const catalog={data:{id:model,endpoints:[endpointData]}};
const proposal={id:'call-fixture',type:'function',function:{name:'imbalance_m02_probe',arguments:'{"challenge":"imbalance-m02"}'}};
const completion={id:'gen-fixture',model,provider:responseName,choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[proposal]}}],usage:{prompt_tokens:100,completion_tokens:12,total_tokens:112,cost:0}};
const json=(value:unknown,status=200)=>Response.json(value,{status});
const cause=(reason:ProviderFailureReason)=>(error:unknown)=>error instanceof ProviderFault&&error.reason===reason&&!error.message.includes(secret);
function fixtures(responses:Array<Response|Error>){
 const called:{url:string,init:RequestInit|undefined}[]=[];
 const fetcher:typeof fetch=async(input,init)=>{
  called.push({url:String(input),init});
  const next=responses.shift();
  assert.ok(next,'Unexpected provider request');
  if(next instanceof Error)throw next;
  return next;
 };
 return {fetcher,called};
}

test('gateway rejects malformed/duplicate/hidden fallback configuration before network',()=>{
 for(const invalid of ['','[]','{}',JSON.stringify([{model:'openrouter/auto',endpoint,providerResponseName:responseName}]),JSON.stringify([{model:'https://evil.invalid/path',endpoint,providerResponseName:responseName}]),JSON.stringify([{model,endpoint:'https://evil.invalid',providerResponseName:responseName}]),JSON.stringify([{model:'sample/model:online',endpoint,providerResponseName:responseName}]),JSON.stringify([{model,endpoint,providerResponseName:responseName,baseUrl:'https://evil.invalid'}]),JSON.stringify([{model,endpoint,providerResponseName:responseName},{model,endpoint,providerResponseName:responseName}]),JSON.stringify([{model,endpoint,providerResponseName:responseName,maxProbeUsd:1}])]){
  assert.throws(()=>createOpenRouterGateway(invalid));
 }
});

test('metadata status, provider rejection and HTTP 200 error envelopes fail without copying raw provider text',async()=>{
 const cases:[Response|Error,ProviderFailureReason][]=[
  [json({message:secret},401),'invalid_credential'],[json({message:secret},429),'rate_limited'],
  [json({message:secret},402),'budget_exhausted'],[json({message:secret},503),'provider_unavailable'],
  [json({error:{code:401,message:secret}},200),'invalid_credential'],
  [json({error:{code:503,message:secret}},200),'provider_unavailable'],
  [json({data:{usage:0}}),'invalid_response'],
  [json({data:{...keyData.data,limit:1,limit_remaining:null}}),'invalid_response'],
  [json({data:{...keyData.data,limit:1,limit_remaining:2}}),'invalid_response'],
  [json({data:{...keyData.data,is_management_key:true}}),'invalid_credential'],
  [json({data:{...keyData.data,is_provisioning_key:true}}),'invalid_credential'],
  [json({data:{...keyData.data,expires_at:'2020-01-01T00:00:00Z'}}),'invalid_credential'],
  [new Error(secret),'provider_unavailable'],
  [new Response('',{status:302,headers:{location:'https://evil.invalid'}}),'provider_unavailable'],
  [new Response('a'.repeat(65_537),{headers:{'Content-Type':'application/json'}}),'invalid_response'],
  [new Response('{bad',{headers:{'Content-Type':'application/json'}}),'invalid_response']
 ];
 for(const [reply,reason] of cases){
  const f=fixtures([reply]);
  const gateway=createOpenRouterGateway(rules,f.fetcher);
  await assert.rejects(gateway.checkCredential(secret),cause(reason));
  assert.equal(f.called.length,1);
  assert.equal(f.called[0]?.init?.redirect,'error');
 }
 const f=fixtures([]);
 await assert.rejects(createOpenRouterGateway(rules,f.fetcher).checkCredential(secret+'\r\nX-Injected: true'),cause('invalid_credential'));
 assert.equal(f.called.length,0);
});

test('probe refuses unauthorized model/endpoint, unavailable catalog capability and ambiguous provider evidence before inference',async()=>{
 const unconfigured=fixtures([]);
 const gateway=createOpenRouterGateway(rules,unconfigured.fetcher);
 assert.equal(gateway.configured(model,'wrong'),false);
 await assert.rejects(gateway.probe(secret,model,'wrong'),cause('incompatible_model'));
 assert.equal(unconfigured.called.length,0);
 const baseRoute=JSON.stringify([{model,endpoint:'sample-provider',providerResponseName:responseName}]);
 const variant=fixtures([json(keyData),json({data:{id:model,endpoints:[{...endpointData,tag:'sample-provider'},{...endpointData,provider_name:'Another Variant'}]}})]);
 await assert.rejects(createOpenRouterGateway(baseRoute,variant.fetcher).probe(secret,model,'sample-provider'),cause('route_mismatch'));
 assert.equal(variant.called.length,2);
 const cases:[unknown,ProviderFailureReason][]=[
  [{data:{id:'other/model',endpoints:[endpointData]}},'route_mismatch'],
  [{data:{id:model,endpoints:[{...endpointData,tag:'wrong'}]}},'incompatible_model'],
  [{data:{id:model,endpoints:[{...endpointData,provider_name:'wrong'}]}},'route_mismatch'],
  [{data:{id:model,endpoints:[{...endpointData,supported_parameters:['tools']}]}} ,'incompatible_model'],
  [{data:{id:model,endpoints:[endpointData,{...endpointData,tag:'sample-provider/other'}]}},'route_mismatch'],
  [{data:{id:model,endpoints:[endpointData,endpointData]}},'route_mismatch'],
  [{data:{id:model,endpoints:[{...endpointData,pricing:{prompt:'1',completion:'0'}}]}},'budget_exhausted'],
  [{data:{id:model,endpoints:[{...endpointData,pricing:{prompt:'0',completion:'0',unexpected_surcharge:'0.01'}}]}},'budget_exhausted'],
  [{data:{id:model,endpoints:[{...endpointData,pricing:{prompt:'NaN',completion:'0'}}]}},'invalid_response']
 ];
 for(const [body,reason] of cases){
  const f=fixtures([json(keyData),json(body)]);
  await assert.rejects(createOpenRouterGateway(rules,f.fetcher).probe(secret,model,endpoint),cause(reason));
  assert.equal(f.called.length,2);
 }
 const f=fixtures([json({data:{...keyData.data,limit_remaining:0}}),json(catalog)]);
 await assert.rejects(createOpenRouterGateway(rules,f.fetcher).probe(secret,model,endpoint),cause('budget_exhausted'));
 assert.equal(f.called.length,1);
});

test('probe rejects HTTP 200 errors, wrong route/model, nested error, invalid/multiple proposals, truncation and missing usage',async()=>{
 const cases:[unknown,ProviderFailureReason][]=[
  [{error:{code:429,message:secret}},'rate_limited'],
  [{...completion,model:'other/model'},'route_mismatch'],
  [{...completion,provider:'Wrong'},'route_mismatch'],
  [{...completion,choices:[{...completion.choices[0],error:{code:503,message:secret}}]},'provider_unavailable'],
  [{...completion,choices:[{...completion.choices[0],finish_reason:'length'}]},'invalid_response'],
  [{...completion,choices:[{...completion.choices[0],finish_reason:'stop'}]},'invalid_response'],
  [{...completion,choices:[{...completion.choices[0],message:{role:'assistant',content:null,tool_calls:[proposal,proposal]}}]},'invalid_response'],
  [{...completion,choices:[{...completion.choices[0],message:{role:'assistant',content:null,tool_calls:[{...proposal,function:{name:'not-the-inert-tool',arguments:'{}'}}]}}]},'invalid_response'],
  [{...completion,choices:[{...completion.choices[0],message:{role:'assistant',content:null,tool_calls:[{...proposal,function:{...proposal.function,arguments:'{"challenge":"imbalance-m02","extra":true}'}}]}}]},'invalid_response'],
  [{...completion,usage:undefined},'invalid_response'],
  [{...completion,usage:{...completion.usage,cost:1}},'budget_exhausted']
 ];
 for(const [body,reason] of cases){
  const f=fixtures([json(keyData),json(catalog),json(body)]);
  await assert.rejects(createOpenRouterGateway(rules,f.fetcher).probe(secret,model,endpoint),cause(reason));
  assert.equal(f.called.length,3);
 }
});

test('probe uses bounded exact request, no fallback paths, and requires a valid inert tool proposal with usage',async()=>{
 const f=fixtures([json(keyData),json(catalog),json(completion)]);
 const gateway=createOpenRouterGateway(rules,f.fetcher);
 assert.deepEqual(gateway.routes(),[{model,endpoint}]);
 assert.equal(gateway.configured(model,endpoint),true);
 const evidence=await gateway.probe(secret,model,endpoint);
 assert.deepEqual(evidence,{generationRef:'gen-fixture',promptTokens:100,completionTokens:12,totalTokens:112,costUsd:0});
 assert.deepEqual(f.called.map(c=>c.url),['https://openrouter.ai/api/v1/key','https://openrouter.ai/api/v1/models/sample/review-model/endpoints','https://openrouter.ai/api/v1/chat/completions']);
 for(const call of f.called){
  assert.equal(call.init?.redirect,'error');
  assert.equal(new Headers(call.init?.headers).get('authorization'),'Bearer '+secret);
 }
 const payload=JSON.parse(String(f.called[2]?.init?.body));
 assert.equal(payload.model,model);
 assert.equal(payload.stream,false);
 assert.equal(payload.max_tokens,64);
 assert.deepEqual(payload.provider.only,[endpoint]);
 assert.equal(payload.provider.allow_fallbacks,false);
 assert.equal(payload.provider.require_parameters,true);
 assert.equal(payload.provider.max_price.prompt,0);
 assert.equal(payload.provider.max_price.completion,0);
 assert.equal(payload.models,undefined);
 assert.equal(payload.provider.order,undefined);
 assert.equal(payload.plugins,undefined);
 assert.equal(JSON.stringify(payload).includes(secret),false);
 assert.equal(payload.tools.length,1);
});

test('probe rechecks current durable authority immediately before inference, and callback failure never sends',async()=>{
 const rejected=fixtures([json(keyData),json(catalog)]);
 const denied=Error('stale revision');
 let checked=false;
 await assert.rejects(createOpenRouterGateway(rules,rejected.fetcher).probe(secret,model,endpoint,async()=>{
  checked=true;
  assert.equal(rejected.called.length,2);
  throw denied;
 }),error=>error===denied);
 assert.ok(checked);
 assert.equal(rejected.called.length,2);
 const good=fixtures([json(keyData),json(catalog),json(completion)]);
 checked=false;
 await createOpenRouterGateway(rules,good.fetcher).probe(secret,model,endpoint,async()=>{
  assert.equal(good.called.length,2);
  checked=true;
 });
 assert.ok(checked);
 assert.equal(good.called.length,3);
});

test('probe has a total timeout even on a hanging provider promise',async()=>{
 const never:typeof fetch=()=>new Promise(()=>{});
 const start=Date.now();
 await assert.rejects(createOpenRouterGateway(rules,never,25).checkCredential(secret),cause('timeout'));
 assert.ok(Date.now()-start<1000);
 const stalledBody:typeof fetch=async()=>new Response(new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array([123]));}}),{headers:{'Content-Type':'application/json'}});
 await assert.rejects(createOpenRouterGateway(rules,stalledBody,25).checkCredential(secret),cause('timeout'));
});

const binding={ownerId:'00000000-0000-4000-8000-000000000001',credentialId:'00000000-0000-4000-8000-000000000002',revision:1};
const ring=JSON.stringify({v1:Buffer.alloc(32,1).toString('base64url'),v2:Buffer.alloc(32,2).toString('base64url')});
test('vault rejects absent/ambiguous/malformed keys and invalid context',()=>{
 for(const value of ['', '{}', '[]',JSON.stringify({v1:'a'}),JSON.stringify({v1:Buffer.alloc(31).toString('base64url')}),JSON.stringify({v1:Buffer.alloc(32,1).toString('base64url')+'='}),JSON.stringify({v1:Buffer.alloc(32,1).toString('base64url'),v2:Buffer.alloc(32,1).toString('base64url')})])assert.throws(()=>createCredentialVault(value,'v1'));
 const example=Buffer.alloc(32,1).toString('base64url'),other=Buffer.alloc(32,2).toString('base64url');
 assert.throws(()=>createCredentialVault('{"v1":"'+example+'","v1":"'+other+'"}','v1'));
 assert.throws(()=>createCredentialVault('{"\\u00761":"'+example+'","v1":"'+other+'"}','v1'));
 assert.throws(()=>createCredentialVault(ring,'unknown'));
 const vault=createCredentialVault(ring,'v1');
 assert.throws(()=>vault.encrypt(secret,{...binding,revision:0}));
 assert.throws(()=>vault.encrypt(secret+'\n',binding));
});

test('vault uses authenticated cipher binding to owner, credential, revision and key version',()=>{
 const vault=createCredentialVault(ring,'v1');
 const encrypted=vault.encrypt(secret,binding),second=vault.encrypt(secret,binding);
 assert.notEqual(encrypted.nonce,second.nonce);
 assert.equal(JSON.stringify(encrypted).includes(secret),false);
 assert.equal(encrypted.keyId,'v1');
 for(const invalid of [{...binding,ownerId:'00000000-0000-4000-8000-000000000003'},{...binding,credentialId:'00000000-0000-4000-8000-000000000003'},{...binding,revision:2}])assert.throws(()=>vault.decrypt(encrypted,invalid));
 for(const e of [{...encrypted,keyId:'v2'},{...encrypted,keyId:'missing'},{...encrypted,tag:Buffer.alloc(16).toString('base64url')},{...encrypted,nonce:Buffer.alloc(12).toString('base64url')},{...encrypted,ciphertext:Buffer.alloc(secret.length).toString('base64url')}])assert.throws(()=>vault.decrypt(e,binding));
 assert.equal(vault.decrypt(encrypted,binding),secret);
 const rotated=createCredentialVault(ring,'v2');
 assert.equal(rotated.decrypt(encrypted,binding),secret);
 const newEnvelope=rotated.encrypt(secret,{...binding,revision:2});
 assert.equal(newEnvelope.keyId,'v2');
 assert.equal(rotated.decrypt(newEnvelope,{...binding,revision:2}),secret);
 const retired=createCredentialVault(JSON.stringify({v2:Buffer.alloc(32,2).toString('base64url')}),'v2');
 assert.throws(()=>retired.decrypt(encrypted,binding));
});

test('keyed commitment stable for exact input, scoped to identity/version, and old key survives controlled rotation',()=>{
 const vault=createCredentialVault(ring,'v1');
 const commitment=vault.commitment(secret,binding);
 assert.match(commitment,/^[0-9a-f]{64}$/);
 assert.equal(commitment,vault.commitment(secret,binding,'v1'));
 assert.notEqual(commitment,vault.commitment(secret+'x',binding));
 assert.notEqual(commitment,vault.commitment(secret,{...binding,revision:2}));
 assert.notEqual(commitment,vault.commitment(secret,{...binding,ownerId:'00000000-0000-4000-8000-000000000003'}));
 assert.notEqual(commitment,vault.commitment(secret,binding,'v2'));
 const rotate=createCredentialVault(ring,'v2');
 assert.notEqual(rotate.commitment(secret,binding),commitment);
 assert.equal(rotate.commitment(secret,binding,'v1'),commitment);
 assert.throws(()=>rotate.commitment(secret,binding,'retired'));
});

test('activation compatibility rechecks key budget and exact live route without any inference',async()=>{
 const f=fixtures([json(keyData),json(catalog)]);
 await createOpenRouterGateway(rules,f.fetcher).checkCompatibility(secret,model,endpoint);
 assert.equal(f.called.length,2);assert.ok(!f.called.some(c=>c.url.endsWith('/chat/completions')));
 const denied=fixtures([json({...keyData,data:{...keyData.data,limit_remaining:0}})]);
 await assert.rejects(createOpenRouterGateway(rules,denied.fetcher).checkCompatibility(secret,model,endpoint),cause('budget_exhausted'));
 assert.equal(denied.called.length,1);
});

test('public OpenRouter catalog numeric discount metadata does not invalidate zero-price route or lower worst-case pricing',async()=>{
 // Observed GET /models/liquid/lfm-3-1.7b%3Afree/endpoints on 2026-12-25:
 // exact model, provider, tag, context and tools/choice/max_tokens; pricing has numeric discount:0.
 const observation={...catalog,data:{...catalog.data,endpoints:[{...endpointData,pricing:{prompt:'0',completion:'0',discount:0}}]}};
 const f=fixtures([json(keyData),json(observation)]);
 await createOpenRouterGateway(rules,f.fetcher).checkCompatibility(secret,model,endpoint);
 assert.equal(f.called.length,2);
 // Discount never reduces the bound. Permit only the documented finite fraction.
 for(const discount of [-1,2,'free']){const bad=fixtures([json(keyData),json({...catalog,data:{...catalog.data,endpoints:[{...endpointData,pricing:{prompt:'0',completion:'0',discount}}]}})]);
  await assert.rejects(createOpenRouterGateway(rules,bad.fetcher).checkCompatibility(secret,model,endpoint),cause('invalid_response'));
 }
 const paid=fixtures([json(keyData),json({...catalog,data:{...catalog.data,endpoints:[{...endpointData,pricing:{prompt:'1',completion:'0',discount:1}}]}})]);
 await assert.rejects(createOpenRouterGateway(rules,paid.fetcher).checkCompatibility(secret,model,endpoint),cause('budget_exhausted'));
});

const inference={...completion,choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'Verified response'}}]};
const input={messages:[{role:'user' as const,content:'Test'}],maxOutputTokens:32};
test('P01 reserves before dispatch and returns only validated text and usage',async()=>{
 const {fetcher,called}=fixtures([json(keyData),json(catalog),json(inference)]);
 const result=await createOpenRouterGateway(rules,fetcher).infer(secret,model,endpoint,input,new AbortController().signal,async cap=>{
  assert.equal(called.length,2);assert.equal(cap,4128);
 });
 assert.deepEqual(result,{result:{text:'Verified response',toolProposals:[]},tokens:112,generation:completion.id});
 const body=JSON.parse(String(called[2]?.init?.body));
 assert.deepEqual(body.provider.only,[endpoint]);assert.equal(body.provider.allow_fallbacks,false);
 assert.equal(body.max_tokens,32);assert.equal(JSON.stringify(body).includes(secret),false);
});
test('P01 rejects charged, substituted, truncated, leaked and inconsistent responses without retry',async()=>{
 for(const bad of [{...inference,provider:'other'},{...inference,usage:{...completion.usage,cost:1}},
 {...inference,usage:{...completion.usage,total_tokens:50}},completion,{...inference,id:'gen-'+secret},
 {...inference,choices:[{...inference.choices[0],finish_reason:'length'}]}]){
  const {fetcher,called}=fixtures([json(keyData),json(catalog),json(bad)]);
  await assert.rejects(createOpenRouterGateway(rules,fetcher).infer(secret,model,endpoint,input,new AbortController().signal,async()=>{}));
  assert.equal(called.length,3);
 }
});
test('P01 refuses paid routes, stale reservations and cancellation before inference',async()=>{
 for(const mode of ['paid','stale','cancel']){
  const ctl=new AbortController();
  const {fetcher,called}=fixtures([json(keyData),json(mode==='paid'?{data:{id:model,endpoints:[{...endpointData,pricing:{...endpointData.pricing,prompt:'0.000001'}}]}}:catalog)]);
  await assert.rejects(createOpenRouterGateway(rules,fetcher).infer(secret,model,endpoint,input,ctl.signal,async()=>{
   if(mode==='stale')throw Error('STALE');if(mode==='cancel')ctl.abort();
  }));
  assert.equal(called.length,2);
 }
});
