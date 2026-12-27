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
export async function readEvidence(path:string):Promise<unknown>{
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>32768)throw Error('Unbounded evidence');
  const buf=Buffer.alloc(32769);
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
