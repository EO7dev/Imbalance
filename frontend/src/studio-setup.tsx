import {useQuery} from '@tanstack/react-query';
import {ArrowRight,CheckCircle2,Clock3,LockKeyhole,RefreshCw,TriangleAlert} from 'lucide-react';
import {z} from 'zod';
import * as C from '@imbalance/contracts';
import {listSchema,type Api} from './api';

import {projectSetup,type SetupDestination} from './studio-setup-projection';
export type {SetupDestination} from './studio-setup-projection';
const buildList=z.strictObject({items:z.array(C.M03Build).max(100)});
export function StudioSetup({api,agent,onNavigate}:{api:Api;agent:C.Agent;onNavigate:(d:SetupDestination)=>void}){
 const base='/studio/agents/'+agent.id,invitePath='/agents/'+agent.id+'/invites';
 // The same cache keys and schemas are used by the existing forms. No new
 // database reads or business state beyond the selected scope.
 const providers=useQuery({queryKey:['/studio/providers',null],queryFn:({signal})=>api('/studio/providers',listSchema(C.ProviderConnection),{signal}),retry:false,staleTime:15000,refetchOnWindowFocus:false});
 const versions=useQuery({queryKey:[base+'/versions',null],queryFn:({signal})=>api(base+'/versions',listSchema(C.CreatorVersion),{signal}),retry:false,staleTime:15000,refetchOnWindowFocus:false});
 const builds=useQuery({queryKey:['m03',base+'/artifact-builds'],queryFn:({signal})=>api(base+'/artifact-builds',buildList,{signal}),retry:false,staleTime:15000,refetchOnWindowFocus:false});
 const offers=useQuery({queryKey:[invitePath,null],queryFn:({signal})=>api(invitePath,listSchema(C.Invite),{signal}),retry:false,staleTime:15000,refetchOnWindowFocus:false});
 const release=useQuery({queryKey:['m08','/release-readiness'],queryFn:({signal})=>api('/release-readiness',C.M08Readiness,{signal}),retry:false,staleTime:15000,refetchOnWindowFocus:false});
 const queries=[providers,versions,builds,offers,release];
 const pending=queries.some(q=>q.isPending||q.isFetching),failed=queries.some(q=>q.isError);
 let result:ReturnType<typeof projectSetup>|null=null,invalid=false;
 if(!failed&&!pending&&providers.data&&versions.data&&builds.data&&offers.data&&release.data){
  try{result=projectSetup(agent.id,{providers:providers.data,versions:versions.data,builds:builds.data,offers:offers.data,release:release.data},Date.now());}catch{invalid=true;}
 }
 function refresh(){void Promise.allSettled(queries.map(q=>q.refetch()));}
 return <section className="studio-setup" aria-label="Guided setup">
  <div className="studio-setup-heading"><div><h3>Resume setup</h3><p className="muted">Current recorded progress for {agent.name}.</p></div><button type="button" className="secondary icon-control" aria-label="Refresh setup" title="Refresh setup" disabled={pending} onClick={refresh}><RefreshCw className={pending?'working-icon':undefined} aria-hidden="true"/></button></div>
  {pending&&<p role="status" className="muted">Checking current setup records…</p>}
  {(failed||invalid)&&<div role="alert" className="feedback feedback-warning"><TriangleAlert aria-hidden="true"/><span>Current setup could not be verified. Refresh before relying on these milestones.</span></div>}
  {result&&<><div className="studio-next"><div><span className="studio-next-label">Next step</span><h4>{result.title}</h4><p>{result.detail}</p></div><button type="button" onClick={()=>onNavigate(result.destination)}>Continue <ArrowRight aria-hidden="true"/></button></div>
   <ol className="studio-milestones" aria-label="Setup milestones">{result.milestones.map(m=>{const Icon=m.tone==='recorded'?CheckCircle2:m.tone==='blocked'?LockKeyhole:m.tone==='unknown'?TriangleAlert:Clock3;return <li data-tone={m.tone} key={m.label}><Icon aria-hidden="true"/><div><strong>{m.label}</strong><p>{m.detail}</p></div></li>})}</ol>
   {result.hasUnknown&&<p className="muted">Only the first authorized page is summarized. Review the existing panels for additional records.</p>}
  </>}
 </section>;
}
