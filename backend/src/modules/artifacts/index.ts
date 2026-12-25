import {createHash} from 'node:crypto';
import {
 ARTIFACT_MAX_BYTES,ARTIFACT_MAX_FILE_BYTES,ARTIFACT_MAX_FILES,
 ArtifactPath,ArtifactManifest,ArtifactRegistration,GitHubArtifactSource,ArtifactEntrypoint,ArtifactCheckpointFormat,Id,
} from '@imbalance/contracts';
import type {ArtifactManifest as Manifest,ArtifactRegistration as Registration,GitHubArtifactSource as Source} from '@imbalance/contracts';

export type ArtifactBytes={path:string,bytes:Uint8Array};
export type ManifestInput=Pick<Manifest,'source'|'lockfileDigest'|'entrypoint'|'buildImageDigest'|'checkpointFormat'>;
const sha256=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
export class ArtifactFault extends Error{
 constructor(readonly reason:'INVALID_PACKAGE'|'SOURCE_UNAUTHORIZED'|'BUILD_UNAVAILABLE'|'ARTIFACT_UNVERIFIED'){
  super(reason);this.name='ArtifactFault';
 }
}
const invalid=():never=>{throw new ArtifactFault('INVALID_PACKAGE')};
const unverified=():never=>{throw new ArtifactFault('ARTIFACT_UNVERIFIED')};
function records(files:readonly ArtifactBytes[]){
 if(!Array.isArray(files)||files.length>ARTIFACT_MAX_FILES||files.length<1)return invalid();
 let total=0;
 const nodes=new Map<string,{path:string,file:boolean}>();
 const result=files.map(file=>{
  if(!ArtifactPath.safeParse(file.path).success||!(file.bytes instanceof Uint8Array)||file.bytes.byteLength>ARTIFACT_MAX_FILE_BYTES)return invalid();
  total+=file.bytes.byteLength;
  if(total>ARTIFACT_MAX_BYTES)return invalid();
  const segments=file.path.split('/');
  for(let i=1;i<=segments.length;i++){
   const path=segments.slice(0,i).join('/'),key=path.toLowerCase(),isFile=i===segments.length,earlier=nodes.get(key);
   if(earlier&&(earlier.path!==path||earlier.file||isFile))return invalid();
   nodes.set(key,{path,file:isFile});
  }
  return {path:file.path,size:file.bytes.byteLength,sha256:sha256(file.bytes)};
 });
 return result.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
export function makeManifest(input:ManifestInput,files:readonly ArtifactBytes[]):Manifest{
 const p=ArtifactManifest.safeParse({...input,format:1,runtime:'node24',sdkRevision:1,files:records(files)});
 if(!p.success)return invalid();
 return p.data;
}
/** Canonical JSON tuple encoding, UTF-8 SHA256; contract v1 never changes. */
export function artifactDigest(raw:unknown):string{
 const m=ArtifactManifest.parse(raw);
 return sha256(JSON.stringify(['imbalance-artifact-v1',m.source.repositoryId,m.source.repository,m.source.commit,m.source.tree,m.lockfileDigest,m.runtime,m.sdkRevision,m.checkpointFormat,m.entrypoint,m.buildImageDigest,m.files.map(f=>[f.path,f.size,f.sha256])]));
}
export function verifyArtifact(raw:unknown,files:readonly ArtifactBytes[]):Registration{
 const parsed=ArtifactRegistration.safeParse(raw);
 if(!parsed.success)return unverified();
 const {manifest,artifactDigest:digest}=parsed.data;
 if(artifactDigest(manifest)!==digest||JSON.stringify(records(files))!==JSON.stringify(manifest.files))return unverified();
 return parsed.data;
}

type JsonRecord=Record<string,unknown>;
function object(x:unknown):x is JsonRecord{return typeof x==='object'&&x!==null&&!Array.isArray(x)}
function parseJson(bytes:Uint8Array):unknown{
 if(bytes.byteLength>ARTIFACT_MAX_FILE_BYTES)return invalid();
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{return invalid()}
}
export type LockedDependency={url:string,integrity:string};
const semver=/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export function validateNpmLockfile(bytes:Uint8Array):LockedDependency[]{
 const parsed=parseJson(bytes);
 if(!object(parsed)||parsed.lockfileVersion!==3||!object(parsed.packages)||!object(parsed.packages[''])||'dependencies' in parsed)return invalid();
 const entries=Object.entries(parsed.packages);
 if(entries.length>512)return invalid();
 const deps=new Map<string,LockedDependency>();
 for(const [path,p] of entries){
  if(!object(p)||p.link!==undefined||p.inBundle!==undefined||p.bundled!==undefined||p.workspaces!==undefined)return invalid();
  if(path==='')continue;
  if(!ArtifactPath.safeParse(path).success||!path.startsWith('node_modules/')||typeof p.version!=='string'||!semver.test(p.version))return invalid();
  if(typeof p.resolved!=='string'||p.resolved.length>512||!/^https:\/\/registry\.npmjs\.org\/(?:@?[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*\/-\/[a-z0-9][a-z0-9._+-]*\.tgz$/.test(p.resolved)||p.resolved.includes('..'))return invalid();
  if(typeof p.integrity!=='string'||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(p.integrity))return invalid();
  const b64=p.integrity.slice(7),hash=Buffer.from(b64,'base64');
  if(hash.length!==64||hash.toString('base64')!==b64)return invalid();
  const old=deps.get(p.resolved);
  if(old&&old.integrity!==p.integrity)return invalid();
  deps.set(p.resolved,{url:p.resolved,integrity:p.integrity});
 }
 return [...deps.values()].sort((a,b)=>a.url<b.url?-1:a.url>b.url?1:0);
}
export function verifyDependency(spec:LockedDependency,bytes:Uint8Array):void{
 if(bytes.byteLength>ARTIFACT_MAX_BYTES||'sha512-'+createHash('sha512').update(bytes).digest('base64')!==spec.integrity)return invalid();
}

export type GitFile=ArtifactBytes&{mode:'100644'|'100755'};
function gitObject(type:'blob'|'tree'|'commit',bytes:Uint8Array){
 return createHash('sha1').update(type+' '+bytes.byteLength+'\0').update(bytes).digest('hex');
}
type GitTree={files:Map<string,GitFile>,dirs:Map<string,GitTree>};
const newTree=():GitTree=>({files:new Map(),dirs:new Map()});
export function verifySourceTree(source:Source,commitBytes:Uint8Array,files:readonly GitFile[]):void{
 GitHubArtifactSource.parse(source);
 if(!(commitBytes instanceof Uint8Array)||commitBytes.byteLength>65536||gitObject('commit',commitBytes)!==source.commit)return invalid();
 const firstLine=Buffer.from(commitBytes).toString('utf8').split('\n',1)[0];
 if(firstLine!=='tree '+source.tree)return invalid();
 verifyGitTree(source,files);
}
export function verifyGitTree(source:Source,files:readonly GitFile[]):void{
 GitHubArtifactSource.parse(source);
 records(files);
 const root=newTree();
 for(const file of files){
  if(file.mode!=='100644'&&file.mode!=='100755')return invalid();
  const segments=file.path.split('/'),leaf=segments.pop();if(!leaf)return invalid();
  let node=root;
  for(const dir of segments){let next=node.dirs.get(dir);if(!next){next=newTree();node.dirs.set(dir,next)}node=next}
  node.files.set(leaf,file);
 }
 function hash(node:GitTree):string{
  const entries:{name:string,sort:string,mode:string,hash:string}[]=[...node.files.entries()].map(([name,f])=>({name,sort:name,mode:f.mode,hash:gitObject('blob',f.bytes)}));
  for(const [name,sub] of node.dirs)entries.push({name,sort:name+'/',mode:'40000',hash:hash(sub)});
  entries.sort((a,b)=>a.sort<b.sort?-1:a.sort>b.sort?1:0);
  return gitObject('tree',Buffer.concat(entries.map(e=>Buffer.concat([Buffer.from(e.mode+' '+e.name+'\0'),Buffer.from(e.hash,'hex')]))));
 }
 if(hash(root)!==source.tree)return invalid();
}

export type BuildBinding={creatorId:string,source:Source,entrypoint:string,buildImageDigest:string,checkpointFormat:string};
export type SourceRead={files:GitFile[]}&({commitBytes:Uint8Array}|{verifiedCommit:Source});
export interface GitHubSourcePort{
 /** Server-side installation consent, current immutable repo numeric ID and exact commit. Never pass tokens into the sandbox. */
 authorize(binding:BuildBinding,signal:AbortSignal):Promise<boolean>;
 /** Bounded fixed-host reads only, no submodule, symlink, git CLI or untrusted code execution. */
 fetch(binding:BuildBinding,signal:AbortSignal):Promise<SourceRead>;
}
export interface NpmFetchPort{
 /** Fixed reviewed npm registry, redirect disabled, streaming size bounded. */
 fetch(dependency:LockedDependency,signal:AbortSignal):Promise<Uint8Array>;
}
export interface IsolatedBuildPort{
 /** Trusted provider gate must be independently verified, not derived from creator claims. */
 ready(imageDigest:string,signal:AbortSignal):Promise<boolean>;
 /** Distinct zero-egress build sandbox, no credentials or employer data; returned files traversed by trusted adapter. */
 build(input:{binding:BuildBinding,source:readonly GitFile[],dependencies:readonly {spec:LockedDependency,bytes:Uint8Array}[]},signal:AbortSignal):Promise<{imageDigest:string,cleanupConfirmed:boolean,files:ArtifactBytes[]}>;
}
export interface ImmutableArtifactPort{
 /** Durable private creator scope; no overwrite, keyed by content digest. */
 put(creatorId:string,registration:Registration,files:readonly ArtifactBytes[],signal:AbortSignal):Promise<void>;
 read(creatorId:string,digest:string,signal:AbortSignal):Promise<{registration:unknown,files:ArtifactBytes[]}>;
}
/** No local creator execution: all code and lifecycle scripts stay behind a separately attested build port. */
export async function packageArtifact(binding:BuildBinding,ports:{github:GitHubSourcePort,npm:NpmFetchPort,builder:IsolatedBuildPort,storage:ImmutableArtifactPort},signal:AbortSignal):Promise<Registration>{
 if(!GitHubArtifactSource.safeParse(binding.source).success||!ArtifactEntrypoint.safeParse(binding.entrypoint).success||!ArtifactCheckpointFormat.safeParse(binding.checkpointFormat).success||!Id.safeParse(binding.creatorId).success||!/^[0-9a-f]{64}$/.test(binding.buildImageDigest))return invalid();
 signal.throwIfAborted();
 if(!await ports.github.authorize(binding,signal))throw new ArtifactFault('SOURCE_UNAUTHORIZED');
 if(!await ports.builder.ready(binding.buildImageDigest,signal))throw new ArtifactFault('BUILD_UNAVAILABLE');
 const source=await ports.github.fetch(binding,signal);
 if('commitBytes' in source)verifySourceTree(binding.source,source.commitBytes,source.files);
 else {
  const c=GitHubArtifactSource.parse(source.verifiedCommit);
  if(c.repositoryId!==binding.source.repositoryId||c.repository!==binding.source.repository||c.commit!==binding.source.commit||c.tree!==binding.source.tree)return invalid();
  verifyGitTree(c,source.files);
 }
 const lock=source.files.find(f=>f.path==='package-lock.json');
 const pkg=source.files.find(f=>f.path==='package.json');
 if(!lock||!pkg)return invalid();
 const config=parseJson(pkg.bytes);
 if(!object(config)||config.workspaces!==undefined)return invalid();
 const deps=validateNpmLockfile(lock.bytes);
 let total=0;
 const dependencies:{spec:LockedDependency,bytes:Uint8Array}[]=[];
 for(const spec of deps){
  signal.throwIfAborted();
  const bytes=await ports.npm.fetch(spec,signal);verifyDependency(spec,bytes);
  total+=bytes.byteLength;if(total>ARTIFACT_MAX_BYTES)return invalid();
  dependencies.push({spec,bytes});
 }
 if(!await ports.github.authorize(binding,signal))throw new ArtifactFault('SOURCE_UNAUTHORIZED');
 signal.throwIfAborted();
 const receipt=await ports.builder.build({binding,source:source.files,dependencies},signal);
 if(receipt.imageDigest!==binding.buildImageDigest||receipt.cleanupConfirmed!==true)return unverified();
 const manifest=makeManifest({source:binding.source,entrypoint:binding.entrypoint,buildImageDigest:binding.buildImageDigest,checkpointFormat:binding.checkpointFormat,lockfileDigest:sha256(lock.bytes)},receipt.files);
 const registration={manifest,artifactDigest:artifactDigest(manifest)};
 if(!await ports.github.authorize(binding,signal))throw new ArtifactFault('SOURCE_UNAUTHORIZED');
 signal.throwIfAborted();
 await ports.storage.put(binding.creatorId,registration,receipt.files,signal);
 const readback=await ports.storage.read(binding.creatorId,registration.artifactDigest,signal);
 const checked=verifyArtifact(readback.registration,readback.files);
 if(checked.artifactDigest!==registration.artifactDigest)return unverified();
 return checked;
}

export {InstalledGitHubReader,NpmRegistryReader} from './readers.js';
export type {InstallationCredentialPort,ArtifactHttpTransport} from './readers.js';
