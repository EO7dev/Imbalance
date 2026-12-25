import {createHash,verify,createPublicKey} from 'node:crypto';
import {z} from 'zod';

export type SandboxSpec={runId:string,deadlineAt:number,cpuCount:number,memoryMB:number,diskMB:number};
export type SandboxHandle={id:string,runId:string,deadlineAt:number};
export type SandboxFile={path:string,contents:Uint8Array,sha256:string};
export type SandboxReadiness={provider:'e2b',evidenceDigest:string,templateId:string,imageDigest:string,validUntil:number,cpuCount:number,memoryMB:number,diskMB:number,maxRateMicrosPerSecond:number,maxProvisionMillis:number};
export interface SandboxProvider{
 ready():Promise<SandboxReadiness>;
 provision(spec:SandboxSpec):Promise<SandboxHandle>;
 stage(handle:SandboxHandle,files:readonly SandboxFile[]):Promise<void>;
 start(handle:SandboxHandle,entrypoint:string,input:string,onFrame:(frame:string)=>Promise<string|null>,signal?:AbortSignal):Promise<{exitCode:number,stderrBytes:number,stdoutBytes:number}>;
 inspect(handle:SandboxHandle):Promise<'running'|'absent'|'unknown'>;
 cleanup(handle:SandboxHandle):Promise<'absent'|'unknown'>;
 reconcile(runId:string):Promise<{state:'absent'|'unknown'|'found',handles:SandboxHandle[]}>;
}
export class SandboxFault extends Error{
 constructor(readonly code:'BLOCKED'|'INVALID_INPUT'|'RECONCILIATION_REQUIRED'|'RUN_FAILED',readonly handle?:SandboxHandle){super(code);this.name='SandboxFault'}
}
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const opaque=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const runId=z.string().uuid().refine(s=>s===s.toLowerCase());
const int=(min:number,max:number)=>z.number().int().min(min).max(max);
const attest=z.strictObject({
 provider:z.literal('e2b'),protocol:z.literal('m03-e2b-v1'),sdkVersion:z.literal('2.68.0'),
 credentialDigest:sha,templateId:opaque,buildId:opaque,imageDigest:sha,evidenceDigest:sha,
 testedAt:int(1,Number.MAX_SAFE_INTEGER),validUntil:int(1,Number.MAX_SAFE_INTEGER),
 cpuCount:int(1,8),memoryMB:int(128,8192),diskMB:int(1,100000),
 maxRateMicrosPerSecond:int(1,1000000),maxProvisionMillis:int(1000,30000),
 denyAllIpv4:z.literal(true),denyAllIpv6:z.literal(true),denyDns:z.literal(true),denyPrivateMetadata:z.literal(true),
 privateIngress:z.literal(true),externalTtlKill:z.literal(true),isolatedTemplate:z.literal(true),
 noSecretMounts:z.literal(true),resourceLimits:z.literal(true),cleanupReadback:z.literal(true),
 trustedNode24:z.literal(true),noMutableTemplate:z.literal(true),boundedProviderSpend:z.literal(true),
});
export type SandboxAttestation=z.infer<typeof attest>;
export type SignedSandboxAttestation={payload:string,signature:string};
const digest=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
export function verifySandboxAttestation(signed:SignedSandboxAttestation,publicKeyPem:string,credentialDigest:string,now=Date.now()):SandboxAttestation{
 try{
  if(!signed||typeof signed.payload!=='string'||Buffer.byteLength(signed.payload)>8192||typeof signed.signature!=='string'||!(/^[A-Za-z0-9_-]{86}$/.test(signed.signature)))throw Error();
  const pub=createPublicKey(publicKeyPem);
  const sig=Buffer.from(signed.signature,'base64url');
  if(pub.asymmetricKeyType!=='ed25519'||sig.toString('base64url')!==signed.signature||!verify(null,Buffer.from(signed.payload),pub,sig))throw Error();
  const e=attest.parse(JSON.parse(signed.payload));
  if(e.credentialDigest!==credentialDigest||e.testedAt>now||e.validUntil<=now||e.validUntil-e.testedAt>24*3600000)throw Error();
  return e;
 }catch{throw new SandboxFault('BLOCKED')}
}
export type E2BPolicy={templateId:string,buildId:string,public:boolean,isDefault:boolean,buildStatus:string};
export type E2BInfo={sandboxId:string,templateId:string,state:string,metadata:Record<string,string>,startedAt:Date,endAt:Date,cpuCount:number,memoryMB:number,allowInternetAccess?:boolean,network?:{allowOut?:string[],denyOut?:string[],allowPublicTraffic?:boolean,exposeLocalhostPorts?:boolean,dnsServers?:string[],rules?:Record<string,unknown>,egressProxy?:unknown,httpsPorts?:number[]},lifecycle?:{onTimeout:string,autoResume:boolean},volumeMounts?:unknown[]};
export type E2BCreated={id:string};
export type E2BProcess={send(line:string):Promise<void>;wait():Promise<{exitCode:number}>;kill():Promise<void>};
export type E2BCreateOpts={templateId:string,idempotencyKey:string,timeoutMs:number,cpuCount:number,memoryMB:number,metadata:Record<string,string>};
export interface E2BDriver{
 template(templateId:string):Promise<E2BPolicy>;
 create(options:E2BCreateOpts):Promise<E2BCreated>;
 info(id:string):Promise<E2BInfo|null>;
 disk(id:string):Promise<number>; // bytes, provider-reported
 write(id:string,path:string,data:Uint8Array):Promise<void>;
 readHash(id:string,path:string,maxBytes:number):Promise<string>;
 start(id:string,entrypoint:string,timeoutMs:number,stdout:(data:string)=>void,stderr:(data:string)=>void):Promise<E2BProcess>;
 kill(id:string):Promise<void>;
 list(runId:string):Promise<E2BInfo[]>; // exhaustive, bounded, all live and paused
}
const filePath=(path:string)=>path.length<=240&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(path)&&path.split('/').every(p=>p!=='.'&&p!=='..'&&!p.toLowerCase().startsWith('.git'))&&!path.split('/').some(p=>p.toLowerCase()==='.env'||p.toLowerCase().startsWith('.env.'));
const specSchema=z.strictObject({runId,deadlineAt:int(1,Number.MAX_SAFE_INTEGER),cpuCount:int(1,8),memoryMB:int(128,8192),diskMB:int(1,100000)});
const handleSchema=z.strictObject({id:opaque,runId,deadlineAt:int(1,Number.MAX_SAFE_INTEGER)});
const FRAME=64*1024,OUTPUT=4*1024*1024,FILES=4096,FILE=8*1024*1024,TOTAL=64*1024*1024;
function safeFrame(line:string){return typeof line==='string'&&Buffer.byteLength(line)<=FRAME&&!/[\r\n]/.test(line)}
const root='/home/user/imbalance-agent/';
export class E2BSandboxProvider implements SandboxProvider{
 private readonly staged=new Map<string,Set<string>>();
 constructor(private readonly driver:E2BDriver,private readonly signed:SignedSandboxAttestation,private readonly publicKeyPem:string,private readonly credentialDigest:string,private readonly clock=Date.now){}
 private attestation(){return verifySandboxAttestation(this.signed,this.publicKeyPem,this.credentialDigest,this.clock())}
 private async template(e:SandboxAttestation){
  try{const p=await this.driver.template(e.templateId);if(p.templateId!==e.templateId||p.buildId!==e.buildId||p.public!==false||p.isDefault!==false||p.buildStatus!=='ready')throw Error()}
  catch{throw new SandboxFault('BLOCKED')}
 }
 async ready():Promise<SandboxReadiness>{
  const e=this.attestation();await this.template(e);return {provider:e.provider,evidenceDigest:e.evidenceDigest,templateId:e.templateId,imageDigest:e.imageDigest,validUntil:e.validUntil,cpuCount:e.cpuCount,memoryMB:e.memoryMB,diskMB:e.diskMB,maxRateMicrosPerSecond:e.maxRateMicrosPerSecond,maxProvisionMillis:e.maxProvisionMillis}
 }
 private identity(handle:SandboxHandle,info:E2BInfo){return info.sandboxId===handle.id&&info.metadata?.imbalanceRun===handle.runId&&info.metadata?.imbalanceDeadline===String(handle.deadlineAt)&&info.metadata?.imbalanceProtocol==='m03-e2b-v1'}
 private async checked(handle:SandboxHandle,e:SandboxAttestation){
  if(!handleSchema.safeParse(handle).success||this.clock()>=handle.deadlineAt||handle.deadlineAt>e.validUntil)throw new SandboxFault('BLOCKED',handle);
  const info=await this.driver.info(handle.id);const n=info?.network;
  if(!info||!this.identity(handle,info)||info.templateId!==e.templateId||info.state!=='running'||info.cpuCount!==e.cpuCount||info.memoryMB!==e.memoryMB||info.endAt.getTime()>handle.deadlineAt||info.endAt.getTime()<=this.clock()||info.startedAt.getTime()>this.clock()||info.allowInternetAccess!==false||!n||n.allowPublicTraffic!==false||n.exposeLocalhostPorts!==false||!n.denyOut?.includes('0.0.0.0/0')||!n.denyOut?.includes('::/0')||n.allowOut===undefined||n.allowOut.length!==0||n.dnsServers===undefined||n.dnsServers.length!==0||Object.keys(n.rules??{}).length!==0||n.egressProxy!==undefined||(n.httpsPorts??[]).length!==0||info.lifecycle?.onTimeout!=='kill'||info.lifecycle.autoResume!==false||info.volumeMounts===undefined||info.volumeMounts.length!==0)throw new SandboxFault('BLOCKED',handle);
  const disk=await this.driver.disk(handle.id);
  if(!Number.isSafeInteger(disk)||disk<=0||disk>e.diskMB*1024*1024)throw new SandboxFault('BLOCKED',handle);
  await this.template(e);return info
 }
 async provision(spec:SandboxSpec):Promise<SandboxHandle>{
  if(!specSchema.safeParse(spec).success)throw new SandboxFault('INVALID_INPUT');
  const e=this.attestation();await this.template(e);
  const ttl=spec.deadlineAt-this.clock()-e.maxProvisionMillis;
  if(spec.cpuCount!==e.cpuCount||spec.memoryMB!==e.memoryMB||spec.diskMB!==e.diskMB||spec.deadlineAt>e.validUntil||ttl<1000||ttl>3600000)throw new SandboxFault('BLOCKED');
  let created:E2BCreated;
  try{created=await this.driver.create({templateId:e.templateId,idempotencyKey:spec.runId,timeoutMs:Math.floor(ttl/1000)*1000,cpuCount:spec.cpuCount,memoryMB:spec.memoryMB,metadata:{imbalanceProtocol:'m03-e2b-v1',imbalanceRun:spec.runId,imbalanceDeadline:String(spec.deadlineAt)}})}
  catch{throw new SandboxFault('RECONCILIATION_REQUIRED')}
  const handle={id:created.id,runId:spec.runId,deadlineAt:spec.deadlineAt};
  if(!handleSchema.safeParse(handle).success)throw new SandboxFault('RECONCILIATION_REQUIRED');
  try{await this.checked(handle,e)}catch{throw new SandboxFault('RECONCILIATION_REQUIRED',handle)}
  return handle
 }
 async stage(handle:SandboxHandle,files:readonly SandboxFile[]):Promise<void>{
  const e=this.attestation();await this.checked(handle,e);
  if(this.staged.has(handle.id)||files.length<1||files.length>FILES)throw new SandboxFault('INVALID_INPUT',handle);
  const names=new Set<string>();let total=0;
  for(const f of files){if(!filePath(f.path)||names.has(f.path.toLowerCase())||!(f.contents instanceof Uint8Array)||f.contents.length>FILE||!sha.safeParse(f.sha256).success||digest(f.contents)!==f.sha256)throw new SandboxFault('INVALID_INPUT',handle);names.add(f.path.toLowerCase());total+=f.contents.length;if(total>TOTAL)throw new SandboxFault('INVALID_INPUT',handle)}
  // Prevent file-directory collisions. Trusted template must have a new, empty nonsymlink staging directory.
  for(const path of names){const parts=path.split('/');for(let i=1;i<parts.length;i++)if(names.has(parts.slice(0,i).join('/')))throw new SandboxFault('INVALID_INPUT',handle)}
  const copied=new Set<string>();
  try{for(const f of files){if(this.clock()>=handle.deadlineAt)throw Error();const bytes=Uint8Array.from(f.contents);if(digest(bytes)!==f.sha256)throw Error();await this.driver.write(handle.id,root+f.path,bytes);if(await this.driver.readHash(handle.id,root+f.path,bytes.length)!==f.sha256)throw Error();copied.add(f.path)}this.staged.set(handle.id,copied)}
  catch{throw new SandboxFault('RECONCILIATION_REQUIRED',handle)}
 }
 async start(handle:SandboxHandle,entrypoint:string,input:string,onFrame:(frame:string)=>Promise<string|null>,signal?:AbortSignal){
  const e=this.attestation();await this.checked(handle,e);
  if(!filePath(entrypoint)||!entrypoint.endsWith('.js')&&!entrypoint.endsWith('.mjs')||!this.staged.get(handle.id)?.has(entrypoint)||!safeFrame(input)||signal?.aborted)throw new SandboxFault('INVALID_INPUT',handle);
  this.staged.delete(handle.id);let stdoutBytes=0,stderrBytes=0,frameCount=0,responseBytes=0,buffer='',invalid=false,process:E2BProcess|undefined,queue=Promise.resolve();
  let resolveProc:(p:E2BProcess)=>void=()=>{};const procReady=new Promise<E2BProcess>(r=>{resolveProc=r});
  const stdout=(chunk:string)=>{
   if(invalid)return;stdoutBytes+=Buffer.byteLength(chunk);if(stdoutBytes>OUTPUT){invalid=true;buffer='';return}buffer+=chunk
   let i=buffer.indexOf('\n');
   while(i>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!safeFrame(line)||!line||++frameCount>512){invalid=true;return}queue=queue.then(async()=>{await procReady;if(invalid||signal?.aborted||this.clock()>=handle.deadlineAt)throw Error();const reply=await onFrame(line);if(reply!==null){responseBytes+=Buffer.byteLength(reply);if(!safeFrame(reply)||responseBytes>OUTPUT||signal?.aborted||this.clock()>=handle.deadlineAt)throw Error();await (await procReady).send(reply+'\n')}}).catch(()=>{invalid=true});i=buffer.indexOf('\n')}
   if(Buffer.byteLength(buffer)>FRAME){invalid=true;buffer=''}
  };
  const stderr=(chunk:string)=>{stderrBytes+=Buffer.byteLength(chunk);if(stderrBytes>OUTPUT)invalid=true}; // never retains agent stderr
  let timer:ReturnType<typeof setTimeout>|undefined,abort:()=>void=()=>{};
  // Caller must always destroy/reconcile sandbox; process kill alone cannot kill descendants.
  try{
   const remaining=handle.deadlineAt-this.clock();if(remaining<1)throw Error();
   const failed=new Promise<never>((_,reject)=>{abort=()=>reject(Error());timer=setTimeout(abort,remaining);signal?.addEventListener('abort',abort,{once:true})});
   const operation=(async()=>{process=await this.driver.start(handle.id,root+entrypoint,remaining,stdout,stderr);if(invalid||signal?.aborted||this.clock()>=handle.deadlineAt){void process.kill().catch(()=>{});throw Error()}await process.send(input+'\n');resolveProc(process);const result=await process.wait();await queue;if(invalid||buffer!==''||signal?.aborted||this.clock()>=handle.deadlineAt||!Number.isInteger(result.exitCode)||result.exitCode<0||result.exitCode>255)throw Error();return {exitCode:result.exitCode,stderrBytes,stdoutBytes}})();
   return await Promise.race([operation,failed]);
  }catch{invalid=true;if(process)void process.kill().catch(()=>{});throw new SandboxFault('RECONCILIATION_REQUIRED',handle)}
  finally{if(timer)clearTimeout(timer);signal?.removeEventListener('abort',abort)}
 }
 async inspect(handle:SandboxHandle):Promise<'running'|'absent'|'unknown'>{
  try{if(!handleSchema.safeParse(handle).success)return 'unknown';const x=await this.driver.info(handle.id);return x===null?'absent':this.identity(handle,x)&&x.state==='running'?'running':'unknown'}catch{return 'unknown'}
 }
 async cleanup(handle:SandboxHandle):Promise<'absent'|'unknown'>{
  this.staged.delete(handle.id);try{if(!handleSchema.safeParse(handle).success)return 'unknown';const first=await this.driver.info(handle.id);if(first===null)return 'absent';if(!this.identity(handle,first))return 'unknown';await this.driver.kill(handle.id);return await this.driver.info(handle.id)===null?'absent':'unknown'}catch{return 'unknown'}
 }
 async reconcile(rid:string):Promise<{state:'absent'|'unknown'|'found',handles:SandboxHandle[]}>{
  try{if(!runId.safeParse(rid).success)throw Error();const xs=await this.driver.list(rid);if(xs.length>32)throw Error();const handles=xs.map(x=>({id:x.sandboxId,runId:rid,deadlineAt:Number(x.metadata?.imbalanceDeadline)}));for(let i=0;i<handles.length;i++){const h=handles[i]!,x=xs[i]!;if(!handleSchema.safeParse(h).success||!this.identity(h,x))throw Error()}if(new Set(handles.map(h=>h.id)).size!==handles.length)throw Error();
   // Empty list cannot prove an ambiguous prior create never happened. Only known-ID
   // absent readback, or externally reconciled provider receipt, can settle money.
   return {state:handles.length?'found':'unknown',handles}
  }catch{return {state:'unknown',handles:[]}}
 }
}

