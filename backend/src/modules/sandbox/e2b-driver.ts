import {createHash} from 'node:crypto';
import type {E2BDriver,E2BPolicy,E2BCreateOpts,E2BInfo,E2BProcess} from './index.js';

/** Structural subset of the pinned SDK 2.68.0. This keeps the policy layer
 * independently fixture-testable without installing a provider dependency. */
type SDKInfo=Omit<E2BInfo,'allowInternetAccess'|'network'|'lifecycle'|'volumeMounts'>&{
 allowInternetAccess?:boolean|undefined;
 network?:E2BInfo['network']|undefined;
 lifecycle?:E2BInfo['lifecycle']|undefined;
 volumeMounts?:E2BInfo['volumeMounts']|undefined;
};
type TimeOpts={requestTimeoutMs:number,signal?:AbortSignal};
type CreateOpts={idempotencyKey:string,timeoutMs:number,cpuCount:number,memoryMB:number,metadata:Record<string,string>,envs:Record<string,string>,allowInternetAccess:false,network:{allowOut:string[],denyOut:string[],dnsServers:string[],allowPublicTraffic:false,exposeLocalhostPorts:false},lifecycle:{onTimeout:'kill',autoResume:false},volumeMounts:Record<string,never>,requestTimeoutMs:number,retries:0};
type SDKHandle={wait():Promise<{exitCode:number}>,sendStdin(d:string,opts:TimeOpts):Promise<void>,kill():Promise<boolean>};
type SDKInstance={sandboxId:string,files:{write(path:string,data:Uint8Array,opts:TimeOpts):Promise<unknown>,read(path:string,opts:TimeOpts&{format:'stream'}):Promise<ReadableStream<Uint8Array>>},commands:{run(command:string,opts:{background:true,stdin:true,retainOutput:false,cwd:string,envs:Record<string,string>,shell:readonly string[],onStdout:(s:string)=>void,onStderr:(s:string)=>void,timeoutMs:number,requestTimeoutMs:number}):Promise<SDKHandle>}};
export interface PinnedE2BClient{
 Sandbox:{
  create(template:string,opts:CreateOpts):Promise<SDKInstance>;
  getInfo(id:string,opts:TimeOpts):Promise<SDKInfo>;
  getMetrics(id:string,opts:TimeOpts):Promise<{diskTotal:number}[]>;
  kill(id:string,opts:TimeOpts):Promise<boolean>;
  list(opts:{query:{metadata:Record<string,string>,state:('running'|'paused')[]},limit:number,requestTimeoutMs:number,retries:0}):{hasNext:boolean,nextItems(opts:TimeOpts):Promise<SDKInfo[]>};
 };
 Template:{getInfo(id:string,opts:TimeOpts):Promise<{templateId:string,public:boolean,isDefault:boolean,buildStatus:string,defaultBuild?:{buildId:string}|undefined}>};
}
const timeout=5000;
const safePath=(s:string)=>/^\/home\/user\/imbalance-agent\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(s)&&!s.split('/').some(x=>x==='.'||x==='..');
function normalize(i:SDKInfo):E2BInfo{
 const {allowInternetAccess,network,lifecycle,volumeMounts,...base}=i;
 return {...base,...(allowInternetAccess===undefined?{}:{allowInternetAccess}),...(network===undefined?{}:{network}),...(lifecycle===undefined?{}:{lifecycle}),...(volumeMounts===undefined?{}:{volumeMounts})};
}
export class PinnedE2BDriver implements E2BDriver{
 private readonly instances=new Map<string,SDKInstance>();
 // The factory supplies SDK-specific typed error classifiers; unknown provider
 // errors are never mistaken for confirmed absence or successful exit.
 constructor(private readonly sdk:PinnedE2BClient,private readonly isNotFound:(e:unknown)=>boolean,private readonly exitCode:(e:unknown)=>number|undefined){}
 async template(templateId:string):Promise<E2BPolicy>{
  const p=await this.sdk.Template.getInfo(templateId,{requestTimeoutMs:timeout});return {templateId:p.templateId,buildId:p.defaultBuild?.buildId??'',public:p.public,isDefault:p.isDefault,buildStatus:p.buildStatus}
 }
 async create(o:E2BCreateOpts){
  const inst=await this.sdk.Sandbox.create(o.templateId,{idempotencyKey:o.idempotencyKey,timeoutMs:o.timeoutMs,cpuCount:o.cpuCount,memoryMB:o.memoryMB,metadata:o.metadata,envs:{},allowInternetAccess:false,network:{allowOut:[],denyOut:['0.0.0.0/0','::/0'],dnsServers:[],allowPublicTraffic:false,exposeLocalhostPorts:false},lifecycle:{onTimeout:'kill',autoResume:false},volumeMounts:{},requestTimeoutMs:timeout,retries:0});
  this.instances.set(inst.sandboxId,inst);return {id:inst.sandboxId}
 }
 async info(id:string){try{return normalize(await this.sdk.Sandbox.getInfo(id,{requestTimeoutMs:timeout}))}catch(e){if(this.isNotFound(e))return null;throw e}}
 async disk(id:string){const xs=await this.sdk.Sandbox.getMetrics(id,{requestTimeoutMs:timeout});if(!xs.length||xs.length>1024)throw Error('Disk readback unavailable');return Math.max(...xs.map(x=>x.diskTotal))}
 private instance(id:string){const i=this.instances.get(id);if(!i)throw Error('No original scoped session; never reconnect or resume automatically');return i}
 async write(id:string,path:string,data:Uint8Array){if(!safePath(path))throw Error('Invalid path');await this.instance(id).files.write(path,data,{requestTimeoutMs:timeout})}
 async readHash(id:string,path:string,maxBytes:number){
  if(!safePath(path)||!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>8*1024*1024)throw Error('Invalid path or bound');
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeout);let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  try{
   reader=(await this.instance(id).files.read(path,{format:'stream',requestTimeoutMs:timeout,signal:controller.signal})).getReader();
   let bytes=0;const hash=createHash('sha256');while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>maxBytes)throw Error('Readback oversize');hash.update(part.value)}
   if(bytes!==maxBytes)throw Error('Readback size mismatch');return hash.digest('hex')
  }finally{clearTimeout(timer);controller.abort();if(reader)await reader.cancel().catch(()=>{})}
 }
 async start(id:string,entrypoint:string,timeoutMs:number,stdout:(data:string)=>void,stderr:(data:string)=>void):Promise<E2BProcess>{
  if(!safePath(entrypoint)||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>3600000)throw Error('Invalid command');
  // Path whitelist disallows shell metacharacters; no user command or script
  // text is interpolated. env -i resets inherited command environment.
  const h=await this.instance(id).commands.run('/usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin node -- '+entrypoint,{background:true,stdin:true,retainOutput:false,cwd:'/home/user/imbalance-agent',envs:{},shell:['/bin/sh','-c'],onStdout:stdout,onStderr:stderr,timeoutMs,requestTimeoutMs:timeout});
  return {send:line=>h.sendStdin(line,{requestTimeoutMs:timeout}),wait:async()=>{try{return await h.wait()}catch(e){const code=this.exitCode(e);if(code===undefined)throw e;return {exitCode:code}}},kill:async()=>{await h.kill()}}
 }
 async kill(id:string){await this.sdk.Sandbox.kill(id,{requestTimeoutMs:timeout});this.instances.delete(id)}
 async list(runId:string){
  const p=this.sdk.Sandbox.list({query:{metadata:{imbalanceRun:runId,imbalanceProtocol:'m03-e2b-v1'},state:['running','paused']},limit:32,requestTimeoutMs:timeout,retries:0});
  const out:E2BInfo[]=[];let pages=0;
  while(p.hasNext){if(++pages>2)throw Error('Incomplete list');const page=await p.nextItems({requestTimeoutMs:timeout});if(out.length+page.length>32)throw Error('Incomplete list');out.push(...page.map(normalize))}
  return out
 }
}

export interface PinnedE2BConstructor {
 new (options:{apiKey:string,domain:'e2b.app',debug:false,retries:0,requestTimeoutMs:number}):PinnedE2BClient;
}
