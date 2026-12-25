import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {artifactDigest,makeManifest,verifyArtifact,validateNpmLockfile,verifyDependency} from '../src/modules/artifacts/index.js';
const source={repositoryId:12,repository:'creator/repo',commit:'1'.repeat(40),tree:'2'.repeat(40)};
const lock=Buffer.from('{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}');
const code=Buffer.from('export const handler = () => 1;');
const sh=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const manifestBase={source,lockfileDigest:sh(lock),entrypoint:'index.js',checkpointFormat:'v1',buildImageDigest:'a'.repeat(64)};
const files=[{path:'index.js',bytes:code},{path:'package-lock.json',bytes:lock}];
test('forbids path substitution, traversal, case collisions and prefix clashes',()=>{
 for(const path of ['../index.js','/index.js','foo\\bar','INDEX.js','INDEX.js/other','index.js/other','a/.git/config','a/.npmrc','a/.env.local','CON.txt','bad.'])assert.throws(()=>makeManifest(manifestBase,[...files,{path,bytes:code}]));
});
test('binds source, lockfile, bytes, entrypoint, build image and canonical ordering',()=>{
 const manifest=makeManifest(manifestBase,files);
 assert.equal(artifactDigest(manifest),artifactDigest(makeManifest(manifestBase,[...files].reverse())));
 assert.notEqual(artifactDigest(manifest),artifactDigest(makeManifest({...manifestBase,checkpointFormat:'v2'},files)));
 assert.notEqual(artifactDigest(manifest),artifactDigest(makeManifest({...manifestBase,source:{...source,commit:'3'.repeat(40)}},files)));
 const receipt={manifest,artifactDigest:artifactDigest(manifest)};
 assert.doesNotThrow(()=>verifyArtifact(receipt,files));
 assert.throws(()=>verifyArtifact(receipt,[{...files[0]!,bytes:Buffer.from('tampered')},files[1]!]));
 assert.throws(()=>verifyArtifact({...receipt,artifactDigest:'a'.repeat(64)},files));
 assert.throws(()=>makeManifest({...manifestBase,lockfileDigest:'b'.repeat(64)},files));
 assert.throws(()=>verifyArtifact(receipt,[...files,{path:'extra.js',bytes:code}]));
});
test('refuses unpinned git, remote tarballs, missing integrity and links in lockfile',()=>{
 const valid={version:'1.0.0',resolved:'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',integrity:'sha512-'+Buffer.alloc(64).toString('base64')};
 const mk=(pkg:Record<string,unknown>)=>Buffer.from(JSON.stringify({lockfileVersion:3,packages:{'':{},'node_modules/foo':pkg}}));
 assert.equal(validateNpmLockfile(mk(valid)).length,1);
 for(const patch of [{resolved:'git+https://github.com/a/b.git'},{resolved:'https://evil.test/foo.tgz'},{resolved:'https://registry.npmjs.org.evil.test/foo.tgz'},{resolved:'https://registry.npmjs.org/foo/../foo.tgz'},{integrity:''},{link:true},{version:'latest'}])assert.throws(()=>validateNpmLockfile(mk({...valid,...patch})));
});

