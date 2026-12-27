import pg from 'pg';
import {z} from 'zod';
import {independentOutcome,independentReport,readEvidence,digest} from '../infrastructure/attestations.js';

// Offline operator job only. Never mount issuer private keys in Imbalance.
async function certify(){
 const env=process.env;
 const career=process.argv[3]==='outcome';
 const report=career?independentOutcome(await readEvidence(z.string().min(1).parse(process.argv[2])),z.string().min(1).parse(env.P04_OUTCOME_PUBLIC_KEY)):independentReport(await readEvidence(z.string().min(1).parse(process.argv[2])),
  z.string().min(1).parse(env.P04_PUBLIC_KEY),digest.parse(env.P04_SUITE),digest.parse(env.P04_EVALUATOR));
 const client=new pg.Client({connectionString:z.string().min(1).parse(env.MIGRATION_DATABASE_URL),connectionTimeoutMillis:5000,statement_timeout:10000});
 try{
  await client.connect();
  const result=await client.query<{id:string}>(career?'SELECT imbalance.p04_outcome($1,$2) AS id':'SELECT imbalance.p04_import($1,$2) AS id',[report.payload,report.signature]);
  console.log(z.uuid().parse(result.rows[0]?.id));
 }finally{await client.end();}
}
void certify().catch(()=>{console.error('Certification unconfirmed. Inspect the evaluation ledger before retrying.');process.exitCode=1;});
