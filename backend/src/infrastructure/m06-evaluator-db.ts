import pg from 'pg';
import * as C from '@imbalance/contracts';
import type {z} from 'zod';
/** Dedicated operator-side fixture evaluator. Do not import this into the API or worker. */
export function createEvaluatorDatabase(connectionString:string){
 const pool=new pg.Pool({connectionString,max:2,connectionTimeoutMillis:5000,statement_timeout:10000,idleTimeoutMillis:10000});
 pool.on('error',()=>console.error('Evaluator database idle connection failed'));
 async function check(){
  const result=await pool.query<{safe:boolean}>(`SELECT (current_user='imbalance_evaluator' AND session_user=current_user AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
    AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid)
    AND NOT has_database_privilege(current_user,current_database(),'CREATE')
    AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('imbalance','public') AND (pg_has_role(current_user,n.nspowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE')))
    AND has_schema_privilege(current_user,'imbalance','USAGE')
    AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='imbalance' AND (pg_has_role(current_user,c.relowner,'MEMBER') OR (c.relkind IN ('r','p') AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))))
    AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND (pg_has_role(current_user,p.proowner,'MEMBER') OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION') OR (has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid IS DISTINCT FROM to_regprocedure('imbalance.m06_record_fixture(uuid,jsonb)'))))
    AND coalesce(has_function_privilege(current_user,to_regprocedure('imbalance.m06_record_fixture(uuid,jsonb)'),'EXECUTE'),false)) AS safe FROM pg_roles WHERE rolname=current_user`);
  if(result.rows[0]?.safe!==true)throw new Error('Restricted evaluator role or migration missing');
 }
 return {check,close:()=>pool.end(),async recordFixture(id:string,report:z.infer<typeof C.M06Report>){
  C.Id.parse(id);const parsed=C.M06Report.parse(report);await check();
  const result=await pool.query<{result:unknown}>('SELECT imbalance.m06_record_fixture($1::uuid,$2::jsonb) AS result',[id,JSON.stringify(parsed)]);
  if(result.rowCount!==1)throw new Error('Missing fixture evaluation acknowledgement');
  const record=C.M06Evaluation.parse(result.rows[0]?.result);
  if(record.id!==id||record.report?.evidenceDigest!==parsed.evidenceDigest||record.bindingDigest!==parsed.bindingDigest||record.baselineBindingDigest!==parsed.baselineBindingDigest||record.status!=='fixture_evaluated')throw new Error('Unexpected fixture evaluation acknowledgement');
  return record;
 }};
}
