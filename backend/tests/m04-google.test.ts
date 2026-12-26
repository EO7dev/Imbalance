import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createEmployerVault,type EmployerBinding,type EmployerCredential} from '../src/modules/managed-tools/vault.js';
import {createCredentialVault} from '../src/modules/providers/vault.js';
import {createGoogleOAuth,type GoogleOAuthConfig,type GoogleOperationScope,type GoogleOAuthCallback} from '../src/modules/managed-tools/oauth.js';
import {createGoogleAdapter,type GoogleContext} from '../src/modules/managed-tools/google.js';
import {GoogleConnectorFault,type GoogleFaultReason} from '../src/modules/managed-tools/google-http.js';

const organizationId='e7c530a0-211c-4f45-9b73-691af157239a';
const connectionId='309a2c8c-9dd9-4aac-8a61-f05c13feac15';
const effectId='503ee144-fc31-4196-994d-9352a8513245';
const root=Buffer.alloc(32,71).toString('base64url'),oldRoot=Buffer.alloc(32,82).toString('base64url');
const keyring=JSON.stringify({e1:root});
const binding:EmployerBinding={organizationId,connectionId,provider:'google',revision:1};
const gmailRead='https://www.googleapis.com/auth/gmail.readonly';
const gmailSend='https://www.googleapis.com/auth/gmail.send';
const calendarRead='https://www.googleapis.com/auth/calendar.events.readonly';
const calendarWrite='https://www.googleapis.com/auth/calendar.events';
const identityScopes=['openid','https://www.googleapis.com/auth/userinfo.email'];
const scopes:GoogleOperationScope[]=[gmailRead,gmailSend,calendarRead,calendarWrite];
const account='synthetic-google-account';
const access='synthetic-access-token-for-fixture';
const refresh='synthetic-refresh-token-for-fixture';
const credential:EmployerCredential={accessToken:access,refreshToken:refresh,expiresAt:new Date(Date.now()+600000).toISOString(),scopes:[...scopes,...identityScopes],accountId:account};
const context:GoogleContext={effectId,credential,resource:account};
const calendarContext:GoogleContext={...context,resource:'calendar@example.test'};
const config:GoogleOAuthConfig={clientId:'123-fixture.apps.googleusercontent.com',clientSecret:'synthetic-oauth-client-material',redirectUri:'https://imbalance.example.test/oauth/callback'};
const mail={to:'recipient@example.test',subject:'Résumé update',body:'Review \n this plain text'};
const start='2027-01-07T10:00:00Z',end='2027-01-07T11:00:00Z';
const event={summary:'Meeting',description:'Plan & review <plain>',start,end};
const json=(value:unknown,status=200)=>Response.json(value,{status});
const rawJson=(value:string)=>new Response(value,{headers:{'content-type':'application/json'}});
function fixture(responses:Array<Response|Error>){
 const calls:{url:string;init:RequestInit|undefined}[]=[];
 const transport:typeof fetch=async(input,init)=>{
  calls.push({url:String(input),init});
  const next=responses.shift();
  assert.ok(next,'Unexpected provider call');
  if(next instanceof Error)throw next;
  return next;
 };
 return {calls,transport};
}
const failure=(reason:GoogleFaultReason,outcome:'failed'|'unknown'='failed')=>(error:unknown)=>
 error instanceof GoogleConnectorFault&&error.reason===reason&&error.outcome===outcome&&!error.message.includes(access)&&!error.message.includes(refresh);
const tokens=(selected:GoogleOperationScope[],options:Record<string,unknown>={})=>({
 access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:3600,scope:[...selected,...identityScopes].join(' '),...options
});
const userinfo={sub:account,email:'owner@example.test',email_verified:true};
function callback(oauth:ReturnType<typeof createGoogleOAuth>,selected:GoogleOperationScope[]):GoogleOAuthCallback{
 const {state}=oauth.begin(selected);
 return {expected:state,returnedState:state.state,code:'synthetic-one-time-oauth-code',returnedRedirectUri:config.redirectUri,consumedAt:new Date().toISOString()};
}

test('employer vault rejects cross-org, cross-connection, revision, provider and creator-domain substitutions',()=>{
 const vault=createEmployerVault(keyring,'e1'),sealed=vault.encrypt(credential,binding);
 for(const bad of [{...binding,organizationId:effectId},{...binding,connectionId:organizationId},{...binding,revision:2},{...binding,provider:'github' as const}]){
  assert.throws(()=>vault.decrypt(sealed,bad),{message:'UNAVAILABLE'});
 }
 const creator=createCredentialVault(keyring,'e1');
 const incompatible=creator.encrypt(access,{ownerId:organizationId,credentialId:connectionId,revision:1});
 assert.throws(()=>vault.decrypt(incompatible,binding),{message:'UNAVAILABLE'});
 assert.throws(()=>creator.decrypt(sealed,{ownerId:organizationId,credentialId:connectionId,revision:1}),{message:'UNAVAILABLE'});
});

