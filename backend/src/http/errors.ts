import { ErrorCode } from '@imbalance/contracts';
import type { ErrorCode as Code } from '@imbalance/contracts';
const messages:Record<Code,[number,string]>={UNAUTHENTICATED:[401,'Sign in again.'],FORBIDDEN:[403,'You do not have permission.'],NOT_FOUND:[404,'Resource not found or unavailable.'],INVALID_INPUT:[400,'Request does not satisfy the contract.'],CONFLICT:[409,'The request conflicts with current state.'],STALE_REVISION:[409,'State changed. Refresh before retrying.'],INVALID_TRANSITION:[409,'That state transition is not allowed.'],INVITE_UNAVAILABLE:[409,'The offer or consent is unavailable.'],PILOT_LIMIT:[409,'This organization already has a non-terminated employment in that role.'],IDEMPOTENCY_CONFLICT:[409,'Request key was already used with different input.'],UNAVAILABLE:[503,'Service unavailable. Retry safely or refresh.'],INTERNAL:[500,'Unexpected server error.']};
export class Fault extends Error{constructor(readonly code:Code){super(code)}}
export function classify(error:unknown):Code{
 if(error instanceof Fault)return error.code;
 // Drizzle wraps the original pg error as cause. Never return raw driver text.
 let current:unknown=error;for(let i=0;i<4;i++){if(!current||typeof current!=='object')break;const item=current as {code?:unknown;message?:unknown;cause?:unknown};
 if(item.code==='P0001'){const parsed=ErrorCode.safeParse(item.message);if(parsed.success)return parsed.data;}
 if(item.code==='23505')return 'CONFLICT';if(item.code==='23503'||item.code==='23514'||item.code==='22P02'||item.code==='23502')return 'INVALID_INPUT';
 if(['57014','55P03','40001','40P01','08006','ECONNREFUSED','ETIMEDOUT'].includes(String(item.code)))return 'UNAVAILABLE';
 current=item.cause;}
 return 'INTERNAL';
}
export function describe(code:Code,requestId:string){const [status,message]=messages[code];return {status,body:{error:{code,message,requestId}}};}
