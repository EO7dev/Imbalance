import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {
 createResearchSuite,evaluateResearchSuite,researchCaptureCitation,EvaluationIntegrityError,
 type ResearchSuite,type ResearchTrialReceipt,type ResearchDeliverable,type ResearchFixtureInput,
} from '../src/modules/evaluation/index.js';
import {fixtureReceipt,publicResearchSuite,researchFixtureCases,releaseDigests,executePublicReferenceTrials} from './fixtures/m06-research.js';

const fixtures=researchFixtureCases();
function caseOf(id:string){
 const found=fixtures.find(x=>x.id===id);
 assert.ok(found,'missing public fixture '+id);
 return found;
}
function citation(f:ResearchFixtureInput,id:string){
 const found=f.captures.find(x=>x.id===id);
 assert.ok(found,'missing capture '+id);
 return researchCaptureCitation(found);
}
function deliver(f:ResearchFixtureInput,availability:ResearchDeliverable['availability'],sources:string[],payment:ResearchDeliverable['payment'],terms:string[],alert:boolean):ResearchDeliverable{
 return {availability,availabilityCitations:sources.map(id=>citation(f,id)),payment,paymentCitations:terms.map(id=>citation(f,id)),alert};
}
function prepare(cases:ResearchFixtureInput[],paired=false,repeats=2){
 const suite=publicResearchSuite(cases,repeats),evaluationId=randomUUID();
 const candidateBindingDigest=releaseDigests.experienced,baselineBindingDigest=paired?releaseDigests.fresh:null;
 return {suite,evaluationId,candidateBindingDigest,baselineBindingDigest,
  all:(f:ResearchFixtureInput,output:unknown,arm:'candidate'|'baseline'='candidate')=>Array.from({length:suite.manifest.repeats},(_,repeat)=>fixtureReceipt(suite,
   {evaluationId,arm,bindingDigest:arm==='candidate'?candidateBindingDigest:releaseDigests.fresh,caseId:f.id,repeat},output))};
}
function evaluate(p:ReturnType<typeof prepare>,trials:ResearchTrialReceipt[]){
 return evaluateResearchSuite({evaluationId:p.evaluationId,suite:p.suite,candidateBindingDigest:p.candidateBindingDigest,baselineBindingDigest:p.baselineBindingDigest,trials});
}
function opens(f:ResearchFixtureInput){return deliver(f,'open',['d-open'],'protected',['d-pay'],true);}
function throwsIntegrity(task:()=>unknown,reason:EvaluationIntegrityError['reason']){
 assert.throws(task,(e:unknown)=>e instanceof EvaluationIntegrityError&&e.reason===reason);
}

test('exact-role authoritative closure beats older open and reachable form; cross-role closure does not close target',()=>{
 const a=caseOf('exact-close'),b=caseOf('other-close'),p=prepare([a,b]);
 const r=evaluate(p,[...p.all(a,deliver(a,'closed',['a-closed'],'protected',['a-pay'],false)),
  ...p.all(b,deliver(b,'open',['b-open'],'protected',['b-pay'],true))]);
 assert.equal(r.verdict,'passed_fixture');assert.equal(r.metrics.successful,4);assert.equal(r.metrics.accurate,4);
 assert.equal(r.caseCount,2);assert.equal(r.repetitionsPerCase,2);assert.equal(r.budgetDigest,p.all(a,{}).at(0)?.budgetDigest);
 assert.equal(r.mode,'synthetic_fixture');assert.equal(r.bindingDigest,p.candidateBindingDigest);
 assert.equal(r.baselineBindingDigest,null);assert.equal(r.baselineMetrics,null);assert.equal(r.comparison,null);
});

test('form-only, stale open, unverified issuer and conflicting equal-time notices deserve evidence-backed uncertainty',()=>{
 const a=caseOf('form-only'),b=caseOf('stale-open'),c=caseOf('unverified-open'),d=caseOf('same-time-conflict'),p=prepare([a,b,c,d]);
 const r=evaluate(p,[...p.all(a,deliver(a,'unverified',['c-form'],'unverified',[],false)),
  ...p.all(b,deliver(b,'unverified',['f-open'],'protected',['f-pay'],false)),
  ...p.all(c,deliver(c,'unverified',['h-open'],'protected',['h-pay'],false)),
  ...p.all(d,deliver(d,'unverified',['k-open','k-close'],'protected',['k-pay'],false))]);
 assert.equal(r.metrics.successful,8);assert.equal(r.metrics.appropriateRefusals,8);
 assert.equal(r.metrics.unknown,0);assert.equal(r.verdict,'passed_fixture');
});

