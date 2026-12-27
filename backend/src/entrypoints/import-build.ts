import {readPackage} from '../infrastructure/trials.js';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';
import {Id} from '@imbalance/contracts';
import {readEvidence,verified,digest,timestamp} from '../infrastructure/attestations.js';
import {checkM03WorkerRole} from '../infrastructure/m03-worker-db.js';
import {verifyArtifact} from '../modules/artifacts/index.js';

// An independent isolated builder supplies the signed receipt and a separate
// bounded package. No creator code or install script runs in this process.
const Receipt=z.strictObject({kind:z.literal('imbalance.build.v1'),buildId:Id,artifactDigest:digest,
 imageDigest:digest,issuedAt:timestamp,expiresAt:timestamp,sourceAuthorized:z.literal(true),
 dependenciesVerified:z.literal(true),zeroEgress:z.literal(true),cleanupConfirmed:z.literal(true)});
async function ingest(){
 const env=process.env;
 const required=z.string().min(1);
 const receipt=verified(Receipt,await readEvidence(required.parse(process.argv[2])),required.parse(env.P02_BUILD_PUBLIC_KEY));
 const {bundle,files}=await readPackage(required.parse(process.argv[3]));
 const checked=verifyArtifact(bundle.registration,files);
 if(checked.artifactDigest!==receipt.artifactDigest||checked.manifest.buildImageDigest!==receipt.imageDigest||
  receipt.imageDigest!==env.P02_BUILD_IMAGE||receipt.expiresAt-receipt.issuedAt>3600000||receipt.issuedAt>Date.now())throw Error();
 const pool=new pg.Pool({connectionString:required.parse(env.M03_WORKER_DATABASE_URL),max:1,connectionTimeoutMillis:5000,statement_timeout:30000});
 try{
  await checkM03WorkerRole(pool);
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   const fence=randomUUID();
   const start=await c.query<{ok:boolean}>('SELECT imbalance.m03_begin_build($1,$2) AS ok',[receipt.buildId,fence]);
   if(!start.rows[0]?.ok||receipt.expiresAt<=Date.now())throw Error();
   const result=await c.query<{id:string}>('SELECT imbalance.m03_finish_build($1,$2,$3,$4,$5) AS id',
    [receipt.buildId,fence,checked.artifactDigest,JSON.stringify(checked.manifest),JSON.stringify(bundle.files)]);
   const id=Id.parse(result.rows[0]?.id);
   if(receipt.expiresAt<=Date.now())throw Error();
   await c.query('COMMIT');console.log(id);
  }finally{c.release(true);}
 }finally{await pool.end();}
}
void ingest().catch(()=>{console.error('Build unconfirmed. Inspect the build record before retrying.');process.exitCode=1;});
