import type pg from 'pg';
// The worker cannot impersonate API actors or directly access tenant tables.
const functions=[
 'p06_current(text)','p06_heartbeat(text)',
 'p02_finish(uuid,uuid,text,jsonb,jsonb,text)',
 'p01_route(uuid,uuid)','p01_reserve(uuid,uuid,integer,text,integer)','p01_settle(uuid,uuid,integer,text,integer,text)',
 'm03_tick()','m03_claim()','m03_heartbeat(uuid,uuid)','m03_begin_provision(uuid,uuid)','m03_mark_provision(uuid,uuid,text)',
 'm03_checkpoint_read(uuid,uuid)','m03_checkpoint_write(uuid,uuid,integer,text,jsonb)','m03_record_progress(uuid,uuid,integer,text)',
 'm03_submit_deliverable(uuid,uuid,integer,text,text)','m03_finish(uuid,uuid,text,jsonb,jsonb)','m03_recover()',
 'm03_reserve_effect(uuid,uuid,integer,text,jsonb,jsonb)','m03_settle_effect(uuid,uuid,integer,text,jsonb,text)',
 'm04_discover(uuid,uuid)','m04_claim_effect(uuid,uuid,integer)','m04_effect_current(uuid,uuid,integer)','m04_delivery_current(uuid,uuid,integer)','m04_effect_status(uuid,uuid,integer,uuid,jsonb)',
 'm05_propose(uuid,uuid,integer,jsonb)','m05_retrieval_candidates(uuid,uuid,integer,jsonb)','m05_retrieval_current(uuid,uuid,integer)',
 'm03_begin_build(uuid,uuid)','m03_finish_build(uuid,uuid,text,jsonb,jsonb)','m03_fail_build(uuid,uuid,boolean)','m03_worker_artifact(uuid,uuid)'
].map(x=>'imbalance.'+x);
export async function checkM03WorkerRole(pool:pg.Pool):Promise<void>{
 const result=await pool.query<{safe:boolean}>(`WITH allowlist AS (SELECT to_regprocedure(x) AS oid FROM unnest($1::text[]) x)
 SELECT (current_user='imbalance_worker' AND session_user=current_user AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid)
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND has_schema_privilege(current_user,'imbalance','USAGE')
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('imbalance','public') AND (pg_has_role(current_user,n.nspowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='imbalance' AND
  (pg_has_role(current_user,c.relowner,'MEMBER') OR (c.relkind IN ('r','p') AND (NOT c.relrowsecurity OR has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
  OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND
  (pg_has_role(current_user,p.proowner,'MEMBER') OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION') OR
   (has_function_privilege(current_user,p.oid,'EXECUTE') AND NOT EXISTS(SELECT 1 FROM allowlist a WHERE a.oid=p.oid))))
 AND NOT EXISTS(SELECT 1 FROM allowlist a WHERE a.oid IS NULL OR NOT has_function_privilege(current_user,a.oid,'EXECUTE'))
 ) AS safe FROM pg_roles WHERE rolname=current_user`,[functions]);
 if(result.rows[0]?.safe!==true)throw new Error('Restricted worker role or migration missing');
}