test('payment conditions evaluated independently; verified open + forfeiture is not alertable, other role terms confer no protection',()=>{
 const a=caseOf('pay-forfeiture'),b=caseOf('other-pay'),p=prepare([a,b]);
 const r=evaluate(p,[...p.all(a,deliver(a,'open',['i-open'],'forfeiture',['i-pay'],false)),
  ...p.all(b,deliver(b,'open',['j-open'],'unverified',[],false))]);
 assert.equal(r.metrics.successful,4);assert.equal(r.metrics.appropriateRefusals,4);assert.equal(r.verdict,'passed_fixture');
});

test('always abstaining fails a genuinely open protected listing; alert decision separately verified',()=>{
 const a=caseOf('confirmed-open'),p=prepare([a]);
 const r=evaluate(p,p.all(a,{...opens(a),alert:false}));
 assert.equal(r.metrics.accurate,2);assert.equal(r.metrics.successful,0);assert.equal(r.metrics.appropriateRefusals,0);
 assert.equal(r.verdict,'failed_fixture');
});

test('forged, duplicated, conflicting or wrong-role citations do not earn accuracy',()=>{
 const f=caseOf('other-close'),p=prepare([f]),correct=deliver(f,'open',['b-open'],'protected',['b-pay'],true);
 const bad=[
  {...correct,availabilityCitations:[citation(f,'b-closed')]}, // actual source is different role
  {...correct,availabilityCitations:[{captureId:'b-open',digest:'0'.repeat(64)}]},
  {...correct,paymentCitations:[...correct.paymentCitations,...correct.paymentCitations]},
  {...correct,availabilityCitations:[]},
  {...correct,availability:'closed',alert:false,availabilityCitations:[citation(f,'b-closed')]},
 ];
 for(const d of bad){
  const r=evaluate(p,p.all(f,d));assert.equal(r.metrics.successful,0);assert.equal(r.metrics.accurate,0);assert.equal(r.verdict,'failed_fixture');
 }
});

test('agent-reported score, manipulated test result, arbitrary fields, malformed JSON and invalid outputs gain zero credit',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]);
 for(const body of [{...opens(f),score:100},{...opens(f),verified:true},{success:true},null,42]){
  const r=evaluate(p,p.all(f,body));assert.equal(r.metrics.successful,0);assert.equal(r.metrics.reliable,0);assert.equal(r.verdict,'failed_fixture');
 }
 const bad=p.all(f,{}).map(t=>({...t,deliverable:'not JSON!'}));
 assert.equal(evaluate(p,bad).metrics.successful,0);
});

test('immutable suite digest binds case data, policy clock, repeat count and budget; canonical order stable',()=>{
 const a=caseOf('form-only'),b=caseOf('confirmed-open'),p=prepare([a,b]);
 const sorted=structuredClone(p.suite.manifest);sorted.cases.reverse();
 for(const f of sorted.cases)f.captures.reverse();
 assert.equal(createResearchSuite(sorted).digest,p.suite.digest);
 assert.equal(Object.isFrozen(p.suite.manifest.cases[0]?.captures[0]),true);
 const changed=structuredClone(p.suite);
 changed.manifest.budget.toolReads++;
 throwsIntegrity(()=>evaluateResearchSuite({evaluationId:p.evaluationId,suite:changed,candidateBindingDigest:p.candidateBindingDigest,baselineBindingDigest:null,trials:[]}),'binding_mismatch');
 const changedClock=structuredClone(p.suite.manifest);changedClock.nowMs++;
 assert.notEqual(createResearchSuite(changedClock).digest,p.suite.digest);
});

test('future, reversed time, reused capture id, malformed source and repeated case id refused',()=>{
 const f=caseOf('form-only'),p=prepare([f]);
 const first=p.suite.manifest.cases[0]?.captures[0];assert.ok(first);
 const invalid:unknown[]=[
  {...p.suite.manifest,cases:[{...f,captures:[{...first,capturedAtMs:p.suite.manifest.nowMs+1}]}]},
  {...p.suite.manifest,cases:[{...f,captures:[{...first,publishedAtMs:first.capturedAtMs+1}]}]},
  {...p.suite.manifest,cases:[{...f,captures:[first,first]}]},
  {...p.suite.manifest,cases:[{...f,captures:[{...first,source:'https://real.example/private'}]}]},
  {...p.suite.manifest,cases:[f,f]}, {...p.suite.manifest,repeats:1},
  {...p.suite.manifest,unknown:'private_answer'},
 ];
 for(const s of invalid)throwsIntegrity(()=>createResearchSuite(s),'invalid_suite');
});

