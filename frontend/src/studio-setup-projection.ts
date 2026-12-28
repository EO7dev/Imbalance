import type {z} from 'zod';
import type * as C from '@imbalance/contracts';

export type SetupDestination='provider'|'version'|'package'|'offer'|'release';
type Provider=z.infer<typeof C.ProviderConnection>;
type Version=z.infer<typeof C.CreatorVersion>;
type Build=z.infer<typeof C.M03Build>;
type Invite=z.infer<typeof C.Invite>;
type Page<T>={items:T[];next:string|null};
type SetupState={providers:Page<Provider>;versions:Page<Version>;builds:{items:Build[]};offers:Page<Invite>;release:z.infer<typeof C.M08Readiness>};
type Milestone={label:string;detail:string;tone:'recorded'|'pending'|'blocked'|'unknown'};
const unique=<T extends {id:string}>(items:T[],limit:number)=>items.length<=limit&&new Set(items.map(x=>x.id)).size===items.length;
const time=(value:string|null)=>value===null?NaN:Date.parse(value);
const fresh=(p:Provider,now:number)=>p.state==='ready'&&Number.isFinite(time(p.validatedAt))&&time(p.validatedAt)<=now&&now-time(p.validatedAt)<15*60*1000;
export function projectSetup(agentId:string,s:SetupState,now:number){
 const {providers,versions,builds,offers,release}=s;
 if(!unique(providers.items,50)||!unique(versions.items,50)||!unique(builds.items,100)||!unique(offers.items,50)||versions.items.some(v=>v.agentId!==agentId)||builds.items.some(b=>b.agentId!==agentId)||offers.items.some(o=>o.agentId!==agentId)||builds.items.some(b=>b.status==='ready'&&(!b.artifactId||!b.artifactDigest||b.reason!==null)))throw Error('Setup records are inconsistent.');
 const available=providers.items.filter(p=>fresh(p,now));
 const published=versions.items.filter(v=>v.state==='published');
 const usable=published.filter(v=>available.some(p=>p.id===v.credentialId&&p.model===v.model&&p.endpoint===v.endpoint));
 const registered=builds.items.filter(b=>b.status==='ready'&&b.artifactId&&b.artifactDigest);
 const accepted=offers.items.some(o=>o.status==='accepted');
 const pending=offers.items.some(o=>o.status==='pending'&&time(o.expiresAt)>now);
 const inFlight=builds.items.some(b=>b.status==='queued'||b.status==='building');
 const uncertain=builds.items.some(b=>b.status==='reconciliation_required');
 const hasUnknown=!!providers.next||!!versions.next||!!offers.next;
 const modelDetail=available.length?'Verified model access recorded within the validation window.':providers.next?'More credentials exist; inspect their current verification.':providers.items.length?'Verify or rotate a credential in Model access.':'Connect a model provider and explicitly verify it.';
 const milestones:Milestone[]=[
  {label:'Identity created',detail:'The selected agent is registered.',tone:'recorded'},
  {label:'Model access',detail:modelDetail,tone:available.length?'recorded':providers.next?'unknown':'pending'},
  {label:'Configuration version',detail:published.length?(usable.length?'Version published for development review. Exact credential verified at readback.':'Version published for development review; current exact credential is not confirmed.'):versions.next?'More versions exist; inspect publication records.':versions.items.some(v=>v.state==='draft')?'Draft exists; explicitly publish it for development review.':'Define the role, procedures, capabilities and limits.',tone:usable.length?'recorded':published.length||versions.next?'unknown':'pending'},
  {label:'Executable package',detail:registered.length?'Immutable package registered. No approved version/package combination implied.':uncertain?'Build outcome uncertain; inspect before retrying.':inFlight?'Build requested; verification is pending.':builds.items.length?'Package is not verified. Inspect the recorded blocker.':'No verified package; register an exact GitHub commit.',tone:registered.length?'recorded':uncertain?'blocked':'pending'},
  {label:'Development employment',detail:accepted?'A development offer was accepted. This does not confirm current employment or deployment approval.':pending?'Targeted offer awaiting employer acceptance.':offers.next?'More offers exist; inspect current consent-bound history.':'A targeted offer needs the intended employer’s consent.',tone:accepted?'recorded':offers.next?'unknown':'pending'},
  {label:'Employer approval',detail:'Verified only in the employer’s workspace. The creator’s offer is not approval.',tone:'unknown'},
  {label:'Live execution',detail:release.productionReady?'Availability must still be verified per employment.':'Blocked: live sandbox, provider, certification and pilot verification required.',tone:'blocked'}
 ];
 let destination:SetupDestination,title:string,detail:string;
 if(!available.length||published.length&&!usable.length&&!!providers.next){destination='provider';title='Review model access';detail='Open the creator’s credential settings and confirm the route you intend to use.';}
 else if(!usable.length){destination='version';title=published.length?'Review the published version':'Configure and publish a version';detail='Review the exact credential, role and immutable configuration before publication.';}
 else if(!registered.length){destination='package';title=uncertain?'Inspect package outcome':inFlight?'Review package build':'Register and verify the package';detail=uncertain?'Inspect the recorded outcome before any new request.':inFlight?'Check the existing request; do not submit another build.':'Open the existing package controls. Pin a repository, commit and entrypoint.';}
 else if(!accepted){destination='offer';title=pending?'Review the targeted offer':'Prepare a development offer';detail=pending?'Review the existing offer before sending another.':'Use the intended employer’s one-use consent code.';}
 else{destination='release';title='Review release blockers';detail='An accepted offer is not a deployment or authorization to execute. The employer must review the exact configuration and package.';}
 return {milestones,destination,title,detail,hasUnknown};
}
