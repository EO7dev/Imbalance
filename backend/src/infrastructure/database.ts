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
  async check(){
   const r=await pool.query<{safe:boolean}>(`WITH allowed(signature) AS (VALUES
     ('imbalance.actor_id()'),('imbalance.is_owner(uuid)'),('imbalance.is_member(uuid)'),
     ('imbalance.register_actor()'),('imbalance.create_organization(text,uuid)'),
     ('imbalance.create_agent(text,uuid)'),('imbalance.revoke_invite(uuid)'),
     ('imbalance.accept_invite(uuid,uuid)'),('imbalance.transition_employment(uuid,uuid,text,integer)'),
     ('imbalance.issue_offer_consent(uuid,uuid,text,uuid)'),('imbalance.issue_member_consent(uuid,text,uuid)'),
     ('imbalance.offer_employment_with_consent(uuid,text,uuid)'),('imbalance.grant_member_with_consent(uuid,text,uuid)'),
     ('imbalance.revoke_member(uuid,uuid,integer)')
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
     AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['users','organizations','memberships','agents','hiring_invites','employments','deployments','audit_events','offer_consents','member_consents']) AS name
       WHERE to_regclass('imbalance.'||name) IS NULL)
     AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='imbalance' AND c.relname IN ('offer_consents','member_consents')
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
