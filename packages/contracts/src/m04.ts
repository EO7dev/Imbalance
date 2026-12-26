import {z} from 'zod';
import {Id,Name} from './base.js';
import {M03Json} from './m03-protocol.js';

/** Additive, versioned operation contracts. These schemas are not authority:
 * trusted runtime/database code establishes actual grant, scope, and budget. */
export const M04ContractRevision=1;
const Bytes=(s:string)=>new TextEncoder().encode(s).byteLength;
const Text=(limit:number,min=1)=>z.string().min(min).max(limit).refine(s=>Bytes(s)<=limit&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s),'Invalid bounded text');
const Multiline=(limit:number,min=1)=>z.string().min(min).max(limit).refine(s=>Bytes(s)<=limit&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s.replace(/[\t\n\r]/g,'')),'Invalid bounded text');
const UInt=z.number().int().min(0).max(2147483646);
const Revision=UInt.min(1);
const Timestamp=z.iso.datetime({offset:true});
const Digest=z.string().regex(/^[a-f0-9]{64}$/);
const Sha=z.string().regex(/^[a-f0-9]{40}$/);
const NumericId=z.string().regex(/^[1-9][0-9]{0,19}$/);
const Opaque=z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/);
const ProviderId=z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const PageToken=z.string().min(1).max(1024).regex(/^[\x21-\x7e]+$/);
const Resource=Opaque;
const HTTPS=z.string().min(8).max(2048).refine(s=>{try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&u.port===''&&!u.hash&&s.startsWith('https://')&&!/[\p{Cc}\p{Cf}\p{Cs}\s\\]/u.test(s)}catch{return false}},'Public HTTPS URL required');
const Path=z.string().min(1).max(512).regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/).refine(s=>s.split('/').every(segment=>segment!=='.'&&segment!=='..'),'Relative exact source path required');
const Email=z.email().max(254).regex(/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/);
const Page=z.number().int().min(1).max(10);
const Limit=z.number().int().min(1).max(10);
const range=(start:string,end:string)=>{const delta=Date.parse(end)-Date.parse(start);return delta>0&&delta<=31*86400*1000};
const ReadObservation={observedAt:Timestamp,untrusted:z.literal(true)};
const MessageId=Text(256);
const MessageContent=z.strictObject({to:Email,subject:Text(256),body:Multiline(8192)});
const EventInput=z.strictObject({summary:Text(256),start:Timestamp,end:Timestamp,description:Multiline(4096,0).optional()}).refine(x=>range(x.start,x.end),'Unsupported time range');
const EventTime=z.union([Timestamp,z.iso.date()]).nullable();
const eventFields={id:ProviderId,summary:Text(256,0),description:Multiline(4096,0),start:EventTime,end:EventTime,status:z.enum(['confirmed','tentative','cancelled'])};
const eventTiming=(x:{status:string,start:string|null,end:string|null})=>x.status==='cancelled'||(x.start!==null&&x.end!==null&&Date.parse(x.end)>Date.parse(x.start));
const CalendarEvent=z.strictObject(eventFields).refine(eventTiming,'Invalid event timing');
const WorkflowItem=z.strictObject({number:Revision,title:Text(256),state:Text(32),url:HTTPS,updatedAt:Timestamp});
const Conclusion=Text(64).nullable();
const GitHubJob=z.strictObject({jobId:NumericId,name:Text(256),status:Text(32),conclusion:Conclusion,steps:UInt});
const CiResult=z.strictObject({repositoryId:NumericId,headSha:Sha,runId:NumericId,attempt:Revision,status:Text(32),conclusion:Conclusion,workflowId:NumericId,jobs:z.array(GitHubJob).max(50),totalJobs:UInt,observedJobs:UInt,observedSteps:UInt,complete:z.boolean(),...ReadObservation}).refine(x=>new Set(x.jobs.map(j=>j.jobId)).size===x.jobs.length&&x.observedJobs===x.jobs.length&&x.observedJobs<=x.totalJobs&&x.observedSteps===x.jobs.reduce((n,j)=>n+j.steps,0)&&(!x.complete||x.observedJobs===x.totalJobs),'Inconsistent CI evidence');
const ListGitHub=z.strictObject({repositoryId:NumericId,page:Page,items:z.array(WorkflowItem).max(20),hasMore:z.boolean(),...ReadObservation});
const GitHubRun=z.strictObject({headSha:Sha,runId:NumericId,attempt:Revision});
export const M04Provider=z.enum(['tavily','github','google']);
export type M04Provider=z.infer<typeof M04Provider>;
export const M04Scope=z.enum(['search:read','metadata:read','contents:read','issues:read','pull_requests:read','actions:read','https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events']);
export type M04Scope=z.infer<typeof M04Scope>;
export const M04ProviderScopes={
 tavily:['search:read'],
 github:['metadata:read','contents:read','issues:read','pull_requests:read','actions:read'],
 google:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events']
} as const satisfies Record<M04Provider,readonly M04Scope[]>;
const ScopeList=z.array(M04Scope).min(1).max(16).refine(xs=>new Set(xs).size===xs.length,'Duplicate scopes forbidden');
const GoogleResource=z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,255}$/).refine(s=>s.toLowerCase()!=='primary'&&!s.includes('..'),'Exact Google account/calendar resource required');
const validResource=(provider:M04Provider|null,resource:string):boolean=>provider==='github'?NumericId.safeParse(resource).success:provider==='google'?GoogleResource.safeParse(resource).success:resource==='public-web';
const validScopes=(provider:M04Provider,scopes:M04Scope[])=>scopes.every(scope=>(M04ProviderScopes[provider] as readonly M04Scope[]).includes(scope));
const connectionFields={provider:M04Provider,name:Name,resource:Resource,scopes:ScopeList};
export const M04ConnectionInput=z.strictObject(connectionFields).refine(x=>validResource(x.provider,x.resource)&&validScopes(x.provider,x.scopes),'Invalid provider resource or scope');
export const M04Connection=z.strictObject({...connectionFields,id:Id,organizationId:Id,revision:Revision,credentialRevision:UInt,state:z.enum(['unverified','verified','revoked']),expiresAt:Timestamp.nullable()}).refine(x=>validResource(x.provider,x.resource)&&validScopes(x.provider,x.scopes)&&(x.state!=='verified'||x.credentialRevision>0),'Invalid connection state');

