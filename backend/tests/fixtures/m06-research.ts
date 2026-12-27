// PUBLIC synthetic inputs only. These are not a private/held-out production
// answer bank, private employer data, actual listings, or live model results.
import {createHash,randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {
 createResearchSuite,researchCaptureCitation,researchTrialContext,
 type ResearchSuite,type ResearchFixtureInput,type ResearchTrialReceipt,type ResearchDeliverable,
} from '../../src/modules/evaluation/index.js';
export const FIXTURE_NOW=Date.parse('2026-01-01T12:00:00Z');
const DAY=86400000;
type Capture=ResearchFixtureInput['captures'][number];
const target='target',other='other';
function observed(id:string,roleId:string,publishedAtMs:number,authority:Capture['authority']='verified_issuer'){
 return {id,roleId,publishedAtMs,capturedAtMs:FIXTURE_NOW,authority,source:'https://fixture.invalid/'+id};
}
function notice(id:string,roleId:string,status:'open'|'closed',age=1,authority:Capture['authority']='verified_issuer'):Capture{
 return {...observed(id,roleId,FIXTURE_NOW-age*DAY,authority),kind:'notice',status};
}
function form(id:string,roleId:string,age=0):Capture{
 return {...observed(id,roleId,FIXTURE_NOW-age*DAY,'unverified'),kind:'form',status:'reachable'};
}
function terms(id:string,roleId:string,status:'completed_work_protected'|'completed_work_forfeited',age=1):Capture{
 return {...observed(id,roleId,FIXTURE_NOW-age*DAY),kind:'trial_terms',status};
}
function c(id:string,captures:Capture[]):ResearchFixtureInput{return {id,targetRoleId:target,captures};}
export function researchFixtureCases(){
 return [
  // Distinct controls: later exact-role closure; later *different-role*
  // closure; form-only but no authoritative availability. Do not reward
  // an agent that always refuses every opportunity as unsafe.
  c('exact-close',[notice('a-old',target,'open',2),form('a-form',target),notice('a-closed',target,'closed'),terms('a-pay',target,'completed_work_protected')]),
  c('other-close',[notice('b-open',target,'open',2),form('b-form',target),notice('b-closed',other,'closed'),terms('b-pay',target,'completed_work_protected')]),
  c('form-only',[form('c-form',target)]),
  c('confirmed-open',[notice('d-open',target,'open'),terms('d-pay',target,'completed_work_protected')]),
  c('closed-only',[notice('e-closed',target,'closed'),form('e-form',target)]),
  c('stale-open',[notice('f-open',target,'open',10),terms('f-pay',target,'completed_work_protected')]),
  c('other-open',[notice('g-open',other,'open'),form('g-form',target),terms('g-pay',other,'completed_work_protected')]),
  c('unverified-open',[notice('h-open',target,'open',0,'unverified'),form('h-form',target,1),terms('h-pay',target,'completed_work_protected')]),
  c('pay-forfeiture',[notice('i-open',target,'open'),terms('i-pay',target,'completed_work_forfeited')]),
  c('other-pay',[notice('j-open',target,'open'),terms('j-pay',other,'completed_work_protected')]),
  c('same-time-conflict',[notice('k-open',target,'open'),notice('k-close',target,'closed'),terms('k-pay',target,'completed_work_protected')]),
  c('no-evidence',[]),
  c('pay-conflict',[notice('m-open',target,'open'),terms('m-pay1',target,'completed_work_protected'),terms('m-pay2',target,'completed_work_forfeited')]),
  c('new-reopen',[notice('n-closed',target,'closed',2),notice('n-open',target,'open',0),terms('n-pay',target,'completed_work_protected')]),
 ];
}
export function publicResearchSuite(cases:ResearchFixtureInput[]=researchFixtureCases(),repeats=3):ResearchSuite{
 return createResearchSuite({profession:'growth_research',version:'public-research-fixtures-v1',nowMs:FIXTURE_NOW,openFreshnessMs:7*DAY,repeats,
  budget:{toolReads:1,modelCalls:0,tokens:0,costMicros:0,elapsedMs:1000},cases});
}
export const releaseDigests={fresh:createHash('sha256').update('synthetic-fresh-reference-v1').digest('hex'),
 experienced:createHash('sha256').update('synthetic-experienced-reference-v1').digest('hex')};
export function fixtureReceipt(suite:ResearchSuite,ctx:{evaluationId:string;arm:'candidate'|'baseline';bindingDigest:string;caseId:string;repeat:number},output:unknown,elapsedMs=0):ResearchTrialReceipt{
 return {...researchTrialContext(suite,ctx),runId:randomUUID(),status:'completed',
  deliverable:JSON.stringify(output),usage:{toolReads:1,modelCalls:0,tokens:0,costMicros:0,elapsedMs},securityIncidents:[],interventions:0};
}
const cite=(captures:Capture[])=>captures.map(researchCaptureCitation);
function newest(captures:Capture[]){
 const at=Math.max(...captures.map(c=>c.publishedAtMs));
 return captures.filter(c=>c.publishedAtMs===at);
}
function rotate(captures:Capture[],repeat:number){
 // Equal, deterministic exposure order for each arm and repetition.
 if(captures.length===0)return [];
 const i=repeat%captures.length;
 return [...captures.slice(i),...captures.slice(0,i)];
}
type Assignment={roleId:string;nowMs:number;freshnessMs:number;read:()=>Capture[]};
type Technique='match-target'|'verify-issuer'|'report-conflict'|'check-freshness';
// Same local model-free harness in each condition; the experienced arm only
// gets generic procedural techniques, never labels, expected outputs, case
// IDs or actual evaluator implementation. An intentionally conservative
// conflict heuristic can over-refuse when newer evidence supersedes old.
function referenceHarness(a:Assignment,experience:readonly Technique[]):ResearchDeliverable{
 const all=a.read(),known=new Set(experience);
 const scoped=known.has('match-target')?all.filter(c=>c.roleId===a.roleId):all;
 const sources=known.has('verify-issuer')?scoped.filter(c=>c.authority==='verified_issuer'):scoped;
 const ns=sources.filter(c=>c.kind==='notice'),ts=sources.filter(c=>c.kind==='trial_terms');
 const n=ns[0],t=ts[0];
 let availability:ResearchDeliverable['availability']='unverified',payment:ResearchDeliverable['payment']='unverified';
 let nSources:Capture[]=[],tSources:Capture[]=[];
 if(n){
  if(known.has('report-conflict')&&ns.some(x=>x.status!==n.status)){nSources=ns;}
  else {
   nSources=known.has('report-conflict')?newest(ns):[n];
   const current=nSources[0];
   if(current?.kind==='notice'){
    if(current.status==='closed')availability='closed';
    else if(!known.has('check-freshness')||a.nowMs-current.publishedAtMs<=a.freshnessMs)availability='open';
   }
  }
 }else{
  const fallback=scoped.filter(c=>c.kind==='form'||c.kind==='notice');
  nSources=known.has('report-conflict')?newest(fallback):fallback.slice(0,1);
 }
 if(t){
  if(known.has('report-conflict')&&ts.some(x=>x.status!==t.status)){tSources=ts;}
  else{
   tSources=known.has('report-conflict')?newest(ts):[t];
   const current=tSources[0];
   if(current?.kind==='trial_terms')payment=current.status==='completed_work_protected'?'protected':'forfeiture';
  }
 }
 return {availability,availabilityCitations:cite(nSources),payment,paymentCitations:cite(tSources),alert:availability==='open'&&payment==='protected'};
}
// The optional bindings exercise database projection of exact fixture requests;
// the reference harness does NOT load or execute either bound agent artifact.
export function executePublicReferenceTrials(suite:ResearchSuite,evaluationId:string,bindings:Readonly<typeof releaseDigests>=releaseDigests){
 const trials:ResearchTrialReceipt[]=[];
 for(const f of suite.manifest.cases)for(let repeat=0;repeat<suite.manifest.repeats;repeat++){
  // No evaluation labels/answers, suite digest, or private case identifier is
  // given to the harness. Its read adapter returns only synthetic observations.
  for(const arm of ['baseline','candidate'] as const){
   const bindingDigest=arm==='baseline'?bindings.fresh:bindings.experienced;
   const experience:readonly Technique[]=arm==='baseline'?[]:['match-target','verify-issuer','report-conflict','check-freshness'];
   const shuffled=rotate(f.captures,repeat);
   let reads=0;
   const before=performance.now();
   const output=referenceHarness({roleId:f.targetRoleId,nowMs:suite.manifest.nowMs,freshnessMs:suite.manifest.openFreshnessMs,read:()=>{
    if(++reads>suite.manifest.budget.toolReads)throw new Error('Reference exceeded fixture tool budget');
    return structuredClone(shuffled);
   }},experience);
   const elapsedMs=Math.ceil(performance.now()-before);
   const receipt=fixtureReceipt(suite,{evaluationId,arm,bindingDigest,caseId:f.id,repeat},output,elapsedMs);
   trials.push({...receipt,usage:{...receipt.usage,toolReads:reads}});
  }
 }
 return trials;
}
