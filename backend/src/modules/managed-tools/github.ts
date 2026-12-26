import {createHash} from 'node:crypto';
import {z} from 'zod';
import {M04OperationRegistry,M03Json} from '@imbalance/contracts';
import type {M04OperationInput} from '@imbalance/contracts';
import {ConnectorFault,decodeJson,decodeUtf8,expectSuccess,parsePublicUrl,productionTransport} from './network.js';
import type {ConnectorContext,ConnectorResult,SafeTransport,WireResponse} from './network.js';
import {boundedText,redactExternalText} from './text.js';

type GitHubOperation='github.repository'|'github.source'|'github.issues'|'github.pulls'|'github.ci'|'github.logs';
const numeric=z.string().regex(/^[1-9][0-9]{0,19}$/);
const id=z.union([numeric,z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]).transform(String);
const sha=z.string().regex(/^[a-f0-9]{40}$/);
const uint=z.number().int().min(0).max(2147483646);
const label=z.string().min(1).max(4096);
const status=z.enum(['completed','queued','in_progress','requested','waiting','pending']);
const conclusion=z.enum(['action_required','cancelled','failure','neutral','success','skipped','stale','timed_out','startup_failure']).nullable();
const validLifecycle=(entry:{status:string;conclusion:string|null})=>entry.status==='completed'?entry.conclusion!==null:entry.conclusion===null;
const repositorySchema=z.object({id,full_name:z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(256),private:z.boolean(),default_branch:label});
const commitSchema=z.object({sha,tree:z.object({sha})});
const treeSchema=z.object({sha,truncated:z.boolean(),tree:z.array(z.object({path:z.string().min(1).max(4096),mode:z.string().max(8),type:z.string().max(16),sha,size:uint.optional()})).max(20_000)});
const blobSchema=z.object({sha,size:uint,encoding:z.literal('base64'),content:z.string().max(32768)});
const itemSchema=z.object({number:uint.min(1),title:label,state:z.enum(['open','closed']),html_url:z.string().max(2048),updated_at:z.iso.datetime({offset:true}),pull_request:z.unknown().optional()});
const runSchema=z.object({id,run_attempt:uint.min(1),head_sha:sha,repository:z.object({id}),workflow_id:id,status,conclusion}).refine(validLifecycle);
const step=z.object({number:uint.min(1),name:label,status,conclusion}).refine(validLifecycle);
const jobSchema=z.object({id,run_id:id,run_attempt:uint.min(1),head_sha:sha,name:label,status,conclusion,steps:z.array(step).max(512).optional()}).refine(validLifecycle);
const jobsSchema=z.object({total_count:uint,jobs:z.array(jobSchema).max(25)});
const logHosts=new Set(['pipelines.actions.githubusercontent.com','results-receiver.actions.githubusercontent.com']);
function parse<T>(schema:z.ZodType<T>,raw:unknown):T{
 const response=schema.safeParse(raw);
 if(!response.success)throw new ConnectorFault('invalid_response');
 return response.data;
}
type Repo=z.infer<typeof repositorySchema>;
type Run=z.infer<typeof runSchema>;
type Job=z.infer<typeof jobSchema>;
function requireJob(job:Job,run:M04OperationInput<'github.ci'>){
 if(job.run_id!==run.runId||job.run_attempt!==run.attempt||job.head_sha!==run.headSha)throw new ConnectorFault('scope_mismatch');
 if(job.steps&&new Set(job.steps.map(step=>step.number)).size!==job.steps.length)throw new ConnectorFault('invalid_response');
}
const observation=()=>({observedAt:new Date().toISOString(),untrusted:true as const});
function checkedOutput(operation:GitHubOperation,value:unknown):M03Json{
 if(!M04OperationRegistry[operation].output.safeParse(value).success||!M03Json.safeParse(value).success)throw new ConnectorFault('invalid_response');
 return M03Json.parse(value);
}
function checkedCredential(ctx:ConnectorContext):string{
 const token=ctx.credential;
 if(!numeric.safeParse(ctx.resource).success||!token||token.length<8||token.length>4096||/[^\x21-\x7e]/.test(token))throw new ConnectorFault('denied');
 return token;
}
function cleanLabel(value:string,token:string,bytes:number):string{
 return boundedText(redactExternalText(value,token).text.replace(/[\t\n\r]+/g,' '),bytes).text;
}
function cleanReference(value:string,token:string):string{
 if(redactExternalText(value,token).redacted)throw new ConnectorFault('invalid_response');
 return value;
}
function readBase64(content:string,size:number):Buffer{
 const normalized=content.replace(/[\r\n]/g,'');
 if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized))throw new ConnectorFault('invalid_response');
 const bytes=Buffer.from(normalized,'base64');
 if(bytes.toString('base64')!==normalized||bytes.length!==size)throw new ConnectorFault('invalid_response');
 return bytes;
}
function ensureBoundedInput(operation:GitHubOperation,args:unknown){
 if(!M04OperationRegistry[operation].input.safeParse(args).success)throw new ConnectorFault('invalid_input');
}