// Each operation defines one capability ceiling, approved provider/permission,
// cost ceiling and schemas. Authority is never encoded in guest arguments.
export const M04OperationRegistry={
 'research.search':{tool:'research.read',risk:'read',approvalRequired:false,provider:'tavily',scope:'search:read',maxUnits:4,input:z.strictObject({query:Text(512),limit:Limit}),output:z.strictObject({query:Text(512),results:z.array(z.strictObject({url:HTTPS,title:Text(256,0),snippet:Multiline(1024,0)})).max(10),credits:UInt,requestId:Opaque,...ReadObservation})},
 'research.fetch':{tool:'research.read',risk:'read',approvalRequired:false,provider:null,scope:null,maxUnits:6,input:z.strictObject({url:HTTPS}),output:z.strictObject({url:HTTPS,contentType:z.enum(['text/plain','text/html']),text:Multiline(16000,0),truncated:z.boolean(),...ReadObservation})},
 'github.repository':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'metadata:read',maxUnits:4,input:z.strictObject({}),output:z.strictObject({repositoryId:NumericId,fullName:Text(256),private:z.boolean(),defaultBranch:Text(256),...ReadObservation})},
 'github.source':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'contents:read',maxUnits:4,input:z.strictObject({path:Path,commit:Sha}),output:z.strictObject({repositoryId:NumericId,path:Path,commit:Sha,blobSha:Sha,text:Multiline(16000,0),redacted:z.boolean(),...ReadObservation})},
 'github.issues':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'issues:read',maxUnits:4,input:z.strictObject({page:Page}),output:ListGitHub},
 'github.pulls':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'pull_requests:read',maxUnits:4,input:z.strictObject({page:Page}),output:ListGitHub},
 'github.ci':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'actions:read',maxUnits:16,input:GitHubRun,output:CiResult},
 'github.logs':{tool:'github.read',risk:'read',approvalRequired:false,provider:'github',scope:'actions:read',maxUnits:16,input:GitHubRun.extend({jobId:NumericId}),output:z.strictObject({repositoryId:NumericId,headSha:Sha,runId:NumericId,attempt:Revision,jobId:NumericId,excerpt:Multiline(4096,0),truncated:z.boolean(),redacted:z.boolean(),...ReadObservation})},
 'email.list':{tool:'email.read',risk:'read',approvalRequired:false,provider:'google',scope:'https://www.googleapis.com/auth/gmail.readonly',maxUnits:4,input:z.strictObject({query:Text(512).optional(),pageToken:PageToken.optional(),limit:Limit}),output:z.strictObject({messages:z.array(z.strictObject({id:ProviderId,threadId:ProviderId})).max(10),nextPageToken:PageToken.nullable(),...ReadObservation})},
 'email.read':{tool:'email.read',risk:'read',approvalRequired:false,provider:'google',scope:'https://www.googleapis.com/auth/gmail.readonly',maxUnits:4,input:z.strictObject({messageId:ProviderId}),output:z.strictObject({id:ProviderId,threadId:ProviderId,subject:Text(512,0),from:Text(512,0),to:Text(1024,0),date:Text(128,0),snippet:Multiline(1024,0),bodyText:Multiline(16000,0).nullable(),bodyTruncated:z.boolean(),...ReadObservation})},
 'email.draft':{tool:'email.draft',risk:'draft',approvalRequired:false,provider:'google',scope:null,maxUnits:4,input:MessageContent,output:MessageContent.extend({draftId:Id})},
 'email.send':{tool:'email.send',risk:'write',approvalRequired:true,provider:'google',scope:'https://www.googleapis.com/auth/gmail.send',maxUnits:4,input:MessageContent,output:z.strictObject({messageId:ProviderId,threadId:ProviderId,rfcMessageId:MessageId,accepted:z.literal(true),delivered:z.literal(false)})},
 'calendar.list':{tool:'calendar.read',risk:'read',approvalRequired:false,provider:'google',scope:'https://www.googleapis.com/auth/calendar.events.readonly',maxUnits:4,input:z.strictObject({timeMin:Timestamp,timeMax:Timestamp,pageToken:PageToken.optional(),limit:Limit}).refine(x=>range(x.timeMin,x.timeMax),'Unsupported time range'),output:z.strictObject({events:z.array(CalendarEvent).max(10),nextPageToken:PageToken.nullable(),...ReadObservation})},
 'calendar.get':{tool:'calendar.read',risk:'read',approvalRequired:false,provider:'google',scope:'https://www.googleapis.com/auth/calendar.events.readonly',maxUnits:4,input:z.strictObject({eventId:ProviderId}),output:z.strictObject({...eventFields,...ReadObservation}).refine(eventTiming,'Invalid event timing')},
 'calendar.create':{tool:'calendar.write',risk:'write',approvalRequired:true,provider:'google',scope:'https://www.googleapis.com/auth/calendar.events',maxUnits:4,input:EventInput,output:z.strictObject({event:CalendarEvent,created:z.literal(true),...ReadObservation})}
} as const;
export const M04Operation=z.enum(['research.search','research.fetch','github.repository','github.source','github.issues','github.pulls','github.ci','github.logs','email.list','email.read','email.draft','email.send','calendar.list','calendar.get','calendar.create']);
export type M04Operation=z.infer<typeof M04Operation>;
export type M04OperationInput<O extends M04Operation>=z.infer<(typeof M04OperationRegistry)[O]['input']>;
export type M04OperationOutput<O extends M04Operation>=z.infer<(typeof M04OperationRegistry)[O]['output']>;
const envelope=<O extends M04Operation,S extends z.ZodType>(operation:O,input:S)=>z.strictObject({operation:z.literal(operation),version:z.literal(1),grantId:Id,arguments:input,approvalId:Id.optional()});
export const M04OperationEnvelope=z.discriminatedUnion('operation',[
 envelope('research.search',M04OperationRegistry['research.search'].input),envelope('research.fetch',M04OperationRegistry['research.fetch'].input),envelope('github.repository',M04OperationRegistry['github.repository'].input),envelope('github.source',M04OperationRegistry['github.source'].input),envelope('github.issues',M04OperationRegistry['github.issues'].input),envelope('github.pulls',M04OperationRegistry['github.pulls'].input),envelope('github.ci',M04OperationRegistry['github.ci'].input),envelope('github.logs',M04OperationRegistry['github.logs'].input),envelope('email.list',M04OperationRegistry['email.list'].input),envelope('email.read',M04OperationRegistry['email.read'].input),envelope('email.draft',M04OperationRegistry['email.draft'].input),envelope('email.send',M04OperationRegistry['email.send'].input),envelope('calendar.list',M04OperationRegistry['calendar.list'].input),envelope('calendar.get',M04OperationRegistry['calendar.get'].input),envelope('calendar.create',M04OperationRegistry['calendar.create'].input)
]).refine(x=>x.approvalId===undefined||M04OperationRegistry[x.operation].approvalRequired,'Approval supplied to nonapproval operation');
export type M04OperationEnvelope=z.infer<typeof M04OperationEnvelope>;
const GrantFields={pinId:Id,operation:M04Operation,version:z.literal(1),connectionId:Id.nullable(),connectionRevision:Revision.nullable(),resource:Resource};
function validGrant(x:{operation:M04Operation,connectionId:string|null,connectionRevision:number|null,resource:string}){
 const provider=M04OperationRegistry[x.operation].provider;
 return validResource(provider,x.resource)&&(provider===null?x.connectionId===null&&x.connectionRevision===null:x.connectionId!==null&&x.connectionRevision!==null);
}
export const M04GrantInput=z.strictObject(GrantFields).refine(validGrant,'Invalid capability connection/resource');
export const M04Grant=z.strictObject({...GrantFields,id:Id,organizationId:Id,employmentId:Id,revision:Revision,status:z.enum(['active','revoked'])}).refine(validGrant,'Invalid capability connection/resource');
export const M04RevokeInput=z.strictObject({revision:Revision});
export const M04ApprovalState=z.enum(['pending','approved','denied','consumed','expired','revoked']);
export const M04Approval=z.strictObject({id:Id,grantId:Id,runId:Id,operation:M04Operation,version:z.literal(1),arguments:M03Json,digest:Digest,expiresAt:Timestamp,state:M04ApprovalState,revision:Revision}).refine(x=>M04OperationRegistry[x.operation].approvalRequired&&M04OperationRegistry[x.operation].input.safeParse(x.arguments).success,'Invalid approval operation or payload');
export const M04ApprovalDecision=z.strictObject({revision:Revision,decision:z.enum(['approve','deny']),digest:Digest});
export const M04ReceiptState=z.enum(['reserved','dispatching','completed','failed','unknown','partial']);
export const M04Receipt=z.strictObject({id:Id,runId:Id,grantId:Id,operation:M04Operation,version:z.literal(1),state:M04ReceiptState,units:UInt.nullable(),reservedUnits:Revision,externalReference:Text(512).nullable(),createdAt:Timestamp}).refine(x=>(x.units===null||x.units<=x.reservedUnits)&&(!['reserved','dispatching','unknown'].includes(x.state)||x.units===null),'Invalid usage settlement');
export const M04DiscoveryResult=z.strictObject({capabilities:z.array(z.strictObject({grantId:Id,operation:M04Operation,version:z.literal(1),resource:Resource,approvalRequired:z.boolean()})).max(64)}).refine(x=>new Set(x.capabilities.map(g=>g.grantId)).size===x.capabilities.length&&x.capabilities.every(g=>validResource(M04OperationRegistry[g.operation].provider,g.resource)&&M04OperationRegistry[g.operation].approvalRequired===g.approvalRequired),'Invalid discovery evidence');
/** Incompleteness is independent of transport success. A provider observation
 * may be safely returned yet cannot be labeled fully complete. */
