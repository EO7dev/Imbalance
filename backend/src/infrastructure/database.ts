import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
export interface Principal {issuer:string;subject:string}
export function createDatabase(connectionString:string){
 const pool=new pg.Pool({connectionString,max:8,connectionTimeoutMillis:5000,idleTimeoutMillis:30000,statement_timeout:10000});
 pool.on('error',()=>{console.error('Database idle connection failed')});
 const db=drizzle(pool);
 return {
  close:()=>pool.end(),
  async checkRelease(release:string|null=null){
   const gate=await pool.query<{ok:boolean}>('SELECT imbalance.p06_current($1) AS ok',[release]);
   if(gate.rows[0]?.ok!==true)throw new Error('Deployment mismatch');
  },
  async check(release:string|null=null){
   await this.checkRelease(release);
   const r=await pool.query<{safe:boolean}>(`WITH allowed(signature) AS (VALUES
     ('imbalance.actor_id()'),('imbalance.is_owner(uuid)'),('imbalance.is_member(uuid)'),
     ('imbalance.register_actor()'),('imbalance.create_organization(text,uuid)'),
     ('imbalance.create_agent(text,uuid)'),('imbalance.revoke_invite(uuid)'),
     ('imbalance.p06_current(text)'),
     ('imbalance.p05_offer(uuid,uuid,integer,text,uuid,text)'),('imbalance.p05_review(uuid,uuid)'),('imbalance.p05_accept(uuid,uuid,jsonb)'),
     ('imbalance.accept_invite(uuid,uuid)'),('imbalance.transition_employment(uuid,uuid,text,integer)'),
     ('imbalance.issue_offer_consent(uuid,uuid,text,uuid)'),('imbalance.issue_member_consent(uuid,text,uuid)'),
     ('imbalance.offer_employment_with_consent(uuid,text,uuid)'),('imbalance.grant_member_with_consent(uuid,text,uuid)'),
     ('imbalance.revoke_member(uuid,uuid,integer)'),
     ('imbalance.m02_secret(uuid)'),('imbalance.m02_create_provider(uuid,text,text,text,text,text,text,text,text)'),
     ('imbalance.m02_rotate_provider(uuid,integer,uuid,text,text,text,text,text)'),('imbalance.m02_revoke_provider(uuid,integer,uuid)'),
     ('imbalance.m02_begin_probe(uuid,integer,uuid)'),('imbalance.m02_probe_current(uuid,integer,uuid)'),('imbalance.m02_finish_probe(uuid,integer,uuid,text,text,jsonb)'),
     ('imbalance.create_agent_version(uuid,uuid,jsonb,uuid)'),('imbalance.publish_agent_version(uuid,uuid,text)'),('imbalance.revoke_agent_version(uuid,uuid,text)'),
     ('imbalance.prepare_deployment(uuid,uuid,uuid,integer,integer,jsonb,uuid)'),('imbalance.get_deployment_intent(uuid,uuid,uuid)'),
     ('imbalance.activation_preflight(uuid,uuid,uuid)'),('imbalance.activation_report_failure(uuid,uuid,uuid,integer,text)'),('imbalance.confirm_deployment(uuid,uuid,uuid,integer,uuid)'),
     ('imbalance.list_employment_versions(uuid,uuid,uuid)'),('imbalance.get_deployment(uuid,uuid)'),('imbalance.list_m02_tools()'),
     ('imbalance.m03_build_projection(uuid,uuid)'),
     ('imbalance.m03_request_build(uuid,bigint,text,text,text,uuid)'),
     ('imbalance.m03_list_artifacts(uuid,uuid)'),
     ('imbalance.m03_prepare_execution(uuid,uuid,uuid,text,uuid,text,integer,integer,uuid,jsonb,jsonb,uuid)'),
     ('imbalance.m03_execution_intent(uuid,uuid,uuid)'),
     ('imbalance.m03_confirm_execution(uuid,uuid,uuid,uuid)'),
     ('imbalance.m03_get_execution(uuid,uuid)'),
     ('imbalance.m03_enqueue(uuid,uuid,uuid,uuid,text,jsonb)'),
     ('imbalance.m03_list_tasks(uuid,uuid)'),
     ('imbalance.m03_task_detail(uuid,uuid,uuid)'),
     ('imbalance.m03_cancel(uuid,uuid,uuid)'),
     ('imbalance.m03_schedule(uuid,uuid,uuid,uuid,timestamptz,integer,jsonb)'),
     ('imbalance.m03_list_schedules(uuid,uuid)'),
     ('imbalance.m03_cancel_schedule(uuid,uuid,uuid)'),
     ('imbalance.m04_connections_list(uuid)'),('imbalance.m04_create_connection(uuid,uuid,jsonb)'),('imbalance.m04_revoke_connection(uuid,uuid,integer,uuid)'),
     ('imbalance.m04_grants_list(uuid,uuid)'),('imbalance.m04_create_grant(uuid,uuid,uuid,jsonb)'),('imbalance.m04_revoke_grant(uuid,uuid,uuid,integer,uuid)'),
     ('imbalance.m04_approvals_list(uuid,uuid)'),('imbalance.m04_approval_decide(uuid,uuid,uuid,uuid,jsonb)'),('imbalance.m04_effects_list(uuid,uuid)'),
     ('imbalance.m04_oauth_inspect(uuid,uuid,integer)'),('imbalance.m04_oauth_store(uuid,uuid,integer,jsonb)'),('imbalance.m04_oauth_consume(uuid,uuid,integer,text)'),('imbalance.m04_oauth_finish(uuid,uuid,integer,text,jsonb)'),('imbalance.m04_oauth_fail(uuid,uuid,integer,text,text)'),
     ('imbalance.m04_refresh_claim(uuid,uuid,integer)'),('imbalance.m04_refresh_finish(uuid,uuid,integer,uuid,jsonb)'),('imbalance.m04_refresh_fail(uuid,uuid,integer,uuid,text)'),
     ('imbalance.m05_list_memory(uuid,uuid)'),('imbalance.m05_write_memory(uuid,uuid,uuid,jsonb)'),('imbalance.m05_revoke_memory(uuid,uuid,uuid,integer,uuid)'),
     ('imbalance.m05_list_lessons(uuid,uuid)'),('imbalance.m05_review_lesson(uuid,uuid,uuid,uuid,jsonb)'),
     ('imbalance.m05_list_transfers(uuid,uuid)'),('imbalance.m05_consent_transfer(uuid,uuid,uuid,jsonb)'),('imbalance.m05_source_revoke(uuid,uuid,uuid,uuid,jsonb)'),
     ('imbalance.m05_creator_transfers(uuid)'),('imbalance.m05_review_transfer(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m05_list_snapshots(uuid)'),('imbalance.m05_publish_snapshot(uuid,uuid,jsonb)'),('imbalance.m05_employer_snapshots(uuid,uuid)'),
     ('imbalance.m05_get_adoption(uuid,uuid,uuid)'),('imbalance.m05_adopt(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m06_request(uuid,uuid,jsonb)'),('imbalance.m06_creator_profile(uuid)'),('imbalance.m06_employer_profile(uuid,uuid)'),
     ('imbalance.m06_feedback(uuid,uuid,uuid,jsonb)'),('imbalance.m06_feedback_list(uuid,uuid)'),('imbalance.m06_upgrade(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m07_dashboard(uuid,uuid)'),('imbalance.m07_chat(uuid,uuid,uuid)'),('imbalance.m07_send(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m07_replay(uuid,uuid,uuid)'),('imbalance.m07_preferences(uuid,uuid)'),('imbalance.m07_set_preferences(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m07_inbox(uuid,uuid)'),('imbalance.m07_ack(uuid,uuid,uuid,jsonb)'),
     ('imbalance.m08_listings(uuid)'),('imbalance.m08_listing_command(uuid,uuid,jsonb)'),('imbalance.m08_hire_preflight(uuid,jsonb)'),('imbalance.m08_export(uuid,uuid)')
    ), allowed_oids AS (SELECT to_regprocedure(signature) AS oid FROM allowed)
    SELECT (
     current_user='imbalance_app' AND session_user=current_user
     AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
     AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=pg_roles.oid)
     AND NOT has_database_privilege(current_user,current_database(),'CREATE')
     AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('imbalance','public')
       AND (pg_has_role(current_user,n.nspowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE')))
     AND has_schema_privilege(current_user,'imbalance','USAGE')
     AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='imbalance' AND (pg_has_role(current_user,c.relowner,'MEMBER')
       OR (c.relkind IN ('r','p') AND (NOT c.relrowsecurity
         OR has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
         OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(current_user,c.oid,'SELECT WITH GRANT OPTION')
         OR has_any_column_privilege(current_user,c.oid,'SELECT WITH GRANT OPTION')))))
     AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='imbalance' AND (pg_has_role(current_user,p.proowner,'MEMBER')
         OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION')
         OR (has_function_privilege(current_user,p.oid,'EXECUTE') AND NOT EXISTS(SELECT 1 FROM allowed_oids a WHERE a.oid=p.oid))))
     AND NOT EXISTS(SELECT 1 FROM allowed_oids a WHERE a.oid IS NULL OR NOT has_function_privilege(current_user,a.oid,'EXECUTE'))
     AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['users','organizations','memberships','agents','hiring_invites','employments','deployments','audit_events','offer_consents','member_consents','provider_connections','provider_secrets','provider_commands','provider_probes','agent_versions','deployment_revisions','deployment_intents','m03_repository_grants','m03_artifact_builds','m03_artifacts','m03_execution_pins','m03_current_execution','m03_execution_intents','m03_tasks','m03_schedules','m03_runs','m03_checkpoints','m03_progress','m03_deliverables','m04_connections','m04_connection_secrets','m04_commands','m04_grants','m04_approvals','m04_effects','m04_oauth_states','m04_refresh_holds','m05_memory','m05_lessons','m05_lesson_reviews','m05_transfers','m05_snapshots','m05_adoptions','m05_run_pins','m05_retrievals','m05_commands','m06_releases','m06_evaluations','m06_fixture_reports','m06_feedback_events','m06_certificates','m06_certificate_revocations','m06_verified_outcomes','m07_event_heads','m07_events','m07_message_links','m07_notification_preferences','m07_inbox_read','m07_commands','m08_listing_revisions']) AS name
       WHERE to_regclass('imbalance.'||name) IS NULL)
     AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='imbalance' AND (left(c.relname,4) IN ('m05_','m06_','m07_','m08_','p01_','p02_','p04_','p05_','p06_') OR c.relname IN ('offer_consents','member_consents','provider_secrets','provider_commands','provider_probes','deployment_revisions','deployment_intents','m03_repository_grants','m03_artifact_builds','m03_artifacts','m03_execution_pins','m03_current_execution','m03_execution_intents','m03_tasks','m03_schedules','m03_runs','m03_checkpoints','m03_progress','m03_deliverables','m04_connections','m04_connection_secrets','m04_commands','m04_grants','m04_approvals','m04_effects','m04_oauth_states','m04_refresh_holds'))
         AND (has_table_privilege(current_user,c.oid,'SELECT') OR has_any_column_privilege(current_user,c.oid,'SELECT')))
   ) AS safe FROM pg_roles WHERE rolname=current_user`);
   if(r.rows[0]?.safe!==true)throw new Error('Restricted database role or migration missing');
  },
  async asActor<T>(p:Principal,work:(query:Query,actorId:string)=>Promise<T>):Promise<T>{
   return db.transaction(async tx=>{
    await tx.execute(sql`SELECT set_config('imbalance.issuer',${p.issuer},true), set_config('imbalance.subject',${p.subject},true), set_config('lock_timeout','5s',true), set_config('statement_timeout','10s',true)`);
    const actor=await tx.execute(sql`SELECT imbalance.register_actor() AS id`);
    const id=actor.rows[0]?.id;if(typeof id!=='string'||!id)throw new Error('No actor identity');
    const query:Query=async (statement:SQL)=>{const result=await tx.execute(statement);return result.rows;};
    return work(query,id);
   });
  }
 };
}
export type Query=(statement:SQL)=>Promise<Record<string,unknown>[]>;
export type Database=ReturnType<typeof createDatabase>;
