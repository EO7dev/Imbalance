import {createHash} from 'node:crypto';
import {ARTIFACT_MAX_BYTES,ARTIFACT_MAX_FILE_BYTES,ARTIFACT_MAX_FILES,ArtifactPath,GitHubArtifactSource,Id} from '@imbalance/contracts';
import type {GitHubArtifactSource as Source} from '@imbalance/contracts';
import {ArtifactFault,verifyGitTree,verifyDependency} from './index.js';
import type {BuildBinding,GitFile,GitHubSourcePort,NpmFetchPort,LockedDependency,SourceRead} from './index.js';

/** Trusted server transport only. Production default uses fetch with no redirect. */
export type ArtifactHttpTransport=(url:string,init:RequestInit)=>Promise<Response>;
export interface InstallationCredentialPort{
 /** Lookup current creator-authenticated installation consent for exact numeric repository.
  * Return null when expired/revoked; token must come from a trusted server secret store.
  * Never accept this from browser, creator package, agent frame or arbitrary config URLs.
  */
 current(creatorId:string,repositoryId:number,repository:string,signal:AbortSignal):Promise<{creatorId:string,repositoryId:number,repository:string,installationId:number,installationToken:string,expiresAt:string}|null>;
}
const fail=():never=>{throw new ArtifactFault('INVALID_PACKAGE')};
const deny=():never=>{throw new ArtifactFault('SOURCE_UNAUTHORIZED')};
const external=():never=>{throw new ArtifactFault('BUILD_UNAVAILABLE')};
type Obj=Record<string,unknown>;
function isObject(v:unknown):v is Obj{return v!==null&&typeof v==='object'&&!Array.isArray(v)}
const hex40=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
function safeSource(source:Source):Source{const p=GitHubArtifactSource.safeParse(source);if(!p.success)return fail();return p.data}
function combined(signal:AbortSignal){return AbortSignal.any([signal,AbortSignal.timeout(10000)])}
async function guarded<T>(signal:AbortSignal,fn:()=>Promise<T>):Promise<T>{
 signal.throwIfAborted();
 return new Promise<T>((resolve,reject)=>{
  const abort=()=>{reject(new ArtifactFault('BUILD_UNAVAILABLE'))};
  signal.addEventListener('abort',abort,{once:true});
  void fn().then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}
async function bounded(transport:ArtifactHttpTransport,url:string,headers:HeadersInit,max:number,outer:AbortSignal):Promise<Uint8Array>{
 const signal=combined(outer);
 return guarded(signal,async()=>{
  let response:Response;
  try{response=await transport(url,{method:'GET',headers,redirect:'error',signal})}catch{return external()}
  if(response.status!==200||response.redirected||!response.body||response.url&&response.url!==url){
   if(response.body)await response.body.cancel().catch(()=>undefined);
   return external();
  }
  const length=response.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max)){await response.body.cancel().catch(()=>undefined);return fail()}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  try{
   while(true){
    signal.throwIfAborted();
    const next=await reader.read();if(next.done)break;
    total+=next.value.byteLength;if(total>max)return fail();
    chunks.push(next.value);
   }
   return Buffer.concat(chunks,total);
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock()}
 });
}
function decode(bytes:Uint8Array):Obj{
 try{const json:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!isObject(json))return fail();return json}catch{return fail()}
}
const github='https://api.github.com';
const gitBlob=(bytes:Uint8Array)=>createHash('sha1').update('blob '+bytes.byteLength+'\0').update(bytes).digest('hex');
export class InstalledGitHubReader implements GitHubSourcePort{
 constructor(private readonly grants:InstallationCredentialPort,private readonly transport:ArtifactHttpTransport=fetch){}
 private async token(creatorId:string,source:Source,signal:AbortSignal):Promise<string>{
  if(!Id.safeParse(creatorId).success)return deny();
  const grant=await this.grants.current(creatorId,source.repositoryId,source.repository,signal);
  if(!grant||grant.creatorId!==creatorId||grant.repositoryId!==source.repositoryId||grant.repository!==source.repository||!Number.isSafeInteger(grant.installationId)||grant.installationId<1||!/^ghs_[A-Za-z0-9_]{20,512}$/.test(grant.installationToken)||!Number.isFinite(Date.parse(grant.expiresAt))||Date.parse(grant.expiresAt)<=Date.now())return deny();
  const token=grant.installationToken;
  // An installation token can be scoped to a smaller repository set. Verify exact live membership; never follow response URLs.
  for(let page=1;page<=10;page++){
   const data=await this.get('/installation/repositories?per_page=100&page='+page,token,2*1024*1024,signal);
   if(!Array.isArray(data.repositories)||data.repositories.length>100||typeof data.total_count!=='number'||!Number.isSafeInteger(data.total_count))return deny();
   if(data.repositories.some(r=>isObject(r)&&r.id===source.repositoryId&&typeof r.full_name==='string'&&r.full_name.toLowerCase()===source.repository))return token;
   if(data.repositories.length<100||page*100>=data.total_count)break;
  }
  return deny();
 }
 private async get(path:string,token:string,max:number,signal:AbortSignal){
  return decode(await bounded(this.transport,github+path,{'Accept':'application/vnd.github+json','Authorization':'Bearer '+token,'X-GitHub-Api-Version':'2026-03-10','User-Agent':'Imbalance-artifact-fetcher'},max,signal));
 }
 async authorize(binding:BuildBinding,signal:AbortSignal):Promise<boolean>{
  const source=safeSource(binding.source);
  try{await this.token(binding.creatorId,source,signal);return true}catch(e){if(e instanceof ArtifactFault&&e.reason==='SOURCE_UNAUTHORIZED')return false;throw e}
 }
 /** Resolve a user-requested pinned commit to its tree using GitHub's authenticated Git database.
  * The commit->tree association is trusted provider metadata, not reconstructed raw commit bytes.
  */
 async resolveSource(creatorId:string,request:Omit<Source,'tree'>,signal:AbortSignal):Promise<Source>{
  const requested=safeSource({...request,tree:'0'.repeat(40)}),token=await this.token(creatorId,requested,signal);
  const repo=await this.get('/repos/'+requested.repository,token,256*1024,signal);
  if(repo.id!==requested.repositoryId||typeof repo.full_name!=='string'||repo.full_name.toLowerCase()!==requested.repository)return deny();
  const commit=await this.get('/repos/'+requested.repository+'/git/commits/'+requested.commit,token,256*1024,signal);
  if(commit.sha!==requested.commit||!isObject(commit.tree)||!hex40(commit.tree.sha))return fail();
  return {...request,tree:commit.tree.sha};
 }
 async fetch(binding:BuildBinding,signal:AbortSignal):Promise<SourceRead>{
  const source=safeSource(binding.source),resolved=await this.resolveSource(binding.creatorId,{repositoryId:source.repositoryId,repository:source.repository,commit:source.commit},signal);
  if(resolved.tree!==source.tree)return fail();
  const token=await this.token(binding.creatorId,source,signal),base='/repos/'+source.repository+'/git';
  const t=await this.get(base+'/trees/'+source.tree+'?recursive=1',token,2*1024*1024,signal);
  if(t.sha!==source.tree||t.truncated!==false||!Array.isArray(t.tree)||t.tree.length>ARTIFACT_MAX_FILES*2)return fail();
  const entries:{path:string,mode:'100644'|'100755',size:number,sha:string}[]=[];
  const seen=new Set<string>();let total=0;
  for(const v of t.tree){
   if(!isObject(v)||typeof v.path!=='string'||!ArtifactPath.safeParse(v.path).success||!hex40(v.sha))return fail();
   const key=v.path.toLowerCase();if(seen.has(key))return fail();seen.add(key);
   if(v.type==='tree'&&v.mode==='040000')continue;
   if(v.type!=='blob'||(v.mode!=='100644'&&v.mode!=='100755')||typeof v.size!=='number'||!Number.isSafeInteger(v.size)||v.size<0||v.size>ARTIFACT_MAX_FILE_BYTES)return fail();
   total+=v.size;if(total>ARTIFACT_MAX_BYTES||entries.length>=ARTIFACT_MAX_FILES)return fail();
   entries.push({path:v.path,mode:v.mode,size:v.size,sha:v.sha});
  }
  const files:GitFile[]=[];
  for(const v of entries){
   signal.throwIfAborted();
   const b=await this.get(base+'/blobs/'+v.sha,token,Math.ceil(v.size*1.5)+8192,signal);
   if(b.sha!==v.sha||b.size!==v.size||b.encoding!=='base64'||typeof b.content!=='string')return fail();
   const content=b.content.replaceAll('\n','');
   if(!/^[A-Za-z0-9+/]*={0,2}$/.test(content))return fail();
   const bytes=Buffer.from(content,'base64');
   if(bytes.length!==v.size||bytes.toString('base64')!==content||gitBlob(bytes)!==v.sha)return fail();
   files.push({path:v.path,mode:v.mode,bytes});
  }
  verifyGitTree(source,files);
  // Recheck current consent/installation after potentially lengthy fetching.
  await this.token(binding.creatorId,source,signal);
  return {verifiedCommit:resolved,files};
 }
}
export class NpmRegistryReader implements NpmFetchPort{
 constructor(private readonly transport:ArtifactHttpTransport=fetch){}
 async fetch(dependency:LockedDependency,signal:AbortSignal):Promise<Uint8Array>{
  if(!/^https:\/\/registry\.npmjs\.org\/(?:@?[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*\/-\/[a-z0-9][a-z0-9._+-]*\.tgz$/.test(dependency.url)||dependency.url.includes('..')||dependency.url.length>512||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(dependency.integrity))return fail();
  const bytes=await bounded(this.transport,dependency.url,{'Accept':'application/octet-stream'},ARTIFACT_MAX_BYTES,signal);
  verifyDependency(dependency,bytes);return bytes;
 }
}
