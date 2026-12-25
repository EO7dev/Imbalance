import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {Fault} from '../../http/errors.js';

export interface CredentialBinding {
  ownerId:string;
  credentialId:string;
  revision:number;
}
export interface EncryptedCredential {
  keyId:string;
  nonce:string;
  ciphertext:string;
  tag:string;
}
export interface CredentialVault {
  encrypt(secret:string,binding:CredentialBinding):EncryptedCredential;
  decrypt(encrypted:EncryptedCredential,binding:CredentialBinding):string;
  /** Private idempotency commitment, never a raw/unkeyed credential hash. */
  commitment(secret:string,binding:CredentialBinding,keyId?:string):string;
}
const keyIdSchema=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const bindingSchema=z.strictObject({ownerId:uuid,credentialId:uuid,revision:z.number().int().min(1).max(2_147_483_647)});
const envelopeSchema=z.strictObject({
  keyId:keyIdSchema,
  nonce:z.string().length(16),
  ciphertext:z.string().min(22).max(683),
  tag:z.string().length(22)
});
// Token-only syntax: no whitespace, controls, delimiters or header injection.
export function validCredential(secret:unknown):secret is string{
  return typeof secret==='string'&&secret.length>=16&&secret.length<=512&&/^[A-Za-z0-9._~+/-]+={0,2}$/.test(secret);
}
function decodeCanonical(value:string,length?:number){
  if(!/^[A-Za-z0-9_-]+$/.test(value))throw new Fault('UNAVAILABLE');
  const decoded=Buffer.from(value,'base64url');
  if(decoded.toString('base64url')!==value||(length!==undefined&&decoded.byteLength!==length))throw new Fault('UNAVAILABLE');
  return decoded;
}
function bound(binding:CredentialBinding):CredentialBinding{
  const parsed=bindingSchema.safeParse(binding);
  if(!parsed.success)throw new Fault('INVALID_INPUT');
  return parsed.data;
}
function additionalData(binding:CredentialBinding,keyId:string,domain:string){
  const b=bound(binding);
  // Fixed tuple order avoids concatenation ambiguity and JSON property order dependence.
  return Buffer.from(JSON.stringify([domain,keyId,b.ownerId,b.credentialId,b.revision]),'utf8');
}
function parseKeyring(keyringJson:string,activeKeyId:string){
  if(typeof keyringJson!=='string'||keyringJson.length>4096||!keyIdSchema.safeParse(activeKeyId).success)throw new Fault('UNAVAILABLE');
  let raw:unknown;
  try{raw=JSON.parse(keyringJson);}catch{throw new Fault('UNAVAILABLE');}
  const parsed=z.record(keyIdSchema,z.string().length(43)).safeParse(raw);
  if(!parsed.success)throw new Fault('UNAVAILABLE');
  const entries=Object.entries(parsed.data);
  // Reject duplicate/escaped property names before JSON's last-property-wins behavior
  // can silently select a different managed key. Keyring JSON intentionally has only
  // literal safe identifiers and unpadded base64url values.
  const literalEntry='"[A-Za-z][A-Za-z0-9_-]{0,31}"\\s*:\\s*"[A-Za-z0-9_-]{43}"';
  if(!new RegExp('^\\s*\\{\\s*'+literalEntry+'(?:\\s*,\\s*'+literalEntry+')*\\s*\\}\\s*$').test(keyringJson))throw new Fault('UNAVAILABLE');
  const rawEntries=keyringJson.match(new RegExp(literalEntry,'g'))??[];
  if(rawEntries.length!==entries.length||entries.length===0||entries.length>8||new Set(entries.map(([,value])=>value)).size!==entries.length)throw new Fault('UNAVAILABLE');
  const keys=new Map(entries.map(([id,value])=>[id,decodeCanonical(value,32)]));
  if(!keys.has(activeKeyId))throw new Fault('UNAVAILABLE');
  return keys;
}
/** Keys are injected explicitly by a managed deployment secret store. No dev key fallback. */
export function createCredentialVault(keyringJson:string,activeKeyId:string):CredentialVault{
  const keys=parseKeyring(keyringJson,activeKeyId);
  function key(id:string){
    const value=keys.get(id);
    if(!value)throw new Fault('UNAVAILABLE');
    return value;
  }
  return Object.freeze({
    encrypt(secret:string,binding:CredentialBinding):EncryptedCredential{
      if(!validCredential(secret))throw new Fault('INVALID_INPUT');
      const aad=additionalData(binding,activeKeyId,'imbalance:m02:provider-credential:aes256gcm:v1');
      const nonce=randomBytes(12),plain=Buffer.from(secret,'ascii');
      try{
        const cipher=createCipheriv('aes-256-gcm',key(activeKeyId),nonce,{authTagLength:16});
        cipher.setAAD(aad);
        const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
        return {keyId:activeKeyId,nonce:nonce.toString('base64url'),ciphertext:ciphertext.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
      }catch{throw new Fault('UNAVAILABLE');}
      finally{plain.fill(0);}
    },
    decrypt(encrypted:EncryptedCredential,binding:CredentialBinding):string{
      const parsed=envelopeSchema.safeParse(encrypted);
      if(!parsed.success)throw new Fault('UNAVAILABLE');
      const value=parsed.data;
      const aad=additionalData(binding,value.keyId,'imbalance:m02:provider-credential:aes256gcm:v1');
      let initial:Buffer|undefined,plain:Buffer|undefined;
      try{
        const decipher=createDecipheriv('aes-256-gcm',key(value.keyId),decodeCanonical(value.nonce,12),{authTagLength:16});
        decipher.setAAD(aad);
        decipher.setAuthTag(decodeCanonical(value.tag,16));
        initial=decipher.update(decodeCanonical(value.ciphertext));
        // Never return decipher.update output until final() authenticates the entire message.
        plain=Buffer.concat([initial,decipher.final()]);
        const result=plain.toString('utf8');
        if(!validCredential(result))throw new Fault('UNAVAILABLE');
        return result;
      }catch{throw new Fault('UNAVAILABLE');}
      finally{initial?.fill(0);plain?.fill(0);}
    },
    commitment(secret:string,binding:CredentialBinding,keyId=activeKeyId):string{
      if(!validCredential(secret))throw new Fault('INVALID_INPUT');
      const aad=additionalData(binding,keyId,'imbalance:m02:provider-credential:commitment:v1');
      const derived=Buffer.from(hkdfSync('sha256',key(keyId),Buffer.from('imbalance:m02:vault:v1','ascii'),Buffer.from('credential-commitment-hmac','ascii'),32));
      const plain=Buffer.from(secret,'ascii');
      try{return createHmac('sha256',derived).update(aad).update(Buffer.from([0])).update(plain).digest('hex');}
      finally{plain.fill(0);derived.fill(0);}
    }
  });
}
