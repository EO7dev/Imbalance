import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import type {Api} from './api';
import {isDeterministicRejection,RequestError} from './api';

const errors:Record<string,string>={UNAUTHENTICATED:'Your session expired.',FORBIDDEN:'You do not have permission for this operation.',NOT_FOUND:'This record is not available to you.',INVALID_INPUT:'Check the required fields and supported values.',CONFLICT:'The server state conflicts with this request. Refresh and review.',STALE_REVISION:'The revision changed. Refresh and prepare a new approval.',INVALID_TRANSITION:'This state transition is unavailable.',IDEMPOTENCY_CONFLICT:'The earlier request does not match. Inspect server state.',PILOT_LIMIT:'The pilot limit has been reached.',UNAVAILABLE:'Execution or another required service is unavailable. Do not assume the operation succeeded.'};
const safeError=(error:unknown)=>error instanceof RequestError?errors[error.code]??'The server could not confirm the operation.':error instanceof z.ZodError?'The server response did not match the supported contract.':'The request could not be confirmed.';
const date=(value:string)=>new Date(value).toLocaleString();
function LazySection({title,children,openRequest=0}:{title:string;children:ReactNode;openRequest?:number}){
 const [open,setOpen]=useState(false);const trigger=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(openRequest===0)return;setOpen(true);trigger.current?.focus({preventScroll:true});trigger.current?.scrollIntoView({block:'start',behavior:'auto'});},[openRequest]);
 // Mount only the selected scope; no eager inventory calls or shared polling.
 return <section className="m03-section"><button ref={trigger} type="button" className="secondary" aria-expanded={open} onClick={()=>setOpen(x=>!x)}>{open?'Close '+title:title}</button>{open&&children}</section>;
}
function useRead<T>(api:Api,path:string,schema:z.ZodType<T>){
 return useQuery({queryKey:['m03',path],queryFn:({signal})=>api(path,schema,{signal}),retry:false,refetchOnWindowFocus:false});
}
function ReadStatus({pending,error,refresh,refreshing}:{pending:boolean;error:unknown;refresh:()=>void;refreshing:boolean}){
 return <><button type="button" className="secondary" disabled={refreshing} onClick={refresh}>{refreshing?'Refreshing…':'Refresh server state'}</button>{pending&&<p role="status" className="muted">Loading…</p>}{error!==null&&error!==undefined&&<p role="alert" className="error">{safeError(error)}</p>}</>;
}
// Mutations never automatically retry. Acknowledgement is not durable success;
// read back only, lock on ambiguity until user has inspected current state.
function useCommand(read:()=>Promise<void>){
 const running=useRef(false),locked=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
 async function run<T>(action:(key:string)=>Promise<T>,after:(value:T)=>void){
  if(running.current||locked.current)return;
  running.current=true;setBusy(true);setError(null);setNotice(null);
  try{const result=await action(crypto.randomUUID());after(result);await read();}
  catch(e){if(isDeterministicRejection(e)){setError(safeError(e));try{await read();}catch{locked.current=true;setUncertain(true);}}
   else{locked.current=true;setUncertain(true);setError(safeError(e)+' Outcome unknown. Inspect current records before deciding whether to submit another request. If you leave or reload this panel, review the server state before resubmitting.');}}
  finally{running.current=false;setBusy(false);}
 }
 async function reconcile(){if(running.current)return;running.current=true;setBusy(true);setError(null);setNotice(null);try{await read();locked.current=false;setUncertain(false);setNotice('Server state refreshed. Inspect the records before submitting any new request.');}catch(e){setError(safeError(e));}finally{running.current=false;setBusy(false)}}
 return {busy,uncertain,disabled:busy||uncertain,error,notice,setNotice,setError,run,reconcile};
}
function CommandFeedback({command}:{command:ReturnType<typeof useCommand>}){
 return <>{command.error&&<p role="alert" className="error">{command.error}</p>}{command.notice&&<p role="status" className="muted">{command.notice}</p>}{command.uncertain&&<button disabled={command.busy} type="button" className="secondary" onClick={()=>void command.reconcile()}>Refresh and inspect execution state</button>}</>;
}

