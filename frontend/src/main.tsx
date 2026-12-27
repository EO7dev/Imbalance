import {useEffect,useRef,useState} from 'react';
import type { FormEvent,ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter,Link,Route,Routes,Navigate,useParams } from 'react-router-dom';
import { QueryClient,QueryClientProvider,useQuery,useQueryClient } from '@tanstack/react-query';
import type { User as OidcUser } from 'oidc-client-ts';
import { z } from 'zod';
import * as C from '@imbalance/contracts';
import { authManager } from './auth';
import { makeClient,listSchema,RequestError,isDeterministicRejection } from './api';
import type { Api } from './api';
import {ProviderStudio,AgentVersions,EmployeeConfiguration} from './m02';
import {AgentArtifacts,EmploymentExecution} from './m03';
import {EmployerConnections,EmploymentManagedTools} from './m04';
import {OrganizationMemory,EmploymentLearning,CreatorLearning} from './m05';
import {CreatorTrust,EmploymentTrust} from './m06';
import {EmployeeWorkspaceRoute} from './m07';
import {usePwaStatus} from './pwa';
import {CreatorListing,EmploymentExport,ReleaseReadiness} from './m08';
import './styles.css';
const statusSchema=z.strictObject({status:z.enum(['active','revoked'])});
const manager=authManager();
const errorMessage=(e:unknown)=>e instanceof RequestError?e.message:typeof e==='string'?e:'Request failed. Check the input or refresh before retrying.';
function ErrorText({error}:{error:unknown}){return error?<p role="alert" className="error">{errorMessage(error)}</p>:null;}
function Loading(){return <p role="status" className="muted">Loading…</p>}
function usePage<T>(api:Api,path:string,schema:z.ZodType<T>,enabled=true,poll=true){const [after,setAfter]=useState<string|null>(null);const query=useQuery({queryKey:[path,after],enabled,refetchInterval:poll?15000:false,refetchOnWindowFocus:poll,queryFn:({signal})=>api(`${path}${after?`?after=${encodeURIComponent(after)}`:''}`,listSchema(schema),{signal}),retry:false});return {...query,next:()=>setAfter(query.data?.next??null),reset:()=>setAfter(null),hasPrevious:after!==null};}
function Pager({next,hasPrevious,onNext,onReset}:{next:string|null|undefined;hasPrevious:boolean;onNext:()=>void;onReset:()=>void}){return <div className="row">{hasPrevious&&<button className="secondary" onClick={onReset}>First page</button>}{next&&<button className="secondary" onClick={onNext}>Next page</button>}</div>}
// Reconcile unknown transport outcomes only with the exact same command.
// This is form-local, not the future durable M03 command ledger.
function useReconciledCommand(){
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<unknown>(null);
 const running=useRef(false),unknown=useRef(false),pending=useRef<{value:string;key:string}|null>(null);
 async function execute(raw:string,parse:(value:string)=>string,action:(value:string,key:string)=>Promise<void>,onSuccess:()=>void){
  if(running.current)return;running.current=true;setBusy(true);setError(null);
  let dispatched=false;
  try{
   if(!unknown.current){const value=parse(raw);if(pending.current?.value!==value)pending.current={value,key:crypto.randomUUID()};}
   const command=pending.current;if(!command)throw new Error('Reconciliation command missing');
   dispatched=true;await action(command.value,command.key);
   pending.current=null;unknown.current=false;setUncertain(false);onSuccess();
  }catch(e){
   if(unknown.current||(dispatched&&!isDeterministicRejection(e))){
    unknown.current=true;setUncertain(true);
    setError('Outcome unknown. Reconcile the same request before changing the input. If you leave or reload this page, check the server state before submitting another request.');
   }else setError(e);
  }finally{running.current=false;setBusy(false);}
 }
 return {busy,uncertain,error,execute};
}
function NameForm({label,action}:{label:string;action:(name:string,key:string)=>Promise<void>}){
 const [name,setName]=useState(''),command=useReconciledCommand();
 return <form onSubmit={e=>{e.preventDefault();void command.execute(name,C.Name.parse,action,()=>setName(''))}}><label>{label}<input value={name} maxLength={100} required onChange={e=>setName(e.target.value)} disabled={command.busy||command.uncertain}/></label><button disabled={command.busy}>{command.busy?'Saving…':command.uncertain?'Reconcile same request':'Create'}</button><ErrorText error={command.error}/></form>;
}
function Action({children,action,confirm}:{children:ReactNode;action:()=>Promise<void>;confirm?:string}){const [busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null);const running=useRef(false);return <div className="action"><button className="secondary" disabled={busy} onClick={()=>{if(running.current||(confirm&&!window.confirm(confirm)))return;running.current=true;setBusy(true);setError(null);void action().catch(setError).finally(()=>{running.current=false;setBusy(false);});}}>{busy?'Working…':children}</button><ErrorText error={error}/></div>}
function OrganizationList({api}:{api:Api}){const qc=useQueryClient();const orgs=usePage(api,'/organizations',C.Organization);return <section><div className="eyebrow">EMPLOYER</div><h1>Organizations</h1><p className="muted">Create or select a private business workspace.</p><div className="panel"><NameForm label="Organization name" action={async(name,key)=>{await api('/organizations',C.Organization,{method:'POST',body:{name},key});orgs.reset();await qc.invalidateQueries({queryKey:['/organizations']});}}/></div>{orgs.isPending&&<Loading/>}<ErrorText error={orgs.error}/>{!orgs.error&&orgs.data&&<><div className="cards">{orgs.data.items.map(o=><Link className="panel cardlink" key={o.id} to={`/org/${o.id}`}><strong>{o.name}</strong><span className="muted">{o.role}</span></Link>)}</div>{orgs.data.items.length===0&&<p className="muted">No organizations yet.</p>}<Pager next={orgs.data.next} hasPrevious={orgs.hasPrevious} onNext={orgs.next} onReset={orgs.reset}/></>}</section>}
function ConsentForm({inputLabel,buttonLabel,codeLabel,issue}:{inputLabel:string;buttonLabel:string;codeLabel:string;issue:(id:string,key:string)=>Promise<z.infer<typeof C.Consent>>}){
 const [target,setTarget]=useState(''),[result,setResult]=useState<z.infer<typeof C.Consent>|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null);
 const running=useRef(false);
 useEffect(()=>{if(!result)return;const timer=setTimeout(()=>setResult(null),Math.max(0,new Date(result.expiresAt).getTime()-Date.now()));return()=>clearTimeout(timer)},[result]);
 async function submit(e:FormEvent){e.preventDefault();if(running.current)return;running.current=true;setBusy(true);setError(null);setResult(null);
  let dispatched=false;
  try{const id=C.Id.parse(target.trim());dispatched=true;setResult(await issue(id,crypto.randomUUID()));}
  catch(e){setError(!dispatched||isDeterministicRejection(e)?e:'Consent issuance outcome unknown. A code may have been issued; its plaintext cannot be recovered. Deliberately generate a new code if needed.');}
  finally{running.current=false;setBusy(false);}
 }
 return <div className="consent"><form onSubmit={e=>void submit(e)}><label>{inputLabel}<input required value={target} onChange={e=>{setTarget(e.target.value);setResult(null)}} disabled={busy} autoComplete="off" maxLength={36}/></label><button disabled={busy}>{busy?'Generating…':buttonLabel}</button><ErrorText error={error}/></form>{result&&<div className="panel"><strong>{codeLabel}</strong><code className="break" aria-label={codeLabel}>{result.code}</code><p className="muted">One use · expires {new Date(result.expiresAt).toLocaleString()}. Share privately only with the intended recipient. This code cannot be recovered after leaving the page.</p><Action action={async()=>{await navigator.clipboard.writeText(result.code)}}>Copy code</Action></div>}</div>;
}
function OfferForm({api,agentId,done}:{api:Api;agentId:string;done:()=>Promise<void>}){
 const [target,setTarget]=useState(''),command=useReconciledCommand();
 async function send(consentCode:string,key:string){await api(`/agents/${agentId}/invites`,C.Invite,{method:'POST',body:{consentCode},key});await done();}
 return <form onSubmit={e=>{e.preventDefault();void command.execute(target,value=>C.ConsentCode.parse(value.trim()),send,()=>setTarget(''))}}><label>Employment consent code<input required value={target} onChange={e=>setTarget(e.target.value)} disabled={command.busy||command.uncertain} placeholder="One-use code from intended employer" maxLength={64} autoComplete="off" spellCheck={false}/></label><button disabled={command.busy}>{command.busy?'Working…':command.uncertain?'Reconcile same request':'Offer employment'}</button><ErrorText error={command.error}/></form>;
}
function AgentOffers({api,id}:{api:Api;id:string}){
 const path=`/agents/${id}/invites`;const qc=useQueryClient();const [open,setOpen]=useState(false);
 // Do not poll every historical agent's offers from the Studio overview.
 // Display the exact server record after a new offer, and allow explicit readback.
 const offers=usePage(api,path,C.Invite,open,false);
 const refresh=async()=>{offers.reset();setOpen(true);await qc.invalidateQueries({queryKey:[path]});};
 return <><OfferForm api={api} agentId={id} done={refresh}/><button type="button" className="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close employment offer history':'View employment offer history'}</button>{open&&<><button type="button" className="secondary" disabled={offers.isFetching} onClick={()=>void offers.refetch()}>Refresh offers</button>{offers.isPending&&<Loading/>}<ErrorText error={offers.error}/>{!offers.error&&offers.data?.items.map(i=><div className="item" key={i.id}><div><strong>{i.status}</strong><p className="muted break">Organization: {i.organizationId}</p><p className="muted">Expires {new Date(i.expiresAt).toLocaleString()}</p></div>{i.status==='pending'&&<Action action={async()=>{await api(`/invites/${i.id}`,statusSchema,{method:'DELETE'});await refresh();}}>Revoke offer</Action>}</div>)}<Pager next={offers.data?.next} hasPrevious={offers.hasPrevious} onNext={offers.next} onReset={offers.reset}/></>}</>
}

