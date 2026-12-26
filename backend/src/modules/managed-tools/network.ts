import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP} from 'node:net';
import {checkServerIdentity} from 'node:tls';
import type {M03Json} from '@imbalance/contracts';

export type ConnectorReason='invalid_input'|'denied'|'timeout'|'rate_limited'|'provider_unavailable'|'invalid_response'|'scope_mismatch'|'unsafe_destination'|'response_too_large'|'redirect_blocked'|'budget_exhausted';
/** Typed, redacted failure. Do not copy provider body, URL, headers or native exception. */
export class ConnectorFault extends Error{
 constructor(readonly reason:ConnectorReason,readonly uncertain=false){super(reason);this.name='ConnectorFault';}
}
export interface ConnectorContext{
 credential:string|null;resource:string;signal:AbortSignal;
 /** Recheck current authority immediately before EVERY provider transport dispatch. */
 beforeDispatch?:()=>Promise<void>;
}
export interface ConnectorResult{result:M03Json;units:number;partial:boolean}
export interface WireRequest{url:URL;address:string;method:'GET'|'POST';headers:Record<string,string>;body?:string;maxBytes:number;signal:AbortSignal}
export interface WireResponse{status:number;headers:Record<string,string>;body:Buffer}
type Lookup=(hostname:string)=>Promise<readonly string[]>;
type Wire=(input:WireRequest)=>Promise<WireResponse>;
export interface SafeRequest{
 method:'GET'|'POST';headers:Record<string,string>;body?:string;maxBytes:number;signal:AbortSignal;beforeDispatch?:()=>Promise<void>;
 /** Only fixed trusted signed GitHub log download origins; never guest-supplied. */
 allowSignedQuery?:boolean;
}
export interface SafeTransport{request(url:URL,options:SafeRequest):Promise<WireResponse>}
const maxBody=1_048_576;
const deadlineMs=8_000;
const badDestination=()=>new ConnectorFault('unsafe_destination');
function inRange(ip:number,base:number,prefix:number):boolean{
 return (ip>>> (32-prefix))===(base>>> (32-prefix));
}
function ipv4Number(ip:string):number{return ip.split('.').reduce((n,x)=>n*256+Number(x),0);}
const denied4:[number,number][]=[
 ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]
].map(([base,prefix])=>[ipv4Number(String(base)),Number(prefix)]);
/** Conservative: allow only public v4 and currently allocated global-unicast v6.
 * Exclude v6 transition/mapped addresses and special purpose / documentation blocks. */
