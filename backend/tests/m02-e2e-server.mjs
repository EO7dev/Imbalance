// Test harness only. Real API + DB + OIDC; deterministic upstream transport.
// Cannot be selected by production entrypoint or environment variables alone.
import {randomBytes} from 'node:crypto';
import {URL} from 'node:url';
import {createDatabase} from '../dist/infrastructure/database.js';
import {createVerifier} from '../dist/modules/identity/auth.js';
import {buildServer} from '../dist/http/server.js';
import {createCredentialVault,createOpenRouterGateway} from '../dist/modules/providers/index.js';
const address=new URL(process.env.DATABASE_URL??'invalid:');
if(process.env.IMBALANCE_E2E_TEST!=='1'||process.env.IMBALANCE_M02_E2E!=='1'||address.username!=='imbalance_app'||!['localhost','127.0.0.1'].includes(address.hostname)||address.pathname!=='/imbalance'||process.env.OIDC_ISSUER!=='https://127.0.0.1:3443')throw new Error('M02 disposable fixture only');
const model='fixture/tool-model',endpoint='fixture/test',providerResponseName='Fixture';
const fetcher=async(input,init)=>{
 const token=new globalThis.Headers(init?.headers).get('authorization');
 if(!token?.startsWith('Bearer synthetic-credential-'))return globalThis.Response.json({error:{code:401}},{status:401});
 if(String(input)==='https://openrouter.ai/api/v1/key')return globalThis.Response.json({data:{label:'fixture',usage:0,limit:1,limit_remaining:1,is_management_key:false,is_provisioning_key:false,expires_at:null}});
 if(String(input)==='https://openrouter.ai/api/v1/models/fixture/tool-model/endpoints')return globalThis.Response.json({data:{id:model,endpoints:[{tag:endpoint,provider_name:providerResponseName,context_length:4096,pricing:{prompt:'0',completion:'0',request:'0'},supported_parameters:['tools','tool_choice','max_tokens']}]}});
 if(String(input)==='https://openrouter.ai/api/v1/chat/completions')return globalThis.Response.json({id:'gen-fixture',model,provider:providerResponseName,choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'call-fixture',type:'function',function:{name:'imbalance_m02_probe',arguments:'{"challenge":"imbalance-m02"}'}}]}}],usage:{prompt_tokens:100,completion_tokens:12,total_tokens:112,cost:0}});
 throw new Error('Unexpected fixture provider path');
};
const gateway=createOpenRouterGateway(JSON.stringify([{model,endpoint,providerResponseName,maxProbeUsd:0}]),fetcher);
const vault=createCredentialVault(JSON.stringify({test1:randomBytes(32).toString('base64url')}),'test1');
const db=createDatabase(address.toString());await db.check();
const verify=createVerifier({issuer:process.env.OIDC_ISSUER,jwksUrl:process.env.OIDC_JWKS_URL,audience:process.env.OIDC_AUDIENCE,tokenType:'at+jwt'});
const app=buildServer(db,verify,{vault,gateway});
// Safe fixture-only diagnostics distinguish rate-limiting from provider
// unavailability; no request bodies, identifiers, headers or tokens logged.
app.addHook('onResponse',async (request,reply)=>{
 if(reply.getHeader('retry-after')!==undefined) console.log(JSON.stringify({fixture:'rate-limit',method:request.method,route:request.routeOptions.url,status:reply.statusCode}));
 else if(request.routeOptions.url?.endsWith('/experience-adoption')&&request.method==='POST') console.log(JSON.stringify({fixture:'experience-adoption',status:reply.statusCode}));
});
await app.listen({host:'127.0.0.1',port:3001});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void app.close().catch(()=>{process.exitCode=1}));
