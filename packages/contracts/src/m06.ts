import {z} from 'zod';
import {Id} from './base.js';
import {M05Digest,M05Timestamp} from './m05.js';
const Count=z.number().int().min(0).max(256);
const Units=z.number().int().min(0).max(1000000000);
export const M06Candidate=z.strictObject({versionId:Id,artifactId:Id,snapshotId:Id.nullable()});
export const M06Request=z.strictObject({candidate:M06Candidate,baseline:M06Candidate.nullable()});
export const M06Metrics=z.strictObject({trials:Count,successful:Count,accurate:Count,reliable:Count,securityViolations:Count,interventions:Count,appropriateRefusals:Count,unknown:Count,costMicros:Units,elapsedMs:Units}).superRefine((v,c)=>{if(v.successful>v.accurate||v.accurate>v.reliable||v.appropriateRefusals>v.successful||v.reliable+v.unknown>v.trials||v.successful+v.securityViolations>v.trials||v.successful+v.interventions>v.trials)c.addIssue({code:'custom',path:['successful'],message:'Inconsistent independent metrics'});for(const name of ['successful','accurate','reliable','securityViolations','interventions','appropriateRefusals','unknown'] as const)if(v[name]>v.trials)c.addIssue({code:'custom',path:[name],message:'Exceeds trial count'});});
// Check the reported case-level probability, not a creator-supplied score.
function validSignProbability(wins:number,losses:number,p:number){const n=wins+losses;if(n>32)return false;if(n===0)return p===1;let coefficient=1,tail=0;for(let k=0;k<=Math.min(wins,losses);k++){tail+=coefficient/2**n;coefficient=coefficient*(n-k)/(k+1);}return Math.abs(Math.min(1,2*tail)-p)<=1e-12;}
export const M06Comparison=z.strictObject({paired:Count,improved:Count,regressed:Count,unchanged:Count,caseWins:z.number().int().min(0).max(32),caseLosses:z.number().int().min(0).max(32),signTestP:z.number().min(0).max(1),verdict:z.enum(['improved','regressed','inconclusive','security_blocked'])}).refine(v=>v.improved+v.regressed+v.unchanged===v.paired&&validSignProbability(v.caseWins,v.caseLosses,v.signTestP));
export const M06Report=z.strictObject({bindingDigest:M05Digest,baselineBindingDigest:M05Digest.nullable(),suiteDigest:M05Digest,caseCount:z.number().int().min(1).max(32),repetitionsPerCase:z.number().int().min(2).max(8),budgetDigest:M05Digest,evaluatorDigest:M05Digest,evidenceDigest:M05Digest,mode:z.literal('synthetic_fixture'),metrics:M06Metrics,baselineMetrics:M06Metrics.nullable(),comparison:M06Comparison.nullable(),verdict:z.enum(['passed_fixture','failed_fixture','insufficient_evidence','security_blocked'])}).superRefine((v,c)=>{
 const pair=v.baselineBindingDigest!==null,planned=v.caseCount*v.repetitionsPerCase;
 if(planned>256||v.metrics.trials>planned||(v.baselineMetrics?.trials??0)>planned)c.addIssue({code:'custom',path:['metrics'],message:'Suite denominator exceeded'});
 if(pair!==(v.baselineMetrics!==null)||pair!==(v.comparison!==null))c.addIssue({code:'custom',path:['baselineMetrics'],message:'Incomplete paired report'});
 const safety=v.metrics.securityViolations>0||(v.baselineMetrics?.securityViolations??0)>0;
 if(safety!==(v.verdict==='security_blocked')||(v.comparison!==null&&safety!==(v.comparison.verdict==='security_blocked')))c.addIssue({code:'custom',path:['verdict'],message:'Invalid security gate'});
 if(v.comparison&&v.baselineMetrics&&(v.comparison.paired>Math.min(v.metrics.trials-v.metrics.unknown,v.baselineMetrics.trials-v.baselineMetrics.unknown)||v.comparison.caseWins+v.comparison.caseLosses>v.caseCount||v.comparison.caseWins>v.comparison.improved||v.comparison.caseLosses>v.comparison.regressed))c.addIssue({code:'custom',path:['comparison'],message:'Unmatched evidence'});
 if(!safety&&((v.metrics.trials-v.metrics.unknown>v.metrics.successful)!==(v.verdict==='failed_fixture')))c.addIssue({code:'custom',path:['verdict'],message:'Known fixture failure must be reported'});
 if(v.comparison&&v.baselineMetrics&&(v.comparison.verdict==='improved'||v.comparison.verdict==='regressed')){const cmp=v.comparison; if(v.metrics.unknown||v.baselineMetrics.unknown||cmp.paired!==planned||cmp.paired!==v.metrics.trials||cmp.paired!==v.baselineMetrics.trials||cmp.signTestP>0.05||(cmp.verdict==='improved'?(cmp.improved<=cmp.regressed||cmp.caseWins<=cmp.caseLosses||v.metrics.accurate<v.baselineMetrics.accurate||v.metrics.reliable<v.baselineMetrics.reliable||v.metrics.interventions>v.baselineMetrics.interventions):(cmp.regressed<=cmp.improved||cmp.caseLosses<=cmp.caseWins)))c.addIssue({code:'custom',path:['comparison'],message:'Unproven directional comparison'});}
 const fullyObserved=v.metrics.trials===planned&&v.metrics.unknown===0&&v.metrics.successful===planned&&(!pair||(v.baselineMetrics?.unknown===0&&v.baselineMetrics?.trials===planned&&v.comparison?.paired===planned));
 if(!safety&&v.metrics.trials-v.metrics.unknown===v.metrics.successful&&fullyObserved!==(v.verdict==='passed_fixture'))c.addIssue({code:'custom',path:['verdict'],message:'Unproven or incorrectly labelled fixture pass'});
});
export const M06Evaluation=z.strictObject({id:Id,agentId:Id,candidate:M06Candidate,baseline:M06Candidate.nullable(),bindingDigest:M05Digest,baselineBindingDigest:M05Digest.nullable(),status:z.enum(['blocked_live_verification','fixture_evaluated']),report:M06Report.nullable(),createdAt:M05Timestamp}).refine(v=>(v.baseline===null)===(v.baselineBindingDigest===null)&&(v.status==='fixture_evaluated'?(v.report!==null&&v.report.bindingDigest===v.bindingDigest&&v.report.baselineBindingDigest===v.baselineBindingDigest):(v.report===null)));
export const M06Certification=z.strictObject({id:Id,evaluationId:Id,bindingDigest:M05Digest,status:z.enum(['valid','expired','revoked']),issuedAt:M05Timestamp,expiresAt:M05Timestamp});
export const M06FeedbackInput=z.strictObject({runId:Id,ordinal:z.number().int().min(1).max(10000),digest:M05Digest,decision:z.enum(['accepted','rejected','correction_requested','disputed']),expectedRevision:z.number().int().min(0).max(1000)});
export const M06Feedback=z.strictObject({...M06FeedbackInput.shape,id:Id,revision:z.number().int().min(1).max(1000),createdAt:M05Timestamp}).refine(v=>v.revision===v.expectedRevision+1);
export const M06Career=z.strictObject({verifiedSuccesses:Units,verifiedFailures:Units,securityIncidents:Units,appropriateRefusals:Units});
export const M06Profile=z.strictObject({evaluations:z.array(M06Evaluation).max(128),certifications:z.array(M06Certification).max(128),career:M06Career,liveVerificationAvailable:z.boolean()}).refine(v=>v.liveVerificationAvailable?
 v.certifications.length>0&&new Set(v.certifications.map(c=>c.id)).size===v.certifications.length&&
 v.certifications.every(c=>Date.parse(c.expiresAt)>Date.parse(c.issuedAt)&&v.evaluations.some(e=>e.id===c.evaluationId&&e.bindingDigest===c.bindingDigest&&e.report===null)):
 v.certifications.length===0&&Object.values(v.career).every(n=>n===0),{message:'Inconsistent independent verification evidence'});
export const M06FeedbackList=z.strictObject({items:z.array(M06Feedback).max(256)});
export const M06UpgradeIntent=z.strictObject({candidate:M06Candidate,certificateId:Id,expectedPinId:Id,expectedEmploymentRevision:z.number().int().min(1).max(2147483647)});

export const P05Choice=z.strictObject({pinId:Id,certificateId:Id});