export function isPublicAddress(ip:string):boolean{
 if(isIP(ip)===4)return !denied4.some(([base,prefix])=>inRange(ipv4Number(ip),base,prefix));
 if(isIP(ip)!==6||ip.includes('.')||ip.includes('%'))return false;
 const parts=ip.split(':');const first=Number.parseInt(parts[0]??'',16);
 if(!Number.isInteger(first)||first<0x2000||first>=0x4000||first===0x2002||first===0x3fff)return false;
 if(first===0x2001){
   // IETF protocol assignments 2001:0000::/23, documentation 2001:db8::/32.
   const second=Number.parseInt(parts[1]||'0',16);
   if(second<0x0200||second===0x0db8)return false;
 }
 return true;
}
const privateSuffix=/\.(?:local|localhost|internal|lan|onion|home|test|invalid|example|alt)$/i;
const secretQuery=/(?:key|token|secret|signature|password|passwd|credential|auth|authorization|code)/i;
/** Reject URL ambiguity before WHATWG canonicalization, including explicit default port. */
export function parsePublicUrl(raw:string,allowSignedQuery=false):URL{
 if(typeof raw!=='string'||raw.length<10||raw.length>2048||!/^https:\/\//i.test(raw)||/[\s\p{Cc}\\]/u.test(raw)||raw.includes('#'))throw badDestination();
 const authority=/^https:\/\/([^/?#]+)/i.exec(raw)?.[1];
 if(!authority||/[\s:@%]/.test(authority)||authority.includes('[')||authority.includes(']'))throw badDestination();
 let url:URL;
 try{url=new URL(raw);}catch{throw badDestination();}
 const host=url.hostname;
 if(url.protocol!=='https:'||url.username||url.password||url.port||!host.includes('.')||isIP(host)!==0||host.length>253||privateSuffix.test(host)||host.endsWith('.')||host.split('.').some(label=>!(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))))throw badDestination();
 if(!allowSignedQuery&&[...url.searchParams.keys()].some(key=>secretQuery.test(key)))throw badDestination();
 return url;
}
async function abortable<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
 let onAbort:()=>void=()=>{};
 try{
  return await Promise.race([work,new Promise<never>((_,reject)=>{onAbort=()=>reject(new ConnectorFault('timeout'));signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();})]);
 }finally{signal.removeEventListener('abort',onAbort);}
}
async function defaultLookup(hostname:string):Promise<readonly string[]>{return (await lookup(hostname,{all:true,verbatim:true})).map(item=>item.address);}
function defaultWire(input:WireRequest):Promise<WireResponse>{
 return new Promise((resolve,reject)=>{
  // Direct socket to one DNS-validated public address; never second-resolve.
  // Preserve Host and SNI and explicitly check the certificate against that hostname.
  const req=request({
   hostname:input.address,port:443,method:input.method,path:input.url.pathname+input.url.search,
   servername:input.url.hostname,rejectUnauthorized:true,checkServerIdentity:(_,cert)=>checkServerIdentity(input.url.hostname,cert),
   headers:{...input.headers,host:input.url.hostname,'accept-encoding':'identity',connection:'close'},
   signal:input.signal,agent:false,maxHeaderSize:16_384
  },res=>{
   res.on('error',reject);
   const headers:Record<string,string>={};
   for(const [k,v] of Object.entries(res.headers)){
    if(Array.isArray(v)){if(k==='set-cookie')continue;res.destroy(new ConnectorFault('invalid_response'));reject(new ConnectorFault('invalid_response'));return;}
    if(v!==undefined)headers[k]=v;
   }
   const length=headers['content-length'];
   if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>input.maxBytes)){res.destroy(new ConnectorFault('response_too_large'));reject(new ConnectorFault('response_too_large'));return;}
   let n=0;const chunks:Buffer[]=[];
   res.on('aborted',()=>reject(new ConnectorFault('invalid_response')));
   res.on('data',(chunk:Buffer)=>{
    n+=chunk.length;
    if(n>input.maxBytes){res.destroy(new ConnectorFault('response_too_large'));reject(new ConnectorFault('response_too_large'));return;}
    chunks.push(chunk);
   });
   res.on('end',()=>{
    if(!res.complete||!res.statusCode){reject(new ConnectorFault('invalid_response'));return;}
    resolve({status:res.statusCode,headers,body:Buffer.concat(chunks,n)});
   });
  });
  req.on('error',reject);
  req.end(input.body);
 });
}
export function createSafeTransport(deps:{lookup?:Lookup;wire?:Wire}={}):SafeTransport{
 const resolver=deps.lookup??defaultLookup,wire=deps.wire??defaultWire;
 return {
  async request(url,options){
   const target=parsePublicUrl(url.href,options.allowSignedQuery===true);
   if(!Number.isSafeInteger(options.maxBytes)||options.maxBytes<1||options.maxBytes>maxBody||
    (options.body!==undefined&&Buffer.byteLength(options.body)>8192))throw new ConnectorFault('invalid_input');
   const signal=AbortSignal.any([options.signal,AbortSignal.timeout(deadlineMs)]);
   if(signal.aborted)throw new ConnectorFault('timeout');
   let phase:'resolve'|'authorize'|'dispatch'='resolve';
   try{
    const answers=await abortable(resolver(target.hostname),signal);
    const address=answers[0];
    if(!address||answers.length>32||answers.some(ip=>!isPublicAddress(ip)))throw badDestination();
    phase='authorize';
    if(options.beforeDispatch)await abortable(options.beforeDispatch(),signal);
    if(signal.aborted)throw new ConnectorFault('timeout');
    phase='dispatch';
    const res=await abortable(wire({url:target,address,method:options.method,headers:options.headers,
     ...(options.body===undefined?{}:{body:options.body}),maxBytes:options.maxBytes,signal}),signal);
    if(!Number.isInteger(res.status)||res.status<100||res.status>599)throw new ConnectorFault('invalid_response');
    if(!Buffer.isBuffer(res.body)||res.body.length>options.maxBytes)throw new ConnectorFault('response_too_large');
    if(res.headers['content-encoding']!==undefined&&res.headers['content-encoding'].toLowerCase()!=='identity')throw new ConnectorFault('invalid_response');
    return res;
   }catch(error){
    // POST may have been charged/accepted when the transport becomes uncertain.
    if(error instanceof ConnectorFault)throw new ConnectorFault(error.reason,error.uncertain||(phase==='dispatch'&&options.method==='POST'));
    if(signal.aborted)throw new ConnectorFault('timeout',phase==='dispatch'&&options.method==='POST');
    // A rejected authority callback must never be mapped to success or reach the wire.
    throw new ConnectorFault(phase==='authorize'?'denied':'provider_unavailable',phase==='dispatch'&&options.method==='POST');
   }
  }
 };
}
export const productionTransport=createSafeTransport();
export function expectSuccess(res:WireResponse,post=false):void{
 if(res.status===200)return;
 // A provider rejection is a known operation failure, yet a POST search may
 // lack independently established cost. Hold its reserved cost when no
 // authenticated usage receipt was returned; never silently refund it.
 if(res.status===401||res.status===403||res.status===404)throw new ConnectorFault('denied',post);
 if(res.status===402)throw new ConnectorFault('budget_exhausted',post);
 if(res.status===429)throw new ConnectorFault('rate_limited',post);
 if(res.status>=300&&res.status<=399)throw new ConnectorFault('redirect_blocked',post);
 throw new ConnectorFault('provider_unavailable',post);
}
export function decodeUtf8(body:Buffer):string{
 try{return new TextDecoder('utf-8',{fatal:true}).decode(body);}catch{throw new ConnectorFault('invalid_response');}
}

