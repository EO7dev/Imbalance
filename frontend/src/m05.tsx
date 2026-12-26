import {useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {isDeterministicRejection,RequestError} from './api';
import type {Api} from './api';

const errors:Record<string,string>={UNAUTHENTICATED:'Your session expired.',FORBIDDEN:'This action is not authorized.',NOT_FOUND:'Record unavailable in this scope.',INVALID_INPUT:'Check the submitted fields.',CONFLICT:'The current state conflicts with this request. Review the records.',STALE_REVISION:'The revision changed. Refresh and review.',INVALID_TRANSITION:'This transition is unavailable.',IDEMPOTENCY_CONFLICT:'The prior command differs. Inspect its state.',UNAVAILABLE:'The service is unavailable; no outcome has been confirmed.'};
function errorText(e:unknown){return e instanceof RequestError?errors[e.code]??'Request outcome is not confirmed.':e instanceof z.ZodError?'The server returned an unsupported response.':'The request outcome is not confirmed.'}
const list=<T,>(schema:z.ZodType<T>)=>z.strictObject({items:z.array(schema).max(1024)});
const memoryList=list(C.M05Memory),lessonList=list(C.M05Lesson),transferList=list(C.M05Transfer),snapshotList=list(C.M05Snapshot);
const catalogList=list(z.strictObject({id:C.Id,digest:C.M05Digest,count:z.number().int().min(0).max(64),createdAt:C.M05Timestamp}));
type Memory=z.infer<typeof C.M05Memory>;
type Lesson=z.infer<typeof C.M05Lesson>;
type Transfer=z.infer<typeof C.M05Transfer>;
type Technique=z.infer<typeof C.M05PortableTechnique>;
type Context=z.infer<typeof C.M05PortableContext>;
const time=(value:string)=>new Date(value).toLocaleString();
const enumValue=<T extends string>(options:readonly T[],input:string)=>options.find(x=>x===input);

function Section({title,children}:{title:string;children:ReactNode}){
 const [opened,setOpened]=useState(false),[visible,setVisible]=useState(false);
 return <section className="m03-section"><button type="button" className="secondary" aria-expanded={visible} onClick={()=>{setOpened(true);setVisible(v=>!v)}}>{visible?'Close '+title:title}</button>{opened&&<div hidden={!visible}>{children}</div>}</section>;
}
function useRead<T>(api:Api,path:string,schema:z.ZodType<T>,enabled=true){
 return useQuery({queryKey:['m05',path],queryFn:({signal})=>api(path,schema,{signal}),retry:false,refetchOnWindowFocus:false,enabled});
}
function ReadStatus({queries,onRefresh}:{queries:readonly {isPending:boolean;isFetching:boolean;error:unknown}[];onRefresh:()=>void}){
 return <><button type="button" className="secondary" disabled={queries.some(q=>q.isFetching)} onClick={onRefresh}>Refresh learning records</button>{queries.some(q=>q.isFetching)&&<p role="status" className="muted">Loading learning records…</p>}{queries.some(q=>q.error)&&<p role="alert" className="error">{errorText(queries.find(q=>q.error)?.error)}</p>}</>;
}
function useCommand(refresh:()=>Promise<void>){
 const running=useRef(false),hold=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
 async function run<T>(submit:(key:string)=>Promise<T>,verify:(r:T)=>void){
  if(running.current||hold.current)return;running.current=true;setBusy(true);setError(null);setNotice(null);
  try{const response=await submit(crypto.randomUUID());verify(response);await refresh();setNotice('Server acknowledged the exact command; current records refreshed. This is not proof of live execution or professional certification.')}
  catch(e){setError(errorText(e));if(isDeterministicRejection(e)){try{await refresh()}catch{hold.current=true;setUncertain(true)}}else{hold.current=true;setUncertain(true)}}
  finally{running.current=false;setBusy(false)}
 }
 async function reconcile(){
  if(running.current)return;running.current=true;setBusy(true);setError(null);setNotice(null);
  try{await refresh();hold.current=false;setUncertain(false);setNotice('Current records refreshed. Inspect them before making a new request.')}
  catch(e){setError(errorText(e))}finally{running.current=false;setBusy(false)}
 }
 return {run,reconcile,busy,disabled:busy||uncertain,uncertain,error,notice,setError};
}
type Command=ReturnType<typeof useCommand>;
function Feedback({command}:{command:Command}){
 return <>{command.error&&<p role="alert" className="error">{command.error}</p>}{command.uncertain&&<><p role="alert" className="error">Outcome unknown. Inspect current records before making a new request. Do not blindly resubmit.</p><button className="secondary" type="button" disabled={command.busy} onClick={()=>void command.reconcile()}>Inspect current learning state</button></>}{command.notice&&<p role="status" className="muted">{command.notice}</p>}</>;
}
function Confirm({checked,onChange,children,disabled}:{checked:boolean;onChange:(v:boolean)=>void;children:ReactNode;disabled:boolean}){
 return <label className="m02-check"><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)} disabled={disabled}/><span>{children}</span></label>;
}
function MemoryPanel({api,base,scope}:{api:Api;base:string;scope:Memory['scope']}){
 const path=base+'/memory',q=useRead(api,path,memoryList);
 const cmd=useCommand(async()=>{await q.refetch({throwOnError:true})});
 const [key,setKey]=useState(''),[kind,setKind]=useState<Memory['kind']>('fact'),[text,setText]=useState(''),[tags,setTags]=useState(''),[expiry,setExpiry]=useState(''),[editing,setEditing]=useState<Memory|null>(null);
 const records=q.error?undefined:q.data?.items;
 const valid=records?.every(r=>r.scope===scope)===true;
 const latest=new Map<string,Memory>();if(valid)for(const record of records??[]){const prior=latest.get(record.key);if(!prior||record.revision>prior.revision)latest.set(record.key,record)}
 const stale=editing!==null&&(!valid||latest.get(editing.key)?.revision!==editing.revision||latest.get(editing.key)?.revoked===true);
 const allowed=valid&&!q.isFetching&&!cmd.disabled;
 const clear=()=>{setKey('');setKind('fact');setText('');setTags('');setExpiry('');setEditing(null)};
 const edit=(m:Memory)=>{setEditing(m);setKey(m.key);setKind(m.kind);setText(m.text);setTags(m.tags.join(','));setExpiry(m.expiresAt??'');cmd.setError(null)};
 function save(){
  if(!allowed||stale)return;
  const body=C.M05MemoryInput.safeParse({key,kind,text,tags:tags.trim()?tags.split(',').map(s=>s.trim()):[],expiresAt:expiry.trim()||null,expectedRevision:editing?.revision??0});
  if(!body.success){cmd.setError('Enter a valid memory key, content, tags and optional ISO expiry.');return;}
  if(!editing&&latest.has(key)){cmd.setError('This memory key exists. Choose a correction from the current record.');return}
  void cmd.run(id=>api(path,C.M05Memory,{method:'POST',body:body.data,key:id}),r=>{
   if(r.scope!==scope||r.key!==body.data.key||r.kind!==body.data.kind||r.text!==body.data.text||r.tags.length!==body.data.tags.length||r.tags.some(t=>!body.data.tags.includes(t))||r.revision!==body.data.expectedRevision+1||r.revoked||(r.expiresAt===null)!==(body.data.expiresAt===null)||(r.expiresAt!==null&&body.data.expiresAt!==null&&Date.parse(r.expiresAt)!==Date.parse(body.data.expiresAt)))throw new Error('Unexpected memory acknowledgement');
   clear();
  });
 }
 function revoke(m:Memory){
  if(!allowed||latest.get(m.key)?.id!==m.id||m.revoked||!window.confirm('Revoke this exact current memory revision? Historical records are retained.'))return;
  void cmd.run(id=>api(path+'/'+m.id+'/revoke',C.M05Memory,{method:'POST',body:{expectedRevision:m.revision},key:id}),r=>{
   if(r.scope!==scope||r.key!==m.key||r.kind!==m.kind||r.revision!==m.revision+1||!r.revoked)throw new Error('Unexpected revocation acknowledgement');
   if(editing?.key===m.key)clear();
  });
 }
 return <div aria-label={scope==='organization'?'Organization memory controls':'Employment memory controls'} className="m02-form">
  <h3>{scope==='organization'?'Organization-owned business memory':'Employment-local working memory'}</h3>
  <p className="muted">Owner-authored records, not model output. Never store credentials, raw secrets or sensitive data beyond what is necessary. These private records cannot be transferred into another employer’s experience. Corrections and revocation retain history.</p>
  <ReadStatus queries={[q]} onRefresh={()=>void q.refetch()}/>
  {records&&!valid&&<p role="alert" className="error">Unexpected memory scope. Records hidden.</p>}
  <form onSubmit={e=>{e.preventDefault();save()}} autoComplete="off"><fieldset disabled={!allowed||stale}><legend>{editing?'Correct memory revision '+editing.revision:'Create memory record'}</legend>
   <label>Memory key<input required maxLength={40} value={key} disabled={!!editing} onChange={e=>setKey(e.target.value)}/></label>
   <label>Memory kind<select value={kind} onChange={e=>{const k=enumValue(C.M05MemoryInput.shape.kind.options,e.target.value);if(k)setKind(k)}}>{C.M05MemoryInput.shape.kind.options.map(k=><option key={k}>{k}</option>)}</select></label>
   <label>Memory text<textarea required maxLength={1024} value={text} onChange={e=>setText(e.target.value)}/></label>
   <label>Memory tags (comma separated)<input maxLength={328} value={tags} onChange={e=>setTags(e.target.value)}/></label>
   <label>Memory expiry (optional ISO date/time with offset)<input maxLength={40} placeholder="2027-01-01T00:00:00Z" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
   <button type="submit">{editing?'Save corrected memory':'Create memory'}</button>
  </fieldset></form>
  {editing&&<button className="secondary" type="button" disabled={cmd.busy} onClick={clear}>Cancel correction</button>}{stale&&<p role="alert" className="error">This revision is stale. Cancel and select the current record.</p>}
  <Feedback command={cmd}/>
  {valid&&records?.length===0&&<p className="muted">No memory records.</p>}
  {valid&&records?.map(m=>{const current=latest.get(m.key)?.revision===m.revision;return <article className="m02-card" aria-label={'Memory '+m.key+' revision '+m.revision} key={m.id+':'+m.revision}>
   <div className="m02-title"><strong className="break">{m.key}</strong><span className="m02-tag">{m.revoked?'revoked':!current?'historical':'current'}</span></div>
   <p>{m.kind} · revision {m.revision}{m.expiresAt?' · expires '+time(m.expiresAt):''}</p><p className="break">{m.text}</p><p className="muted break">Tags: {m.tags.join(', ')||'None'}</p>
   {current&&!m.revoked&&<div className="row"><button type="button" className="secondary" disabled={!allowed} onClick={()=>edit(m)}>Correct memory</button><button type="button" className="secondary" disabled={!allowed} onClick={()=>revoke(m)}>Revoke memory</button></div>}
  </article>})}
 </div>;
}
export function OrganizationMemory({api,orgId}:{api:Api;orgId:string}){
 return <article className="panel"><h2>Business memory</h2><Section title="Manage organization memory"><MemoryPanel api={api} base={'/organizations/'+orgId} scope="organization"/></Section></article>;
}
function LessonReview({api,base,lesson,command,allowed}:{api:Api;base:string;lesson:Lesson;command:Command;allowed:boolean}){
 const [feedback,setFeedback]=useState(''),[reviewed,setReviewed]=useState(false);
 function review(decision:z.infer<typeof C.M05Review>['decision']){
  if(!allowed||command.disabled||(decision==='validate'&&!reviewed))return;
  const parsed=C.M05Review.safeParse({expectedRevision:lesson.revision,decision,feedback});
  if(!parsed.success){command.setError('Provide short review feedback.');return}
  if(decision==='validate'&&!window.confirm('Validate this exact local lesson after inspecting its source evidence? This is not professional certification.'))return;
  if(decision==='revoke'&&!window.confirm('Revoke this exact lesson? Future retrieval is blocked; history remains.'))return;
  setReviewed(false);
  void command.run(key=>api(base+'/lessons/'+lesson.id+'/review',C.M05Lesson,{method:'POST',body:parsed.data,key}),r=>{
   if(r.id!==lesson.id||r.revision!==lesson.revision+1||r.state!==(decision==='validate'?'validated':decision==='reject'?'rejected':'revoked')||r.sourceRunId!==lesson.sourceRunId||r.evidenceDigest!==lesson.evidenceDigest)throw new Error('Unexpected review acknowledgement');
   setFeedback('');
  });
 }
 const active=lesson.state==='validated'||lesson.state==='quarantined'||lesson.state==='superseded';
 return <article className="m02-card" aria-label={'Lesson '+lesson.id}><div className="m02-title"><strong className="break">{lesson.content.topic}</strong><span className="m02-tag">{lesson.state}</span></div>
  <p className="muted break">Revision {lesson.revision} · proposed confidence {lesson.content.confidence}/100 (not independently measured){lesson.content.expiresAt?' · expires '+time(lesson.content.expiresAt):''}</p>
  <p className="break">Applicability: {lesson.content.applicability.join(', ')||'None specified'}</p><h4>Proposed procedure (untrusted)</h4><ol>{lesson.content.procedure.map((p,i)=><li key={i} className="break">{p}</li>)}</ol>
  <h4>Exceptions</h4><ul>{lesson.content.exceptions.map((p,i)=><li key={i} className="break">{p}</li>)}</ul>
  <p className="muted break">Source run: <code>{lesson.sourceRunId}</code><br/>Evidence digest: <code>{lesson.evidenceDigest}</code>{lesson.supersedes&&<><br/>Supersedes: <code>{lesson.supersedes}</code></>}</p>
  {lesson.state==='quarantined'&&<p className="error">Quarantined. Not active experience. Inspect actual work and outcome before local validation.</p>}
  {active&&<fieldset disabled={!allowed||command.disabled}><legend>Review lesson</legend><label>Review feedback<textarea maxLength={512} value={feedback} onChange={e=>setFeedback(e.target.value)}/></label>
   {lesson.state==='quarantined'&&<><Confirm checked={reviewed} onChange={setReviewed} disabled={!allowed||command.disabled}>I inspected the exact source run and evidence; this procedure is applicable only under the reviewed conditions.</Confirm><div className="row"><button type="button" disabled={!reviewed||!feedback} onClick={()=>review('validate')}>Validate local lesson</button><button type="button" className="secondary" disabled={!feedback} onClick={()=>review('reject')}>Reject lesson</button></div></>}
   {(lesson.state==='validated'||lesson.state==='superseded')&&<button type="button" className="secondary" disabled={!feedback} onClick={()=>review('revoke')}>Revoke lesson</button>}
  </fieldset>}
 </article>;
}
function TransferCard({api,path,record,command,source,allowed}:{api:Api;path:string;record:Transfer;command:Command;source:boolean;allowed:boolean}){
 const [agreed,setAgreed]=useState(false);
 function decide(decision:z.infer<typeof C.M05TransferDecision>['decision']){
  if(!allowed||command.disabled||(decision==='approve'&&!agreed)||!window.confirm(decision==='approve'?'Approve only the exact generalized technique, context and digest displayed?':'Apply this exact transfer decision? Revocation blocks future retrieval but cannot undo previously delivered context.'))return;
  const body=C.M05TransferDecision.parse({expectedRevision:record.revision,digest:record.digest,decision});setAgreed(false);
  void command.run(key=>api(path+'/'+record.id+(source?'/revoke':'/review'),C.M05Transfer,{method:'POST',body,key}),r=>{
   if(r.id!==record.id||r.revision!==record.revision+1||r.digest!==record.digest||r.content.technique!==record.content.technique||r.content.context!==record.content.context||r.state!==(decision==='approve'?'approved':decision==='reject'?'rejected':'revoked'))throw new Error('Unexpected transfer decision');
  });
 }
 return <article className="m02-card" aria-label={'Knowledge transfer '+record.id}><div className="m02-title"><strong className="break">{record.content.technique} · {record.content.context}</strong><span className="m02-tag">{record.state}</span></div>
  <p className="muted break">Transfer digest: <code>{record.digest}</code><br/>Revision {record.revision}</p>
  {record.state==='consented'&&!source&&<fieldset disabled={!allowed||command.disabled}><legend>Creator review</legend><Confirm checked={agreed} onChange={setAgreed} disabled={!allowed||command.disabled}>I reviewed this exact generic technique and its applicability. No private employer material is authorized.</Confirm><div className="row"><button type="button" disabled={!agreed} onClick={()=>decide('approve')}>Approve generalized knowledge</button><button type="button" className="secondary" onClick={()=>decide('reject')}>Reject transfer</button></div></fieldset>}
  {(record.state==='consented'||record.state==='approved')&&(source||record.state==='approved')&&<button type="button" className="secondary" disabled={!allowed||command.disabled} onClick={()=>decide('revoke')}>Revoke transfer</button>}
  {record.state==='consented'&&source&&<p className="muted">Employer consent recorded. Distinct creator review still required.</p>}{record.state==='approved'&&<p className="muted">Approved generalized knowledge. Not adopted by any employment automatically.</p>}{record.state==='revoked'&&<p className="muted">Transfer revoked; future retrieval must be refused.</p>}
 </article>;
}
function EmploymentLessons({api,base,employment}:{api:Api;base:string;employment:C.Employment}){
 const lessons=useRead(api,base+'/lessons',lessonList),transfers=useRead(api,base+'/transfers',transferList);
 const command=useCommand(async()=>{await Promise.all([lessons.refetch({throwOnError:true}),transfers.refetch({throwOnError:true})])});
 const [lessonId,setLessonId]=useState(''),[technique,setTechnique]=useState<Technique>('verify-source'),[context,setContext]=useState<Context>('general'),[consentBinding,setConsentBinding]=useState('');
 const ls=lessons.error?undefined:lessons.data?.items,ts=transfers.error?undefined:transfers.data?.items;
 const selected=ls?.find(l=>l.id===lessonId&&l.state==='validated');
 const binding=selected?JSON.stringify([selected.id,selected.revision,selected.evidenceDigest,technique,context]):'',agreed=!!binding&&consentBinding===binding;
 const allowed=!!ls&&!!ts&&!lessons.isFetching&&!transfers.isFetching&&employment.status==='active';
 function consent(){
  if(!allowed||!selected||!agreed||command.disabled||!window.confirm('Consent to portability of only this exact generic technique and context, not the private lesson, raw evidence or employer information?'))return;
  const body=C.M05TransferInput.parse({lessonId:selected.id,expectedRevision:selected.revision,content:{technique,context}});
  setConsentBinding('');
  void command.run(key=>api(base+'/transfers',C.M05Transfer,{method:'POST',body,key}),r=>{
   if(r.content.technique!==technique||r.content.context!==context||r.state!=='consented')throw new Error('Unexpected consent acknowledgement');
   setLessonId('');
  });
 }
 const reviewAllowed=!!ls&&!!ts&&!lessons.isFetching&&!transfers.isFetching;
 return <div className="m02-form" aria-label="Employment lesson review"><h3>Local lessons and transfer consent</h3><p className="muted">Employer-local lessons are private. A generic technique and context may be proposed for transfer only with explicit source consent and distinct creator review. No free text, proprietary code, raw evidence or identifiers travel with the agent. Revocation prevents future retrieval but cannot retract already delivered context.</p>
  <ReadStatus queries={[lessons,transfers]} onRefresh={()=>{void lessons.refetch();void transfers.refetch()}}/>
  {ls?.length===0&&<p className="muted">No local lessons proposed.</p>}{ls?.map(l=><LessonReview key={l.id+':'+l.revision} api={api} base={base} lesson={l} command={command} allowed={reviewAllowed}/>)}
  <form onSubmit={e=>{e.preventDefault();consent()}}><fieldset disabled={!allowed||command.disabled}><legend>Consent to generalized transfer</legend>
   <label>Validated source lesson<select value={lessonId} onChange={e=>{setLessonId(e.target.value);setConsentBinding('')}}><option value="">Select validated lesson</option>{ls?.filter(l=>l.state==='validated').map(l=><option value={l.id} key={l.id}>{l.content.topic} · revision {l.revision}</option>)}</select></label>
   <label>Generalized technique<select value={technique} onChange={e=>{const t=enumValue(C.M05PortableTechnique.options,e.target.value);if(t){setTechnique(t);setConsentBinding('')}}}>{C.M05PortableTechnique.options.map(t=><option key={t}>{t}</option>)}</select></label>
   <label>Generalized context<select value={context} onChange={e=>{const c=enumValue(C.M05PortableContext.options,e.target.value);if(c){setContext(c);setConsentBinding('')}}}>{C.M05PortableContext.options.map(c=><option key={c}>{c}</option>)}</select></label>
   <Confirm checked={agreed&&!!selected} onChange={v=>setConsentBinding(v?binding:'')} disabled={!selected||!allowed||command.disabled}>I have checked confidentiality, licensing and rights and authorize only the displayed generic technique and context from this exact lesson revision.</Confirm>
   <button type="submit" disabled={!selected||!agreed}>Consent to transfer</button>
  </fieldset></form>
  <Feedback command={command}/>{ts?.length===0&&<p className="muted">No knowledge transfers consented.</p>}{ts?.map(t=><TransferCard key={t.id+':'+t.revision} api={api} path={base+'/transfers'} record={t} command={command} source allowed={reviewAllowed}/>)}
 </div>;
}
function EmployerSnapshots({api,base,employment}:{api:Api;base:string;employment:C.Employment}){
 const execution=useRead(api,base+'/execution',C.M03Execution),catalog=useRead(api,base+'/experience-snapshots',catalogList);
 const current=execution.error?undefined:execution.data?.pin,pinId=current?.id;
 const adoption=useRead(api,base+'/experience-adoption/'+(pinId??'unconfigured'),C.M05Adoption,!!pinId);
 const command=useCommand(async()=>{const refreshed=await execution.refetch({throwOnError:true});await catalog.refetch({throwOnError:true});if(refreshed.data?.pin?.id===pinId&&pinId)await adoption.refetch({throwOnError:true});});
 const [snapshotId,setSnapshotId]=useState(''),[adoptionBinding,setAdoptionBinding]=useState('');
 const available=catalog.error?undefined:catalog.data?.items,selected=available?.find(s=>s.id===snapshotId);
 const ack=adoption.error?undefined:adoption.data;
 const binding=pinId&&ack?JSON.stringify([pinId,ack.revision,snapshotId,selected?.digest??null]):'',agreed=!!binding&&binding===adoptionBinding;
 const changed=!!ack&&(selected?.id??null)!==ack.snapshotId;
 const allowed=!!current&&!!ack&&ack.pinId===pinId&&employment.status==='active'&&current.employmentRevision===employment.revision&&!execution.isFetching&&!catalog.isFetching&&!adoption.isFetching&&!!catalog.data&&!catalog.error&&(execution.data?.status==='configured'||execution.data?.status==='blocked');
 function adopt(){
  if(!allowed||!pinId||!ack||!agreed||!changed||(snapshotId!==''&&!selected)||command.disabled||!window.confirm('Apply this exact experience snapshot selection to the displayed executable pin? It affects future runs only where authority remains current.'))return;
  const body=C.M05AdoptInput.parse({pinId,snapshotId:selected?.id??null,expectedRevision:ack.revision});
  setAdoptionBinding('');
  void command.run(key=>api(base+'/experience-adoption',C.M05Adoption,{method:'POST',body,key}),r=>{
   if(r.pinId!==body.pinId||r.snapshotId!==body.snapshotId||r.revision!==body.expectedRevision+1)throw new Error('Unexpected adoption acknowledgement');
  });
 }
 return <div aria-label="Experience snapshot adoption" className="m02-form"><h3>Professional experience opt-in</h3><p className="muted">A snapshot is immutable, not certified. Only the active deployment pin can adopt a selected release. Previously revoked knowledge remains unavailable after rollback or adoption. Proprietary lesson content is not shown to employers.</p>
  <ReadStatus queries={pinId?[execution,catalog,adoption]:[execution,catalog]} onRefresh={()=>{void execution.refetch();void catalog.refetch();if(pinId)void adoption.refetch()}}/>
  {!current&&<p className="error">No current executable pin. Experience adoption blocked.</p>}
  {execution.data&&!execution.data.runtimeAvailable&&<p className="error">Live sandbox execution is unavailable. Adoption records configuration only.</p>}
  {current&&<p className="muted break">Pin: <code>{current.id}</code>{ack?.pinId===pinId&&<><br/>Adoption revision {ack?.revision} · selected snapshot: <code>{ack?.snapshotId??'None'}</code></>}</p>}
  {available?.length===0&&<p className="muted">No professional experience snapshots available.</p>}
  {available?.map(s=><article className="m02-card" aria-label={'Available experience snapshot '+s.id} key={s.id}><p className="break">Snapshot <code>{s.id}</code><br/>Digest <code>{s.digest}</code></p><p className="muted">{s.count} generalized entries · {time(s.createdAt)}</p></article>)}
  <form onSubmit={e=>{e.preventDefault();adopt()}}><fieldset disabled={!allowed||command.disabled}><legend>Select or roll back experience snapshot</legend><label>Experience snapshot<select value={snapshotId} onChange={e=>{setSnapshotId(e.target.value);setAdoptionBinding('')}}><option value="">None (no portable experience)</option>{snapshotId!==''&&!selected&&<option value={snapshotId} disabled>Previously selected snapshot unavailable; choose again</option>}{available?.map(s=><option key={s.id} value={s.id}>{s.id} · {s.count} entries</option>)}</select></label>
   <Confirm checked={agreed} onChange={v=>setAdoptionBinding(v?binding:'')} disabled={!allowed||command.disabled}>I opt in to this exact snapshot (or none) on the current deployment pin.</Confirm><button type="submit" disabled={!agreed||!changed||(snapshotId!==''&&!selected)}>Apply experience selection</button>
  </fieldset></form><Feedback command={command}/>
 </div>;
}
export function EmploymentLearning({api,employment}:{api:Api;employment:C.Employment}){
 const base='/organizations/'+employment.organizationId+'/employments/'+employment.id;
 return <><Section title="Manage employment memory"><MemoryPanel api={api} base={base} scope="employment"/></Section><Section title="Review local lessons and transfers"><EmploymentLessons api={api} base={base} employment={employment}/></Section><Section title="Manage experience adoption"><EmployerSnapshots api={api} base={base} employment={employment}/></Section></>;
}
function CreatorPanel({api,agentId}:{api:Api;agentId:string}){
 const base='/agents/'+agentId,transfers=useRead(api,base+'/transfers',transferList),snapshots=useRead(api,base+'/experience-snapshots',snapshotList);
 const command=useCommand(async()=>{await Promise.all([transfers.refetch({throwOnError:true}),snapshots.refetch({throwOnError:true})])});
 const ts=transfers.error?undefined:transfers.data?.items,ss=snapshots.error?undefined:snapshots.data?.items;
 const allowed=!!ts&&!!ss&&!transfers.isFetching&&!snapshots.isFetching;
 const [ids,setIds]=useState<string[]>([]),[previousId,setPreviousId]=useState(''),[publicationBinding,setPublicationBinding]=useState('');
 const approved=ts?.filter(t=>t.state==='approved')??[];
 const selectionValid=ids.every(id=>approved.some(t=>t.id===id))&&(!previousId||ss?.some(s=>s.id===previousId)===true);
 const binding=selectionValid?JSON.stringify([previousId,ids.map(id=>approved.find(t=>t.id===id)).map(t=>[t?.id,t?.digest,t?.revision])]):'',agreed=!!binding&&publicationBinding===binding;
 function publish(){
  if(!allowed||!agreed||!selectionValid||command.disabled||!window.confirm('Publish an immutable snapshot of the exact selected approved generalized transfers? Employers must explicitly adopt it.'))return;
  const body=C.M05SnapshotInput.safeParse({transferIds:ids,previousId:previousId||null});if(!body.success){command.setError('Select at most 64 unique approved transfers.');return}
  setPublicationBinding('');
  void command.run(key=>api(base+'/experience-snapshots',C.M05Snapshot,{method:'POST',body:body.data,key}),r=>{
   if(r.previousId!==body.data.previousId||r.transferIds.length!==body.data.transferIds.length||r.transferIds.some(id=>!body.data.transferIds.includes(id)))throw new Error('Unexpected publication acknowledgement');
   setIds([]);setPreviousId('');
  });
 }
 return <div className="m02-form" aria-label="Creator experience management"><h3>Professional experience and history</h3><p className="muted">Only employer-authorized generalized techniques are shown in Studio; private lessons, feedback, employer identities and raw evidence are excluded. Review explicitly, publish an immutable snapshot, and let each employer opt in. No professional certification or automatic learning activation.</p>
  <ReadStatus queries={[transfers,snapshots]} onRefresh={()=>{void transfers.refetch();void snapshots.refetch()}}/>
  {ts?.length===0&&<p className="muted">No generalized knowledge transfers.</p>}{ts?.map(t=><TransferCard key={t.id+':'+t.revision} api={api} path={base+'/transfers'} record={t} command={command} source={false} allowed={allowed}/>)}
  <form onSubmit={e=>{e.preventDefault();publish()}}><fieldset disabled={!allowed||command.disabled||!selectionValid}><legend>Publish immutable experience snapshot</legend>
   <label>Previous snapshot (optional)<select value={previousId} onChange={e=>{setPreviousId(e.target.value);setPublicationBinding('')}}><option value="">None</option>{ss?.map(s=><option value={s.id} key={s.id}>{s.id}</option>)}</select></label>
   {approved.map(t=><Confirm key={t.id} checked={ids.includes(t.id)} disabled={command.disabled||(!ids.includes(t.id)&&ids.length>=64)} onChange={v=>{setIds(old=>v?[...old,t.id]:old.filter(id=>id!==t.id));setPublicationBinding('')}}>{t.content.technique} · {t.content.context} · {t.digest}</Confirm>)}
   <p className="muted">{ids.length}/64 approved transfers selected. An empty snapshot contains no professional experience.</p>
   <Confirm checked={agreed} onChange={v=>setPublicationBinding(v?binding:'')} disabled={!allowed||command.disabled}>Publish only these explicitly selected, approved transfers.</Confirm><button type="submit" disabled={!agreed}>Publish experience snapshot</button>
  </fieldset></form>
  {!selectionValid&&<><p className="error" role="alert">Selection no longer valid; refresh and review before publishing.</p><button type="button" className="secondary" onClick={()=>{setIds([]);setPreviousId('');setPublicationBinding('')}}>Clear stale selection</button></>}
  <Feedback command={command}/>{ss?.length===0&&<p className="muted">No professional experience snapshots published.</p>}{ss?.map(s=><article className="m02-card" key={s.id} aria-label={'Published snapshot '+s.id}><strong className="break">{s.id}</strong><p className="muted break">Digest <code>{s.digest}</code><br/>Previous: <code>{s.previousId??'None'}</code></p><p>{s.transferIds.length} generalized entries · {time(s.createdAt)}</p><ul>{s.transferIds.map(id=><li className="break" key={id}>{id}</li>)}</ul></article>)}
 </div>;
}
export function CreatorLearning({api,agentId}:{api:Api;agentId:string}){return <Section title="Manage professional experience"><CreatorPanel api={api} agentId={agentId}/></Section>}
