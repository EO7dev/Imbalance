import {z} from 'zod';

export const ArtifactDigest=z.string().regex(/^[0-9a-f]{64}$/);
export const ArtifactCheckpointFormat=z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/).refine(x=>!x.includes('..')&&!['constructor','prototype'].includes(x));
const GitHash=z.string().regex(/^[0-9a-f]{40}$/);
export const ARTIFACT_MAX_FILES=4096;
export const ARTIFACT_MAX_FILE_BYTES=2*1024*1024;
export const ARTIFACT_MAX_BYTES=32*1024*1024;
export const ArtifactPath=z.string().min(1).max(256).refine(path=>
 path.split('/').every(part=>part.length>0&&part.length<=128&&part!=='.'&&part!=='..'
 &&/^[A-Za-z0-9_@.-]+$/.test(part)&&!part.endsWith('.')&&!/^\.git$/i.test(part)&&!/^\.npmrc$/i.test(part)&&!/^\.env(?:\.|$)/i.test(part)
 &&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),
 'Path must be portable, relative, and normalized');
export const ArtifactEntrypoint=ArtifactPath.refine(path=>/\.(?:js|mjs)$/.test(path)&&!path.startsWith('node_modules/'));
export const GitHubArtifactSource=z.strictObject({
 repositoryId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
 repository:z.string().max(141).regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/),
 commit:GitHash,tree:GitHash
});
export type GitHubArtifactSource=z.infer<typeof GitHubArtifactSource>;
export const ArtifactFile=z.strictObject({path:ArtifactPath,size:z.number().int().min(0).max(ARTIFACT_MAX_FILE_BYTES),sha256:ArtifactDigest});
export type ArtifactFile=z.infer<typeof ArtifactFile>;
export const ArtifactManifest=z.strictObject({
 format:z.literal(1), source:GitHubArtifactSource, lockfileDigest:ArtifactDigest,
 runtime:z.literal('node24'),sdkRevision:z.literal(1),checkpointFormat:ArtifactCheckpointFormat,
 entrypoint:ArtifactEntrypoint,
 files:z.array(ArtifactFile).min(2).max(ARTIFACT_MAX_FILES),
 buildImageDigest:ArtifactDigest,
}).superRefine((manifest,ctx)=>{
 let total=0,previous='';
 const nodes=new Map<string,{path:string,file:boolean}>();
 for(const file of manifest.files){
  total+=file.size;
  if(previous>=file.path)ctx.addIssue({code:'custom',path:['files'],message:'Files must be strictly sorted'});
  previous=file.path;
  const segments=file.path.split('/');
  for(let i=1;i<=segments.length;i++){
   const path=segments.slice(0,i).join('/'),key=path.toLowerCase(),isFile=i===segments.length;
   const earlier=nodes.get(key);
   if(earlier&&(earlier.path!==path||earlier.file||isFile))ctx.addIssue({code:'custom',path:['files'],message:'Path collision'});
   nodes.set(key,{path,file:isFile});
  }
 }
 if(total>ARTIFACT_MAX_BYTES)ctx.addIssue({code:'custom',path:['files'],message:'Total file budget exceeded'});
 if(!manifest.files.some(file=>file.path===manifest.entrypoint))ctx.addIssue({code:'custom',path:['entrypoint'],message:'Entry point missing'});
 if(!manifest.files.some(file=>file.path==='package-lock.json'&&file.sha256===manifest.lockfileDigest))ctx.addIssue({code:'custom',path:['files'],message:'Exact original lockfile missing'});
});
export type ArtifactManifest=z.infer<typeof ArtifactManifest>;
export const ArtifactRegistration=z.strictObject({manifest:ArtifactManifest,artifactDigest:ArtifactDigest});
export type ArtifactRegistration=z.infer<typeof ArtifactRegistration>;
