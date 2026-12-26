import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {Fault} from './errors.js';
import type {Query} from '../infrastructure/database.js';
type Actor=<T>(req:FastifyRequest,work:(q:Query,id:string)=>Promise<T>)=>Promise<T>;
type Row=Record<string,unknown>;
const OrgEmp=z.strictObject({orgId:C.Id,employmentId:C.Id});
const TaskParam=OrgEmp.extend({taskId:C.Id});
const ScheduleParam=OrgEmp.extend({scheduleId:C.Id});
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);if(!r.success)throw new Fault('INVALID_INPUT');return r.data}
function cmd(req:FastifyRequest){return parse(C.Id,req.headers['idempotency-key'])}
function one(rows:Row[]){if(rows.length!==1||!rows[0])throw new Fault('NOT_FOUND');return rows[0]}
function value(rows:Row[]){return one(rows).result}
function build(r:Row){return C.M03Build.parse({id:r.id,agentId:r.agent_id,repositoryId:Number(r.repository_id),repository:r.repository,commit:r.source_commit,entrypoint:r.entrypoint,status:r.status,reason:r.reason,artifactId:r.artifact_id,artifactDigest:r.artifact_digest,createdAt:new Date(String(r.created_at)).toISOString()})}
export function registerM03(app:FastifyInstance,actor:Actor){
 const studio='/api/v1/studio/agents/:id/artifact-builds';
 app.get(studio,req=>actor(req,async q=>{const {id}=parse(C.IdParam,req.params);return {items:(await q(sql`SELECT * FROM imbalance.m03_build_projection(${id}::uuid,NULL)`)).map(build)}}));
 app.post(studio,req=>actor(req,async q=>{
  const {id}=parse(C.IdParam,req.params),b=parse(C.M03BuildRequest,req.body),request=cmd(req);
  const bid=C.Id.parse(value(await q(sql`SELECT imbalance.m03_request_build(${id}::uuid,${b.repositoryId}::bigint,${b.repository},${b.commit},${b.entrypoint},${request}::uuid) AS result`)));
  return build(one(await q(sql`SELECT * FROM imbalance.m03_build_projection(${id}::uuid,${bid}::uuid)`)))
 }));
 const base='/api/v1/organizations/:orgId/employments/:employmentId';
 app.get(base+'/execution',req=>actor(req,async q=>{const p=parse(OrgEmp,req.params);return C.M03Execution.parse(value(await q(sql`SELECT imbalance.m03_get_execution(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)))}));
 app.get(base+'/execution/artifacts',req=>actor(req,async q=>{const p=parse(OrgEmp,req.params);return {items:(await q(sql`SELECT * FROM imbalance.m03_list_artifacts(${p.orgId}::uuid,${p.employmentId}::uuid)`)).map(r=>C.M03ArtifactSummary.parse({id:r.id,artifactDigest:r.artifact_digest,sourceCommit:r.source_commit,sdkRevision:1,runtime:'node24'}))}}));
 app.post(base+'/execution/prepare',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),b=parse(C.M03ExecutionPrepare,req.body),request=cmd(req);
  const id=C.Id.parse(value(await q(sql`SELECT imbalance.m03_prepare_execution(${p.orgId}::uuid,${p.employmentId}::uuid,${b.artifactId}::uuid,${b.artifactDigest},${b.versionId}::uuid,${b.versionFingerprint},${b.employmentRevision},${b.deploymentRevision},${b.previousPinId}::uuid,${JSON.stringify([...b.grants].sort())}::jsonb,${JSON.stringify(b.budgets)}::jsonb,${request}::uuid) AS result`)));
  return C.M03ExecutionIntent.parse(value(await q(sql`SELECT imbalance.m03_execution_intent(${p.orgId}::uuid,${p.employmentId}::uuid,${id}::uuid) AS result`)))
 }));
 app.post(base+'/execution/confirm',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),b=parse(C.M03ExecutionConfirm,req.body),request=cmd(req);
  await q(sql`SELECT imbalance.m03_confirm_execution(${p.orgId}::uuid,${p.employmentId}::uuid,${b.intentId}::uuid,${request}::uuid)`);
  return C.M03Execution.parse(value(await q(sql`SELECT imbalance.m03_get_execution(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)))
 }));
 app.get(base+'/tasks',req=>actor(req,async q=>{const p=parse(OrgEmp,req.params);return {items:z.array(C.M03TaskSummary).parse((await q(sql`SELECT imbalance.m03_list_tasks(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)).map(r=>r.result))}}));
 app.post(base+'/tasks',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),b=parse(C.M03TaskInput,req.body);if(cmd(req)!==b.eventId)throw new Fault('INVALID_INPUT');
  const id=C.Id.parse(value(await q(sql`SELECT imbalance.m03_enqueue(${p.orgId}::uuid,${p.employmentId}::uuid,${b.pinId}::uuid,${b.eventId}::uuid,${b.kind},${JSON.stringify(b.payload)}::jsonb) AS result`)));
  return C.M03TaskDetail.parse(value(await q(sql`SELECT imbalance.m03_task_detail(${p.orgId}::uuid,${p.employmentId}::uuid,${id}::uuid) AS result`)))
 }));
 app.get(base+'/tasks/:taskId',req=>actor(req,async q=>{const p=parse(TaskParam,req.params);return C.M03TaskDetail.parse(value(await q(sql`SELECT imbalance.m03_task_detail(${p.orgId}::uuid,${p.employmentId}::uuid,${p.taskId}::uuid) AS result`)))}));
 app.post(base+'/tasks/:taskId/cancel',req=>actor(req,async q=>{const p=parse(TaskParam,req.params);cmd(req);parse(C.Empty,req.body);return {cancelled:z.boolean().parse(value(await q(sql`SELECT imbalance.m03_cancel(${p.orgId}::uuid,${p.employmentId}::uuid,${p.taskId}::uuid) AS result`)))}}));
 app.get(base+'/schedules',req=>actor(req,async q=>{const p=parse(OrgEmp,req.params);return {items:z.array(C.M03Schedule).parse((await q(sql`SELECT imbalance.m03_list_schedules(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)).map(r=>r.result))}}));
 app.post(base+'/schedules',req=>actor(req,async q=>{
  const p=parse(OrgEmp,req.params),b=parse(C.M03ScheduleInput,req.body);if(cmd(req)!==b.eventId)throw new Fault('INVALID_INPUT');
  const id=C.Id.parse(value(await q(sql`SELECT imbalance.m03_schedule(${p.orgId}::uuid,${p.employmentId}::uuid,${b.pinId}::uuid,${b.eventId}::uuid,${b.firstAt}::timestamptz,${b.intervalSeconds},${JSON.stringify(b.payload)}::jsonb) AS result`)));
  const items=z.array(C.M03Schedule).parse((await q(sql`SELECT imbalance.m03_list_schedules(${p.orgId}::uuid,${p.employmentId}::uuid) AS result`)).map(r=>r.result));const result=items.find(i=>i.id===id);if(!result)throw new Fault('INTERNAL');return result
 }));
 app.post(base+'/schedules/:scheduleId/cancel',req=>actor(req,async q=>{const p=parse(ScheduleParam,req.params);cmd(req);parse(C.Empty,req.body);return {cancelled:z.boolean().parse(value(await q(sql`SELECT imbalance.m03_cancel_schedule(${p.orgId}::uuid,${p.employmentId}::uuid,${p.scheduleId}::uuid) AS result`)))}}));
}
