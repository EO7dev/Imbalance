import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {sql} from 'drizzle-orm';
import pg from 'pg';
import {M04Connection} from '@imbalance/contracts';
import {createDatabase} from '../src/infrastructure/database.js';
import {createGoogleConnectionStore} from '../src/infrastructure/m04-oauth-store.js';
import {createGoogleConnectionService} from '../src/modules/managed-tools/connection-service.js';
import {createEmployerVault} from '../src/modules/managed-tools/vault.js';
const appUrl=process.env.TEST_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!ownerUrl)throw new Error('Disposable real DB required');
for(const [address,role] of [[appUrl,'imbalance_app'],[ownerUrl,'imbalance_migrator']] as const){const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing non-disposable DB');}
const db=createDatabase(appUrl),owner=new pg.Client({connectionString:ownerUrl});
const p={issuer:'https://m04-oauth.identity.invalid/',subject:randomUUID()},other={issuer:p.issuer,subject:randomUUID()};
const scope='https://www.googleapis.com/auth/gmail.readonly',account='fixture-account',email='owner@example.test';
const config={clientId:'fixture.apps.googleusercontent.com',clientSecret:'synthetic-oauth-client-material',redirectUri:'https://imbalance.example.test/oauth/callback'};
const vault=createEmployerVault(JSON.stringify({test:randomBytes(32).toString('base64url')}),'test');
const syntheticAccess='synthetic-access-fixture-only',syntheticRefresh='synthetic-refresh-fixture-only';
await owner.connect();
await test('OAuth state consumption and refresh CAS against real PostgreSQL using test-only provider responses',async t=>{
 try{
  await db.check();
  const {id:actorId,orgId}=await db.asActor(p,async(q,id)=>({id,orgId:String((await q(sql`SELECT imbalance.create_organization('OAuth test',${randomUUID()}::uuid) AS id`))[0]?.id)}));
  const otherId=await db.asActor(other,async(_q,id)=>id);
  const create=async()=>db.asActor(p,async q=>M04Connection.parse((await q(sql`SELECT imbalance.m04_create_connection(${orgId}::uuid,${randomUUID()}::uuid,${JSON.stringify({provider:'google',name:'Fixture OAuth',resource:account,scopes:[scope]})}::jsonb) AS result`))[0]?.result));
  const connection=await create(),actor={organizationId:orgId,connectionId:connection.id,actorId,revision:connection.revision};
  const store=createGoogleConnectionStore(db,p),otherStore=createGoogleConnectionStore(db,other);
  let calls=0;
  const transport:typeof fetch=async(input)=>{
   calls++;
   if(String(input)==='https://oauth2.googleapis.com/token')return Response.json({access_token:syntheticAccess,refresh_token:syntheticRefresh,expires_in:3600,token_type:'Bearer',scope:[scope,'openid','https://www.googleapis.com/auth/userinfo.email'].join(' ')});
   if(String(input)==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({sub:account,email,email_verified:true});
   throw new Error('Unexpected fixture endpoint');
  };
  const service=createGoogleConnectionService({store,vault,config,transport});
  let state='',verified=M04Connection.parse(connection);
  await t.test('cross-actor, wrong state, one-use concurrent exchange; encrypted storage',async()=>{
   await assert.rejects(()=>otherStore.inspect({...actor,actorId:otherId}));
   const begin=await service.begin(actor);state=new URL(begin.authorizationUrl).searchParams.get('state')??'';assert.equal(state.length,43);
   const input={returnedState:state,code:'synthetic-one-time-oauth-code',returnedRedirectUri:config.redirectUri};
   await assert.rejects(()=>service.finish(actor,{...input,returnedState:'X'.repeat(43)}));assert.equal(calls,0);
   await assert.rejects(()=>service.finish(actor,{...input,returnedRedirectUri:'https://wrong.example.test/callback'}));assert.equal(calls,0);
   const race=await Promise.allSettled([service.finish(actor,input),service.finish(actor,input)]);
   const success=race.filter(x=>x.status==='fulfilled');assert.equal(success.length,1);assert.equal(calls,2);
   const value=success[0];assert.ok(value&&value.status==='fulfilled');verified=value.value;
   assert.equal(verified.state,'verified');assert.equal(verified.credentialRevision,1);assert.equal(verified.revision,2);
   const raw=(await owner.query('SELECT envelope FROM imbalance.m04_connection_secrets WHERE connection_id=$1',[connection.id])).rows[0]?.envelope;
   assert.ok(raw);const sealed=JSON.stringify(raw);assert.ok(!sealed.includes(syntheticAccess)&&!sealed.includes(syntheticRefresh));
   const projection=await db.asActor(p,q=>q(sql`SELECT imbalance.m04_connections_list(${orgId}::uuid) AS result`));
   assert.ok(!JSON.stringify(projection).includes('ciphertext'));
  });
  await t.test('concurrent refresh claims serialize, unknown outcome retained and cannot replay',async()=>{
   const a={...actor,revision:verified.revision};
   const race=await Promise.allSettled([store.claimRefresh(a),store.claimRefresh(a)]);
   const successes=race.filter(x=>x.status==='fulfilled');assert.equal(successes.length,1);
   const claim=successes[0];assert.ok(claim&&claim.status==='fulfilled');
   await store.failRefresh(a,claim.value.refreshId,'unknown');
   await assert.rejects(()=>store.claimRefresh(a));
   await assert.rejects(()=>service.refresh(a));assert.equal(calls,2);
   await db.asActor(p,async q=>{await q(sql`SELECT imbalance.m04_revoke_connection(${orgId}::uuid,${connection.id}::uuid,${a.revision},${randomUUID()}::uuid)`);});
   await assert.rejects(()=>store.inspect(a));
  });
 }finally{await Promise.all([db.close(),owner.end()]);}
});
