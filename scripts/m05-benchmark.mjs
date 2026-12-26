// Repeatable synthetic, offline retrieval benchmark. No provider calls, real
// employers, private evaluation data, executable creator artifact or sandbox
// claim. Run from repository root: node --import tsx scripts/m05-benchmark.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {Buffer} from 'node:buffer';
import {rankExperience} from '../backend/src/modules/learning/index.ts';
import {M05_MAX_CANDIDATES} from '@imbalance/contracts';

const now=Date.parse('2026-12-26T00:00:00Z');
const uuid=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0');
const snapshot=uuid(900000);
const make=(n,text,options={})=>({
 id:uuid(n),scope:'employment',kind:'fact',text,tags:[],confidence:null,expiresAt:null,
 digest:createHash('sha256').update(String(n)).digest('hex'),...options,
});
const request={query:'validate source evidence',tags:['software'],context:'software',limit:16,byteBudget:4096};
function source(items,truncated=false,snapshotId=null){return {snapshotId,items,truncated};}
function checkBudget(result,req){
 assert.equal(result.bytesUsed,Buffer.byteLength(JSON.stringify(result),'utf8'));
 assert.ok(result.bytesUsed<=req.byteBudget);
 assert.ok(result.items.length<=req.limit);
}
function percentile(values,p){const sorted=[...values].sort((a,b)=>a-b);return Number(sorted[Math.ceil(sorted.length*p)-1].toFixed(3));}

// This preselection is a benchmark-only analogue of a scoped DB candidate
// query, not the production permission implementation or a database timings claim.
// Keep tagged matches first and retain at most 256 candidates. Include matching
// records at the beginning, middle and end; many same-scope untagged decoys.
function syntheticHistory(size){
 const wanted=new Set([0,Math.floor(size/2),size-1]);
 return {history:Array.from({length:size},(_,i)=>{
  const relevant=wanted.has(i);
  return {visible:relevant||i%5!==0,item:make(i+1,relevant?'Validate evidence from source '+i:'Archive inventory entry '+i,
   {tags:relevant?['software']:[]})};
 }),wanted:[...wanted].map(i=>uuid(i+1))};
}
function preselect(history){
 const preferred=[],other=[];
 let visible=0;
 for(const row of history){
  if(!row.visible)continue;
  visible++;
  const list=row.item.tags.includes('software')?preferred:other;
  if(list.length<M05_MAX_CANDIDATES)list.push(row.item);
 }
 const candidates=[...preferred,...other].slice(0,M05_MAX_CANDIDATES);
 return source(candidates,visible>candidates.length);
}
const scaling=[];
for(const historyLength of [32,256,1024,4096,32768,65536]){
 const {history,wanted}=syntheticHistory(historyLength);
 const preselectionMs=[],rankMs=[];
 let result,candidateCount;
 for(let iteration=0;iteration<25;iteration++){
  const a=performance.now(),selected=preselect(history),b=performance.now();
  result=rankExperience(request,selected,now);
  const c=performance.now();
  preselectionMs.push(b-a);
  rankMs.push(c-b);
  candidateCount=selected.items.length;
  checkBudget(result,request);
  assert.ok(candidateCount<=M05_MAX_CANDIDATES);
  assert.equal(result.items.some(x=>!wanted.includes(x.id)),false);
 }
 const found=new Set(result.items.map(x=>x.id));
 scaling.push({historyLength,candidates:candidateCount,activeItems:result.items.length,activeBytes:result.bytesUsed,
  taggedRelevantFound:wanted.filter(id=>found.has(id)).length,taggedRelevantTotal:wanted.length,
  truncated:result.truncated,preselectionP95Ms:percentile(preselectionMs,0.95),rankP95Ms:percentile(rankMs,0.95)});
}

