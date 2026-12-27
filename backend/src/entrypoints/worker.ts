import {operatorTrial} from '../infrastructure/trials.js';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {providerClearance,readEvidence,usageReceipt} from '../infrastructure/attestations.js';
import {createCredentialVault,createOpenRouterGateway} from '../modules/providers/index.js';
import {createEmployerVault} from '../modules/managed-tools/vault.js';
import pg from 'pg';
import {E2B,SandboxNotFoundError,CommandExitError} from 'e2b';
import {z} from 'zod';
import {checkM03WorkerRole} from '../infrastructure/m03-worker-db.js';
import {createE2BProvider} from '../modules/sandbox/index.js';
import type {PinnedE2BConstructor} from '../modules/sandbox/index.js';
import {pathToFileURL} from 'node:url';
import {createWorkerStore,runOne} from '../modules/execution/index.js';
import {requireCertifiedLiveExecution} from '../modules/evaluation/release-gate.js';

const Config=z.strictObject({
 databaseUrl:z.string().min(1),
 apiKey:z.string().min(1).max(512),
 publicKeyPem:z.string().min(1).max(4096),
 attestation:z.strictObject({payload:z.string().min(1).max(8192),signature:z.string().min(1).max(256)})
});
export async function startWorker(sdk:{SDK:PinnedE2BConstructor;isNotFound:(error:unknown)=>boolean;exitCode:(error:unknown)=>number|undefined}){
 const release=requireCertifiedLiveExecution();
 // A separate explicitly configured service is required; the API never
 // inherits the worker's credential or starts a hidden runtime.
 const config=Config.parse({databaseUrl:process.env.M03_WORKER_DATABASE_URL,apiKey:process.env.M03_E2B_API_KEY,publicKeyPem:process.env.M03_ATTESTATION_PUBLIC_KEY,attestation:JSON.parse(process.env.M03_E2B_ATTESTATION??'null')});
 const pool=new pg.Pool({connectionString:config.databaseUrl,max:3,connectionTimeoutMillis:5000,statement_timeout:10000,idleTimeoutMillis:30000});
 pool.on('error',()=>console.error('Worker idle database connection failed'));
 const stop=new AbortController();
 const shutdown=()=>stop.abort();
 process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
 try{
  await checkM03WorkerRole(pool);
  async function authorized(){
   const check=await pool.query<{ok:boolean}>('SELECT imbalance.p06_current($1) AS ok',[release.digest]);
   if(!check.rows[0]?.ok||release.expiresAt<=Date.now())throw Error('Release unavailable');
  }
  await authorized();
  const provider=createE2BProvider({apiKey:config.apiKey,attestation:config.attestation,publicKeyPem:config.publicKeyPem,...sdk});
  const policy=await provider.ready();
  const required=(key:string)=>z.string().min(1).parse(process.env[key]);
  const evidenceKey=required('P02_USAGE_PUBLIC_KEY');
  if(release.policy!==policy.evidenceDigest||release.usageKey!==createHash('sha256').update(evidenceKey).digest('hex')||
   release.routeConfig!==createHash('sha256').update(required('M02_OPENROUTER_ROUTES')).digest('hex'))throw Error('Release binding mismatch');
  const directory=required('P02_USAGE_DIRECTORY');
  const clearance=process.env.P03_CLEARANCE?providerClearance(JSON.parse(process.env.P03_CLEARANCE),required('P03_PUBLIC_KEY'),policy.evidenceDigest):null;
  const managed=clearance?{verifiedProviders:clearance.providers,clearanceExpiresAt:clearance.expiresAt,
   vault:createEmployerVault(required('M04_EMPLOYER_WRAP_KEYS'),required('M04_EMPLOYER_ACTIVE_KEY'))}:{};
  const store=createWorkerStore(pool,managed,{
   vault:createCredentialVault(required('M02_WRAP_KEYS'),required('M02_ACTIVE_WRAP_KEY')),
   gateway:createOpenRouterGateway(required('M02_OPENROUTER_ROUTES'),fetch,10000)
  });
  async function beat(){
   const result=await pool.query<{ok:boolean}>('SELECT imbalance.p06_heartbeat($1) AS ok',[release.digest]);
   if(result.rows[0]?.ok!==true)throw Error('Release expired');
  }
  await beat();
  let beating=false;
  const pulse=setInterval(()=>{
   if(beating)return;
   beating=true;
   void beat().catch(()=>{process.exitCode=1;stop.abort();}).finally(()=>{beating=false;});
  },10000);
  try{while(!stop.signal.aborted){
   await authorized();
   await store.recover();
   await store.tick();
   const result=await runOne({store,provider,signal:stop.signal,finalUsage:async binding=>
    usageReceipt(await readEvidence(join(directory,binding.runId+'.json')),evidenceKey,binding)});
   if(result==='idle')await new Promise<void>(resolve=>setTimeout(resolve,1000));
  }}finally{clearInterval(pulse);}
 }finally{process.removeListener('SIGINT',shutdown);process.removeListener('SIGTERM',shutdown);await pool.end()}
}
// Owner-approved exact E2B SDK composition. Only SDK-typed not-found
// and command exits classify provider outcomes; network errors are uncertain.
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const sdk:Parameters<typeof startWorker>[0]={
  SDK:E2B,
  isNotFound:error=>error instanceof SandboxNotFoundError,
  exitCode:error=>error instanceof CommandExitError?error.exitCode:undefined
 };
 async function main(){
  if(process.argv[2]!=='trial')return startWorker(sdk);
  // Non-employment trials have separate E2B identity and attestation keys.
  const stop=new AbortController();
  process.once('SIGINT',()=>stop.abort());process.once('SIGTERM',()=>stop.abort());
  const provider=createE2BProvider({...sdk,apiKey:Config.shape.apiKey.parse(process.env.P02_TRIAL_API_KEY),
   publicKeyPem:Config.shape.publicKeyPem.parse(process.env.P02_TRIAL_POLICY_KEY),
   attestation:Config.shape.attestation.parse(JSON.parse(process.env.P02_TRIAL_POLICY??'null'))});
  await operatorTrial(provider,stop.signal);
 }
 void main().catch(()=>{
  console.error('Worker blocked: independent certification, provider readiness, or durable execution could not be verified.');
  process.exitCode=1;
 });
}
