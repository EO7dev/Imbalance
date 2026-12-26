import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {executeGitHub} from '../src/modules/managed-tools/github.js';
import {ConnectorFault} from '../src/modules/managed-tools/network.js';
import type {SafeTransport,SafeRequest,WireResponse,ConnectorContext} from '../src/modules/managed-tools/network.js';
const credential='synthetic-github-test-token';
const ctx:ConnectorContext={credential,resource:'42',signal:new AbortController().signal};
const headSha='a'.repeat(40),treeSha='b'.repeat(40);
const scope={headSha,runId:'100',attempt:2};
const repo={id:42,full_name:'example/fixture',private:true,default_branch:'main'};
const job=(id:number,steps:unknown[]=[])=>
 ({id,run_id:100,run_attempt:2,head_sha:headSha,name:'CI job '+id,status:'completed',conclusion:'failure',steps});
const run={id:100,run_attempt:2,head_sha:headSha,repository:{id:42},workflow_id:20,status:'completed',conclusion:'failure'};
const json=(raw:unknown,status=200,headers:Record<string,string>={}):WireResponse=>({status,headers:{'content-type':'application/json',...headers},body:Buffer.from(JSON.stringify(raw))});
const denial=(reason:string)=>(err:unknown)=>err instanceof ConnectorFault&&err.reason===reason&&!err.message.includes(credential);
function fixture(replies:WireResponse[]){
 const calls:{url:URL;options:SafeRequest}[]=[];
 const transport:SafeTransport={async request(url,options){calls.push({url,options});const reply=replies.shift();assert.ok(reply);return reply;}};
 return {calls,transport};
}
test('GitHub never accepts guest repo selectors, malformed resource or cross-tenant numeric repo result',async()=>{
 const f=fixture([]);
 await assert.rejects(()=>executeGitHub('github.repository',{repositoryId:'42'},ctx,f.transport),denial('invalid_input'));
 await assert.rejects(()=>executeGitHub('github.repository',{}, {...ctx,resource:'example/fixture'},f.transport),denial('denied'));
 await assert.rejects(()=>executeGitHub('github.repository',{}, {...ctx,credential:null},f.transport),denial('denied'));
 assert.equal(f.calls.length,0);
 const mismatch=fixture([json({...repo,id:43})]);
 await assert.rejects(()=>executeGitHub('github.repository',{},ctx,mismatch.transport),denial('scope_mismatch'));
 assert.equal(mismatch.calls[0]?.url.href,'https://api.github.com/repositories/42');
});
test('GitHub source proves pinned commit tree and actual blob digest, refusing substituted path, symlink and tree truncation',async()=>{
 const content='export const fixture = 1;\n';
 const blobSha=createHash('sha1').update('blob '+Buffer.byteLength(content)+'\0').update(content).digest('hex');
 const commit={sha:headSha,tree:{sha:treeSha}};
 const entry={path:'src/example.ts',mode:'100644',type:'blob',sha:blobSha,size:Buffer.byteLength(content)};
 const tree={sha:treeSha,truncated:false,tree:[entry]};
 const blob={sha:blobSha,size:entry.size,encoding:'base64',content:Buffer.from(content).toString('base64')};
 const input={path:'src/example.ts',commit:headSha};
 const f=fixture([json(repo),json(commit),json(tree),json(blob)]);
 const result=await executeGitHub('github.source',input,ctx,f.transport);
 assert.equal(result.units,4);assert.equal(result.partial,false);assert.ok(JSON.stringify(result).includes(blobSha));assert.ok(JSON.stringify(result).includes('export const fixture'));
 assert.ok(f.calls.every(call=>call.url.pathname.startsWith('/repositories/42')));
 for(const bad of [
  fixture([json(repo),json({...commit,sha:'c'.repeat(40)})]),
  fixture([json(repo),json(commit),json({...tree,truncated:true})]),
  fixture([json(repo),json(commit),json({...tree,tree:[{...entry,mode:'120000'}]})]),
  fixture([json(repo),json(commit),json({...tree,tree:[{...entry,path:'other.ts'}]})]),
  fixture([json(repo),json(commit),json(tree),json({...blob,content:Buffer.from('malicious content').toString('base64')})])
 ])await assert.rejects(()=>executeGitHub('github.source',input,ctx,bad.transport),e=>e instanceof ConnectorFault);
});
test('issues/pulls are paginated with numeric authority and do not follow provider link or mix repositories',async()=>{
 const row={number:12,title:'Open issue',state:'open',html_url:'https://github.com/example/fixture/issues/12',updated_at:'2026-01-01T00:00:00Z'};
 const f=fixture([json(repo),json([row],200,{link:'<https://api.github.com/repositories/42/issues?page=2>; rel="next"'})]);
 const result=await executeGitHub('github.issues',{page:1},ctx,f.transport);
 assert.equal(result.partial,true);assert.equal(f.calls.length,2);
 const wrong=fixture([json(repo),json([{...row,html_url:'https://github.com/other/repo/issues/12'}])]);
 await assert.rejects(()=>executeGitHub('github.issues',{page:1},ctx,wrong.transport),denial('scope_mismatch'));
 const abuse=fixture([]);
 await assert.rejects(()=>executeGitHub('github.issues',{page:11},ctx,abuse.transport),denial('invalid_input'));assert.equal(abuse.calls.length,0);
});
test('CI result separates provider conclusion, observed jobs/steps and exact run attempt',async()=>{
 const jobs=[job(10),job(11,[{number:1,name:'test',status:'completed',conclusion:'failure'}]),job(12)];
 const f=fixture([json(repo),json(run),json({total_count:3,jobs}),json(run)]);
 const result=await executeGitHub('github.ci',scope,ctx,f.transport);
 assert.ok(JSON.stringify(result).includes('"conclusion":"failure"'));assert.ok(JSON.stringify(result).includes('"observedJobs":3'));assert.ok(JSON.stringify(result).includes('"observedSteps":1'));assert.ok(JSON.stringify(result).includes('"complete":true'));
 assert.ok(f.calls[2]?.url.pathname.includes('/runs/100/attempts/2/jobs'));
 const missing=fixture([json(repo),json(run),json({total_count:26,jobs:Array.from({length:25},(_,i)=>job(i+1))}),json({},503),json(run)]);
 const partial=await executeGitHub('github.ci',scope,ctx,missing.transport);
 assert.equal(partial.partial,true);assert.ok(JSON.stringify(partial).includes('"complete":false'));assert.ok(JSON.stringify(partial).includes('"observedJobs":25'));assert.ok(JSON.stringify(partial).includes('"totalJobs":26'));
 for(const bad of [
  fixture([json(repo),json({...run,head_sha:'c'.repeat(40)})]),
  fixture([json(repo),json({...run,run_attempt:3})]),
  fixture([json(repo),json(run),json({total_count:1,jobs:[{...job(1),run_attempt:1}]})]),
  fixture([json(repo),json(run),json({total_count:2,jobs:[job(1),job(1)]})]),
  fixture([json(repo),json(run),json({total_count:1,jobs:[job(1)]}),json({...run,run_attempt:3})])
 ])await assert.rejects(()=>executeGitHub('github.ci',scope,ctx,bad.transport),e=>e instanceof ConnectorFault);
});
test('failure log download restricts signed origins, never forwards credentials, redacts known secrets, binds job membership',async()=>{
 const raw='failed with Authorization: Bearer '+credential+'\n'+'test error\n';
 const f=fixture([json(repo),json(run),json(job(10)),{status:302,headers:{location:'https://results-receiver.actions.githubusercontent.com/download?signature=opaque'},body:Buffer.alloc(0)},{status:200,headers:{'content-type':'text/plain'},body:Buffer.from(raw)},json(run)]);
 const result=await executeGitHub('github.logs',{...scope,jobId:'10'},ctx,f.transport);
 assert.equal(result.partial,true);assert.ok(!JSON.stringify(result).includes(credential));assert.ok(JSON.stringify(result).includes('[REDACTED]'));assert.equal(f.calls[4]?.options.headers.authorization,undefined);
 assert.equal(f.calls[4]?.options.allowSignedQuery,true);
 const wrong=fixture([json(repo),json(run),json({...job(10),run_id:101})]);
 await assert.rejects(()=>executeGitHub('github.logs',{...scope,jobId:'10'},ctx,wrong.transport),denial('scope_mismatch'));assert.equal(wrong.calls.length,3);
 const redirect=fixture([json(repo),json(run),json(job(10)),{status:302,headers:{location:'https://evil.example.net/download'},body:Buffer.alloc(0)}]);
 await assert.rejects(()=>executeGitHub('github.logs',{...scope,jobId:'10'},ctx,redirect.transport),denial('redirect_blocked'));assert.equal(redirect.calls.length,4);
});
test('GitHub read-only provider errors and redirect outside logs fail without copying body, no retry',async()=>{
 for(const [reply,reason] of [[json({message:credential},429),'rate_limited'],[json({message:credential},401),'denied'],[{status:302,headers:{location:'https://evil.example.net'},body:Buffer.alloc(0)},'redirect_blocked']] as const){
  const f=fixture([reply]);await assert.rejects(()=>executeGitHub('github.repository',{},ctx,f.transport),denial(reason));assert.equal(f.calls.length,1);assert.equal(f.calls[0]?.options.method,'GET');
 }
});
