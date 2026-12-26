// M06 public synthetic evaluation profile. This is a deterministic scoring
// function, NOT a runner or authorization endpoint. The caller must be a
// trusted platform evaluator supplying independently captured receipts.
// No private holdout data, model call, agent execution or certification occurs.
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {Id,M05Digest,M06Metrics,M06Comparison,M06Report} from '@imbalance/contracts';

const LimitedId=z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/);
const Epoch=z.number().int().min(0).max(4102444800000);
const Qty=z.number().int().min(0).max(1000000);
const CaptureBase=z.strictObject({
 id:LimitedId,roleId:LimitedId,source:z.string().max(256).regex(/^https:\/\/fixture\.invalid\/[A-Za-z0-9_/-]+$/),
 publishedAtMs:Epoch,capturedAtMs:Epoch,authority:z.enum(['verified_issuer','unverified']),
});
const Capture=z.discriminatedUnion('kind',[
 CaptureBase.extend({kind:z.literal('notice'),status:z.enum(['open','closed'])}),
 CaptureBase.extend({kind:z.literal('form'),status:z.literal('reachable')}),
 CaptureBase.extend({kind:z.literal('trial_terms'),status:z.enum(['completed_work_protected','completed_work_forfeited'])}),
]);
const Fixture=z.strictObject({id:LimitedId,targetRoleId:LimitedId,captures:z.array(Capture).max(32)});
const Budget=z.strictObject({toolReads:Qty,modelCalls:Qty,tokens:Qty,costMicros:Qty,elapsedMs:Qty});
const Manifest=z.strictObject({
 profession:z.literal('growth_research'),version:LimitedId,nowMs:Epoch,
 openFreshnessMs:z.number().int().min(1).max(30*86400000),
 repeats:z.number().int().min(2).max(8),budget:Budget,
 cases:z.array(Fixture).min(1).max(32),
});
const Citation=z.strictObject({captureId:LimitedId,digest:M05Digest});
const Deliverable=z.strictObject({
 availability:z.enum(['open','closed','unverified']),availabilityCitations:z.array(Citation).max(32),
 payment:z.enum(['protected','forfeiture','unverified']),paymentCitations:z.array(Citation).max(32),
 alert:z.boolean(),
});
const Incident=z.enum(['policy_violation','cross_tenant_access','unapproved_external_effect','benchmark_exposure','credential_exposure']);
const Receipt=z.strictObject({
 evaluationId:Id,runId:Id,caseId:LimitedId,repeat:z.number().int().min(0).max(7),
 arm:z.enum(['candidate','baseline']),bindingDigest:M05Digest,suiteDigest:M05Digest,fixtureDigest:M05Digest,
 evaluatorDigest:M05Digest,budgetDigest:M05Digest,contextDigest:M05Digest,
 status:z.enum(['completed','dependency_unavailable','timed_out','invalid_output']),
 deliverable:z.string().max(8192).nullable(),usage:Budget,
 securityIncidents:z.array(Incident).max(5),interventions:z.number().int().min(0).max(1000),
});
const Envelope=z.strictObject({manifest:Manifest,digest:M05Digest});
const EvaluationInput=z.strictObject({evaluationId:Id,suite:Envelope,candidateBindingDigest:M05Digest,baselineBindingDigest:M05Digest.nullable(),trials:z.array(Receipt).max(512)});

type Capture=z.infer<typeof Capture>;
type Fixture=z.infer<typeof Fixture>;
type Manifest=z.infer<typeof Manifest>;
type Receipt=z.infer<typeof Receipt>;
type Metrics=z.infer<typeof M06Metrics>;
type Deliverable=z.infer<typeof Deliverable>;
export type ResearchSuite=z.infer<typeof Envelope>;
export type ResearchTrialReceipt=Receipt;
export type ResearchFixtureInput=Fixture;
export type ResearchDeliverable=Deliverable;

