import {test} from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {E2BSandboxProvider,SandboxFault,verifySandboxAttestation} from '../src/modules/sandbox/index.js';
import type {E2BDriver,E2BInfo,E2BCreateOpts,SandboxAttestation} from '../src/modules/sandbox/index.js';
const hash=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const rid='12345678-1234-4234-a234-123456789abc', now=Date.now(), deadlineAt=now+60000;
const {publicKey,privateKey}=generateKeyPairSync('ed25519');const pub=publicKey.export({type:'spki',format:'pem'}).toString();
const proof:SandboxAttestation={provider:'e2b',protocol:'m03-e2b-v1',sdkVersion:'2.68.0',credentialDigest:hash('fixture-only'),templateId:'012-template',buildId:'build-123',imageDigest:hash('image'),evidenceDigest:hash('external evidence'),testedAt:now-1000,validUntil:now+120000,cpuCount:2,memoryMB:512,diskMB:1024,maxRateMicrosPerSecond:100,maxProvisionMillis:5000,denyAllIpv4:true,denyAllIpv6:true,denyDns:true,denyPrivateMetadata:true,privateIngress:true,externalTtlKill:true,isolatedTemplate:true,noSecretMounts:true,resourceLimits:true,cleanupReadback:true,trustedNode24:true,noMutableTemplate:true,boundedProviderSpend:true};
function signed(p:unknown=proof){const payload=JSON.stringify(p);return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64url')}}
const spec={runId:rid,deadlineAt,cpuCount:2,memoryMB:512,diskMB:1024};
const bytes=Buffer.from('fixture');const file={path:'main.mjs',contents:bytes,sha256:hash(bytes)};
function fixture(){
 let info:E2BInfo|null={sandboxId:'sandbox1',templateId:proof.templateId,state:'running',metadata:{imbalanceRun:rid,imbalanceDeadline:String(deadlineAt),imbalanceProtocol:'m03-e2b-v1'},startedAt:new Date(now),endAt:new Date(deadlineAt-2000),cpuCount:2,memoryMB:512,allowInternetAccess:false,network:{denyOut:['0.0.0.0/0','::/0'],allowOut:[],allowPublicTraffic:false,exposeLocalhostPorts:false,dnsServers:[]},lifecycle:{onTimeout:'kill',autoResume:false},volumeMounts:[]};
 let createCalls=0;const staged=new Map<string,Uint8Array>();const sent:string[]=[];
 const driver:E2BDriver={
  async template(){return {templateId:proof.templateId,buildId:proof.buildId,public:false,isDefault:false,buildStatus:'ready'}},
  async create(o:E2BCreateOpts){createCalls++;assert.equal(o.idempotencyKey,rid);assert.ok(o.timeoutMs<=deadlineAt-now-proof.maxProvisionMillis);return {id:'sandbox1'}},
  async info(){return info},
  async disk(){return 1024*1024*1024},
  async write(_,path,data){staged.set(path,data)},
  async readHash(_,path){const b=staged.get(path);if(!b)throw Error();return hash(b)},
  async start(_,entrypoint,timeout,stdout,stderr){assert.ok(entrypoint.endsWith('/main.mjs'));assert.ok(timeout<=60000);return {async send(line){sent.push(line)},async wait(){stdout('{"type":');stdout('"progress"}\n');stderr('bounded');return {exitCode:0}},async kill(){}}},
  async kill(){info=null},
  async list(){return info?[info]:[]},
 };
 const provider=new E2BSandboxProvider(driver,signed(),pub,proof.credentialDigest,()=>now);
 return {driver,provider,staged,sent,createCalls:()=>createCalls,changeInfo:(fn:(x:E2BInfo)=>void)=>{if(info)fn(info)},getInfo:()=>info};
}
test('signed evidence cannot be substituted, expired or bound to another credential',()=>{
 const s=signed();assert.throws(()=>verifySandboxAttestation({...s,payload:s.payload.replace('512','1024')},pub,proof.credentialDigest,now),SandboxFault);
 assert.throws(()=>verifySandboxAttestation(s,pub,hash('different'),now),SandboxFault);
 assert.throws(()=>verifySandboxAttestation(s,pub,proof.credentialDigest,proof.validUntil),SandboxFault);
 assert.throws(()=>verifySandboxAttestation(signed({...proof,denyAllIpv6:false}),pub,proof.credentialDigest,now),SandboxFault);
});
test('mismatched resource request or mutable template never creates sandbox',async()=>{
 const f=fixture();await assert.rejects(f.provider.provision({...spec,cpuCount:3}),SandboxFault);
 f.driver.template=async()=>({templateId:proof.templateId,buildId:'different',public:false,isDefault:false,buildStatus:'ready'});
 await assert.rejects(f.provider.provision(spec),SandboxFault);assert.equal(f.createCalls(),0)
});
test('unsafe network, mount, lifecycle, TTL and disk readback refuse execution before staging',async()=>{
 for(const change of [
  (x:E2BInfo)=>{if(x.network)x.network.allowPublicTraffic=true},
  (x:E2BInfo)=>{if(x.network)x.network.denyOut=['0.0.0.0/0']},
  (x:E2BInfo)=>{if(x.network)x.network.allowOut=['1.1.1.1']},
  (x:E2BInfo)=>{if(x.network)x.network.dnsServers=['8.8.8.8']},
  (x:E2BInfo)=>{x.volumeMounts=[{path:'/secret'}]},
  (x:E2BInfo)=>{x.lifecycle={onTimeout:'pause',autoResume:true}},
  (x:E2BInfo)=>{x.endAt=new Date(deadlineAt+1000)},
 ]){const f=fixture();f.changeInfo(change);await assert.rejects(f.provider.provision(spec),(e:unknown)=>e instanceof SandboxFault&&e.code==='RECONCILIATION_REQUIRED'&&e.handle?.id==='sandbox1');assert.equal(f.staged.size,0)}
 const f=fixture();f.driver.disk=async()=>1024*1024*1024+1;await assert.rejects(f.provider.provision(spec),SandboxFault);
});
test('unsafe or tampered file sets are rejected before writes',async()=>{
 const f=fixture(),h=await f.provider.provision(spec);
 for(const files of [[{...file,path:'../escape'}],[{...file,sha256:hash('different')}],[file,{...file,path:'MAIN.mjs'}],[file,{...file,path:'main.mjs/child'}],[{...file,path:'.env.local'}]]){
  await assert.rejects(f.provider.stage(h,files),SandboxFault);assert.equal(f.staged.size,0)
 }
});
test('readback mismatch leaves uncertain; runtime cannot launch unstaged artifact',async()=>{
 const f=fixture(),h=await f.provider.provision(spec);f.driver.readHash=async()=>hash('wrong');await assert.rejects(f.provider.stage(h,[file]),SandboxFault);
 await assert.rejects(f.provider.start(h,file.path,'{}',async()=>null),SandboxFault)
});
test('lost creation receipt not retried; empty list cannot prove no effect',async()=>{
 const f=fixture();f.driver.create=async()=>{throw Error('connection reset')};
 await assert.rejects(f.provider.provision(spec),(e:unknown)=>e instanceof SandboxFault&&e.code==='RECONCILIATION_REQUIRED');
 f.driver.list=async()=>[];assert.deepEqual(await f.provider.reconcile(rid),{state:'unknown',handles:[]})
});
test('cleanup must not kill foreign scope and acknowledgement not enough',async()=>{
 const f=fixture(),h=await f.provider.provision(spec);let killed=0;f.driver.kill=async()=>{killed++};
 assert.equal(await f.provider.cleanup(h),'unknown');assert.equal(killed,1);
 f.changeInfo(x=>{x.metadata.imbalanceRun='other'});assert.equal(await f.provider.cleanup(h),'unknown');assert.equal(killed,1);
});
test('bounded host frames and explicit cleanup readback; no second launch',async()=>{
 const f=fixture(),h=await f.provider.provision(spec);await f.provider.stage(h,[file]);const frames:string[]=[];
 const result=await f.provider.start(h,file.path,'{}',async frame=>{frames.push(frame);return '{"ok":true}'});
 assert.deepEqual(frames,['{"type":"progress"}']);assert.deepEqual(f.sent,['{}\n','{"ok":true}\n']);assert.deepEqual(result,{exitCode:0,stderrBytes:7,stdoutBytes:20});
 await assert.rejects(f.provider.start(h,file.path,'{}',async()=>null),SandboxFault);
 assert.equal(await f.provider.cleanup(h),'absent');assert.equal(await f.provider.inspect(h),'absent')
});
test('oversized, incomplete and excessive output never become success',async()=>{
 for(const bad of ['x'.repeat(65537),'{"partial":true}',('x\n').repeat(513)]){
  const f=fixture(),h=await f.provider.provision(spec);await f.provider.stage(h,[file]);f.driver.start=async(_id,_ep,_timeout,stdout)=>({async send(){},async wait(){stdout(bad);return {exitCode:0}},async kill(){}});
  await assert.rejects(f.provider.start(h,file.path,'{}',async()=>null),SandboxFault);
 }
});
test('pinned SDK adapter sends explicit private zero-egress kill policy, fixed metadata and no secrets',async()=>{
 const {PinnedE2BDriver}=await import('../src/modules/sandbox/e2b-driver.js');
 const f=fixture(),info=f.getInfo()!;let options:unknown;
 const driver=new PinnedE2BDriver({
  Sandbox:{
   async create(_template,o){options=o;return {sandboxId:info.sandboxId,files:{async write(){},async read(){throw Error('not called')}},commands:{async run(){throw Error('not called')}}}},
   async getInfo(){return info},async getMetrics(){return [{diskTotal:1024*1024*1024}]},async kill(){return false},list(){return {hasNext:false,async nextItems(){return []}}}
  },
  Template:{async getInfo(){return {templateId:proof.templateId,public:false,isDefault:false,buildStatus:'ready',defaultBuild:{buildId:proof.buildId}}}}
 },()=>false,()=>undefined);
 const provider=new E2BSandboxProvider(driver,signed(),pub,proof.credentialDigest,()=>now);
 await provider.provision(spec);
 assert.deepEqual(options,{idempotencyKey:rid,timeoutMs:55000,cpuCount:2,memoryMB:512,metadata:info.metadata,envs:{},allowInternetAccess:false,network:{allowOut:[],denyOut:['0.0.0.0/0','::/0'],dnsServers:[],allowPublicTraffic:false,exposeLocalhostPorts:false},lifecycle:{onTimeout:'kill',autoResume:false},volumeMounts:{},requestTimeoutMs:5000,retries:0});
});
