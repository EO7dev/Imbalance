import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompactSign, SignJWT, generateKeyPair, exportJWK } from 'jose';
import type { JWTPayload } from 'jose';
import { createVerifier, tokenVerifier } from '../src/modules/identity/auth.js';
import { Fault } from '../src/http/errors.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

const config = {
  issuer:'https://identity.example.invalid/',
  jwksUrl:'https://identity.example.invalid/jwks',
  audience:'https://api.example.invalid',
  tokenType:'at+jwt'
};
const now = Math.floor(Date.now()/1000);
const claims:JWTPayload = {iss:config.issuer,aud:config.audience,sub:'creator',iat:now,exp:now+300};
const key = await generateKeyPair('RS256',{extractable:true});
const anotherKey = await generateKeyPair('RS256');
const verify = tokenVerifier(config,async()=>key.publicKey);
const sign = (extra:Record<string,unknown>={},type='at+jwt',privateKey=key.privateKey,kid='valid') =>
  new CompactSign(Buffer.from(JSON.stringify({...claims,...extra}))).setProtectedHeader({alg:'RS256',typ:type,kid}).sign(privateKey);
const invalid = (error:unknown) => error instanceof Fault && error.code==='UNAUTHENTICATED' && error.message==='UNAUTHENTICATED';
const unavailable = (error:unknown) => error instanceof Fault && error.code==='UNAVAILABLE' && error.message==='UNAVAILABLE';

test('authorization rejects missing, malformed, oversized and ambiguous credentials',async()=>{
  const token=await sign();
  for(const header of [undefined,'','Bearer','Bearer ','Bearer fake.jwt','Basic '+token,'Bearer  '+token,
    'Bearer '+token+', Bearer '+token,'Bearer '+token+'\n','Bearer '+('a'.repeat(16384)),token]){
    await assert.rejects(verify(header),invalid);
  }
});

test('signed credentials cannot substitute issuer, audience, token type, algorithm or subject',async()=>{
  for(const token of [
    await sign({iss:'https://wrong.example.invalid/'}),
    await sign({aud:'another-api'}),await sign({aud:['another-api']}),
    await sign({},'JWT'),
    await sign({},'at+jwt',anotherKey.privateKey),
    await new SignJWT(claims).setProtectedHeader({alg:'HS256',typ:'at+jwt'}).sign(crypto.getRandomValues(new Uint8Array(32))),
  ]) await assert.rejects(verify('Bearer '+token),invalid);
  const token=await sign();
  const [header,,signature]=token.split('.');
  const substitution=Buffer.from(JSON.stringify({...claims,sub:'friend'})).toString('base64url');
  await assert.rejects(verify('Bearer '+[header,substitution,signature].join('.')),invalid);
});

test('signed invalid subjects, including a lone surrogate that may collapse in UTF-8, are rejected',async()=>{
  for(const sub of ['', ' ', 'a'.repeat(256), 'a\u0000b', 'a\u200Db','\uD800',undefined,42]){
    const token=await sign({sub});
    await assert.rejects(verify('Bearer '+token),invalid,JSON.stringify(sub));
  }
});

test('signed invalid temporal claims and nonfinite NumericDates fail closed',async()=>{
  for(const extra of [
    {exp:now-30},{nbf:now+30},{iat:now+30},{exp:now+1,iat:now+2},{exp:now+10,nbf:now+20},
    {iat:undefined},{exp:undefined},{iat:'1700000000'},{exp:'1700000000'}
  ]){
    await assert.rejects(verify('Bearer '+await sign(extra)),invalid,JSON.stringify(extra));
  }
  // JSON permits numeric exponents exceeding JS's maximum finite number.
  // CompactSign deliberately avoids SignJWT's serializer validation here.
  for(const numeric of ['iat','exp','nbf']){
    const raw=JSON.stringify({...claims,[numeric]:'overflow'}).replace('"overflow"','1e309');
    const token=await new CompactSign(Buffer.from(raw)).setProtectedHeader({alg:'RS256',typ:'at+jwt'}).sign(key.privateKey);
    await assert.rejects(verify('Bearer '+token),invalid,numeric);
  }
});

test('malformed signed audience array is rejected even if one entry matches',async()=>{
  const raw=JSON.stringify({...claims,aud:[config.audience,{}]});
  const token=await new CompactSign(Buffer.from(raw)).setProtectedHeader({alg:'RS256',typ:'at+jwt'}).sign(key.privateKey);
  await assert.rejects(verify('Bearer '+token),invalid);
});