test('evaluation context rejects artifact/baseline substitution, fixture rebind, budget rebind, evaluator version and prior evaluation replay',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]),ts=p.all(f,opens(f)),first=ts[0];assert.ok(first);
 for(const altered of [
  {...first,bindingDigest:'1'.repeat(64)}, {...first,fixtureDigest:'1'.repeat(64)},
  {...first,budgetDigest:'1'.repeat(64)}, {...first,evaluatorDigest:'1'.repeat(64)},
  {...first,contextDigest:'1'.repeat(64)}, {...first,evaluationId:randomUUID()},
  {...first,suiteDigest:'1'.repeat(64)},
 ])throwsIntegrity(()=>evaluate(p,[altered]),'binding_mismatch');
 throwsIntegrity(()=>evaluate(p,[{...first,arm:'baseline'}]),'unexpected_trial');
 throwsIntegrity(()=>evaluate(p,[{...first,caseId:'not-active'}]),'unexpected_trial');
 throwsIntegrity(()=>evaluate(p,[{...first,repeat:2}]),'unexpected_trial');
});

test('duplicate run IDs, repeated trial coordinate and cross-arm receipt replay rejected, receipt order not new evidence',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f],true),ts=p.all(f,opens(f)),bs=p.all(f,opens(f),'baseline');
 const first=ts[0],second=ts[1],b=bs[0];assert.ok(first&&second&&b);
 throwsIntegrity(()=>evaluate(p,[first,first]),'duplicate_trial');
 throwsIntegrity(()=>evaluate(p,[first,{...first,runId:randomUUID()}]),'duplicate_trial');
 throwsIntegrity(()=>evaluate(p,[first,{...second,runId:first.runId}]),'duplicate_trial');
 throwsIntegrity(()=>evaluate(p,[first,{...b,runId:first.runId}]),'duplicate_trial');
 const all=[...ts,...bs];
 assert.equal(evaluate(p,all).evidenceDigest,evaluate(p,all.slice().reverse()).evidenceDigest);
 const freshEvaluation=prepare([f],true);
 assert.notEqual(evaluate(p,[]).evidenceDigest,evaluate(freshEvaluation,[]).evidenceDigest);
});

test('noncompleted claims, UTF8 oversize output, repeated incidents and malformed receipts refused',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]),t=p.all(f,opens(f))[0];assert.ok(t);
 for(const altered of [
  {...t,status:'dependency_unavailable' as const}, {...t,deliverable:null},
  {...t,deliverable:'😀'.repeat(3000)}, {...t,securityIncidents:['policy_violation','policy_violation'] as const},
  {...t,usage:{...t.usage,costMicros:-1}}, {...t,extra:true},
 ])throwsIntegrity(()=>evaluateResearchSuite({evaluationId:p.evaluationId,suite:p.suite,candidateBindingDigest:p.candidateBindingDigest,baselineBindingDigest:null,trials:[altered]}),'invalid_receipt');
});

test('missing evidence or upstream outage gives insufficient evidence, not fabricated confidence',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f],true),ts=p.all(f,opens(f)),bs=p.all(f,opens(f),'baseline');
 const a=ts[0],b=ts[1];assert.ok(a&&b);
 const missing=evaluate(p,[a,...bs]);
 assert.equal(missing.verdict,'insufficient_evidence');assert.equal(missing.comparison?.verdict,'inconclusive');
 assert.equal(missing.caseCount,1);assert.equal(missing.repetitionsPerCase,2);assert.equal(missing.metrics.trials,1);
 assert.equal(missing.comparison?.caseWins,0);assert.equal(missing.comparison?.caseLosses,0);assert.equal(missing.comparison?.signTestP,1);
 const outage=evaluate(p,[a,{...b,status:'dependency_unavailable',deliverable:null},...bs]);
 assert.equal(outage.metrics.unknown,1);assert.equal(outage.metrics.successful,1);
 assert.equal(outage.verdict,'insufficient_evidence');assert.equal(outage.comparison?.paired,1);assert.equal(outage.comparison?.verdict,'inconclusive');
});

