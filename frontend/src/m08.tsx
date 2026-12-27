import {useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {isDeterministicRejection,RequestError} from './api';
import type {Api} from './api';
type Listing=z.infer<typeof C.M08Listing>;
type Command=z.infer<typeof C.M08ListingCommand>;
const errorText=(e:unknown)=>e instanceof RequestError?e.message:'The server did not confirm the request or its response was invalid.';
function Section({title,children}:{title:string;children:ReactNode}){
 const [open,setOpen]=useState(false),[seen,setSeen]=useState(false);
 return <section className="m03-section"><button type="button" className="secondary" aria-expanded={open} onClick={()=>{setSeen(true);setOpen(v=>!v)}}>{open?'Close '+title:title}</button>{seen&&<div hidden={!open}>{children}</div>}</section>;
}
function useRead<T>(api:Api,path:string,schema:z.ZodType<T>){
 return useQuery({queryKey:['m08',path],queryFn:({signal})=>api(path,schema,{signal}),retry:false,refetchOnWindowFocus:false});
}
function Status({query}:{query:{isFetching:boolean;error:unknown}}){return <>{query.isFetching&&<p role="status">Reading current server records…</p>}{query.error&&<p className="error" role="alert">{errorText(query.error)}</p>}</>}
function ReadinessPanel({api}:{api:Api}){
 const q=useRead(api,'/release-readiness',C.M08Readiness);
 return <><Status query={q}/>{!q.error&&q.data&&<div><p className="error">{q.data.pilot==='pending'?'Release evidence verified. Pilot acceptance pending.':'Production release blocked. Independent live verification required.'}</p><ul><li>Certification: {q.data.certification}</li><li>Sandbox: {q.data.sandbox}</li><li>Provider: {q.data.provider}</li><li>Pilot: {q.data.pilot}</li></ul></div>}<button type="button" className="secondary" disabled={q.isFetching} onClick={()=>void q.refetch()}>Refresh release readiness</button></>;
}
export function ReleaseReadiness({api}:{api:Api}){return <Section title="Release readiness"><ReadinessPanel api={api}/></Section>}
function ListingCard({listing:l}:{listing:Listing}){
 return <article className="m02-card" aria-label={'Listing revision '+l.revision}><h4>Revision {l.revision} · {l.status}</h4><p>Unverified · never published · hiring unavailable</p><p className="break"><strong>{l.terms.title}</strong></p><p className="break">{l.terms.responsibilities}</p><p className="break">Limitations: {l.terms.limitations}</p>
 <p className="break">Evaluation: <code>{l.evaluationId}</code><br/>Exact binding: <code>{l.bindingDigest}</code><br/>Version: <code>{l.candidate.versionId}</code><br/>Artifact: <code>{l.candidate.artifactId}</code><br/>Experience: <code>{l.candidate.snapshotId??'None'}</code></p>
 <p>Proposed capabilities: {l.terms.capabilities.join(', ')||'None'}.</p><p>Proposed limits: {l.terms.limits.maxTokens} tokens, {l.terms.limits.maxToolCalls} tool calls, {l.terms.limits.maxSeconds} seconds, {l.terms.limits.maxCostMicros} USD micros.</p><p>Proposed schedule: {l.terms.intervalSeconds===null?'None':l.terms.intervalSeconds+' second interval'}.</p>
 <p>Proposed monthly price: {(l.terms.price.monthlyMinor/100).toFixed(2)} USD · manual settlement only · creator pays compute. Not an accepted employment agreement.</p><p className="muted">{new Date(l.createdAt).toLocaleString()}</p></article>;
}
function ListingPanel({api,agentId}:{api:Api;agentId:string}){
 const path='/agents/'+agentId+'/private-listing',q=useRead(api,path,C.M08Listings),trust=useRead(api,'/agents/'+agentId+'/trust',C.M06Profile);
 const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[edit,setEdit]=useState(0);
 const running=useRef(false),held=useRef(false);
 const valid=!!q.data&&q.data.items.every(l=>l.agentId===agentId),validTrust=!!trust.data&&trust.data.evaluations.every(l=>l.agentId===agentId);
 const current=valid?q.data?.items[0]:undefined;
 async function refresh(){const [r,t]=await Promise.all([q.refetch({throwOnError:true}),trust.refetch({throwOnError:true})]);if(!r.data||r.data.items.some(l=>l.agentId!==agentId)||!t.data||t.data.evaluations.some(l=>l.agentId!==agentId))throw new Error('Scope mismatch');return r.data;}
 async function submit(command:Command){
  if(running.current||held.current)return;running.current=true;setBusy(true);setMessage('');setError('');
  let responseReceived=false;
  try{const saved=await api(path,C.M08Listing,{method:'POST',body:command,key:crypto.randomUUID()});responseReceived=true;
   if(saved.agentId!==agentId||saved.revision!==command.expectedRevision+1||saved.status!==(command.kind==='draft'?'draft':'withdrawn'))throw new Error('Unexpected acknowledgement');
   const records=await refresh();if(!records.items.some(l=>l.revision===saved.revision&&JSON.stringify(l)===JSON.stringify(saved)))throw new Error('Missing acknowledged revision');
   setEdit(x=>x+1);setMessage('Server confirmed private listing revision '+saved.revision+'. No hiring or publication occurred.');
  }catch(e){setError(errorText(e));if(!responseReceived&&isDeterministicRejection(e)){try{await refresh();setEdit(x=>x+1)}catch{held.current=true;setUnknown(true)}}else{held.current=true;setUnknown(true)}}
  finally{running.current=false;setBusy(false)}
 }
 async function reconcile(){if(running.current)return;running.current=true;setBusy(true);setError('');setMessage('');try{await refresh();held.current=false;setUnknown(false);setEdit(x=>x+1);setMessage('Current records refreshed. Inspect them before deciding whether to submit another revision.')}catch(e){setError(errorText(e))}finally{running.current=false;setBusy(false)}}
 const disabled=busy||unknown||q.isFetching||trust.isFetching||!!q.error||!!trust.error||!valid||!validTrust;
 function draft(e:FormEvent<HTMLFormElement>){e.preventDefault();if(disabled)return;const data=new FormData(e.currentTarget);
  const num=(k:string)=>data.get(k)===''?NaN:Number(data.get(k));
  const parsed=C.M08ListingCommand.safeParse({kind:'draft',expectedRevision:current?.revision??0,evaluationId:data.get('evaluation'),terms:{title:data.get('title'),responsibilities:data.get('responsibilities'),limitations:data.get('limitations'),capabilities:data.getAll('capability'),limits:{maxTokens:num('tokens'),maxToolCalls:num('tools'),maxSeconds:num('seconds'),maxCostMicros:num('cost')},intervalSeconds:data.get('interval')===''?null:num('interval'),computePayer:'creator',price:{currency:'USD',monthlyMinor:num('price'),settlement:'manual'}}});
  if(!parsed.success){setError('Check required fields, bounds and supported capability choices.');return;}void submit(parsed.data);
 }
 return <><p className="error">Draft terms grant no permissions. A private offer requires a current independent certificate and employer consent.</p><p>Use printable ASCII text for this draft. Do not include secrets, proprietary instructions or confidential employer data in listing terms.</p><Status query={q}/><Status query={trust}/>{(q.data&&!valid||trust.data&&!validTrust)&&<p role="alert" className="error">Unexpected record scope. Records hidden.</p>}
 {current?.status==='draft'&&!disabled&&<CertifiedOffer key={current.revision} api={api} listing={current}/>}
 <button type="button" className="secondary" disabled={busy||q.isFetching||trust.isFetching} onClick={()=>void reconcile()}>{unknown?'Inspect current listing state':'Refresh private listing records'}</button>
 {error&&<p role="alert" className="error">{error}</p>}{unknown&&<p role="alert" className="error">Outcome unknown. Do not blindly retry. Inspect current listing records before a new request. If reloading, review server state first.</p>}{message&&<p role="status">{message}</p>}
 {!q.error&&valid&&<><h3>Private listing history</h3>{!current&&<p>No drafts yet.</p>}{q.data?.items.map(item=><ListingCard key={item.revision} listing={item}/>)}{current?.status==='draft'&&<button type="button" className="secondary" disabled={disabled} onClick={()=>{if(window.confirm('Withdraw this private draft? Its revision history remains.'))void submit({kind:'withdraw',expectedRevision:current.revision})}}>Withdraw private draft</button>}</>}
 {!trust.error&&validTrust&&trust.data?.evaluations.length===0&&<p>No evaluation records. Request an exact evaluation in Studio before drafting.</p>}
 {!trust.error&&validTrust&&trust.data&&trust.data.evaluations.length>0&&valid&&!q.error&&<form key={edit+':'+(current?.revision??0)} onSubmit={draft}><fieldset disabled={disabled}><legend>Draft a new private revision</legend>
 <label>Evaluation<select name="evaluation" required defaultValue={current?.evaluationId??''}><option value="">Choose exact evaluation</option>{trust.data.evaluations.map(v=><option key={v.id} value={v.id}>{v.id.slice(0,8)} · {v.bindingDigest.slice(0,12)} · unverified</option>)}</select></label>
 <label>Listing title<input name="title" required maxLength={100} defaultValue={current?.terms.title}/></label>
 <label>Responsibilities<input name="responsibilities" required maxLength={1000} defaultValue={current?.terms.responsibilities}/></label>
 <label>Limitations<input name="limitations" required maxLength={1000} defaultValue={current?.terms.limitations}/></label>
 <fieldset><legend>Proposed capabilities (must be within exact candidate ceiling)</legend>{C.ToolId.options.map(x=><label key={x} className="m02-check"><input type="checkbox" name="capability" value={x} defaultChecked={current?.terms.capabilities.includes(x)}/> {x}</label>)}</fieldset>
 <label>Maximum tokens<input name="tokens" type="number" min={1} max={100000} step={1} required defaultValue={current?.terms.limits.maxTokens}/></label>
 <label>Maximum tool calls<input name="tools" type="number" min={0} max={100} step={1} required defaultValue={current?.terms.limits.maxToolCalls}/></label>
 <label>Maximum seconds<input name="seconds" type="number" min={1} max={3600} step={1} required defaultValue={current?.terms.limits.maxSeconds}/></label>
 <label>Maximum cost (USD micros)<input name="cost" type="number" min={1} max={100000000} step={1} required defaultValue={current?.terms.limits.maxCostMicros}/></label>
 <label>Schedule interval seconds (optional)<input name="interval" type="number" min={60} max={604800} step={1} defaultValue={current?.terms.intervalSeconds??''}/></label>
 <label>Monthly price (USD cents, manual settlement)<input name="price" type="number" min={0} max={10000000} step={1} required defaultValue={current?.terms.price.monthlyMinor}/></label>
 <p>Creator-funded compute. No automatic payments, activation or accepted terms.</p><button type="submit">Save private draft</button></fieldset></form>}
 </>;
}
export function CreatorListing({api,agentId}:{api:Api;agentId:string}){return <Section title="Private hiring drafts"><ListingPanel api={api} agentId={agentId}/></Section>}
function ExportPanel({api,employment}:{api:Api;employment:C.Employment}){
 const path='/organizations/'+employment.organizationId+'/employments/'+employment.id+'/export';
 const q=useRead(api,path,C.M08Export),[error,setError]=useState('');
 const data=q.data,valid=data?.organizationId===employment.organizationId&&data.employmentId===employment.id;
 async function download(){setError('');try{const x=await q.refetch({throwOnError:true});const record=x.data;if(!record||record.organizationId!==employment.organizationId||record.employmentId!==employment.id)throw new Error('Scope mismatch');const url=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));try{const link=document.createElement('a');link.href=url;link.download='employment-metadata-'+employment.id+'.json';link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000)}}catch(e){setError(errorText(e))}}
 return <><p>Owner-only export of the latest 100 employment task summaries and server-recorded cost/cleanup metadata. Not a full archive, invoice or provider-confirmed settlement.</p><Status query={q}/>{error&&<p role="alert" className="error">{error}</p>}{data&&!valid&&<p role="alert" className="error">Unexpected employment scope. Export unavailable.</p>}{valid&&!q.error&&<><p>Employment: {data.status} · revision {data.revision} · {data.tasks.length} task summaries.</p>{data.truncated&&<p role="alert">Export truncated. Earlier task summaries are omitted.</p>}<p>Settled recorded usage: {data.costs.settledMicros} USD micros. Outstanding reservations: {data.costs.outstandingReservedMicros} USD micros. Uncertain runs: {data.costs.uncertainRuns}. Unconfirmed cleanup: {data.costs.unconfirmedCleanup}.</p><button type="button" disabled={q.isFetching} onClick={()=>void download()}>Download employment metadata</button></>}<button type="button" className="secondary" disabled={q.isFetching} onClick={()=>void q.refetch()}>Refresh export metadata</button></>;
}
export function EmploymentExport({api,employment}:{api:Api;employment:C.Employment}){return <Section title="Employment metadata export"><ExportPanel api={api} employment={employment}/></Section>}

