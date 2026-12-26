import {createHash} from 'node:crypto';
import {z} from 'zod';
import {Id,M04Connection} from '@imbalance/contracts';
import {createGoogleOAuth,GoogleOperationScopes,type GoogleOperationScope,type GoogleOAuthConfig,type GoogleOAuthResult} from './oauth.js';
import {createGoogleHttp,GoogleConnectorFault,type GoogleHttpOptions} from './google-http.js';
import {googleCalendarResourceUrl} from './google.js';
import {EmployerEnvelopeSchema,EmployerCredentialSchema,type EmployerOAuthBinding,type EmployerBinding,type EmployerVault,type EmployerCredential} from './vault.js';

const revision=z.number().int().min(1).max(2147483646);
const timestamp=z.iso.datetime({offset:true});
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const state=z.string().length(43).regex(/^[A-Za-z0-9_-]{43}$/);
const accountId=z.string().min(1).max(256).regex(/^[A-Za-z0-9._~-]+$/);
const accountEmail=z.email().max(254).regex(/^[\x21-\x7e]+$/);
export const GoogleConnectionActorSchema=z.strictObject({organizationId:Id,connectionId:Id,actorId:Id,revision});
export const GoogleStoredStateSchema=z.strictObject({stateDigest:digest,encryptedState:EmployerEnvelopeSchema,expiresAt:timestamp});
export const GoogleConsumedStateSchema=z.strictObject({connection:M04Connection,encryptedState:EmployerEnvelopeSchema,expiresAt:timestamp,consumedAt:timestamp});
export const GoogleVerifiedCredentialSchema=z.strictObject({
 encryptedCredential:EmployerEnvelopeSchema,credentialRevision:revision,accountId,accountEmail,expiresAt:timestamp
});
export const GoogleRefreshClaimSchema=z.strictObject({refreshId:Id,connection:M04Connection,encryptedCredential:EmployerEnvelopeSchema});
export const GoogleCallbackInputSchema=z.strictObject({
 returnedState:state,code:z.string().min(16).max(8192).regex(/^[A-Za-z0-9._~+/-]+={0,2}$/),
 returnedRedirectUri:z.string().min(1).max(1024)
});
export type GoogleConnectionActor=z.infer<typeof GoogleConnectionActorSchema>;
export type GoogleStoredState=z.infer<typeof GoogleStoredStateSchema>;
export type GoogleConsumedState=z.infer<typeof GoogleConsumedStateSchema>;
export type GoogleVerifiedCredential=z.infer<typeof GoogleVerifiedCredentialSchema>;
export type GoogleRefreshClaim=z.infer<typeof GoogleRefreshClaimSchema>;
export type GoogleCallbackInput=z.infer<typeof GoogleCallbackInputSchema>;
/** Each method must use the authenticated owner, exact organization/connection,
 * metadata revision, one-use receipt and transactional CAS in PostgreSQL.
 * No actor fields from client request bodies; no independent authority store.
 * consumeState/claimRefresh commit BEFORE returning private data. Pending or
 * unknown claims must prevent new credentials/dispatch, not time out into replay. */