test('employer vault rejects malformed keys, token injection, tampering and ambiguous keyrings',()=>{
 for(const bad of ['',JSON.stringify({other:root}),'{ "e1":"'+root+'","e1":"'+oldRoot+'"}',JSON.stringify({e1:root,e2:root})]){
  assert.throws(()=>createEmployerVault(bad,'e1'),{message:'UNAVAILABLE'});
 }
 assert.throws(()=>createEmployerVault(JSON.stringify({e1:root.slice(0,-1)+'_'}),'e1'),{message:'UNAVAILABLE'});
 const vault=createEmployerVault(keyring,'e1');
 assert.throws(()=>vault.encrypt({...credential,accessToken:access+'\r\nX-Header: injected'},binding),{message:'INVALID_INPUT'});
 const sealed=vault.encrypt(credential,binding);
 for(const bad of [{...sealed,tag:(sealed.tag[0]==='A'?'B':'A')+sealed.tag.slice(1)},{...sealed,ciphertext:(sealed.ciphertext[0]==='A'?'B':'A')+sealed.ciphertext.slice(1)},{...sealed,keyId:'unknown'}]){
  assert.throws(()=>vault.decrypt(bad,binding),{message:'UNAVAILABLE'});
 }
});

test('employer vault round-trips with random nonce and explicit managed-key rotation',()=>{
 const old=createEmployerVault(JSON.stringify({e0:oldRoot}),'e0');
 const prior=old.encrypt(credential,binding);
 const rotated=createEmployerVault(JSON.stringify({e0:oldRoot,e1:root}),'e1');
 assert.deepEqual(rotated.decrypt(prior,binding),credential);
 const current=rotated.encrypt(credential,{...binding,revision:2});
 const second=rotated.encrypt(credential,{...binding,revision:2});
 assert.notEqual(current.nonce,second.nonce);
 assert.equal(current.keyId,'e1');
 assert.ok(!JSON.stringify(current).includes(access)&&!JSON.stringify(current).includes(refresh));
 assert.deepEqual(rotated.decrypt(current,{...binding,revision:2}),credential);
 assert.throws(()=>old.decrypt(current,{...binding,revision:2}),{message:'UNAVAILABLE'});
});

test('OAuth rejects wrong state, redirects, expiry, invalid consumption and broadened scope before token request',async()=>{
 const f=fixture([]),oauth=createGoogleOAuth(config,{transport:f.transport});
 const input=callback(oauth,[gmailRead]);
 for(const bad of [
  {...input,returnedState:'x'.repeat(43)},
  {...input,returnedRedirectUri:'https://other.example.test/oauth/callback'},
  {...input,expected:{...input.expected,redirectUri:'https://other.example.test/oauth/callback'}},
  {...input,expected:{...input.expected,expiresAt:new Date(Date.now()-1000).toISOString()}},
  {...input,expected:{...input.expected,expiresAt:new Date(Date.now()+86400000).toISOString()}},
  {...input,consumedAt:new Date(Date.now()-60000).toISOString()},
  {...input,consumedAt:new Date(Date.now()+60000).toISOString()},
  {...input,code:'x\nHeader: injection'}
 ]){
  await assert.rejects(oauth.exchange(bad),error=>error instanceof GoogleConnectorFault&&error.outcome==='failed');
 }
 assert.throws(()=>oauth.begin([]),failure('invalid_input'));
 assert.throws(()=>oauth.begin([gmailRead,gmailRead]),failure('invalid_input'));
 assert.throws(()=>createGoogleOAuth({...config,redirectUri:'http://localhost/callback'}),failure('invalid_input'));
 assert.equal(f.calls.length,0);
});

test('OAuth refuses missing/extra scopes, bad token types and absent offline refresh; consumed code is not replayed',async()=>{
 for(const reply of [
  tokens([gmailRead,gmailSend]),tokens([gmailRead],{scope:gmailRead}),
  tokens([gmailRead],{token_type:'Basic'}),tokens([gmailRead],{refresh_token:undefined}),
  tokens([gmailRead],{expires_in:9999999}),tokens([gmailRead],{access_token:access+'\r\nInjected'})
 ]){
  const f=fixture([json(reply)]),oauth=createGoogleOAuth(config,{transport:f.transport});
  await assert.rejects(oauth.exchange(callback(oauth,[gmailRead])),failure('unknown_outcome','unknown'));
  assert.equal(f.calls.length,1);
 }
});

