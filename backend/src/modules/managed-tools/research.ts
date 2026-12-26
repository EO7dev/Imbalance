import {z} from 'zod';
import {M04OperationRegistry,M03Json} from '@imbalance/contracts';
import {ConnectorFault,decodeJson,decodeUtf8,parsePublicUrl,productionTransport,readPublicPage} from './network.js';
import type {ConnectorContext,ConnectorResult,SafeTransport} from './network.js';
import {boundedText,extractHtmlText,redactExternalText} from './text.js';

const searchResponse=z.object({
 query:z.string().max(512),results:z.array(z.object({url:z.string().max(2048),title:z.string().max(4096),content:z.string().max(16_384)})).max(10),
 usage:z.object({credits:z.literal(1)}),request_id:z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/)
});
function validEvidence(operation:'research.search'|'research.fetch',result:unknown,uncertain=false){
 if(!M04OperationRegistry[operation].output.safeParse(result).success||!M03Json.safeParse(result).success)throw new ConnectorFault('invalid_response',uncertain);
 return M03Json.parse(result);
}
function obviousSensitiveQuery(query:string,credential:string):boolean{
 return redactExternalText(query,credential).redacted||
  /\b[^\s@]+@[^\s@]+\.[^\s@]+\b|\b(?:private key|social security number|passport number|home address|medical record|credit card number)\b/i.test(query)||
  /(?:^|\s)\+?\d[\d(). -]{8,}\d(?:$|\s)/.test(query);
}
function requiredCredential(ctx:ConnectorContext):string{
 const token=ctx.credential;
 if(!token||token.length<8||token.length>4096||/[^\x21-\x7e]/.test(token))throw new ConnectorFault('denied');
 return token;
}
/** Only deterministic read operations. The caller is the canonical managed
 * capability gateway and supplies the trusted grant resource and credentials.
 * Search consumes exactly the observed Tavily basic-search credit; ambiguous
 * usage is held by the gateway. No generated answers or autonomous strategy. */
export async function executeResearch(operation:'research.search'|'research.fetch',args:unknown,ctx:ConnectorContext,transport:SafeTransport=productionTransport):Promise<ConnectorResult>{
 if(ctx.resource!=='public-web')throw new ConnectorFault('denied');
 const signal=AbortSignal.any([ctx.signal,AbortSignal.timeout(16_000)]);
 if(signal.aborted)throw new ConnectorFault('timeout');
 if(operation==='research.search'){
  const checked=M04OperationRegistry[operation].input.safeParse(args);
  if(!checked.success)throw new ConnectorFault('invalid_input');
  const {query,limit}=checked.data,token=requiredCredential(ctx);
  if(obviousSensitiveQuery(query,token))throw new ConnectorFault('invalid_input');
  const response=await transport.request(new URL('https://api.tavily.com/search'),{
   method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json'},
   body:JSON.stringify({query,search_depth:'basic',auto_parameters:false,chunks_per_source:1,max_results:limit,include_answer:false,include_raw_content:false,include_images:false,include_usage:true}),
   maxBytes:131_072,signal,...(ctx.beforeDispatch?{beforeDispatch:ctx.beforeDispatch}:{})
  });
  const decoded=searchResponse.safeParse(decodeJson(response,true));
  if(!decoded.success||decoded.data.query!==query||decoded.data.results.length>limit)throw new ConnectorFault('invalid_response',true);
  const seen=new Set<string>();
  let partial=false;
  const results=decoded.data.results.map(item=>{
   let url:URL;try{url=parsePublicUrl(item.url);}catch{throw new ConnectorFault('invalid_response',true);}
   if(seen.has(url.href)||url.href.includes(token))throw new ConnectorFault('invalid_response',true);
   seen.add(url.href);
   const title=redactExternalText(item.title,token),content=redactExternalText(item.content,token);
   const cappedTitle=boundedText(title.text.replace(/[\t\r\n]+/g,' '),256),snippet=boundedText(content.text,1024);
   partial ||=title.redacted||content.redacted||cappedTitle.truncated||snippet.truncated;
   return {url:url.href,title:cappedTitle.text,snippet:snippet.text};
  });
  const observation={query,requestId:decoded.data.request_id,credits:decoded.data.usage.credits,observedAt:new Date().toISOString(),untrusted:true as const};
  // Keep headroom for the receipt/envelope inside the bounded M03 wire frame.
  while(Buffer.byteLength(JSON.stringify({...observation,results}))>28_000&&results.length>0){results.pop();partial=true;}
  const result=validEvidence(operation,{...observation,results},true);
  if(redactExternalText(decoded.data.request_id,token).redacted||JSON.stringify(result).includes(token))throw new ConnectorFault('invalid_response',true);
  return {result,units:decoded.data.usage.credits,partial};
 }
 const checked=M04OperationRegistry[operation].input.safeParse(args);
 if(!checked.success)throw new ConnectorFault('invalid_input');
 let calls=0;
 const counted:SafeTransport={request(url,options){calls++;return transport.request(url,options);}};
 if(redactExternalText(checked.data.url,ctx.credential).redacted)throw new ConnectorFault('invalid_input');
 const {url,response}=await readPublicPage(checked.data.url,signal,counted,ctx.beforeDispatch);
 if(redactExternalText(url.href,ctx.credential).redacted)throw new ConnectorFault('invalid_response');
 const contentType=response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
 if(contentType!=='text/html'&&contentType!=='text/plain')throw new ConnectorFault('invalid_response');
 const charset=/charset\s*=\s*["']?([^;"'\s]+)/i.exec(response.headers['content-type']??'')?.[1];
 if(charset&&!['utf-8','utf8','us-ascii'].includes(charset.toLowerCase()))throw new ConnectorFault('invalid_response');
 const raw=decodeUtf8(response.body);
 const clean=redactExternalText(contentType==='text/html'?extractHtmlText(raw):raw,ctx.credential);
 const capped=boundedText(clean.text,13_000);
 const truncated=capped.truncated;
 const result=validEvidence(operation,{url:url.href,contentType,text:capped.text,truncated,observedAt:new Date().toISOString(),untrusted:true});
 return {result,units:calls,partial:truncated||clean.redacted};
}
