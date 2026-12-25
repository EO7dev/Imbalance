import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { URL, URLSearchParams } from 'node:url';
import { createFixtureIssuer, clientId, audience, browserOrigin } from './oidc-fixture.mjs';

test('test-only issuer refuses activation without explicit opt-in',()=>{
  const original=process.env.IMBALANCE_E2E_TEST;delete process.env.IMBALANCE_E2E_TEST;
  try{assert.throws(()=>createFixtureIssuer({}),/Test-only issuer disabled/);}finally{if(original!==undefined)process.env.IMBALANCE_E2E_TEST=original;}
});
test('local HTTPS fixture validates code flow, signs tokens and prevents replay',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'imbalance-fixture-test-'));
  const previous=process.env.IMBALANCE_E2E_TEST;process.env.IMBALANCE_E2E_TEST='1';let fixture;
  try{
    const key=path.join(dir,'key.pem'),cert=path.join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore',timeout:15000});
    const socket=createServer();await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
    const port=socket.address().port;await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));
    const ca=await readFile(cert);fixture=createFixtureIssuer({key:await readFile(key),cert:ca,port});await fixture.start();
    const send=(route,params)=>new Promise((resolve,reject)=>{const body=params?new URLSearchParams(params).toString():undefined;const req=request(`${fixture.issuer}${route}`,{ca,method:body?'POST':'GET',headers:{Origin:browserOrigin,...(body?{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)}:{})}},res=>{let value='';res.setEncoding('utf8');res.on('data',chunk=>{value+=chunk;});res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:value}));});req.on('error',reject);req.setTimeout(5000,()=>req.destroy(new Error('Fixture request timed out')));req.end(body);});
    const verifier='a'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
    const redirect=`${browserOrigin}/auth/callback`;
    const authParams={client_id:clientId,redirect_uri:redirect,response_type:'code',scope:'openid profile',state:'fixture-state',nonce:'fixture-nonce',code_challenge:challenge,code_challenge_method:'S256'};
    const authorize=async(account='creator')=>{const login=await send(`/authorize?${new URLSearchParams(authParams)}`);assert.equal(login.status,200);assert.equal(login.headers['content-security-policy'],`default-src 'none'; form-action 'self' ${redirect}; frame-ancestors 'none'`);const id=login.body.match(/name="request_id" value="([A-Za-z0-9_-]+)"/)?.[1];assert.ok(id);const selected=await send('/authorize',{request_id:id,account});assert.equal(selected.status,303);const callback=new URL(selected.headers.location);assert.equal(callback.origin,browserOrigin);assert.equal(callback.searchParams.get('state'),'fixture-state');return callback.searchParams.get('code');};
    const exchange=(code,codeVerifier=verifier)=>send('/token',{grant_type:'authorization_code',client_id:clientId,redirect_uri:redirect,code,code_verifier:codeVerifier});
    await t.test('discovery and JWKS are served over trusted HTTPS',async()=>{const discovery=await send('/.well-known/openid-configuration');assert.equal(discovery.status,200);assert.equal(JSON.parse(discovery.body).issuer,fixture.issuer);assert.equal(discovery.headers['access-control-allow-origin'],browserOrigin);assert.equal(JSON.parse((await send('/jwks')).body).keys.length,1);});
    await t.test('unexpected redirect and missing PKCE rejected',async()=>{assert.equal((await send(`/authorize?${new URLSearchParams({...authParams,redirect_uri:'https://wrong.invalid/'})}`)).status,400);assert.equal((await send(`/authorize?${new URLSearchParams({...authParams,code_challenge:''})}`)).status,400);});
    await t.test('wrong PKCE verifier fails and consumes authorization code',async()=>{const code=await authorize();assert.equal((await exchange(code,'b'.repeat(64))).status,400);assert.equal((await exchange(code)).status,400);});
    await t.test('valid exchange produces distinct signed access and ID tokens; replay denied',async()=>{const code=await authorize();const response=await exchange(code);assert.equal(response.status,200,response.body);const tokens=JSON.parse(response.body);const jwk=JSON.parse((await send('/jwks')).body).keys[0];const unpack=token=>{const [header,payload,signature]=token.split('.');assert.ok(verify('RSA-SHA256',Buffer.from(`${header}.${payload}`),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(signature,'base64url')));return {header:JSON.parse(Buffer.from(header,'base64url')),payload:JSON.parse(Buffer.from(payload,'base64url'))};};const access=unpack(tokens.access_token),id=unpack(tokens.id_token);assert.equal(access.header.typ,'at+jwt');assert.equal(access.payload.aud,audience);assert.equal(access.payload.sub,'fixture-creator');assert.equal(id.header.typ,'JWT');assert.equal(id.payload.aud,clientId);assert.equal(id.payload.nonce,'fixture-nonce');assert.equal((await exchange(code)).status,400);const friend=JSON.parse((await exchange(await authorize('friend'))).body);assert.equal(unpack(friend.access_token).payload.sub,'fixture-friend');});
  }finally{if(fixture?.server.listening)await fixture.close();await rm(dir,{recursive:true,force:true});if(previous===undefined)delete process.env.IMBALANCE_E2E_TEST;else process.env.IMBALANCE_E2E_TEST=previous;}
});
