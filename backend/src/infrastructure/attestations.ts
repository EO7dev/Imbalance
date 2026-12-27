import {createPublicKey,verify} from 'node:crypto';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {z} from 'zod';
import {Id,M03Budget} from '@imbalance/contracts';

const envelope=z.strictObject({payload:z.string().min(1).max(16384),signature:z.string().regex(/^[A-Za-z0-9_-]{86}$/)});
export const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const timestamp=z.number().int().positive();
export function verified<T>(schema:z.ZodType<T>,raw:unknown,pem:string):T{
 const signed=envelope.parse(raw);
 const key=createPublicKey(pem);
 const signature=Buffer.from(signed.signature,'base64url');
 if(key.asymmetricKeyType!=='ed25519'||signature.toString('base64url')!==signed.signature||
  !verify(null,Buffer.from(signed.payload),key,signature))throw Error('Invalid operator signature');
 return schema.parse(JSON.parse(signed.payload));
}
export async function readEvidence(path:string,limit=32768):Promise<unknown>{
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>limit)throw Error('Unbounded evidence');
  const buf=Buffer.alloc(stat.size+1);
  const {bytesRead}=await file.read(buf);
  if(bytesRead!==stat.size)throw Error('Incomplete evidence');
  return JSON.parse(buf.subarray(0,bytesRead).toString('utf8'));
 }finally{await file.close();}
}
const Usage=z.strictObject({kind:z.literal('imbalance.final-usage.v1'),runId:Id,sandboxId:z.string().min(1).max(128),
 artifactDigest:digest,policyDigest:digest,issuedAt:timestamp,final:z.literal(true),usage:M03Budget,receiptDigest:digest});
export type UsageBinding=Pick<z.infer<typeof Usage>,'runId'|'sandboxId'|'artifactDigest'|'policyDigest'>;
export function usageReceipt(raw:unknown,pem:string,binding:UsageBinding,now=Date.now()){
 const u=verified(Usage,raw,pem);
 if(u.runId!==binding.runId||u.sandboxId!==binding.sandboxId||u.artifactDigest!==binding.artifactDigest||
 u.policyDigest!==binding.policyDigest||u.issuedAt>now||now-u.issuedAt>300000||u.usage.maxSeconds<1||u.usage.maxComputeSeconds<1)
  throw Error('Invalid final usage binding');
 return {usage:u.usage,digest:u.receiptDigest};
}
const Providers=z.strictObject({kind:z.literal('imbalance.providers.v1'),policyDigest:digest,issuedAt:timestamp,expiresAt:timestamp,
 providers:z.array(z.enum(['google','github','tavily'])).max(3),evidenceDigest:digest});
export function providerClearance(raw:unknown,pem:string,policyDigest:string,now=Date.now()){
 const c=verified(Providers,raw,pem);
 if(c.policyDigest!==policyDigest||c.issuedAt>now||c.expiresAt<=now||c.expiresAt-c.issuedAt>86400000||
  new Set(c.providers).size!==c.providers.length)throw Error('Invalid provider clearance');
 return c;
}

const Trial=z.strictObject({runId:Id,receipt:digest,caseDigest:digest,passed:z.literal(true),
 isolationVerified:z.literal(true),budgetVerified:z.literal(true),independentReadback:z.literal(true)});
const Evaluation=z.strictObject({kind:z.literal('imbalance.independent.v1'),evaluationId:Id,bindingDigest:digest,
 issuedAt:timestamp,expiresAt:timestamp,suite:digest,evaluator:digest,evidence:digest,
 heldOut:z.literal(true),securityIncidents:z.literal(0),trials:z.array(Trial).min(6).max(32)});
export function independentReport(raw:unknown,pem:string,suite:string,evaluator:string,now=Date.now()){
 const signed=envelope.parse(raw);
 const report=verified(Evaluation,signed,pem);
 const cases=new Map<string,number>();
 for(const t of report.trials)cases.set(t.caseDigest,(cases.get(t.caseDigest)??0)+1);
 if(report.suite!==suite||report.evaluator!==evaluator||report.issuedAt>now||report.expiresAt<=now||
 report.expiresAt-report.issuedAt>30*86400000||cases.size<3||[...cases.values()].some(n=>n<2)||
 new Set(report.trials.map(t=>t.runId)).size!==report.trials.length||
 new Set(report.trials.map(t=>t.receipt)).size!==report.trials.length)throw Error('Insufficient independent evidence');
 return signed;
}

const Outcome=z.strictObject({kind:z.literal('imbalance.outcome.v1'),runId:Id,ordinal:z.number().int().positive().max(10000),
 verification:digest,evidence:digest,bindingDigest:digest,receipt:digest,independentReadback:z.literal(true),
 outcome:z.enum(['verified_success','verified_failure','security_incident','appropriate_refusal'])});
export function independentOutcome(raw:unknown,pem:string){
 const signed=envelope.parse(raw);
 verified(Outcome,signed,pem);
 return signed;
}
