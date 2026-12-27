import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {z} from 'zod';
import {verified,digest,timestamp} from '../../infrastructure/attestations.js';

const Release=z.strictObject({
 kind:z.literal('imbalance.release.v1'),artifact:digest,policy:digest,issuedAt:timestamp,expiresAt:timestamp,
 identity:digest,restore:digest,tenantIsolation:digest,provider:digest,certification:digest,
 recovery:digest,operations:digest,usageKey:digest,routeConfig:digest,
 issuer:z.string().url(),audience:z.string().min(1),jwks:z.string().url()
});
export function artifactDigest(){
 const root=fileURLToPath(new URL('../../../../',import.meta.url));
 const hash=createHash('sha256');
 function visit(path:string){
  const absolute=join(root,path),stat=lstatSync(absolute);
  if(stat.isDirectory()){
   for(const child of readdirSync(absolute).sort())visit(path+'/'+child);
  }else if(stat.isFile()){
   hash.update(JSON.stringify([path,stat.size])).update(readFileSync(absolute));
  }else throw Error('Invalid build input');
 }
 for(const path of ['package-lock.json','backend/dist','backend/migrations','packages/contracts/dist','packages/agent-sdk/dist','frontend/dist'])visit(path);
 return hash.digest('hex');
}
export function checkRelease(input:unknown,key:string,artifact:string,now=Date.now()){
 const r=verified(Release,input,key);
 if(r.artifact!==artifact||r.issuedAt>now||r.expiresAt<=now||r.expiresAt-r.issuedAt>86400000)
  throw Error('Invalid release binding');
 return {...r,digest:createHash('sha256').update(z.object({payload:z.string()}).parse(input).payload).digest('hex')};
}
export type ReleaseEvidence=ReturnType<typeof checkRelease>;
export function requireCertifiedLiveExecution():ReleaseEvidence{
 try{
  if(process.env.NODE_ENV!=='production'||process.argv.includes('--development-only'))throw Error();
  const read=(name:string)=>{
   const path='/run/imbalance/'+name;
   const stat=lstatSync(path);
   if(!stat.isFile()||stat.size>32768||stat.mode&0o022)throw Error();
   return readFileSync(path,'utf8');
  };
  return checkRelease(JSON.parse(read('release.json')),read('release.pub'),artifactDigest());
 }catch{throw new Error('Live execution unavailable: independent release certification has not been verified');}
}
