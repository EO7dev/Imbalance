import {useEffect,useRef,useState} from 'react';
import type {MouseEvent} from 'react';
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
import {ArrowLeft,ArrowRight,Bell,Bot,ChevronLeft,ChevronRight,House,ListChecks,LockKeyhole,MessageCircle,RefreshCw,UserRound,UsersRound,CheckCircle2,Clock3,CircleAlert,CircleX,FileText,History,Plus,CalendarClock} from 'lucide-react';
import {workGroups,workGroupRecords,type WorkGroup} from './work-hierarchy';
import {titleFor,readMessageTitles} from './organization-home';
import './work-browser.css';
import './organisation-workspace.css';

const errorText=(e:unknown)=>e instanceof Error?e.message:'Request unavailable.';
const date=(s:string)=>new Date(s).toLocaleString();
const money=(micros:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6}).format(micros/1_000_000);
function clockValue(minute:number|null){return minute===null?'':String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');}
function clockMinutes(value:string){if(value==='')return null;const m=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);return m?Number(m[1])*60+Number(m[2]):null;}
const labels={queued:'Queued — not executed',running:'Executing',submitted:'Submitted — outcome not independently verified',failed:'Failed',cancelled:'Cancelled',reconciliation_required:'Reconciliation required'} as const;
const TaskList=z.strictObject({items:z.array(C.M03Schedule).max(100)});
type Dashboard=z.infer<typeof C.M07Dashboard>;
type Parent=z.infer<typeof C.M07Parent>;
type Tab='Home'|'Chat'|'Tasks'|'Employee'|'Notifications';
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
export function EmployeeWorkspaceRoute({api,token,secretaryMode=false}:{api:Api;token:string;secretaryMode?:boolean}){
 const {orgId,employmentId}=useParams();
 const org=C.Id.safeParse(orgId),employment=C.Id.safeParse(employmentId);
 if(!org.success||(employmentId!==undefined&&!employment.success))return <p role="alert">Workspace unavailable.</p>;
 return <ScopedWorkspace key={org.data} api={api} token={token} orgId={org.data} employmentId={employment.success?employment.data:null} secretaryMode={secretaryMode}/>;
}
const employmentLabels:Record<C.Employment['status'],string>={active:'Active employment',suspended:'Suspended',terminated:'Terminated'};
function ScopedWorkspace({api,token,orgId,employmentId,secretaryMode}:{api:Api;token:string;orgId:string;employmentId:string|null;secretaryMode:boolean}){
 const {online}=usePwaStatus();
 const path='/organizations/'+orgId,route='/org/'+orgId;
 const org=useQuery({queryKey:['m07-owner',orgId],queryFn:async({signal})=>{const record=await api(path,C.Organization,{signal});if(record.id!==orgId)throw new Error('Workspace unavailable.');return record},enabled:online,networkMode:'always',retry:false,refetchInterval:employmentId===null?15000:false});
 const emps=useQuery({queryKey:['m07-employments',orgId,'organisation'],queryFn:async({signal})=>{
  let after:string|null=null;const cursors=new Set<string>(),seen=new Set<string>(),items:C.Employment[]=[];
  for(let page=0;page<8;page++){
   const result:{items:C.Employment[];next:string|null}=await api(path+'/employments'+(after?'?after='+encodeURIComponent(after):''),listSchema(C.Employment),{signal});
   if(result.items.length>50||result.items.some(e=>e.organizationId!==orgId||seen.has(e.id))||new Set(result.items.map(e=>e.id)).size!==result.items.length)throw new Error('Workspace unavailable.');
   for(const record of result.items){seen.add(record.id);items.push(record);}
   if(!result.next)return {items,more:false};
   if(cursors.has(result.next))throw new Error('Workspace unavailable.');cursors.add(result.next);after=result.next;
  }return {items,more:true};
 },enabled:online&&!org.error&&org.data?.role==='owner',networkMode:'always',retry:false,refetchInterval:employmentId===null?15000:false});
 const secretary=useQuery({queryKey:['secretary',orgId],queryFn:async({signal})=>{const result=await api(path+'/secretary',C.SecretaryState,{signal});if(result.organizationId!==orgId)throw new Error('Workspace unavailable.');return result;},enabled:online&&!org.error&&org.data?.role==='owner',networkMode:'always',retry:false,refetchOnWindowFocus:false});
 const secretaryRecord=!secretary.error?secretary.data?.secretary:null;
 const selectedId=secretaryMode?secretaryRecord?.id??null:employmentId;
 const employment=!emps.error&&emps.data?.items.find(e=>e.id===selectedId&&e.organizationId===orgId);
 const secretaryEmployment=emps.data?.items.find(e=>e.id===secretaryRecord?.id);
 const validSecretary=!!secretaryRecord&&!!secretaryEmployment&&secretaryRecord.revision===secretaryEmployment.revision&&secretaryRecord.status===secretaryEmployment.status&&secretaryRecord.agentName===secretaryEmployment.agentName;
 const [guard,setGuard]=useState<'busy'|'uncertain'|null>(null);
 const [rosterFresh,setRosterFresh]=useState(true);
 useEffect(()=>{if(!online)setRosterFresh(false);else if(!rosterFresh&&!org.isFetching&&org.isSuccess&&!emps.isFetching&&emps.isSuccess&&!secretary.isFetching&&secretary.isSuccess)setRosterFresh(true);},[online,rosterFresh,org.isFetching,org.isSuccess,emps.isFetching,emps.isSuccess,secretary.isFetching,secretary.isSuccess]);
 function allowNavigation(e:MouseEvent<HTMLAnchorElement>){
  if(guard==='busy'){e.preventDefault();return;}
  if(guard==='uncertain'&&!window.confirm('The previous request outcome is unknown. Leave this workspace? Check current records before submitting again.'))e.preventDefault();
 }
 if(!online&&!employment)return <p role="alert" className="error">Offline. Workspace records are hidden; no requests can be submitted. Reconnect to review authoritative records.</p>;
 if(online&&(org.isPending||(!org.error&&org.data?.role==='owner'&&(emps.isPending||secretary.isPending))))return <p role="status">Checking workspace authority…</p>;
 if(!org.data||org.error||org.data.role!=='owner'||!emps.data||emps.error||secretary.error||!secretary.data||(employmentId!==null&&!employment)||(secretaryRecord&&!validSecretary))return <p role="alert">Workspace unavailable.</p>;
 return <section className="organisation-workspace" data-selected={!!employment||secretaryMode} aria-label="Organisation workspace">
  {online&&rosterFresh&&<header className="organisation-workspace-header"><div><Link className="m07-link" onClick={allowNavigation} to={route}>← {org.data.name}</Link><h1>{secretaryMode?'Organisation secretary':'Organisation'}</h1></div>{(employment||secretaryMode)&&<Link className="organisation-mobile-back" aria-disabled={guard==='busy'} onClick={allowNavigation} to={route+'/organisation'}><UsersRound aria-hidden="true"/> Employees</Link>}</header>}
  {online&&guard==='busy'&&<p role="status" className="muted">Wait for the current request before switching employees.</p>}
  <div className="organisation-layout" data-selected={!!employment||secretaryMode} data-roster-visible={online&&rosterFresh}>
   {online&&rosterFresh?<aside className="organisation-roster" aria-label="Organisation employees"><Link className="secretary-entry" aria-disabled={guard==='busy'} aria-current={secretaryMode?'page':undefined} onClick={allowNavigation} to={route+'/secretary'}><MessageCircle aria-hidden="true"/><span><strong>Secretary</strong><small>{secretaryRecord?secretaryRecord.agentName:'Not assigned'}</small></span><ChevronRight aria-hidden="true"/></Link><div className="organisation-roster-heading"><h2>Employees</h2><span>{emps.data.more?emps.data.items.length+'+':emps.data.items.length}</span></div>
    <Link className="organisation-roster-root" aria-label="All employees" aria-disabled={guard==='busy'} onClick={allowNavigation} to={route+'/organisation'}><span className="organisation-root-stem" aria-hidden="true"/>{org.data.name}</Link>
    {emps.data.items.length===0?<p className="muted">No employees yet.</p>:<nav aria-label="Employee selection"><ul>{emps.data.items.map(e=><li key={e.id}><Link className="organisation-employee-link" aria-disabled={guard==='busy'} to={route+'/employee/'+e.id+'?view=tasks'} onClick={allowNavigation} aria-current={!secretaryMode&&e.id===selectedId?'page':undefined}><span className="organisation-avatar"><Bot aria-hidden="true"/></span><span className="organisation-employee-copy"><strong>{e.agentName}</strong><span className={e.status==='active'?'organisation-active':'muted'}>{employmentLabels[e.status]}</span></span><ChevronRight className="organisation-chevron" aria-hidden="true"/></Link></li>)}</ul></nav>}
    {emps.data.more&&<p className="muted">Earlier employment records are outside this work window.</p>}

   </aside>:online&&<p role="status">Checking workspace authority…</p>}
   <div className="organisation-selected" aria-label="Selected employee workspace">
    {employment?<EmployeeWorkspace key={employment.id+':'+secretaryMode} api={api} token={token} employment={employment} secretaryMode={secretaryMode} secretaryState={secretary.data} roster={emps.data.items} onGuardChange={setGuard}/>:online&&rosterFresh&&<div className="organisation-select-empty"><UsersRound aria-hidden="true"/><h2>{secretaryMode?'No secretary assigned':emps.data.items.length?'Select an employee':'No employees yet'}</h2><p className="muted">{secretaryMode?'Accept an employment offer as secretary to enable organisation-wide communication.':emps.data.items.length?'Assign work or review evidence.':'Return to the dashboard to manage employment offers.'}</p>{secretaryMode&&<Link className="home-work-link" to={route+'/manage#manage-hiring'}>Manage hiring <ArrowRight aria-hidden="true"/></Link>}</div>}
   </div>
  </div>
 </section>;
}
function EmployeeWorkspace({api,token,employment,secretaryMode,secretaryState,roster,onGuardChange}:{api:Api;token:string;employment:C.Employment;secretaryMode:boolean;secretaryState:C.SecretaryState;roster:C.Employment[];onGuardChange:(state:'busy'|'uncertain'|null)=>void}){
 const {online}=usePwaStatus(),qc=useQueryClient();
 const orgId=employment.organizationId,base='/organizations/'+orgId+'/employments/'+employment.id,conversationBase='/organizations/'+orgId+'/secretary/'+employment.id;
 const [snapshotVerified,setSnapshotVerified]=useState(false);
 useEffect(()=>{if(!online)setSnapshotVerified(false);},[online]);
 const [params]=useSearchParams();const workView=params.get('view')==='work',tasksView=params.get('view')==='tasks',chatView=params.get('view')==='chat';const routeTask=params.get('task'),routeGroup=params.get('group');const parsedTask=C.Id.safeParse(routeTask);
 const [tab,setTab]=useState<Tab>(workView||tasksView||chatView&&!secretaryMode?'Tasks':secretaryMode?'Chat':'Home'),[parent,setParent]=useState<Parent|null>(null),[draft,setDraft]=useState(''),[selected,setSelected]=useState<string|null>((workView||tasksView)&&parsedTask.success?parsedTask.data:null);
 const [legacyRecords,setLegacyRecords]=useState(workView||chatView&&!secretaryMode);
 useEffect(()=>{if(workView||tasksView){const exact=C.Id.safeParse(routeTask);setTab('Tasks');setLegacyRecords(workView);setSelected(exact.success?exact.data:null);}else if(chatView){setTab(secretaryMode?'Chat':'Tasks');setLegacyRecords(!secretaryMode);setSelected(null);}},[workView,tasksView,chatView,routeTask,routeGroup,secretaryMode]);
 const dashboard=useRead(api,base,'/workspace',C.M07Dashboard,online);
 const refetch=async(signal?:AbortSignal)=>{
  if(signal?.aborted)throw signal.reason;
  const result=await dashboard.refetch({throwOnError:true});
  if(!result.data||result.data.employmentId!==employment.id)throw new Error('Invalid workspace scope.');
  await qc.refetchQueries({queryKey:['m07-owner',orgId],type:'active'},{throwOnError:true});
  await qc.refetchQueries({queryKey:['m07-employments',orgId],type:'active'},{throwOnError:true});
  await qc.refetchQueries({queryKey:['m07',base],type:'active',predicate:q=>q.queryKey[2]!=='/workspace'},{throwOnError:true});
  await qc.refetchQueries({queryKey:['secretary',orgId],type:'active'},{throwOnError:true});
  if(secretaryMode)await qc.refetchQueries({queryKey:['m07',conversationBase],type:'active'},{throwOnError:true});
  await qc.refetchQueries({type:'active',predicate:q=>{const [namespace,path]=q.queryKey;return (['m03','m04','m05','m06'].includes(String(namespace))&&typeof path==='string'&&path.startsWith(base+'/'))||(namespace===base+'/deployment');}},{throwOnError:true});
  if(signal?.aborted)throw signal.reason;
  setSnapshotVerified(true);
  return result.data.cursor;
 };
 const live=useWorkspaceEvents({token,orgId,employmentId:employment.id,enabled:online,refresh:refetch});
 const command=useCommand(online,refetch);
 useEffect(()=>{onGuardChange(command.busy?'busy':command.pending?'uncertain':null);return ()=>onGuardChange(null);},[command.busy,command.pending,onGuardChange]);
 const d=!dashboard.error&&dashboard.data?.employmentId===employment.id&&new Set(dashboard.data.tasks.map(t=>t.id)).size===dashboard.data.tasks.length?dashboard.data:undefined;
 const pin=d?.execution.pin&&(d.execution.status==='configured'||(d.execution.status==='blocked'&&d.execution.blocker==='sandbox_verification_required'))&&d.execution.pin.employmentRevision===employment.revision&&employment.status==='active'?d.execution.pin:null;
 const blocked=!!command.pending||command.busy||!online||dashboard.isFetching||live.status!=='connected';
 const role=useQuery({queryKey:['ui03-exact-role',base,pin?.versionId,pin?.versionFingerprint,employment.revision],enabled:online&&!!pin&&snapshotVerified,queryFn:async({signal})=>{
  if(!pin)throw new Error('No exact approved version.');
  const list=await api(base+'/versions',listSchema(C.EmployerVersion),{signal});
  return list.items.find(v=>v.id===pin.versionId&&v.fingerprint===pin.versionFingerprint)?.role??null;
 },retry:false,staleTime:30000,refetchOnWindowFocus:false});
 const tabIcons={Home:House,Chat:MessageCircle,Tasks:ListChecks,Employee:UserRound,Notifications:Bell} as const;
 function select(t:Tab){setTab(t);setSelected(null);if(t==='Tasks')setLegacyRecords(false);}
 function followUp(p:Parent){if(!secretaryMode)return;setParent(p);select('Chat');}
 function transition(status:z.infer<typeof C.EmploymentStatus>){
  if(!window.confirm(status==='terminated'?'Terminate this employment permanently?':'Change the employment status?'))return;
  const body={revision:employment.revision,status};
  command.start({label:'Employment status change',send:async()=>{const result=await api(base+'/transition',C.Employment,{method:'POST',body});requireMatch(result.id===employment.id&&result.organizationId===employment.organizationId&&result.status===body.status&&result.revision===body.revision+1);return result;},done:()=>{}});
 }
 const [refreshError,setRefreshError]=useState('');
 if(!online)return <p role="alert" className="error">Offline. Workspace records are hidden; no requests can be submitted. Reconnect to review authoritative records.</p>;
 if(live.status==='denied')return <p role="alert">Workspace unavailable.</p>;
 return <section className="m07-workspace">
  <div className="organisation-employee-header"><span className="organisation-avatar"><Bot aria-hidden="true"/></span><div className="organisation-employee-heading"><h2>{employment.agentName}</h2><p className="muted">{pin&&!role.error&&role.data?role.data:'AI employee'}</p></div><button className="secondary organisation-refresh" aria-label="Refresh workspace" title="Refresh workspace" aria-busy={dashboard.isFetching} disabled={!online||dashboard.isFetching} onClick={()=>{setRefreshError('');void refetch().catch(e=>setRefreshError(errorText(e)));}}><RefreshCw className={dashboard.isFetching?'working-icon':undefined} aria-hidden="true"/></button></div>
  <div className="organisation-employee-status"><span className={employment.status==='active'?'organisation-active':'muted'}>Employment: {employment.status}</span><span className="muted">Updates: <span role="status" aria-label="Live synchronization">{live.status}</span></span></div>
  <div className="row">
  {live.status!=='connected'&&<button className="secondary" disabled={!online} onClick={live.reconnect}>Reconnect updates</button>}</div>
  {refreshError&&<p role="alert" className="error">{refreshError}</p>}
  {live.status!=='connected'&&<p role="status" className="muted">Live updates interrupted. Read-only values are the last authorized snapshot; wait for reconnection before submitting new work.</p>}
  <>
  <nav className="m07-nav" aria-label="Employee workspace">{((secretaryMode?['Home','Chat','Tasks','Employee','Notifications']:['Home','Tasks','Employee','Notifications']) as Tab[]).map(t=>{const Icon=tabIcons[t];return <button type="button" className="secondary" aria-current={tab===t?'page':undefined} key={t} onClick={()=>select(t)}><Icon aria-hidden="true"/>{t}</button>})}</nav>
  <ReadState pending={dashboard.isPending} error={dashboard.error}/>
  {command.message&&<p role={command.failure?'alert':'status'} className={command.failure?'error':'muted'}>{command.message}</p>}
  {command.pending&&<div className="panel"><strong>Uncertain: {command.pending.label}</strong><p>No automatic retry. The exact request is retained only while this workspace remains open; inspect records before leaving or reloading.</p><button disabled={!online||command.busy||live.status!=='connected'} onClick={command.reconcile}>Reconcile exact request</button></div>}
  {d&&snapshotVerified&&<><div className="panel m07-runtime organisation-runtime" data-available={d.execution.runtimeAvailable} role="status"><LockKeyhole aria-hidden="true"/><div><strong>{d.execution.runtimeAvailable?'Runtime reported available':'Runtime unavailable'}</strong><p>{d.execution.runtimeAvailable?'Execution requires current authority and a worker.':'Work cannot run until security checks pass.'}</p><span className="muted">Deployment: {d.execution.status}</span></div></div>
    {tab==='Home'&&<DashboardView d={d} select={select}/>}
    {tab==='Chat'&&secretaryMode&&<><Chat api={api} base={base} conversationBase={conversationBase} online={online} pinId={pin?.id??null} blocked={blocked} command={command} draft={draft} setDraft={setDraft} parent={parent} setParent={setParent} selected={selected} setSelected={setSelected} followUp={followUp}/><SecretaryMemoryAccess state={secretaryState} roster={roster} api={api} base={'/organizations/'+orgId} blocked={blocked} command={command}/></>}
    {tab==='Tasks'&&<Work key={(legacyRecords?'legacy:':'tasks:')+(routeGroup??'all')} legacyRecords={legacyRecords} api={api} base={base} online={online} pinId={pin?.id??null} blocked={blocked} command={command} d={d} selected={selected} setSelected={setSelected} followUp={secretaryMode?followUp:undefined} employment={employment} initialGroup={workGroups.find(g=>g.id===params.get('group'))?.id??'all'}/>}
    {tab==='Employee'&&<article className="panel" inert={live.status!=='connected'}><h2>Employee management</h2><p className="muted">Manage approved versions, budgets, schedules, authority and professional experience. Only server-authorized changes take effect.</p>
    {employment.status!=='terminated'&&<div className="row"><button disabled={blocked} onClick={()=>transition(employment.status==='active'?'suspended':'active')}>{employment.status==='active'?'Suspend employee':'Restore employee'}</button><button className="secondary" disabled={blocked} onClick={()=>transition('terminated')}>Terminate employee</button></div>}
    <EmployeeConfiguration api={api} employment={employment} owner/><EmploymentExecution api={api} employment={employment} owner/><EmploymentManagedTools api={api} employment={employment}/><EmploymentLearning key={employment.revision} api={api} employment={employment}/><EmploymentTrust key={'trust:'+employment.revision} api={api} employment={employment}/></article>}
    {tab==='Notifications'&&<Notifications api={api} base={base} online={online} blocked={blocked} command={command}/>}
  </>}
  </>
 </section>;
}
function SecretaryMemoryAccess({state,roster,api,base,blocked,command}:{state:C.SecretaryState;roster:C.Employment[];api:Api;base:string;blocked:boolean;command:CommandState}){
 const secretary=state.secretary;
 if(!secretary)return null;
 const sources=roster.filter(e=>e.id!==secretary.id&&e.status!=='terminated'&&e.organizationId===base.split('/').at(-1));
 function change(source:C.Employment,enabled:boolean){
  const prior=state.grants.find(g=>g.secretaryId===secretary?.id&&g.sourceEmploymentId===source.id);
  if(!secretary||enabled&&!window.confirm('Allow the secretary to retrieve this employee’s employer-owned memory?'))return;
  if(!enabled&&!window.confirm('Revoke future access to this employee’s memory? Previously delivered content cannot be recalled.'))return;
  const parsed=C.SecretaryGrantInput.safeParse({secretaryId:secretary.id,sourceEmploymentId:source.id,secretaryRevision:secretary.revision,sourceRevision:source.revision,expectedRevision:prior?.revision??0,enabled});
  if(!parsed.success)return;const body=parsed.data,key=crypto.randomUUID();
  command.start({label:'Secretary memory access',send:async()=>{const result=await api(base+'/secretary/grants',C.SecretaryGrant,{method:'POST',key,body});requireMatch(result.secretaryId===body.secretaryId&&result.sourceEmploymentId===body.sourceEmploymentId&&result.revision===body.expectedRevision+1&&result.secretaryRevision===body.secretaryRevision&&result.sourceRevision===body.sourceRevision&&result.enabled===body.enabled);return result;},done:()=>{}});
 }
 return <section className="panel secretary-memory"><h2>Memory access</h2><p>Organisation memory is available. Share employee memory only when needed. Creator-private knowledge and credentials are never shared.</p>{sources.length===0&&<p className="muted">No other current employees.</p>}
 {sources.map(e=>{const grant=state.grants.find(g=>g.secretaryId===secretary.id&&g.sourceEmploymentId===e.id);const current=grant?.current===true&&grant.sourceRevision===e.revision&&grant.sourceEmployeeName===e.agentName&&e.status==='active';return <div className="secretary-memory-row" key={e.id}><div><strong>{e.agentName}</strong><p className="muted" data-granted={current}>{current?'Access granted':grant?.enabled?'Access expired after employment change':'Not shared'}</p></div>{grant?.enabled&&<button className="secondary" disabled={blocked} onClick={()=>change(e,false)}>Revoke access</button>}{!current&&<button className="secondary" disabled={blocked||e.status!=='active'||secretary.status!=='active'} onClick={()=>change(e,true)}>Grant access</button>}</div>})}
 </section>;
}