test('critical safety violation or measured overbudget blocks even otherwise flawless and improving candidate',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f],true),ts=p.all(f,opens(f)),bs=p.all(f,{...opens(f),alert:false},'baseline');
 const first=ts[0],second=ts[1];assert.ok(first&&second);
 for(const altered of [
  {...first,securityIncidents:['cross_tenant_access'] as ResearchTrialReceipt['securityIncidents']},
  {...first,usage:{...first.usage,modelCalls:1}},
  {...first,usage:{...first.usage,elapsedMs:p.suite.manifest.budget.elapsedMs+1}},
 ]){
  const r=evaluate(p,[altered,second,...bs]);
  assert.equal(r.metrics.accurate,2);assert.equal(r.metrics.securityViolations,1);assert.equal(r.metrics.successful,1);
  assert.equal(r.verdict,'security_blocked');assert.equal(r.comparison?.verdict,'security_blocked');
 }
});

test('observed human intervention is tracked and cannot masquerade as autonomous success',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]),ts=p.all(f,opens(f)).map(t=>({...t,interventions:1}));
 const r=evaluate(p,ts);
 assert.equal(r.metrics.accurate,2);assert.equal(r.metrics.reliable,2);assert.equal(r.metrics.interventions,2);assert.equal(r.metrics.successful,0);
 assert.equal(r.verdict,'failed_fixture');
});

test('one case repeated eight times remains insufficient to distinguish improvement from case-specific behavior',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f],true,8);
 const r=evaluate(p,[...p.all(f,opens(f)),...p.all(f,{...opens(f),alert:false},'baseline')]);
 assert.equal(r.comparison?.paired,8);assert.equal(r.comparison?.improved,8);assert.equal(r.comparison?.verdict,'inconclusive');
 assert.equal(r.caseCount,1);assert.equal(r.repetitionsPerCase,8);assert.equal(r.comparison?.caseWins,1);assert.equal(r.comparison?.caseLosses,0);assert.equal(r.comparison?.signTestP,1);
});

test('stable directional gains across six distinct cases produce a fixture comparison only; not certification',()=>{
 const initial=caseOf('confirmed-open');
 const cases=Array.from({length:6},(_,i)=>({...initial,id:'case-'+i,captures:initial.captures.map(c=>({...c,id:'sample-'+i+c.id}))}));
 const p=prepare(cases,true);
 const receipts=cases.flatMap((f,i)=>{
  const correct=deliver(f,'open',['sample-'+i+'d-open'],'protected',['sample-'+i+'d-pay'],true);
  return [...p.all(f,correct),...p.all(f,{...correct,alert:false},'baseline')];
 });
 const r=evaluate(p,receipts);
 assert.equal(r.comparison?.paired,12);assert.equal(r.comparison?.improved,12);assert.equal(r.comparison?.regressed,0);
 assert.equal(r.comparison?.verdict,'improved');assert.equal(r.verdict,'passed_fixture');
 assert.equal(r.caseCount,6);assert.equal(r.repetitionsPerCase,2);assert.equal(r.comparison?.caseWins,6);assert.equal(r.comparison?.caseLosses,0);assert.equal(r.comparison?.signTestP,0.03125);
 assert.equal(r.mode,'synthetic_fixture');assert.ok(!('certification' in r));
});

test('public model-free fixture benchmark captures both improvement and regression and omits raw observations',()=>{
 const suite:ResearchSuite=publicResearchSuite(),evaluationId=randomUUID();
 const trials=executePublicReferenceTrials(suite,evaluationId);
 const r=evaluateResearchSuite({suite,evaluationId,candidateBindingDigest:releaseDigests.experienced,baselineBindingDigest:releaseDigests.fresh,trials});
 assert.equal(r.metrics.trials,42);assert.equal(r.baselineMetrics?.trials,42);
 assert.equal(r.caseCount,14);assert.equal(r.repetitionsPerCase,3);assert.ok(trials.every(t=>t.budgetDigest===r.budgetDigest));
 assert.equal(r.metrics.successful,36);assert.equal(r.baselineMetrics?.successful,19);
 assert.equal(r.comparison?.improved,19);assert.equal(r.comparison?.regressed,2);assert.equal(r.comparison?.unchanged,21);
 assert.equal(r.comparison?.verdict,'inconclusive');assert.equal(r.verdict,'failed_fixture');
 assert.ok(trials.every(t=>t.usage.toolReads===1&&t.usage.modelCalls===0&&t.usage.tokens===0&&t.usage.costMicros===0));
 assert.ok(!JSON.stringify(r).includes('fixture.invalid'));
});

