// Unit test the deployed static service-worker bytes, including denial paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {URL} from 'node:url';
/* global Response, Headers */

const frontend=new URL('../../frontend/',import.meta.url);
const source=await readFile(new URL('public/service-worker.js',frontend),'utf8');
const origin='https://workspace.example';
const sampleId='00000000-0000-4000-8000-000000000001';
const sampleId2='00000000-0000-4000-8000-000000000002';

function worker(fetcher) {
 const events=new Map();
 const calls=[];
 const context={
  self:{location:{origin},addEventListener(name,callback){events.set(name,callback)}},
  URL,
  Response,
  fetch(request,options){calls.push({request,options});return fetcher(request,options)},
 };
 Object.defineProperty(context,'caches',{get(){throw new Error('No CacheStorage is permitted')}});
 vm.runInNewContext(source, context, {filename:'service-worker.js'});
 return {
  names:[...events.keys()],
  calls,
  dispatch(url,{method='GET',mode='navigate',headers={}}={}) {
   let response;
   const request={url, method, mode, headers:new Headers(headers)};
   events.get('fetch')({request,respondWith(value){assert.equal(response,undefined);response=value}});
   return response;
  },
 };
}

test('manifest and icons are same-origin generic standalone install assets',async()=>{
 const manifest=JSON.parse(await readFile(new URL('public/manifest.webmanifest',frontend),'utf8'));
 const html=await readFile(new URL('index.html',frontend),'utf8');
 assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
 assert.equal(manifest.id,'/');assert.equal(manifest.scope,'/');assert.equal(manifest.start_url,'/');
 assert.equal(manifest.display,'standalone');assert.ok(!('shortcuts' in manifest));assert.ok(!('share_target' in manifest));
 assert.deepEqual(manifest.icons.map(i=>i.sizes),['192x192','512x512']);
 for(const icon of manifest.icons){
  assert.match(icon.src,/^\/icons\/imbalance-(?:192|512)\.png$/);assert.equal(icon.type,'image/png');
  const png=await readFile(new URL('public'+icon.src,frontend));const size=Number(icon.sizes.split('x')[0]);
  assert.equal(png.readUInt32BE(16),size);assert.equal(png.readUInt32BE(20),size);
 }
});

test('worker registers no push, sync, message or cache behavior',()=>{
 const w=worker(()=>Promise.reject(new Error('unexpected request')));
 assert.deepEqual(w.names,['fetch']);
 // Verify absence of storage, writes, or push-specific APIs, not merely that
 // a particular test request did not happen to invoke one of them.
 assert.doesNotMatch(source,/\b(?:caches|indexedDB|localStorage|sessionStorage|showNotification|PushManager|sync\.register)\s*[.(]/);
});

test('opaque workspace navigation routes fail closed to generic no-store HTML when network is unavailable',async()=>{
 const w=worker(()=>Promise.reject(new TypeError('Network unavailable')));
 for(const path of ['/','/studio','/org/'+sampleId,'/org/'+sampleId+'/employee/'+sampleId2]){
  const result=await w.dispatch(origin+path);
  assert.equal(result.status,503);assert.equal(result.headers.get('cache-control'),'no-store');
  const html=await result.text();assert.match(html,/You're offline/);assert.match(html,/until the server acknowledges it/);
  assert.ok(!html.includes(sampleId)&&!html.includes(sampleId2)&&!html.includes(origin));
  assert.doesNotMatch(html,/<script|<form|<input|https?:\/\//i);
  assert.match(result.headers.get('content-security-policy'),/default-src 'none'/);
 }
 assert.equal(w.calls.length,4);
 for(const call of w.calls)assert.equal(call.options.cache,'no-store');
});

test('HTTP errors, redirects, and valid live responses are returned unchanged, not offline successes',async()=>{
 for(const status of [200,302,401,403,404,429,500,503]){
  const original=new Response('authoritative response',{status});
  const w=worker(()=>Promise.resolve(original));
  assert.equal(await w.dispatch(origin+'/org/'+sampleId),original);
 }
});

test('API, auth callback, query-bearing, cross-origin, unknown, and non-GET requests are ignored',()=>{
 const w=worker(()=>{throw new Error('worker must not handle request')});
 const unsafe=[
  ['/api/v1/organizations/'+sampleId,{}],
  ['/auth/callback?code=private&state=private',{}],
  ['/auth/callback',{}],
  ['/org/'+sampleId+'?token=private',{}],
  ['/org/'+sampleId+'/employee/'+sampleId2+'?x=1',{}],
  ['/private/path',{}],
  ['/org/not-a-uuid',{}],
  ['/org/'+sampleId,{method:'POST'}],
  ['/org/'+sampleId,{method:'DELETE'}],
  ['/org/'+sampleId,{mode:'cors'}],
  ['/org/'+sampleId,{headers:{Authorization:'Bearer private'}}],
  ['https://other.example/',{}],
 ];
 for(const [path,init] of unsafe)assert.equal(w.dispatch(path.startsWith('https:')?path:origin+path,init),undefined);
 assert.equal(w.calls.length,0);
});
