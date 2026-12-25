import { createRemoteJWKSet,customFetch,errors,jwtVerify } from 'jose';
import type { FetchImplementation,JWTVerifyGetKey } from 'jose';
import type { Principal } from '../../infrastructure/database.js';
import { Fault } from '../../http/errors.js';

export interface AuthConfig {issuer:string;jwksUrl:string;audience:string;tokenType:string}
const clockTolerance=5;
const maximumJwksBytes=64*1024;

function validText(value:string,maximum:number):boolean{
 return typeof value==='string'&&value.length>0&&value.length<=maximum&&!/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}
function httpsUrl(value:string,issuer:boolean):URL{
 if(!validText(value,2048)||!value.startsWith('https://')||value.includes('\\')||value.includes('#')||(issuer&&value.includes('?')))throw new Error('Invalid OIDC configuration');
 let url:URL;
 try{url=new URL(value);}catch{throw new Error('Invalid OIDC configuration');}
 if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid OIDC configuration');
 return url;
}
function validateConfig(config:AuthConfig):URL{
 httpsUrl(config.issuer,true);
 const jwks=httpsUrl(config.jwksUrl,false);
 if(!validText(config.audience,2048)||!validText(config.tokenType,128))throw new Error('Invalid OIDC configuration');
 return jwks;
}

// JOSE provides a four-second AbortSignal and forbids redirects. Enforce a
// decoded-byte limit too: Content-Length can be absent or describe compressed data.
class KeyUnavailable extends Error{}
const readJwks:FetchImplementation=async(url,options)=>{
 const response=await fetch(url,options);
 if(response.status!==200||!response.body){
  await response.body?.cancel();
  throw new Error('OIDC key request failed');
 }
 const reader=response.body.getReader();
 const chunks:Uint8Array[]=[];
 let size=0,complete=false;
 try{
  for(;;){
   const result=await reader.read();
   if(result.done){complete=true;break;}
   size+=result.value.length;
   if(size>maximumJwksBytes)throw new Error('OIDC key response exceeds limit');
   chunks.push(result.value);
  }
 }finally{
  try{if(!complete)await reader.cancel();}
  finally{reader.releaseLock();}
 }
 const body=new Uint8Array(size);
 let offset=0;
 for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
 // Classify malformed provider JSON as provider unavailability before JOSE
 // performs its own authoritative key-set and signature checks.
 JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
 return new Response(body,{status:200});
};
const boundedJwksFetch:FetchImplementation=async(url,options)=>{
 try{return await readJwks(url,options);}
 catch{throw new KeyUnavailable('OIDC key request failed');}
};

export function createVerifier(config:AuthConfig){
 const jwks=validateConfig(config);
 const keys=createRemoteJWKSet(jwks,{timeoutDuration:4000,cooldownDuration:30000,cacheMaxAge:300000,[customFetch]:boundedJwksFetch});
 return tokenVerifier(config,keys);
}
// The production factory always uses the configured remote JWKS. Tests may supply a signing key.
export function tokenVerifier(config:AuthConfig,keys:JWTVerifyGetKey){
 validateConfig(config);
 const {issuer,audience,tokenType}=config;
 return async (authorization:string|undefined):Promise<Principal>=>{
  if(typeof authorization!=='string'||authorization.length>16384||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization))throw new Fault('UNAUTHENTICATED');
  try{
   const {payload}=await jwtVerify(authorization.slice(7),keys,{issuer,audience,algorithms:['RS256'],typ:tokenType,requiredClaims:['exp','sub','iat'],clockTolerance});
   const {sub,iat,exp,nbf,aud}=payload;
   // JSON can parse out-of-range exponent notation into Infinity. Reject
   // nonfinite dates and impossible claim ordering, not just expired tokens.
   if(typeof iat!=='number'||!Number.isFinite(iat)||iat<0||iat>Math.floor(Date.now()/1000)+clockTolerance||
      typeof exp!=='number'||!Number.isFinite(exp)||exp<=iat||
      (nbf!==undefined&&(typeof nbf!=='number'||!Number.isFinite(nbf)||nbf<0||nbf>=exp)))throw new Fault('UNAUTHENTICATED');
   if(Array.isArray(aud)&&aud.some(value=>typeof value!=='string'||!value.trim()))throw new Fault('UNAUTHENTICATED');
   // Reject malformed UTF-16 before database UTF-8 encoding could conflate
   // two different signed subjects. Preserve valid subjects byte-for-byte.
   if(typeof sub!=='string'||!sub.trim()||sub.length>255||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(sub))throw new Fault('UNAUTHENTICATED');
   return {issuer,subject:sub};
  }catch(error){
   if(error instanceof KeyUnavailable||error instanceof errors.JWKSTimeout||error instanceof errors.JWKSInvalid)throw new Fault('UNAVAILABLE');
   throw new Fault('UNAUTHENTICATED');
  }
 };
}
export type Verifier=ReturnType<typeof createVerifier>;
