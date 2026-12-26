import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorFault,isPublicAddress,parsePublicUrl,createSafeTransport,readPublicPage,decodeJson} from '../src/modules/managed-tools/network.js';
import type {WireRequest,WireResponse} from '../src/modules/managed-tools/network.js';

const signal=new AbortController().signal;
const denied=(reason:string)=>(err:unknown)=>err instanceof ConnectorFault&&err.reason===reason;
const response=(body:string,status=200,headers:Record<string,string>={'content-type':'text/plain'}):WireResponse=>({status,headers,body:Buffer.from(body)});
test('SSRF policy excludes private, link-local, mapped, multicast, documentation and ambiguous IPs',()=>{
 for(const ip of ['127.0.0.1','0.0.0.0','10.0.1.2','100.64.0.1','169.254.169.254','172.16.0.1','192.168.0.1','192.0.0.2','192.0.2.1','198.18.0.1','198.51.100.2','203.0.113.2','224.0.0.2','240.0.0.1','::','::1','::ffff:8.8.8.8','::ffff:127.0.0.1','fe80::1','fc00::1','ff02::1','2001:db8::1','2001::1','2002:7f00:1::','64:ff9b::7f00:1','0177.0.0.1'])assert.equal(isPublicAddress(ip),false,ip);
 for(const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111','2001:4860:4860::8888'])assert.equal(isPublicAddress(ip),true,ip);
});
test('URL authority and scheme canonicalization rejects local, credentialled, obfuscated or alternate-port requests',()=>{
 for(const url of ['http://example.org','https://localhost','https://anything.local','https://example.org:443/a','https://example.org:444/a','https://example.org@other.example.org','https://user:pass@example.org','https://127.1','https://[2606:4700::1111]','https://0x7f000001','https://example.org\\@evil.example','https://%65xample.org','https://example.org/#fragment',' https://example.org','https://example.org/?access_token=private'])assert.throws(()=>parsePublicUrl(url),denied('unsafe_destination'),url);
 assert.equal(parsePublicUrl('https://example.org/a?q=sample').href,'https://example.org/a?q=sample');
});
function harness(lookup:()=>Promise<readonly string[]>,responses:WireResponse[]){
 const called:WireRequest[]=[];
 const transport=createSafeTransport({lookup:async()=>lookup(),wire:async r=>{called.push(r);const result=responses.shift();assert.ok(result);return result;}});
 return {transport,called};
}
test('all DNS answers checked before request; pinned public address does not resolve again; no auth on web fetch',async()=>{
 const mixed=harness(async()=>['8.8.8.8','127.0.0.1'],[response('unexpected')]);
 await assert.rejects(()=>readPublicPage('https://example.org',signal,mixed.transport),denied('unsafe_destination'));assert.equal(mixed.called.length,0);
 let resolutions=0;
 const pinned=harness(async()=>{resolutions++;return ['8.8.8.8'];},[response('public source')]);
 const result=await readPublicPage('https://example.org',signal,pinned.transport);
 assert.equal(resolutions,1);assert.equal(pinned.called[0]?.address,'8.8.8.8');assert.equal(pinned.called[0]?.url.hostname,'example.org');assert.equal(pinned.called[0]?.headers.authorization,undefined);assert.equal(result.response.body.toString(),'public source');
});
test('every redirect is rechecked; block redirect with credentials, private DNS, loop and excessive hops',async()=>{
 let count=0;
 const redirected=harness(async()=>++count===1?['8.8.8.8']:['10.0.0.1'],[response('',302,{location:'https://other.example.org/secret'})]);
 await assert.rejects(()=>readPublicPage('https://example.org',signal,redirected.transport),denied('unsafe_destination'));assert.equal(redirected.called.length,1);
 const loop=harness(async()=>['8.8.8.8'],[response('',302,{location:'/a'}),response('',302,{location:'/a'})]);
 await assert.rejects(()=>readPublicPage('https://example.org',signal,loop.transport),denied('redirect_blocked')); assert.equal(loop.called.length,2);
});
test('bounded transport rejects oversized responses even from injected wire, compressed and invalid content',async()=>{
 const large=harness(async()=>['8.8.8.8'],[response('x'.repeat(131073))]);
 await assert.rejects(()=>readPublicPage('https://example.org',signal,large.transport),denied('response_too_large'));
 const gzip=harness(async()=>['8.8.8.8'],[response('not gzip',200,{'content-encoding':'gzip'})]);
 await assert.rejects(()=>readPublicPage('https://example.org',signal,gzip.transport),denied('invalid_response'));
});
test('aborted operation never dispatches and stalled DNS has bounded cancellation',async()=>{
 const controller=new AbortController(); controller.abort();
 const h=harness(async()=>['8.8.8.8'],[response('unexpected')]);
 await assert.rejects(()=>readPublicPage('https://example.org',controller.signal,h.transport),denied('timeout')); assert.equal(h.called.length,0);
 const controller2=new AbortController();
 const stalled=harness(()=>new Promise(()=>{}),[]);
 const p=readPublicPage('https://example.org',controller2.signal,stalled.transport);controller2.abort();
 await assert.rejects(p,denied('timeout'));assert.equal(stalled.called.length,0);
});

test('authorization is rechecked after DNS, refusal prevents dispatch and raw exceptions remain redacted',async()=>{
 const h=harness(async()=>['8.8.8.8'],[response('unexpected')]);
 let checks=0;
 await assert.rejects(()=>readPublicPage('https://example.org',signal,h.transport,async()=>{checks++;throw new Error('private authority details');}),denied('denied'));
 assert.equal(checks,1);assert.equal(h.called.length,0);
 const h2=harness(async()=>['8.8.8.8'],[response('',302,{location:'/again'}),response('unexpected')]);
 checks=0;
 await assert.rejects(()=>readPublicPage('https://example.org',signal,h2.transport,async()=>{if(++checks===2)throw new Error('revoked');}),denied('denied'));
 assert.equal(h2.called.length,1);
});
test('provider JSON rejects duplicate keys including escaped names, prototype keys and deep ambiguous objects',()=>{
 for(const raw of ['{"id":1,"id":2}','{"id":1,"\\u0069d":2}','{"x":{"id":1,"id":2}}','{"__proto__":{"bad":true}}','['.repeat(33)+'0'+']'.repeat(33)]){
  assert.throws(()=>decodeJson(response(raw,200,{'content-type':'application/json'})),denied('invalid_response'));
 }
 assert.deepEqual(decodeJson(response('{"left":{"id":1},"right":{"id":2},"items":[{"id":3},{"id":4}]}',200,{'content-type':'application/json'})),{left:{id:1},right:{id:2},items:[{id:3},{id:4}]});
});
