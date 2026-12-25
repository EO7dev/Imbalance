import { createDatabase } from '../infrastructure/database.js';
import { createVerifier } from '../modules/identity/auth.js';
import { buildServer } from '../http/server.js';
import {createCredentialVault,createOpenRouterGateway} from '../modules/providers/index.js';
function m02Services(){
 const keys=process.env.M02_WRAP_KEYS,active=process.env.M02_ACTIVE_WRAP_KEY,routes=process.env.M02_OPENROUTER_ROUTES;
 if(keys===undefined&&active===undefined&&routes===undefined)return undefined;
 if(!keys||!active||!routes)throw new Error('Incomplete M02 service configuration');
 return {vault:createCredentialVault(keys,active),gateway:createOpenRouterGateway(routes)};
}
function required(name:string){const v=process.env[name];if(!v)throw new Error(`Missing ${name}`);return v;}
async function main(){
 const verify=createVerifier({issuer:required('OIDC_ISSUER'),jwksUrl:required('OIDC_JWKS_URL'),audience:required('OIDC_AUDIENCE'),tokenType:process.env.OIDC_TOKEN_TYPE??'at+jwt'});
 const port=Number(process.env.PORT??3001);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid port');
 const db=createDatabase(required('DATABASE_URL'));try{await db.check();const app=buildServer(db,verify,m02Services());await app.listen({host:process.env.HOST??'127.0.0.1',port});console.log(`Imbalance M01 API listening on port ${port}`);let closing=false;const shutdown=()=>{if(closing)return;closing=true;void app.close().catch(()=>{process.exitCode=1;});};process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);}catch(e){await db.close();throw e;}
}
main().catch(()=>{console.error('API startup failed. Check OIDC configuration, migrations and restricted database connectivity.');process.exitCode=1;});
