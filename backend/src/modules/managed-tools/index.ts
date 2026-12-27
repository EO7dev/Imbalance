import {M04Connection,M04OperationRegistry,M04Operation,M03Json} from '@imbalance/contracts';
import {z} from 'zod';
import {executeResearch} from './research.js';
import {executeGitHub} from './github.js';
import {createGoogleAdapter} from './google.js';
import {EmployerEnvelopeSchema,type EmployerVault} from './vault.js';
import {ConnectorFault,type SafeTransport} from './network.js';
import {GoogleConnectorFault} from './google-http.js';
export {ConnectorFault,GoogleConnectorFault};
export const ManagedClaim=z.strictObject({id:z.uuid(),operation:M04Operation,resource:z.string().min(1).max(256),arguments:M03Json,reservedUnits:z.number().int().positive(),connection:z.strictObject({metadata:M04Connection,envelope:EmployerEnvelopeSchema}).nullable()});
export type ManagedClaim=z.infer<typeof ManagedClaim>;
export interface ManagedExecutorOptions{
 /** Providers must be individually cleared independently of a sandbox. The
  * worker must also enforce expiry before external dispatch. */
 vault?:EmployerVault;
 clearanceExpiresAt?:number;
 verifiedProviders?:readonly ('github'|'tavily'|'google')[];
 /** Test-only transport injection; production composition does not pass these. */
 publicTransport?:SafeTransport; googleTransport?:typeof fetch;
}
export function createManagedExecutor(options:ManagedExecutorOptions={}){
 const providers=new Set(options.verifiedProviders??[]);
 function supports(op:M04Operation){
  const provider=M04OperationRegistry[op].provider;
  return provider===null||(options.vault!==undefined&&providers.has(provider)&&Date.now()<(options.clearanceExpiresAt??Infinity));
 }
 return {supports,async execute(claim:ManagedClaim,signal:AbortSignal,beforeDispatch:()=>Promise<void>){
  const op=claim.operation,definition=M04OperationRegistry[op];
  if(!supports(op))throw new ConnectorFault('denied');
  if(!definition.input.safeParse(claim.arguments).success||claim.reservedUnits!==definition.maxUnits)throw new ConnectorFault('invalid_input');
  if(op==='research.fetch'){
   if(claim.connection!==null||claim.resource!=='public-web')throw new ConnectorFault('denied');
   return {...await executeResearch(op,claim.arguments,{credential:null,resource:claim.resource,signal,beforeDispatch},options.publicTransport),externalReference:null};
  }
  const con=claim.connection;
  if(!con||!options.vault||con.metadata.provider!==definition.provider||con.metadata.state!=='verified'||con.metadata.resource!==claim.resource||
    (definition.scope!==null&&!con.metadata.scopes.includes(definition.scope))||con.metadata.expiresAt!==null&&Date.parse(con.metadata.expiresAt)<=Date.now())throw new ConnectorFault('denied');
  const credential=options.vault.decrypt(con.envelope,{organizationId:con.metadata.organizationId,connectionId:con.metadata.id,provider:con.metadata.provider,revision:con.metadata.credentialRevision});
  if(definition.scope!==null&&!credential.scopes.includes(definition.scope)||credential.expiresAt!==null&&Date.parse(credential.expiresAt)<=Date.now())throw new ConnectorFault('denied');
  const authorize=beforeDispatch;
  beforeDispatch=async()=>{
   await authorize();
   if(!supports(op)||credential.expiresAt!==null&&Date.parse(credential.expiresAt)<=Date.now())throw new ConnectorFault('denied');
  };
  const ctx={credential:credential.accessToken,resource:claim.resource,signal,beforeDispatch};
  switch(op){
   case 'research.search':{
    const observed=await executeResearch(op,claim.arguments,ctx,options.publicTransport);
    const parsed=definition.output.safeParse(observed.result);
    // The operation's concrete result schema exposes the actual provider reference.
    const result=M04OperationRegistry['research.search'].output.parse(observed.result);
    if(!parsed.success)throw new ConnectorFault('invalid_response',true);
    return {...observed,externalReference:result.requestId};
   }
   case 'github.repository':case 'github.source':case 'github.issues':case 'github.pulls':case 'github.ci':case 'github.logs':
    return {...await executeGitHub(op,claim.arguments,ctx,options.publicTransport),externalReference:null};
   case 'email.list':case 'email.read':case 'email.draft':case 'email.send':case 'calendar.list':case 'calendar.get':case 'calendar.create':{
    const google=createGoogleAdapter({transport:async(input,init)=>{await beforeDispatch();return (options.googleTransport??fetch)(input,init);}});
    await beforeDispatch();
    const observed=await google.execute(op,claim.arguments,{credential,resource:claim.resource,effectId:claim.id,signal});
    return {result:observed.result,units:observed.units,partial:observed.status==='partial',externalReference:observed.externalReference};
   }
  }
 }};
}
