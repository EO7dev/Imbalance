// Starts the real built API and frontend with a temporary local HTTPS OIDC
// fixture. Runs ONLY for disposable, loopback PostgreSQL acceptance tests.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { URL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { createFixtureIssuer, audience, clientId } from '../backend/tests/oidc-fixture.mjs';

if (process.env.IMBALANCE_E2E_TEST !== '1') throw new Error('Authenticated test harness disabled');
const db = new URL(process.env.TEST_DATABASE_URL || 'invalid:');
if (db.protocol !== 'postgresql:' || !['127.0.0.1','localhost'].includes(db.hostname) || db.username !== 'imbalance_app' || db.pathname !== '/imbalance') throw new Error('A disposable loopback imbalance_app PostgreSQL test database is required');
const root = process.cwd(); const children = []; let identity, temp, closing = false;
async function free(port) { const socket = createServer(); await new Promise((resolve,reject) => { socket.once('error',reject); socket.listen(port,'127.0.0.1',resolve); }); await new Promise((resolve,reject) => socket.close(error => error ? reject(error) : resolve())); }
function start(file,args,cwd,env){ const child=spawn(process.execPath,[file,...args],{cwd,env,stdio:'inherit'}); children.push(child); child.once('error',error=>{console.error('Fixture process failed:',error.code);void shutdown(1);});child.once('exit',()=>{if(!closing){console.error('Fixture process stopped unexpectedly');void shutdown(1);}});return child; }
async function ready(url, child){for(let i=0;i<120;i++){if(child.exitCode!==null || closing)throw new Error('Fixture stopped');try{const r=await globalThis.fetch(url,{signal:globalThis.AbortSignal.timeout(1000)});if(r.ok)return;}catch{/* server is starting */}await delay(250);}throw new Error(`Fixture readiness timeout: ${url}`);}
async function shutdown(code){if(closing)return;closing=true;for(const child of children)child.kill('SIGTERM');await delay(500);for(const child of children)if(child.exitCode===null)child.kill('SIGKILL');if(identity?.server.listening)await identity.close();if(temp)await rm(temp,{recursive:true,force:true});process.exitCode=code;}
process.once('SIGTERM',()=>void shutdown(0));process.once('SIGINT',()=>void shutdown(0));
try {
  await Promise.all([free(3001),free(5173),free(3443)]);
  temp=await mkdtemp(path.join(tmpdir(),'imbalance-oidc-'));
  const key=path.join(temp,'key.pem'), cert=path.join(temp,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore',timeout:15000});
  identity=createFixtureIssuer({key:await readFile(key),cert:await readFile(cert)});await identity.start();
  const api=start(path.join(root,process.env.IMBALANCE_M02_E2E==='1'?'backend/tests/m02-e2e-server.mjs':'backend/dist/entrypoints/api.js'),['--development-only'],root,{...process.env,NODE_EXTRA_CA_CERTS:cert,DATABASE_URL:db.toString(),OIDC_ISSUER:identity.issuer,OIDC_JWKS_URL:`${identity.issuer}/jwks`,OIDC_AUDIENCE:audience,OIDC_TOKEN_TYPE:'at+jwt',HOST:'127.0.0.1',PORT:'3001'});
  await ready('http://127.0.0.1:3001/ready',api);
  const require=createRequire(path.join(root,'frontend/package.json'));
  const vite=path.join(path.dirname(require.resolve('vite/package.json')),'bin/vite.js');
  const web=start(vite,[],path.join(root,'frontend'),{...process.env,VITE_OIDC_AUTHORITY:identity.issuer,VITE_OIDC_CLIENT_ID:clientId,VITE_OIDC_AUDIENCE:audience,VITE_OIDC_RESOURCE:''});
  await ready('http://127.0.0.1:5173',web);
  console.log('Authenticated M01 acceptance environment ready (test-only local issuer).');
} catch(error){console.error(error instanceof Error?error.message:'Fixture startup failed');await shutdown(1);}
