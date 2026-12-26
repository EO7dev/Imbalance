import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {createGoogleHttp,GoogleConnectorFault,type GoogleHttpOptions} from './google-http.js';
import {EmployerCredentialSchema,type EmployerCredential} from './vault.js';

export const GoogleOperationScopes=z.enum([
 'https://www.googleapis.com/auth/gmail.readonly',
 'https://www.googleapis.com/auth/gmail.send',
 'https://www.googleapis.com/auth/calendar.events.readonly',
 'https://www.googleapis.com/auth/calendar.events'
]);
const operationScopes=z.array(GoogleOperationScopes).min(1).max(4).refine(x=>new Set(x).size===x.length);
const identityScopes=['openid','https://www.googleapis.com/auth/userinfo.email'] as const;
const googleScopes=z.array(z.union([GoogleOperationScopes,z.literal('openid'),z.literal('https://www.googleapis.com/auth/userinfo.email')])).min(3).max(6).refine(x=>new Set(x).size===x.length);
const challenge=z.string().length(43).regex(/^[A-Za-z0-9_-]{43}$/);
const opaque=z.string().min(16).max(8192).regex(/^[A-Za-z0-9._~+/-]+={0,2}$/);
const email=z.email().max(254).regex(/^[\x21-\x7e]+$/);
const callback=z.string().max(1024).refine(s=>{
 try{
  const u=new URL(s);
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.port===''&&u.href===s&&u.pathname!=='/';
 }catch{return false;}
});
const configSchema=z.strictObject({
 clientId:z.string().min(1).max(256).regex(/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/),
 clientSecret:opaque,redirectUri:callback
});
const stateSchema=z.strictObject({
 state:challenge,verifier:challenge,redirectUri:callback,scopes:operationScopes,
 expiresAt:z.iso.datetime({offset:true})
});
const callbackSchema=z.strictObject({
 expected:stateSchema,returnedState:challenge,code:opaque,returnedRedirectUri:callback,
 /** This receipt records the caller's atomic state consumption; it is not a
  * database or authorization implementation. Only a trusted route supplies it. */
 consumedAt:z.iso.datetime({offset:true})
});
const tokenResult=z.object({
 access_token:opaque,refresh_token:opaque.optional(),expires_in:z.number().int().min(60).max(7200),
 scope:z.string().max(2048),token_type:z.string().refine(s=>s.toLowerCase()==='bearer')
});
const userinfo=z.object({sub:z.string().min(1).max(256).regex(/^[A-Za-z0-9._~-]+$/),email,email_verified:z.literal(true)});
export type GoogleOAuthConfig=z.infer<typeof configSchema>;
export type GoogleOperationScope=z.infer<typeof GoogleOperationScopes>;
export type GoogleOAuthState=z.infer<typeof stateSchema>;
export type GoogleOAuthCallback=z.infer<typeof callbackSchema>;
export interface GoogleOAuthResult{credential:EmployerCredential;accountEmail:string}
export interface GoogleOAuth {
 begin(scopes:GoogleOperationScope[]):{authorizationUrl:string;state:GoogleOAuthState};
 exchange(input:GoogleOAuthCallback,signal?:AbortSignal):Promise<GoogleOAuthResult>;
 refresh(previous:EmployerCredential,signal?:AbortSignal):Promise<GoogleOAuthResult>;
}
const eq=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const sorted=(s:readonly string[])=>[...s].sort();
function exactScopes(actual:unknown,expected:readonly string[]):string[]{
 const parsed=googleScopes.safeParse(actual);
 if(!parsed.success||JSON.stringify(sorted(parsed.data))!==JSON.stringify(sorted(expected)))throw new GoogleConnectorFault('denied');
 return sorted(parsed.data);
}
function resultParse<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_response');
 return parsed.data;
}
function ensureCredential(value:unknown):EmployerCredential{
 const parsed=EmployerCredentialSchema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_input');
 return parsed.data;
}
function grantedOperationScopes(scopes:string[]):GoogleOperationScope[]{
 const result=operationScopes.safeParse(scopes.filter(s=>!(identityScopes as readonly string[]).includes(s)));
 if(!result.success)throw new GoogleConnectorFault('denied');
 exactScopes(scopes,[...result.data,...identityScopes]);
 return result.data;
}
/** No route, live connection, or persistence here. The control plane must atomically
 * consume a tenant/actor/connection-bound state before exchange and serialize/CAS
 * OAuth refresh against the current credential revision. No shared SDK visibility. */