const BuildList=z.strictObject({items:z.array(C.M03Build).max(100)});
const ArtifactList=z.strictObject({items:z.array(C.M03ArtifactSummary).max(100)});
const TaskList=z.strictObject({items:z.array(C.M03TaskSummary).max(128)});
const ScheduleList=z.strictObject({items:z.array(C.M03Schedule).max(128)});
const buildReasons:Record<string,string>={github_authorization_required:'GitHub repository authorization required.',sandbox_verification_required:'Sandbox isolation and build verification required.',build_failed:'Package build failed. No executable artifact is available.',outcome_unknown:'Build outcome unknown. Reconciliation required.'};
function BuildCard({build}:{build:C.M03Build}){
 return <article className="m02-card" aria-label={'Artifact build '+build.id}><div className="m02-title"><strong className="break">{build.repository}</strong><span className="m02-tag">{build.status}</span></div>
  <p className="muted break">Commit: <code>{build.commit}</code> · Repository ID {build.repositoryId}</p><p className="muted break">Entrypoint: {build.entrypoint}</p><p className="muted">Requested {date(build.createdAt)}</p>
  {build.reason&&<p className="error">{buildReasons[build.reason]??'Package verification blocked.'}</p>}{build.artifactId&&build.artifactDigest&&<p className="break">Artifact ID: <code>{build.artifactId}</code><br/>Digest: <code>{build.artifactDigest}</code></p>}
  <p className="muted">{build.status==='ready'&&build.artifactId&&build.artifactDigest?'Registered immutable artifact. Employer approval and live runtime verification are separate requirements.':'This build has not established executable readiness.'}</p></article>;
}
function BuildPanel({api,agentId}:{api:Api;agentId:string}){
 const path=`/studio/agents/${agentId}/artifact-builds`;
 const query=useRead(api,path,BuildList);const command=useCommand(async()=>{await query.refetch({throwOnError:true});});
 const [source,setSource]=useState({repositoryId:'',repository:'',commit:'',entrypoint:''});
 const fields=[['repositoryId','Repository ID',20],['repository','GitHub owner/repository',201],['commit','Exact commit SHA',40],['entrypoint','Node entrypoint',240]] as const;
 function submit(){
  const body=C.M03BuildRequest.safeParse({...source,repositoryId:source.repositoryId.trim()===''?NaN:Number(source.repositoryId)});
  if(!body.success){command.setError('Check the numeric repository ID, owner/repository, full 40-character commit SHA and relative entrypoint.');return;}
  void command.run(key=>api(path,C.M03Build,{method:'POST',body:body.data,key}),result=>{
   if(result.agentId!==agentId||result.repositoryId!==body.data.repositoryId||result.repository!==body.data.repository||result.commit!==body.data.commit||result.entrypoint!==body.data.entrypoint)throw new Error('Build acknowledgement mismatch');
   command.setNotice('Build request recorded. Review the actual status; this is not authorization to execute.');
  });
 }
 return <div aria-label="Executable artifact management"><h3>Executable artifacts</h3><p className="muted">Register creator-owned Node.js source at an exact immutable GitHub commit. Repository ownership and isolated build verification are required. Never paste secrets or access tokens here.</p>
  <form onSubmit={e=>{e.preventDefault();submit();}} autoComplete="off">{fields.map(([field,label,max])=><label key={field}>{label}<input required maxLength={max} inputMode={field==='repositoryId'?'numeric':'text'} spellCheck={false} value={source[field]} disabled={command.disabled} onChange={e=>setSource(prev=>({...prev,[field]:e.target.value}))}/></label>)}<button disabled={command.disabled||!query.data||!!query.error||query.data.items.some(b=>b.agentId!==agentId)}>Request isolated package build</button></form>
  <CommandFeedback command={command}/><ReadStatus pending={query.isPending} error={query.error} refreshing={query.isFetching} refresh={()=>void query.refetch()}/>
  {!query.error&&query.data&&<>{query.data.items.length===0&&<p className="muted">No package builds registered.</p>}{query.data.items.filter(b=>b.agentId===agentId).map(b=><BuildCard key={b.id} build={b}/>)}{query.data.items.some(b=>b.agentId!==agentId)&&<p role="alert" className="error">Unexpected artifact scope. Refusing to display those records.</p>}</>}
 </div>;
}
export function AgentArtifacts({api,agentId,openRequest=0}:{api:Api;agentId:string;openRequest?:number}){return <LazySection openRequest={openRequest} title="Manage executable artifacts"><BuildPanel api={api} agentId={agentId}/></LazySection>}

