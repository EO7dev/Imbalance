import { createDatabase } from '../infrastructure/database.js';
import { createVerifier } from '../modules/identity/auth.js';
import { buildServer } from '../http/server.js';
import {createCredentialVault,createOpenRouterGateway} from '../modules/providers/index.js';
import {createEmployerVault} from '../modules/managed-tools/vault.js';
import {createGoogleOAuth} from '../modules/managed-tools/oauth.js';
import {requireCertifiedLiveExecution} from '../modules/evaluation/release-gate.js';
function m02Services(){
 const keys=process.env.M02_WRAP_KEYS,active=process.env.M02_ACTIVE_WRAP_KEY,routes=process.env.M02_OPENROUTER_ROUTES;
 if(keys===undefined&&active===undefined&&routes===undefined)return undefined;
 if(!keys||!active||!routes)throw new Error('Incomplete M02 service configuration');
 return {vault:createCredentialVault(keys,active),gateway:createOpenRouterGateway(routes)};
}
function m04Services(){
 const keys=process.env.M04_EMPLOYER_WRAP_KEYS,active=process.env.M04_EMPLOYER_ACTIVE_KEY,clientId=process.env.M04_GOOGLE_CLIENT_ID,clientSecret=process.env.M04_GOOGLE_CLIENT_SECRET,redirectUri=process.env.M04_GOOGLE_REDIRECT_URI;
 if([keys,active,clientId,clientSecret,redirectUri].every(x=>x===undefined))return undefined;
 if(!keys||!active||!clientId||!clientSecret||!redirectUri)throw new Error('Incomplete M04 OAuth configuration');
 const config={clientId,clientSecret,redirectUri};
 // Validate configuration at startup, no network call.
 createGoogleOAuth(config);
 return {vault:createEmployerVault(keys,active),config};
}
function required(name:string){const v=process.env[name];if(!v)throw new Error(`Missing ${name}`);return v;}
async function main(){
 let release;
 if(process.env.NODE_ENV==='production'||!process.argv.slice(2).includes('--development-only')){
  try{
   release=requireCertifiedLiveExecution();
   if(release.issuer!==process.env.OIDC_ISSUER||release.audience!==process.env.OIDC_AUDIENCE||release.jwks!==process.env.OIDC_JWKS_URL)throw Error('Identity mismatch');
  }catch(error){console.error('Production API startup blocked: independent release certification unavailable.');throw error;}
 }
 const verify=createVerifier({issuer:required('OIDC_ISSUER'),jwksUrl:required('OIDC_JWKS_URL'),audience:required('OIDC_AUDIENCE'),tokenType:process.env.OIDC_TOKEN_TYPE??'at+jwt'});
 const port=Number(process.env.PORT??3001);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid port');
 const db=createDatabase(required('DATABASE_URL'));try{await db.check(release?.digest);
 const model=m02Services();
 if(release&&!model)throw Error('Provider missing');
 const app=buildServer(db,verify,model,m04Services(),release);await app.listen({host:process.env.HOST??'127.0.0.1',port});console.log(`Imbalance ${release?'':'development-only '}API listening on port ${port}`);let closing=false;const shutdown=()=>{if(closing)return;closing=true;void app.close().catch(()=>{process.exitCode=1;});};process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);}catch(e){await db.close();throw e;}
}
main().catch(()=>{console.error('API startup failed. Check OIDC configuration, migrations and restricted database connectivity.');process.exitCode=1;});
