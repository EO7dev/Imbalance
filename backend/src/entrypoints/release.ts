import pg from 'pg';
import {artifactDigest,requireCertifiedLiveExecution} from '../modules/evaluation/release-gate.js';
async function release(){
 const action=process.argv[2];
 if(action==='digest'){console.log(artifactDigest());return;}
 if(action!=='install'||!process.env.MIGRATION_DATABASE_URL)throw Error();
 const r=requireCertifiedLiveExecution();
 const client=new pg.Client({connectionString:process.env.MIGRATION_DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:10000});
 try{
  await client.connect();
  await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout='5s'");
  await client.query('LOCK TABLE imbalance.p06_release, imbalance.m03_runs IN ACCESS EXCLUSIVE MODE');
  const result=await client.query(`INSERT INTO imbalance.p06_release(digest,expires_at)
   SELECT $1,to_timestamp($2::bigint/1000.0)
   WHERE NOT EXISTS(SELECT 1 FROM imbalance.m03_runs WHERE state IN ('running','reconciliation_required'))
   AND NOT EXISTS(SELECT 1 FROM imbalance.p06_release WHERE expires_at>=to_timestamp($2::bigint/1000.0))
   ON CONFLICT(singleton) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at,revoked=false,worker_seen=NULL`,[r.digest,r.expiresAt]);
  if(result.rowCount!==1)throw Error();
  await client.query('COMMIT');
  console.log('Registered release '+r.digest);
 }finally{await client.end();}
}
void release().catch(()=>{console.error('Release unconfirmed. Inspect the deployment ledger before retrying.');process.exitCode=1;});
