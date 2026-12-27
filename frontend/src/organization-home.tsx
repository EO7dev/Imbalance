import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {ArrowDownRight, ArrowRight, Bot, Building2, CheckCircle2, CircleAlert, Clock3, LockKeyhole, RefreshCw, ScanLine} from 'lucide-react';
import {Link} from 'react-router-dom';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import type {Api} from './api';
import {listSchema,RequestError} from './api';
import {Feedback} from './foundation';
import {workGroupRecords,workGroups as groups} from './work-hierarchy';
import './organization-home.css';

type Dashboard=z.infer<typeof C.M07Dashboard>;
const taskLabels:Record<z.infer<typeof C.M03TaskState>,string>={queued:'Queued · not executed',running:'Running',submitted:'Submitted · not independently verified',failed:'Failed',cancelled:'Cancelled',reconciliation_required:'Outcome uncertain · reconcile'};
const compactTaskLabels:Record<z.infer<typeof C.M03TaskState>,string>={queued:'Queued',running:'Running',submitted:'Submitted',failed:'Failed',cancelled:'Cancelled',reconciliation_required:'Uncertain'};
const kindLabels:Record<z.infer<typeof C.M03EventKind>,string>={assignment:'Assignment',message:'Message',scheduled:'Scheduled work'};
const selectLabels:Record<C.Employment['status'],string>={active:'Active employment',suspended:'Suspended',terminated:'Terminated'};
const formatDate=(s:string)=>new Date(s).toLocaleDateString(undefined,{month:'short',day:'numeric'});
const route=(e:C.Employment)=>`/org/${e.organizationId}/employee/${e.id}`;
const workRoute=(e:C.Employment,task?:string)=>`${route(e)}?view=work${task?'&task='+encodeURIComponent(task):''}`;

function checkDashboard(value:Dashboard,employment:C.Employment){
 if(value.employmentId!==employment.id||new Set(value.tasks.map(t=>t.id)).size!==value.tasks.length)throw new Error('Workspace response scope or records do not match.');
 // The server totals and recent rows can reflect concurrent commits. Never
 // show a conflicting projection as authoritative; request a fresh read.
 for(const state of C.M03TaskState.options){if(value.tasks.filter(t=>t.state===state).length>value.counts[state])throw new Error('Work records changed during refresh.');}
 return value;
}
const detailPayload=z.object({objective:z.string().min(1).max(4096)});
const scheduledPayload=z.object({purpose:z.string().min(1).max(1024)});
export function titleFor(detail:C.M03TaskDetail){
 const payload=detail.payload;
 if(detail.kind==='assignment'){const parsed=detailPayload.safeParse(payload);return parsed.success?parsed.data.objective:kindLabels.assignment;}
 if(detail.kind==='message')return kindLabels.message;
 const parsed=scheduledPayload.safeParse(payload);return parsed.success?parsed.data.purpose:kindLabels.scheduled;
}
/** M07 follow-ups store a structured, quoted evidence envelope in the SDK
 * payload. Only the conversation endpoint has the authoritative original
 * message. Never guess whether a user-authored JSON string is an envelope. */
