import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import {z} from 'zod';
import {ARTIFACT_MAX_FILES,ARTIFACT_MAX_BYTES,ARTIFACT_MAX_FILE_BYTES,ArtifactPath,M03Json} from '@imbalance/contracts';
import type {Fence} from './gateway.js';
import {RuntimeFault} from './gateway.js';
import type {WorkerStore} from './worker.js';

function receipt(scope:Fence,ordinal:number,kind:string) {
 const h=createHash('sha256').update(JSON.stringify(['m03-runtime-receipt',scope.runId,ordinal,kind])).digest('hex');
 return {id:h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32)}
}
const StoredFile=z.strictObject({path:ArtifactPath,contentsBase64:z.string().max(Math.ceil(ARTIFACT_MAX_FILE_BYTES/3)*4)});
const StoredArtifact=z.strictObject({registration:z.unknown(),files:z.array(StoredFile).max(ARTIFACT_MAX_FILES)});
const Checkpoint=z.strictObject({version:z.number().int().nonnegative(),format:z.string(),state:M03Json});
export function createWorkerStore(pool:Pool):WorkerStore{
 async function query(sql:string,args:unknown[]=[]):Promise<unknown>{
  let r;
  try{r=await pool.query<{result:unknown}>(sql,args)}catch(e){
   // Only explicitly acknowledged SQL denials are known not to have committed.
   // A lost connection, timeout or unknown driver failure is never retried.
   if(e&&typeof e==='object'&&'code' in e&&e.code==='P0001'&&'message' in e){
    switch(e.message){
     case 'NOT_FOUND':case 'STALE_REVISION':throw new RuntimeFault('STALE');
     case 'FORBIDDEN':throw new RuntimeFault('DENIED');
     case 'INVALID_INPUT':throw new RuntimeFault('INVALID_INPUT');
     case 'UNAVAILABLE':throw new RuntimeFault('UNAVAILABLE');
     case 'IDEMPOTENCY_CONFLICT':throw new RuntimeFault('PROTOCOL_ERROR');
    }
   }
   throw e
  }
  if(r.rowCount!==1||!r.rows[0])throw new Error('M03_DATABASE_RESULT');
  return r.rows[0].result
 }
 async function fn(name:string,scope:Fence){return query(name,[scope.runId,scope.fence])}
 async function acknowledged(result:unknown){if(result!==true)throw new RuntimeFault('STALE')}
 return {
  claim:()=>query('SELECT imbalance.m03_claim() AS result'),
  tick:()=>query('SELECT imbalance.m03_tick() AS result'),
  recover:()=>query('SELECT imbalance.m03_recover() AS result'),
  current:async scope=>(await fn('SELECT imbalance.m03_heartbeat($1::uuid,$2::uuid) AS result',scope))===true,
  heartbeat:async scope=>(await fn('SELECT imbalance.m03_heartbeat($1::uuid,$2::uuid) AS result',scope))===true,
  beginProvision:async scope=>(await fn('SELECT imbalance.m03_begin_provision($1::uuid,$2::uuid) AS result',scope))===true,
  markProvision:async(scope,id)=>(await query('SELECT imbalance.m03_mark_provision($1::uuid,$2::uuid,$3::text) AS result',[scope.runId,scope.fence,id]))===true,
  artifact:async scope=>{
   const r=StoredArtifact.parse(await fn('SELECT imbalance.m03_worker_artifact($1::uuid,$2::uuid) AS result',scope));
   let total=0;
   return {registration:r.registration,files:r.files.map(f=>{
    const bytes=Buffer.from(f.contentsBase64,'base64');
    total+=bytes.byteLength;
    if(bytes.byteLength>ARTIFACT_MAX_FILE_BYTES||total>ARTIFACT_MAX_BYTES||bytes.toString('base64')!==f.contentsBase64)throw new Error('M03_ARTIFACT_SIZE');
    return {path:f.path,bytes}
   })}
  },
  checkpointRead:async(scope,key)=>{
   const r=await fn('SELECT imbalance.m03_checkpoint_read($1::uuid,$2::uuid) AS result',scope);
   if(r===null)return {revision:0,value:null};
   const parsed=Checkpoint.safeParse(r);
   if(!parsed.success||parsed.data.format!==key)throw new RuntimeFault('CORRUPT_CHECKPOINT');
   return {revision:parsed.data.version,value:parsed.data.state}
  },
  checkpointWrite:async(scope,input,format)=>{
   if(input.key!==format)throw new RuntimeFault('DENIED');
   const result=await query('SELECT imbalance.m03_checkpoint_write($1::uuid,$2::uuid,$3::integer,$4::text,$5::jsonb) AS result',[scope.runId,scope.fence,input.expectedRevision,format,JSON.stringify(input.value)]);
   if(result!==input.expectedRevision+1)throw new RuntimeFault('STALE');
   return {revision:result,value:input.value}
  },
  progress:async(scope,n,message)=>{
   await acknowledged(await query('SELECT imbalance.m03_record_progress($1::uuid,$2::uuid,$3::integer,$4::text) AS result',[scope.runId,scope.fence,n,message]));
   return receipt(scope,n,'progress')
  },
  deliverable:async(scope,n,d)=>{
   const content=d.mediaType==='text/plain'&&typeof d.content==='string'?d.content:JSON.stringify(d.content);
   await acknowledged(await query('SELECT imbalance.m03_submit_deliverable($1::uuid,$2::uuid,$3::integer,$4::text,$5::text) AS result',[scope.runId,scope.fence,n,d.name,content]));
   return receipt(scope,n,'deliverable')
  },
  finish:async(scope,outcome,usage,receipt)=>(await query('SELECT imbalance.m03_finish($1::uuid,$2::uuid,$3::text,$4::jsonb,$5::jsonb) AS result',[scope.runId,scope.fence,outcome,usage===null?null:JSON.stringify(usage),JSON.stringify(receipt)]))===true
 }
}
