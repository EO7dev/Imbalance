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
 requireCertifiedLiveExecution();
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
  const provider=createE2BProvider({apiKey:config.apiKey,attestation:config.attestation,publicKeyPem:config.publicKeyPem,...sdk});
  await provider.ready();
  const store=createWorkerStore(pool);
  while(!stop.signal.aborted){
   await store.recover();
   await store.tick();
   const result=await runOne({store,provider,signal:stop.signal});
   if(result==='idle')await new Promise<void>(resolve=>setTimeout(resolve,1000));
  }
 }finally{process.removeListener('SIGINT',shutdown);process.removeListener('SIGTERM',shutdown);await pool.end()}
}
// Owner-approved exact E2B SDK composition. Only SDK-typed not-found
// and command exits classify provider outcomes; network errors are uncertain.
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 void startWorker({
  SDK:E2B,
  isNotFound:error=>error instanceof SandboxNotFoundError,
  exitCode:error=>error instanceof CommandExitError?error.exitCode:undefined
 }).catch(()=>{
  console.error('Worker blocked: independent certification, provider readiness, or durable execution could not be verified.');
  process.exitCode=1;
 });
}