/** Reject duplicate (including escaped) object keys and excessive nesting
 * before interpreting authenticated provider evidence. JSON.parse alone silently
 * accepts duplicates. The scanner is bounded by the transport byte ceiling;
 * JSON.parse still verifies the remaining JSON grammar. */
function assertUnambiguousJson(text:string):void{
 type Frame={kind:'object';expectKey:boolean;keys:Set<string>}|{kind:'array'};
 const frames:Frame[]=[];
 let i=0,tokens=0;
 while(i<text.length){
  const c=text[i];
  if(c===' '||c==='\n'||c==='\r'||c==='\t'){i++;continue;}
  if(++tokens>250_000)throw new ConnectorFault('invalid_response');
  if(c==='"'){
   const start=i++;
   while(i<text.length&&text[i]!=='"'){
    if(text[i]==='\\')i+=2;else i++;
   }
   if(i>=text.length)throw new ConnectorFault('invalid_response');
   i++;
   const frame=frames.at(-1);
   if(frame?.kind==='object'&&frame.expectKey){
    const key:unknown=JSON.parse(text.slice(start,i));
    if(typeof key!=='string'||frame.keys.has(key)||['__proto__','prototype','constructor'].includes(key))throw new ConnectorFault('invalid_response');
    frame.keys.add(key);frame.expectKey=false;
   }
   continue;
  }
  if(c==='{'||c==='['){
   if(frames.length>=32)throw new ConnectorFault('invalid_response');
   frames.push(c==='{'?{kind:'object',expectKey:true,keys:new Set()}:{kind:'array'});i++;continue;
  }
  if(c==='}'||c===']'){
   const frame=frames.pop();if(!frame||frame.kind!==(c==='}'?'object':'array'))throw new ConnectorFault('invalid_response');
   i++;continue;
  }
  if(c===','){
   const frame=frames.at(-1);if(frame?.kind==='object')frame.expectKey=true;i++;continue;
  }
  if(c===':'){i++;continue;}
  // Primitive token; final JSON.parse validates its spelling.
  const start=i;
  while(i<text.length&&!' \n\r\t:,{[]}"'.includes(text[i]??''))i++;
  // Defensive progress guard on malformed delimiter input.
  if(i===start)throw new ConnectorFault('invalid_response');
 }
 if(frames.length!==0)throw new ConnectorFault('invalid_response');
}

export function decodeJson(res:WireResponse,post=false):unknown{
 expectSuccess(res,post);
 if(!/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(res.headers['content-type']??''))throw new ConnectorFault('invalid_response',post);
 try{
  const text=decodeUtf8(res.body);assertUnambiguousJson(text);const raw:unknown=JSON.parse(text);
  if(raw!==null&&typeof raw==='object'&&!Array.isArray(raw)&&Object.hasOwn(raw,'error'))throw new ConnectorFault('invalid_response',post);
  return raw;
 }catch{throw new ConnectorFault('invalid_response',post);}
}
export async function readPublicPage(raw:string,signal:AbortSignal,transport:SafeTransport=productionTransport,beforeDispatch?:()=>Promise<void>):Promise<{url:URL;response:WireResponse}>{
 let url=parsePublicUrl(raw);
 const seen=new Set<string>();
 for(let i=0;i<=3;i++){
  if(seen.has(url.href))throw new ConnectorFault('redirect_blocked');
  seen.add(url.href);
  const response=await transport.request(url,{method:'GET',headers:{accept:'text/plain, text/html','user-agent':'Imbalance-Research/1'},signal,maxBytes:131_072,...(beforeDispatch?{beforeDispatch}:{})});
  if([301,302,303,307,308].includes(response.status)){
   const location=response.headers.location;if(!location||i===3)throw new ConnectorFault('redirect_blocked');
   // Reject ambiguous raw redirects before relative-URL resolution.
   if(/[\\\s\p{Cc}#]/u.test(location)||location.startsWith('//'))throw badDestination();
   let next:string;
   try{next=/^[a-z][a-z0-9+.-]*:/i.test(location)?location:new URL(location,url).href;}catch{throw badDestination();}
   url=parsePublicUrl(next);continue;
  }
  expectSuccess(response);
  return {url,response};
 }
 throw new ConnectorFault('redirect_blocked');
}