import {PinnedE2BDriver} from './e2b-driver.js';
import type {PinnedE2BConstructor} from './e2b-driver.js';
export type {PinnedE2BConstructor,PinnedE2BClient} from './e2b-driver.js';
/** Explicit trusted SDK injection. No implicit local fallback or configuration
 * without a separately signed live account/template attestation. */
export function createE2BProvider(options:{apiKey:string,attestation:SignedSandboxAttestation,publicKeyPem:string,SDK:PinnedE2BConstructor,isNotFound:(e:unknown)=>boolean,exitCode:(e:unknown)=>number|undefined}):SandboxProvider{
 if(typeof options.apiKey!=='string'||options.apiKey.length<16||options.apiKey.length>1024||!/^[\x21-\x7e]+$/.test(options.apiKey))throw new SandboxFault('BLOCKED');
 const credentialDigest=digest(options.apiKey);
 verifySandboxAttestation(options.attestation,options.publicKeyPem,credentialDigest);
 const sdk=new options.SDK({apiKey:options.apiKey,domain:'e2b.app',debug:false,retries:0,requestTimeoutMs:5000});
 return new E2BSandboxProvider(new PinnedE2BDriver(sdk,options.isNotFound,options.exitCode),options.attestation,options.publicKeyPem,credentialDigest);
}
