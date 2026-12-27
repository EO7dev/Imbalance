import {connectGoogle} from './google';
import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {isDeterministicRejection,RequestError} from './api';
import type {Api} from './api';

const errors:Record<string,string>={UNAUTHENTICATED:'Your session expired.',FORBIDDEN:'This operation is not authorized.',NOT_FOUND:'This record is not available to you.',INVALID_INPUT:'Check the supported input fields.',CONFLICT:'Server state conflicts with this request. Refresh and review.',STALE_REVISION:'Authority or revision changed. Refresh and review.',INVALID_TRANSITION:'This state transition is unavailable.',IDEMPOTENCY_CONFLICT:'The earlier request differs. Inspect server state.',UNAVAILABLE:'A required service is unavailable. No provider success has been established.'};
const message=(e:unknown)=>e instanceof RequestError?errors[e.code]??'The server could not confirm the request.':e instanceof z.ZodError?'The server response did not match the supported contract.':'The request could not be confirmed.';
const date=(s:string)=>new Date(s).toLocaleString();
function Section({title,children}:{title:string;children:ReactNode}){
 const [open,setOpen]=useState(false);
 return <section className="m03-section"><button className="secondary" type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close '+title:title}</button>{open&&children}</section>;
}
function list<T>(schema:z.ZodType<T>){return z.strictObject({items:z.array(schema).max(128)})}
function useRead<T>(api:Api,path:string,schema:z.ZodType<T>){
 return useQuery({queryKey:['m04',path],queryFn:({signal})=>api(path,schema,{signal}),retry:false,refetchOnWindowFocus:false});
}
function ReadStatus({pending,error,refreshing,onRefresh}:{pending:boolean;error:unknown;refreshing:boolean;onRefresh:()=>void}){
 return <><button type="button" className="secondary" disabled={refreshing} onClick={onRefresh}>{refreshing?'Refreshing…':'Refresh managed tools'}</button>{pending&&<p className="muted" role="status">Loading managed tools…</p>}{error!==null&&error!==undefined&&<p role="alert" className="error">{message(error)}</p>}</>;
}
// Never replay mutations on transport/response uncertainty. A read-only
// inspection is the next operation even after deterministic rejection.
function useCommand(refresh:()=>Promise<void>){
 const running=useRef(false),locked=useRef(false);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
 async function run<T>(submit:(key:string)=>Promise<T>,validate:(v:T)=>void){
  if(running.current||locked.current)return;
  running.current=true;setBusy(true);setError(null);setNotice(null);
  try{const result=await submit(crypto.randomUUID());validate(result);await refresh();setNotice('Server acknowledgement received. Review the current records; no live tool execution is implied.');}
  catch(e){setError(message(e));if(isDeterministicRejection(e)){try{await refresh()}catch{locked.current=true;setUncertain(true)}}else{locked.current=true;setUncertain(true)}}
  finally{running.current=false;setBusy(false)}
 }
 async function reconcile(){
  if(running.current)return;running.current=true;setBusy(true);setNotice(null);setError(null);
  try{await refresh();locked.current=false;setUncertain(false);setNotice('Server state refreshed. Inspect current records before any further request.');}catch(e){setError(message(e))}
  finally{running.current=false;setBusy(false)}
 }
 return {run,reconcile,disabled:busy||uncertain,busy,uncertain,error,notice,setError,setNotice};
}
function Feedback({command}:{command:ReturnType<typeof useCommand>}){
 return <>{command.error&&<p className="error" role="alert">{command.error}</p>}{command.uncertain&&<><p className="error" role="alert">Outcome unknown. Inspect server state before resubmitting. Leaving or reloading this panel does not resolve an uncertain request.</p><button type="button" className="secondary" disabled={command.busy} onClick={()=>void command.reconcile()}>Inspect current managed-tool state</button></>}{command.notice&&<p className="muted" role="status">{command.notice}</p>}</>;
}
function Confirm({checked,onChange,disabled,children}:{checked:boolean;onChange:(v:boolean)=>void;disabled:boolean;children:ReactNode}){
 return <label className="m02-check"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{children}</span></label>;
}