export function createGoogleOAuth(input:GoogleOAuthConfig,options:GoogleHttpOptions={}):GoogleOAuth{
 const cfg=configSchema.safeParse(input);
 if(!cfg.success)throw new GoogleConnectorFault('invalid_input');
 const config=cfg.data,http=createGoogleHttp(options);
 async function identity(accessToken:string,signal?:AbortSignal){
  return resultParse(userinfo,await http(new URL('https://openidconnect.googleapis.com/v1/userinfo'),{
   method:'GET',headers:{authorization:'Bearer '+accessToken,accept:'application/json'},maxBytes:8192,write:false,...(signal?{signal}:{})
  }));
 }
 async function requestToken(fields:Record<string,string>,scope:GoogleOperationScope[],previous:EmployerCredential|null,signal?:AbortSignal):Promise<GoogleOAuthResult>{
  const started=Date.now();
  const body=new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,...fields}).toString();
  const raw=await http(new URL('https://oauth2.googleapis.com/token'),{
   method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
   body,maxBytes:32768,write:true,...(signal?{signal}:{})
  });
  // A response can consume a one-time authorization code or rotate a refresh token.
  // Malformed response / missing verified identity after this point is not a retryable result.
  try{
   const result=resultParse(tokenResult,raw);
   const scopes=exactScopes(result.scope.split(' '),[...scope,...identityScopes]);
   const refreshToken=result.refresh_token??previous?.refreshToken;
   if(!refreshToken)throw new GoogleConnectorFault('denied');
   const who=await identity(result.access_token,signal);
   if(previous&&who.sub!==previous.accountId)throw new GoogleConnectorFault('denied');
   if([result.access_token,refreshToken,config.clientSecret].some(s=>who.email.includes(s)||who.sub.includes(s)))throw new GoogleConnectorFault('invalid_response');
   const credential=ensureCredential({accessToken:result.access_token,refreshToken,expiresAt:new Date(started+result.expires_in*1000).toISOString(),scopes,accountId:who.sub,accountEmail:who.email});
   return {credential,accountEmail:who.email};
  }catch{
   // Reconciliation/reconnect by the authorized human is necessary; do not replay.
   throw new GoogleConnectorFault('unknown_outcome','unknown');
  }
 }
 return Object.freeze({
  begin(scopes:GoogleOperationScope[]){
   const selected=operationScopes.safeParse(scopes);
   if(!selected.success)throw new GoogleConnectorFault('invalid_input');
   const state:GoogleOAuthState={state:randomBytes(32).toString('base64url'),verifier:randomBytes(32).toString('base64url'),
    redirectUri:config.redirectUri,scopes:selected.data,expiresAt:new Date(Date.now()+300000).toISOString()};
   const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',scope:[...state.scopes,...identityScopes].join(' '),
    state:state.state,code_challenge:createHash('sha256').update(state.verifier,'ascii').digest('base64url'),code_challenge_method:'S256',
    access_type:'offline',prompt:'consent',include_granted_scopes:'false'}).toString();
   return {authorizationUrl:url.href,state};
  },
  async exchange(input:GoogleOAuthCallback,signal?:AbortSignal){
   const parsed=callbackSchema.safeParse(input);
   if(!parsed.success)throw new GoogleConnectorFault('invalid_input');
   const {expected,returnedState,returnedRedirectUri,code,consumedAt}=parsed.data;
   const now=Date.now(),expires=Date.parse(expected.expiresAt),consumed=Date.parse(consumedAt);
   if(!eq(expected.state,returnedState)||expected.redirectUri!==config.redirectUri||returnedRedirectUri!==config.redirectUri||
    expires<=now||expires-now>300000||consumed>now||now-consumed>30000||consumed>=expires)throw new GoogleConnectorFault('denied');
   return requestToken({grant_type:'authorization_code',code,redirect_uri:config.redirectUri,code_verifier:expected.verifier},expected.scopes,null,signal);
  },
  async refresh(input:EmployerCredential,signal?:AbortSignal){
   const previous=ensureCredential(input);
   if(!previous.refreshToken||!previous.expiresAt)throw new GoogleConnectorFault('denied');
   const scopes=grantedOperationScopes(previous.scopes);
   // Google can rotate refresh tokens; the trusted caller must CAS the returned payload
   // against the old revision. A lost response requires explicit reconnect, not replay.
   return requestToken({grant_type:'refresh_token',refresh_token:previous.refreshToken},scopes,previous,signal);
  }
 });
}
