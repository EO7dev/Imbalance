/** Internal, fixed-origin Google transport. It never exposes free-form errors,
 * authorization headers or raw provider bodies to callers. */
export type GoogleFaultReason='invalid_input'|'denied'|'rate_limited'|'unavailable'|'timeout'|'invalid_response'|'unknown_outcome';
export class GoogleConnectorFault extends Error {
 constructor(readonly reason:GoogleFaultReason,readonly outcome:'failed'|'unknown'='failed'){super(reason);}
}
const tokenEndpoint='https://oauth2.googleapis.com/token';
const userinfoEndpoint='https://openidconnect.googleapis.com/v1/userinfo';
const roots=new Set(['https://gmail.googleapis.com','https://www.googleapis.com']);
const validEndpoint=(url:URL)=>url.href===tokenEndpoint||url.href===userinfoEndpoint||(
 roots.has(url.origin)&&!url.username&&!url.password&&!url.hash&&
 ((url.origin==='https://gmail.googleapis.com'&&url.pathname.startsWith('/gmail/v1/users/me/'))||
  (url.origin==='https://www.googleapis.com'&&url.pathname.startsWith('/calendar/v3/calendars/'))));
async function abortable<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise<T>((resolve,reject)=>{
  const stop=()=>{signal.removeEventListener('abort',stop);reject(new GoogleConnectorFault('timeout'));};
  signal.addEventListener('abort',stop,{once:true});
  work.then(value=>{signal.removeEventListener('abort',stop);resolve(value);},error=>{signal.removeEventListener('abort',stop);reject(error);});
  if(signal.aborted)stop();
 });
}
function parseJson(raw:string):unknown{
 // Provider objects may include extra documented metadata (later stripped by schema),
 // but duplicate names, pathological nesting and unsafe keys are rejected.
 const stack:Array<Set<string>|null>=[];
 let nodes=0;
 const tokens=/"(?:[^"\\]|\\[\s\S])*"|[{}[\],:]/g;
 for(const match of raw.matchAll(tokens)){
  const t=match[0];
  if(++nodes>16384)throw new GoogleConnectorFault('invalid_response');
  if(t==='{'||t==='['){
   stack.push(t==='{'?new Set<string>():null);
   if(stack.length>48)throw new GoogleConnectorFault('invalid_response');
  }else if(t==='}'||t===']'){
   if(stack.length===0)throw new GoogleConnectorFault('invalid_response');
   stack.pop();
  }else if(t.startsWith('"')){
   let following=(match.index??0)+t.length;
   while(following<raw.length&&/\s/.test(raw.charAt(following)))following++;
   if(raw.charAt(following)!==':')continue;
   const key:unknown=JSON.parse(t);
   const object=stack.at(-1);
   if(typeof key!=='string'||!object||object.has(key)||['__proto__','constructor','prototype'].includes(key))throw new GoogleConnectorFault('invalid_response');
   object.add(key);
  }
 }
 if(stack.length!==0)throw new GoogleConnectorFault('invalid_response');
 return JSON.parse(raw);
}
async function readJson(response:Response,limit:number,signal:AbortSignal):Promise<unknown>{
 const length=response.headers.get('content-length');
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))throw new GoogleConnectorFault('invalid_response');
 if(response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json'||!response.body)throw new GoogleConnectorFault('invalid_response');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let bytes=0,finished=false;
 try{
  for(;;){
   const next=await abortable(reader.read(),signal);
   if(next.done){finished=true;break;}
   bytes+=next.value.byteLength;
   if(bytes>limit||chunks.length>=4096)throw new GoogleConnectorFault('invalid_response');
   chunks.push(next.value);
  }
  try{return parseJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes)));}
  catch{throw new GoogleConnectorFault('invalid_response');}
 }finally{
  if(!finished)void reader.cancel().catch(()=>{/* best effort: original fault remains */});
  reader.releaseLock();
 }
}
export type GoogleTransport=typeof fetch;
export interface GoogleHttpOptions{transport?:GoogleTransport;timeoutMs?:number}
export interface GoogleRequestOptions{
 method:'GET'|'POST'; headers:Record<string,string>; body?:string; maxBytes:number;
 /** External effect or OAuth token consumption/rotation may be irreversible. */
 write:boolean;signal?:AbortSignal
}
export function createGoogleHttp(options:GoogleHttpOptions={}){
 const transport=options.transport??fetch;
 const timeout=options.timeoutMs??8000;
 if(!Number.isInteger(timeout)||timeout<10||timeout>15000)throw new GoogleConnectorFault('invalid_input');
 return async (url:URL,input:GoogleRequestOptions):Promise<unknown>=>{
  if(!validEndpoint(url)||input.maxBytes<1||input.maxBytes>262144||input.signal?.aborted)throw new GoogleConnectorFault('invalid_input');
  const deadline=AbortSignal.timeout(timeout),signal=input.signal?AbortSignal.any([deadline,input.signal]):deadline;
  let response:Response|undefined;
  try{
   response=await abortable(transport(url,{method:input.method,headers:input.headers,
    ...(input.body!==undefined?{body:input.body}:{}),signal,redirect:'manual',cache:'no-store',credentials:'omit'}),signal);
   if(response.redirected||(response.url!==''&&response.url!==url.href))throw new GoogleConnectorFault('invalid_response');
   if(!response.ok){
    // Provider-confirmed authorization and validation failures are terminal. Other
    // errors (including a calendar ID conflict) cannot prove no external effect.
    if(response.status===401||response.status===403||response.status===404)throw new GoogleConnectorFault('denied');
    if(response.status===400||response.status===422)throw new GoogleConnectorFault('invalid_input');
    if(input.write)throw new GoogleConnectorFault('unknown_outcome','unknown');
    if(response.status===429)throw new GoogleConnectorFault('rate_limited');
    throw new GoogleConnectorFault('unavailable');
   }
   const value=await readJson(response,input.maxBytes,signal);
   if(typeof value==='object'&&value!==null&&Object.hasOwn(value,'error'))throw new GoogleConnectorFault('invalid_response');
   return value;
  }catch(error){
   if(error instanceof GoogleConnectorFault&&['denied','invalid_input'].includes(error.reason))throw error;
   if(input.write)throw new GoogleConnectorFault('unknown_outcome','unknown');
   if(error instanceof GoogleConnectorFault)throw error;
   throw new GoogleConnectorFault(signal.aborted?'timeout':'unavailable');
  }finally{
   if(response?.body&&!response.bodyUsed)void response.body.cancel().catch(()=>{/* best effort: original outcome retained */});
  }
 };
}