const connectionList=list(C.M04Connection),grantList=list(C.M04Grant),approvalList=list(C.M04Approval),activityList=list(C.M04Receipt);
const providers=['tavily','github','google'] as const;
const providerLabel={tavily:'Tavily research',github:'GitHub',google:'Google Workspace'};
function Connections({api,orgId}:{api:Api;orgId:string}){
 const path='/organizations/'+orgId+'/connections',q=useRead(api,path,connectionList);
 const refresh=async()=>{await q.refetch({throwOnError:true})};const command=useCommand(refresh);
 const google=useRead(api,'/connectors/google',z.strictObject({configured:z.boolean()}));
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[api,orgId]);
 function authorize(c:z.infer<typeof C.M04Connection>){
  if(!matching||c.provider!=='google'||c.state==='revoked'||command.disabled)return;
  const target=path+'/'+c.id+'/google';
  void command.run(async key=>{
   const ctl=new AbortController();active.current=ctl;
   if(c.state==='unverified')return connectGoogle(api,target,c.revision,key,ctl.signal);
   return api(target+'/refresh',C.M04Connection,{method:'POST',body:{revision:c.revision},key,signal:ctl.signal});
  },r=>{
   if(r.id!==c.id||r.resource!==c.resource||r.organizationId!==orgId||r.provider!=='google'||r.state!=='verified'||r.revision!==c.revision+1)throw Error('Unexpected Google connection');
  });
 }
 const [provider,setProvider]=useState<typeof providers[number]>('github'),[name,setName]=useState(''),[resource,setResource]=useState(''),[scopes,setScopes]=useState<string[]>([]);
 const items=q.error?undefined:q.data?.items;
 const matching=items?.every(c=>c.organizationId===orgId)===true;
 function create(){
  const body=C.M04ConnectionInput.safeParse({provider,name,resource:provider==='tavily'?'public-web':resource,scopes});
  if(!body.success){command.setError('Check the provider, connection name, resource and scope values.');return}
  void command.run(key=>api(path,C.M04Connection,{method:'POST',body:body.data,key}),r=>{
   if(r.organizationId!==orgId||r.provider!==body.data.provider||r.name!==body.data.name||r.resource!==body.data.resource||r.state!=='unverified'||r.scopes.length!==body.data.scopes.length||r.scopes.some(s=>!body.data.scopes.includes(s)))throw new Error('Connection acknowledgement mismatch');
   setName('');setResource('');setScopes([]);
  });
 }
 function revoke(connection:z.infer<typeof C.M04Connection>){
  if(!matching||connection.state==='revoked'||!window.confirm('Revoke this connection and prevent new dispatch using its authority? Already dispatched actions may still have occurred.'))return;
  const body=C.M04RevokeInput.parse({revision:connection.revision});
  void command.run(key=>api(path+'/'+connection.id+'/revoke',C.M04Connection,{method:'POST',body,key}),r=>{
   if(r.id!==connection.id||r.organizationId!==orgId||r.provider!==connection.provider||r.state!=='revoked'||r.revision!==connection.revision+1)throw new Error('Revocation acknowledgement mismatch');
  });
 }
 return <div aria-label="Employer connections" className="m02-form">
  <h3>Employer-owned connections</h3><p className="muted">Register only connection metadata. {google.data?.configured&&!google.error?'Use Connect Google to authorize a registered Google account.':'Live credential verification and OAuth setup are unavailable.'} No access is granted by registering a connection. Never paste an access token, password or authorization code into these fields.</p>
  <ReadStatus pending={q.isPending} error={q.error} refreshing={q.isFetching} onRefresh={()=>void q.refetch()}/>
  {items&&!matching&&<p role="alert" className="error">Unexpected organization scope. Connection records are hidden.</p>}
  <form onSubmit={e=>{e.preventDefault();create()}} autoComplete="off">
   <fieldset disabled={command.disabled||q.isFetching||!matching}><legend>Register connection metadata</legend>
    <label>Connection provider<select value={provider} onChange={e=>{const p=providers.find(v=>v===e.target.value);if(p){setProvider(p);setResource('');setScopes([])}}}>{providers.map(p=><option value={p} key={p}>{providerLabel[p]}</option>)}</select></label>
    <label>Connection name<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
    {provider==='tavily'?<p className="muted">Resource: public-web (public search only).</p>:<label>{provider==='github'?'Exact numeric repository ID':'Selected Google account or calendar ID'}<input required maxLength={256} value={resource} inputMode={provider==='github'?'numeric':'text'} spellCheck={false} onChange={e=>setResource(e.target.value)}/></label>}
    <p>Requested scopes</p>{C.M04ProviderScopes[provider].map(scope=><Confirm key={scope} checked={scopes.includes(scope)} onChange={checked=>setScopes(prev=>checked?[...prev,scope]:prev.filter(s=>s!==scope))} disabled={command.disabled}>{scope}</Confirm>)}
    <button type="submit" disabled={scopes.length===0}>Register connection metadata</button>
   </fieldset>
  </form>
  <Feedback command={command}/>
  {items&&matching&&<>{items.length===0&&<p className="muted">No application connections registered.</p>}{items.map(c=><article className="m02-card" key={c.id} aria-label={'Connection '+c.name}>
   <div className="m02-title"><strong className="break">{c.name}</strong><span className="m02-tag">{c.state}</span></div>
   <p className="muted break">{providerLabel[c.provider]} · resource: <code>{c.resource}</code></p><p className="muted break">Requested scopes: {c.scopes.join(', ')||'None'}</p>
   <p className="muted">Revision {c.revision} · credential revision {c.credentialRevision}{c.expiresAt?' · expiry '+date(c.expiresAt):''}</p>
   <p className="muted break">Connection ID: <code>{c.id}</code></p>
   {google.data?.configured&&!google.error&&c.provider==='google'&&(c.state==='unverified'||c.state==='verified')&&<button type="button" disabled={command.disabled||q.isFetching} onClick={()=>authorize(c)}>{c.state==='verified'?'Refresh Google access':'Connect Google'}</button>}
   {c.state==='unverified'&&<p className="error">Connection unverified. External dispatch is blocked.</p>}
   {c.state==='revoked'&&<p className="muted">Revoked. No new dispatch using this connection.</p>}
   {c.state==='verified'&&<p className="muted">Server reports credential verification. Scoped employer grants and live runtime authorization remain separately required.</p>}
   {c.state!=='revoked'&&<button type="button" className="secondary" disabled={command.disabled||q.isFetching} onClick={()=>revoke(c)}>Revoke connection</button>}
  </article>)}</>}
 </div>;
}
export function EmployerConnections({api,orgId}:{api:Api;orgId:string}){return <article className="panel"><h2>Application connections</h2><Section title="Manage application connections"><Connections api={api} orgId={orgId}/></Section></article>}

