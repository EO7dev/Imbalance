import {useEffect,useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import type {Api} from './api';
import {RequestError,isDeterministicRejection,listSchema} from './api';

const providerPath='/studio/providers';
const routeList=z.strictObject({items:z.array(C.ProviderRoute).max(100)});
const toolList=z.strictObject({items:z.array(C.ToolDefinition).max(C.ToolId.options.length)});
const expiryMs=15*60*1000;

const safeErrors:Record<string,string>={
  UNAUTHENTICATED:'Your session expired. Sign in again before making changes.',
  FORBIDDEN:'You do not have permission for this operation.',
  NOT_FOUND:'This record is not available to you.',
  INVALID_INPUT:'The supplied values or current configuration are not valid.',
  CONFLICT:'The operation conflicts with current server state. Refresh and review it.',
  STALE_REVISION:'The server revision changed. Refresh and prepare the operation again.',
  INVALID_TRANSITION:'That state transition is not available.',
  IDEMPOTENCY_CONFLICT:'The original request no longer matches. Refresh and inspect the record.',
  UNAVAILABLE:'The service is unavailable. Do not assume the operation succeeded.',
  INTERNAL:'The service could not confirm the operation.'
};
const safeError=(error:unknown)=>error instanceof RequestError?(safeErrors[error.code]??'The server did not confirm the request.'):error instanceof z.ZodError?'Check the required fields and supported value ranges.':'The request could not be confirmed.';
const timestamp=(value:string)=>new Date(value).toLocaleString();
const routeKey=(route:{model:string;endpoint:string})=>JSON.stringify([route.model,route.endpoint]);
const sameTools=(a:C.ToolId[],b:C.ToolId[])=>a.length===b.length&&[...a].sort().every((value,index)=>value===[...b].sort()[index]);

type Readback=()=>Promise<void>;

// One explicit user action per command. An ambiguous reply locks further
// mutations until a successful readback; secrets are never retained as retry
// payloads. No claim that readback resolves an upstream charge.
function useGuard(){
  const running=useRef(false);
  const locked=useRef(false);
  const [busy,setBusy]=useState(false);
  const [uncertain,setUncertain]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const invalid=()=>{setNotice(null);setError('Check the required fields and supported value ranges.');};
  async function run<T>(action:(key:string)=>Promise<T>,after:(data:T)=>void,read:Readback,probe=false){
    if(running.current||locked.current)return;
    running.current=true;setBusy(true);setError(null);setNotice(null);
    try{
      const result=await action(crypto.randomUUID());
      after(result);
      try{await read();}catch{
        locked.current=true;setUncertain(true);
        setError('The server acknowledged the request, but the current state could not be refreshed. Check it before further changes.');
      }
    }catch(err){
      if(isDeterministicRejection(err)){
        setError(safeError(err));
        // A stale or denied action should not keep apparently current data.
        try{await read();}catch{
          locked.current=true;setUncertain(true);
          setError(safeError(err)+' Current state could not be refreshed.');
        }
      }else{
        locked.current=true;setUncertain(true);
        setError(probe?'Outcome unknown. Check the server state before another request. A provider probe may have incurred a charge. Do not repeat it blindly.':'Outcome unknown. Check the server state before deciding whether to submit a new request.');
      }
    }finally{running.current=false;setBusy(false);}
  }
  async function reconcile(read:Readback){
    if(running.current)return;
    running.current=true;setBusy(true);setError(null);setNotice(null);
    try{
      await read();locked.current=false;setUncertain(false);
      setNotice('Current server state refreshed. Inspect the records and any pending probe before deciding whether to submit a new request.');
    }catch(err){setError(safeError(err)+' Refresh is required before changes.');}
    finally{running.current=false;setBusy(false);}
  }
  return {busy,uncertain,error,notice,setNotice,run,reconcile,invalid,disabled:busy||uncertain};
}
type Guard=ReturnType<typeof useGuard>;
function Feedback({guard,read}:{guard:Guard;read:Readback}){
  return <div className="m02-feedback">
    {guard.error&&<p role="alert" className="error">{guard.error}</p>}
    {guard.notice&&<p role="status" className="muted">{guard.notice}</p>}
    {guard.uncertain&&<button type="button" className="secondary" disabled={guard.busy} onClick={()=>void guard.reconcile(read)}>Refresh and inspect state</button>}
  </div>;
}
function QueryFeedback({pending,error}:{pending:boolean;error:unknown}){
  return <>{pending&&<p role="status" className="muted">Loading configuration…</p>}{Boolean(error)&&<p role="alert" className="error">{safeError(error)}</p>}</>;
}
function usePaged<T>(api:Api,path:string,schema:z.ZodType<T>,enabled=true){
  const [after,setAfter]=useState<string|null>(null);
  const q=useQuery({queryKey:[path,after],queryFn:({signal})=>api(path+(after?'?after='+encodeURIComponent(after):''),listSchema(schema),{signal}),enabled,retry:false,refetchInterval:enabled?15000:false});
  return {q,previous:after!==null,first:()=>setAfter(null),next:()=>setAfter(q.data?.next??null)};
}
function Pager({previous,first,next,hasNext,disabled=false}:{previous:boolean;first:()=>void;next:()=>void;hasNext:boolean;disabled?:boolean}){
  return <div className="row">{previous&&<button type="button" className="secondary" disabled={disabled} onClick={first}>First page</button>}{hasNext&&<button type="button" className="secondary" disabled={disabled} onClick={next}>Next page</button>}</div>;
}
function Check({checked,onChange,disabled=false,children}:{checked:boolean;onChange:(checked:boolean)=>void;disabled?:boolean;children:ReactNode}){
  return <label className="m02-check"><input type="checkbox" checked={checked} onChange={event=>onChange(event.target.checked)} disabled={disabled}/><span>{children}</span></label>;
}
function SecretField({field,disabled,label}:{field:React.RefObject<HTMLInputElement|null>;disabled:boolean;label:string}){
  return <label>{label}<input ref={field} aria-label={label} type="password" required minLength={16} maxLength={512} autoComplete="new-password" spellCheck={false} autoCapitalize="none" disabled={disabled}/><small className="muted">This value is sent only to Imbalance's server. It is not stored in browser data or shown again.</small></label>;
}
function takeSecret(field:React.RefObject<HTMLInputElement|null>){
  const current=field.current;
  const value=current?.value??'';
  if(current)current.value='';
  return value;
}
const failureText:Record<C.ProviderFailure,string>={
  invalid_credential:'The provider rejected this credential. Rotate it before retrying validation.',
  incompatible_model:'The selected model or endpoint does not support the required tool call.',
  rate_limited:'The provider rate-limited this check. Inspect limits before explicitly requesting a new probe.',
  budget_exhausted:'Provider budget or credits are insufficient. No fallback route was used.',
  provider_unavailable:'The provider could not be reached or returned an unavailable response.',
  provider_denied:'The provider denied the requested operation. Inspect the credential and account permissions.',
  timeout:'The provider did not respond before the deadline. A probe outcome or charge may be uncertain.',
  invalid_response:'The provider response did not prove a valid inert tool proposal.',
  route_mismatch:'The returned model or provider did not match the approved route.',
  stale:'The credential revision changed before the validation could be confirmed.',
  probe_unknown:'Provider probe outcome or charge could not be confirmed. Inspect its state before another paid probe.'
};
function readyLabel(connection:C.ProviderConnection){
  if(connection.state==='ready'){
    if(!connection.validatedAt||Date.now()-Date.parse(connection.validatedAt)>=expiryMs)return 'Validation expired — run a fresh probe';
    return 'Ready · compatible model and credential verified';
  }
  switch(connection.state){
    case 'unverified':return 'Stored · not verified';
    case 'invalid':return 'Invalid credential or model';
    case 'unavailable':return 'Validation unavailable';
    case 'revoked':return 'Revoked';
  }
}
function CredentialCard({api,connection,refresh}:{api:Api;connection:C.ProviderConnection;refresh:Readback}){
  const state=useGuard();
  const secret=useRef<HTMLInputElement>(null);
  const [rotatingRevision,setRotatingRevision]=useState<number|null>(null);
  const [consentRevision,setConsentRevision]=useState<number|null>(null);
  const path=providerPath+'/'+connection.id;
  const revision=connection.revision;
  const rotate=rotatingRevision===revision;
  const consent=consentRevision===revision;
  const setConsent=(value:boolean)=>setConsentRevision(value?revision:null);
  const disabled=state.disabled||connection.state==='revoked';
  const refreshStatus=async()=>{await refresh();};
  function rotateKey(event:FormEvent){
    event.preventDefault();const value=takeSecret(secret);
    const body=C.RotateProvider.safeParse({revision,secret:value});if(!body.success){state.invalid();return;}
    setConsent(false);
    void state.run(key=>api(path+'/rotate',C.ProviderConnection,{method:'POST',body:body.data,key}),()=>{
      setRotatingRevision(null);state.setNotice('Credential rotation acknowledged. A fresh probe is required.');
    },refreshStatus);
  }
  function probe(){
    if(!consent)return;setConsent(false);
    const body=C.ProbeProvider.parse({revision,allowProbe:true});
    void state.run(key=>api(path+'/probe',C.ProviderConnection,{method:'POST',body,key}),result=>{
      state.setNotice(result.state==='ready'&&result.revision===revision?'Provider verification acknowledged. Review the current status below.':'Probe did not establish readiness. Review the current status and reason.');
    },refreshStatus,true);
  }
  function revoke(){
    if(!window.confirm('Revoke this credential? New validation and configured deployments using it will be blocked.'))return;
    setConsent(false);setRotatingRevision(null);takeSecret(secret);
    void state.run(key=>api(path+'/revoke',C.ProviderConnection,{method:'POST',body:C.RevokeProvider.parse({revision}),key}),()=>state.setNotice('Revocation acknowledged. Review the current status below.'),refreshStatus);
  }
  return <div className="m02-card" aria-label={'Provider connection '+connection.name}>
    <div className="m02-title"><strong>{connection.name}</strong><span className="m02-tag">{connection.provider}</span></div>
    <p className="muted break">{connection.model} · {connection.endpoint}</p>
    <p className="m02-state" aria-label="Credential status">{readyLabel(connection)}</p>
    <p className="muted">Credential revision {revision}{connection.validatedAt?' · verified '+timestamp(connection.validatedAt):''}</p>
    {connection.validatedAt&&connection.state==='ready'&&<p className="muted">Verification window ends {timestamp(new Date(Date.parse(connection.validatedAt)+expiryMs).toISOString())}.</p>}
    {connection.lastFailure&&<p className="error">{failureText[connection.lastFailure]}</p>}
    {connection.state!=='revoked'&&<>
      <Check checked={consent} disabled={disabled||rotate} onChange={setConsent}>I authorize one bounded model compatibility probe (requested price ceiling $0.01; paid by my provider account). It proposes an inert tool call; nothing executes.</Check>
      <div className="row">
        <button type="button" disabled={disabled||!consent||rotate} onClick={probe}>Verify credential and model</button>
        <button type="button" className="secondary" disabled={disabled} onClick={()=>{setRotatingRevision(rotate?null:revision);setConsent(false);takeSecret(secret);}}>{rotate?'Cancel rotation':'Rotate credential'}</button>
        <button type="button" className="secondary" disabled={disabled} onClick={revoke}>Revoke credential</button>
      </div>
      {rotate&&<form onSubmit={rotateKey} autoComplete="off" className="m02-form">
        <SecretField field={secret} disabled={disabled} label="Replacement API key"/>
        <button disabled={disabled}>Save rotation</button>
      </form>}
    </>}
    <Feedback guard={state} read={refreshStatus}/>
  </div>;
}
export function ProviderStudio({api}:{api:Api}){
  const qc=useQueryClient();
  const providers=usePaged(api,providerPath,C.ProviderConnection);
  const routes=useQuery({queryKey:['/studio/provider-routes'],queryFn:({signal})=>api('/studio/provider-routes',routeList,{signal}),retry:false});
  const state=useGuard();
  const [name,setName]=useState('');
  const [route,setRoute]=useState('');
  const secret=useRef<HTMLInputElement>(null);
  const options=routes.error?[]:routes.data?.items??[];
  const selected=options.find(item=>routeKey(item)===route);
  const refresh=async()=>{
    // Each active credential page needs one authoritative readback, not a
    // second refetch of the same query plus the static operator route list.
    await qc.invalidateQueries({queryKey:[providerPath],refetchType:'active'},{throwOnError:true});
  };
  function submit(event:FormEvent){
    event.preventDefault();const value=takeSecret(secret);
    const body=C.CreateProvider.safeParse({name,model:selected?.model,endpoint:selected?.endpoint,secret:value});
    if(!body.success){state.invalid();return;}
    void state.run(key=>api(providerPath,C.ProviderConnection,{method:'POST',body:body.data,key}),()=>{
      setName('');setRoute('');providers.first();state.setNotice('Credential stored. It is not ready until you explicitly verify it.');
    },refresh);
  }
  return <div className="panel" aria-label="Provider connections">
    <h2>Provider connections</h2>
    <p className="muted">Creator-funded OpenRouter credentials. The server alone stores and validates keys. Employers cannot retrieve them. Routes are restricted to configured model and endpoint pairs; there is no fallback.</p>
    <QueryFeedback pending={routes.isPending} error={routes.error}/>
    {routes.error&&<button type="button" className="secondary" disabled={routes.isFetching} onClick={()=>void routes.refetch()}>Refresh approved routes</button>}
    {!routes.error&&routes.data&&options.length===0&&<p className="muted">No provider routes are configured by the platform. Credential setup and validation are unavailable.</p>}
    {options.length>0&&<form onSubmit={submit} autoComplete="off" className="m02-form">
      <label>Credential name<input required maxLength={100} value={name} disabled={state.disabled} onChange={event=>setName(event.target.value)}/></label>
      <label>Approved model and endpoint<select required value={route} disabled={state.disabled} onChange={event=>setRoute(event.target.value)}>
        <option value="">Choose an exact route</option>{options.map(item=><option value={routeKey(item)} key={routeKey(item)}>{item.model} · {item.endpoint}</option>)}
      </select></label>
      <SecretField field={secret} disabled={state.disabled} label="OpenRouter API key"/>
      <button disabled={state.disabled||!selected}>Store credential</button>
    </form>}
    <Feedback guard={state} read={refresh}/>
    <QueryFeedback pending={providers.q.isPending} error={providers.q.error}/>
    {providers.q.error&&<button type="button" className="secondary" disabled={providers.q.isFetching} onClick={()=>void providers.q.refetch()}>Refresh credential list</button>}
    {!providers.q.error&&providers.q.data&&<>{providers.q.data.items.length===0&&<p className="muted">No stored credentials.</p>}
      {providers.q.data.items.map(connection=><CredentialCard api={api} connection={connection} key={connection.id} refresh={refresh}/>)}
      <Pager previous={providers.previous} first={providers.first} next={providers.next} hasNext={!!providers.q.data.next} disabled={state.disabled}/>
    </>}
  </div>;
}
const textLines=(s:string)=>s.split('\n').map(item=>item.trim()).filter(Boolean);
function Limits({limits}:{limits:C.AgentConfiguration['limits']}){
  return <dl className="m02-limits">
    <div><dt>Token limit</dt><dd>{limits.maxTokens.toLocaleString()}</dd></div>
    <div><dt>Tool-call limit</dt><dd>{limits.maxToolCalls}</dd></div>
    <div><dt>Duration limit</dt><dd>{limits.maxSeconds} s</dd></div>
    <div><dt>Cost limit</dt><dd>${(limits.maxCostMicros/1000000).toFixed(6)}</dd></div>
  </dl>;
}
function VersionCard({api,agentId,record,refresh}:{api:Api;agentId:string;record:C.CreatorVersion;refresh:Readback}){
  const state=useGuard();
  const path='/studio/agents/'+agentId+'/versions/'+record.id;
  function change(action:'publish'|'revoke'){
    if(!window.confirm(action==='publish'?'Publish this exact immutable configuration for development-only employer review? This is not certification and the employee cannot execute.':'Revoke this exact version? It will no longer be available for new deployment approvals.'))return;
    void state.run(key=>api(path+'/'+action,C.CreatorVersion,{method:'POST',body:C.VersionDecision.parse({fingerprint:record.fingerprint}),key}),result=>{
      state.setNotice(result.state==='published'?'Version published for development-only review.':result.state==='revoked'?'Version revoked.':'The request returned another state. Inspect the version record.');
    },refresh);
  }
  return <div className="m02-card" aria-label={'Version '+record.id}>
    <div className="m02-title"><strong className="break">{record.configuration.role}</strong><span className="m02-tag">{record.state}</span></div>
    <p className="muted break">Version ID: <code>{record.id}</code></p>
    <p className="muted break">Fingerprint: <code>{record.fingerprint}</code></p>
    <p className="muted break">{record.model} · {record.endpoint}</p>
    <p className="muted">Created {timestamp(record.createdAt)}{record.publishedAt?' · published '+timestamp(record.publishedAt):''}</p>
    <p className="muted">Immutable configuration · not certified · not executable</p>
    <details><summary>Review private configuration</summary><p className="m02-preserve break">{record.configuration.instructions}</p>
      <h4>Responsibilities</h4><ul className="m02-list">{record.configuration.responsibilities.map((value,index)=><li key={index} className="break">{value}</li>)}</ul>
      <h4>Operating procedures</h4><ul className="m02-list">{record.configuration.procedures.map((value,index)=><li key={index} className="break">{value}</li>)}</ul>
      <h4>Capability ceiling</h4><p>{record.configuration.capabilities.join(', ')||'None'}</p><Limits limits={record.configuration.limits}/>
    </details>
    <div className="row">{record.state==='draft'&&<button type="button" disabled={state.disabled} onClick={()=>change('publish')}>Publish version</button>}
      {record.state!=='revoked'&&<button type="button" className="secondary" disabled={state.disabled} onClick={()=>change('revoke')}>Revoke version</button>}</div>
    <Feedback guard={state} read={refresh}/>
  </div>;
}
export function AgentVersions({api,agentId,openRequest=0}:{api:Api;agentId:string;openRequest?:number}){
  const detailsRef=useRef<HTMLDetailsElement>(null),summaryRef=useRef<HTMLElement>(null);
  useEffect(()=>{if(openRequest===0)return;const details=detailsRef.current;if(!details)return;details.open=true;summaryRef.current?.focus({preventScroll:true});details.scrollIntoView({block:'start',behavior:'auto'});},[openRequest]);
  const [open,setOpen]=useState(false);
  const [opened,setOpened]=useState(false);
  // Do not fan out private version reads/polls for every listed agent.
  // Keep an opened form and its mutation guard mounted when collapsed;
  // only its background queries pause until expanded again.
  return <details ref={detailsRef} className="m02-section m02-management" onToggle={event=>{
    const expanded=event.currentTarget.open;setOpen(expanded);if(expanded)setOpened(true);
  }}>
    <summary ref={summaryRef}>Manage configuration and versions</summary>
    {opened&&<AgentVersionsPanel api={api} agentId={agentId} active={open}/>}
  </details>;
}
function AgentVersionsPanel({api,agentId,active}:{api:Api;agentId:string;active:boolean}){
  const qc=useQueryClient();
  const path='/studio/agents/'+agentId+'/versions';
  const versions=usePaged(api,path,C.CreatorVersion,active);
  const providers=usePaged(api,providerPath,C.ProviderConnection,active);
  const tools=useQuery({queryKey:['/studio/tools'],queryFn:({signal})=>api('/studio/tools',toolList,{signal}),enabled:active,retry:false});
  const state=useGuard();
  const [credentialId,setCredentialId]=useState('');
  const [role,setRole]=useState('');
  const [instructions,setInstructions]=useState('');
  const [responsibilities,setResponsibilities]=useState('');
  const [procedures,setProcedures]=useState('');
  const [capabilities,setCapabilities]=useState<C.ToolId[]>([]);
  const [limits,setLimits]=useState({maxTokens:'4096',maxToolCalls:'10',maxSeconds:'120',maxCostMicros:'10000'});
  const eligible=providers.q.error?[]:(providers.q.data?.items??[]).filter(item=>item.state!=='revoked');
  const selectedCredential=eligible.find(item=>item.id===credentialId);
  const allowedTools=tools.error?[]:tools.data?.items??[];
  const refresh=async()=>{
    await qc.invalidateQueries({queryKey:[path],refetchType:'none'});
    await versions.q.refetch({throwOnError:true});
  };
  function submit(event:FormEvent){
    event.preventDefault();
    const body=C.CreateVersion.safeParse({credentialId:selectedCredential?.id,configuration:{
      role,instructions,responsibilities:textLines(responsibilities),procedures:textLines(procedures),capabilities,
      limits:Object.fromEntries(Object.entries(limits).map(([key,value])=>[key,value.trim()===''?NaN:Number(value)]))
    }});
    if(!body.success||!tools.data||tools.error||body.data.configuration.capabilities.some(tool=>!allowedTools.some(candidate=>candidate.id===tool))){state.invalid();return;}
    void state.run(key=>api(path,C.CreatorVersion,{method:'POST',body:body.data,key}),()=>{
      setRole('');setInstructions('');setResponsibilities('');setProcedures('');setCapabilities([]);versions.first();
      state.setNotice('Immutable version created. Review and publish it explicitly when ready.');
    },refresh);
  }
  function toggleTool(id:C.ToolId,on:boolean){setCapabilities(values=>on?[...values.filter(value=>value!==id),id]:values.filter(value=>value!==id));}
  const disabled=state.disabled||!selectedCredential||!tools.data||!!tools.error;
  return <div className="m02-config-content" aria-label="Agent versions">
    <h3>Configuration and versions</h3>
    <p className="muted">Define one professional configuration before publishing it for development-only employer review. Changes create another immutable version; no certification, autonomy or execution is available in M02.</p>
    <QueryFeedback pending={providers.q.isPending} error={providers.q.error}/>
    <QueryFeedback pending={tools.isPending} error={tools.error}/>
    <form className="m02-form" onSubmit={submit}>
      <label>Creator credential<select value={credentialId} required disabled={state.disabled||eligible.length===0} onChange={event=>setCredentialId(event.target.value)}>
        <option value="">Choose a stored credential</option>{eligible.map(item=><option value={item.id} key={item.id}>{item.name} · {item.model} · {readyLabel(item)}</option>)}
      </select></label>
      {!providers.q.error&&providers.q.data&&eligible.length===0&&<p className="muted">Store a non-revoked provider credential first.</p>}
      <Pager previous={providers.previous} first={()=>{setCredentialId('');providers.first();}} next={()=>{setCredentialId('');providers.next();}} hasNext={!!providers.q.data?.next} disabled={state.disabled}/>
      <label>Professional role<input maxLength={100} required value={role} disabled={state.disabled} onChange={event=>setRole(event.target.value)}/></label>
      <label>Professional instructions<textarea required maxLength={10000} rows={5} value={instructions} disabled={state.disabled} onChange={event=>setInstructions(event.target.value)}/><small className="muted">Do not put credentials or employer-private information in instructions.</small></label>
      <label>Responsibilities (one per line)<textarea required maxLength={16032} rows={3} value={responsibilities} disabled={state.disabled} onChange={event=>setResponsibilities(event.target.value)}/></label>
      <label>Operating procedures (one per line)<textarea required maxLength={16032} rows={3} value={procedures} disabled={state.disabled} onChange={event=>setProcedures(event.target.value)}/></label>
      <fieldset disabled={state.disabled||!tools.data||!!tools.error}><legend>Capability ceiling</legend>
        <p className="muted">No capability is granted by default. These define version-level ceilings; employers must approve a subset separately. Tools cannot execute yet.</p>
        {allowedTools.map(tool=><Check key={tool.id} checked={capabilities.includes(tool.id)} onChange={on=>toggleTool(tool.id,on)}>{tool.id} · {tool.risk}{tool.approvalRequired?' · approval required':''} · v{tool.version} · not executable</Check>)}
      </fieldset>
      <fieldset disabled={state.disabled}><legend>Execution limit metadata (future runtime)</legend>
        <div className="m02-grid">
          {([
            ['maxTokens','Maximum tokens',1,100000],['maxToolCalls','Maximum tool calls',0,100],['maxSeconds','Maximum seconds',1,3600],['maxCostMicros','Maximum cost (USD micros)',1,100000000]
          ] as const).map(([key,label,min,max])=><label key={key}>{label}<input type="number" required min={min} max={max} step={1} value={limits[key]} onChange={event=>setLimits(value=>({...value,[key]:event.target.value}))}/></label>)}
        </div>
        <p className="muted">1 USD = 1,000,000 micros. Limits are metadata only; there is no runtime in M02.</p>
      </fieldset>
      <button disabled={disabled}>Create immutable version</button>
    </form>
    <Feedback guard={state} read={refresh}/>
    <QueryFeedback pending={versions.q.isPending} error={versions.q.error}/>
    {!versions.q.error&&versions.q.data&&<>{versions.q.data.items.length===0&&<p className="muted">No versions yet.</p>}{versions.q.data.items.map(record=><VersionCard key={record.id} record={record} api={api} agentId={agentId} refresh={refresh}/>)}
      <Pager previous={versions.previous} first={versions.first} next={versions.next} hasNext={!!versions.q.data.next} disabled={state.disabled}/></>}
  </div>;
}

function DeploymentReview({api,base,deployment,refresh}:{api:Api;base:string;deployment:C.Deployment;refresh:Readback}){
  const versions=usePaged(api,base+'/versions',C.EmployerVersion);
  const state=useGuard();
  const [versionId,setVersionId]=useState('');
  const [grants,setGrants]=useState<C.ToolId[]>([]);
  const [intent,setIntent]=useState<C.DeploymentIntent|null>(null);
  const [approved,setApproved]=useState(false);
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  const selected=versions.q.error?undefined:versions.q.data?.items.find(value=>value.id===versionId);
  const intentCurrent=!!intent&&!!selected&&intent.consumedAt===null&&Date.parse(intent.expiresAt)>now&&intent.versionId===selected.id&&intent.fingerprint===selected.fingerprint&&intent.deploymentRevision===deployment.revision&&intent.employmentRevision===deployment.employmentRevision&&sameTools(intent.grants,grants);
  const read=async()=>{await Promise.all([versions.q.refetch({throwOnError:true}),refresh()]);};
  const clearPreview=()=>{setIntent(null);setApproved(false);};
  function choose(id:string){setVersionId(id);setGrants([]);clearPreview();}
  function setGrant(id:C.ToolId,enabled:boolean){setGrants(current=>enabled?[...current.filter(value=>value!==id),id]:current.filter(value=>value!==id));clearPreview();}
  function prepare(event:FormEvent){
    event.preventDefault();clearPreview();
    const body=C.DeploymentPrepare.safeParse({versionId:selected?.id,employmentRevision:deployment.employmentRevision,deploymentRevision:deployment.revision,grants});
    if(!body.success||!selected||body.data.grants.some(tool=>!selected.capabilities.includes(tool))){state.invalid();return;}
    void state.run(key=>api(base+'/deployment/prepare',C.DeploymentIntent,{method:'POST',body:body.data,key}),result=>{
      if(result.versionId!==body.data.versionId||result.fingerprint!==selected.fingerprint||result.employmentRevision!==body.data.employmentRevision||result.deploymentRevision!==body.data.deploymentRevision||!sameTools(result.grants,body.data.grants)||result.consumedAt!==null||Date.parse(result.expiresAt)<=Date.now())throw new Error('Approval response does not match');
      setNow(Date.now());setIntent(result);state.setNotice('Exact approval prepared. Review the fingerprint and grants before confirming.');
    },read);
  }
  function confirm(){
    if(!intent||!intentCurrent||!approved)return;
    const exact=intent;setApproved(false);clearPreview();
    void state.run(key=>api(base+'/deployment/confirm',C.Deployment,{method:'POST',body:C.DeploymentConfirm.parse({intentId:exact.id}),key}),result=>{
      if(result.deploymentId!==deployment.deploymentId||result.employmentId!==deployment.employmentId||result.organizationId!==deployment.organizationId||result.versionId!==exact.versionId||result.fingerprint!==exact.fingerprint||!sameTools(result.grants,exact.grants)||result.revision!==exact.deploymentRevision+1)throw new Error('Deployment response does not match approval');
      state.setNotice(result.status==='configured'?'Exact deployment configuration acknowledged. No execution is enabled.':'Deployment response is not configured. Inspect its current state.');
    },read);
  }
  return <div className="m02-section" aria-label="Employer configuration">
    <h3>Configure employee</h3>
    <p className="muted">Review published versions and approve an exact capability subset. Choosing an earlier published version is an explicit rollback requiring a new approval. No tool can execute in M02.</p>
    <QueryFeedback pending={versions.q.isPending} error={versions.q.error}/>
    {!versions.q.error&&versions.q.data&&<>
      {versions.q.data.items.length===0&&<p className="muted">No published versions available. Ask the creator to publish a version for development.</p>}
      <form onSubmit={prepare} className="m02-form">
        <label>Published version<select required value={versionId} disabled={state.disabled||versions.q.data.items.length===0} onChange={event=>choose(event.target.value)}>
          <option value="">Choose a published version</option>{versions.q.data.items.map(record=><option key={record.id} value={record.id}>{record.role} · {record.fingerprint.slice(0,12)} · {timestamp(record.publishedAt)}</option>)}
        </select></label>
        <Pager previous={versions.previous} first={()=>{choose('');versions.first();}} next={()=>{choose('');versions.next();}} hasNext={!!versions.q.data.next} disabled={state.disabled}/>
        {selected&&<>
          <p className="muted break">Version ID: <code>{selected.id}</code></p><p className="muted break">Fingerprint: <code>{selected.fingerprint}</code></p>
          <Limits limits={selected.limits}/>
          <fieldset disabled={state.disabled}><legend>Employer grants (deny by default)</legend>
            {selected.capabilities.length===0&&<p className="muted">This version has no capabilities.</p>}
            {selected.capabilities.map(tool=><Check key={tool} checked={grants.includes(tool)} onChange={on=>setGrant(tool,on)}>{tool} · metadata only; execution disabled</Check>)}
          </fieldset>
        </>}
        <button disabled={state.disabled||!selected}>Prepare deployment approval</button>
      </form>
    </>}
    {intent&&<div className="m02-card" aria-label="Exact deployment approval">
      <strong>Exact deployment approval</strong>
      <p className="muted break">Version ID: <code>{intent.versionId}</code></p>
      <p className="muted break">Fingerprint: <code>{intent.fingerprint}</code></p>
      <p className="muted">Employment revision {intent.employmentRevision} · current configuration revision {intent.deploymentRevision}</p>
      <p className="break">Grants: {intent.grants.join(', ')||'None'}</p>
      <p className="muted">One use · expires {timestamp(intent.expiresAt)}. This prepares configuration only, not autonomous work.</p>
      {!intentCurrent&&<p role="alert" className="error">This approval expired or the selected version or revision changed. Prepare a fresh approval.</p>}
      <Check checked={approved&&intentCurrent} disabled={!intentCurrent||state.disabled} onChange={setApproved}>I approve this exact immutable version, revisions and capability grants.</Check>
      <div className="row"><button type="button" disabled={!intentCurrent||!approved||state.disabled} onClick={confirm}>Confirm configuration</button><button type="button" className="secondary" disabled={state.busy} onClick={clearPreview}>Discard approval</button></div>
    </div>}
    <Feedback guard={state} read={read}/>
  </div>;
}
export function EmployeeConfiguration({api,employment,owner}:{api:Api;employment:C.Employment;owner:boolean}){
  const base='/organizations/'+employment.organizationId+'/employments/'+employment.id;
  const query=useQuery({queryKey:[base+'/deployment',employment.revision],queryFn:async({signal})=>{
    const data=await api(base+'/deployment',C.Deployment,{signal});
    if(data.deploymentId!==employment.deploymentId||data.organizationId!==employment.organizationId||data.employmentId!==employment.id)throw new Error('Deployment identity mismatch');
    return data;
  },retry:false,refetchInterval:15000});
  const refresh=async()=>{await query.refetch({throwOnError:true});};
  const current=(!query.error&&query.data?.employmentRevision===employment.revision)?query.data:undefined;
  return <>
    <p className="muted">Employment: {employment.status} · deployment: {current?current.status+' (no execution)':'status unavailable (no execution)'}</p>
    <p className="muted break">Deployment {employment.deploymentId}</p>
    <QueryFeedback pending={query.isPending} error={query.error}/>
    {current&&<>
      {current.versionId&&<p className="muted break">Pinned version: <code>{current.versionId}</code></p>}
      {current.fingerprint&&<p className="muted break">Pinned fingerprint: <code>{current.fingerprint}</code></p>}
      {current.revision>0&&<><p className="muted">Configuration revision {current.revision} · {current.configuredAt?'configured '+timestamp(current.configuredAt):'configuration unavailable'}</p><p className="break">Grants: {current.grants.join(', ')||'None'}</p></>}
      {current.status==='stale'&&<p className="error">This pin is stale or no longer eligible. A fresh authorized approval is required.</p>}
      {owner&&employment.status==='active'&&current.status!=='terminated'&&current.status!=='suspended'&&<DeploymentReview key={employment.id+':'+employment.revision} api={api} base={base} deployment={current} refresh={refresh}/>}
    </>}
  </>;
}
