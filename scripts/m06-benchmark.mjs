// Public synthetic equal-condition reference benchmark. No live model,
// untrusted executable, sandbox, private holdout or certificate is involved.
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {evaluateResearchSuite} from '../backend/src/modules/evaluation/index.ts';
import {publicResearchSuite,executePublicReferenceTrials,releaseDigests} from '../backend/tests/fixtures/m06-research.ts';
const suite=publicResearchSuite(),evaluationId=randomUUID();
const trials=executePublicReferenceTrials(suite,evaluationId);
const report=evaluateResearchSuite({evaluationId,suite,candidateBindingDigest:releaseDigests.experienced,baselineBindingDigest:releaseDigests.fresh,trials});
assert.equal(report.caseCount,suite.manifest.cases.length);
assert.equal(report.repetitionsPerCase,suite.manifest.repeats);
assert.equal(report.metrics.trials,report.caseCount*report.repetitionsPerCase);
assert.ok(trials.every(t=>t.budgetDigest===report.budgetDigest));
assert.ok(report.comparison.caseWins+report.comparison.caseLosses<=report.caseCount);
assert.equal(report.baselineMetrics.trials,report.metrics.trials);
assert.equal(report.comparison.paired,report.metrics.trials);
assert.equal(report.metrics.securityViolations,0);
assert.equal(report.baselineMetrics.securityViolations,0);
assert.ok(trials.every(t=>t.usage.toolReads===1&&t.usage.modelCalls===0&&t.usage.tokens===0&&t.usage.costMicros===0));
console.log(JSON.stringify({method:'public synthetic model-free reference harness; independently scored; NOT private held-out/live-model evidence or certification',
 caseCount:suite.manifest.cases.length,repetitionsPerCase:suite.manifest.repeats,budget:suite.manifest.budget,observedToolReads:trials.reduce((n,t)=>n+t.usage.toolReads,0),liveProviderCalls:0,report},null,2));
