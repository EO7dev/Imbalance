import type {CredentialVault,InferenceGateway} from '../providers/index.js';
import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import {z} from 'zod';
import {ARTIFACT_MAX_FILES,ARTIFACT_MAX_BYTES,ARTIFACT_MAX_FILE_BYTES,ArtifactPath,M03Json,M04OperationRegistry,M04Approval,M04EffectResult,M04Receipt,M04DiscoveryResult,M04ObservedPartial,m04ResultMatchesRequest,M05RetrievedItem,M05_MAX_CANDIDATES,M05ProposalReceipt,m05RetrievalMatchesRequest,Id} from '@imbalance/contracts';
import type {Fence} from './gateway.js';
import {RuntimeFault} from './gateway.js';
import {createManagedExecutor,ManagedClaim,ConnectorFault,GoogleConnectorFault} from '../managed-tools/index.js';
import type {ManagedExecutorOptions} from '../managed-tools/index.js';
import type {WorkerStore} from './worker.js';
import {rankExperience} from '../learning/index.js';

function receipt(scope:Fence,ordinal:number,kind:string) {
 const h=createHash('sha256').update(JSON.stringify(['m03-runtime-receipt',scope.runId,ordinal,kind])).digest('hex');
 return {id:h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32)}
}
const StoredFile=z.strictObject({path:ArtifactPath,contentsBase64:z.string().max(Math.ceil(ARTIFACT_MAX_FILE_BYTES/3)*4)});
const StoredArtifact=z.strictObject({registration:z.unknown(),files:z.array(StoredFile).max(ARTIFACT_MAX_FILES)});
const ExperienceCandidates=z.strictObject({snapshotId:Id.nullable(),items:z.array(M05RetrievedItem).max(M05_MAX_CANDIDATES),truncated:z.boolean()});
const Checkpoint=z.strictObject({version:z.number().int().nonnegative(),format:z.string(),state:M03Json});
const Route=z.strictObject({model:z.string(),endpoint:z.string(),
 binding:z.strictObject({ownerId:Id,credentialId:Id,revision:z.number().int().positive()}),
 encrypted:z.strictObject({keyId:z.string(),nonce:z.string(),tag:z.string(),ciphertext:z.string()})});
