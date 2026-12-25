import { ApiError } from '@imbalance/contracts';
import { z } from 'zod';
export class RequestError extends Error{constructor(message:string,readonly code:string,readonly status:number){super(message)}}
// Only a valid typed rejection with its matching deterministic HTTP status
// proves that this attempt did not succeed. Lost/malformed replies, 5xx and
// untyped intermediary responses cannot establish the outcome of a mutation.
export function isDeterministicRejection(error:unknown){
 if(!(error instanceof RequestError))return false;
 switch(error.status){
  case 400:return error.code==='INVALID_INPUT';
  case 401:return error.code==='UNAUTHENTICATED';
  case 403:return error.code==='FORBIDDEN';
  case 404:return error.code==='NOT_FOUND';
  case 409:return ['CONFLICT','STALE_REVISION','INVALID_TRANSITION','INVITE_UNAVAILABLE','PILOT_LIMIT','IDEMPOTENCY_CONFLICT'].includes(error.code);
  default:return false;
 }
}
export const listSchema=<T>(item:z.ZodType<T>)=>z.strictObject({items:z.array(item),next:z.uuid().nullable()});
export function makeClient(token:string){return async <T>(path:string,schema:z.ZodType<T>,options:{method?:'GET'|'POST'|'DELETE';body?:unknown;key?:string;signal?:AbortSignal}={}):Promise<T>=>{
 const headers:Record<string,string>={Authorization:`Bearer ${token}`,Accept:'application/json'};
 if(options.body!==undefined)headers['Content-Type']='application/json';if(options.key)headers['Idempotency-Key']=options.key;
 const timeout=AbortSignal.timeout(18000);const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
 const response=await fetch(`/api/v1${path}`,{method:options.method??'GET',headers,signal,cache:'no-store',credentials:'omit',redirect:'error',...(options.body!==undefined?{body:JSON.stringify(options.body)}:{})});
 const raw:unknown=await response.json();if(!response.ok){const error=ApiError.safeParse(raw);throw new RequestError(error.success?error.data.error.message:'The request failed.',''+(error.success?error.data.error.code:response.status),response.status);}
 return schema.parse(raw);
};}
export type Api=ReturnType<typeof makeClient>;
