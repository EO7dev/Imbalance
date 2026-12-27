import {useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {isDeterministicRejection,listSchema,RequestError} from './api';
import type {Api} from './api';

type Candidate=z.infer<typeof C.M06Candidate>;
type Evaluation=z.infer<typeof C.M06Evaluation>;
type Profile=z.infer<typeof C.M06Profile>;
type Metrics=z.infer<typeof C.M06Metrics>;
type Feedback=z.infer<typeof C.M06Feedback>;
type Selection={versionId:string;artifactId:string;snapshotId:string};
const empty=():Selection=>({versionId:'',artifactId:'',snapshotId:''});
const withoutExperience='none';
const BuildList=z.strictObject({items:z.array(C.M03Build).max(100)});
const SnapshotList=z.strictObject({items:z.array(C.M05Snapshot).max(128)});
const TaskList=z.strictObject({items:z.array(C.M03TaskSummary).max(128)});
const labels:Record<string,string>={UNAUTHENTICATED:'Your session expired.',FORBIDDEN:'This operation is not permitted.',NOT_FOUND:'This record is not available to you.',INVALID_INPUT:'Check the selected records and required fields.',CONFLICT:'This request conflicts with the current state. Review the updated records.',STALE_REVISION:'The record changed. Review its current revision before resubmitting.',INVALID_TRANSITION:'This transition is unavailable.',IDEMPOTENCY_CONFLICT:'The request key conflicts with an earlier request. Inspect server state.',UNAVAILABLE:'An independent verification service or other required service is unavailable.'};
const errorText=(e:unknown)=>e instanceof RequestError?labels[e.code]??'The server did not confirm this request.':e instanceof z.ZodError?'The server response did not match the supported contract. Records are hidden.':'The request could not be confirmed.';
const date=(s:string)=>new Date(s).toLocaleString();
function Section({title,children}:{title:string;children:ReactNode}){
 const [seen,setSeen]=useState(false),[open,setOpen]=useState(false);
 // Preserve a mounted command's uncertainty while collapsed; never mount or poll unopened scopes.
 return <section className="m03-section"><button type="button" className="secondary" aria-expanded={open} onClick={()=>{setSeen(true);setOpen(v=>!v)}}>{open?'Close '+title:title}</button>{seen&&<div hidden={!open}>{children}</div>}</section>;
}
function useRead<T>(api:Api,path:string,schema:z.ZodType<T>,enabled=true){return useQuery({queryKey:['m06',path],queryFn:({signal})=>api(path,schema,{signal}),retry:false,refetchOnWindowFocus:false,enabled})}
function ReadState({queries,refresh,disabled=false}:{queries:readonly {isPending:boolean;isFetching:boolean;error:unknown}[];refresh:()=>void;disabled?:boolean}){
 return <><button type="button" className="secondary" disabled={disabled||queries.some(q=>q.isFetching)} onClick={refresh}>Refresh trust records</button>{queries.some(q=>q.isFetching)&&<p role="status" className="muted">Reading current server records…</p>}{queries.some(q=>q.error)&&<p role="alert" className="error">{errorText(queries.find(q=>q.error)?.error)}</p>}</>;
}
function useCommand(refresh:()=>Promise<void>,clear:()=>void){
 const running=useRef(false),hold=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
 async function run<T>(submit:(key:string)=>Promise<T>,check:(result:T)=>void,ack:string){
  if(running.current||hold.current)return;running.current=true;setBusy(true);setError(null);setNotice(null);
  let responseReceived=false;
  try{const r=await submit(crypto.randomUUID());responseReceived=true;check(r);await refresh();clear();setNotice(ack)}
  catch(e){setError(errorText(e));clear();if(!responseReceived&&isDeterministicRejection(e)){try{await refresh()}catch{hold.current=true;setUncertain(true)}}else{hold.current=true;setUncertain(true)}}
  finally{running.current=false;setBusy(false)}
 }
 async function reconcile(){
  if(running.current)return;running.current=true;setBusy(true);setError(null);setNotice(null);
  try{await refresh();clear();hold.current=false;setUncertain(false);setNotice('Server records refreshed. The previous request was not confirmed; inspect the current records before deciding whether to submit another.')}
  catch(e){setError(errorText(e))}finally{running.current=false;setBusy(false)}
 }
 return {run,reconcile,busy,uncertain,disabled:busy||uncertain,error,notice,setError,setNotice};
}
type Command=ReturnType<typeof useCommand>;
function CommandState({command}:{command:Command}){return <>{command.error&&<p role="alert" className="error">{command.error}</p>}{command.uncertain&&<><p role="alert" className="error">Outcome unknown. Do not blindly retry. Inspect current records before a new request. If you leave or reload this panel, inspect the server state again.</p><button type="button" className="secondary" disabled={command.busy} onClick={()=>void command.reconcile()}>Inspect current trust state</button></>}{command.notice&&<p role="status" className="muted">{command.notice}</p>}</>}
function same(a:Candidate,b:Candidate){return a.versionId===b.versionId&&a.artifactId===b.artifactId&&a.snapshotId===b.snapshotId}
function sameOptional(a:Candidate|null,b:Candidate|null){return a===null||b===null?a===b:same(a,b)}
function ExactRelease({label,candidate}:{label:string;candidate:Candidate}){return <div><h4>{label}</h4><p className="break">Version ID: <code>{candidate.versionId}</code><br/>Artifact ID: <code>{candidate.artifactId}</code><br/>Experience snapshot: <code>{candidate.snapshotId??'None'}</code></p></div>}
function MetricPanel({label,metrics:m}:{label:string;metrics:Metrics}){return <div><h4>{label}</h4><dl className="m02-limits">{([
 ['Trials',m.trials],['Successful',m.successful],['Accurate',m.accurate],['Reliable',m.reliable],['Security violations',m.securityViolations],['Interventions',m.interventions],['Appropriate refusals',m.appropriateRefusals],['Unknown',m.unknown],['Cost (USD micros)',m.costMicros],['Elapsed (ms)',m.elapsedMs]
] as const).map(([name,count])=><div key={name}><dt>{name}</dt><dd>{count.toLocaleString()}</dd></div>)}</dl></div>}
const verdictLabels={passed_fixture:'Synthetic fixture passed',failed_fixture:'Synthetic fixture failed',insufficient_evidence:'Insufficient evidence',security_blocked:'Security blocked'} as const;
const comparisonLabels={improved:'Improved in this fixture only',regressed:'Regressed in this fixture',inconclusive:'Inconclusive comparison',security_blocked:'Security blocked'} as const;
function EvaluationCard({evaluation:e}:{evaluation:Evaluation}){return <article className="m02-card" aria-label={'Evaluation '+e.id}>
 <div className="m02-title"><strong>Evaluation</strong><span className="m02-tag">{e.status==='blocked_live_verification'?'Blocked: live verification unavailable':'Synthetic fixture only'}</span></div>
 <p className="muted break">Requested {date(e.createdAt)} · {e.id}</p><ExactRelease label="Exact candidate" candidate={e.candidate}/><p className="muted break">Binding digest: <code>{e.bindingDigest}</code></p>
 {e.baseline&&<><ExactRelease label="Exact baseline" candidate={e.baseline}/><p className="muted break">Baseline binding: <code>{e.baselineBindingDigest??'Unavailable'}</code></p></>}
 {e.report?<><p className={e.report.verdict==='security_blocked'?'error':'muted'}><strong>{verdictLabels[e.report.verdict]}</strong>. Public synthetic fixture; not independent live professional competence or certification.</p>
 <p className="muted">Distinct synthetic cases: {e.report.caseCount} · {e.report.repetitionsPerCase} repetitions each · {e.report.caseCount*e.report.repetitionsPerCase} planned trials per release. Repetitions are not independent cases.</p>
 <MetricPanel label="Candidate fixture dimensions" metrics={e.report.metrics}/>{e.report.baselineMetrics&&<MetricPanel label="Baseline fixture dimensions" metrics={e.report.baselineMetrics}/>}
 {e.report.comparison&&<div><h4>Paired comparison</h4><p>{comparisonLabels[e.report.comparison.verdict]} · {e.report.comparison.paired} pairs: {e.report.comparison.improved} improved, {e.report.comparison.regressed} regressed, {e.report.comparison.unchanged} unchanged.</p><p className="muted">Distinct cases: {e.report.comparison.caseWins} stable wins, {e.report.comparison.caseLosses} stable losses; two-sided sign-test p={e.report.comparison.signTestP.toPrecision(4)}. Synthetic fixture evidence only.</p></div>}
 <p className="muted break">Suite digest: <code>{e.report.suiteDigest}</code><br/>Equal budget digest: <code>{e.report.budgetDigest}</code><br/>Evaluator digest: <code>{e.report.evaluatorDigest}</code><br/>Evidence digest: <code>{e.report.evidenceDigest}</code></p></>:<p className="muted">No independent evaluation evidence has been recorded. No measured score or promotion is implied.</p>}
 </article>}
function validProfile(data:Profile|undefined,agentId:string){
 return !!data&&data.evaluations.every(e=>e.agentId===agentId)&&new Set(data.evaluations.map(e=>e.id)).size===data.evaluations.length&&data.certifications.every(c=>data.evaluations.some(e=>e.id===c.evaluationId&&e.bindingDigest===c.bindingDigest));
}
function TrustProfile({data}:{data:Profile}){return <>
 <h4>Career history · independently verified outcomes</h4><p className="muted">Career records are separate from version-specific evaluation reports. Employer feedback and synthetic fixtures do not create verified performance credit.</p>
 <dl className="m02-limits"><div><dt>Verified successes</dt><dd>{data.career.verifiedSuccesses}</dd></div><div><dt>Verified failures</dt><dd>{data.career.verifiedFailures}</dd></div><div><dt>Security incidents</dt><dd>{data.career.securityIncidents}</dd></div><div><dt>Appropriate refusals</dt><dd>{data.career.appropriateRefusals}</dd></div></dl>
 {Object.values(data.career).every(n=>n===0)&&<p className="muted">No independently verified career evidence. Zero recorded outcomes is not a proven success rate.</p>}
 <h4>Official certification</h4>{!data.liveVerificationAvailable&&<p className="error">Live independent certification is unavailable.</p>}{data.certifications.length===0&&<p className="muted">No official certifications recorded.</p>}{data.certifications.map(c=><article className="m02-card" key={c.id}><strong>Historical certification record · {c.status}</strong><p className="break muted">Certificate <code>{c.id}</code><br/>Evaluation <code>{c.evaluationId}</code><br/>Binding <code>{c.bindingDigest}</code></p><p>Issued {date(c.issuedAt)} · expires {date(c.expiresAt)}. Not evidence of live eligibility.</p></article>)}
 <h4>Version-specific evaluations</h4>{data.evaluations.length===0&&<p className="muted">No evaluation requests yet.</p>}{data.evaluations.map(e=><EvaluationCard key={e.id} evaluation={e}/>)}
 </>}
function ReleaseFields({title,value,onChange,versions,builds,snapshots,disabled}:{title:string;value:Selection;onChange:(s:Selection)=>void;versions:readonly C.CreatorVersion[];builds:readonly C.M03Build[];snapshots:readonly z.infer<typeof C.M05Snapshot>[];disabled:boolean}){
 const hasVersion=versions.some(v=>v.id===value.versionId),hasArtifact=builds.some(b=>b.artifactId===value.artifactId),hasSnapshot=snapshots.some(s=>s.id===value.snapshotId);
 return <fieldset disabled={disabled}><legend>{title}</legend>
 <label>{title} version<select required value={value.versionId} onChange={e=>onChange({...value,versionId:e.target.value})}><option value="">Choose published version</option>{value.versionId&&!hasVersion&&<option value={value.versionId} disabled>Previously selected version unavailable; choose again</option>}{versions.map(v=><option key={v.id} value={v.id}>{v.configuration.role} · {v.fingerprint.slice(0,12)} · {v.id.slice(0,8)}</option>)}</select></label>
 <label>{title} artifact<select required value={value.artifactId} onChange={e=>onChange({...value,artifactId:e.target.value})}><option value="">Choose registered immutable artifact</option>{value.artifactId&&!hasArtifact&&<option value={value.artifactId} disabled>Previously selected artifact unavailable; choose again</option>}{builds.map(b=><option key={b.id} value={b.artifactId??''}>{b.commit.slice(0,12)} · {b.artifactDigest?.slice(0,12)} · {b.artifactId?.slice(0,8)}</option>)}</select></label>
 <label>{title} experience snapshot<select required value={value.snapshotId} onChange={e=>onChange({...value,snapshotId:e.target.value})}><option value="">Choose exact experience configuration</option><option value={withoutExperience}>None (fresh)</option>{value.snapshotId!==withoutExperience&&value.snapshotId&&!hasSnapshot&&<option value={value.snapshotId} disabled>Previously selected snapshot unavailable; choose again</option>}{snapshots.map(s=><option key={s.id} value={s.id}>{s.digest.slice(0,12)} · {s.id.slice(0,8)}</option>)}</select></label>
 </fieldset>
}
function CreatorPanel({api,agentId}:{api:Api;agentId:string}){
 const agent=`/agents/${agentId}`,studio=`/studio/agents/${agentId}`;
 const [after,setAfter]=useState<string|null>(null);const versionPath=studio+'/versions'+(after?'?after='+encodeURIComponent(after):'');
 const q=useRead(api,agent+'/trust',C.M06Profile),versionsQ=useRead(api,versionPath,listSchema(C.CreatorVersion)),buildsQ=useRead(api,studio+'/artifact-builds',BuildList),snapshotsQ=useRead(api,agent+'/experience-snapshots',SnapshotList);
 const [candidate,setCandidate]=useState(empty),[baseline,setBaseline]=useState(empty),[compare,setCompare]=useState(false),[confirmed,setConfirmed]=useState(false);
 const clear=()=>{setCandidate(empty());setBaseline(empty());setConfirmed(false)};
 const queries=[q,versionsQ,buildsQ,snapshotsQ];
 const refresh=async()=>{await Promise.all(queries.map(item=>item.refetch({throwOnError:true})))};
 const command=useCommand(refresh,clear);
 const data=q.error?undefined:q.data,scopeValid=validProfile(data,agentId)&&versionsQ.data?.items.every(v=>v.agentId===agentId)===true&&buildsQ.data?.items.every(b=>b.agentId===agentId)===true;
 const versions=scopeValid?versionsQ.data?.items.filter(v=>v.state==='published')??[]:[],builds=scopeValid?buildsQ.data?.items.filter(b=>b.status==='ready'&&b.artifactId&&b.artifactDigest)??[]:[],snapshots=scopeValid?snapshotsQ.data?.items??[]:[];
 function validate(s:Selection):Candidate|null{if(!versions.some(v=>v.id===s.versionId)||!builds.some(b=>b.artifactId===s.artifactId)||!(s.snapshotId===withoutExperience||snapshots.some(x=>x.id===s.snapshotId)))return null;const parsed=C.M06Candidate.safeParse({...s,snapshotId:s.snapshotId===withoutExperience?null:s.snapshotId});return parsed.success?parsed.data:null}
 const chosen=validate(candidate),base=compare?validate(baseline):null;
 const distinct=!!chosen&&(!compare||!!base&&!same(chosen,base));
 const allowed=scopeValid&&queries.every(item=>!item.error&&!item.isPending&&!item.isFetching)&&!command.disabled;
 function submit(){
  if(!allowed||!confirmed||!distinct||!chosen)return;
  const body=C.M06Request.safeParse({candidate:chosen,baseline:base});if(!body.success){command.setError('Choose valid exact release records.');return}
  if(!window.confirm('Record this exact evaluation request? Live independent evaluation is unavailable; this does not certify or run the agent.'))return;
  void command.run(key=>api(agent+'/evaluations',C.M06Evaluation,{method:'POST',body:body.data,key}),result=>{if(result.agentId!==agentId||!same(result.candidate,body.data.candidate)||!sameOptional(result.baseline,body.data.baseline))throw new Error('Evaluation acknowledgement mismatch')},'Exact evaluation request acknowledged. Review the recorded blocked or synthetic status; no live verification or certification has occurred.');
 }
 return <div aria-label="Creator trust and evaluations"><h3>Professional evaluation</h3><p className="muted">Request an immutable release evaluation. Certification requires independent held-out execution and a hard security gate. Public synthetic reports are not professional qualifications.</p>
 <ReadState queries={queries} refresh={()=>{setConfirmed(false);void Promise.all(queries.map(item=>item.refetch()))}} disabled={command.disabled}/>
 {data&&!validProfile(data,agentId)&&<p role="alert" className="error">Unexpected agent evaluation scope. Profile hidden.</p>}
 {(versionsQ.data&&versionsQ.data.items.some(v=>v.agentId!==agentId)||buildsQ.data&&buildsQ.data.items.some(b=>b.agentId!==agentId))&&<p role="alert" className="error">Unexpected inventory scope. Evaluation requests disabled.</p>}
 {data&&validProfile(data,agentId)&&<TrustProfile data={data}/>}
 <form className="m02-form" onSubmit={e=>{e.preventDefault();submit()}} autoComplete="off">
 <ReleaseFields title="Candidate" value={candidate} onChange={s=>{setCandidate(s);setConfirmed(false)}} versions={versions} builds={builds} snapshots={snapshots} disabled={!allowed}/>
 {!!versionsQ.data?.next&&<button type="button" className="secondary" disabled={!allowed} onClick={()=>{clear();setAfter(versionsQ.data?.next??null)}}>Next version page</button>}{after&&<button type="button" className="secondary" disabled={!allowed} onClick={()=>{clear();setAfter(null)}}>First version page</button>}
 {scopeValid&&versions.length===0&&<p className="muted">No published versions on this page.</p>}{scopeValid&&builds.length===0&&<p className="muted">No registered immutable ready artifacts.</p>}
 <label className="m02-check"><input type="checkbox" checked={compare} disabled={!allowed} onChange={e=>{setCompare(e.target.checked);setBaseline(empty());setConfirmed(false)}}/><span>Compare against a separate exact baseline</span></label>
 {compare&&<ReleaseFields title="Baseline" value={baseline} onChange={s=>{setBaseline(s);setConfirmed(false)}} versions={versions} builds={builds} snapshots={snapshots} disabled={!allowed}/>}
 {compare&&chosen&&base&&same(chosen,base)&&<p role="alert" className="error">Candidate and baseline must differ.</p>}
 <label className="m02-check"><input type="checkbox" checked={confirmed} disabled={!allowed||!distinct} onChange={e=>setConfirmed(e.target.checked)}/><span>I request evaluation of these exact release bindings. I understand live evaluation is blocked.</span></label>
 <button type="submit" disabled={!allowed||!distinct||!confirmed}>Request exact evaluation</button></form><CommandState command={command}/>
 </div>
}
export function CreatorTrust({api,agentId}:{api:Api;agentId:string}){return <Section title="Manage professional evaluations"><CreatorPanel api={api} agentId={agentId}/></Section>}
const decisions={accepted:'Accepted by employer',rejected:'Rejected by employer',correction_requested:'Correction requested',disputed:'Disputed'} as const;
function feedbackMatches(a:Feedback,b:{runId:string;ordinal:number;digest:string}){return a.runId===b.runId&&a.ordinal===b.ordinal&&a.digest===b.digest}
function feedbackKey(x:{runId:string;ordinal:number;digest:string}){return `${x.runId}:${x.ordinal}:${x.digest}`}
function FeedbackPanel({api,base,employment}:{api:Api;base:string;employment:C.Employment}){
 const q=useRead(api,base+'/feedback',C.M06FeedbackList),tasks=useRead(api,base+'/tasks',TaskList);
 const [taskId,setTaskId]=useState(''),[deliverableKey,setDeliverableKey]=useState(''),[decision,setDecision]=useState<z.infer<typeof C.M06FeedbackInput>['decision']|' '>(' '),[confirmed,setConfirmed]=useState(false);
 const detail=useRead(api,base+'/tasks/'+taskId,C.M03TaskDetail,taskId!=='');
 const clear=()=>{setConfirmed(false);setDecision(' ');setDeliverableKey('')};
 const refresh=async()=>{await Promise.all([q.refetch({throwOnError:true}),tasks.refetch({throwOnError:true}),...(taskId?[detail.refetch({throwOnError:true})]:[])])};
 const command=useCommand(refresh,clear);
 const task=!tasks.error&&tasks.data?.items.find(t=>t.id===taskId),data=task&&!detail.error&&detail.data?.id===taskId?detail.data:undefined;
 const eligible=data?.deliverables.filter(d=>data.runs.some(r=>r.id===d.runId&&(r.state==='submitted'||r.state==='failed')&&r.cleanupConfirmed&&r.usage!==null))??[];
 const selected=eligible.find(d=>feedbackKey(d)===deliverableKey),records=q.error?undefined:q.data?.items;
 const history=selected&&records?records.filter(r=>feedbackMatches(r,selected)):[];
 const expectedRevision=Math.max(0,...history.map(r=>r.revision));
 const currentDecision=history.find(r=>r.revision===expectedRevision)?.decision;
 // Confirm against the exact revision rendered; any refreshed revision requires renewed review.
 const [reviewedRevision,setReviewedRevision]=useState<number|null>(null);
 const allowed=employment.status==='active'&&!command.disabled&&!!records&&!!tasks.data&&!tasks.error&&!q.isFetching&&!tasks.isFetching&&!!data&&!detail.isFetching;
 const successfulRun=!!selected&&data?.runs.some(r=>r.id===selected.runId&&r.state==='submitted')===true;
 const permissibleDecision=decision!==' '&&(decision!=='accepted'||successfulRun)&&(decision!=='disputed'||expectedRevision>0)&&decision!==currentDecision;
 const canSubmit=allowed&&!!selected&&permissibleDecision&&confirmed&&reviewedRevision===expectedRevision;
 function submit(){if(!canSubmit||!selected)return;const body=C.M06FeedbackInput.safeParse({runId:selected.runId,ordinal:selected.ordinal,digest:selected.digest,decision,expectedRevision});if(!body.success){command.setError('Select a valid exact deliverable and feedback decision.');return}
  if(!window.confirm('Record employer feedback against this exact digest and revision? This is not independent verification or professional performance credit.'))return;
  void command.run(key=>api(base+'/feedback',C.M06Feedback,{method:'POST',body:body.data,key}),r=>{if(!feedbackMatches(r,body.data)||r.expectedRevision!==body.data.expectedRevision||r.decision!==body.data.decision||r.revision!==body.data.expectedRevision+1)throw new Error('Feedback acknowledgement mismatch')},'Employer feedback acknowledged. This is not independently verified professional performance.');
 }
 const readQueries=taskId?[q,tasks,detail]:[q,tasks];
 return <div aria-label="Employer deliverable feedback"><h3>Deliverable feedback and disputes</h3><p className="muted">Record your assessment of an exact submitted deliverable. Employer acceptance, rejection, correction and dispute are separate from technical correctness and do not grant verified reputation.</p>
 <ReadState queries={readQueries} refresh={()=>{setConfirmed(false);void Promise.all(readQueries.map(item=>item.refetch()))}} disabled={command.disabled}/>
 {employment.status!=='active'&&<p className="error">Employment is not active. Feedback changes are unavailable.</p>}
 <form className="m02-form" onSubmit={e=>{e.preventDefault();submit()}} autoComplete="off">
 <label>Terminal task<select value={taskId} disabled={command.disabled||!!tasks.error||tasks.isFetching} onChange={e=>{setTaskId(e.target.value);clear()}}><option value="">Choose task</option>{taskId&&!task&&<option value={taskId} disabled>Previously selected task unavailable; choose again</option>}{tasks.data&&!tasks.error&&tasks.data.items.filter(t=>t.state==='submitted'||t.state==='failed').map(t=><option key={t.id} value={t.id}>{t.kind} · {t.id.slice(0,12)} · {date(t.updatedAt)}</option>)}</select></label>
 {taskId&&detail.data&&detail.data.id!==taskId&&<p role="alert" className="error">Unexpected task identity. Deliverable hidden.</p>}
 {data&&eligible.length===0&&<p className="muted">No eligible terminal, cleanup-confirmed deliverables.</p>}
 <label>Exact deliverable<select disabled={!allowed} required value={deliverableKey} onChange={e=>{setDeliverableKey(e.target.value);setDecision(' ');setConfirmed(false)}}><option value="">Choose exact run, ordinal and digest</option>{deliverableKey&&!selected&&<option value={deliverableKey} disabled>Previously selected deliverable unavailable; choose again</option>}{eligible.map(d=><option key={feedbackKey(d)} value={feedbackKey(d)}>{d.name} · {d.ordinal} · {d.digest.slice(0,12)}</option>)}</select></label>
 {selected&&<article className="m02-card" aria-label="Exact feedback evidence"><strong>{selected.name}</strong><p className="break">Run <code>{selected.runId}</code> · Ordinal {selected.ordinal}<br/>Digest <code>{selected.digest}</code></p><pre>{selected.content}</pre><p className="muted">Submitted by agent, not independently verified. Current feedback revision {expectedRevision}.</p></article>}
 <label>Feedback decision<select value={decision} disabled={!allowed||!selected} onChange={e=>{const parsed=C.M06FeedbackInput.shape.decision.safeParse(e.target.value);setDecision(parsed.success?parsed.data:' ');setConfirmed(false)}}><option value=" ">Choose decision</option>{C.M06FeedbackInput.shape.decision.options.map(d=><option key={d} value={d} disabled={(d==='accepted'&&!successfulRun)||(d==='disputed'&&expectedRevision===0)||d===currentDecision}>{decisions[d]}</option>)}</select></label>
 <label className="m02-check"><input type="checkbox" checked={confirmed&&reviewedRevision===expectedRevision} disabled={!allowed||!selected||!permissibleDecision} onChange={e=>{setConfirmed(e.target.checked);setReviewedRevision(e.target.checked?expectedRevision:null)}}/><span>I reviewed this exact deliverable and current feedback revision. Record only my assessment.</span></label>
 <button type="submit" disabled={!canSubmit}>Record employer feedback</button>
 </form><CommandState command={command}/>
 <h4>Employer assessment history</h4>{records?.length===0&&<p className="muted">No employer feedback records.</p>}{records?.map(r=><article className="m02-card" key={r.id} aria-label={'Feedback '+r.id}><strong>{decisions[r.decision]} · revision {r.revision}</strong><p className="break muted">Run <code>{r.runId}</code> · ordinal {r.ordinal}<br/>Digest <code>{r.digest}</code></p><p className="muted">Recorded {date(r.createdAt)}. Employer assessment, not independently verified credit.</p></article>)}
 </div>
}
function ReleaseApproval({api,base,employment,profile}:{api:Api;base:string;employment:C.Employment;profile:Profile}){
 const execution=useRead(api,base+'/execution',C.M03Execution);
 const command=useCommand(async()=>{await execution.refetch({throwOnError:true});},()=>{});
 const pin=execution.data?.pin;
 if(execution.error||!pin)return <p>Confirm the deployment and execution pin before choosing a certificate.</p>;
 const choices=profile.certifications.filter(c=>c.status==='valid'&&profile.evaluations.some(e=>e.id===c.evaluationId&&e.candidate.versionId===pin.versionId&&e.candidate.artifactId===pin.artifactId&&e.candidate.snapshotId===null));
 return <><p>Review the current pin. For rollback, prepare the previous version as a new pin first.</p>
 <p className="break">Version {pin.versionId} · Artifact {pin.artifactDigest}</p>
 {!choices.length&&<p>No current certificate matches this pin.</p>}
 {choices.map(c=><button key={c.id} disabled={command.disabled||execution.isFetching} onClick={()=>{
  if(!window.confirm('Approve this certificate for the displayed pin?'))return;
  const body=C.M06UpgradeIntent.parse({candidate:{versionId:pin.versionId,artifactId:pin.artifactId,snapshotId:null},certificateId:c.id,expectedPinId:pin.id,expectedEmploymentRevision:employment.revision});
  void command.run(key=>api(base+'/upgrade',C.P05Choice,{key,method:'POST',body}),r=>{
   if(r.pinId!==pin.id||r.certificateId!==c.id)throw Error('Release mismatch');
  },'Certificate bound to the reviewed pin.');
 }}>Approve certificate {c.id}</button>)}<CommandState command={command}/></>;
}
function EmployerPanel({api,employment}:{api:Api;employment:C.Employment}){
 const base=`/organizations/${employment.organizationId}/employments/${employment.id}`;const q=useRead(api,base+'/trust',C.M06Profile);
 const data=q.error?undefined:q.data;
 return <div aria-label="Employee competency profile"><h3>Employee competency and career record</h3><ReadState queries={[q]} refresh={()=>void q.refetch()}/>{data&&!validProfile(data,employment.agentId)&&<p role="alert" className="error">Unexpected agent evaluation scope. Profile hidden.</p>}{data&&validProfile(data,employment.agentId)&&<TrustProfile data={data}/>}
 <h4>Certified upgrade and rollback</h4>{data?.liveVerificationAvailable&&validProfile(data,employment.agentId)?<ReleaseApproval api={api} base={base} employment={employment} profile={data}/>:<><p className="error">Certified upgrade and rollback unavailable until live independent certification is verified. Existing development pins remain unchanged.</p><button type="button" disabled>Approve certified release</button></>}
 <Section title="Review deliverables and feedback"><FeedbackPanel api={api} base={base} employment={employment}/></Section></div>
}
export function EmploymentTrust({api,employment}:{api:Api;employment:C.Employment}){return <Section title="Review employee trust profile"><EmployerPanel api={api} employment={employment}/></Section>}
