import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {M06Request,M06Metrics,M06Report,M06Evaluation,M06FeedbackInput,M06Profile,M06UpgradeIntent,M06Comparison} from '../dist/index.js';
const hash='a'.repeat(64),id=randomUUID(),candidate={versionId:randomUUID(),artifactId:randomUUID(),snapshotId:null};
const metrics={trials:4,successful:3,accurate:3,reliable:3,securityViolations:0,interventions:1,appropriateRefusals:1,unknown:1,costMicros:10,elapsedMs:20};
const report={bindingDigest:hash,baselineBindingDigest:null,suiteDigest:hash,caseCount:2,repetitionsPerCase:2,budgetDigest:hash,evaluatorDigest:hash,evidenceDigest:hash,mode:'synthetic_fixture',metrics,baselineMetrics:null,comparison:null,verdict:'insufficient_evidence'};
const item={id,agentId:randomUUID(),candidate,baseline:null,bindingDigest:hash,baselineBindingDigest:null,status:'blocked_live_verification',report:null,createdAt:'2026-12-26T15:00:00Z'};
test('M06 request is exact immutable candidate selection without caller-supplied verifier or scope',()=>{
 assert.equal(M06Request.safeParse({candidate,baseline:null}).success,true);
 for(const v of [{candidate,baseline:null,verified:true},{candidate:{...candidate,agentId:id},baseline:null},{candidate:{...candidate,artifactId:'agent.js'},baseline:null},{candidate:{...candidate,snapshotId:undefined},baseline:null}]) assert.equal(M06Request.safeParse(v).success,false);
});
test('M06 metrics, comparison counts, and synthetic-only report are bounded',()=>{
 assert.equal(M06Report.safeParse(report).success,true);
 for(const v of [{...metrics,trials:257},{...metrics,reliable:5},{...metrics,costMicros:Infinity},{...metrics,successful:1.1},{...metrics,rawEvidence:'private'}])assert.equal(M06Metrics.safeParse(v).success,false);
 assert.equal(M06Comparison.safeParse({paired:4,improved:2,regressed:1,unchanged:0,caseWins:1,caseLosses:0,signTestP:1,verdict:'improved'}).success,false);
 assert.equal(M06Report.safeParse({...report,mode:'live_verified'}).success,false);
 assert.equal(M06Comparison.safeParse({paired:2,improved:2,regressed:0,unchanged:0,caseWins:1,caseLosses:0,signTestP:0.01,verdict:'improved'}).success,false);
 assert.equal(M06Report.safeParse({...report,bindingDigest:'forged'}).success,false);
});
test('M06 insufficient evidence remains blocked, not certified',()=>{
 assert.equal(M06Evaluation.safeParse(item).success,true);
 assert.equal(M06Evaluation.safeParse({...item,status:'fixture_evaluated'}).success,false);
 assert.equal(M06Evaluation.safeParse({...item,report}).success,false);
 const profile={evaluations:[item],certifications:[],career:{verifiedSuccesses:0,verifiedFailures:0,securityIncidents:0,appropriateRefusals:0},liveVerificationAvailable:false};
 assert.equal(M06Profile.safeParse(profile).success,true);
 assert.equal(M06Profile.safeParse({...profile,liveVerificationAvailable:true}).success,false);
 assert.equal(M06Profile.safeParse({...profile,career:{...profile.career,verifiedSuccesses:1}}).success,false);
 assert.equal(M06Evaluation.safeParse({...item,status:'fixture_evaluated',report:{...report,bindingDigest:'b'.repeat(64)}}).success,false);
 assert.equal(M06Report.safeParse({...report,metrics:{...metrics,securityViolations:1}}).success,false);
 assert.equal(M06Report.safeParse({...report,caseCount:3,metrics:{...metrics,trials:4,successful:4,accurate:4,reliable:4,interventions:0,unknown:0},verdict:'passed_fixture'}).success,false);
 assert.equal(M06Report.safeParse({...report,metrics:{...metrics,successful:4,unknown:0}}).success,false);
});
test('M06 feedback and upgrade require exact evidence and revision, not self-awarded outcomes',()=>{
 const feedback={runId:id,ordinal:1,digest:hash,decision:'accepted',expectedRevision:0};
 assert.equal(M06FeedbackInput.safeParse(feedback).success,true);
 for(const v of [{...feedback,digest:'fake'},{...feedback,ordinal:0},{...feedback,decision:'verified_success'},{...feedback,expectedRevision:1001},{...feedback,actor:id}])assert.equal(M06FeedbackInput.safeParse(v).success,false);
 const upgrade={candidate,certificateId:id,expectedPinId:id,expectedEmploymentRevision:1};
 assert.equal(M06UpgradeIntent.safeParse(upgrade).success,true);assert.equal(M06UpgradeIntent.safeParse({...upgrade,expectedEmploymentRevision:0}).success,false);
});