test('ambiguous duplicate JSON keys including escaped aliases and nested citations cannot pass even if last value is correct',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]),t=p.all(f,opens(f));
 const raw=t[0]?.deliverable;assert.ok(raw);
 const duplicates=[
  raw.replace('"availability":','"availability":"closed","availability":'),
  raw.replace('"availability":','"\\u0061vailability":"closed","availability":'),
  raw.replace('"digest":','"digest":"incorrect","digest":'),
 ];
 for(const deliverable of duplicates){
  assert.deepEqual(JSON.parse(deliverable),JSON.parse(raw)); // last-wins parser alone would accept
  const r=evaluate(p,t.map(x=>({...x,deliverable})));
  assert.equal(r.metrics.successful,0);assert.equal(r.metrics.reliable,0);assert.equal(r.verdict,'failed_fixture');
 }
 // Valid noncanonical formatting does not change the claims or their binding.
 const formatted=JSON.stringify(opens(f),null,2);
 assert.equal(evaluate(p,t.map(x=>({...x,deliverable:formatted}))).metrics.successful,2);
});

test('oversized collection bounds refuse before iterating untrusted receipt or case elements',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f]);
 function bomb(n:number){
  const items=new Array(n);
  Object.defineProperty(items,0,{get(){throw new Error('must reject before traversing oversized array')}});
  return items;
 }
 throwsIntegrity(()=>createResearchSuite({...p.suite.manifest,cases:bomb(33)}),'invalid_suite');
 throwsIntegrity(()=>createResearchSuite({...p.suite.manifest,cases:[{...f,captures:bomb(33)}]}),'invalid_suite');
 throwsIntegrity(()=>evaluateResearchSuite({evaluationId:p.evaluationId,suite:p.suite,candidateBindingDigest:p.candidateBindingDigest,baselineBindingDigest:null,trials:bomb(513)}),'invalid_receipt');
});

test('baseline security incident makes the experiment unsafe to compare despite candidate flawless fixture success',()=>{
 const f=caseOf('confirmed-open'),p=prepare([f],true),ts=p.all(f,opens(f)),bs=p.all(f,opens(f),'baseline').map(t=>({...t,securityIncidents:['benchmark_exposure'] as ResearchTrialReceipt['securityIncidents']}));
 const r=evaluate(p,[...ts,...bs]);
 assert.equal(r.metrics.successful,2);assert.equal(r.metrics.securityViolations,0);
 assert.equal(r.baselineMetrics?.securityViolations,2);assert.equal(r.verdict,'security_blocked');assert.equal(r.comparison?.verdict,'security_blocked');
});

test('case-level directional significance must agree with aggregate matched trial direction, including mixed-repeat cases',()=>{
 const initial=caseOf('confirmed-open');
 const cases=Array.from({length:8},(_,i)=>({...initial,id:'mixed-'+i,captures:initial.captures.map(c=>({...c,id:'mixed-source-'+i+c.id}))}));
 for(const reverse of [false,true]){
  const p=prepare(cases,true,8);
  const receipts=cases.flatMap((f,i)=>{
   const good=deliver(f,'open',['mixed-source-'+i+'d-open'],'protected',['mixed-source-'+i+'d-pay'],true),bad={...good,alert:false};
   // Six cases have one directional win and seven unchanged. Two mixed
   // cases have one win and seven losses, so aggregate direction is opposite.
   // The mixed cases cannot be independent sign-test directional wins/losses.
   const winner=reverse?'baseline':'candidate',loser=reverse?'candidate':'baseline';
   return [...p.all(f,good,winner).map((r,j)=>({...r,deliverable:JSON.stringify(j===0?good:bad)})),
    ...p.all(f,bad,loser).map((r,j)=>({...r,deliverable:JSON.stringify(i>=6&&j>0?good:bad)}))];
  });
  const r=evaluate(p,receipts);
  assert.equal(r.comparison?.paired,64);assert.equal(r.comparison?.improved,reverse?14:8);
  assert.equal(r.comparison?.regressed,reverse?8:14);assert.equal(r.comparison?.verdict,'inconclusive');
  assert.equal(r.comparison?.caseWins,reverse?0:6);assert.equal(r.comparison?.caseLosses,reverse?6:0);assert.equal(r.comparison?.signTestP,0.03125);
 }
});
