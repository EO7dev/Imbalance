import {open,access,constants} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {z} from 'zod';
import {ArtifactRegistration,ArtifactPath,ARTIFACT_MAX_FILES,ARTIFACT_MAX_FILE_BYTES} from '@imbalance/contracts';
import {runTrial,Ticket} from '../modules/execution/index.js';
import type {SandboxProvider} from '../modules/sandbox/index.js';
import {readEvidence,verified} from './attestations.js';

const Package=z.strictObject({registration:ArtifactRegistration,files:z.array(z.strictObject({
 path:ArtifactPath,contentsBase64:z.string().max(4*Math.ceil(ARTIFACT_MAX_FILE_BYTES/3))
})).max(ARTIFACT_MAX_FILES)});
export async function readPackage(path:string){
 const bundle=Package.parse(await readEvidence(path,47000000));
 const files=bundle.files.map(f=>{
  const bytes=Buffer.from(f.contentsBase64,'base64');
  if(bytes.toString('base64')!==f.contentsBase64)throw Error('Invalid artifact encoding');
  return {path:f.path,bytes};
 });
 return {bundle,files};
}
// A private, durable, single-host operator volume. A reservation survives
// process death and must be reviewed out of band. Never recycle ticket IDs.
export async function operatorTrial(provider:SandboxProvider,signal:AbortSignal){
 const required=z.string().min(1);
 const env=process.env;
 const dir=required.parse(env.P02_TRIAL_DIRECTORY);
 if(!isAbsolute(dir)||env.M03_WORKER_DATABASE_URL||env.DATABASE_URL||env.MIGRATION_DATABASE_URL)throw Error('Require isolated trial process');
 const ticket=verified(Ticket,await readEvidence(required.parse(process.argv[3])),required.parse(env.P02_TRIAL_PUBLIC_KEY));
 const {bundle,files}=await readPackage(required.parse(process.argv[4]));
 const write=async(stage:string,record:unknown)=>{
  const handle=await open(join(dir,ticket.runId+'.'+stage),'wx',0o600);
  try{await handle.writeFile(JSON.stringify(record));await handle.sync();}finally{await handle.close();}
  const directory=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY);
  try{await directory.sync();}finally{await directory.close();}
  return true;
 };
 const result=await runTrial(ticket,bundle.registration,files,provider,{
  reserve:t=>write('reserved',t),
  current:async()=>{
   try{await access(join(dir,ticket.runId+'.cancel'));return false;}
   catch(e){return e instanceof Error&&'code' in e&&e.code==='ENOENT';}
  },
  provisioned:(_t,id)=>write('sandbox',{id}),
  close:(_t,r)=>write('closed',r)
 },signal);
 await write('result',result);
}