export interface GoogleConnectionStore{
 inspect(actor:GoogleConnectionActor):Promise<M04Connection>;
 storeState(actor:GoogleConnectionActor,data:GoogleStoredState):Promise<void>;
 consumeState(actor:GoogleConnectionActor,stateDigest:string):Promise<GoogleConsumedState>;
 finishState(actor:GoogleConnectionActor,stateDigest:string,data:GoogleVerifiedCredential):Promise<M04Connection>;
 failState(actor:GoogleConnectionActor,stateDigest:string,outcome:'failed'|'unknown'):Promise<void>;
 claimRefresh(actor:GoogleConnectionActor):Promise<GoogleRefreshClaim>;
 finishRefresh(actor:GoogleConnectionActor,refreshId:string,data:GoogleVerifiedCredential):Promise<M04Connection>;
 failRefresh(actor:GoogleConnectionActor,refreshId:string,outcome:'failed'|'unknown'):Promise<void>;
}
export interface GoogleConnectionService{
 begin(actor:GoogleConnectionActor):Promise<{authorizationUrl:string}>;
 finish(actor:GoogleConnectionActor,input:GoogleCallbackInput,signal?:AbortSignal):Promise<M04Connection>;
 refresh(actor:GoogleConnectionActor,signal?:AbortSignal):Promise<M04Connection>;
}
interface ServiceOptions extends GoogleHttpOptions{
 store:GoogleConnectionStore;vault:EmployerVault;config:GoogleOAuthConfig;
}
const operationScopes=z.array(GoogleOperationScopes).min(1).max(4).refine(x=>new Set(x).size===x.length);
const gmailRead='https://www.googleapis.com/auth/gmail.readonly';
const gmailSend='https://www.googleapis.com/auth/gmail.send';
const calendarRead='https://www.googleapis.com/auth/calendar.events.readonly';
const calendarWrite='https://www.googleapis.com/auth/calendar.events';
function valid<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_input');
 return parsed.data;
}
function fromStore<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_response');
 return parsed.data;
}
function scopeList(connection:M04Connection):GoogleOperationScope[]{
 return fromStore(operationScopes,connection.scopes);
}
function forActor(actor:GoogleConnectionActor,raw:unknown,expectedState:'unverified'|'verified'){
 const connection=fromStore(M04Connection,raw);
 if(connection.provider!=='google'||connection.organizationId!==actor.organizationId||connection.id!==actor.connectionId||
    connection.revision!==actor.revision||connection.state!==expectedState)throw new GoogleConnectorFault('denied');
 const scopes=scopeList(connection);
 if(scopes.includes(calendarRead)||scopes.includes(calendarWrite))googleCalendarResourceUrl(connection.resource);
 if((scopes.includes(gmailRead)||scopes.includes(gmailSend))&&!/^[A-Za-z0-9._~:@+/-]+$/.test(connection.resource))throw new GoogleConnectorFault('denied');
 return connection;
}
const stateDigest=(value:string)=>createHash('sha256').update(value,'ascii').digest('hex');
const oauthBinding=(actor:GoogleConnectionActor,stateDigest:string):EmployerOAuthBinding=>({
 organizationId:actor.organizationId,connectionId:actor.connectionId,provider:'google',revision:actor.revision,actorId:actor.actorId,stateDigest
});
const credentialBinding=(actor:GoogleConnectionActor,credentialRevision:number):EmployerBinding=>({
 organizationId:actor.organizationId,connectionId:actor.connectionId,provider:'google',revision:credentialRevision
});
const sameScopes=(a:readonly string[],b:readonly string[])=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
const identityScopes=['openid','https://www.googleapis.com/auth/userinfo.email'];
function validateIdentity(credential:EmployerCredential,connection:M04Connection){
 const expected=scopeList(connection);
 if(!credential.expiresAt||Date.parse(credential.expiresAt)<=Date.now()||
 !credential.accountEmail||!sameScopes(credential.scopes,[...expected,...identityScopes]))throw new GoogleConnectorFault('denied');
 if((expected.includes(gmailRead)||expected.includes(gmailSend))&&connection.resource!==credential.accountId&&connection.resource!==credential.accountEmail)throw new GoogleConnectorFault('denied');
}
/** The service runs only from authorized employer connection control-plane routes.
 * It never dispatches guest tools. A fixed read-only provider check establishes
 * access to the selected calendar and ACL before marking a connection verified. */
