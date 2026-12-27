// Integration-only process restart test. Uses the built development-only entrypoint,
// a real disposable PostgreSQL database, and the local HTTPS test-only issuer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { Buffer } from 'node:buffer';
import { URL, URLSearchParams, fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixtureIssuer, audience, browserOrigin, clientId } from './oidc-fixture.mjs';
import { Organization, User, ApiError } from '@imbalance/contracts';
import { z } from 'zod';

const database=new URL(process.env.TEST_DATABASE_URL||'invalid:');
if(database.protocol!=='postgresql:'||!['127.0.0.1','localhost'].includes(database.hostname)||
 database.username!=='imbalance_app'||database.pathname!=='/imbalance'||database.search||database.hash){
 throw new Error('Restart check requires a disposable loopback imbalance database and restricted app role');
}
const callback=browserOrigin+'/auth/callback';
const apiFile=fileURLToPath(new URL('../dist/entrypoints/api.js',import.meta.url));
const uuidList=z.strictObject({items:z.array(Organization),next:z.uuid().nullable()});

async function reservePort(){
 const socket=createServer();
 await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
 const address=socket.address();
 try{assert.ok(address&&typeof address!=='string');return address.port;}
 finally{await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));}
}

// Only direct loopback HTTP(S); no redirects followed and no raw tokens logged.
function send(target,{ca,method='GET',headers={},body}={}){
 const url=new URL(target);
 if(url.hostname!=='127.0.0.1'||!['https:','http:'].includes(url.protocol))throw new Error('Unexpected non-loopback test destination');
 const transport=url.protocol==='https:'?httpsRequest:httpRequest;
 return new Promise((resolve,reject)=>{
  const req=transport(url,{method,headers:{...headers,...(body===undefined?{}:{'Content-Length':Buffer.byteLength(body)})},...(ca?{ca}:{}),
   signal:globalThis.AbortSignal.timeout(5000)},res=>{
    const chunks=[];let bytes=0;
    res.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>65536){res.destroy(new Error('Test response exceeded 64 KiB'));return;}
      chunks.push(chunk);
    });
    res.on('error',reject);
    res.on('aborted',()=>reject(new Error('Test response interrupted')));
    res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));
   });
  req.on('error',reject);
  req.end(body);
 });
}

async function tokenFor(issuer,ca,account){
 const verifier=randomBytes(32).toString('base64url'),state=randomUUID();
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 const authorize=new URL(issuer+'/authorize');
 authorize.search=new URLSearchParams({client_id:clientId,redirect_uri:callback,response_type:'code',scope:'openid profile',state,
  nonce:randomUUID(),code_challenge:challenge,code_challenge_method:'S256'}).toString();
 const login=await send(authorize,{ca});
 assert.equal(login.status,200,'Fixture authorization did not succeed');
 const requestId=login.body.match(/name="request_id" value="([A-Za-z0-9_-]+)"/)?.[1];
 assert.ok(requestId,'Missing fixture request ID');
 const post=(route,form)=>send(issuer+route,{ca,method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams(form).toString()});
 const selected=await post('/authorize',{request_id:requestId,account});
 assert.equal(selected.status,303,'Fixture account selection did not redirect');
 assert.ok(selected.headers.location,'Missing fixture redirect');
 const redirect=new URL(selected.headers.location);
 assert.equal(redirect.origin,browserOrigin);
 assert.equal(redirect.pathname,'/auth/callback');
 assert.equal(redirect.searchParams.get('state'),state);
 const code=redirect.searchParams.get('code');
 assert.ok(code,'Missing authorization code');
 const response=await post('/token',{grant_type:'authorization_code',client_id:clientId,redirect_uri:callback,code,code_verifier:verifier});
 assert.equal(response.status,200,'Fixture PKCE exchange failed');
 return z.object({access_token:z.string().min(1)}).parse(JSON.parse(response.body)).access_token;
}

function launchApi({port,issuer,certFile}){
 const child=spawn(process.execPath,[apiFile,'--development-only'],{stdio:['ignore','pipe','pipe'],env:{...process.env,
  NODE_EXTRA_CA_CERTS:certFile,NODE_TLS_REJECT_UNAUTHORIZED:'1',DATABASE_URL:database.toString(),
  OIDC_ISSUER:issuer,OIDC_JWKS_URL:issuer+'/jwks',OIDC_AUDIENCE:audience,OIDC_TOKEN_TYPE:'at+jwt',
  HOST:'127.0.0.1',PORT:String(port)}});
 const run={child,started:false,done:false,finished:null};
 let output='';
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',chunk=>{
  output=(output+chunk).slice(-4096);
  if(output.includes('Imbalance development-only API listening on port '+port))run.started=true;
 });
 // Only drain diagnostics. Don't echo subprocess logs that could contain
 // provider/database details in unrelated future changes.
 child.stderr.resume();
 run.finished=new Promise(resolve=>{
  child.once('error',()=>{run.done=true;resolve({code:null,signal:null,spawnError:true});});
  child.once('exit',(code,signal)=>{run.done=true;resolve({code,signal,spawnError:false});});
 });
 return run;
}