function ToolApproval({api,base,approval,enabled,command}:{api:Api;base:string;approval:z.infer<typeof C.M04Approval>;enabled:boolean;command:ReturnType<typeof useCommand>}){
 const [agreed,setAgreed]=useState(false);
 const pending=approval.state==='pending',valid=pending&&Date.parse(approval.expiresAt)>Date.now()&&enabled;
 function decide(decision:'approve'|'deny'){
  if(!valid||command.disabled||Date.parse(approval.expiresAt)<=Date.now()||(decision==='approve'&&!agreed))return;
  if(decision==='approve'&&!window.confirm('Approve only the exact displayed operation, payload and digest for this run?'))return;
  const body=C.M04ApprovalDecision.parse({revision:approval.revision,decision,digest:approval.digest});
  setAgreed(false);
  void command.run(key=>api(base+'/approvals/'+approval.id+'/decide',C.M04Approval,{method:'POST',body,key}),r=>{
   if(r.id!==approval.id||r.grantId!==approval.grantId||r.runId!==approval.runId||r.operation!==approval.operation||r.version!==approval.version||r.digest!==approval.digest||r.revision!==approval.revision+1||r.state!==(decision==='approve'?'approved':'denied'))throw new Error('Approval acknowledgement mismatch');
  });
 }
 return <article className="m02-card" aria-label={'Operation approval '+approval.id}><div className="m02-title"><strong className="break">{approval.operation} · v{approval.version}</strong><span className="m02-tag">{approval.state}</span></div>
  <p className="muted break">Run: <code>{approval.runId}</code><br/>Grant: <code>{approval.grantId}</code><br/>Digest: <code>{approval.digest}</code></p>
  <p className="muted">Single use · expires {date(approval.expiresAt)} · revision {approval.revision}</p>
  <h4>Exact proposed operation arguments (untrusted content)</h4><pre>{JSON.stringify(approval.arguments,null,2)}</pre>
  {pending&&<><Confirm checked={agreed&&valid} onChange={setAgreed} disabled={!valid||command.disabled}>I approve only these exact arguments, digest and run.</Confirm><div className="row"><button type="button" disabled={!valid||!agreed||command.disabled} onClick={()=>decide('approve')}>Approve exact operation</button><button type="button" className="secondary" disabled={!valid||command.disabled} onClick={()=>decide('deny')}>Deny operation</button></div></>}
  {pending&&!valid&&<p className="error">This approval is expired or authority is not current. Refresh server state.</p>}
  <p className="muted">An approval is not evidence that an external action occurred.</p>
 </article>;
}
function Receipt({item}:{item:z.infer<typeof C.M04Receipt>}){
 return <article className="m02-card" aria-label={'Tool receipt '+item.id}><div className="m02-title"><strong className="break">{item.operation} · v{item.version}</strong><span className="m02-tag">{item.state}</span></div>
  <p className="muted break">Receipt: <code>{item.id}</code><br/>Run: <code>{item.runId}</code><br/>Grant: <code>{item.grantId}</code></p>
  <p>Reserved units: {item.reservedUnits} · observed units: {item.units===null?'Not confirmed':item.units}</p>
  {item.externalReference&&<p className="muted break">External reference: <code>{item.externalReference}</code></p>}<p className="muted">{date(item.createdAt)}</p>
  {item.state==='unknown'&&<p className="error">Outcome unknown. Reconciliation required; do not retry blindly.</p>}
  {item.state==='partial'&&<p className="error">Partial result. This is not full verification.</p>}
  {item.state==='completed'&&<p className="muted">An operation receipt is not independent verification of the assignment or recipient delivery.</p>}
 </article>;
}
function ManagedCapabilities({api,employment}:{api:Api;employment:C.Employment}){
 const orgId=employment.organizationId,base='/organizations/'+orgId+'/employments/'+employment.id;
 const connections=useRead(api,'/organizations/'+orgId+'/connections',connectionList),execution=useRead(api,base+'/execution',C.M03Execution),grants=useRead(api,base+'/capability-grants',grantList),approvals=useRead(api,base+'/approvals',approvalList),activity=useRead(api,base+'/tool-activity',activityList);
 const refresh=async()=>{await Promise.all([connections.refetch({throwOnError:true}),execution.refetch({throwOnError:true}),grants.refetch({throwOnError:true}),approvals.refetch({throwOnError:true}),activity.refetch({throwOnError:true})])};
 const command=useCommand(refresh);
 const current=execution.error?undefined:execution.data;
 const pin=current?.pin;
 const cs=connections.error?undefined:connections.data?.items,gs=grants.error?undefined:grants.data?.items,as=approvals.error?undefined:approvals.data?.items,rs=activity.error?undefined:activity.data?.items;
 const scopeValid=cs?.every(c=>c.organizationId===orgId)===true&&gs?.every(g=>g.organizationId===orgId&&g.employmentId===employment.id)===true&&as?.every(a=>gs?.some(g=>g.id===a.grantId&&g.operation===a.operation))===true&&rs?.every(r=>gs?.some(g=>g.id===r.grantId&&g.operation===r.operation))===true;
 const loading=[connections,execution,grants,approvals,activity].some(q=>q.isPending),refreshing=[connections,execution,grants,approvals,activity].some(q=>q.isFetching);
 const error=[connections,execution,grants,approvals,activity].find(q=>q.error)?.error;
 const livePin=!!pin&&employment.status==='active'&&pin.employmentRevision===employment.revision&&(current?.status==='configured'||current?.status==='blocked');
 const manageable=scopeValid&&livePin&&!refreshing;
 const ops=C.M04Operation.options.filter(op=>pin?.grants.includes(C.M04OperationRegistry[op].tool));
 const [operation,setOperation]=useState<z.infer<typeof C.M04Operation>|''>(''),[connectionId,setConnectionId]=useState('');
 const definition=operation?C.M04OperationRegistry[operation]:undefined;
 const candidates=cs?.filter(c=>definition?.provider===c.provider&&c.state!=='revoked'&&(definition.scope===null||c.scopes.includes(definition.scope)))??[];
 const selected=candidates.find(c=>c.id===connectionId);
 const parsed=operation?C.M04GrantInput.safeParse({pinId:pin?.id,operation,version:1,connectionId:operation==='research.fetch'?null:selected?.id,connectionRevision:operation==='research.fetch'?null:selected?.revision,resource:operation==='research.fetch'?'public-web':selected?.resource}):null;
 function add(){
  if(!manageable||!parsed?.success||!operation||!ops.includes(operation))return;
  const b=parsed.data;
  void command.run(key=>api(base+'/capability-grants',C.M04Grant,{method:'POST',body:b,key}),r=>{
   if(r.organizationId!==orgId||r.employmentId!==employment.id||r.pinId!==b.pinId||r.operation!==b.operation||r.version!==b.version||r.connectionId!==b.connectionId||r.connectionRevision!==b.connectionRevision||r.resource!==b.resource||r.status!=='active')throw new Error('Grant acknowledgement mismatch');
   setOperation('');setConnectionId('');
  });
 }
 function revoke(g:z.infer<typeof C.M04Grant>){
  if(!scopeValid||g.status!=='active'||!window.confirm('Revoke this exact capability grant and stop new dispatch? Previously dispatched external effects may still exist.'))return;
  const body=C.M04RevokeInput.parse({revision:g.revision});
  void command.run(key=>api(base+'/capability-grants/'+g.id+'/revoke',C.M04Grant,{method:'POST',body,key}),r=>{
   if(r.id!==g.id||r.organizationId!==orgId||r.employmentId!==employment.id||r.pinId!==g.pinId||r.operation!==g.operation||r.resource!==g.resource||r.status!=='revoked'||r.revision!==g.revision+1)throw new Error('Grant revocation acknowledgement mismatch');
  });
 }
 const effective=(g:z.infer<typeof C.M04Grant>)=>g.status==='active'&&livePin&&g.pinId===pin?.id&&(g.operation==='research.fetch'||cs?.some(c=>c.id===g.connectionId&&c.revision===g.connectionRevision&&c.state==='verified'&&c.resource===g.resource&&(C.M04OperationRegistry[g.operation].scope===null||c.scopes.some(s=>s===C.M04OperationRegistry[g.operation].scope))&&(!c.expiresAt||Date.parse(c.expiresAt)>Date.now())));
 return <div aria-label="Employment managed tools" className="m02-form">
  <h3>Capability grants</h3><p className="muted">Grant only exact, versioned operations for the approved executable pin and selected employer resource. Capability ceilings are not permissions. Provider verification and externally enforced runtime authorization remain separate requirements.</p>
  <ReadStatus pending={loading} error={error} refreshing={refreshing} onRefresh={()=>{void refresh().catch(()=>{/* Query errors are surfaced by ReadStatus. */})}}/>
  {!loading&&!error&&!scopeValid&&<p role="alert" className="error">Unexpected employment or grant scope. Records are hidden.</p>}
  {!current?.runtimeAvailable&&<p className="error">Live sandbox execution is unavailable. Managed tool dispatch is blocked.</p>}
  {!livePin&&<p className="muted">A current executable deployment pin is required before granting operations.</p>}
  {scopeValid&&<><form onSubmit={e=>{e.preventDefault();add()}}><fieldset disabled={command.disabled||!manageable}><legend>Grant a scoped operation</legend>
    <label>Managed operation<select value={operation} onChange={e=>{const p=C.M04Operation.safeParse(e.target.value);setOperation(p.success?p.data:'');setConnectionId('')}}><option value="">Select an operation</option>{ops.map(op=><option key={op} value={op}>{op} · v1</option>)}</select></label>
    {definition&&<p className="muted">Risk: {definition.risk} · maximum units {definition.maxUnits} · {definition.approvalRequired?'Exact approval required':'Read-only or local operation'}</p>}
    {operation==='research.fetch'?<p className="muted">Resource: public-web (safe public HTTPS retrieval only).</p>:<label>Employer connection<select value={connectionId} onChange={e=>setConnectionId(e.target.value)}><option value="">Select a connection</option>{candidates.map(c=><option value={c.id} key={c.id}>{c.name} · {c.state}</option>)}</select></label>}
    {selected&&<p className="muted break">Resource: <code>{selected.resource}</code> · connection revision {selected.revision}</p>}
    {selected?.state==='unverified'&&<p className="error">This connection is unverified. Registering a grant will not enable external dispatch.</p>}
    <button type="submit" disabled={!parsed?.success||!manageable}>Register scoped grant</button>
   </fieldset></form>
   {gs?.length===0&&<p className="muted">No capability grants recorded.</p>}
   {gs?.map(g=><article className="m02-card" key={g.id} aria-label={'Capability grant '+g.id}><div className="m02-title"><strong className="break">{g.operation} · v{g.version}</strong><span className="m02-tag">{g.status}</span></div><p className="muted break">Resource: <code>{g.resource}</code><br/>Pin: <code>{g.pinId}</code><br/>Grant: <code>{g.id}</code></p>
    <p className="muted">Revision {g.revision}{g.connectionRevision!==null?' · connection revision '+g.connectionRevision:''}</p><p className="muted">{effective(g)&&current?.runtimeAvailable?'Configured authority; dispatch rechecks all security requirements.':'Not effective for live dispatch.'}</p>
    {g.status==='active'&&<button type="button" className="secondary" disabled={command.disabled||refreshing} onClick={()=>revoke(g)}>Revoke grant</button>}</article>)}
   <h3>Tool approvals</h3><p className="muted">Review exact operations. Shows up to 128 requests, prioritizing pending decisions. Agent-produced instructions and retrieved content do not establish permission.</p>{as?.length===0&&<p className="muted">No approval requests.</p>}
   {as&&[...as].sort((a,b)=>Number(b.state==='pending')-Number(a.state==='pending')||Date.parse(b.expiresAt)-Date.parse(a.expiresAt)).map(a=><ToolApproval key={a.id+':'+a.revision+':'+a.state+':'+a.digest} api={api} base={base} approval={a} enabled={manageable&&!!gs?.some(g=>g.id===a.grantId&&effective(g))} command={command}/>)}
   <h3>Tool activity and receipts</h3><p className="muted">Shows up to 128 recent receipts; this is not a complete audit export.</p>{rs?.length===0&&<p className="muted">No tool execution receipts. No live execution is established.</p>}{rs?.map(r=><Receipt key={r.id} item={r}/>)}
  </>}
  <Feedback command={command}/>
 </div>;
}
export function EmploymentManagedTools({api,employment}:{api:Api;employment:C.Employment}){return <Section title="Manage capabilities and tool activity"><ManagedCapabilities key={employment.organizationId+':'+employment.id} api={api} employment={employment}/></Section>}