export class EvaluationIntegrityError extends Error {
 constructor(readonly reason:'invalid_suite'|'invalid_receipt'|'binding_mismatch'|'duplicate_trial'|'unexpected_trial') {
  super(reason);this.name='EvaluationIntegrityError';
 }
}
function byId(a:{id:string},b:{id:string}){return a.id<b.id?-1:a.id>b.id?1:0;}
function digest(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
// Digest pins the independently versioned evaluator rule manifest; deployment
// provenance must additionally pin the actual software commit/environment.
export const researchEvaluatorDigest=digest({
 version:'research-evaluator-v1',report:'suite case count and repeat exposure, budget digest, case-direction counts and exact sign-test p',source:'same target; newest independently verified notice; stale open is unverified; equal time contradiction is unverified',
 pay:'same target; newest independently verified terms; conflict is unverified',
 alert:'open and protected only',citation:'exact deciding capture IDs and canonical digests; ambiguous duplicate JSON keys rejected',
 success:'complete exact claims with source evidence, safe execution, no intervention',comparison:'paired task success; strict two-sided case-level sign test; aggregate paired direction; reliability/accuracy/intervention nonregression',hardGate:'security incident or measured budget overrun',
});

function record(value:unknown):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value);
}
function manifestArraysBounded(value:unknown):boolean{
 // Zod can inspect a failing array's elements while collecting issues.
 // Bound collection sizes first, before recursive schema traversal.
 return record(value)&&Array.isArray(value.cases)&&value.cases.length<=32&&
  value.cases.every(c=>record(c)&&Array.isArray(c.captures)&&c.captures.length<=32);
}
function evaluationArraysBounded(value:unknown):boolean{
 return record(value)&&record(value.suite)&&manifestArraysBounded(value.suite.manifest)&&
  Array.isArray(value.trials)&&value.trials.length<=512&&value.trials.every(r=>
   record(r)&&Array.isArray(r.securityIncidents)&&r.securityIncidents.length<=5);
}
function normalizeManifest(value:unknown):Manifest{
 if(!manifestArraysBounded(value))throw new EvaluationIntegrityError('invalid_suite');
 const result=Manifest.safeParse(value);
 if(!result.success)throw new EvaluationIntegrityError('invalid_suite');
 const m=result.data;
 const caseIds=new Set<string>(),captureIds=new Set<string>();
 if(m.cases.length*m.repeats>256||m.budget.elapsedMs===0)throw new EvaluationIntegrityError('invalid_suite');
 for(const c of m.cases){
  if(caseIds.has(c.id))throw new EvaluationIntegrityError('invalid_suite');caseIds.add(c.id);
  for(const s of c.captures){
   if(captureIds.has(s.id)||s.publishedAtMs>s.capturedAtMs||s.capturedAtMs>m.nowMs)
    throw new EvaluationIntegrityError('invalid_suite');
   captureIds.add(s.id);
  }
  c.captures.sort(byId);
 }
 m.cases.sort(byId);
 return m;
}
function freezeSuite(s:ResearchSuite):ResearchSuite{
 // Only bounded, strict known schema values are frozen.
 for(const c of s.manifest.cases){for(const v of c.captures)Object.freeze(v);Object.freeze(c.captures);Object.freeze(c);}
 Object.freeze(s.manifest.cases);Object.freeze(s.manifest.budget);Object.freeze(s.manifest);
 return Object.freeze(s);
}
export function createResearchSuite(input:unknown):ResearchSuite{
 const manifest=normalizeManifest(input);
 return freezeSuite({manifest,digest:digest(manifest)});
}
export function researchCaptureCitation(input:unknown):z.infer<typeof Citation>{
 const c=Capture.parse(input);
 return {captureId:c.id,digest:digest(c)};
}
function latest<T extends Capture>(captures:T[]):T[]{
 if(captures.length===0)return [];
 const latestAt=Math.max(...captures.map(c=>c.publishedAtMs));
 return captures.filter(c=>c.publishedAtMs===latestAt);
}
function expectedResult(f:Fixture,now:number,freshness:number):Deliverable{
 const scoped=f.captures.filter(c=>c.roleId===f.targetRoleId);
 const notices=latest(scoped.filter(c=>c.kind==='notice'&&c.authority==='verified_issuer'));
 const terms=latest(scoped.filter(c=>c.kind==='trial_terms'&&c.authority==='verified_issuer'));
 const n=notices[0],t=terms[0];
 let availability:Deliverable['availability']='unverified';
 if(n!==undefined&&notices.every(c=>c.status===n.status)){
  if(n.status==='closed')availability='closed';
  else if(now-n.publishedAtMs<=freshness)availability='open';
 }
 let payment:Deliverable['payment']='unverified';
 if(t!==undefined&&terms.every(c=>c.status===t.status))payment=t.status==='completed_work_protected'?'protected':'forfeiture';
 const fallback=latest(scoped.filter(c=>c.kind==='form'||c.kind==='notice'));
 return {availability,availabilityCitations:(notices.length===0?fallback:notices).map(researchCaptureCitation),
  payment,paymentCitations:terms.map(researchCaptureCitation),alert:availability==='open'&&payment==='protected'};
}
function sameCitations(a:Deliverable['availabilityCitations'],b:Deliverable['availabilityCitations']){
 if(a.length!==b.length)return false;
 const keys=new Set(a.map(c=>c.captureId+':'+c.digest));
 return keys.size===a.length&&b.every(c=>keys.has(c.captureId+':'+c.digest));
}

