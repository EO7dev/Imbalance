import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtemp,cp,mkdir,rm,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

const ownerUrl=process.env.TEST_UPGRADE_DATABASE_URL,appUrl=process.env.TEST_UPGRADE_APP_DATABASE_URL;
if(!ownerUrl||!appUrl)throw new Error('A separate disposable M01 upgrade database is required');
for(const [url,role] of [[ownerUrl,'imbalance_migrator'],[appUrl,'imbalance_app']] as const){
 const u=new URL(url);if(!['localhost','127.0.0.1'].includes(u.hostname)||u.pathname!=='/imbalance_upgrade'||u.username!==role)throw new Error('Refusing non-disposable upgrade target');
}
const root=resolve(import.meta.dirname,'../..');
await test('upgrade actual M01 database with existing records, no silent deployment activation',async()=>{
 const owner=new pg.Client({connectionString:ownerUrl}),app=new pg.Client({connectionString:appUrl});
 const temp=await mkdtemp(join(root,'.migration-test-'));
 await owner.connect();await app.connect();
 try{
  assert.equal((await owner.query("SELECT to_regnamespace('imbalance') AS schema")).rows[0]?.schema,null,'Upgrade fixture must be genuinely empty');
  const source=join(temp,'src/infrastructure'),migrations=join(temp,'migrations');
  await mkdir(source,{recursive:true});await mkdir(migrations);
  await cp(join(root,'backend/src/infrastructure/migrate.ts'),join(source,'migrate.ts'));
  const files=(await readdir(join(root,'backend/migrations'))).sort();
  for(const f of files.filter(f=>/^00[1-3]_/.test(f)))await cp(join(root,'backend/migrations',f),join(migrations,f));
  const migrate=()=>{const r=spawnSync(process.execPath,['--experimental-strip-types',join(source,'migrate.ts')],{env:{...process.env,MIGRATION_DATABASE_URL:ownerUrl},encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr)};
  migrate();
  const actor=async<T>(subject:string,work:()=>Promise<T>)=>{
   await app.query('BEGIN');
   try{await app.query("SELECT set_config('imbalance.issuer',$1,true),set_config('imbalance.subject',$2,true)",['https://upgrade.invalid/',subject]);await app.query('SELECT imbalance.register_actor()');const result=await work();await app.query('COMMIT');return result}catch(error){await app.query('ROLLBACK');throw error}
  };
  const id=async(sql:string,args:unknown[]=[]):Promise<string>=>{const result=(await app.query<{id:string}>(sql,args)).rows[0]?.id;assert.ok(result);return result};
  const agent=await actor('creator',()=>id('SELECT imbalance.create_agent($1,$2) AS id',['Legacy agent',randomUUID()]));
  const organizations:string[]=[];const employmentIds:string[]=[];
  for(const person of ['employer-a','employer-b']){
   const org=await actor(person,()=>id('SELECT imbalance.create_organization($1,$2) AS id',[person,randomUUID()]));organizations.push(org);
   const consent=createHash('sha256').update(randomBytes(32)).digest('hex');
   await actor(person,()=>app.query('SELECT imbalance.issue_offer_consent($1,$2,$3,$4)',[org,agent,consent,randomUUID()]));
   const invite=await actor('creator',()=>id('SELECT imbalance.offer_employment_with_consent($1,$2,$3) AS id',[agent,consent,randomUUID()]));
   const employment=await actor(person,()=>id('SELECT imbalance.accept_invite($1,$2) AS id',[invite,org]));employmentIds.push(employment);
  }
  assert.ok(organizations[0]&&employmentIds[0]);
  await actor('employer-a',()=>app.query('SELECT imbalance.transition_employment($1,$2,$3,$4)',[organizations[0],employmentIds[0],'suspended',1]));
  const snapshot=async()=>({agents:(await owner.query('SELECT * FROM imbalance.agents ORDER BY id')).rows,organizations:(await owner.query('SELECT * FROM imbalance.organizations ORDER BY id')).rows,employments:(await owner.query('SELECT id,agent_id,organization_id,invite_id,agent_name,status,revision,created_at FROM imbalance.employments ORDER BY id')).rows,deployments:(await owner.query('SELECT id,employment_id,organization_id,state,created_at FROM imbalance.deployments ORDER BY id')).rows,audit:(await owner.query('SELECT * FROM imbalance.audit_events ORDER BY id')).rows});
  const old=await snapshot();assert.equal(old.employments.length,2);
  for(const f of files.filter(f=>!/^00[1-3]_/.test(f)))await cp(join(root,'backend/migrations',f),join(migrations,f));
  migrate();migrate();assert.deepEqual(await snapshot(),old);
  // Additive UI05 role column must default legacy relationships to ordinary
  // employees, never silently designate a secretary or alter prior records.
  assert.deepEqual((await owner.query('SELECT employment_kind FROM imbalance.employments ORDER BY id')).rows,[{employment_kind:'employee'},{employment_kind:'employee'}]);
  for(const [index,person] of ['employer-a','employer-b'].entries()){
   const current=await actor(person,()=>app.query('SELECT * FROM imbalance.get_deployment($1,$2)',[organizations[index],employmentIds[index]]));
   assert.equal(current.rowCount,1);assert.equal(current.rows[0]?.version_id,null);assert.equal(current.rows[0]?.revision,0);assert.equal(current.rows[0]?.status,index===0?'suspended':'draft');assert.equal(current.rows[0]?.executable,false);
  }
  await assert.rejects(actor('employer-a',()=>app.query('SELECT * FROM imbalance.get_deployment($1,$2)',[organizations[1],employmentIds[1]])),/NOT_FOUND/);
 }finally{await owner.end();await app.end();await rm(temp,{recursive:true,force:true})}
});