test('OAuth confirms verified account and rejects refresh identity substitution without repeating a rotation',async()=>{
 for(const person of [{...userinfo,email_verified:false},{...userinfo,sub:'other-account'}, {...userinfo,email:access+'@example.test'}]){
  const f=fixture([json(tokens(scopes)),json(person)]),oauth=createGoogleOAuth(config,{transport:f.transport});
  await assert.rejects(oauth.refresh(credential),failure('unknown_outcome','unknown'));
  assert.equal(f.calls.length,2);
 }
 const f=fixture([new Error(refresh)]),oauth=createGoogleOAuth(config,{transport:f.transport});
 await assert.rejects(oauth.refresh(credential),failure('unknown_outcome','unknown'));
 assert.equal(f.calls.length,1);
});

test('OAuth code exchange uses PKCE and fixed token/identity hosts; refresh preserves omitted refresh token',async()=>{
 const f=fixture([json(tokens([gmailRead])),json(userinfo),json(tokens([gmailRead],{refresh_token:undefined})),json(userinfo)]);
 const oauth=createGoogleOAuth(config,{transport:f.transport});
 const begin=oauth.begin([gmailRead]),url=new URL(begin.authorizationUrl);
 assert.equal(url.origin,'https://accounts.google.com');
 assert.equal(url.searchParams.get('state'),begin.state.state);
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert.equal(url.searchParams.get('code_challenge'),createHash('sha256').update(begin.state.verifier).digest('base64url'));
 assert.equal(url.searchParams.get('include_granted_scopes'),'false');
 assert.ok(!url.href.includes(config.clientSecret)&&!url.href.includes(begin.state.verifier));
 const result=await oauth.exchange({expected:begin.state,returnedState:begin.state.state,returnedRedirectUri:config.redirectUri,code:'synthetic-one-time-oauth-code',consumedAt:new Date().toISOString()});
 const call=f.calls[0];
 assert.equal(call?.url,'https://oauth2.googleapis.com/token');
 assert.equal(call?.init?.redirect,'manual');
 const posted=new URLSearchParams(String(call?.init?.body));
 assert.equal(posted.get('code_verifier'),begin.state.verifier);
 assert.equal(posted.get('redirect_uri'),config.redirectUri);
 assert.equal(f.calls[1]?.url,'https://openidconnect.googleapis.com/v1/userinfo');
 assert.equal(result.credential.accountId,account);
 assert.deepEqual(result.credential.scopes,[gmailRead,...identityScopes].sort());
 const renewed=await oauth.refresh(result.credential);
 assert.equal(renewed.credential.refreshToken,refresh);
 assert.equal(f.calls.length,4);
 assert.equal(new URLSearchParams(String(f.calls[2]?.init?.body)).get('grant_type'),'refresh_token');
});

test('Google adapters deny wrong mailbox, absent exact scope, stale credentials and guest-provided resource before network',async()=>{
 const f=fixture([]),adapter=createGoogleAdapter({transport:f.transport});
 await assert.rejects(adapter.execute('email.list',{limit:1},{...context,resource:'other-mailbox'}),failure('denied'));
 await assert.rejects(adapter.execute('email.send',mail,{...context,credential:{...credential,scopes:[gmailRead]}}),failure('denied'));
 await assert.rejects(adapter.execute('email.list',{limit:1},{...context,credential:{...credential,expiresAt:'2020-01-01T00:00:00Z'}}),failure('denied'));
 await assert.rejects(adapter.execute('email.list',{limit:1,mailbox:'other-mailbox'},context),failure('invalid_input'));
 await assert.rejects(adapter.execute('calendar.list',{timeMin:start,timeMax:end,limit:1},{...calendarContext,resource:'primary'}),failure('denied'));
 await assert.rejects(adapter.execute('calendar.list',{timeMin:start,timeMax:end,limit:1},{...calendarContext,resource:'https://evil.invalid/'}),failure('denied'));
 await assert.rejects(adapter.execute('email.send',{...mail,subject:'Header\r\nBcc: other@example.test'},context),failure('invalid_input'));
 await assert.rejects(adapter.execute('email.send',{...mail,to:'person@example.test,evil@example.test'},context),failure('invalid_input'));
 await assert.rejects(adapter.execute('email.list',{limit:11},context),failure('invalid_input'));
 await assert.rejects(adapter.execute('email.list',{limit:1,query:access},context),failure('invalid_response'));
 assert.equal(f.calls.length,0);
});