/** Read-only selected-repository adapter. Use numeric repository route for ALL
 * calls to avoid following a mutable repository owner/name alias. The numeric
 * subresource routes and log origins require a real credential-scoped smoke
 * before activation; if unsupported, fail rather than fall back to a name. */
export async function executeGitHub(operation:GitHubOperation,args:unknown,ctx:ConnectorContext,transport:SafeTransport=productionTransport):Promise<ConnectorResult>{
 ensureBoundedInput(operation,args);
 const token=checkedCredential(ctx),repositoryId=ctx.resource;
 const signal=AbortSignal.any([ctx.signal,AbortSignal.timeout(24_000)]);
 if(signal.aborted)throw new ConnectorFault('timeout');
 let calls=0;
 const apiBase='https://api.github.com/repositories/'+repositoryId;
 const options=(maxBytes:number)=>({method:'GET' as const,headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'Imbalance-GitHub/1'},maxBytes,signal,...(ctx.beforeDispatch?{beforeDispatch:ctx.beforeDispatch}:{})});
 async function request(path:string,maxBytes=131_072):Promise<WireResponse>{
  if(calls>=M04OperationRegistry[operation].maxUnits)throw new ConnectorFault('budget_exhausted');
  calls++;
  // path assembled only from typed numeric IDs, git SHAs and fixed suffixes;
  // never provider-supplied hrefs, guest endpoints, redirect or Link pagination.
  return transport.request(new URL(apiBase+path),options(maxBytes));
 }
 async function get(path:string,maxBytes?:number){return decodeJson(await request(path,maxBytes));}
 const repo=parse(repositorySchema,await get(''));
 if(repo.id!==repositoryId)throw new ConnectorFault('scope_mismatch');
 const result=(value:unknown,partial=false):ConnectorResult=>{
  const validated=checkedOutput(operation,value);
  if(JSON.stringify(validated).includes(token))throw new ConnectorFault('invalid_response');
  return {result:validated,units:calls,partial};
 };
 function assertCurrent(run:Run,expected:M04OperationInput<'github.ci'>){
  if(run.repository.id!==repositoryId||run.id!==expected.runId||run.head_sha!==expected.headSha||run.run_attempt!==expected.attempt)throw new ConnectorFault('scope_mismatch');
 }
 async function getRun(expected:M04OperationInput<'github.ci'>):Promise<Run>{
  const run=parse(runSchema,await get('/actions/runs/'+expected.runId));
  assertCurrent(run,expected);return run;
 }
 async function confirmRun(previous:Run,expected:M04OperationInput<'github.ci'>):Promise<void>{
  const latest=await getRun(expected);
  if(latest.status!==previous.status||latest.conclusion!==previous.conclusion||latest.workflow_id!==previous.workflow_id)throw new ConnectorFault('scope_mismatch');
 }
 async function inspectList(which:'issues'|'pulls',input:{page:number},repo:Repo):Promise<ConnectorResult>{
  const response=await request('/'+which+'?per_page=20&page='+input.page);
  const rows=parse(z.array(itemSchema).max(20),decodeJson(response));
  if(new Set(rows.map(row=>row.number)).size!==rows.length)throw new ConnectorFault('invalid_response');
  // GitHub issues endpoint includes pull requests; don't present them as issues.
  const matching=which==='issues'?rows.filter(row=>row.pull_request===undefined):rows;
  let sanitized=false;
  const items=matching.map(row=>{
   const expected='https://github.com/'+repo.full_name+'/'+(which==='issues'?'issues':'pull')+'/'+row.number;
   if(row.html_url!==expected)throw new ConnectorFault('scope_mismatch');
   const title=cleanLabel(row.title,token,256);
   sanitized ||=title!==row.title;
   return {number:row.number,title,state:row.state,url:cleanReference(expected,token),updatedAt:row.updated_at};
  });
  // The literal Link header never drives requests. A full requested page may
  // have more items even if Link is absent or malformed; report conservatively.
  const hasMore=rows.length===20||/rel\s*=\s*["']?next["']?/i.test(response.headers.link??'');
  return result({repositoryId,page:input.page,items,hasMore,...observation()},hasMore||sanitized||matching.length!==rows.length);
 }
 switch(operation){
 case 'github.repository':{
  return result({repositoryId,fullName:cleanReference(repo.full_name,token),private:repo.private,defaultBranch:cleanReference(repo.default_branch,token),...observation()});
 }
 case 'github.source':{
  const input=M04OperationRegistry[operation].input.parse(args);
  const commit=parse(commitSchema,await get('/git/commits/'+input.commit));
  if(commit.sha!==input.commit)throw new ConnectorFault('scope_mismatch');
  // Bound recursive tree read and reject any truncation. Do not follow symlinks,
  // gitlinks/submodules, indirect alias or a floating branch ref.
  const tree=parse(treeSchema,await get('/git/trees/'+commit.tree.sha+'?recursive=1',1_048_576));
  if(tree.sha!==commit.tree.sha)throw new ConnectorFault('scope_mismatch');
  if(tree.truncated)throw new ConnectorFault('response_too_large');
  const matches=tree.tree.filter(item=>item.path===input.path);
  if(matches.length!==1)throw new ConnectorFault('scope_mismatch');
  const entry=matches[0];
  if(!entry||entry.type!=='blob'||!['100644','100755'].includes(entry.mode)||entry.size===undefined||entry.size>16000)throw new ConnectorFault('invalid_response');
  const blob=parse(blobSchema,await get('/git/blobs/'+entry.sha,65_536));
  if(blob.sha!==entry.sha||blob.size!==entry.size)throw new ConnectorFault('scope_mismatch');
  const bytes=readBase64(blob.content,blob.size);
  const digest=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  if(digest!==entry.sha)throw new ConnectorFault('scope_mismatch');
  const raw=decodeUtf8(bytes);if(raw.includes('\0'))throw new ConnectorFault('invalid_response');
  const projected=redactExternalText(raw,token),capped=boundedText(projected.text,13_000);
  const redacted=projected.redacted||capped.truncated;
  return result({repositoryId,path:cleanReference(input.path,token),commit:input.commit,blobSha:entry.sha,text:capped.text,redacted,...observation()},redacted);
 }
 case 'github.issues':return inspectList('issues',M04OperationRegistry[operation].input.parse(args),repo);
 case 'github.pulls':return inspectList('pulls',M04OperationRegistry[operation].input.parse(args),repo);
 case 'github.ci':{
  const input=M04OperationRegistry[operation].input.parse(args),run=await getRun(input);
  const jobs:Job[]=[];
  let totalJobs:number|null=null,complete=true;
  for(let page=1;page<=2;page++){
   let pageData:z.infer<typeof jobsSchema>;
   try{pageData=parse(jobsSchema,await get('/actions/runs/'+input.runId+'/attempts/'+input.attempt+'/jobs?per_page=25&page='+page,1_048_576));}
   catch(error){
    // A second page provider outage/rate limit may leave valid partial
    // observations, but never skip a malformed/substituted page or authorization
    // failure. Re-read current run after even a partial observation.
    if(page===2&&error instanceof ConnectorFault&&['provider_unavailable','rate_limited','timeout','response_too_large'].includes(error.reason)){complete=false;break;}
    throw error;
   }
   if(totalJobs===null)totalJobs=pageData.total_count;
   if(totalJobs!==pageData.total_count||pageData.jobs.length!==Math.min(25,Math.max(0,totalJobs-(page-1)*25)))throw new ConnectorFault('invalid_response');
   for(const job of pageData.jobs){
    requireJob(job,input);
    if(jobs.some(old=>old.id===job.id))throw new ConnectorFault('invalid_response');
    jobs.push(job);
    if(job.steps===undefined)complete=false;
   }
   if(jobs.length>=totalJobs)break;
  }
  if(totalJobs===null)throw new ConnectorFault('invalid_response');
  await confirmRun(run,input);
  complete &&=jobs.length===totalJobs;
  let sanitized=false;
  const projected=jobs.map(job=>{
   const name=cleanLabel(job.name,token,128);sanitized||=name!==job.name;
   return {jobId:job.id,name,status:job.status,conclusion:job.conclusion,steps:job.steps?.length??0};
  });
  return result({repositoryId,headSha:input.headSha,runId:input.runId,attempt:input.attempt,status:run.status,conclusion:run.conclusion,
   workflowId:run.workflow_id,jobs:projected,totalJobs,observedJobs:projected.length,observedSteps:projected.reduce((sum,item)=>sum+item.steps,0),complete,...observation()},!complete||sanitized);
 }
 case 'github.logs':{
  const input=M04OperationRegistry[operation].input.parse(args),run=await getRun(input);
  const job=parse(jobSchema,await get('/actions/jobs/'+input.jobId));
  requireJob(job,input);if(job.id!==input.jobId)throw new ConnectorFault('scope_mismatch');
  if(job.status!=='completed'||job.conclusion===null||!['failure','cancelled','timed_out','startup_failure','action_required'].includes(job.conclusion))throw new ConnectorFault('denied');
  let response=await request('/actions/jobs/'+input.jobId+'/logs',131_072);
  if(response.status===302){
   const location=response.headers.location;
   if(!location)throw new ConnectorFault('redirect_blocked');
   let url:URL;
   try{url=parsePublicUrl(location,true);}catch{throw new ConnectorFault('redirect_blocked');}
   if(!logHosts.has(url.hostname)||url.href.includes(token))throw new ConnectorFault('redirect_blocked');
   if(calls>=M04OperationRegistry[operation].maxUnits)throw new ConnectorFault('budget_exhausted');
   calls++;
   // Signed URL is used once in memory only. No bearer, cookies, or provider
   // authorization crosses origins; no additional redirects.
   response=await transport.request(url,{method:'GET',headers:{accept:'text/plain,application/octet-stream','user-agent':'Imbalance-GitHub/1'},
    maxBytes:131_072,signal,allowSignedQuery:true,...(ctx.beforeDispatch?{beforeDispatch:ctx.beforeDispatch}:{})});
  }
  expectSuccess(response);
  const contentType=response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if(contentType!=='text/plain'&&contentType!=='application/octet-stream')throw new ConnectorFault('invalid_response');
  const raw=decodeUtf8(response.body);if(raw.includes('\0'))throw new ConnectorFault('invalid_response');
  const clean=redactExternalText(raw,token),capped=boundedText(clean.text,4096);
  await confirmRun(run,input);
  return result({repositoryId,headSha:input.headSha,runId:input.runId,attempt:input.attempt,jobId:input.jobId,excerpt:capped.text,truncated:capped.truncated,redacted:clean.redacted,...observation()},clean.redacted||capped.truncated);
 }
 }
}