export function M04ObservedPartial(operation:M04Operation,result:M03Json):boolean{
 if(result===null||typeof result!=='object'||Array.isArray(result))return false;
 switch(operation){
  case 'research.fetch':return result.truncated===true;
  case 'github.source':return result.redacted===true;
  case 'github.issues':case 'github.pulls':return result.hasMore===true;
  case 'github.ci':return result.complete===false;
  case 'github.logs':return result.truncated===true||result.redacted===true;
  case 'email.list':case 'calendar.list':return typeof result.nextPageToken==='string';
  case 'email.read':return result.bodyTruncated===true;
  case 'research.search':case 'github.repository':case 'email.draft':case 'email.send':case 'calendar.get':case 'calendar.create':return false;
 }
}
export const M04EffectStatus=z.enum(['completed','partial','approval_required','unknown','failed']);
export const M04EffectResult=z.strictObject({receiptId:Id.nullable(),operation:M04Operation,version:z.literal(1),status:M04EffectStatus,result:M03Json,approvalId:Id.optional()}).refine(x=>{
 if(x.status==='approval_required')return x.receiptId===null&&x.approvalId!==undefined&&x.result===null&&M04OperationRegistry[x.operation].approvalRequired;
 if(x.approvalId!==undefined||x.receiptId===null)return false;
 if(x.status==='unknown'||x.status==='failed')return x.result===null;
 if(x.status==='partial'&&M04OperationRegistry[x.operation].risk!=='read')return false;
 if(x.status==='completed'&&M04ObservedPartial(x.operation,x.result))return false;
 return M04OperationRegistry[x.operation].output.safeParse(x.result).success;
},'Invalid operation outcome evidence');
/** Check response identities available to the requester, as a secondary
 * defense. The host additionally binds the trusted grant resource and effect
 * identity; an SDK check alone is never proof of external authority. */
