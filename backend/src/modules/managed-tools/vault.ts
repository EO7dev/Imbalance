import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {Fault} from '../../http/errors.js';

// This is intentionally not M02's creator credential domain. The managed deployment
// injects an independent employer keyring; no development key or creator-key fallback.
const domain='imbalance:m04:employer-connection:v1';
const oauthDomain='imbalance:m04:oauth-verifier:v1';
const verifierSchema=z.string().length(43).regex(/^[A-Za-z0-9_-]{43}$/);
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const keyId=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
const token=z.string().min(16).max(8192).regex(/^[A-Za-z0-9._~+/-]+={0,2}$/);
const scope=z.string().min(1).max(256).regex(/^[A-Za-z0-9._~:/-]+$/);
const timestamp=z.iso.datetime({offset:true});
export const EmployerCredentialSchema=z.strictObject({
 accessToken:token,refreshToken:token.nullable(),expiresAt:timestamp.nullable(),
 scopes:z.array(scope).min(1).max(16).refine(s=>new Set(s).size===s.length),
 accountId:z.string().min(1).max(256).regex(/^[A-Za-z0-9._~:@+/-]+$/),
 accountEmail:z.email().max(254).regex(/^[\x21-\x7e]+$/).optional()
});
export const EmployerBindingSchema=z.strictObject({
 organizationId:uuid,connectionId:uuid,provider:z.enum(['google','github','tavily']),
 revision:z.number().int().min(1).max(2147483646)
});
export const EmployerOAuthBindingSchema=EmployerBindingSchema.extend({provider:z.literal('google'),actorId:uuid,stateDigest:z.string().regex(/^[a-f0-9]{64}$/)});
export type EmployerOAuthBinding=z.infer<typeof EmployerOAuthBindingSchema>;
export const EmployerEnvelopeSchema=z.strictObject({
 keyId,nonce:z.string().length(16),ciphertext:z.string().min(16).max(32768),tag:z.string().length(22)
});
export type EmployerCredential=z.infer<typeof EmployerCredentialSchema>;
export type EmployerBinding=z.infer<typeof EmployerBindingSchema>;
export type EmployerEnvelope=z.infer<typeof EmployerEnvelopeSchema>;
export interface EmployerVault {
 encrypt(payload:EmployerCredential,binding:EmployerBinding):EmployerEnvelope;
 decrypt(encrypted:EmployerEnvelope,binding:EmployerBinding):EmployerCredential;
 encryptOAuthVerifier(verifier:string,binding:EmployerOAuthBinding):EmployerEnvelope;
 decryptOAuthVerifier(encrypted:EmployerEnvelope,binding:EmployerOAuthBinding):string;
}
function decode(value:string,expected?:number):Buffer{
 if(!/^[A-Za-z0-9_-]+$/.test(value))throw new Fault('UNAVAILABLE');
 const result=Buffer.from(value,'base64url');
 if(result.toString('base64url')!==value||(expected!==undefined&&result.length!==expected))throw new Fault('UNAVAILABLE');
 return result;
}
function bound(binding:EmployerBinding):EmployerBinding{
 const b=EmployerBindingSchema.safeParse(binding);
 if(!b.success)throw new Fault('INVALID_INPUT');
 return b.data;
}
function aad(binding:EmployerBinding,id:string):Buffer{
 const b=bound(binding);
 return Buffer.from(JSON.stringify([domain,id,b.organizationId,b.connectionId,b.provider,b.revision]),'utf8');
}
function parseKeyring(json:string,active:string):Map<string,Buffer>{
 if(typeof json!=='string'||json.length>4096||!keyId.safeParse(active).success)throw new Fault('UNAVAILABLE');
 const entry='"[A-Za-z][A-Za-z0-9_-]{0,31}"\\s*:\\s*"[A-Za-z0-9_-]{43}"';
 // Reject escaped or duplicate key names; a parser's last-value-wins behavior is unsafe.
 if(!new RegExp('^\\s*\\{\\s*'+entry+'(?:\\s*,\\s*'+entry+')*\\s*\\}\\s*$').test(json))throw new Fault('UNAVAILABLE');
 let raw:unknown;
 try{raw=JSON.parse(json);}catch{throw new Fault('UNAVAILABLE');}
 const parsed=z.record(keyId,z.string().length(43)).safeParse(raw);
 if(!parsed.success)throw new Fault('UNAVAILABLE');
 const entries=Object.entries(parsed.data);
 if(entries.length===0||entries.length>8||entries.length!==(json.match(new RegExp(entry,'g'))??[]).length||new Set(entries.map(([,v])=>v)).size!==entries.length)throw new Fault('UNAVAILABLE');
 const keys=new Map<string,Buffer>();
 for(const [id,value] of entries){
  const root=decode(value,32);
  try{
   // Separate derivation as defense in depth even under accidental key material reuse.
   keys.set(id,Buffer.from(hkdfSync('sha256',root,Buffer.from(domain),Buffer.from('aes256gcm'),32)));
  }finally{root.fill(0);}
 }
 if(!keys.has(active))throw new Fault('UNAVAILABLE');
 return keys;
}
function oauthAad(binding:EmployerOAuthBinding,id:string):Buffer{
 const parsed=EmployerOAuthBindingSchema.safeParse(binding);
 if(!parsed.success)throw new Fault('INVALID_INPUT');
 const b=parsed.data;
 return Buffer.from(JSON.stringify([oauthDomain,id,b.organizationId,b.connectionId,b.provider,b.revision,b.actorId,b.stateDigest]),'utf8');
}
function encryptValue(value:unknown,data:Buffer,key:Buffer,id:string):EmployerEnvelope{
 const plain=Buffer.from(JSON.stringify(value),'utf8');
 try{
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16});
  cipher.setAAD(data);
  const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
  const envelope={keyId:id,nonce:nonce.toString('base64url'),ciphertext:ciphertext.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
  if(!EmployerEnvelopeSchema.safeParse(envelope).success)throw new Fault('UNAVAILABLE');
  return envelope;
 }catch{throw new Fault('UNAVAILABLE');}
 finally{plain.fill(0);}
}
function decryptValue(e:EmployerEnvelope,data:Buffer,key:Buffer):unknown{
 let initial:Buffer|undefined,plain:Buffer|undefined;
 try{
  const decipher=createDecipheriv('aes-256-gcm',key,decode(e.nonce,12),{authTagLength:16});
  decipher.setAAD(data);
  decipher.setAuthTag(decode(e.tag,16));
  initial=decipher.update(decode(e.ciphertext));
  // Never parse or release unverified plaintext prior to authenticated final().
  plain=Buffer.concat([initial,decipher.final()]);
  const result:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
  return result;
 }catch{throw new Fault('UNAVAILABLE');}
 finally{initial?.fill(0);plain?.fill(0);}
}
function envelope(value:EmployerEnvelope):EmployerEnvelope{
 const parsed=EmployerEnvelopeSchema.safeParse(value);
 if(!parsed.success)throw new Fault('UNAVAILABLE');
 return parsed.data;
}
export function createEmployerVault(keyringJson:string,activeKeyId:string):EmployerVault{
 const keys=parseKeyring(keyringJson,activeKeyId);
 const key=(id:string)=>{const value=keys.get(id);if(!value)throw new Fault('UNAVAILABLE');return value;};
 // Verifiers have separate AAD and a separate derived encryption key.
 const oauthKey=(id:string)=>Buffer.from(hkdfSync('sha256',key(id),Buffer.from(oauthDomain),Buffer.from('state-aes256gcm'),32));
 return Object.freeze({
  encrypt(payload:EmployerCredential,binding:EmployerBinding):EmployerEnvelope{
   const validated=EmployerCredentialSchema.safeParse(payload);
   if(!validated.success)throw new Fault('INVALID_INPUT');
   return encryptValue(validated.data,aad(binding,activeKeyId),key(activeKeyId),activeKeyId);
  },
  decrypt(encrypted:EmployerEnvelope,binding:EmployerBinding):EmployerCredential{
   const e=envelope(encrypted);
   const credential=EmployerCredentialSchema.safeParse(decryptValue(e,aad(binding,e.keyId),key(e.keyId)));
   if(!credential.success)throw new Fault('UNAVAILABLE');
   return credential.data;
  },
  encryptOAuthVerifier(verifier:string,binding:EmployerOAuthBinding):EmployerEnvelope{
   if(!verifierSchema.safeParse(verifier).success)throw new Fault('INVALID_INPUT');
   const derived=oauthKey(activeKeyId);
   try{return encryptValue(verifier,oauthAad(binding,activeKeyId),derived,activeKeyId);}finally{derived.fill(0);}
  },
  decryptOAuthVerifier(encrypted:EmployerEnvelope,binding:EmployerOAuthBinding):string{
   const e=envelope(encrypted),derived=oauthKey(e.keyId);
   try{
    const value=verifierSchema.safeParse(decryptValue(e,oauthAad(binding,e.keyId),derived));
    if(!value.success)throw new Fault('UNAVAILABLE');
    return value.data;
   }finally{derived.fill(0);}
  }
 });
}