async function ready(run,base){
 const deadline=Date.now()+15000;
 let last='not listening';
 while(Date.now()<deadline){
  if(run.done)throw new Error('API process exited before readiness');
  if(run.started){
   try{
    const response=await send(base+'/ready');
    if(response.status===200&&JSON.parse(response.body).status==='ready')return;
    last='readiness returned '+response.status;
   }catch{last='readiness unavailable';}
  }
  await delay(100);
 }
 throw new Error('API readiness deadline exceeded: '+last);
}

async function stop(run,expectClean=true){
 if(!run)return;
 if(run.done){
  if(expectClean)throw new Error('API exited before commanded restart');
  return;
 }
 run.child.kill('SIGTERM');
 const timedOut=Symbol('timeout');
 const result=await Promise.race([run.finished,delay(5000,timedOut,{ref:false})]);
 if(result===timedOut){
  run.child.kill('SIGKILL');
  const killed=await Promise.race([run.finished,delay(3000,timedOut,{ref:false})]);
  if(killed===timedOut)throw new Error('API child did not terminate');
  throw new Error('API failed graceful shutdown deadline');
 }
 if(expectClean){assert.equal(result.spawnError,false);assert.equal(result.signal,null);assert.equal(result.code,0);}
}

async function apiRequest(base,token,path,{method='GET',body,key}={}){
 return send(base+'/api/v1'+path,{method,headers:{authorization:'Bearer '+token,accept:'application/json',
  ...(body===undefined?{}:{'content-type':'application/json'}),...(key?{'idempotency-key':key}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
}

test('real compiled development-only API restart preserves identity, scoped organization and exact idempotency',{timeout:90000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'imbalance-restart-'));
 const previous=process.env.IMBALANCE_E2E_TEST;
 process.env.IMBALANCE_E2E_TEST='1';
 let fixture,run;
 try{
  const certFile=join(dir,'cert.pem'),keyFile=join(dir,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
   '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile],{stdio:'ignore',timeout:15000});
  const port=await reservePort();
  fixture=createFixtureIssuer({key:await readFile(keyFile),cert:await readFile(certFile),port});
  await fixture.start();
  const ca=await readFile(certFile);
  const apiPort=await reservePort(),base='http://127.0.0.1:'+apiPort;
  const params={port:apiPort,issuer:fixture.issuer,certFile};
  run=launchApi(params);
  await ready(run,base);
  const beforePid=run.child.pid;
  assert.ok(beforePid);
  const token=await tokenFor(fixture.issuer,ca,'creator');
  const me=await apiRequest(base,token,'/me');
  assert.equal(me.status,200);
  const identity=User.parse(JSON.parse(me.body));
  const key=randomUUID(),name='Restart check '+randomUUID();
  const create=await apiRequest(base,token,'/organizations',{method:'POST',body:{name},key});
  assert.equal(create.status,200);
  const organization=Organization.parse(JSON.parse(create.body));
  assert.equal(organization.name,name);
  assert.equal(organization.role,'owner');

  await stop(run);
  run=undefined;
  // Independently confirm no API process is listening before launching the
  // replacement. This is not an in-process server reset or mocked storage.
  await assert.rejects(send(base+'/health'),error=>error?.code==='ECONNREFUSED');
  run=launchApi(params);
  await ready(run,base);
  assert.notEqual(run.child.pid,beforePid);

  // New real OIDC authorization flow; the API has a fresh verifier and DB pool.
  const freshToken=await tokenFor(fixture.issuer,ca,'creator');
  const after=await apiRequest(base,freshToken,'/me');
  assert.equal(after.status,200);
  assert.deepEqual(User.parse(JSON.parse(after.body)),identity);
  const persisted=await apiRequest(base,freshToken,'/organizations/'+organization.id);
  assert.equal(persisted.status,200);
  assert.deepEqual(Organization.parse(JSON.parse(persisted.body)),organization);
  const replay=await apiRequest(base,freshToken,'/organizations',{method:'POST',body:{name},key});
  assert.equal(replay.status,200);
  assert.deepEqual(Organization.parse(JSON.parse(replay.body)),organization);
  const conflict=await apiRequest(base,freshToken,'/organizations',{method:'POST',body:{name:'Conflicting '+name},key});
  assert.equal(conflict.status,409);
  assert.equal(ApiError.parse(JSON.parse(conflict.body)).error.code,'IDEMPOTENCY_CONFLICT');
  const listed=await apiRequest(base,freshToken,'/organizations');
  assert.equal(listed.status,200);
  const items=uuidList.parse(JSON.parse(listed.body)).items;
  assert.equal(items.filter(item=>item.name===name).length,1);
  assert.ok(items.some(item=>item.id===organization.id));

  // A different genuine user after restart cannot read the persisted object.
  const friend=await tokenFor(fixture.issuer,ca,'friend');
  const denied=await apiRequest(base,friend,'/organizations/'+organization.id);
  assert.equal(denied.status,404);
  assert.equal(ApiError.parse(JSON.parse(denied.body)).error.code,'NOT_FOUND');
  await stop(run);
  run=undefined;
 }finally{
  try{if(run)await stop(run,false);}
  finally{
   try{if(fixture?.server.listening){fixture.server.closeAllConnections();await fixture.close();}}
   finally{
    await rm(dir,{recursive:true,force:true});
    if(previous===undefined)delete process.env.IMBALANCE_E2E_TEST;
    else process.env.IMBALANCE_E2E_TEST=previous;
   }
  }
 }
});