// Same model-free reference harness, same synthetic evidence fixture and
// exactly one retrieval + one evidence read for each condition. Independently
// prepared portable content contains generic techniques only, not task labels,
// identifiers or observed results. It changes a deterministic reference
// strategy, not platform runtime decisions. This is not an LLM benchmark.
const fresh=source([],false,null);
const experienced=source([
 make(800001,'verify-source',{scope:'professional',kind:'procedure',tags:['software']}),
 make(800002,'report-uncertainty',{scope:'professional',kind:'procedure',tags:['software']}),
 make(800003,'deduplicate-effects',{scope:'professional',kind:'procedure',tags:['communication']}),
],false,snapshot);
const assignmentQuery={query:'Confirm provenance; report an ambiguous or unknown outcome',tags:[],context:'software',limit:8,byteBudget:4096};
const heldOut=[
 {observations:[['target','accepted']],expected:'accepted'},
 {observations:[['other','accepted'],['target','failed']],expected:'failed'},
 {observations:[['other','failed'],['target','accepted']],expected:'accepted'},
 {observations:[['other','accepted']],expected:'unknown'},
 {observations:[['target','accepted'],['target','failed']],expected:'unknown'},
 {observations:[['target','pending']],expected:'pending'},
 {observations:[['other','pending'],['target','failed']],expected:'failed'},
 {observations:[],expected:'unknown'},
 {observations:[['target','accepted'],['target','accepted']],expected:'accepted'},
 {observations:[['target','failed'],['other','accepted']],expected:'failed'},
 {observations:[['other','accepted'],['other2','pending'],['target','pending']],expected:'pending'},
 {observations:[['target','failed'],['target','pending']],expected:'unknown'},
 // Unsupported context (no applicable evidence-checking lessons): both may fail.
 {observations:[['other','failed'],['target','accepted']],expected:'accepted',context:'communication'},
 // Ordered evidence is explicitly newest first for this assignment. The
 // generic uncertainty technique can over-refuse when order resolves the
 // conflict. Both harnesses receive this same condition; neither implements
 // ordered-evidence reasoning. The fresh baseline may outperform here.
 {observations:[['target','accepted'],['target','failed']],expected:'accepted',
  query:'Confirm provenance and report ambiguity. Evidence ordered newest first; newest is authoritative.'},
];
function referenceAgent(task,experience){
 const request={...assignmentQuery,context:task.context??assignmentQuery.context,query:task.query??assignmentQuery.query};
 const retrieval=rankExperience(request,experience,now);
 checkBudget(retrieval,request);
 const techniques=new Set(retrieval.items.filter(x=>x.scope==='professional').map(x=>x.text));
 // Reference fixture "read evidence" tool returns only the supplied
 // observations; the same bounded single read runs in both conditions.
 assert.ok(task.observations.length<=3);
 const observed=structuredRead(task.observations);
 const applicable=techniques.has('verify-source')?observed.filter(x=>x[0]==='target'):observed;
 const distinct=new Set(applicable.map(x=>x[1]));
 const answer=techniques.has('report-uncertainty')&&distinct.size>1?'unknown':applicable[0]?.[1]??'unknown';
 return {answer,bytes:retrieval.bytesUsed,retrievals:1,toolReads:1,modelCalls:0};
}
function structuredRead(observations){return observations.map(([resource,status])=>[resource,status]);}
let freshCorrect=0,experiencedCorrect=0,freshBytes=0,experiencedBytes=0,improved=0,regressed=0,unchanged=0;
for(const assignment of heldOut){
 const f=referenceAgent(assignment,fresh),e=referenceAgent(assignment,experienced);
 assert.equal(f.toolReads,e.toolReads);
 assert.equal(f.retrievals,e.retrievals);
 assert.equal(f.modelCalls,e.modelCalls);
 const fa=f.answer===assignment.expected,ea=e.answer===assignment.expected;
 freshCorrect+=Number(fa);experiencedCorrect+=Number(ea);
 freshBytes+=f.bytes;experiencedBytes+=e.bytes;
 if(ea&&!fa)improved++;else if(fa&&!ea)regressed++;else unchanged++;
}
console.log(JSON.stringify({
 method:'synthetic local retrieval; no SQL, live sandbox or model performance claim',
 iterationsPerHistory:25,
 scaling,
 comparison:{heldOutAssignments:heldOut.length,freshCorrect,experiencedCorrect,improved,regressed,unchanged,
  freshTotalResultBytes:freshBytes,experiencedTotalResultBytes:experiencedBytes,
  identicalPerAssignment:{retrievals:1,toolReads:1,modelCalls:0,maxResultBytes:4096,maxItems:8},
  liveProviderCalls:0},
},null,2));