import {packageArtifact,verifySourceTree} from '../src/modules/artifacts/index.js';
import type {GitFile,BuildBinding,GitHubSourcePort,NpmFetchPort,IsolatedBuildPort,ImmutableArtifactPort} from '../src/modules/artifacts/index.js';
const gitHash=(type:string,bytes:Uint8Array)=>createHash('sha1').update(type+' '+bytes.byteLength+'\0').update(bytes).digest('hex');
const gitFiles:GitFile[]=[...files,{path:'package.json',bytes:Buffer.from('{"name":"fixture","version":"1.0.0"}')}].sort((a,b)=>a.path<b.path?-1:1).map(f=>({...f,mode:'100644'}));
const treeBytes=Buffer.concat(gitFiles.map(f=>Buffer.concat([Buffer.from(f.mode+' '+f.path+'\0'),Buffer.from(gitHash('blob',f.bytes),'hex')])));
const tree=gitHash('tree',treeBytes);
const commitBytes=Buffer.from('tree '+tree+'\nauthor Fixture <fixture@example.test> 0 +0000\ncommitter Fixture <fixture@example.test> 0 +0000\n\nfixture\n');
const binding:BuildBinding={creatorId:'10000000-0000-4000-8000-000000000000',source:{...source,tree,commit:gitHash('commit',commitBytes)},entrypoint:'index.js',checkpointFormat:'v1',buildImageDigest:'b'.repeat(64)};
test('raw git commit and tree bind mode, filenames and exact content',()=>{
 assert.doesNotThrow(()=>verifySourceTree(binding.source,commitBytes,gitFiles));
 assert.throws(()=>verifySourceTree(binding.source,Buffer.concat([commitBytes,Buffer.from('bad')]),gitFiles));
 assert.throws(()=>verifySourceTree(binding.source,commitBytes,gitFiles.slice(1)));
 assert.throws(()=>verifySourceTree(binding.source,commitBytes,gitFiles.map(f=>({...f,mode:'100755'}))));
 assert.throws(()=>verifySourceTree(binding.source,commitBytes,gitFiles.map(f=>({...f,bytes:Buffer.concat([f.bytes,Buffer.from('bad')])}))));
});
function fixture(){
 let calls=0,authAt=3,buildReady=true,cleanupConfirmed=true,published=0,fetches=0,built=0,readTampered=false;
 let stored:Awaited<ReturnType<ImmutableArtifactPort['read']>>|undefined;
 const github:GitHubSourcePort={authorize:async()=>++calls<=authAt,fetch:async()=>{fetches++;return {commitBytes,files:gitFiles}}};
 const npm:NpmFetchPort={fetch:async()=>{throw Error('unexpected dependency')}};
 const builder:IsolatedBuildPort={ready:async()=>buildReady,build:async()=>{built++;return {imageDigest:binding.buildImageDigest,cleanupConfirmed,files}}};
 const storage:ImmutableArtifactPort={put:async(_creator,registration,bytes)=>{published++;stored={registration,files:[...bytes]}},read:async()=>{assert.ok(stored);return {registration:stored.registration,files:readTampered?[]:stored.files}}};
 return {ports:{github,npm,builder,storage},denyAfter:(n:number)=>{authAt=n},denyBuild:()=>{buildReady=false},denyCleanup:()=>{cleanupConfirmed=false},tamperRead:()=>{readTampered=true},counts:()=>({fetches,built,published})};
}
test('refuses unauthorized source, revoked authorization, unavailable attestation, uncertain cleanup and storage substitution',async()=>{
 const s=()=>AbortSignal.timeout(1000);
 for(const n of [0,1,2]){
  const f=fixture();f.denyAfter(n);
  await assert.rejects(packageArtifact(binding,f.ports,s()),/SOURCE_UNAUTHORIZED/);
  const c=f.counts();assert.equal(c.published,0);assert.equal(c.fetches,n===0?0:1);assert.equal(c.built,n===2?1:0);
 }
 const malformed=fixture();await assert.rejects(packageArtifact({...binding,entrypoint:'index.txt'},malformed.ports,s()),/INVALID_PACKAGE/);assert.deepEqual(malformed.counts(),{fetches:0,built:0,published:0});
 const unavailable=fixture();unavailable.denyBuild();await assert.rejects(packageArtifact(binding,unavailable.ports,s()),/BUILD_UNAVAILABLE/);assert.deepEqual(unavailable.counts(),{fetches:0,built:0,published:0});
 const cleanup=fixture();cleanup.denyCleanup();await assert.rejects(packageArtifact(binding,cleanup.ports,s()),/ARTIFACT_UNVERIFIED/);assert.equal(cleanup.counts().published,0);
 const tampered=fixture();tampered.tamperRead();await assert.rejects(packageArtifact(binding,tampered.ports,s()));
 const valid=fixture();const receipt=await packageArtifact(binding,valid.ports,s());assert.equal(receipt.artifactDigest,artifactDigest(receipt.manifest));assert.deepEqual(valid.counts(),{fetches:1,built:1,published:1});
});

test('dependency receipt rejects tampered bytes prior to isolated build',()=>{
 const bytes=Buffer.from('fixture package bytes');
 const spec={url:'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',integrity:'sha512-'+createHash('sha512').update(bytes).digest('base64')};
 assert.doesNotThrow(()=>verifyDependency(spec,bytes));
 assert.throws(()=>verifyDependency(spec,Buffer.from('tampered')));
});

