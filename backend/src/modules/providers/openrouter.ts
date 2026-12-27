import {M03ModelRequest,M03ModelResult} from '@imbalance/contracts';
import {z} from 'zod';
import {Fault} from '../../http/errors.js';
import {validCredential} from './vault.js';

/** A credential's metadata and model/tool-probe evidence are distinct. This port never executes a tool. */
export interface ProviderRoute{model:string;endpoint:string}
export interface ProbeEvidence {generationRef:string;promptTokens:number;completionTokens:number;totalTokens:number;costUsd:number}
export interface InferenceGateway {
 infer(secret:string,model:string,endpoint:string,input:M03ModelRequest,signal:AbortSignal,reserve:(tokens:number)=>Promise<void>):Promise<{result:M03ModelResult;generation:string;tokens:number}>;
}
export interface ProviderGateway {
  checkCredential(secret:string):Promise<void>;
  checkCompatibility(secret:string,model:string,endpoint:string):Promise<void>;
  probe(secret:string,model:string,endpoint:string,beforeDispatch?:()=>Promise<void>):Promise<ProbeEvidence>;
  configured(model:string,endpoint:string):boolean;
  routes():ReadonlyArray<ProviderRoute>;
}
export type ProviderFailureReason='invalid_credential'|'incompatible_model'|'rate_limited'|'budget_exhausted'|'provider_denied'|'provider_unavailable'|'timeout'|'invalid_response'|'route_mismatch';
export class ProviderFault extends Fault{
  constructor(readonly reason:ProviderFailureReason){
    super(reason==='invalid_credential'||reason==='incompatible_model'||reason==='provider_denied'?'INVALID_INPUT':'UNAVAILABLE');
  }
}
const base='https://openrouter.ai/api/v1';
const outputCap=64;
const dollarsPerPico=1_000_000_000_000;
const maxProbeUsd=0.01;
const fixedChallenge='imbalance-m02';
const fixedTool='imbalance_m02_probe';
// No auto/latest substitution, URLs, aliases, routing modifiers or user-injected parameters.
// :free is an advertised model variant, not a routing modifier. Exact catalog+response checks still apply.
const routeSchema=z.strictObject({
  model:z.string().max(160).regex(/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*(?::free)?$/)
    .refine(s=>!s.startsWith('openrouter/')&&!s.includes('..')),
  endpoint:z.string().max(128).regex(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_.-]*)?$/).refine(s=>!s.includes('..')),
  providerResponseName:z.string().min(1).max(120).regex(/^[\x20-\x7e]+$/).refine(s=>s.trim()===s),
  maxProbeUsd:z.number().finite().min(0).max(maxProbeUsd).default(maxProbeUsd)
});
type Route=z.infer<typeof routeSchema>;
const finite=z.number().finite();
const money=finite.nonnegative();
const keySchema=z.object({data:z.object({
  label:z.string().min(1).max(512),usage:money,limit:money.nullable(),limit_remaining:money.nullable(),
  is_management_key:z.boolean(),is_provisioning_key:z.boolean(),expires_at:z.iso.datetime({offset:true}).nullable(),
  effective_budget:z.object({remaining_usd:finite}).nullable().optional()
})});
const endpointSchema=z.object({
  // Off-route endpoint metadata is needed solely to refuse ambiguous route identification.
  tag:z.string().min(1).max(128),provider_name:z.string().min(1).max(120),
  context_length:z.number().int().min(1).max(10_000_000).optional(),
  supported_parameters:z.array(z.string().max(128)).max(128).optional(),
  // Public endpoint catalog exposes a numeric discount fraction alongside
  // string-denominated prices. Validate it, but never reduce the cost bound.
  pricing:z.object({discount:z.number().finite().min(0).max(1).optional()}).catchall(z.string().max(64))
    .refine(p=>Object.keys(p).every(k=>k.length<=64))
    .transform(({discount,...prices})=>{void discount;return prices;}).optional()
});
const catalogSchema=z.object({data:z.object({id:z.string().min(1).max(160),endpoints:z.array(endpointSchema).min(1).max(256)})});
const choiceError=z.object({error:z.unknown().optional()});
const completionSchema=z.object({
  id:z.string().regex(/^gen-[A-Za-z0-9_-]{1,240}$/),model:z.string().min(1).max(160),provider:z.string().min(1).max(120),
  choices:z.array(z.object({
    index:z.literal(0),finish_reason:z.literal('tool_calls'),
    message:z.object({role:z.literal('assistant'),content:z.union([z.literal(''),z.null()]).optional(),
      tool_calls:z.array(z.object({id:z.string().min(1).max(256),type:z.literal('function'),
        function:z.object({name:z.literal(fixedTool),arguments:z.string().max(128)})})).length(1)})
  })).length(1),
  usage:z.object({prompt_tokens:z.number().int().min(1).max(10_000_000),
    completion_tokens:z.number().int().min(1).max(outputCap),total_tokens:z.number().int().positive().max(10_000_064),cost:money})
});
function record(v:unknown):v is Record<string,unknown>{
  return typeof v==='object'&&v!==null&&!Array.isArray(v);
}
function decode<T>(schema:z.ZodType<T>,raw:unknown):T{
  const parsed=schema.safeParse(raw);
  if(!parsed.success)throw new ProviderFault('invalid_response');
  return parsed.data;
}
function parseRoutes(json:string):ReadonlyArray<Route>{
  if(typeof json!=='string'||json.length>32_768)throw new Fault('UNAVAILABLE');
  let raw:unknown;
  try{raw=JSON.parse(json);}catch{throw new Fault('UNAVAILABLE');}
  const parsed=z.array(routeSchema).min(1).max(64).safeParse(raw);
  if(!parsed.success)throw new Fault('UNAVAILABLE');
  const found=new Set<string>();
  for(const route of parsed.data){
    const k=JSON.stringify([route.model,route.endpoint]);
    if(found.has(k))throw new Fault('UNAVAILABLE');
    found.add(k);
  }
  return Object.freeze(parsed.data.map(r=>Object.freeze(r)));
}
function onError(value:unknown,status?:number):ProviderFault{
  // Never use a provider's free-form message, request metadata, body or header in an error.
  const error=record(value)?value:{};
  const metadata=record(error.metadata)?error.metadata:{};
  const type=metadata.error_type;
  const code=typeof error.code==='number'?error.code:status;
  if(status===401||code===401||type==='authentication')return new ProviderFault('invalid_credential');
  if(status===402||code===402||type==='payment_required'||((code===403||status===403)&&typeof metadata.limit_source==='string'))return new ProviderFault('budget_exhausted');
  if(status===429||code===429||type==='rate_limit_exceeded')return new ProviderFault('rate_limited');
  if(status===403||code===403||type==='permission_denied')return new ProviderFault('provider_denied');
  if(status===404||code===404)return new ProviderFault('incompatible_model');
  if(status===408||status===504||code===408||code===504||type==='timeout')return new ProviderFault('timeout');
  if(code===400||status===400)return new ProviderFault('incompatible_model');
  return new ProviderFault('provider_unavailable');
}
function refuseErrors(value:unknown):void{
  if(!record(value))throw new ProviderFault('invalid_response');
  if(Object.hasOwn(value,'error'))throw onError(value.error);
  // A provider can finish with error nested in the choice after returning HTTP 200.
  if(Array.isArray(value.choices))for(const choice of value.choices){
    if(record(choice)&&Object.hasOwn(choice,'error')){
      const candidate=choiceError.safeParse(choice);
      if(!candidate.success)throw new ProviderFault('invalid_response');
      throw onError(candidate.data.error);
    }
    if(record(choice)&&choice.finish_reason==='error')throw new ProviderFault('provider_unavailable');
  }
}
async function raceAbort<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  // Abort independently of fetch/read honoring the signal (test transports or broken streams).
  return new Promise<T>((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(new ProviderFault('timeout'));};
    signal.addEventListener('abort',abort,{once:true});
    work.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
    if(signal.aborted)abort();
  });
}
async function readJson(response:Response,maxBytes:number,signal:AbortSignal):Promise<unknown>{
  const length=response.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>maxBytes))throw new ProviderFault('invalid_response');
  const contentType=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if(contentType!=='application/json'||!response.body)throw new ProviderFault('invalid_response');
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let received=0,complete=false;
  try{
    for(;;){
      const next=await raceAbort(reader.read(),signal);
      if(next.done){complete=true;break;}
      received+=next.value.byteLength;
      // Byte and chunk limits also bound pathological zero-length/micro-chunk streams.
      if(received>maxBytes||chunks.length>=4096)throw new ProviderFault('invalid_response');
      chunks.push(next.value);
    }
    // Reject malformed UTF-8 as well as malformed JSON. No raw parse exception leaves this boundary.
    try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,received)));}
    catch{throw new ProviderFault('invalid_response');}
  }finally{
    // Cancellation is best-effort; the original timeout/invalid-response fault is never suppressed.
    if(!complete)void reader.cancel().catch(()=>{/* discard provider cleanup failure, not the original fault */});
    reader.releaseLock();
  }
}
function picoPrice(value:string|undefined,optional=false):bigint{
  if(value===undefined&&optional)return 0n;
  if(typeof value!=='string'||!/^\d{1,9}(?:\.\d{1,12})?$/.test(value))throw new ProviderFault('invalid_response');
  const [whole,fraction='']=value.split('.');
  if(whole===undefined)throw new ProviderFault('invalid_response');
  return BigInt(whole)*BigInt(dollarsPerPico)+BigInt(fraction.padEnd(12,'0'));
}
function checkPricing(entry:z.infer<typeof endpointSchema>,route:Route){
  if(entry.context_length===undefined||!entry.pricing)throw new ProviderFault('invalid_response');
  const pricing=entry.pricing;
  const prompt=picoPrice(pricing.prompt),completion=picoPrice(pricing.completion),request=picoPrice(pricing.request,true);
  // A text-only probe sends no images, web search or external context. Uncapped text surcharges are denied.
  for(const field of ['input_cache_write','input_cache_read','internal_reasoning']){
    if(picoPrice(pricing[field],true)>(field==='internal_reasoning'?completion:prompt))throw new ProviderFault('budget_exhausted');
  }
  // Only documented standard text pricing and unused modality fields are known.
  // An unknown nonzero component might represent a surcharge; fail closed.
  const known=new Set(['prompt','completion','request','input_cache_write','input_cache_read','internal_reasoning','image','image_token','image_output','audio','audio_output','web_search']);
  for(const [field,value] of Object.entries(pricing))if(!known.has(field)&&picoPrice(value)>0n)throw new ProviderFault('budget_exhausted');
  const budget=BigInt(Math.floor(route.maxProbeUsd*dollarsPerPico));
  const worst=BigInt(entry.context_length)*prompt+BigInt(outputCap)*completion+request;
  if(worst>budget)throw new ProviderFault('budget_exhausted');
  return {worstUsd:Number(worst)/dollarsPerPico,prompt:Number(prompt)/1_000_000,completion:Number(completion)/1_000_000,request:Number(request)/dollarsPerPico,contextLength:entry.context_length};
}
/** Explicit injected fetch is a transport seam for tests only. Production uses native fetch and a fixed HTTPS origin. */
export function createOpenRouterGateway(routesJson:string,fetcher:typeof fetch=fetch,timeoutMs=4000):ProviderGateway & InferenceGateway{
  const routes=parseRoutes(routesJson);
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10_000)throw new Fault('UNAVAILABLE');
  const routeFor=(model:string,endpoint:string)=>routes.find(r=>r.model===model&&r.endpoint===endpoint);
  async function request(path:string,secret:string,deadline:number,maxBytes:number,body?:unknown,signal?:AbortSignal):Promise<unknown>{
    if(!validCredential(secret))throw new ProviderFault('invalid_credential');
    const remaining=Math.ceil(deadline-performance.now());
    if(remaining<=0)throw new ProviderFault('timeout');
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),remaining);
    const cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    const url=base+path;
    try{
      signal?.throwIfAborted();
      const headers:Record<string,string>={Authorization:'Bearer '+secret,Accept:'application/json'};
      const init:RequestInit={method:body===undefined?'GET':'POST',headers,signal:controller.signal,redirect:'error',cache:'no-store',credentials:'omit'};
      if(body!==undefined){headers['Content-Type']='application/json';init.body=JSON.stringify(body);}
      const response=await raceAbort(fetcher(url,init),controller.signal);
      if(response.redirected||(response.url!==''&&response.url!==url)||response.status>=300&&response.status<400){
        if(response.body)void response.body.cancel().catch(()=>{/* no provider data leaves cleanup */});
        throw new ProviderFault('provider_unavailable');
      }
      if(!response.ok){
        // Only a bounded JSON error can distinguish a 403 budget block from another provider denial.
        if(response.status!==403){
          if(response.body)void response.body.cancel().catch(()=>{/* no provider data leaves cleanup */});
          throw onError(undefined,response.status);
        }
        let envelope:unknown;
        try{envelope=await readJson(response,maxBytes,controller.signal);}
        catch(error){if(error instanceof ProviderFault&&error.reason==='timeout')throw error;throw onError(undefined,response.status);}
        throw onError(record(envelope)?envelope.error:undefined,response.status);
      }
      if(response.status!==200)throw new ProviderFault('invalid_response');
      const result=await readJson(response,maxBytes,controller.signal);
      refuseErrors(result);
      return result;
    }catch(error){
      if(error instanceof ProviderFault)throw error;
      if(controller.signal.aborted)throw new ProviderFault('timeout');
      throw new ProviderFault('provider_unavailable');
    }finally{signal?.removeEventListener('abort',cancel);clearTimeout(timer);controller.abort();}
  }
  async function metadata(secret:string,deadline:number){
    const result=decode(keySchema,await request('/key',secret,deadline,65_536)).data;
    if(result.is_management_key||result.is_provisioning_key||(result.expires_at!==null&&Date.parse(result.expires_at)<=Date.now()))throw new ProviderFault('invalid_credential');
    // A finite cap with an unknown remainder or inconsistent metadata cannot prove affordability.
    if((result.limit===null)!==(result.limit_remaining===null)||(result.limit!==null&&result.limit_remaining!==null&&result.limit_remaining>result.limit))throw new ProviderFault('invalid_response');
    return result;
  }
  async function compatible(secret:string,model:string,endpoint:string,deadline:number){
    const route=routeFor(model,endpoint);
    if(!route)throw new ProviderFault('incompatible_model');
    const key=await metadata(secret,deadline);
    if((key.limit_remaining!==null&&key.limit_remaining<=0)||(key.effective_budget&&key.effective_budget.remaining_usd<=0))throw new ProviderFault('budget_exhausted');
    const [author,slug]=model.split('/');
    if(!author||!slug)throw new ProviderFault('incompatible_model');
    const catalog=decode(catalogSchema,await request('/models/'+encodeURIComponent(author)+'/'+encodeURIComponent(slug)+'/endpoints',secret,deadline,524_288)).data;
    if(catalog.id!==model)throw new ProviderFault('route_mismatch');
    const matches=catalog.endpoints.filter(e=>e.tag===endpoint);
    if(matches.length===0)throw new ProviderFault('incompatible_model');
    if(matches.length!==1)throw new ProviderFault('route_mismatch');
    const target=matches[0];
    if(!target||target.provider_name!==route.providerResponseName)throw new ProviderFault('route_mismatch');
    // OpenRouter can match an unqualified base slug to variants and returns only a provider name.
    // A name shared by another catalog tag cannot prove which endpoint responded. Refuse ambiguity.
    if(catalog.endpoints.some(e=>e!==target&&(e.tag.startsWith(endpoint+'/')||e.provider_name.toLowerCase()===target.provider_name.toLowerCase())))throw new ProviderFault('route_mismatch');
    if(!target.supported_parameters||!['tools','tool_choice','max_tokens'].every(p=>target.supported_parameters?.includes(p)))throw new ProviderFault('incompatible_model');
    const price=checkPricing(target,route);
    if((key.limit_remaining!==null&&key.limit_remaining<price.worstUsd)||(key.effective_budget&&key.effective_budget.remaining_usd<price.worstUsd))throw new ProviderFault('budget_exhausted');
    return {route,price};
  }
  async function probe(secret:string,model:string,endpoint:string,beforeDispatch?:()=>Promise<void>){
    // Single deadline spans metadata, capability inspection and exactly one inference.
    const deadline=performance.now()+timeoutMs;
    const {route,price}=await compatible(secret,model,endpoint,deadline);
    const payload={
      model,stream:false,max_tokens:outputCap,
      messages:[{role:'user',content:'Return only the requested inert tool proposal with challenge imbalance-m02.'}],
      tools:[{type:'function',function:{name:fixedTool,description:'An inert compatibility marker. No external effect.',parameters:{type:'object',properties:{challenge:{type:'string',enum:[fixedChallenge]}},required:['challenge'],additionalProperties:false}}}],
      tool_choice:{type:'function',function:{name:fixedTool}},
      // No named fallback chain: OpenRouter documents a private-endpoint exception with order.
      provider:{only:[endpoint],allow_fallbacks:false,require_parameters:true,data_collection:'deny',max_price:{prompt:price.prompt,completion:price.completion,request:price.request}}
    };
    // The API supplies an authority/credential revision recheck after both non-chargeable
    // metadata calls. A rejected or timed-out check must not reach the inference endpoint.
    if(beforeDispatch){
      const remaining=Math.ceil(deadline-performance.now());
      if(remaining<=0)throw new ProviderFault('timeout');
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),remaining);
      try{await raceAbort(beforeDispatch(),controller.signal);}
      finally{clearTimeout(timer);controller.abort();}
    }
    const raw=await request('/chat/completions',secret,deadline,65_536,payload);
    if(!record(raw)||raw.model!==model||raw.provider!==route.providerResponseName)throw new ProviderFault('route_mismatch');
    const result=decode(completionSchema,raw);
    const args=result.choices[0]?.message.tool_calls[0]?.function.arguments;
    // Only the one fixed literal is permitted; reject duplicate JSON keys or extra arguments.
    if(!args||!/^\s*\{\s*"challenge"\s*:\s*"imbalance-m02"\s*\}\s*$/.test(args))throw new ProviderFault('invalid_response');
    const usage=result.usage;
    if(usage.total_tokens!==usage.prompt_tokens+usage.completion_tokens||usage.prompt_tokens>price.contextLength)throw new ProviderFault('invalid_response');
    if(usage.cost>route.maxProbeUsd||usage.cost>price.worstUsd)throw new ProviderFault('budget_exhausted');
    // Evidence is solely the valid proposal. It is deliberately never dispatched.
    if(result.id.includes(secret))throw new ProviderFault('invalid_response');
    return {generationRef:result.id,promptTokens:usage.prompt_tokens,completionTokens:usage.completion_tokens,totalTokens:usage.total_tokens,costUsd:usage.cost};
  }
  const infer:InferenceGateway['infer']=async(secret,model,endpoint,rawInput,signal,reserve)=>{
    const input=M03ModelRequest.parse(rawInput);
    signal.throwIfAborted();
    const deadline=performance.now()+timeoutMs;
    const {route,price}=await compatible(secret,model,endpoint,deadline);
    if(price.prompt!==0||price.completion!==0||price.request!==0||input.maxOutputTokens>=price.contextLength)
      throw new ProviderFault('budget_exhausted');
    signal.throwIfAborted();
    await reserve(price.contextLength+input.maxOutputTokens);
    const raw=await request('/chat/completions',secret,deadline,262144,{
      model,messages:input.messages,max_tokens:input.maxOutputTokens,stream:false,
      provider:{only:[endpoint],allow_fallbacks:false,require_parameters:true,data_collection:'deny',max_price:{prompt:0,completion:0,request:0}}
    },signal);
    const reply=decode(completionSchema.extend({
      choices:z.tuple([z.object({index:z.literal(0),finish_reason:z.literal('stop'),
        message:z.object({role:z.literal('assistant'),content:z.string().min(1),tool_calls:z.never().optional()})})]),
      usage:completionSchema.shape.usage.extend({completion_tokens:z.number().int().positive().max(input.maxOutputTokens),cost:z.literal(0),is_byok:z.literal(false).optional()})
    }),raw);
    const u=reply.usage;
    const text=reply.choices[0].message.content;
    if(reply.model!==model||reply.provider!==route.providerResponseName)throw new ProviderFault('route_mismatch');
    if(reply.id.includes(secret)||text.includes(secret)||u.prompt_tokens+u.completion_tokens!==u.total_tokens||u.prompt_tokens>price.contextLength)
      throw new ProviderFault('invalid_response');
    return {result:M03ModelResult.parse({text,toolProposals:[]}),tokens:u.total_tokens,generation:reply.id};
  };
  return Object.freeze({
    infer,
    configured:(model:string,endpoint:string)=>routeFor(model,endpoint)!==undefined,
    routes:()=>Object.freeze(routes.map(({model,endpoint})=>Object.freeze({model,endpoint}))),
    checkCredential:async(secret:string)=>{await metadata(secret,performance.now()+timeoutMs);},
    checkCompatibility:async(secret:string,model:string,endpoint:string)=>{await compatible(secret,model,endpoint,performance.now()+timeoutMs);},
    probe
  });
}