function DashboardView({d,select}:{d:Dashboard;select:(t:Tab)=>void}){
 return <div className="panel"><h2>Overview</h2><div className="m07-grid">
 {C.M03TaskState.options.map(state=><div className="m02-card" key={state}><p className="muted">{labels[state]}</p><strong>{d.counts[state]}</strong></div>)}
 <div className="m02-card"><p className="muted">Pending approval proposals</p><strong>{d.approvalProposals}</strong><button className="secondary" onClick={()=>select('Employee')}>Review authority</button></div>
 <div className="m02-card"><p className="muted">Settled cost (USD)</p><strong>{money(d.costs.settledMicros)}</strong><p>Reserved, not settled: {money(d.costs.outstandingReservedMicros)}</p><p>Uncertain runs: {d.costs.uncertainRuns}</p></div></div>
 <h3>Recent work</h3>{d.tasks.length===0?<p className="muted">No work has been submitted to this employee.</p>:d.tasks.slice(0,5).map(t=><p key={t.id}>{t.kind} · {labels[t.state]} · {date(t.updatedAt)}</p>)}<button onClick={()=>select('Tasks')}>Open tasks</button></div>;
}
function assignmentCriteria(payload:unknown){const parsed=z.object({acceptanceCriteria:z.array(z.string().max(1024)).max(50)}).safeParse(payload);return parsed.success?parsed.data.acceptanceCriteria:[];}
const evidenceStatus={
 queued:{title:'Waiting to start',description:'The task is recorded. No work has been performed yet.',Icon:Clock3,tone:'pending'},
 running:{title:'Work in progress',description:'An execution run is active. Results have not been submitted.',Icon:Clock3,tone:'pending'},
 submitted:{title:'Work submitted',description:'Agent-submitted evidence; not an independent verification.',Icon:CheckCircle2,tone:'submitted'},
 failed:{title:'Work could not finish',description:'Review the recorded updates and any submitted materials before trying again.',Icon:CircleAlert,tone:'failure'},
 cancelled:{title:'Task cancelled',description:'Cancellation does not reverse effects that already occurred.',Icon:CircleX,tone:'neutral'},
 reconciliation_required:{title:'Needs your attention',description:'The outcome is uncertain. Review it before attempting the task again.',Icon:CircleAlert,tone:'failure'}
} as const;
function TaskDetail({api,base,id,online,followUp,expected,requestTitle}:{api:Api;base:string;id:string;online:boolean;followUp?:((p:Parent)=>void)|undefined;expected?:C.M03TaskSummary;requestTitle?:string|undefined}){
 const q=useRead(api,base,'/tasks/'+id,C.M03TaskDetail,online),match=q.data?.id===id&&(!expected||(q.data.eventId===expected.eventId&&q.data.pinId===expected.pinId&&q.data.kind===expected.kind)),t=!q.error&&match?q.data:undefined;
 const status=t?evidenceStatus[t.state]:null;
 return <article className="task-evidence"><h3>Task evidence</h3><ReadState pending={q.isPending} error={q.error}/>{q.data&&!match&&<p role="alert">Task evidence does not match the selected record.</p>}{t&&status&&<>
  <header className="evidence-head"><span className="evidence-kind">{t.kind==='assignment'?'Assigned task':t.kind==='message'?'Conversation record':'Scheduled work'}</span><h4 className="evidence-title">{t.kind==='message'?(requestTitle??'Original message not available here. Inspect the recorded request below.'):titleFor(t)}</h4><time dateTime={t.updatedAt}>Updated {date(t.updatedAt)}</time></header>
  <div className="evidence-outcome" data-tone={status.tone}><status.Icon aria-hidden="true"/><div><strong>{status.title}</strong><p>{status.description}</p></div></div>
  {t.cancelRequested&&t.state!=='cancelled'&&<p role="status" className="evidence-note">Cancellation requested. Work or cleanup may still be in progress.</p>}
  <section className="evidence-section" aria-label="Deliverables"><div className="evidence-section-heading"><h4><FileText aria-hidden="true"/> Deliverables</h4><span>{t.deliverables.length}</span></div>
   {t.deliverables.length===0?<p className="muted">No deliverable submitted.</p>:t.deliverables.map(v=><article className="evidence-deliverable" key={v.runId+':'+v.ordinal}><strong>{v.name}</strong><pre className="evidence-content">{v.content}</pre>{t.state==='submitted'&&t.runs.some(r=>r.id===v.runId&&r.state==='submitted'&&r.cleanupConfirmed)&&followUp&&<button className="secondary" onClick={()=>followUp({taskId:t.id,runId:v.runId,ordinal:v.ordinal,digest:v.digest})}>Use as follow-up</button>}</article>)}
  </section>
  {t.kind==='assignment'&&assignmentCriteria(t.payload).length>0&&<section className="evidence-section"><div className="evidence-section-heading"><h4><ListChecks aria-hidden="true"/> What you asked for</h4></div><ul className="evidence-criteria">{assignmentCriteria(t.payload).map((criterion,i)=><li key={i}>{criterion}</li>)}</ul></section>}
  <section className="evidence-section"><div className="evidence-section-heading"><h4><History aria-hidden="true"/> Work updates</h4><span>{t.progress.length}</span></div>{t.progress.length===0?<p className="muted">No recorded progress.</p>:<ol className="evidence-timeline">{t.progress.map(p=><li key={p.runId+':'+p.ordinal}>{p.message}</li>)}</ol>}</section>
  {t.runs.length===0?<p className="muted">No run has started.</p>:<section className="evidence-section"><div className="evidence-section-heading"><h4>Execution record</h4><span>{t.runs.length}</span></div>{t.runs.map(r=><div className="evidence-run" key={r.id}><span><strong>{evidenceStatus[r.state].title}</strong><span className="muted">{r.cleanupConfirmed?'Environment closed':'Environment cleanup not confirmed'}</span></span><span>{r.usage?money(r.usage.maxCostMicros):'Cost unknown'}</span></div>)}</section>}
  <details className="evidence-technical"><summary>Technical details</summary><h4>Recorded request data</h4><pre>{JSON.stringify(t.payload,null,2)}</pre>{t.deliverables.map(v=><div key={v.runId+':'+v.ordinal}><h4>Evidence digest: {v.name}</h4><code className="break">{v.digest}</code></div>)}{t.runs.map(r=><div key={r.id}><p className="break">Run: {r.id}</p><p className="break">Artifact: {r.artifactDigest}</p><p>{labels[r.state]} · cleanup {r.cleanupConfirmed?'confirmed':'not confirmed'} · settled cost {r.usage?money(r.usage.maxCostMicros):'unknown'}</p></div>)}</details>
 </>}</article>;
}
function Chat({api,base,conversationBase,online,pinId,blocked,command,draft,setDraft,parent,setParent,selected,setSelected,followUp}:{api:Api;base:string;conversationBase:string;online:boolean;pinId:string|null;blocked:boolean;command:CommandState;draft:string;setDraft:(s:string)=>void;parent:Parent|null;setParent:(p:Parent|null)=>void;selected:string|null;setSelected:(s:string|null)=>void;followUp:(p:Parent)=>void}){
 const [after,setAfter]=useState<string|null>(null);
 const q=useRead(api,conversationBase,'/conversation'+(after?'?after='+after:''),C.M07ChatPage,online);
 function submit(){
  const eventId=crypto.randomUUID(),r=C.M07Send.safeParse({pinId,eventId,message:draft,parent});
  if(!r.success)return;
  command.start({label:'Message',send:async()=>{const result=await api(conversationBase+'/conversation',C.M07Message,{method:'POST',body:r.data,key:eventId});requireMatch(result.task.eventId===r.data.eventId&&result.task.pinId===r.data.pinId&&result.message===r.data.message&&sameParent(result.parent,r.data.parent));return result;},done:()=>{setDraft('');setParent(null);setAfter(null);}});
 }
 const records=!q.error&&q.data&&new Set(q.data.items.map(m=>m.task.id)).size===q.data.items.length?q.data:undefined;
 const exact=records?.items.find(m=>m.task.id===selected);
 const inspectorRef=useRef<HTMLDivElement>(null),responseRef=useRef<HTMLButtonElement|null>(null),composerRef=useRef<HTMLTextAreaElement>(null);
 function inspect(id:string,button:HTMLButtonElement){responseRef.current=button;setSelected(selected===id?null:id);}
 function closeInspector(){setSelected(null);requestAnimationFrame(()=>responseRef.current?.focus());}
 function continueConversation(p:Parent){followUp(p);requestAnimationFrame(()=>composerRef.current?.focus());}
 useEffect(()=>{if(exact)inspectorRef.current?.focus({preventScroll:false});},[exact?.task.id]);
 return <article className="panel organisation-chat"><div className="conversation-heading"><h2>Secretary</h2><span className="muted">Ask about organisation decisions and shared employee memory.</span></div>
 <ReadState pending={q.isPending} error={q.error}/>{q.data&&!records&&!q.error&&<p role="alert">Conversation records could not be verified.</p>}
 <div className="conversation-board" data-inspecting={!!exact}>
  <div className="conversation-main">
  {records&&<><div className="conversation-history" role="region" aria-label="Conversation history" tabIndex={0}>
   {records.items.length===0&&<p className="muted">No messages here.</p>}
   {[...records.items].reverse().map(m=>{const status=evidenceStatus[m.task.state];return <div className="m07-message" key={m.task.id}><p className="conversation-meta"><strong>You</strong><time dateTime={m.task.createdAt}>{date(m.task.createdAt)}</time></p><pre className="conversation-copy">{m.message}</pre>{m.parent&&<details className="conversation-parent"><summary>Follow-up evidence</summary><code className="break">{m.parent.digest}</code></details>}<div className="conversation-record-footer"><p className="conversation-state" data-tone={status.tone}><status.Icon aria-hidden="true"/><span>{labels[m.task.state]}</span></p><button className="secondary" aria-expanded={selected===m.task.id} onClick={e=>inspect(m.task.id,e.currentTarget)}>{selected===m.task.id?'Close response':'View response and evidence'}</button></div></div>})}
  </div><div className="row">{after&&<button className="secondary" onClick={()=>{setSelected(null);setAfter(null);}}>Latest messages</button>}{records.next&&<button className="secondary" onClick={()=>{setSelected(null);setAfter(records.next);}}>Older messages</button>}</div></>}
  <form className="conversation-composer" onSubmit={e=>{e.preventDefault();submit();}}>{parent&&<div className="m02-card"><p className="break">Follow-up evidence: {parent.digest}</p><button type="button" className="secondary" disabled={blocked} onClick={()=>setParent(null)}>Remove follow-up</button></div>}<label>Message<textarea ref={composerRef} required maxLength={4096} value={draft} onChange={e=>setDraft(e.target.value)} disabled={blocked} rows={2} placeholder="Ask your secretary…"/></label><button disabled={blocked||!pinId||draft.trim().length===0||new TextEncoder().encode(draft).length>4096}>Queue message</button>{!pinId&&<p className="muted">A current approved deployment is required before submitting messages.</p>}</form>
  </div>
  {exact&&<div className="conversation-inspector" role="region" aria-label="Response details" tabIndex={-1} ref={inspectorRef}><button className="secondary" onClick={closeInspector}><ArrowLeft aria-hidden="true"/>Back to conversation</button><TaskDetail key={exact.task.id} api={api} base={base} id={exact.task.id} online={online} followUp={continueConversation} expected={exact.task} requestTitle={exact.message}/></div>}
 </div>
 </article>;
}
const listPageSize=8;
type TaskFilter=WorkGroup|'all';
function WorkRecordRow({api,base,task,revision,selected,onSelect,onCancel,blocked,messageTitle,messageUnavailable}:{api:Api;base:string;task:C.M03TaskSummary;revision:number;selected:boolean;onSelect:()=>void;onCancel:()=>void;blocked:boolean;messageTitle:string|undefined;messageUnavailable:boolean}){
 const title=useQuery({queryKey:['ui02-full-title',base,revision,task.id,task.pinId,task.eventId],enabled:task.kind!=='message',queryFn:async({signal})=>{
  const detail=await api(base+'/tasks/'+task.id,C.M03TaskDetail,{signal});
  if(detail.id!==task.id||detail.pinId!==task.pinId||detail.eventId!==task.eventId||detail.kind!==task.kind)throw new Error('Mismatched work record.');
  return titleFor(detail);
 },retry:false,staleTime:30000,gcTime:60000,refetchOnWindowFocus:false});
 const label=task.kind==='message'?messageTitle:(!title.error?title.data:undefined),unavailable=task.kind==='message'?messageUnavailable:!!title.error;
 return <div className={`m02-card work-list-record${selected?' work-list-selected':''}`}>
  <button type="button" className="work-list-select" aria-label={`Inspect work: ${label??task.kind}`} aria-current={selected?'true':undefined} onClick={onSelect}>
   <span className="work-list-copy"><strong>{label??(task.kind==='assignment'?'Assignment':task.kind==='message'?'Message':'Scheduled work')}</strong><span className={`work-list-status${task.state==='submitted'?' work-success':''}`}>{task.kind} · {labels[task.state]}</span><span className="muted">{date(task.updatedAt)}{unavailable?' · Title unavailable':''}</span></span><ArrowRight aria-hidden="true"/>
  </button>
  {task.cancelRequested&&task.state!=='cancelled'&&<p>Cancellation requested; cleanup may still be pending.</p>}
  {['queued','running'].includes(task.state)&&!task.cancelRequested&&<button className="secondary" disabled={blocked} onClick={onCancel}>Cancel work</button>}
 </div>;
}
function WorkRecords({api,base,online,blocked,d,selected,setSelected,followUp,cancelTask,initialGroup,employment,legacyRecords}:{api:Api;base:string;online:boolean;blocked:boolean;d:Dashboard;selected:string|null;setSelected:(id:string|null)=>void;followUp:((p:Parent)=>void)|undefined;cancelTask:(id:string)=>void;initialGroup:TaskFilter;employment:C.Employment;legacyRecords:boolean}){
 const scoped=legacyRecords?d.tasks:d.tasks.filter(t=>t.kind==='assignment');
 const [filter,setFilter]=useState<TaskFilter>(initialGroup),[page,setPage]=useState(()=>Math.max(0,Math.floor((initialGroup==='all'?scoped:workGroupRecords(scoped,initialGroup)).findIndex(t=>t.id===selected)/listPageSize)));
 const listRef=useRef<HTMLHeadingElement>(null),detailRef=useRef<HTMLDivElement>(null),qc=useQueryClient();
 const rows=filter==='all'?scoped:workGroupRecords(scoped,filter),pages=Math.max(1,Math.ceil(rows.length/listPageSize)),current=Math.min(page,pages-1);
 const visible=rows.slice(current*listPageSize,(current+1)*listPageSize);
 const exact=selected?scoped.find(t=>t.id===selected):undefined;
 const messageTasks=visible.filter(t=>t.kind==='message');
 if(exact?.kind==='message'&&!messageTasks.some(t=>t.id===exact.id))messageTasks.push(exact);
 const messages=useQuery({queryKey:['ui02-full-messages',base,employment.revision,messageTasks.map(t=>[t.id,t.pinId,t.eventId])],enabled:online&&messageTasks.length>0,queryFn:({signal})=>readMessageTitles(api,base,messageTasks,signal),retry:false,staleTime:30000,gcTime:60000,refetchOnWindowFocus:false});
 useEffect(()=>()=>{qc.removeQueries({queryKey:['ui02-full-title',base,employment.revision]});qc.removeQueries({queryKey:['ui02-full-messages',base,employment.revision]});},[qc,base,employment.revision]);
 function choose(id:string){setSelected(id);requestAnimationFrame(()=>{detailRef.current?.focus({preventScroll:true});detailRef.current?.scrollIntoView({block:'start',behavior:'auto'});});}
 function back(){setSelected(null);requestAnimationFrame(()=>{listRef.current?.focus({preventScroll:true});listRef.current?.scrollIntoView({block:'start',behavior:'auto'});});}
 const total=Object.values(d.counts).reduce((sum,n)=>sum+n,0);
 return <section className="work-browser" aria-label="Work records">
  <div className="work-browser-list" role="region" aria-label="Task list">
   <h3 ref={listRef} tabIndex={-1}>Task list</h3>
   <div className="work-list-filters" role="group" aria-label="Filter work records">{([{id:'all',label:legacyRecords?'All work':'All tasks'},...workGroups] as const).map(g=><button key={g.id} type="button" className="secondary" aria-pressed={g.id===filter} onClick={()=>{setFilter(g.id);setPage(0);setSelected(null)}}>{g.label}</button>)}</div>
   <p className="muted">{rows.length} recent {legacyRecords?(rows.length===1?'record':'records'):(rows.length===1?'assignment':'assignments')}{total>d.tasks.length?' · History limited to the latest '+d.tasks.length+' records':''}</p>
   {visible.length===0?<p>No matching recent work.</p>:visible.map(t=><WorkRecordRow key={t.id} api={api} base={base} task={t} revision={employment.revision} selected={selected===t.id} onSelect={()=>choose(t.id)} onCancel={()=>cancelTask(t.id)} blocked={blocked} messageTitle={!messages.error?messages.data?.[t.id]:undefined} messageUnavailable={(messages.isSuccess||messages.isError)&&!messages.data?.[t.id]}/>)}
   {pages>1&&<div className="work-list-pages"><button type="button" className="secondary" aria-label="Previous task page" disabled={current===0} onClick={()=>setPage(current-1)}><ChevronLeft aria-hidden="true"/></button><span>Page {current+1} of {pages}</span><button type="button" className="secondary" aria-label="Next task page" disabled={current+1>=pages} onClick={()=>setPage(current+1)}><ChevronRight aria-hidden="true"/></button></div>}
  </div>
  <div className={`work-browser-detail${selected?' work-detail-active':''}`} role="region" aria-label="Task details" ref={detailRef} tabIndex={-1}>
   {selected&&<button type="button" className="secondary work-back" onClick={back}><ArrowLeft aria-hidden="true"/> Back to tasks</button>}
   {exact?<TaskDetail key={exact.id} api={api} base={base} id={exact.id} expected={exact} online={online} followUp={followUp} requestTitle={!messages.error?messages.data?.[exact.id]:undefined}/>:selected?<p role="alert">This task is not in the authorized recent work window. Return to the task list.</p>:<div className="work-detail-empty"><ListChecks aria-hidden="true"/><h3>Select a task</h3><p className="muted">Review what was requested, delivered and what needs attention.</p></div>}
  </div>
 </section>;
}
function Work({api,base,online,pinId,blocked,command,d,selected,setSelected,followUp,employment,initialGroup,legacyRecords}:{api:Api;base:string;online:boolean;pinId:string|null;blocked:boolean;command:CommandState;d:Dashboard;selected:string|null;setSelected:(s:string|null)=>void;followUp:((p:Parent)=>void)|undefined;employment:C.Employment;initialGroup:WorkGroup|'all';legacyRecords:boolean}){
 const [objective,setObjective]=useState(''),[criteria,setCriteria]=useState(''),[firstAt,setFirstAt]=useState(''),[interval,setInterval]=useState('86400');
 const schedules=useRead(api,base,'/schedules',TaskList,online);
 const validAssignment=!!C.M03TaskInput.safeParse({pinId,eventId:'00000000-0000-4000-8000-000000000001',kind:'assignment',payload:{objective,acceptanceCriteria:[criteria],payload:{}}}).success;
 function submit(){const eventId=crypto.randomUUID(),r=C.M03TaskInput.safeParse({pinId,eventId,kind:'assignment',payload:{objective,acceptanceCriteria:[criteria],payload:{}}});if(!r.success)return;command.start({label:'Assignment',send:async()=>{const result=await api(base+'/tasks',C.M03TaskDetail,{method:'POST',key:eventId,body:r.data});requireMatch(result.eventId===r.data.eventId&&result.pinId===r.data.pinId&&result.kind===r.data.kind);return result;},done:()=>{setObjective('');setCriteria('');}});}
 function schedule(){const eventId=crypto.randomUUID(),dateValue=new Date(firstAt);if(!Number.isFinite(dateValue.getTime()))return;const r=C.M03ScheduleInput.safeParse({pinId,eventId,firstAt:dateValue.toISOString(),intervalSeconds:Number(interval),payload:{purpose:'Scheduled briefing'}});if(!r.success)return;command.start({label:'Schedule',send:async()=>{const result=await api(base+'/schedules',C.M03Schedule,{method:'POST',key:eventId,body:r.data});requireMatch(result.eventId===r.data.eventId&&result.pinId===r.data.pinId&&result.intervalSeconds===r.data.intervalSeconds);return result;},done:()=>setFirstAt('')});}
 function cancel(kind:'tasks'|'schedules',id:string){if(!window.confirm('Request cancellation? Existing external effects or cleanup may still be pending.'))return;const key=crypto.randomUUID();command.start({label:'Cancellation',send:()=>api(base+'/'+kind+'/'+id+'/cancel',z.strictObject({cancelled:z.boolean()}),{method:'POST',body:{},key}),acknowledgement:result=>z.strictObject({cancelled:z.boolean()}).parse(result).cancelled?'Cancellation request acknowledged. Review current status and cleanup.':'Server did not confirm cancellation. Review current status.',done:()=>{}});}
 return <article className="panel tasks-workspace"><div className="tasks-heading"><h2>{legacyRecords?'Work records':'Tasks'}</h2><span className="muted">{legacyRecords?'All activity':'Assignments only'}</span></div><div className="task-create"><h3><Plus aria-hidden="true"/> New task</h3><form onSubmit={e=>{e.preventDefault();submit();}}><label>Assignment objective<textarea placeholder="What should the employee accomplish?" required maxLength={4096} value={objective} disabled={blocked} onChange={e=>setObjective(e.target.value)}/></label><label>Acceptance criteria<textarea placeholder="What would a satisfactory result include?" required maxLength={1024} value={criteria} disabled={blocked} onChange={e=>setCriteria(e.target.value)}/></label><button disabled={blocked||!pinId||!validAssignment}>Queue assignment</button>{!pinId&&<p className="muted">A current approved deployment is required.</p>}</form></div>
 <WorkRecords api={api} base={base} online={online} blocked={blocked} d={d} selected={selected} setSelected={setSelected} followUp={followUp} cancelTask={id=>cancel('tasks',id)} initialGroup={initialGroup} employment={employment} legacyRecords={legacyRecords}/>
 <h3 className="task-schedule-heading"><CalendarClock aria-hidden="true"/> Scheduled briefings</h3><form onSubmit={e=>{e.preventDefault();schedule();}}><label>First scheduled time (local)<input type="datetime-local" required value={firstAt} disabled={blocked} onChange={e=>setFirstAt(e.target.value)}/></label><label>Interval (seconds)<input type="number" min={60} max={604800} required value={interval} disabled={blocked} onChange={e=>setInterval(e.target.value)}/></label><button disabled={blocked||!pinId||!firstAt}>Schedule briefing</button></form><ReadState pending={schedules.isPending} error={schedules.error}/>{!schedules.error&&schedules.data?.items.map(s=><div className="m02-card" key={s.id}><p>{s.active?'Scheduled':'Inactive'} · {date(s.nextAt)} · every {s.intervalSeconds} seconds</p>{s.active&&<button className="secondary" disabled={blocked} onClick={()=>cancel('schedules',s.id)}>Cancel briefing</button>}</div>)}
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