const budgetFields=[['maxCostMicros','Maximum cost (USD micros)',100000000],['maxTokens','Maximum tokens',10000000],['maxToolCalls','Maximum tool calls',10000],['maxSeconds','Maximum execution seconds',86400],['maxComputeSeconds','Maximum compute resource-seconds',345600],['maxStorageBytes','Maximum storage bytes',104857600]] as const;
const zeroBudget:C.M03Budget={maxCostMicros:0,maxTokens:0,maxToolCalls:0,maxSeconds:0,maxComputeSeconds:0,maxStorageBytes:0};
function BudgetDisplay({value}:{value:C.M03Budget}){return <dl className="m02-limits">{budgetFields.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{value[key].toLocaleString()}</dd></div>)}</dl>}
function GrantCheck({checked,disabled,onChange,children}:{checked:boolean;disabled:boolean;onChange:(v:boolean)=>void;children:ReactNode}){return <label className="m02-check"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{children}</span></label>}
function sameRequest(a:C.M03ExecutionPrepare,b:C.M03ExecutionPrepare){return a.artifactId===b.artifactId&&a.artifactDigest===b.artifactDigest&&a.versionId===b.versionId&&a.versionFingerprint===b.versionFingerprint&&a.employmentRevision===b.employmentRevision&&a.deploymentRevision===b.deploymentRevision&&a.previousPinId===b.previousPinId&&a.grants.length===b.grants.length&&a.grants.every(g=>b.grants.includes(g))&&budgetFields.every(([k])=>a.budgets[k]===b.budgets[k])}
function ExecutionApproval({api,base,deployment,current,refresh}:{api:Api;base:string;deployment:C.Deployment;current:C.M03Execution;refresh:()=>Promise<void>}){
 const artifacts=useRead(api,base+'/execution/artifacts',ArtifactList);
 const [artifactId,setArtifact]=useState(''),[grants,setGrants]=useState<C.ToolId[]>([]),[budgets,setBudgets]=useState<C.M03Budget>(zeroBudget),[intent,setIntent]=useState<C.M03ExecutionIntent|null>(null),[approved,setApproved]=useState(false);
 const command=useCommand(refresh);
 const selected=!artifacts.error?artifacts.data?.items.find(a=>a.id===artifactId):undefined;
 const parsed=C.M03ExecutionPrepare.safeParse({artifactId:selected?.id,artifactDigest:selected?.artifactDigest,versionId:deployment.versionId,versionFingerprint:deployment.fingerprint,employmentRevision:deployment.employmentRevision,deploymentRevision:deployment.revision,previousPinId:current.pin?.id??null,grants,budgets});
 const clear=()=>{setIntent(null);setApproved(false)};
 const valid=!!intent&&parsed.success&&sameRequest(intent,parsed.data)&&intent.consumedAt===null&&Date.parse(intent.expiresAt)>Date.now()&&deployment.status==='configured';
 function prepare(){clear();if(!parsed.success||deployment.status!=='configured'){command.setError('Select an exact artifact, current configuration and valid limits.');return;}const body=parsed.data;
  void command.run(key=>api(base+'/execution/prepare',C.M03ExecutionIntent,{method:'POST',body,key}),result=>{if(!sameRequest(body,result)||result.consumedAt!==null||Date.parse(result.expiresAt)<=Date.now())throw new Error('Execution approval mismatch');setIntent(result);command.setNotice('Review the exact artifact, version, grants and limits before confirming.');});}
 function confirm(){if(!intent||!valid||!approved||Date.parse(intent.expiresAt)<=Date.now())return;const exact=intent;clear();void command.run(key=>api(base+'/execution/confirm',C.M03Execution,{method:'POST',body:C.M03ExecutionConfirm.parse({intentId:exact.id}),key}),result=>{const pin=result.pin;if(!pin||pin.artifactId!==exact.artifactId||pin.artifactDigest!==exact.artifactDigest||pin.versionId!==exact.versionId||pin.versionFingerprint!==exact.versionFingerprint||pin.employmentRevision!==exact.employmentRevision||pin.deploymentRevision!==exact.deploymentRevision||pin.grants.length!==exact.grants.length||pin.grants.some(g=>!exact.grants.includes(g))||budgetFields.some(([k])=>pin.budgets[k]!==exact.budgets[k]))throw new Error('Execution pin mismatch');command.setNotice('Exact execution approval acknowledged. Runtime may still be unavailable; inspect server status.');});}
 return <div><h4>Approve executable deployment</h4><p className="muted">Only immutable, verified artifacts can be selected. Limits are total lifetime ceilings for this pin, not daily allowances or automatic renewals. No capability is granted by default.</p>
  <ReadStatus pending={artifacts.isPending} error={artifacts.error} refreshing={artifacts.isFetching} refresh={()=>{clear();void artifacts.refetch()}}/>
  {!artifacts.error&&artifacts.data&&<form onSubmit={e=>{e.preventDefault();prepare()}}><label>Verified artifact<select value={artifactId} disabled={command.disabled} onChange={e=>{clear();setArtifact(e.target.value)}}><option value="">Choose exact artifact</option>{artifacts.data.items.map(a=><option key={a.id} value={a.id}>{a.sourceCommit.slice(0,12)} · {a.artifactDigest.slice(0,12)}</option>)}</select></label>
  {selected&&<p className="break">Digest: <code>{selected.artifactDigest}</code></p>}
  <fieldset disabled={command.disabled}><legend>Requested capability grants</legend>{deployment.grants.map(g=><GrantCheck key={g} checked={grants.includes(g)} disabled={command.disabled} onChange={on=>{clear();setGrants(prev=>on?[...prev,g]:prev.filter(x=>x!==g))}}>{g}</GrantCheck>)}</fieldset>
  <fieldset disabled={command.disabled}><legend>Lifetime hard ceilings</legend><div className="m02-grid">{budgetFields.map(([field,label,max])=><label key={field}>{label}<input type="number" min={0} max={max} step={1} required value={Number.isNaN(budgets[field])?'':budgets[field]} onChange={e=>{clear();setBudgets(prev=>({...prev,[field]:e.target.value===''?NaN:Number(e.target.value)}))}}/></label>)}</div></fieldset>
  <button disabled={command.disabled||!parsed.success}>Prepare execution approval</button></form>}
  {intent&&<div className="m02-card" aria-label="Exact execution approval"><strong>Exact executable deployment approval</strong><p className="break">Artifact: <code>{intent.artifactId}</code><br/>Digest: <code>{intent.artifactDigest}</code><br/>Version: <code>{intent.versionId}</code><br/>Fingerprint: <code>{intent.versionFingerprint}</code></p><p>Employment revision {intent.employmentRevision} · configuration revision {intent.deploymentRevision}</p><p className="break">Grants: {intent.grants.join(', ')||'None'}</p><BudgetDisplay value={intent.budgets}/><p className="muted">One use · expires {date(intent.expiresAt)}. Runtime remains separately gated.</p><GrantCheck checked={approved&&valid} disabled={!valid||command.disabled} onChange={setApproved}>I approve this exact artifact, immutable version, grants and lifetime limits.</GrantCheck><button type="button" disabled={!approved||!valid||command.disabled} onClick={confirm}>Confirm execution approval</button> <button type="button" className="secondary" onClick={clear} disabled={command.busy}>Discard approval</button></div>}
  <CommandFeedback command={command}/>
 </div>;
}
function TaskDetailPanel({api,base,id}:{api:Api;base:string;id:string}){
 const q=useRead(api,base+'/tasks/'+id,C.M03TaskDetail);const item=q.error?undefined:q.data;
 return <div className="m02-card"><ReadStatus pending={q.isPending} error={q.error} refreshing={q.isFetching} refresh={()=>void q.refetch()}/>{item&&item.id===id&&<><p className="break">Task <code>{item.id}</code> · {item.state}</p><h4>Assignment input</h4><pre>{JSON.stringify(item.payload,null,2)}</pre>
  <h4>Execution receipts and costs</h4>{item.runs.length===0&&<p className="muted">No run recorded.</p>}{item.runs.map(run=><div className="m02-card" key={run.id}><strong className="break">Run {run.id} · {run.state}</strong><p className="break">Artifact: <code>{run.artifactDigest}</code></p><p>Cleanup {run.cleanupConfirmed?'confirmed':'not confirmed'}</p><strong>Reserved</strong><BudgetDisplay value={run.reserved}/><strong>Usage</strong>{run.usage?<BudgetDisplay value={run.usage}/>:<p className="error">Actual usage not confirmed.</p>}</div>)}
  <h4>Progress</h4>{item.progress.length===0&&<p className="muted">No progress reported.</p>}{item.progress.map(p=><p className="break m02-preserve" key={`${p.runId}:${p.ordinal}`}>{p.ordinal}. {p.message}</p>)}
  <h4>Deliverables</h4>{item.deliverables.length===0&&<p className="muted">No deliverables submitted.</p>}{item.deliverables.map(d=><article className="m02-card" key={`${d.runId}:${d.ordinal}`}><strong className="break">{d.name}</strong><p className="error">Submitted by agent · not independently verified</p><p className="muted break">Digest: <code>{d.digest}</code><br/>Run: <code>{d.runId}</code></p><pre>{d.content}</pre></article>)}</>}{item&&item.id!==id&&<p className="error" role="alert">Task identity mismatch.</p>}</div>;
}
function WorkPanel({api,base,current,pinMatches,refreshExecution}:{api:Api;base:string;current:C.M03Execution;pinMatches:boolean;refreshExecution:()=>Promise<void>}){
 const tasks=useRead(api,base+'/tasks',TaskList),schedules=useRead(api,base+'/schedules',ScheduleList);
 const refresh=async()=>{await Promise.all([tasks.refetch({throwOnError:true}),schedules.refetch({throwOnError:true}),refreshExecution()])};
 const command=useCommand(refresh);
 const [objective,setObjective]=useState(''),[criteria,setCriteria]=useState(''),[message,setMessage]=useState(''),[when,setWhen]=useState(''),[interval,setIntervalSeconds]=useState('86400'),[schedulePayload,setSchedulePayload]=useState(''),[selected,setSelected]=useState<string|null>(null);
 const allowed=pinMatches&&current.status==='configured'&&current.runtimeAvailable&&current.pin!==null&&!tasks.isPending&&!tasks.error&&!schedules.isPending&&!schedules.error;
 function addTask(kind:'assignment'|'message'){
  if(!allowed||!current.pin)return;const eventId=crypto.randomUUID();const payload=kind==='assignment'?{objective,acceptanceCriteria:criteria.split('\n').map(s=>s.trim()).filter(Boolean),payload:null}:{message};
  const event=kind==='assignment'?C.M03AssignmentEvent.safeParse({kind,eventId,taskId:eventId,...payload}):C.M03MessageEvent.safeParse({kind,eventId,taskId:eventId,...payload});
  const body=C.M03TaskInput.safeParse({pinId:current.pin.id,eventId,kind,payload});
  if(!event.success||!body.success){command.setError('Check the work description and acceptance criteria.');return;}
  let dispatchedId:string|null=null;void command.run(key=>{dispatchedId=key;return api(base+'/tasks',C.M03TaskDetail,{method:'POST',body:{...body.data,eventId:key},key})},result=>{if(result.eventId!==dispatchedId||result.pinId!==body.data.pinId||result.kind!==kind)throw new Error('Task acknowledgement mismatch');command.setNotice('Work submission acknowledged. Inspect its current run status.');if(kind==='assignment'){setObjective('');setCriteria('')}else setMessage('')});
 }
 function addSchedule(){if(!allowed||!current.pin)return;const time=new Date(when);if(!Number.isFinite(time.valueOf())||time.valueOf()<=Date.now()){command.setError('Choose a valid future local date and time.');return;}const eventId=crypto.randomUUID();const body=C.M03ScheduleInput.safeParse({pinId:current.pin.id,eventId,firstAt:time.toISOString(),intervalSeconds:Number(interval),payload:{instruction:schedulePayload}});if(!body.success||schedulePayload.trim()===''){command.setError('Check the schedule fields and instruction.');return;}let dispatchedId:string|null=null;void command.run(key=>{dispatchedId=key;return api(base+'/schedules',C.M03Schedule,{method:'POST',body:{...body.data,eventId:key},key})},result=>{if(result.pinId!==body.data.pinId||result.eventId!==dispatchedId||result.intervalSeconds!==body.data.intervalSeconds)throw new Error('Schedule acknowledgement mismatch');command.setNotice('Schedule acknowledged. Future work remains subject to current authorization and runtime availability.');setSchedulePayload('')});}
 function cancel(kind:'tasks'|'schedules',id:string){if(!window.confirm(kind==='tasks'?'Request cancellation? External work may already be underway; cancellation is not proof of cleanup.':'Cancel this schedule? Existing tasks remain separate.'))return;void command.run(key=>api(`${base}/${kind}/${id}/cancel`,z.strictObject({cancelled:z.boolean()}),{method:'POST',body:{},key}),result=>command.setNotice(result.cancelled?'Cancellation acknowledged. Review current status.':'No cancellation was confirmed. Review current status.'));}
 return <section aria-label="Work and schedules"><h4>Assign work</h4>{!allowed&&<p className="error">Execution is not authorized for new work. A current approved pin, verified runtime and readable server state are required.</p>}
  <form onSubmit={e=>{e.preventDefault();addTask('assignment')}}><label>Assignment objective<textarea required maxLength={4096} value={objective} disabled={!allowed||command.disabled} onChange={e=>setObjective(e.target.value)}/></label><label>Acceptance criteria (one per line)<textarea required maxLength={8192} value={criteria} disabled={!allowed||command.disabled} onChange={e=>setCriteria(e.target.value)}/></label><button disabled={!allowed||command.disabled}>Submit assignment</button></form>
  <h4>Message agent</h4><form onSubmit={e=>{e.preventDefault();addTask('message')}}><label>Message<textarea required maxLength={8192} value={message} disabled={!allowed||command.disabled} onChange={e=>setMessage(e.target.value)}/></label><button disabled={!allowed||command.disabled}>Send message</button></form>
  <h4>Recurring work</h4><form onSubmit={e=>{e.preventDefault();addSchedule()}}><label>First occurrence (local time)<input type="datetime-local" required value={when} disabled={!allowed||command.disabled} onChange={e=>setWhen(e.target.value)}/></label><label>Interval (seconds)<input type="number" required min={60} max={604800} step={1} value={interval} disabled={!allowed||command.disabled} onChange={e=>setIntervalSeconds(e.target.value)}/></label><label>Scheduled instruction<textarea required maxLength={8192} value={schedulePayload} disabled={!allowed||command.disabled} onChange={e=>setSchedulePayload(e.target.value)}/></label><p className="muted">No missed-occurrence catch-up. Confirm the displayed local date before creating.</p><button disabled={!allowed||command.disabled}>Create schedule</button></form>
  <CommandFeedback command={command}/><h4>Assignments and messages</h4><ReadStatus pending={tasks.isPending} error={tasks.error} refreshing={tasks.isFetching} refresh={()=>void tasks.refetch()}/>
  {!tasks.error&&tasks.data&&<>{tasks.data.items.length===0&&<p className="muted">No tasks.</p>}{tasks.data.items.map(task=><div className="m02-card" key={task.id}><strong className="break">{task.kind} · {task.state}</strong><p className="muted break">{task.id} · {date(task.updatedAt)}</p>{task.cancelRequested&&<p>Cancellation requested; cleanup may still be pending.</p>}<button type="button" className="secondary" aria-expanded={selected===task.id} onClick={()=>setSelected(prev=>prev===task.id?null:task.id)}>{selected===task.id?'Close task details':'Inspect task'}</button>{(task.state==='queued'||task.state==='running')&&!task.cancelRequested&&<button type="button" className="secondary" disabled={command.disabled} onClick={()=>cancel('tasks',task.id)}>Cancel task</button>}{selected===task.id&&<TaskDetailPanel key={`${task.id}:${task.updatedAt}:${task.cancelRequested}`} api={api} base={base} id={task.id}/>}</div>)}</>}
  <h4>Schedules</h4><ReadStatus pending={schedules.isPending} error={schedules.error} refreshing={schedules.isFetching} refresh={()=>void schedules.refetch()}/>{!schedules.error&&schedules.data&&<>{schedules.data.items.length===0&&<p className="muted">No schedules.</p>}{schedules.data.items.map(s=><div key={s.id} className="m02-card"><strong>{s.active?'Scheduled':'Inactive'}</strong><p className="break">{s.id}</p><p className="muted">Next {date(s.nextAt)} · every {s.intervalSeconds} seconds</p>{s.active&&<button type="button" className="secondary" disabled={command.disabled} onClick={()=>cancel('schedules',s.id)}>Cancel schedule</button>}</div>)}</>}
  <h4>Privileged actions</h4><p className="muted">External tool dispatch requires independently verified authority and an available connector. No privileged-action approvals are enabled in this interface.</p>
 </section>;
}
function ExecutionPanel({api,employment}:{api:Api;employment:C.Employment}){
 const base=`/organizations/${employment.organizationId}/employments/${employment.id}`;
 const execution=useRead(api,base+'/execution',C.M03Execution),configuration=useRead(api,base+'/deployment',C.Deployment);
 const current=execution.error?undefined:execution.data;
 const deploy=!configuration.error&&configuration.data?.employmentId===employment.id&&configuration.data.organizationId===employment.organizationId&&configuration.data.deploymentId===employment.deploymentId&&configuration.data.employmentRevision===employment.revision?configuration.data:undefined;
 const refresh=async()=>{await Promise.all([execution.refetch({throwOnError:true}),configuration.refetch({throwOnError:true})]);};
 const pinMatches=!!current?.pin&&!!deploy&&employment.status==='active'&&deploy.status==='configured'&&current.pin.employmentRevision===employment.revision&&current.pin.deploymentRevision===deploy.revision&&current.pin.versionId===deploy.versionId&&current.pin.versionFingerprint===deploy.fingerprint&&current.pin.grants.every(g=>deploy.grants.includes(g));
 return <div aria-label="Employment execution"><h3>Execution and work</h3><p className="muted">Configuration-only versions remain inert. Execution is not active merely because an employer approved a version.</p><ReadStatus pending={execution.isPending||configuration.isPending} error={execution.error??configuration.error} refreshing={execution.isFetching||configuration.isFetching} refresh={()=>void refresh().catch(()=>undefined)}/>
 {current&&<><p role="status">Execution status: {current.status}</p><p className={current.runtimeAvailable?'muted':'error'}>{current.runtimeAvailable?'Runtime availability reported by server; each operation still requires current authority.':'Runtime unavailable. No execution is authorized by this status.'}</p>{current.blocker&&<p className="muted break">Blocking reason: {current.blocker}</p>}{current.pin&&<div className="m02-card" aria-label="Current execution pin"><p className="break">Artifact <code>{current.pin.artifactId}</code><br/>Digest <code>{current.pin.artifactDigest}</code></p><p className="break">Version fingerprint <code>{current.pin.versionFingerprint}</code></p><p>Grants: {current.pin.grants.join(', ')||'None'}</p><BudgetDisplay value={current.pin.budgets}/></div>}
 {deploy?.status==='configured'&&employment.status==='active'&&<ExecutionApproval key={`${deploy.revision}:${deploy.employmentRevision}:${current.pin?.id??'none'}`} api={api} base={base} deployment={deploy} current={current} refresh={refresh}/>}
 <WorkPanel api={api} base={base} current={current} pinMatches={pinMatches} refreshExecution={refresh}/></>}
 </div>;
}
export function EmploymentExecution({api,employment,owner}:{api:Api;employment:C.Employment;owner:boolean}){return owner?<LazySection title="Manage execution and work"><ExecutionPanel key={`${employment.id}:${employment.revision}`} api={api} employment={employment}/></LazySection>:null}