import {InstalledGitHubReader,NpmRegistryReader} from '../src/modules/artifacts/index.js';
import type {ArtifactHttpTransport,InstallationCredentialPort} from '../src/modules/artifacts/index.js';
const fixtureToken='ghs_'+'x'.repeat(30);
function readerFixture(){
 const calls:string[]=[];
 let revoked=false,badBlob=false,badUrl=false,badTree=false,badRepo=false;
 const grants:InstallationCredentialPort={current:async(creatorId,repositoryId,repository)=>revoked?null:{creatorId,repositoryId,repository,installationId:7,installationToken:fixtureToken,expiresAt:new Date(Date.now()+60000).toISOString()}};
 const ok=(value:unknown)=>new Response(JSON.stringify(value),{status:200});
 const http:ArtifactHttpTransport=async(url,init)=>{
  calls.push(url);assert.equal(new URL(url).origin,'https://api.github.com');assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).get('Authorization'),'Bearer '+fixtureToken);
  if(badUrl)return new Response('',{status:302,headers:{Location:'https://evil.test'}});
  if(url.includes('/installation/repositories?'))return ok({total_count:1,repositories:[{id:binding.source.repositoryId,full_name:'Creator/Repo'}]});
  if(url.endsWith('/repos/creator/repo'))return ok({id:badRepo?13:12,full_name:'creator/repo'});
  if(url.includes('/git/commits/'))return ok({sha:binding.source.commit,tree:{sha:tree,url:'https://evil.test'}});
  if(url.includes('/git/trees/'))return ok({sha:tree,truncated:false,tree:gitFiles.map(f=>({path:f.path,type:'blob',mode:badTree?'120000':f.mode,size:f.bytes.byteLength,sha:gitHash('blob',f.bytes),url:'https://evil.test'}))});
  if(url.includes('/git/blobs/')){
   const f=gitFiles.find(f=>url.endsWith(gitHash('blob',f.bytes)));assert.ok(f);
   const bytes=badBlob?Buffer.from('invalid'):Buffer.from(f.bytes);
   return ok({sha:gitHash('blob',f.bytes),size:f.bytes.byteLength,encoding:'base64',content:bytes.toString('base64')});
  }
  throw Error('unexpected');
 };
 return {reader:new InstalledGitHubReader(grants,http),calls,revoked:()=>{revoked=true},badBlob:()=>{badBlob=true},badUrl:()=>{badUrl=true},badTree:()=>{badTree=true},badRepo:()=>{badRepo=true}};
}
test('fixed-host GitHub reads bind installation repository, REST commit/tree and exact blob bytes',async()=>{
 const s=()=>AbortSignal.timeout(2000),f=readerFixture();
 assert.equal(await f.reader.authorize(binding,s()),true);
 const result=await f.reader.fetch(binding,s());assert.deepEqual(result.files.map(x=>x.path),gitFiles.map(x=>x.path));assert.equal(f.calls.some(x=>x.includes('evil.test')),false);
 for(const mode of ['badBlob','badUrl','badTree','badRepo'] as const){
  const g=readerFixture();g[mode]();await assert.rejects(g.reader.fetch(binding,s()));assert.equal(g.calls.some(x=>x.includes('evil.test')),false);
 }
 const g=readerFixture();g.revoked();assert.equal(await g.reader.authorize(binding,s()),false);await assert.rejects(g.reader.fetch(binding,s()),/SOURCE_UNAUTHORIZED/);assert.equal(g.calls.length,0);
 const evil=readerFixture();await assert.rejects(evil.reader.fetch({...binding,source:{...binding.source,repository:'creator/repo?bad=1'}},s()));assert.equal(evil.calls.length,0);
});
test('npm reader forbids non-registry URI, redirect, oversized declared body, invalid hash and aborted transport',async()=>{
 const s=()=>AbortSignal.timeout(50),body=Buffer.from('fixture');
 const spec={url:'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',integrity:'sha512-'+createHash('sha512').update(body).digest('base64')};
 let calls=0;
 const reader=new NpmRegistryReader(async(url,init)=>{calls++;assert.equal(url,spec.url);assert.equal(init.redirect,'error');assert.equal(new Headers(init.headers).has('Authorization'),false);return new Response(body)});
 assert.deepEqual(await reader.fetch(spec,s()),body);
 for(const url of ['https://evil.test/foo.tgz','https://registry.npmjs.org.evil.test/foo.tgz','https://registry.npmjs.org/foo/%2e%2e/foo.tgz','https://registry.npmjs.org/foo/-/foo-1.0.0.tgz?x=1'])await assert.rejects(reader.fetch({...spec,url},s()));
 assert.equal(calls,1);
 for(const response of [new Response('',{status:302,headers:{location:'https://evil.test'}}),new Response(body,{headers:{'content-length':'33554433'}}),new Response('wrong')]){
  await assert.rejects(new NpmRegistryReader(async()=>response).fetch(spec,s()));
 }
 await assert.rejects(new NpmRegistryReader(async()=>new Promise<Response>(()=>undefined)).fetch(spec,s()),/BUILD_UNAVAILABLE/);
});