export function createGoogleConnectionService(options:ServiceOptions):GoogleConnectionService{
 const {store,vault,config}=options,oauth=createGoogleOAuth(config,options),http=createGoogleHttp(options);
 async function verifiedReceipt(actor:GoogleConnectionActor,connection:M04Connection,result:GoogleOAuthResult,signal?:AbortSignal){
  const credential=fromStore(EmployerCredentialSchema,result.credential);
  validateIdentity(credential,connection);
  if(!credential.accountEmail||credential.accountEmail!==result.accountEmail||!credential.expiresAt)throw new GoogleConnectorFault('denied');
  const scopes=scopeList(connection);
  if(scopes.includes(calendarRead)||scopes.includes(calendarWrite)){
   const url=new URL(googleCalendarResourceUrl(connection.resource));
   url.search=new URLSearchParams({maxResults:'1',fields:'accessRole'}).toString();
   const acl=fromStore(z.object({accessRole:z.enum(['freeBusyReader','reader','writer','owner'])}),await http(url,{
    method:'GET',headers:{authorization:'Bearer '+credential.accessToken,accept:'application/json'},maxBytes:8192,write:false,...(signal?{signal}:{})
   }));
   if(acl.accessRole==='freeBusyReader'||scopes.includes(calendarWrite)&&acl.accessRole==='reader')throw new GoogleConnectorFault('denied');
  }
  const next=connection.credentialRevision+1;
  if(!revision.safeParse(next).success)throw new GoogleConnectorFault('denied');
  return fromStore(GoogleVerifiedCredentialSchema,{encryptedCredential:vault.encrypt(credential,credentialBinding(actor,next)),
   credentialRevision:next,accountId:credential.accountId,accountEmail:credential.accountEmail,expiresAt:credential.expiresAt});
 }
 function verifyCommitted(actor:GoogleConnectionActor,prior:M04Connection,receipt:GoogleVerifiedCredential,raw:unknown):M04Connection{
  const connection=fromStore(M04Connection,raw);
  if(connection.id!==actor.connectionId||connection.organizationId!==actor.organizationId||connection.provider!=='google'||connection.state!=='verified'||
   connection.revision!==actor.revision+1||connection.credentialRevision!==receipt.credentialRevision||connection.resource!==prior.resource||
   !sameScopes(connection.scopes,prior.scopes)||connection.expiresAt===null||Date.parse(connection.expiresAt)!==Date.parse(receipt.expiresAt))throw new GoogleConnectorFault('unknown_outcome','unknown');
  return connection;
 }
 async function recordFailure(mark:(outcome:'failed'|'unknown')=>Promise<void>,error:unknown,providerChanged:boolean):Promise<never>{
  // After a successful token exchange there may be an external credential effect,
  // even if scope verification, database acknowledgement or resource readback fails.
  const outcome=providerChanged||error instanceof GoogleConnectorFault&&error.outcome==='unknown'?'unknown':'failed';
  try{await mark(outcome);}catch{throw new GoogleConnectorFault('unknown_outcome','unknown');}
  if(outcome==='unknown')throw new GoogleConnectorFault('unknown_outcome','unknown');
  if(error instanceof GoogleConnectorFault)throw error;
  throw new GoogleConnectorFault('unavailable');
 }
 return Object.freeze({
  async begin(input:GoogleConnectionActor){
   const actor=valid(GoogleConnectionActorSchema,input);
   const connection=forActor(actor,await store.inspect(actor),'unverified');
   const created=oauth.begin(scopeList(connection)),hash=stateDigest(created.state.state);
   await store.storeState(actor,{stateDigest:hash,encryptedState:vault.encryptOAuthVerifier(created.state.verifier,oauthBinding(actor,hash)),expiresAt:created.state.expiresAt});
   // Only the URL with state/challenge; verifier and state record remain private.
   return {authorizationUrl:created.authorizationUrl};
  },
  async finish(actorInput:GoogleConnectionActor,input:GoogleCallbackInput,signal?:AbortSignal){
   const actor=valid(GoogleConnectionActorSchema,actorInput),callback=valid(GoogleCallbackInputSchema,input);
   if(callback.returnedRedirectUri!==config.redirectUri||signal?.aborted)throw new GoogleConnectorFault('denied');
   const hash=stateDigest(callback.returnedState);
   // Only the authorized persisted consume can return the encrypted verifier.
   // A failed or uncertain consume cannot proceed to token exchange.
   const consumedRaw=await store.consumeState(actor,hash);
   let providerChanged=false;
   try{
    const consumed=fromStore(GoogleConsumedStateSchema,consumedRaw),connection=forActor(actor,consumed.connection,'unverified');
    const verifier=vault.decryptOAuthVerifier(consumed.encryptedState,oauthBinding(actor,hash));
    const result=await oauth.exchange({expected:{state:callback.returnedState,verifier,redirectUri:config.redirectUri,scopes:scopeList(connection),expiresAt:consumed.expiresAt},
     returnedState:callback.returnedState,returnedRedirectUri:callback.returnedRedirectUri,code:callback.code,consumedAt:consumed.consumedAt},signal);
    providerChanged=true;
    const receipt=await verifiedReceipt(actor,connection,result,signal);
    const committed=await store.finishState(actor,hash,receipt);
    return verifyCommitted(actor,connection,receipt,committed);
   }catch(error){return recordFailure(outcome=>store.failState(actor,hash,outcome),error,providerChanged);}
  },
  async refresh(actorInput:GoogleConnectionActor,signal?:AbortSignal){
   const actor=valid(GoogleConnectionActorSchema,actorInput);
   if(signal?.aborted)throw new GoogleConnectorFault('denied');
   const claim=fromStore(GoogleRefreshClaimSchema,await store.claimRefresh(actor));
   let providerChanged=false;
   try{
    const connection=forActor(actor,claim.connection,'verified');
    const previous=vault.decrypt(claim.encryptedCredential,credentialBinding(actor,connection.credentialRevision));
    // Refresh is allowed even after access-token expiry; the old account and scopes
    // must still be exactly bound. No stale or unverified metadata may rotate it.
    if(!previous.expiresAt||connection.expiresAt===null||Date.parse(previous.expiresAt)!==Date.parse(connection.expiresAt)||
       !sameScopes(previous.scopes,[...scopeList(connection),...identityScopes]))throw new GoogleConnectorFault('denied');
    if(!previous.accountEmail||(scopeList(connection).includes(gmailRead)||scopeList(connection).includes(gmailSend))&&
       connection.resource!==previous.accountId&&connection.resource!==previous.accountEmail)throw new GoogleConnectorFault('denied');
    const result=await oauth.refresh(previous,signal);
    providerChanged=true;
    const receipt=await verifiedReceipt(actor,connection,result,signal);
    return verifyCommitted(actor,connection,receipt,await store.finishRefresh(actor,claim.refreshId,receipt));
   }catch(error){return recordFailure(outcome=>store.failRefresh(actor,claim.refreshId,outcome),error,providerChanged);}
  }
 });
}