export function m04ResultMatchesRequest(request:M04OperationEnvelope,response:M04EffectResult):boolean{
 if(request.operation!==response.operation)return false;
 if(response.status!=='completed'&&response.status!=='partial')return true;
 const result=response.result;
 if(result===null||typeof result!=='object'||Array.isArray(result))return false;
 switch(request.operation){
  case 'research.search':return result.query===request.arguments.query;
  case 'github.source':return result.path===request.arguments.path&&result.commit===request.arguments.commit;
  case 'github.issues':case 'github.pulls':return result.page===request.arguments.page;
  case 'github.ci':return result.headSha===request.arguments.headSha&&result.runId===request.arguments.runId&&result.attempt===request.arguments.attempt;
  case 'github.logs':return result.headSha===request.arguments.headSha&&result.runId===request.arguments.runId&&result.attempt===request.arguments.attempt&&result.jobId===request.arguments.jobId;
  case 'email.read':return result.id===request.arguments.messageId;
  case 'email.draft':return result.to===request.arguments.to&&result.subject===request.arguments.subject&&result.body===request.arguments.body;
  case 'calendar.get':return result.id===request.arguments.eventId;
  // Readback for created events and delivered/accepted sends is checked at
  // the trusted host where deterministic provider IDs and grant scope exist.
  case 'research.fetch':case 'github.repository':case 'email.list':case 'email.send':case 'calendar.list':case 'calendar.create':return true;
 }
}
export type M04Connection=z.infer<typeof M04Connection>;
export type M04ConnectionInput=z.infer<typeof M04ConnectionInput>;
export type M04Grant=z.infer<typeof M04Grant>;
export type M04GrantInput=z.infer<typeof M04GrantInput>;
export type M04RevokeInput=z.infer<typeof M04RevokeInput>;
export type M04Approval=z.infer<typeof M04Approval>;
export type M04ApprovalDecision=z.infer<typeof M04ApprovalDecision>;
export type M04Receipt=z.infer<typeof M04Receipt>;
export type M04DiscoveryResult=z.infer<typeof M04DiscoveryResult>;
export type M04EffectResult=z.infer<typeof M04EffectResult>;
