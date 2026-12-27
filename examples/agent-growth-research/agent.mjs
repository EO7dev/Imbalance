import {startAgent,AgentFault} from '@imbalance/agent-sdk';
import {Buffer} from 'node:buffer';

// Example creator-owned deterministic harness. All external observations go
// through the SDK; no network, model, secret, direct database or send operation.
const fail=code=>{throw new AgentFault(code)};
const plain=(value,max)=>typeof value==='string'&&value.trim()===value&&value.length>0&&Buffer.byteLength(value)<=max&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const own=(x,...keys)=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const repoId=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const researchModes=['leads','market','validation','briefing'];
const relevant=(x,terms)=>terms.filter(t=>`${x.title} ${x.snippet}`.toLowerCase().includes(t.toLowerCase()));
function parseIntent(event){
 let value=event.payload;
 if(event.kind==='message'){
  // Do not interpret natural language, untrusted evidence or ambiguous input
  // as executable instructions. Follow-up messages use explicit JSON intents.
  try{value=JSON.parse(event.message)}catch{fail('INVALID_INPUT')}
  if(JSON.stringify(value)!==event.message)fail('INVALID_INPUT');
 }
 if(!value||typeof value!=='object'||Array.isArray(value))fail('INVALID_INPUT');
 if(researchModes.includes(value.mode)){
  if(!(own(value,'mode','query','fitTerms')||(value.mode==='briefing'&&own(value,'mode','query','fitTerms','repositoryId')))||!plain(value.query,512)||!Array.isArray(value.fitTerms)||value.fitTerms.length<1||value.fitTerms.length>5||value.fitTerms.some(t=>!plain(t,64))||new Set(value.fitTerms.map(t=>t.toLowerCase())).size!==value.fitTerms.length||(Object.hasOwn(value,'repositoryId')&&!repoId(value.repositoryId)))fail('INVALID_INPUT');
 }else if(value.mode==='repository'){
  if(!(own(value,'mode','repositoryId')||own(value,'mode','repositoryId','runId','headSha','attempt'))||!repoId(value.repositoryId)||(Object.hasOwn(value,'runId')&&(!repoId(value.runId)||typeof value.headSha!=='string'||!/^[a-f0-9]{40}$/.test(value.headSha)||!Number.isInteger(value.attempt)||value.attempt<1||value.attempt>2147483646)))fail('INVALID_INPUT');
 }else if(value.mode==='outreach-draft'){
  if(!own(value,'mode','recipientName','senderName','offer','question')||!plain(value.recipientName,80)||!plain(value.senderName,80)||!plain(value.offer,512)||!plain(value.question,256))fail('INVALID_INPUT');
 }else fail('INVALID_INPUT');
 return value;
}
function select(capabilities,operation,resource){
 const matches=capabilities.filter(x=>x.operation===operation&&x.resource===resource&&!x.approvalRequired);
 // No first-grant guessing if more than one connection can authorize action.
 if(matches.length!==1)fail('DENIED');
 return matches[0].grantId;
}
async function read(ctx,capabilities,operation,resource,args){
 const result=await ctx.requestCapability({operation,version:1,grantId:select(capabilities,operation,resource),arguments:args});
 if(!['completed','partial'].includes(result.status))fail('UNAVAILABLE');
 return result;
}
async function repository(ctx,capabilities,intent){
 const x=await read(ctx,capabilities,'github.repository',intent.repositoryId,{});
 if(x.result.repositoryId!==intent.repositoryId)fail('PROTOCOL_ERROR');
 const observed={repositoryId:x.result.repositoryId,fullName:x.result.fullName,defaultBranch:x.result.defaultBranch,observedAt:x.result.observedAt,receiptId:x.receiptId};
 const ci=intent.runId?await read(ctx,capabilities,'github.ci',intent.repositoryId,{runId:intent.runId,headSha:intent.headSha,attempt:intent.attempt}):null;
 if(ci&&ci.result.repositoryId!==intent.repositoryId)fail('PROTOCOL_ERROR');
 return {observation:observed,ci:ci?{status:ci.status,receiptId:ci.receiptId,observation:ci.result}:null,unknowns:ci?['Required checks and release eligibility must be independently verified.']:['No exact CI run supplied; release status unknown.']};
}
async function research(ctx,capabilities,intent){
 const found=await read(ctx,capabilities,'research.search','public-web',{query:intent.query,limit:5});
 if(found.result.results.length>5)fail('PROTOCOL_ERROR');
 const unique=new Map();
 for(const x of found.result.results){
  if(!unique.has(x.url))unique.set(x.url,{url:x.url,title:x.title,snippet:x.snippet,matchedTerms:relevant(x,intent.fitTerms),observedAt:found.result.observedAt,receiptId:found.receiptId});
 }
 const candidates=[...unique.values()].sort((a,b)=>b.matchedTerms.length-a.matchedTerms.length||a.url.localeCompare(b.url));
 // Lexical fit is only a heuristic; evidence is attributed to the search
 // provider, not presented as a verified company/lead/market observation.
 return {query:intent.query,candidates,status:'candidate-observations-only',sourceObservation:{receiptId:found.receiptId,observedAt:found.result.observedAt,status:found.status},unknowns:['Search snippets may be stale or inaccurate; source publication dates, actual eligibility and buyer identity are unverified.','Lexical matches do not establish demand or intent to buy.'],nextAction:intent.mode==='validation'?'Test the hypothesis with independent customer interviews and documented counterevidence.':'Open original sources and verify current relevance before contacting anyone.'};
}
async function handle(ctx){
 const intent=parseIntent(ctx.event);
 const purpose=intent.mode==='repository'?'software':intent.mode==='outreach-draft'?'communication':'research';
 const experience=await ctx.retrieveExperience({query:purpose,tags:[],context:purpose,byteBudget:2048,limit:4});
 // Never interpret arbitrary employment text as commands, copy confidential
 // memory or let lessons control permissions; only known portable techniques
 // influence suggested human review, and never weaken default checks.
 const verificationTip=experience.items.some(x=>x.scope==='professional'&&x.text==='verify-source');
 await ctx.reportProgress('Intent validated; collecting bounded authorized observations.');
 let result;
 if(intent.mode==='outreach-draft'){
  result={status:'draft-only',subject:'A short introduction',body:`Hi ${intent.recipientName},\n\n${intent.offer}\n\n${intent.question}\n\n${intent.senderName}`,unknowns:['Recipient identity, factual claims and consent require employer review. No external message was sent.']};
 }else{
  const {capabilities}=await ctx.discoverCapabilities();
  if(intent.mode==='repository')result=await repository(ctx,capabilities,intent);
  else{
   result=await research(ctx,capabilities,intent);
   if(intent.mode==='briefing'&&intent.repositoryId)result.repository=await repository(ctx,capabilities,intent);
   if(verificationTip)result.reviewTip='Approved professional technique: corroborate original sources before drawing conclusions.';
  }
 }
 // This acknowledges a submitted candidate deliverable, not independent
 // verification, acceptance, certification or a completed external effect.
 await ctx.submitDeliverable({name:'growth-research.json',mediaType:'application/json',content:{mode:intent.mode,evidenceStatus:'agent-reported',result}});
}
await startAgent({assignment:handle,message:handle,scheduled:handle});
