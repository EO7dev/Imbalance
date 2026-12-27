import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link,useParams,useSearchParams} from 'react-router-dom';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {listSchema,isDeterministicRejection} from './api';
import type {Api} from './api';
import {EmployeeConfiguration} from './m02';
import {EmploymentExecution} from './m03';
import {EmploymentManagedTools} from './m04';
import {EmploymentLearning} from './m05';
import {EmploymentTrust} from './m06';
import {useWorkspaceEvents} from './m07-stream';
import {usePwaStatus} from './pwa';

const errorText=(e:unknown)=>e instanceof Error?e.message:'Request unavailable.';
const date=(s:string)=>new Date(s).toLocaleString();
const money=(micros:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6}).format(micros/1_000_000);
function clockValue(minute:number|null){return minute===null?'':String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');}
function clockMinutes(value:string){if(value==='')return null;const m=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);return m?Number(m[1])*60+Number(m[2]):null;}
const labels={queued:'Queued — not executed',running:'Executing',submitted:'Submitted — outcome not independently verified',failed:'Failed',cancelled:'Cancelled',reconciliation_required:'Reconciliation required'} as const;
const TaskList=z.strictObject({items:z.array(C.M03Schedule).max(100)});
type Dashboard=z.infer<typeof C.M07Dashboard>;
type Parent=z.infer<typeof C.M07Parent>;
type Tab='Home'|'Chat'|'Work'|'Employee'|'Notifications';
type Command={label:string;send:()=>Promise<unknown>;done:()=>void;acknowledgement?:(result:unknown)=>string};
function requireMatch(value:boolean){if(!value)throw new Error('Server acknowledgement did not match the exact request.');}
function sameParent(a:Parent|null,b:Parent|null){return a===null?b===null:b!==null&&a.taskId===b.taskId&&a.runId===b.runId&&a.ordinal===b.ordinal&&a.digest===b.digest;}
function inboxSchema(base:string){return C.M07Inbox.refine(v=>v.items.every(event=>event.employmentId===base.split('/').at(-1)));}
function useCommand(online:boolean,refresh:()=>Promise<unknown>){
 const [busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[message,setMessage]=useState(''),[failure,setFailure]=useState(false);
 const locked=useRef(false);
 async function run(command:Command,wasUncertain=false){
  if(locked.current)return;
  if(!online||!navigator.onLine){setMessage('Offline. Nothing was submitted by this attempt.');setFailure(true);return;}
  locked.current=true;setBusy(true);setMessage('');
  try{
   const result=await command.send();
   const notice=command.acknowledgement?.(result)??'Request acknowledged. Current records refreshed.';
   command.done();setPending(null);
   try{await refresh();setMessage(notice);setFailure(false);}catch{setMessage('Request acknowledged, but current records could not be refreshed. Refresh before making another request.');setFailure(true);}
  }catch(e){
   const uncertain=wasUncertain||!isDeterministicRejection(e);
   setPending(uncertain?command:null);setFailure(true);
   setMessage(uncertain?'Submission outcome unknown. Inspect current records before reconciling the exact request; do not submit a new request.':errorText(e));
  }finally{locked.current=false;setBusy(false);}
 }
 return {busy,pending,message,failure,start:(command:Command)=>{if(!pending)void run(command);},reconcile:()=>{
  if(pending&&window.confirm('Reconcile the exact original request with its original idempotency key? Its earlier outcome is unknown.'))void run(pending,true);
 }};
}
type CommandState=ReturnType<typeof useCommand>;
function ReadState({pending,error}:{pending:boolean;error:unknown}){return <>{pending&&<p role="status">Loading records…</p>}{!!error&&<p role="alert" className="error">{errorText(error)}</p>}</>}
function useRead<T>(api:Api,base:string,path:string,schema:z.ZodType<T>,online:boolean){
 return useQuery({queryKey:['m07',base,path],queryFn:({signal})=>api(base+path,schema,{signal}),enabled:online,networkMode:'always',retry:false,refetchOnWindowFocus:false});
}
export function EmployeeWorkspaceRoute({api,token}:{api:Api;token:string}){
 const {orgId,employmentId}=useParams();
 if(!C.Id.safeParse(orgId).success||!C.Id.safeParse(employmentId).success)return <p role="alert">Workspace unavailable.</p>;
 return <ScopedWorkspace key={orgId+':'+employmentId} api={api} token={token} orgId={orgId!} employmentId={employmentId!}/>;
}
function ScopedWorkspace({api,token,orgId,employmentId}:{api:Api;token:string;orgId:string;employmentId:string}){
 const {online}=usePwaStatus();
 const path='/organizations/'+orgId;
 const org=useQuery({queryKey:['m07-owner',orgId],queryFn:async({signal})=>{const record=await api(path,C.Organization,{signal});if(record.id!==orgId)throw new Error('Workspace unavailable.');return record},enabled:online,networkMode:'always',retry:false});
 const emps=useQuery({queryKey:['m07-employments',orgId,employmentId],queryFn:async({signal})=>{
  let after:string|null=null;const cursors=new Set<string>();
  for(let page=0;page<8;page++){
   const result:{items:C.Employment[];next:string|null}=await api(path+'/employments'+(after?'?after='+encodeURIComponent(after):''),listSchema(C.Employment),{signal});
   if(result.items.length>50||result.items.some(e=>e.organizationId!==orgId)||new Set(result.items.map(e=>e.id)).size!==result.items.length)throw new Error('Workspace unavailable.');
   if(result.items.some(e=>e.id===employmentId)||!result.next)return result;
   if(cursors.has(result.next))throw new Error('Workspace unavailable.');cursors.add(result.next);after=result.next;
  }throw new Error('Workspace unavailable.');
 },enabled:online&&!org.error&&org.data?.role==='owner',networkMode:'always',retry:false});
 const employment=!emps.error&&emps.data?.items.find(e=>e.id===employmentId&&e.organizationId===orgId);
 if(!online&&!employment)return <p role="alert" className="error">Offline. Workspace records are hidden; no requests can be submitted. Reconnect to review authoritative records.</p>;
 if(org.isPending||(!org.error&&org.data?.role==='owner'&&emps.isPending))return <p role="status">Checking workspace authority…</p>;
 if(org.error||org.data?.role!=='owner'||!employment||emps.error)return <p role="alert">Workspace unavailable.</p>;
 return <EmployeeWorkspace api={api} token={token} employment={employment} organization={org.data.name}/>;
}
function EmployeeWorkspace({api,token,employment,organization}:{api:Api;token:string;employment:C.Employment;organization:string}){
 const {online}=usePwaStatus(),qc=useQueryClient();
 const orgId=employment.organizationId,base='/organizations/'+orgId+'/employments/'+employment.id;
 const [snapshotVerified,setSnapshotVerified]=useState(false);
 useEffect(()=>{if(!online)setSnapshotVerified(false);},[online]);
 const [params]=useSearchParams();const workView=params.get('view')==='work';const parsedTask=C.Id.safeParse(params.get('task'));
 const [tab,setTab]=useState<Tab>(workView?'Work':'Home'),[parent,setParent]=useState<Parent|null>(null),[draft,setDraft]=useState(''),[selected,setSelected]=useState<string|null>(workView&&parsedTask.success?parsedTask.data:null);
 const dashboard=useRead(api,base,'/workspace',C.M07Dashboard,online);
 const refetch=async(signal?:AbortSignal)=>{
  if(signal?.aborted)throw signal.reason;
  const result=await dashboard.refetch({throwOnError:true});
  if(!result.data||result.data.employmentId!==employment.id)throw new Error('Invalid workspace scope.');
  await qc.refetchQueries({queryKey:['m07-owner',orgId],type:'active'},{throwOnError:true});
  await qc.refetchQueries({queryKey:['m07-employments',orgId],type:'active'},{throwOnError:true});
  await qc.refetchQueries({queryKey:['m07',base],type:'active',predicate:q=>q.queryKey[2]!=='/workspace'},{throwOnError:true});
  await qc.refetchQueries({type:'active',predicate:q=>{const [namespace,path]=q.queryKey;return (['m03','m04','m05','m06'].includes(String(namespace))&&typeof path==='string'&&path.startsWith(base+'/'))||(namespace===base+'/deployment');}},{throwOnError:true});
  if(signal?.aborted)throw signal.reason;
  setSnapshotVerified(true);
  return result.data.cursor;
 };
 const live=useWorkspaceEvents({token,orgId,employmentId:employment.id,enabled:online,refresh:refetch});
 const command=useCommand(online,refetch);
 const d=!dashboard.error&&dashboard.data?.employmentId===employment.id?dashboard.data:undefined;
 const pin=d?.execution.pin&&(d.execution.status==='configured'||(d.execution.status==='blocked'&&d.execution.blocker==='sandbox_verification_required'))&&d.execution.pin.employmentRevision===employment.revision&&employment.status==='active'?d.execution.pin:null;
 const blocked=!!command.pending||command.busy||!online||dashboard.isFetching||live.status!=='connected';
 function select(t:Tab){setTab(t);setSelected(null);}
 function followUp(p:Parent){setParent(p);select('Chat');}
 function transition(status:z.infer<typeof C.EmploymentStatus>){
  if(!window.confirm(status==='terminated'?'Terminate this employment permanently?':'Change the employment status?'))return;
  const body={revision:employment.revision,status};
  command.start({label:'Employment status change',send:async()=>{const result=await api(base+'/transition',C.Employment,{method:'POST',body});requireMatch(result.id===employment.id&&result.organizationId===employment.organizationId&&result.status===body.status&&result.revision===body.revision+1);return result;},done:()=>{}});
 }
 const [refreshError,setRefreshError]=useState('');
 if(!online)return <p role="alert" className="error">Offline. Workspace records are hidden; no requests can be submitted. Reconnect to review authoritative records.</p>;
 if(live.status==='denied')return <p role="alert">Workspace unavailable.</p>;
 return <section className="m07-workspace">
  <Link className="m07-link" to={'/org/'+orgId}>← {organization}</Link>
  <div className="eyebrow">EMPLOYEE WORKSPACE</div><h1>{employment.agentName}</h1>
  <p className="muted">Employment: {employment.status} · <span role="status" aria-label="Live synchronization">{live.status}</span></p>
  <div className="row"><button className="secondary" disabled={!online||dashboard.isFetching} onClick={()=>{setRefreshError('');void refetch().catch(e=>setRefreshError(errorText(e)));}}>Refresh workspace</button>
  {live.status!=='connected'&&<button className="secondary" disabled={!online} onClick={live.reconnect}>Reconnect updates</button>}</div>
  {refreshError&&<p role="alert" className="error">{refreshError}</p>}
  {live.status!=='connected'&&<p role="status" className="muted">Live updates interrupted. Read-only values are the last authorized snapshot; wait for reconnection before submitting new work.</p>}
  <>
  <nav className="m07-nav" aria-label="Employee workspace">{(['Home','Chat','Work','Employee','Notifications'] as const).map(t=><button type="button" className="secondary" aria-current={tab===t?'page':undefined} key={t} onClick={()=>select(t)}>{t}</button>)}</nav>
  <ReadState pending={dashboard.isPending} error={dashboard.error}/>
  {command.message&&<p role={command.failure?'alert':'status'} className={command.failure?'error':'muted'}>{command.message}</p>}
  {command.pending&&<div className="panel"><strong>Uncertain: {command.pending.label}</strong><p>No automatic retry. The exact request is retained only while this workspace remains open; inspect records before leaving or reloading.</p><button disabled={!online||command.busy||live.status!=='connected'} onClick={command.reconcile}>Reconcile exact request</button></div>}
  {d&&snapshotVerified&&<><div className="panel m07-runtime" role="status"><strong>{d.execution.runtimeAvailable?'Runtime reported available':'Runtime unavailable'}</strong><p>{d.execution.runtimeAvailable?'Execution requires current authority and a worker.':'Queued requests do not execute until runtime security verification passes. No agent response or work completion is implied.'}</p><span className="muted">Deployment: {d.execution.status}</span></div>
    {tab==='Home'&&<DashboardView d={d} select={select}/>}
    {tab==='Chat'&&<Chat api={api} base={base} online={online} pinId={pin?.id??null} blocked={blocked} command={command} draft={draft} setDraft={setDraft} parent={parent} setParent={setParent} selected={selected} setSelected={setSelected} followUp={followUp}/>}
    {tab==='Work'&&<Work api={api} base={base} online={online} pinId={pin?.id??null} blocked={blocked} command={command} d={d} selected={selected} setSelected={setSelected} followUp={followUp} employment={employment}/>}
    {tab==='Employee'&&<article className="panel" inert={live.status!=='connected'}><h2>Employee management</h2><p className="muted">Manage approved versions, budgets, schedules, authority and professional experience. Only server-authorized changes take effect.</p>
    {employment.status!=='terminated'&&<div className="row"><button disabled={blocked} onClick={()=>transition(employment.status==='active'?'suspended':'active')}>{employment.status==='active'?'Suspend employee':'Restore employee'}</button><button className="secondary" disabled={blocked} onClick={()=>transition('terminated')}>Terminate employee</button></div>}
    <EmployeeConfiguration api={api} employment={employment} owner/><EmploymentExecution api={api} employment={employment} owner/><EmploymentManagedTools api={api} employment={employment}/><EmploymentLearning key={employment.revision} api={api} employment={employment}/><EmploymentTrust key={'trust:'+employment.revision} api={api} employment={employment}/></article>}
    {tab==='Notifications'&&<Notifications api={api} base={base} online={online} blocked={blocked} command={command}/>}
  </>}
  </>
 </section>;
}
function DashboardView({d,select}:{d:Dashboard;select:(t:Tab)=>void}){
 return <div className="panel"><h2>Overview</h2><div className="m07-grid">
 {C.M03TaskState.options.map(state=><div className="m02-card" key={state}><p className="muted">{labels[state]}</p><strong>{d.counts[state]}</strong></div>)}
 <div className="m02-card"><p className="muted">Pending approval proposals</p><strong>{d.approvalProposals}</strong><button className="secondary" onClick={()=>select('Employee')}>Review authority</button></div>
 <div className="m02-card"><p className="muted">Settled cost (USD)</p><strong>{money(d.costs.settledMicros)}</strong><p>Reserved, not settled: {money(d.costs.outstandingReservedMicros)}</p><p>Uncertain runs: {d.costs.uncertainRuns}</p></div></div>
 <h3>Recent work</h3>{d.tasks.length===0?<p className="muted">No work has been submitted to this employee.</p>:d.tasks.slice(0,5).map(t=><p key={t.id}>{t.kind} · {labels[t.state]} · {date(t.updatedAt)}</p>)}<button onClick={()=>select('Work')}>Open work records</button></div>;
}
function TaskDetail({api,base,id,online,followUp}:{api:Api;base:string;id:string;online:boolean;followUp:(p:Parent)=>void}){
 const q=useRead(api,base,'/tasks/'+id,C.M03TaskDetail,online),t=!q.error&&q.data?.id===id?q.data:undefined;
 return <div className="m02-card"><h3>Task evidence</h3><ReadState pending={q.isPending} error={q.error}/>{t&&<><p>{labels[t.state]}</p><pre>{JSON.stringify(t.payload,null,2)}</pre><h4>Reported progress</h4>{t.progress.length===0&&<p className="muted">No recorded progress.</p>}{t.progress.map(p=><p className="m02-preserve" key={p.runId+':'+p.ordinal}>{p.message}</p>)}
 <h4>Runs</h4>{t.runs.length===0&&<p className="muted">No run has started.</p>}{t.runs.map(r=><p key={r.id}>{labels[r.state]} · cleanup {r.cleanupConfirmed?'confirmed':'not confirmed'} · settled cost {r.usage?money(r.usage.maxCostMicros):'unknown'}</p>)}
 <h4>Submitted deliverables</h4>{t.deliverables.length===0&&<p className="muted">No deliverable submitted.</p>}
 {t.deliverables.map(v=><article className="m02-card" key={v.runId+':'+v.ordinal}><strong>{v.name}</strong><p className="muted">Agent-submitted evidence; not an independent verification.</p><pre>{v.content}</pre><details><summary>Evidence digest</summary><code className="break">{v.digest}</code></details>{t.state==='submitted'&&t.runs.some(r=>r.id===v.runId&&r.state==='submitted'&&r.cleanupConfirmed)&&<button className="secondary" onClick={()=>followUp({taskId:t.id,runId:v.runId,ordinal:v.ordinal,digest:v.digest})}>Use as follow-up</button>}</article>)}</>}</div>;
}
function Chat({api,base,online,pinId,blocked,command,draft,setDraft,parent,setParent,selected,setSelected,followUp}:{api:Api;base:string;online:boolean;pinId:string|null;blocked:boolean;command:CommandState;draft:string;setDraft:(s:string)=>void;parent:Parent|null;setParent:(p:Parent|null)=>void;selected:string|null;setSelected:(s:string|null)=>void;followUp:(p:Parent)=>void}){
 const [after,setAfter]=useState<string|null>(null);
 const q=useRead(api,base,'/conversation'+(after?'?after='+after:''),C.M07ChatPage,online);
 function submit(){
  const eventId=crypto.randomUUID(),r=C.M07Send.safeParse({pinId,eventId,message:draft,parent});
  if(!r.success)return;
  command.start({label:'Message',send:async()=>{const result=await api(base+'/conversation',C.M07Message,{method:'POST',body:r.data,key:eventId});requireMatch(result.task.eventId===r.data.eventId&&result.task.pinId===r.data.pinId&&result.message===r.data.message&&sameParent(result.parent,r.data.parent));return result;},done:()=>{setDraft('');setParent(null);setAfter(null);}});
 }
 return <article className="panel"><h2>Conversation</h2><p className="muted">Messages are durable requests to the creator-owned agent. Replies appear only from recorded deliverables.</p><ReadState pending={q.isPending} error={q.error}/>
 {!q.error&&q.data&&<>{q.data.items.length===0&&<p className="muted">No messages on this page.</p>}{q.data.items.map(m=><div className="m07-message" key={m.task.id}><p className="muted">You · {date(m.task.createdAt)}</p><pre>{m.message}</pre><p>{labels[m.task.state]}</p>{m.parent&&<p className="muted break">Follow-up to evidence {m.parent.digest}</p>}<button className="secondary" aria-expanded={selected===m.task.id} onClick={()=>setSelected(selected===m.task.id?null:m.task.id)}>{selected===m.task.id?'Close response':'View response and evidence'}</button>{selected===m.task.id&&<TaskDetail api={api} base={base} id={m.task.id} online={online} followUp={followUp}/>}</div>)}
 <div className="row">{after&&<button className="secondary" onClick={()=>setAfter(null)}>Latest messages</button>}{q.data.next&&<button className="secondary" onClick={()=>setAfter(q.data!.next)}>Older messages</button>}</div></>}
 <form onSubmit={e=>{e.preventDefault();submit();}}>{parent&&<div className="m02-card"><p className="break">Follow-up evidence: {parent.digest}</p><button type="button" className="secondary" disabled={blocked} onClick={()=>setParent(null)}>Remove follow-up</button></div>}<label>Message<textarea required maxLength={4096} value={draft} onChange={e=>setDraft(e.target.value)} disabled={blocked} rows={4}/></label><button disabled={blocked||!pinId||draft.trim().length===0||new TextEncoder().encode(draft).length>4096}>Queue message</button>{!pinId&&<p className="muted">A current approved deployment is required before submitting messages.</p>}</form>
 </article>;
}
function Work({api,base,online,pinId,blocked,command,d,selected,setSelected,followUp,employment}:{api:Api;base:string;online:boolean;pinId:string|null;blocked:boolean;command:CommandState;d:Dashboard;selected:string|null;setSelected:(s:string|null)=>void;followUp:(p:Parent)=>void;employment:C.Employment}){
 const [objective,setObjective]=useState(''),[criteria,setCriteria]=useState(''),[firstAt,setFirstAt]=useState(''),[interval,setInterval]=useState('86400');
 const schedules=useRead(api,base,'/schedules',TaskList,online);
 const validAssignment=!!C.M03TaskInput.safeParse({pinId,eventId:'00000000-0000-4000-8000-000000000001',kind:'assignment',payload:{objective,acceptanceCriteria:[criteria],payload:{}}}).success;
 function submit(){const eventId=crypto.randomUUID(),r=C.M03TaskInput.safeParse({pinId,eventId,kind:'assignment',payload:{objective,acceptanceCriteria:[criteria],payload:{}}});if(!r.success)return;command.start({label:'Assignment',send:async()=>{const result=await api(base+'/tasks',C.M03TaskDetail,{method:'POST',key:eventId,body:r.data});requireMatch(result.eventId===r.data.eventId&&result.pinId===r.data.pinId&&result.kind===r.data.kind);return result;},done:()=>{setObjective('');setCriteria('');}});}
 function schedule(){const eventId=crypto.randomUUID(),dateValue=new Date(firstAt);if(!Number.isFinite(dateValue.getTime()))return;const r=C.M03ScheduleInput.safeParse({pinId,eventId,firstAt:dateValue.toISOString(),intervalSeconds:Number(interval),payload:{purpose:'Scheduled briefing'}});if(!r.success)return;command.start({label:'Schedule',send:async()=>{const result=await api(base+'/schedules',C.M03Schedule,{method:'POST',key:eventId,body:r.data});requireMatch(result.eventId===r.data.eventId&&result.pinId===r.data.pinId&&result.intervalSeconds===r.data.intervalSeconds);return result;},done:()=>setFirstAt('')});}
 function cancel(kind:'tasks'|'schedules',id:string){if(!window.confirm('Request cancellation? Existing external effects or cleanup may still be pending.'))return;const key=crypto.randomUUID();command.start({label:'Cancellation',send:()=>api(base+'/'+kind+'/'+id+'/cancel',z.strictObject({cancelled:z.boolean()}),{method:'POST',body:{},key}),acknowledgement:result=>z.strictObject({cancelled:z.boolean()}).parse(result).cancelled?'Cancellation request acknowledged. Review current status and cleanup.':'Server did not confirm cancellation. Review current status.',done:()=>{}});}
 return <article className="panel"><h2>Work management</h2><form onSubmit={e=>{e.preventDefault();submit();}}><label>Assignment objective<textarea required maxLength={4096} value={objective} disabled={blocked} onChange={e=>setObjective(e.target.value)}/></label><label>Acceptance criteria<textarea required maxLength={1024} value={criteria} disabled={blocked} onChange={e=>setCriteria(e.target.value)}/></label><button disabled={blocked||!pinId||!validAssignment}>Queue assignment</button>{!pinId&&<p className="muted">A current approved deployment is required.</p>}</form>
 <h3>Recent assignments and messages</h3>{d.tasks.length===0&&<p className="muted">No records.</p>}{d.tasks.map(t=><div className="m02-card" key={t.id}><strong>{t.kind} · {labels[t.state]}</strong><p className="muted">{date(t.updatedAt)}</p>{t.cancelRequested&&<p>Cancellation requested; cleanup may still be pending.</p>}<div className="row"><button className="secondary" aria-expanded={selected===t.id} onClick={()=>setSelected(selected===t.id?null:t.id)}>{selected===t.id?'Close work details':'Inspect work'}</button>{['queued','running'].includes(t.state)&&!t.cancelRequested&&<button className="secondary" disabled={blocked} onClick={()=>cancel('tasks',t.id)}>Cancel work</button>}</div>{selected===t.id&&<TaskDetail api={api} base={base} id={t.id} online={online} followUp={followUp}/>}</div>)}
 <h3>Scheduled briefings</h3><form onSubmit={e=>{e.preventDefault();schedule();}}><label>First scheduled time (local)<input type="datetime-local" required value={firstAt} disabled={blocked} onChange={e=>setFirstAt(e.target.value)}/></label><label>Interval (seconds)<input type="number" min={60} max={604800} required value={interval} disabled={blocked} onChange={e=>setInterval(e.target.value)}/></label><button disabled={blocked||!pinId||!firstAt}>Schedule briefing</button></form><ReadState pending={schedules.isPending} error={schedules.error}/>{!schedules.error&&schedules.data?.items.map(s=><div className="m02-card" key={s.id}><p>{s.active?'Scheduled':'Inactive'} · {date(s.nextAt)} · every {s.intervalSeconds} seconds</p>{s.active&&<button className="secondary" disabled={blocked} onClick={()=>cancel('schedules',s.id)}>Cancel briefing</button>}</div>)}
 <div inert={blocked}><EmploymentTrust key={employment.revision} api={api} employment={employment}/></div></article>;
}
function NotificationPreferences({api,base,blocked,command,saved}:{api:Api;base:string;blocked:boolean;command:CommandState;saved:z.infer<typeof C.M07Preferences>}){
 const [input,setInput]=useState<z.infer<typeof C.M07PreferenceInput>>(()=>({revision:saved.revision,work:saved.work,approvals:saved.approvals,progress:saved.progress,timezone:saved.timezone,quietStart:saved.quietStart,quietEnd:saved.quietEnd}));
 function save(){const r=C.M07PreferenceInput.safeParse(input);if(!r.success)return;const key=crypto.randomUUID();command.start({label:'Notification preferences',send:async()=>{const result=await api(base+'/notification-preferences',C.M07Preferences,{method:'POST',body:r.data,key});requireMatch(result.revision===r.data.revision+1&&result.work===r.data.work&&result.approvals===r.data.approvals&&result.progress===r.data.progress&&result.timezone===r.data.timezone&&result.quietStart===r.data.quietStart&&result.quietEnd===r.data.quietEnd);return result;},done:()=>{}});}
 return <form onSubmit={e=>{e.preventDefault();save();}}><h3>Preferences</h3>{(['work','approvals','progress'] as const).map(k=><label className="m02-check" key={k}><input type="checkbox" checked={input[k]} disabled={blocked} onChange={e=>setInput({...input,[k]:e.target.checked})}/> {k}</label>)}<label>Time zone<input value={input.timezone} maxLength={80} disabled={blocked} onChange={e=>setInput({...input,timezone:e.target.value})}/></label>
 <p className="muted">Quiet hours (optional) use your selected time zone. Leave both blank to disable quiet hours.</p>{(['quietStart','quietEnd'] as const).map((k,i)=><label key={k}>{i?'Quiet hours end':'Quiet hours start'}<input type="time" value={clockValue(input[k])} disabled={blocked} onChange={e=>setInput({...input,[k]:clockMinutes(e.target.value)})}/></label>)}<button disabled={blocked||!C.M07PreferenceInput.safeParse(input).success}>Save notification preferences</button></form>;
}
function Notifications({api,base,online,blocked,command}:{api:Api;base:string;online:boolean;blocked:boolean;command:CommandState}){
 const preferences=useRead(api,base,'/notification-preferences',C.M07Preferences,online),inbox=useRead(api,base,'/notifications',inboxSchema(base),online);
 const newest=inbox.error?undefined:inbox.data?.items[0]?.id;
 function acknowledge(){if(!newest)return;const key=crypto.randomUUID();command.start({label:'Acknowledge notifications',send:async()=>{const result=await api(base+'/notifications/ack',inboxSchema(base),{method:'POST',body:{cursor:newest},key});requireMatch(result.readCursor!==null);return result;},done:()=>{}});}
 return <article className="panel"><h2>Notifications</h2><p className="muted">In-app records only. External notification delivery is disabled.</p><ReadState pending={inbox.isPending||preferences.isPending} error={inbox.error??preferences.error}/>
 {!inbox.error&&inbox.data&&<><p>{inbox.data.unreadCount} unread</p>{inbox.data.retentionTruncated&&<p role="status">Earlier records have expired under retention limits.</p>}{inbox.data.items.length===0&&<p className="muted">No matching activity.</p>}{inbox.data.items.map(e=><p key={e.id}>{e.kind} · {date(e.createdAt)}</p>)}<button className="secondary" disabled={blocked||!newest||inbox.data.unreadCount===0} onClick={acknowledge}>Mark displayed notifications read</button></>}
 {!preferences.error&&preferences.data&&<NotificationPreferences key={preferences.data.revision} api={api} base={base} blocked={blocked} command={command} saved={preferences.data}/>}</article>;
}