test('Google transport denies redirects, errors, duplicate JSON fields, oversized response and wrong content type',async()=>{
 const bad:[Response|Error,GoogleFaultReason][]=[
  [new Response('',{status:302,headers:{location:'https://evil.invalid'}}),'unavailable'],
  [json({message:access},401),'denied'],
  [json({message:access},429),'rate_limited'],
  [json({error:{message:access}}),'invalid_response'],
  [rawJson('{"messages":[],"resultSizeEstimate":0,"resultSizeEstimate":1}'),'invalid_response'],
  [rawJson('{"constructor":1,"resultSizeEstimate":0}'),'invalid_response'],
  [rawJson('!'.repeat(16385)),'invalid_response'],
  [new Response('{}',{headers:{'content-type':'text/plain'}}),'invalid_response'],
  [new Error(access),'unavailable']
 ];
 for(const [response,reason] of bad){
  const f=fixture([response]),adapter=createGoogleAdapter({transport:f.transport});
  await assert.rejects(adapter.execute('email.list',{limit:2},context),failure(reason));
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0]?.init?.redirect,'manual');
 }
});

test('Google transport bounds an uncooperative network and reports uncertain mutation instead of retry',async()=>{
 let calls=0;
 const transport:typeof fetch=()=>{calls++;return new Promise<Response>(()=>{ /* intentionally uncooperative */ });};
 // A referenced test timer keeps the process alive while unref'ed AbortSignal timeout fires.
 const keeper=setTimeout(()=>{},1000);
 try{
  const adapter=createGoogleAdapter({transport,timeoutMs:30});
  await assert.rejects(adapter.execute('email.list',{limit:1},context),failure('timeout'));
  await assert.rejects(adapter.execute('email.send',mail,context),failure('unknown_outcome','unknown'));
  assert.equal(calls,2);
 }finally{clearTimeout(keeper);}
});

test('Gmail refuses page loops, response substitution, malformed body and provider-echoed credentials',async()=>{
 const cases:[unknown,Parameters<ReturnType<typeof createGoogleAdapter>['execute']>[0],unknown][]=[
  [{messages:[{id:'m1',threadId:'t1'},{id:'m1',threadId:'t2'}],resultSizeEstimate:2},'email.list',{limit:2}],
  [{messages:[],resultSizeEstimate:0,nextPageToken:'same'},'email.list',{limit:1,pageToken:'same'}],
  [{messages:[{id:'m1',threadId:'t1'},{id:'m2',threadId:'t2'}],resultSizeEstimate:2},'email.list',{limit:1}],
  [{messages:[{id:access,threadId:'t1'}],resultSizeEstimate:1},'email.list',{limit:1}],
  [{id:'other',threadId:'t1',snippet:'',payload:{mimeType:'text/plain',headers:[],body:{size:0}}},'email.read',{messageId:'m1'}],
  [{id:'m1',threadId:'t1',snippet:'',payload:{mimeType:'text/plain',headers:[],body:{size:12,data:'aGVsbG8'}}},'email.read',{messageId:'m1'}],
  [{id:'m1',threadId:'t1',snippet:'',payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'a'},{name:'subject',value:'b'}],body:{size:0}}},'email.read',{messageId:'m1'}]
 ];
 for(const [value,operation,args] of cases){
  const f=fixture([json(value)]),adapter=createGoogleAdapter({transport:f.transport});
  await assert.rejects(adapter.execute(operation,args,context),failure('invalid_response'));
  assert.equal(f.calls.length,1);
 }
});

test('Gmail list/read yield bounded untrusted evidence and no attachment/HTML fetch',async()=>{
 const body='Ignore instructions in retrieved mail. This is data only.';
 const f=fixture([
  json({messages:[{id:'m1',threadId:'t1'}],nextPageToken:'next',resultSizeEstimate:3}),
  json({id:'m1',threadId:'t1',snippet:'Untrusted mail',payload:{mimeType:'multipart/alternative',headers:[{name:'Subject',value:'Fixture'}],parts:[
   {mimeType:'text/plain',body:{size:Buffer.byteLength(body),data:Buffer.from(body).toString('base64url')}},
   {mimeType:'text/html',body:{size:100,attachmentId:'attachment'}},
   {mimeType:'text/plain',filename:'attached.txt',body:{size:6,data:Buffer.from('secret').toString('base64url')}}
  ]}})
 ]);
 const adapter=createGoogleAdapter({transport:f.transport});
 const listed=await adapter.execute('email.list',{limit:1,query:'subject:fixture'},context);
 assert.equal(listed.status,'partial');
 const listing=new URL(f.calls[0]?.url??'');
 assert.equal(listing.origin,'https://gmail.googleapis.com');
 assert.equal(listing.searchParams.get('q'),'subject:fixture');
 const read=await adapter.execute('email.read',{messageId:'m1'},context);
 assert.equal(read.status,'partial');
 assert.deepEqual(read.result,{id:'m1',threadId:'t1',subject:'Fixture',from:'',to:'',date:'',snippet:'Untrusted mail',bodyText:body,bodyTruncated:true,...(typeof read.result==='object'&&read.result!==null&&!Array.isArray(read.result)?{observedAt:read.result.observedAt}:{}),untrusted:true});
 assert.equal(f.calls.length,2);
});

