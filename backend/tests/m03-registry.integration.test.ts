import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {createDatabase} from '../src/infrastructure/database.ts';
import {checkM03WorkerRole} from '../src/infrastructure/m03-worker-db.ts';
import {ArtifactManifest} from '@imbalance/contracts';
import {artifactDigest} from '../src/modules/artifacts/index.ts';
const appUrl=process.env.TEST_DATABASE_URL,workerUrl=process.env.TEST_WORKER_DATABASE_URL,ownerUrl=process.env.TEST_MIGRATION_DATABASE_URL;
if(!appUrl||!workerUrl||!ownerUrl)throw new Error('Disposable M03 DB roles required');
for(const [address,role] of [[appUrl,'imbalance_app'],[workerUrl,'imbalance_worker'],[ownerUrl,'imbalance_migrator']] as const){
 const u=new URL(address);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname!=='/imbalance'||u.username!==role)throw new Error('Refusing non-disposable DB');
}
await test('M03 real registry roles, source authorization, package tampering, exact replay',async()=>{
 const db=createDatabase(appUrl),w=new pg.Pool({connectionString:workerUrl}),owner=new pg.Client({connectionString:ownerUrl}),app=new pg.Pool({connectionString:appUrl});
 const suffix=randomUUID();const principal=(subject:string)=>({issuer:'https://registry-m03.invalid/',subject:subject+suffix});
 const act=async(subject:string,query:string,args:unknown[]=[])=>{
  const c=await app.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",[principal(subject).issuer,principal(subject).subject]);await c.query('SELECT imbalance.register_actor()');const result=await c.query<{id:string}>(query,args);await c.query('COMMIT');return result.rows[0]?.id}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
 };
 await owner.connect();
 try{
  await db.check();await checkM03WorkerRole(w);
  await assert.rejects(checkM03WorkerRole(app),/Restricted worker role/);
  await assert.rejects(w.query('SELECT * FROM imbalance.m03_artifacts'),/permission denied/);
  await assert.rejects(w.query('SELECT imbalance.register_actor()'),/permission denied/);
  const agent=await act('creator','SELECT imbalance.create_agent($1,$2) AS id',['Registry fixture',randomUUID()]);assert.ok(agent);
  const ca=(await owner.query<{id:string}>('SELECT creator_id AS id FROM imbalance.agents WHERE id=$1',[agent])).rows[0]?.id;assert.ok(ca);
  const key=randomUUID(),commit='a'.repeat(40),args=[agent,773,'fixture/repo',commit,'agent.mjs',key];
  const request='SELECT imbalance.m03_request_build($1,$2,$3,$4,$5,$6) AS id';
  await assert.rejects(act('foreign',request,args),/NOT_FOUND/);
  const build=await act('creator',request,args);assert.ok(build);assert.equal(await act('creator',request,args),build);
  await assert.rejects(act('creator',request,[...args.slice(0,4),'different.mjs',key]),/IDEMPOTENCY_CONFLICT/);
  const status=await owner.query<{status:string;reason:string}>('SELECT status,reason FROM imbalance.m03_artifact_builds WHERE id=$1',[build]);assert.deepEqual(status.rows,[{status:'blocked',reason:'github_authorization_required'}]);
  const fence=randomUUID();
  await assert.rejects(w.query('SELECT imbalance.m03_begin_build($1,$2)',[build,fence]),/UNAVAILABLE/);
  // Test-only authorization fixture. A real GitHub installation and isolated build are not inferred.
  await owner.query("INSERT INTO imbalance.m03_repository_grants(creator_id,repository_id,repository,installation_id,verified_at,expires_at) VALUES($1,773,'fixture/repo',41,clock_timestamp(),clock_timestamp()+interval '1 hour')",[ca]);
  await assert.rejects(act('creator','SELECT imbalance.m03_begin_build($1,$2) AS id',[build,fence]),/permission denied/);
  assert.equal((await w.query('SELECT imbalance.m03_begin_build($1,$2) AS v',[build,fence])).rows[0]?.v,true);
  assert.equal((await w.query('SELECT imbalance.m03_begin_build($1,$2) AS v',[build,fence])).rows[0]?.v,false);
  const bytes=[{path:'agent.mjs',bytes:Buffer.from('export {};')},{path:'package-lock.json',bytes:Buffer.from('{}')}];
  const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
  const files=bytes.map(b=>({path:b.path,size:b.bytes.length,sha256:sha(b.bytes)}));
  const manifest=ArtifactManifest.parse({format:1,source:{repositoryId:773,repository:'fixture/repo',commit,tree:'b'.repeat(40)},lockfileDigest:files[1]?.sha256,runtime:'node24',sdkRevision:1,checkpointFormat:'fixture-v1',entrypoint:'agent.mjs',files,buildImageDigest:'c'.repeat(64)});
  const digest=artifactDigest(manifest),contents=bytes.map(b=>({path:b.path,contentsBase64:b.bytes.toString('base64')}));
  const finish='SELECT imbalance.m03_finish_build($1,$2,$3,$4::jsonb,$5::jsonb) AS id';
  await assert.rejects(w.query(finish,[build,randomUUID(),digest,JSON.stringify(manifest),JSON.stringify(contents)]),/STALE_REVISION/);
  await assert.rejects(w.query(finish,[build,fence,digest,JSON.stringify(manifest),JSON.stringify([{...contents[0],contentsBase64:'YQ=='},contents[1]])]),/INVALID_INPUT/);
  await assert.rejects(w.query(finish,[build,fence,'f'.repeat(64),JSON.stringify(manifest),JSON.stringify(contents)]),/INVALID_INPUT/);
  const result=await w.query<{id:string}>(finish,[build,fence,digest,JSON.stringify(manifest),JSON.stringify(contents)]);assert.ok(result.rows[0]?.id);
  assert.equal((await owner.query('SELECT status FROM imbalance.m03_artifact_builds WHERE id=$1',[build])).rows[0]?.status,'ready');
  await assert.rejects(owner.query('UPDATE imbalance.m03_artifacts SET digest=$1 WHERE id=$2',['f'.repeat(64),result.rows[0]?.id]),/INVALID_TRANSITION/);
  await assert.rejects(w.query(finish,[build,fence,digest,JSON.stringify(manifest),JSON.stringify(contents)]),/STALE_REVISION/);
 }finally{await Promise.all([db.close(),w.end(),owner.end(),app.end()])}
});