function CertifiedOffer({api,listing}:{api:Api;listing:Listing}){
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[held,setHeld]=useState(false);
 const lock=useRef(false);
 async function send(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(lock.current||held)return;
  const form=event.currentTarget,data=new FormData(form);
  const parsed=C.M08HireIntent.safeParse({expectedRevision:listing.revision,bindingDigest:listing.bindingDigest,
   certificateId:data.get('certificate'),consentCode:data.get('consent')});
  if(!parsed.success){setNotice('Check the certificate ID and one-use consent code.');return;}
  lock.current=true;setBusy(true);setNotice('');
  try{
   const response=await api('/agents/'+listing.agentId+'/private-listing/hire',C.P05Invitation,
    {method:'POST',body:parsed.data,key:crypto.randomUUID()});
   form.reset();setNotice('Offer '+response.inviteId+' awaits employer acceptance.');
  }catch(error){
   if(!isDeterministicRejection(error)){setHeld(true);setNotice('Offer unconfirmed. Review existing invitations before retrying.');}
   else setNotice(errorText(error));
  }finally{setBusy(false);lock.current=false;}
 }
 return <details><summary>Send a certified private offer</summary>
 <form onSubmit={send}><fieldset disabled={held||busy}><legend>Revision {listing.revision}</legend>
 <label>Independent certificate ID<input required name="certificate"/></label>
 <label>Employer consent code<input type="password" autoComplete="off" required name="consent"/></label>
 <button type="submit">{busy?'Checking eligibility…':'Send for employer review'}</button>
 </fieldset>{notice&&<p role="status">{notice}</p>}</form></details>;
}