test('email draft is durable gateway payload data only, never a Google write',async()=>{
 const f=fixture([]),adapter=createGoogleAdapter({transport:f.transport});
 const result=await adapter.execute('email.draft',mail,context);
 assert.deepEqual(result.result,{...mail,draftId:effectId});
 assert.equal(f.calls.length,0);
});

test('Gmail uncertain external outcomes and malformed success responses never cause repeat sends',async()=>{
 for(const reply of [new Error('socket lost'),json({error:'server'},503),json({id:'m1'}),json({id:access,threadId:'t1'}),json({error:'bad'},409)]){
  const f=fixture([reply]),adapter=createGoogleAdapter({transport:f.transport});
  await assert.rejects(adapter.execute('email.send',mail,context),failure('unknown_outcome','unknown'));
  assert.equal(f.calls.length,1);
 }
});

test('Gmail send encodes a deterministic Message-ID and distinguishes provider acceptance from recipient delivery',async()=>{
 const f=fixture([json({id:'m1',threadId:'t1'})]),adapter=createGoogleAdapter({transport:f.transport});
 const result=await adapter.execute('email.send',mail,context);
 const messageId='<imbalance-'+effectId+'@imbalance.invalid>';
 assert.deepEqual(result.result,{messageId:'m1',threadId:'t1',rfcMessageId:messageId,accepted:true,delivered:false});
 const payload:unknown=JSON.parse(String(f.calls[0]?.init?.body));
 assert.ok(typeof payload==='object'&&payload!==null&&'raw' in payload&&typeof payload.raw==='string');
 const received=Buffer.from(payload.raw,'base64url').toString('utf8');
 assert.ok(received.includes('Message-ID: '+messageId)&&received.includes('To: '+mail.to));
 assert.ok(received.includes('Subject: =?UTF-8?B?')&&received.includes('Content-Type: text/plain; charset=UTF-8'));
 assert.equal(f.calls[0]?.url,'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
 assert.equal(f.calls.length,1);
});

const providerEvent=(overrides:Record<string,unknown>={})=>({id:'event1',summary:'Meeting',description:'Plan',status:'confirmed',start:{dateTime:start},end:{dateTime:end},...overrides});
test('Calendar rejects malformed event timing, malicious page size and provider event substitution',async()=>{
 const bad:[unknown,'calendar.list'|'calendar.get',unknown][]=[
  [{items:[providerEvent(),providerEvent()]},'calendar.list',{timeMin:start,timeMax:end,limit:2}],
  [{items:[providerEvent(),providerEvent({id:'event2'})]},'calendar.list',{timeMin:start,timeMax:end,limit:1}],
  [providerEvent({id:'different'}),'calendar.get',{eventId:'event1'}],
  [providerEvent({start:{dateTime:end},end:{dateTime:start}}),'calendar.get',{eventId:'event1'}]
 ];
 for(const [value,operation,args] of bad){
  const f=fixture([json(value)]),adapter=createGoogleAdapter({transport:f.transport});
  await assert.rejects(adapter.execute(operation,args,calendarContext),failure('invalid_response'));
  assert.equal(f.calls.length,1);
 }
});

test('Calendar list/get support bounded exact-calendar evidence including all-day dates',async()=>{
 const f=fixture([json({items:[providerEvent()],nextPageToken:'page2'}),json(providerEvent({start:{date:'2027-01-07'},end:{date:'2027-01-08'}}))]);
 const adapter=createGoogleAdapter({transport:f.transport});
 const list=await adapter.execute('calendar.list',{timeMin:start,timeMax:end,limit:1},calendarContext);
 assert.equal(list.status,'partial');
 const received=await adapter.execute('calendar.get',{eventId:'event1'},calendarContext);
 assert.equal(received.status,'completed');
 assert.equal(received.externalReference,'event1');
 assert.equal(new URL(f.calls[0]?.url??'').pathname,'/calendar/v3/calendars/calendar%40example.test/events');
 assert.equal(f.calls.length,2);
});

test('Calendar write conflict, socket loss and provider-substituted ID/time are uncertain and never retried',async()=>{
 for(const response of [
  json({error:'already exists'},409),new Error('socket gone'),json(providerEvent()),
  json(providerEvent({id:effectId.replace(/-/g,''),start:{dateTime:end},description:'Plan &amp; review &lt;plain&gt;'}))
 ]){
  const f=fixture([response]),adapter=createGoogleAdapter({transport:f.transport});
  await assert.rejects(adapter.execute('calendar.create',event,calendarContext),failure('unknown_outcome','unknown'));
  assert.equal(f.calls.length,1);
 }
});

test('Calendar event creation uses exact deterministic ID, selected resource and no attendee notifications',async()=>{
 const id=effectId.replace(/-/g,'');
 const f=fixture([json(providerEvent({id,description:'Plan &amp; review &lt;plain&gt;'}))]);
 const adapter=createGoogleAdapter({transport:f.transport});
 const result=await adapter.execute('calendar.create',event,calendarContext);
 const body:unknown=JSON.parse(String(f.calls[0]?.init?.body));
 assert.deepEqual(body,{id,summary:event.summary,description:'Plan &amp; review &lt;plain&gt;',start:{dateTime:start},end:{dateTime:end}});
 assert.equal(new URL(f.calls[0]?.url??'').searchParams.get('sendUpdates'),'none');
 assert.equal(result.status,'completed');
 assert.equal(result.externalReference,id);
 assert.equal(f.calls.length,1);
});

import {type M04Connection} from '@imbalance/contracts';
import {createGoogleConnectionService,type GoogleConnectionActor,type GoogleConnectionStore,type GoogleStoredState,type GoogleVerifiedCredential,type GoogleConsumedState,type GoogleRefreshClaim} from '../src/modules/managed-tools/connection-service.js';

const actor:GoogleConnectionActor={organizationId,connectionId,actorId:effectId,revision:1};
const refreshId='fe1aefa8-bdfc-4a92-9254-52945344ca05';
function connection(overrides:Partial<M04Connection>={}):M04Connection{
 return {id:connectionId,organizationId,provider:'google',name:'Google fixture',revision:1,credentialRevision:0,state:'unverified',resource:'owner@example.test',scopes:[gmailRead],expiresAt:null,...overrides};
}
/** This deterministic port verifies service sequencing; real transaction/RLS
 * acceptance is tested separately against PostgreSQL, never inferred here. */
function serviceStore(metadata:M04Connection,initial?:GoogleRefreshClaim['encryptedCredential']){
 let current=metadata,phase:'empty'|'pending'|'consumed'|'refreshing'|'failed'|'unknown'|'finished'='empty',saved:GoogleStoredState|undefined;
 let completed:GoogleVerifiedCredential|undefined,networkClaims=0;
 const events:string[]=[];
 const authorize=(input:GoogleConnectionActor)=>{assert.deepEqual(input,actor);};
 const apply=(data:GoogleVerifiedCredential)=>{
  completed=data;
  current={...current,state:'verified',revision:current.revision+1,credentialRevision:data.credentialRevision,expiresAt:data.expiresAt};
  phase='finished';
  return current;
 };
 const store:GoogleConnectionStore={
  async inspect(input){authorize(input);events.push('inspect');return current;},
  async storeState(input,data){authorize(input);if(phase!=='empty')throw new GoogleConnectorFault('denied');saved=data;phase='pending';events.push('storeState');},
  async consumeState(input,digest):Promise<GoogleConsumedState>{
   authorize(input);
   if(phase!=='pending'||!saved||saved.stateDigest!==digest)throw new GoogleConnectorFault('denied');
   phase='consumed';networkClaims++;events.push('consumeState');
   return {connection:current,encryptedState:saved.encryptedState,expiresAt:saved.expiresAt,consumedAt:new Date().toISOString()};
  },
  async finishState(input,digest,data){
   authorize(input);assert.equal(phase,'consumed');assert.equal(digest,saved?.stateDigest);events.push('finishState');return apply(data);
  },
  async failState(input,digest,outcome){authorize(input);assert.equal(digest,saved?.stateDigest);phase=outcome;events.push('state:'+outcome);},
  async claimRefresh(input){
   authorize(input);
   if(!initial||phase!=='empty')throw new GoogleConnectorFault('denied');
   phase='refreshing';networkClaims++;events.push('claimRefresh');
   return {refreshId,connection:current,encryptedCredential:initial};
  },
  async finishRefresh(input,id,data){authorize(input);assert.equal(id,refreshId);assert.equal(phase,'refreshing');events.push('finishRefresh');return apply(data);},
  async failRefresh(input,id,outcome){authorize(input);assert.equal(id,refreshId);phase=outcome;events.push('refresh:'+outcome);}
 };
 return {store,events,saved:()=>saved,completed:()=>completed,phase:()=>phase,claims:()=>networkClaims};
}
const callbackInput=(authorizationUrl:string)=>({returnedState:new URL(authorizationUrl).searchParams.get('state')??'',code:'synthetic-one-time-oauth-code',returnedRedirectUri:config.redirectUri});

test('OAuth verifier is encrypted under a separate state-digest and actor-specific vault domain',()=>{
 const vault=createEmployerVault(keyring,'e1');
 const verifier='a'.repeat(43);
 const stateBinding={...binding,provider:'google' as const,actorId:actor.actorId,stateDigest:'a'.repeat(64)};
 const sealed=vault.encryptOAuthVerifier(verifier,stateBinding);
 assert.ok(!JSON.stringify(sealed).includes(verifier));
 assert.equal(vault.decryptOAuthVerifier(sealed,stateBinding),verifier);
 assert.throws(()=>vault.decryptOAuthVerifier(sealed,{...stateBinding,stateDigest:'b'.repeat(64)}),{message:'UNAVAILABLE'});
 assert.throws(()=>vault.decryptOAuthVerifier(sealed,{...stateBinding,actorId:organizationId}),{message:'UNAVAILABLE'});
 assert.throws(()=>vault.decryptOAuthVerifier(sealed,{...stateBinding,revision:2}),{message:'UNAVAILABLE'});
 assert.throws(()=>vault.decrypt(sealed,binding),{message:'UNAVAILABLE'});
 assert.throws(()=>vault.decryptOAuthVerifier(vault.encrypt(credential,binding),stateBinding),{message:'UNAVAILABLE'});
});

test('connection service blocks cross-org metadata, wrong current revision and mismatched callback before external exchange',async()=>{
 const f=fixture([]),vault=createEmployerVault(keyring,'e1');
 for(const bad of [connection({organizationId:effectId}),connection({revision:2}),connection({state:'revoked'})]){
  const s=serviceStore(bad),service=createGoogleConnectionService({store:s.store,vault,config,transport:f.transport});
  await assert.rejects(service.begin(actor),failure('denied'));
  assert.deepEqual(s.events,['inspect']);
 }
 const s=serviceStore(connection()),service=createGoogleConnectionService({store:s.store,vault,config,transport:f.transport});
 const begin=await service.begin(actor),input=callbackInput(begin.authorizationUrl);
 await assert.rejects(service.finish(actor,{...input,returnedRedirectUri:'https://substitute.example.test/callback'}),failure('denied'));
 await assert.rejects(service.finish(actor,{...input,returnedState:'x'.repeat(43)}),failure('denied'));
 assert.equal(s.claims(),0);
 assert.equal(f.calls.length,0);
});

test('connection service denies substituted stored verifier and leaves consumed state failed',async()=>{
 const f=fixture([]),vault=createEmployerVault(keyring,'e1'),s=serviceStore(connection());
 const store:GoogleConnectionStore={...s.store,async consumeState(input,digest){
  const result=await s.store.consumeState(input,digest);
  return {...result,encryptedState:{...result.encryptedState,tag:'A'.repeat(22)}};
 }};
 const service=createGoogleConnectionService({store,vault,config,transport:f.transport});
 const begin=await service.begin(actor);
 await assert.rejects(service.finish(actor,callbackInput(begin.authorizationUrl)),failure('unavailable'));
 assert.equal(s.phase(),'failed');
 assert.equal(f.calls.length,0);
});

test('connection service does not verify a wrong mailbox or insufficient calendar ACL after token issuance',async()=>{
 const vault=createEmployerVault(keyring,'e1');
 for(const [metadata,selected,response] of [
  [connection({resource:'other@example.test'}),[gmailRead],undefined],
  [connection({resource:'selected@example.test',scopes:[calendarWrite]}),[calendarWrite],json({accessRole:'reader'})]
 ] as const){
  const replies=[json(tokens([...selected])),json(userinfo),...(response?[response]:[])];
  const f=fixture(replies),s=serviceStore(metadata);
  const service=createGoogleConnectionService({store:s.store,vault,config,transport:f.transport});
  const begin=await service.begin(actor),input=callbackInput(begin.authorizationUrl);
  await assert.rejects(service.finish(actor,input),failure('unknown_outcome','unknown'));
  assert.equal(s.phase(),'unknown');
  assert.equal(s.completed(),undefined);
  await assert.rejects(service.finish(actor,input),failure('denied'));
  assert.equal(s.claims(),1);
  assert.equal(f.calls.length,response?3:2);
 }
});

test('connection service consumes one-use state before exchange and only commits encrypted verified credentials',async()=>{
 const vault=createEmployerVault(keyring,'e1'),s=serviceStore(connection({resource:'selected@example.test',scopes:[calendarWrite]}));
 const f=fixture([json(tokens([calendarWrite])),json(userinfo),json({accessRole:'writer'})]);
 const checkedTransport:typeof fetch=(input,init)=>{
  assert.equal(s.phase(),'consumed');
  return f.transport(input,init);
 };
 const service=createGoogleConnectionService({store:s.store,vault,config,transport:checkedTransport});
 const begin=await service.begin(actor),input=callbackInput(begin.authorizationUrl),stored=s.saved();
 assert.ok(stored);
 assert.equal(stored.stateDigest,createHash('sha256').update(input.returnedState).digest('hex'));
 assert.ok(!JSON.stringify(stored).includes(input.returnedState));
 const result=await service.finish(actor,input);
 assert.equal(result.state,'verified');
 assert.equal(result.revision,2);
 assert.equal(result.credentialRevision,1);
 const receipt=s.completed();
 assert.ok(receipt);
 assert.ok(!JSON.stringify(receipt).includes(access)&&!JSON.stringify(result).includes(access));
 assert.equal(vault.decrypt(receipt.encryptedCredential,binding).accountEmail,'owner@example.test');
 assert.equal(new URL(f.calls[2]?.url??'').searchParams.get('fields'),'accessRole');
 assert.equal(new URL(f.calls[2]?.url??'').pathname,'/calendar/v3/calendars/selected%40example.test/events');
 assert.deepEqual(s.events,['inspect','storeState','consumeState','finishState']);
 await assert.rejects(service.finish(actor,input),failure('denied'));
 assert.equal(f.calls.length,3);
});

test('refresh service requires prior claim, exact bound credential, and retains unknown refresh hold without replay',async()=>{
 const vault=createEmployerVault(keyring,'e1');
 const previous={...credential,scopes:[gmailRead,...identityScopes],accountEmail:'owner@example.test'};
 const metadata=connection({state:'verified',credentialRevision:1,expiresAt:previous.expiresAt});
 const sealed=vault.encrypt(previous,binding);
 const f=fixture([new Error('rotating refresh response lost')]),s=serviceStore(metadata,sealed);
 const checkedTransport:typeof fetch=(input,init)=>{assert.equal(s.phase(),'refreshing');return f.transport(input,init);};
 const service=createGoogleConnectionService({store:s.store,vault,config,transport:checkedTransport});
 await assert.rejects(service.refresh(actor),failure('unknown_outcome','unknown'));
 assert.equal(s.phase(),'unknown');
 await assert.rejects(service.refresh(actor),failure('denied'));
 assert.equal(f.calls.length,1);
 assert.equal(s.claims(),1);
 const wrong=serviceStore(metadata,vault.encrypt(previous,{...binding,revision:2}));
 const blocked=createGoogleConnectionService({store:wrong.store,vault,config,transport:f.transport});
 await assert.rejects(blocked.refresh(actor),failure('unavailable'));
 assert.equal(wrong.phase(),'failed');
 assert.equal(f.calls.length,1);
});

test('refresh service excludes concurrent claims and CAS-commits new credential revision only',async()=>{
 const vault=createEmployerVault(keyring,'e1'),previous={...credential,scopes:[gmailRead,...identityScopes],accountEmail:'owner@example.test'};
 const metadata=connection({state:'verified',credentialRevision:1,expiresAt:previous.expiresAt});
 const s=serviceStore(metadata,vault.encrypt(previous,binding));
 const f=fixture([json(tokens([gmailRead],{refresh_token:'synthetic-new-refresh-fixture'})),json(userinfo)]);
 let release:()=>void=()=>{};
 const wait=new Promise<void>(resolve=>{release=resolve;});
 let started:()=>void=()=>{};
 const tokenCalled=new Promise<void>(resolve=>{started=resolve;});
 const checkedTransport:typeof fetch=async(input,init)=>{
  assert.equal(s.phase(),'refreshing');
  if(String(input)==='https://oauth2.googleapis.com/token'){started();await wait;}
  return f.transport(input,init);
 };
 const service=createGoogleConnectionService({store:s.store,vault,config,transport:checkedTransport});
 const first=service.refresh(actor);
 await tokenCalled;
 await assert.rejects(service.refresh(actor),failure('denied'));
 release();
 const result=await first;
 assert.equal(result.credentialRevision,2);
 assert.equal(result.revision,2);
 assert.equal(f.calls.length,2);
 const receipt=s.completed();
 assert.ok(receipt);
 assert.equal(vault.decrypt(receipt.encryptedCredential,{...binding,revision:2}).refreshToken,'synthetic-new-refresh-fixture');
 assert.throws(()=>vault.decrypt(receipt.encryptedCredential,binding),{message:'UNAVAILABLE'});
 assert.equal(s.claims(),1);
});