test('invalid issuer, JWKS and API identity configuration is refused before contacting provider',()=>{
  for(const extra of [
    {issuer:'http://identity.example.invalid/'},{issuer:'https://user:password@identity.example.invalid/'},
    {issuer:'https://identity.example.invalid/#fragment'},{issuer:'https://identity.example.invalid/?query=x'},
    {issuer:' https://identity.example.invalid/'},{issuer:'https://identity.example.invalid/'+('x'.repeat(2048))},
    {jwksUrl:'http://identity.example.invalid/jwks'},{jwksUrl:'https://identity.example.invalid/jwks#fragment'},
    {jwksUrl:'https://u:p@identity.example.invalid/jwks'},{audience:''},{audience:' '},{tokenType:' '}
  ]) assert.throws(()=>createVerifier({...config,...extra}),/Invalid OIDC configuration/,JSON.stringify(extra));
});

test('verified subjects remain distinct and only signed issuer/subject determines principal',async()=>{
  const token=await sign({sub:'friend',scope:'admin',organizationId:'untrusted-supplied-org',role:'owner'});
  assert.deepEqual(await verify('Bearer '+token),{issuer:config.issuer,subject:'friend'});
  assert.deepEqual(await verify('Bearer '+await sign()),{issuer:config.issuer,subject:'creator'});
  assert.deepEqual(await verify('Bearer '+await sign({aud:[config.audience,'another-audience']})),{issuer:config.issuer,subject:'creator'});
  const mutable={...config};const captured=tokenVerifier(mutable,async()=>key.publicKey);
  mutable.issuer='https://wrong.example.invalid/';mutable.audience='wrong';
  assert.deepEqual(await captured('Bearer '+await sign()),{issuer:config.issuer,subject:'creator'});
});

test('production factory uses real HTTPS JWKS: bounded, fail-closed provider outages, cached key and unknown-key refusal',{timeout:18000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'imbalance-auth-'));
  const originalCAs=getCACertificates('default');
  let server:ReturnType<typeof createServer>|undefined;
  try{
    const certFile=join(directory,'certificate.pem'),keyFile=join(directory,'key.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
      '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile],{timeout:15000,stdio:'ignore'});
    const cert=await readFile(certFile); setDefaultCACertificates([...originalCAs,cert]);
    const jwk={...await exportJWK(key.publicKey),kid:'valid',alg:'RS256',use:'sig'};
    let mode:'good'|'failure'|'invalid'|'invalid-shape'|'oversized'|'redirect'|'stall'='good';
    let hits=0;
    server=createServer({key:await readFile(keyFile),cert},(_req,res)=>{
      hits++;
      if(mode==='stall')return;
      if(mode==='failure'){res.writeHead(503).end();return;}
      if(mode==='redirect'){res.writeHead(302,{location:'/alternate'}).end();return;}
      res.setHeader('Content-Type','application/json');
      if(mode==='invalid'){res.end('not json');return;}
      if(mode==='invalid-shape'){res.end('{"keys":"bad"}');return;}
      if(mode==='oversized'){
        res.write(JSON.stringify({keys:[jwk],padding:'x'.repeat(70*1024)}));
        res.end();
        return;
      }
      res.end(JSON.stringify({keys:[jwk]}));
    });
    await new Promise<void>((resolve,reject)=>{const s=server;if(!s)return reject(new Error('Missing server'));s.once('error',reject);s.listen(0,'127.0.0.1',resolve)});
    const address=server.address(); assert.ok(address && typeof address !=='string');
    const issuer='https://127.0.0.1:'+address.port;
    const cfg={...config,issuer,jwksUrl:issuer+'/jwks'};
    const token=await sign({iss:issuer});
    const valid=createVerifier(cfg);
    assert.deepEqual(await valid('Bearer '+token),{issuer,subject:'creator'});
    const baseline=hits;
    mode='failure';
    // Existing documented JWKS key caching permits a known verified key during provider downtime.
    assert.deepEqual(await valid('Bearer '+token),{issuer,subject:'creator'});
    assert.equal(hits,baseline);
    await assert.rejects(valid('Bearer '+await sign({iss:issuer},'at+jwt',anotherKey.privateKey,'unknown')),invalid);
    for(const next of ['failure','invalid','invalid-shape','redirect','oversized','stall'] as const){
      mode=next;
      const attempts=hits;
      await assert.rejects(createVerifier(cfg)('Bearer '+token),unavailable,next);
      assert.equal(hits,attempts+1,next);
    }
    // Only virtualize Date, not socket I/O. Once the five-minute key cache
    // expires, an otherwise valid signed credential must not use its stale key.
    const longLived=await sign({iss:issuer,exp:now+1200});
    mode='failure';
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    try{
      t.mock.timers.setTime(Date.now()+301000);
      const attempts=hits;
      await assert.rejects(valid('Bearer '+longLived),unavailable);
      assert.equal(hits,attempts+1);
    }finally{t.mock.timers.reset();}
  }finally{
    if(server?.listening){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server?.close(error=>error?reject(error):resolve()));}
    setDefaultCACertificates(originalCAs);
    await rm(directory,{recursive:true,force:true});
  }
});