export async function readMessageTitles(api:Api,base:string,tasks:C.M03TaskSummary[],signal:AbortSignal){
 const remaining=new Map(tasks.map(t=>[t.id,t]));const seen=new Set<string>();const cursors=new Set<string>();const titles:Record<string,string>={};let after:string|null=null;
 for(let page=0;page<2&&remaining.size>0;page++){
  const data:z.infer<typeof C.M07ChatPage>=await api(base+'/conversation'+(after?'?after='+encodeURIComponent(after):''),C.M07ChatPage,{signal});
  for(const record of data.items){
   if(seen.has(record.task.id))throw new Error('Conversation records are ambiguous.');seen.add(record.task.id);
   const expected=remaining.get(record.task.id);if(!expected)continue;
   if(record.task.kind!=='message'||record.task.eventId!==expected.eventId||record.task.pinId!==expected.pinId)throw new Error('Message record does not match selected work.');
   titles[record.task.id]=record.message;remaining.delete(record.task.id);
  }
  if(!data.next||remaining.size===0)break;if(cursors.has(data.next))throw new Error('Conversation cursor repeated.');cursors.add(data.next);after=data.next;
 }
 return titles;
}
function TaskRow({api,employment,task,messageTitle,messageUnavailable}:{api:Api;employment:C.Employment;task:C.M03TaskSummary;messageTitle:string|undefined;messageUnavailable:boolean}){
 const base=`/organizations/${employment.organizationId}/employments/${employment.id}/tasks/${task.id}`;
 // All authorized rows stay in the list, but titles are hydrated only when
 // a row enters its scroll region (or receives keyboard focus). No 100-read
 // fan-out when the dashboard mounts; completed titles remain cached.
 const rowRef=useRef<HTMLLIElement>(null),[entered,setEntered]=useState(false);
 useEffect(()=>{const row=rowRef.current;if(entered||task.kind==='message'||!row||typeof IntersectionObserver==='undefined')return;
  const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setEntered(true);observer.disconnect();}},{root:row.closest('.task-list')});
  observer.observe(row);return ()=>observer.disconnect();
 },[entered,task.kind]);
 const detail=useQuery({queryKey:['ui02-title',base,task.pinId,task.eventId,employment.revision],enabled:task.kind!=='message'&&entered,queryFn:async({signal})=>{
  const result=await api(base,C.M03TaskDetail,{signal});
  if(result.id!==task.id||result.pinId!==task.pinId||result.eventId!==task.eventId||result.kind!==task.kind)throw new Error('Task response does not match the selected record.');
  return titleFor(result);
 },retry:false,staleTime:30000,gcTime:60000,refetchOnWindowFocus:false});
 // No raw deliverables, progress, payloads or credentials are retained by
 // this summary query: only its exact verified display title is returned.
 const title=task.kind==='message'?messageTitle||kindLabels.message:(!detail.error&&detail.data)||kindLabels[task.kind];const titleUnavailable=task.kind==='message'?messageUnavailable:!!detail.error;
 const cancellation=task.cancelRequested&&task.state!=='cancelled';
 const fullStatus=taskLabels[task.state]+(cancellation?' · Cancellation requested':'')+(titleUnavailable?' · Title unavailable':'');
 const compactStatus=cancellation&&(task.state==='queued'||task.state==='running')?'Cancel requested':compactTaskLabels[task.state];
 const displayTitle=titleUnavailable?'Title unavailable':title;
 const date=formatDate(task.updatedAt);
 return <li ref={rowRef} onFocus={()=>setEntered(true)} onPointerEnter={()=>setEntered(true)}><Link className="home-task" to={workRoute(employment,task.id)} aria-label={`${title} · ${fullStatus} · ${date} · View details`}><strong className="task-title" title={titleUnavailable?title+' · Title unavailable':title}>{displayTitle}</strong><span className="task-meta" title={fullStatus}>{compactStatus}</span><span className="task-detail-link">View details</span><time dateTime={task.updatedAt}>{date}</time></Link></li>;
}
function GroupBand({api,employment,d,group,total,messageTitles,messagesResolved}:{api:Api;employment:C.Employment;d:Dashboard;group:typeof groups[number];total:number;messageTitles:Record<string,string>|undefined;messagesResolved:boolean}){
 const count=group.states.reduce((sum,state)=>sum+d.counts[state],0);
 const countText=`${count.toLocaleString()} of ${total.toLocaleString()} ${total===1?'task':'tasks'} ${group.id==='submitted'?'completed':group.id}`;
 const rows=workGroupRecords(d.tasks,group.id);const Icon=group.id==='incomplete'?CircleAlert:group.id==='pending'?Clock3:CheckCircle2;
 return <section className={`work-band band-${group.id}`} aria-label={group.label}><div className="band-header"><span className="band-icon"><Icon aria-hidden="true"/></span><div className="band-heading"><h3>{group.label}</h3>{group.id==='submitted'&&<p className="muted">Submitted, not independently verified.</p>}</div><span className="band-count">{countText}</span></div>
 {rows.length>0?<ul className="task-list" tabIndex={0} aria-label={`${group.label} tasks`}>{rows.map(t=><TaskRow key={t.id+':'+t.eventId+':'+t.pinId} api={api} employment={employment} task={t} messageTitle={messageTitles?.[t.id]} messageUnavailable={messagesResolved&&!messageTitles?.[t.id]}/>)}</ul>:count>0?<p className="band-note">Earlier records are outside the recent work window.</p>:<p className="band-note">{group.id==='incomplete'?'No incomplete work.':group.id==='pending'?'No pending work.':'No submitted work.'}</p>}
 {count>rows.length&&rows.length>0&&<p className="band-note">{rows.length} of {count} records in the recent work window.</p>}
 </section>;
}
function WorkStatus({api,employment,role,d,refresh,refreshing}:{api:Api;employment:C.Employment;role:string|undefined;d:Dashboard;refresh:()=>void;refreshing:boolean}){
 const total=groups.reduce((n,g)=>n+g.states.reduce((m,s)=>m+d.counts[s],0),0);
 const messageTasks=d.tasks.filter(t=>t.kind==='message');
 const base=`/organizations/${employment.organizationId}/employments/${employment.id}`;const qc=useQueryClient();
 // Reuse immutable display titles only while this exact authorized summary
 // is open. Purge every display-only query for this employment revision on
 // departure, scope/revision switch, offline or authorization failure.
 useEffect(()=>()=>{qc.removeQueries({predicate:q=>q.queryKey[0]==='ui02-title'&&typeof q.queryKey[1]==='string'&&q.queryKey[1].startsWith(base+'/tasks/')&&q.queryKey[4]===employment.revision});qc.removeQueries({queryKey:['ui02-original-messages',base,employment.revision]});},[qc,base,employment.revision]);
 const messages=useQuery({queryKey:['ui02-original-messages',base,employment.revision,messageTasks.map(t=>[t.id,t.eventId,t.pinId])],enabled:messageTasks.length>0,queryFn:({signal})=>readMessageTitles(api,base,messageTasks,signal),retry:false,staleTime:30000,gcTime:60000,refetchOnWindowFocus:false});
 const titles=!messages.error?messages.data:undefined;
 const busy=refreshing||messages.isFetching;
 function refreshOverview(){refresh();if(messageTasks.length>0)void messages.refetch();}
 return <article className="panel overview-card work-status" aria-label="Selected employee work status"><div className="overview-heading"><h2>Work status</h2><div className="work-header-actions"><Link className="home-work-link" to={workRoute(employment)}>View {total>d.tasks.length?'recent':'all'} work <ArrowRight aria-hidden="true"/></Link><button type="button" className="secondary icon-control" aria-label="Refresh work status" title="Refresh work status" aria-busy={busy} disabled={busy} onClick={refreshOverview}><RefreshCw className={busy?'working-icon':undefined} aria-hidden="true"/></button></div></div><div className="work-identity"><span className="work-identity-icon"><Bot aria-hidden="true"/></span><div><strong className="employee-name">{employment.agentName}</strong><p className="muted employee-role">{role??'AI employee'}</p></div></div>
 <div className="work-status-meta"><span className={d.execution.runtimeAvailable?'runtime-chip runtime-available':'runtime-chip runtime-blocked'}><LockKeyhole aria-hidden="true"/>{d.execution.runtimeAvailable?'Runtime reported available':'Execution unavailable'}</span><span className="muted">{total.toLocaleString()} {total===1?'record':'records'}</span></div>
 <div className="work-bands">{groups.map(g=><GroupBand key={g.id} api={api} employment={employment} d={d} group={g} total={total} messageTitles={titles} messagesResolved={messages.isError||messages.isSuccess}/>)}</div>
 {total>d.tasks.length&&<p className="work-window muted">Latest {d.tasks.length} of {total.toLocaleString()} records shown in work history.</p>}
 </article>;
}
function OrganizationTree({organization,employees,selected,role,onSelect,more}:{organization:C.Organization;employees:C.Employment[];selected:C.Employment|undefined;role:string|undefined;onSelect:(id:string)=>void;more:boolean}){
 return <article className="panel overview-card organization-tree" aria-label="Organization structure"><h2>Organization</h2><div className="org-diagram"><div className="org-root"><span className="org-root-icon"><Building2 aria-hidden="true"/></span><span className="org-node-copy"><strong>{organization.name}</strong><span>Employer</span></span></div>
 {employees.length>0?<ul className="org-children">{employees.map(e=><li key={e.id}><button className="org-node" type="button" aria-pressed={selected?.id===e.id} onClick={()=>onSelect(e.id)}><span className="org-node-icon"><Bot aria-hidden="true"/></span><span className="org-node-copy"><strong>{e.agentName}</strong><span>{selected?.id===e.id&&role?role:'AI employee'}</span><span className="employment-state"><i className={e.status==='active'?'employment-dot dot-active':'employment-dot'} aria-hidden="true"/>{selectLabels[e.status]}</span></span>{selected?.id===e.id&&<ArrowDownRight className="selected-node-icon" aria-hidden="true"/>}</button></li>)}</ul>:<div className="tree-empty"><Bot aria-hidden="true"/><p>No employees yet.</p></div>}
 {more&&<p className="muted tree-page-note">More relationships are available in the employee list below.</p>}</div>
 {selected&&<div className="tree-selection">{organization.role==='owner'?<Link className="tree-open" to={route(selected)}>Employee details <ArrowRight aria-hidden="true"/></Link>:<a className="tree-open" href={`#employee-${selected.id}`}>Employment details <ArrowRight aria-hidden="true"/></a>}</div>}
 </article>;
}
export function OrganizationHome({api,organization,employees,more}:{api:Api;organization:C.Organization;employees:C.Employment[];more:boolean}){
 const [choice,setChoice]=useState<string|null>(null);const statusAnchor=useRef<HTMLDivElement>(null);
 function selectEmployee(id:string){setChoice(id);statusAnchor.current?.focus({preventScroll:true});statusAnchor.current?.scrollIntoView({block:'start',behavior:'auto'});}
 const selected=employees.find(e=>e.id===choice)??employees.find(e=>e.status==='active')??employees.find(e=>e.status==='suspended')??employees[0];
 const base=selected?`/organizations/${organization.id}/employments/${selected.id}`:null;
 const owner=organization.role==='owner';
 const dashboard=useQuery({queryKey:['ui02-dashboard',base,selected?.revision],enabled:owner&&!!base&&!!selected,queryFn:async({signal})=>{if(!base||!selected)throw new Error('No selected employee.');return checkDashboard(await api(base+'/workspace',C.M07Dashboard,{signal}),selected)},retry:false,refetchInterval:15000,refetchOnWindowFocus:false});
 const d=owner&&!dashboard.error&&dashboard.data?.employmentId===selected?.id?dashboard.data:undefined;
 const exactPin=d?.execution.pin&&d.execution.pin.employmentRevision===selected?.revision?d.execution.pin:null;
 const version=useQuery({queryKey:['ui02-role',base,exactPin?.versionId,exactPin?.versionFingerprint,selected?.revision],enabled:owner&&!!base&&!!exactPin&&selected?.status==='active',queryFn:async({signal})=>{
  if(!base||!exactPin)throw new Error('No exact version.');const result=await api(base+'/versions',listSchema(C.EmployerVersion),{signal});
  return result.items.find(v=>v.id===exactPin.versionId&&v.fingerprint===exactPin.versionFingerprint)?.role??null;
 },retry:false,refetchOnWindowFocus:false,staleTime:30000});
 const role=owner&&!version.error&&version.data?version.data:undefined;
 const unavailable=dashboard.error instanceof RequestError&&(dashboard.error.status===401||dashboard.error.status===403||dashboard.error.status===404);
 return <div className="organization-overview"><div ref={statusAnchor} tabIndex={-1} className="work-overview-anchor" role="region" aria-label="Selected employee work summary">
 {owner&&selected&&d?<WorkStatus key={selected.id+':'+selected.revision} api={api} employment={selected} role={role} d={d} refreshing={dashboard.isFetching} refresh={()=>{void dashboard.refetch()}}/>:<article className="panel overview-card work-status" aria-label="Selected employee work status"><h2>Work status</h2>{!owner?<div className="work-empty"><LockKeyhole aria-hidden="true"/><p>Work records are available to the organization owner.</p></div>:!selected?<div className="work-empty"><ScanLine aria-hidden="true"/><p>No employee work to display.</p></div>:dashboard.error?<><Feedback tone="warning">{unavailable?'Work records are unavailable.':'Work status could not be refreshed.'}</Feedback>{!unavailable&&<button type="button" className="secondary" onClick={()=>{void dashboard.refetch()}}>Refresh work status</button>}</>:<Feedback tone="pending">Reading current work records…</Feedback>}</article>}</div><OrganizationTree organization={organization} employees={employees} selected={selected} role={role} onSelect={selectEmployee} more={more}/>
 </div>;
}