export function createWorkerStore(pool:Pool,managedOptions:ManagedExecutorOptions={},inference?:{vault:CredentialVault;gateway:InferenceGateway}):WorkerStore{
 const executor=createManagedExecutor(managedOptions);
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
     case 'BUDGET_EXHAUSTED':throw new RuntimeFault('BUDGET_EXHAUSTED');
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
  model:async(scope,i,input,signal)=>{
   if(!inference)throw new RuntimeFault('UNAVAILABLE');
   const route=Route.parse(await fn('SELECT imbalance.p01_route($1,$2) AS result',scope));
   const secret=inference.vault.decrypt(route.encrypted,route.binding);
   const digest=createHash('sha256').update(JSON.stringify([scope.runId,i,route.binding,route.model,route.endpoint,input])).digest('hex');
   const params=[scope.runId,scope.fence,i,digest];
   let dispatched=false;
   try{
    const reply=await inference.gateway.infer(secret,route.model,route.endpoint,input,signal,async tokens=>{
     await acknowledged(await query('SELECT imbalance.p01_reserve($1,$2,$3,$4,$5) AS result',[...params,tokens]));
     dispatched=true;
    });
    await acknowledged(await query('SELECT imbalance.p01_settle($1,$2,$3,$4,$5,$6) AS result',[...params,reply.tokens,reply.generation]));
    return reply.result;
   }catch(error){
    if(dispatched)throw new RuntimeFault('UNKNOWN_OUTCOME');
    if(error instanceof RuntimeFault)throw error;
    throw new RuntimeFault('UNAVAILABLE');
   }
  },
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
  discoverManaged:async scope=>{const result=M04DiscoveryResult.parse(await fn('SELECT imbalance.m04_discover($1::uuid,$2::uuid) AS result',scope));return {capabilities:result.capabilities.filter(g=>executor.supports(g.operation))};},
  managedTool:async(scope,n,envelope,signal)=>{
   const op=envelope.operation,definition=M04OperationRegistry[op];
   const params=[scope.runId,scope.fence,n];
   // All credential-bearing adapters remain disconnected until provider and
   // cost attestation is configured. No placeholder credentials or fake success.
   if(!executor.supports(op))throw new RuntimeFault('UNAVAILABLE');
   const reserved=await query('SELECT imbalance.m03_reserve_effect($1::uuid,$2::uuid,$3::integer,$4::text,$5::jsonb,$6::jsonb) AS result',
    [...params,definition.tool,JSON.stringify(envelope),JSON.stringify({toolCalls:definition.maxUnits})]);
   if(reserved!==true){
    const raw=await query('SELECT imbalance.m04_effect_status($1::uuid,$2::uuid,$3::integer,$4::uuid,$5::jsonb) AS result',[...params,envelope.grantId,JSON.stringify(envelope.arguments)]);
    const pending=z.strictObject({approval:M04Approval}).safeParse(raw);
    if(pending.success&&pending.data.approval.state==='pending')return M04EffectResult.parse({receiptId:null,operation:op,version:1,status:'approval_required',result:null,approvalId:pending.data.approval.id});
    const previous=z.strictObject({receipt:M04Receipt,result:M03Json}).safeParse(raw);
    if(!previous.success||previous.data.receipt.operation!==op)throw new RuntimeFault('UNKNOWN_OUTCOME');
    // Never replay a reserved/dispatching or unknown effect.
    const state=previous.data.receipt.state;
    if(state==='reserved'||state==='dispatching'||state==='unknown')throw new RuntimeFault('UNKNOWN_OUTCOME');
    return M04EffectResult.parse({receiptId:previous.data.receipt.id,operation:op,version:1,status:state,result:previous.data.result});
   }
   const claim=ManagedClaim.parse(
    await query('SELECT imbalance.m04_claim_effect($1::uuid,$2::uuid,$3::integer) AS result',params));
   if(claim.operation!==op||claim.reservedUnits!==definition.maxUnits)throw new RuntimeFault('UNKNOWN_OUTCOME');
   let outcome:'completed'|'partial'|'failed'|'unknown'='unknown',used:number|null=null,body:unknown=null,reference:string|null=null;
   try{
    const observed=await executor.execute(claim,signal,async()=>{
     if(signal.aborted||await query('SELECT imbalance.m04_effect_current($1::uuid,$2::uuid,$3::integer) AS result',params)!==true)throw new RuntimeFault('STALE');
    });
    body=definition.output.parse(observed.result);reference=observed.externalReference;
    if(!Number.isInteger(observed.units)||observed.units<0||observed.units>claim.reservedUnits)throw new RuntimeFault('UNKNOWN_OUTCOME');
    used=observed.units;outcome=observed.partial||M04ObservedPartial(op,M03Json.parse(body))?'partial':'completed';
    if(!m04ResultMatchesRequest(envelope,M04EffectResult.parse({receiptId:claim.id,operation:op,version:1,status:outcome,result:body})))throw new RuntimeFault('UNKNOWN_OUTCOME');
   }catch(error){
    outcome='unknown';used=null;body=null;reference=null;
    // An unsuccessful read may have performed HTTP requests before the error.
    // Conservatively retain its full reservation unless cancellation was proven
    // before transport; no guessing usage, retries, or provider text in receipts.
    if(error instanceof ConnectorFault&&!error.uncertain||error instanceof GoogleConnectorFault&&error.outcome==='failed'){outcome='failed';used=claim.reservedUnits;body=null;}
   }
   const settled=await query('SELECT imbalance.m03_settle_effect($1::uuid,$2::uuid,$3::integer,$4::text,$5::jsonb,$6::text) AS result',
    [...params,outcome,used===null?null:JSON.stringify({toolCalls:used}),JSON.stringify({result:body,externalReference:reference})]);
   if(settled!==true||outcome==='unknown')throw new RuntimeFault('UNKNOWN_OUTCOME');
   if(await query('SELECT imbalance.m04_delivery_current($1::uuid,$2::uuid,$3::integer) AS result',params)!==true)throw new RuntimeFault('DENIED');
   return M04EffectResult.parse({receiptId:claim.id,operation:op,version:1,status:outcome,result:body});
  },
  experienceRetrieve:async(scope,n,input)=>{
   const params=[scope.runId,scope.fence,n];
   // The SQL function reserves conservative bytes and stages only eligible
   // scoped candidates under the existing run/fence. Never retry on lost ack.
   const source=ExperienceCandidates.parse(await query('SELECT imbalance.m05_retrieval_candidates($1::uuid,$2::uuid,$3::integer,$4::jsonb) AS result',[...params,JSON.stringify(input)]));
   const result=rankExperience(input,source);
   const originals=new Map(source.items.map(item=>[item.id,JSON.stringify(item)]));
   // Ranking may select only exact staged records, not invent or rewrite them.
   if(result.snapshotId!==source.snapshotId||source.truncated&&!result.truncated||
      result.items.some(item=>originals.get(item.id)!==JSON.stringify(item))||
      !m05RetrievalMatchesRequest(input,result))throw new RuntimeFault('UNKNOWN_OUTCOME');
   return result;
  },
  experienceDeliveryCurrent:async(scope,n)=>
   await query('SELECT imbalance.m05_retrieval_current($1::uuid,$2::uuid,$3::integer) AS result',[scope.runId,scope.fence,n])===true,
  experiencePropose:async(scope,n,input)=>M05ProposalReceipt.parse(await query(
   'SELECT imbalance.m05_propose($1::uuid,$2::uuid,$3::integer,$4::jsonb) AS result',[scope.runId,scope.fence,n,JSON.stringify(input)])),
  finish:async(scope,outcome,usage,receipt,digest)=>digest!==undefined?
   (await query('SELECT imbalance.p02_finish($1,$2,$3,$4,$5,$6) AS result',[scope.runId,scope.fence,outcome,JSON.stringify(usage),JSON.stringify(receipt),digest]))===true:
   (await query('SELECT imbalance.m03_finish($1::uuid,$2::uuid,$3::text,$4::jsonb,$5::jsonb) AS result',[scope.runId,scope.fence,outcome,usage===null?null:JSON.stringify(usage),JSON.stringify(receipt)]))===true
 }
}