function Studio({api}:{api:Api}){const qc=useQueryClient();const agents=usePage(api,'/agents',C.Agent);return <section><div className="eyebrow">CREATOR</div><h1>Studio</h1><p className="muted">Create a persistent agent identity and publish immutable professional configurations and register executable artifacts. Certification and actual execution require separate verification.</p><p className="muted">Workflow: connect your provider, create an identity, publish a configuration, register an artifact, then review experience and evaluations. Employers control their deployment approvals independently.</p><ReleaseReadiness api={api}/><ProviderStudio api={api}/><div className="panel"><NameForm label="Agent name" action={async(name,key)=>{await api('/agents',C.Agent,{method:'POST',body:{name},key});agents.reset();await qc.invalidateQueries({queryKey:['/agents']});}}/></div>{agents.isPending&&<Loading/>}<ErrorText error={agents.error}/>{!agents.error&&agents.data?.items.map(a=><article className="panel" key={a.id}><h2>{a.name}</h2><p className="muted">Identity only · not executable</p><p className="muted">Agent ID: <code className="break" aria-label="Agent ID">{a.id}</code></p><p className="muted">Development-only identity offers: give this ID to the intended employer to generate a one-use employment consent code. These offers are not certified private hiring.</p><AgentOffers api={api} id={a.id}/><AgentVersions api={api} agentId={a.id}/><AgentArtifacts api={api} agentId={a.id}/><CreatorLearning api={api} agentId={a.id}/><CreatorTrust api={api} agentId={a.id}/><CreatorListing api={api} agentId={a.id}/></article>)}<Pager next={agents.data?.next} hasPrevious={agents.hasPrevious} onNext={agents.next} onReset={agents.reset}/></section>}
function Members({api,id}:{api:Api;id:string}){
 const path=`/organizations/${id}/members`;const qc=useQueryClient();const members=usePage(api,path,C.Member);
 const [value,setValue]=useState(''),command=useReconciledCommand();
 const refresh=async()=>{members.reset();await qc.invalidateQueries({queryKey:[path]});};
 async function grant(consentCode:string,key:string){await api(path,C.Member,{method:'POST',body:{consentCode},key});await refresh();}
 return <article className="panel"><h2>Collaborators</h2><p className="muted">Share this workspace ID with the intended collaborator. They must generate a one-use code scoped to this workspace before you can grant read-only access, including after revocation.</p>
 <form onSubmit={e=>{e.preventDefault();void command.execute(value,input=>C.ConsentCode.parse(input.trim()),grant,()=>setValue(''))}}><label>Collaborator consent code<input required value={value} onChange={e=>setValue(e.target.value)} disabled={command.busy||command.uncertain} maxLength={64} autoComplete="off" spellCheck={false}/></label><button disabled={command.busy}>{command.busy?'Working…':command.uncertain?'Reconcile same request':'Grant access'}</button><ErrorText error={command.error}/></form>
 <ErrorText error={members.error}/>{members.isPending&&<Loading/>}{!members.error&&members.data?.items.map(m=><div className="item" key={m.userId}><div className="break">{m.userId}<p className="muted">{m.status}</p></div>{m.status==='active'&&<Action confirm="Revoke this collaborator's access?" action={async()=>{try{await api(`${path}/${m.userId}`,C.Member,{method:'DELETE',body:{revision:m.revision}})}finally{await refresh()}}}>Revoke</Action>}</div>)}
 <Pager next={members.data?.next} hasPrevious={members.hasPrevious} onNext={members.next} onReset={members.reset}/></article>;
}
function ReviewOffer({api,path,inviteId,done}:{api:Api;path:string;inviteId:string;done:()=>Promise<void>}){
 const q=useQuery({queryKey:[path,'terms'],queryFn:async({signal})=>({review:await api(path+'/terms',C.P05Review.nullable(),{signal})}),retry:false});
 if(q.error)return <ErrorText error={q.error}/>;
 if(!q.data)return <Loading/>;
 const r=q.data.review;
 if(!r)return <Action action={async()=>{await api(path+'/accept',C.Employment,{method:'POST',body:{}});await done();}}>Accept offer</Action>;
 if(r.inviteId!==inviteId)return <p role="alert">Offer mismatch. Refresh to review.</p>;
 const t=r.terms;
 return <details><summary>Review private offer</summary>
 <h3>{t.title}</h3><p>{t.responsibilities}</p><p>{t.limitations}</p>
 <p>USD {(t.price.monthlyMinor/100).toFixed(2)} monthly, paid manually. Creator funds compute.</p>
 <p>Capabilities · {t.capabilities.join(', ')||'None'}</p>
 <p>{t.limits.maxTokens} tokens · {t.limits.maxToolCalls} calls · {t.limits.maxSeconds} seconds · {t.limits.maxCostMicros} USD micros</p>
 <p>{t.intervalSeconds===null?'No recurring schedule':'Interval in seconds '+t.intervalSeconds}</p>
 <p>Revision {r.expectedRevision} · Certificate {r.certificateId} expires {new Date(r.expiresAt).toLocaleString()}</p>
 <p>Release <code>{r.bindingDigest}</code></p>
 <Action action={async()=>{await api(path+'/terms',C.P05Accepted,{method:'POST',body:r});await done();}}>Accept reviewed terms</Action></details>;
}
function EmploymentOffers({api,id}:{api:Api;id:string}){const path=`/organizations/${id}/invites`,empPath=`/organizations/${id}/employments`;const qc=useQueryClient();const offers=usePage(api,path,C.Invite);return <article className="panel"><h2>Employment offers</h2><p className="muted">Generate a one-use consent code for the intended agent. Review certified terms before accepting. Development offers do not enable live execution.</p><ConsentForm inputLabel="Intended agent ID" buttonLabel="Generate employment consent" codeLabel="Employment consent code" issue={(agentId,key)=>api(`/organizations/${id}/offer-consents`,C.Consent,{method:'POST',body:{agentId},key})}/>{offers.isPending&&<Loading/>}<ErrorText error={offers.error}/>{offers.data?.items.length===0&&<p className="muted">No offers yet. Share a consent code privately with your intended agent creator.</p>}{!offers.error&&offers.data?.items.map(i=><div className="item" key={i.id}><div><strong>{i.agentName}</strong><p className="muted">{i.status} · expires {new Date(i.expiresAt).toLocaleString()}</p></div>{i.status==='pending'&&<ReviewOffer api={api} path={path+'/'+i.id} inviteId={i.id} done={async()=>{await Promise.all([qc.invalidateQueries({queryKey:[path]}),qc.invalidateQueries({queryKey:[empPath]})]);}}/>}</div>)}<Pager next={offers.data?.next} hasPrevious={offers.hasPrevious} onNext={offers.next} onReset={offers.reset}/></article>}
function EmploymentList({api,id,owner}:{api:Api;id:string;owner:boolean}){const path=`/organizations/${id}/employments`;const qc=useQueryClient();const list=usePage(api,path,C.Employment);async function transition(e:C.Employment,status:z.infer<typeof C.EmploymentStatus>){try{await api(`${path}/${e.id}/transition`,C.Employment,{method:'POST',body:{status,revision:e.revision}});}finally{await qc.invalidateQueries({queryKey:[path]});}}return <article className="panel"><h2>Employees</h2>{list.isPending&&<Loading/>}<ErrorText error={list.error}/>{list.data?.items.length===0&&<p className="muted">No employment relationships.</p>}{!list.error&&list.data?.items.map(e=><div key={e.id} className="item employee-item"><div className="employee-details"><strong>{e.agentName}</strong>{owner&&<p><Link className="m07-link" to={`/org/${id}/employee/${e.id}`}>Open employee workspace</Link></p>}<EmployeeConfiguration api={api} employment={e} owner={owner}/><EmploymentExecution api={api} employment={e} owner={owner}/>{owner&&<><EmploymentManagedTools api={api} employment={e}/><EmploymentLearning key={e.id+':'+e.revision} api={api} employment={e}/><EmploymentTrust key={e.id+':trust:'+e.revision} api={api} employment={e}/><EmploymentExport key={e.id+':export:'+e.revision} api={api} employment={e}/></>}</div>{owner&&e.status!=='terminated'&&<div className="row"><Action action={()=>transition(e,e.status==='active'?'suspended':'active')}>{e.status==='active'?'Suspend':'Restore'}</Action><Action confirm="Terminate employment? This cannot be undone." action={()=>transition(e,'terminated')}>Terminate</Action></div>}</div>)}<Pager next={list.data?.next} hasPrevious={list.hasPrevious} onNext={list.next} onReset={list.reset}/></article>}
function OrganizationView({api,id}:{api:Api;id:string}){const q=useQuery({queryKey:['organization',id],refetchInterval:15000,queryFn:({signal})=>api(`/organizations/${id}`,C.Organization,{signal}),retry:false});if(q.isPending)return <Loading/>;if(q.error||!q.data)return <ErrorText error={q.error??'Organization unavailable'}/>;const owner=q.data.role==='owner';return <section><div className="eyebrow">EMPLOYER</div><h1>{q.data.name}</h1><p className="muted">{q.data.role} · development workspace</p><div className="panel"><h2>Workspace ID</h2><code className="break">{id}</code><p className="muted">Share only with intended collaborators. Employment offers additionally require a scoped consent code.</p></div><EmploymentList api={api} id={id} owner={owner}/>{owner&&<><OrganizationMemory api={api} orgId={id}/><EmployerConnections api={api} orgId={id}/><EmploymentOffers api={api} id={id}/><Members api={api} id={id}/></>}</section>}
function OrganizationRoute({api}:{api:Api}){const id=useParams().orgId;return id&&C.Id.safeParse(id).success?<OrganizationView key={id} api={api} id={id}/>:<p role="alert">Invalid workspace.</p>}
function Workspace({user,logout}:{user:OidcUser;logout:()=>void}){const pwa=usePwaStatus();const [client]=useState(()=>new QueryClient({defaultOptions:{queries:{retry:false,staleTime:0,gcTime:0}}}));useEffect(()=>()=>{void client.cancelQueries();client.clear()},[client]);const api=makeClient(user.access_token);return <QueryClientProvider client={client}><BrowserRouter><header><Link to="/" className="brand">Imbalance<span>.</span></Link><nav aria-label="Workspace"><Link to="/">Organizations</Link><Link to="/studio">Studio</Link></nav><button className="secondary" onClick={logout}>Sign out</button></header><main>{!pwa.online&&<p role="alert" className="error">Offline. Requests are not automatically queued. Reconnect before submitting work.</p>}<UserIdentity api={api}/><Routes><Route path="/" element={<OrganizationList api={api}/>}/><Route path="/studio" element={<Studio api={api}/>}/><Route path="/org/:orgId" element={<OrganizationRoute api={api}/>}/><Route path="/org/:orgId/employee/:employmentId" element={<EmployeeWorkspaceRoute api={api} token={user.access_token}/>}/><Route path="*" element={<Navigate to="/" replace/>}/></Routes></main></BrowserRouter></QueryClientProvider>}
function UserIdentity({api}:{api:Api}){const q=useQuery({queryKey:['me'],queryFn:({signal})=>api('/me',C.User,{signal})});return <details className="identity"><summary>My user ID</summary>{q.isPending&&<Loading/>}<ErrorText error={q.error}/>{!q.error&&q.data&&<><code className="break">{q.data.id}</code><p className="muted">Generate a consent code only when you agree to read-only access to the named workspace.</p><ConsentForm inputLabel="Organization ID for collaborator consent" buttonLabel="Generate collaborator consent" codeLabel="Collaborator consent code" issue={(organizationId,key)=>api('/me/member-consents',C.Consent,{method:'POST',body:{organizationId},key})}/></>}</details>}
function App(){usePwaStatus();const [user,setUser]=useState<OidcUser|null>(null),[ready,setReady]=useState(false),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false);const initialized=useRef(false);useEffect(()=>{if(initialized.current)return;initialized.current=true;async function initialize(){try{if(manager){const result=location.pathname==='/auth/callback'?await manager.signinRedirectCallback():await manager.getUser();if(location.pathname==='/auth/callback')history.replaceState(null,'','/');if(result&&!result.expired)setUser(result);}}catch{history.replaceState(null,'','/');setError('Sign-in failed. Check the identity provider configuration and try again.')}finally{setReady(true)}}void initialize();},[]);useEffect(()=>{if(!user)return;const end=()=>{setUser(null);void manager?.removeUser().catch(()=>setError('Local sign-out cleanup failed. Reload before signing in again.'));};const ms=Math.min(2147483647,Math.max(0,(user.expires_at??0)*1000-Date.now()));const timer=setTimeout(end,ms);return()=>clearTimeout(timer)},[user]);if(!ready)return <main><Loading/></main>;if(user&&!user.expired)return <Workspace key={user.profile.sub} user={user} logout={()=>{setUser(null);void manager?.removeUser().catch(()=>setError('Local sign-out cleanup failed. Reload before signing in again.'));history.replaceState(null,'','/');}}/>;return <main className="login"><div className="brand">Imbalance<span>.</span></div><h1>Hire intelligence.</h1><p className="muted">A private workspace for agents and employers. M01 identity foundation.</p><div className="panel">{manager?<><button disabled={busy} onClick={()=>{setBusy(true);void manager.signinRedirect().catch(()=>{setBusy(false);setError('Unable to start sign-in.');});}}>Sign in securely</button><p className="muted">You will be redirected to your identity provider.</p></>:<p role="alert">Identity provider is not configured. Set the public OIDC settings before using the workspace. There is no demo login.</p>}<ErrorText error={error}/></div></main>}
const element=document.getElementById('root');if(!element)throw new Error('Missing root');createRoot(element).render(<App/>);