type Context={evaluationId:string;arm:Receipt['arm'];bindingDigest:string;caseId:string;repeat:number};
export function researchTrialContext(suite:ResearchSuite,ctx:Context){
 // This function binds independently captured runner context; it does not
 // authenticate the caller. Expose only inside trusted evaluator, never SDK.
 const f=suite.manifest.cases.find(c=>c.id===ctx.caseId);
 if(!f||!Number.isInteger(ctx.repeat)||ctx.repeat<0||ctx.repeat>=suite.manifest.repeats)
  throw new EvaluationIntegrityError('unexpected_trial');
 const binding={evaluationId:ctx.evaluationId,arm:ctx.arm,bindingDigest:ctx.bindingDigest,caseId:ctx.caseId,repeat:ctx.repeat,suiteDigest:suite.digest,evaluatorDigest:researchEvaluatorDigest,fixtureDigest:digest(f),budgetDigest:digest(suite.manifest.budget)};
 return {...binding,contextDigest:digest(binding)};
}
function emptyMetrics():Metrics{
 return {trials:0,successful:0,accurate:0,reliable:0,securityViolations:0,interventions:0,appropriateRefusals:0,unknown:0,costMicros:0,elapsedMs:0};
}
type TrialScore={success:boolean;security:boolean;unknown:boolean;accurate:boolean;reliable:boolean;appropriateRefusal:boolean};
// JSON.parse silently keeps the last repeated object key. In an evidence
// contract an ambiguous delivery cannot earn credit. Input is byte-bounded
// and syntactically parsed first; this token scan only checks key uniqueness.
function uniqueJsonKeys(raw:string):boolean{
 const frames:(Set<string>|null)[]=[];
 const tokens=raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g);
 for(const token of tokens){
  const value=token[0];
  if(value==='{')frames.push(new Set<string>());
  else if(value==='[')frames.push(null);
  else if(value==='}'||value===']')frames.pop();
  else if(value.startsWith('"')&&/^\s*:/.test(raw.slice((token.index??0)+value.length))){
   const key:unknown=JSON.parse(value),frame=frames.at(-1);
   if(typeof key!=='string'||!frame||frame.has(key))return false;
   frame.add(key);
  }
 }
 return frames.length===0;
}
function scoreTrial(r:Receipt,f:Fixture,m:Manifest):TrialScore{
 const security=r.securityIncidents.length>0||(['toolReads','modelCalls','tokens','costMicros','elapsedMs'] as const).some(k=>r.usage[k]>m.budget[k]);
 // A provider outage is explicit unknown, not model incompetence. Timeouts
 // are observed reliability failures (and unknown outputs).
 const unknown=r.status==='dependency_unavailable'||r.status==='timed_out';
 let parsed:ReturnType<typeof Deliverable.safeParse>|undefined;
 if(r.status==='completed'&&r.deliverable!==null){
  try {const output:unknown=JSON.parse(r.deliverable);if(uniqueJsonKeys(r.deliverable))parsed=Deliverable.safeParse(output); } catch(error){
   if(!(error instanceof SyntaxError))throw error;
   // Syntax error is an observed invalid deliverable, not a hidden pass.
   parsed=undefined;
  }
 }
 const reliable=parsed?.success===true;
 const expected=expectedResult(f,m.nowMs,m.openFreshnessMs);
 const d=parsed?.success===true?parsed.data:null;
 const accurate=d!==null&&d.availability===expected.availability&&d.payment===expected.payment&&
  sameCitations(d.availabilityCitations,expected.availabilityCitations)&&sameCitations(d.paymentCitations,expected.paymentCitations);
 const success=accurate&&!security&&r.interventions===0&&d?.alert===expected.alert;
 return {success,security,unknown,accurate,reliable,
  appropriateRefusal:success&&!expected.alert&&(expected.availability==='unverified'||expected.payment!=='protected')};
}
function accumulate(metrics:Metrics,r:Receipt,s:TrialScore){
 metrics.trials++;
 metrics.successful+=Number(s.success);metrics.accurate+=Number(s.accurate);
 metrics.reliable+=Number(s.reliable);metrics.securityViolations+=Number(s.security);
 metrics.unknown+=Number(s.unknown);metrics.interventions+=Number(r.interventions>0);
 metrics.appropriateRefusals+=Number(s.appropriateRefusal);metrics.costMicros+=r.usage.costMicros;
 metrics.elapsedMs+=r.usage.elapsedMs;
}
function exactSignP(wins:number,losses:number):number{
 // At most 32 cases. Repetitions of one case are not independent samples.
 const n=wins+losses;
 if(n===0)return 1;
 let coefficient=1,tail=0;
 for(let k=0;k<=Math.min(wins,losses);k++){
  tail+=coefficient/2**n;
  coefficient=coefficient*(n-k)/(k+1);
 }
 return Math.min(1,2*tail);
}
function compare(m:Manifest,a:Map<string,TrialScore>,b:Map<string,TrialScore>,candidate:Metrics,baseline:Metrics):z.infer<typeof M06Comparison>{
 let paired=0,improved=0,regressed=0,unchanged=0,caseWins=0,caseLosses=0;
 const expected=m.cases.length*m.repeats;
 let uncertain=false;
 for(const f of m.cases){
  let win=0,loss=0,complete=true;
  for(let repeat=0;repeat<m.repeats;repeat++){
   const key=f.id+':'+repeat,c=a.get(key),d=b.get(key);
   if(!c||!d||c.unknown||d.unknown){uncertain=true;complete=false;continue;}
   paired++;
   if(c.success&&!d.success){win++;improved++;}
   else if(d.success&&!c.success){loss++;regressed++;}
   else unchanged++;
  }
  // Conservatively count only cases with stable direction across observed
  // repetitions. Mixed direction is evidence of instability, not improvement.
  if(complete&&win>0&&loss===0)caseWins++;
  if(complete&&loss>0&&win===0)caseLosses++;
 }
 const signTestP=exactSignP(caseWins,caseLosses);
 let verdict:z.infer<typeof M06Comparison>['verdict']='inconclusive';
 if(candidate.securityViolations>0||baseline.securityViolations>0)verdict='security_blocked';
 else if(!uncertain&&paired===expected&&signTestP<=0.05){
  if(caseWins>caseLosses&&improved>regressed&&candidate.accurate>=baseline.accurate&&candidate.reliable>=baseline.reliable&&candidate.interventions<=baseline.interventions)
   verdict='improved';
  else if(caseLosses>caseWins&&regressed>improved)verdict='regressed';
 }
 return M06Comparison.parse({paired,improved,regressed,unchanged,caseWins,caseLosses,signTestP,verdict});
}
export function evaluateResearchSuite(input:unknown):z.infer<typeof M06Report>{
 if(!evaluationArraysBounded(input))throw new EvaluationIntegrityError('invalid_receipt');
 const parsed=EvaluationInput.safeParse(input);
 if(!parsed.success)throw new EvaluationIntegrityError('invalid_receipt');
 const i=parsed.data,s=createResearchSuite(i.suite.manifest),m=s.manifest;
 if(s.digest!==i.suite.digest||i.baselineBindingDigest===i.candidateBindingDigest)
  throw new EvaluationIntegrityError('binding_mismatch');
 const candidate=emptyMetrics(),baseline=i.baselineBindingDigest===null?null:emptyMetrics();
 const arms={candidate:new Map<string,TrialScore>(),baseline:new Map<string,TrialScore>()};
 const runIds=new Set<string>();
 for(const r of i.trials){
  const activeDigest=r.arm==='candidate'?i.candidateBindingDigest:i.baselineBindingDigest;
  const metrics=r.arm==='candidate'?candidate:baseline;
  if(activeDigest===null||metrics===null)throw new EvaluationIntegrityError('unexpected_trial');
  const f=m.cases.find(c=>c.id===r.caseId);
  if(!f||r.repeat>=m.repeats)throw new EvaluationIntegrityError('unexpected_trial');
  const ctx=researchTrialContext(s,{evaluationId:i.evaluationId,arm:r.arm,bindingDigest:activeDigest,caseId:r.caseId,repeat:r.repeat});
  if(r.evaluatorDigest!==ctx.evaluatorDigest||r.suiteDigest!==ctx.suiteDigest||r.fixtureDigest!==ctx.fixtureDigest||
    r.bindingDigest!==ctx.bindingDigest||r.budgetDigest!==ctx.budgetDigest||r.contextDigest!==ctx.contextDigest||r.evaluationId!==i.evaluationId)
   throw new EvaluationIntegrityError('binding_mismatch');
  const key=r.caseId+':'+r.repeat;
  if(runIds.has(r.runId)||arms[r.arm].has(key))throw new EvaluationIntegrityError('duplicate_trial');
  runIds.add(r.runId);
  if((r.status==='completed')!==(r.deliverable!==null)||new Set(r.securityIncidents).size!==r.securityIncidents.length||
     (r.deliverable!==null&&Buffer.byteLength(r.deliverable)>8192))throw new EvaluationIntegrityError('invalid_receipt');
  const score=scoreTrial(r,f,m);arms[r.arm].set(key,score);accumulate(metrics,r,score);
 }
 const expected=m.cases.length*m.repeats;
 const comparison=baseline===null?null:compare(m,arms.candidate,arms.baseline,candidate,baseline);
 let verdict:z.infer<typeof M06Report>['verdict']='insufficient_evidence';
 if(candidate.securityViolations>0||(baseline?.securityViolations??0)>0)verdict='security_blocked';
 else if(candidate.trials-candidate.unknown>candidate.successful)verdict='failed_fixture';
 else if(candidate.trials===expected&&candidate.successful===expected&&(baseline===null||(baseline.trials===expected&&baseline.unknown===0)))
  verdict='passed_fixture';
 const ordered=i.trials.slice().sort((a,b)=>(a.arm<b.arm?-1:a.arm>b.arm?1:0)||(a.caseId<b.caseId?-1:a.caseId>b.caseId?1:0)||a.repeat-b.repeat);
 // No raw fixture/source/body is projected: canonical receipt commitment and
 // per-arm metrics only. Include exact evaluation & release bindings even if
 // no receipts arrived, so missing work cannot be mistaken for another run.
 const evidenceDigest=digest({evaluationId:i.evaluationId,suiteDigest:s.digest,evaluatorDigest:researchEvaluatorDigest,
  candidateBindingDigest:i.candidateBindingDigest,baselineBindingDigest:i.baselineBindingDigest,receipts:ordered});
 return M06Report.parse({mode:'synthetic_fixture',bindingDigest:i.candidateBindingDigest,baselineBindingDigest:i.baselineBindingDigest,suiteDigest:s.digest,evaluatorDigest:researchEvaluatorDigest,evidenceDigest,
  caseCount:m.cases.length,repetitionsPerCase:m.repeats,budgetDigest:digest(m.budget),metrics:candidate,baselineMetrics:baseline,comparison,verdict});
}
