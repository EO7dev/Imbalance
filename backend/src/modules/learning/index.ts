// M05 local retrieval only. Scope/authority/current revocation and budget reservation
// remain the fenced worker's DB responsibility; this module is not an authorization
// path, an instruction compiler or a creator-agent reasoning harness.
import {
 M05Retrieve, M05RetrievedItem, M05RetrievalResult, M05PortableTechnique,
 M05PortableContext, M05_MAX_CANDIDATES, Id,
} from '@imbalance/contracts';
import {z} from 'zod';

const CandidateSource=z.strictObject({
 snapshotId:Id.nullable(),
 items:z.array(M05RetrievedItem).max(M05_MAX_CANDIDATES),
 truncated:z.boolean(),
});
type Item=M05RetrievedItem;

const STOP=new Set(['a','an','and','are','as','at','be','been','but','by','can','could','do','for','from','has','have','how','i','in','is','it','of','on','or','our','that','the','their','then','this','to','was','we','were','what','when','where','which','who','will','with','would','you','your']);
// Small, generic, versioned-in-source concept vocabulary; not a language model.
// No arbitrary expansion, embeddings, network, tenant text training, or title/role tuning.
const CONCEPTS=[
 ['verify','verification','verified','validate','validation','validated','check','checking','audit','confirm'],
 ['source','sources','citation','citations','evidence','provenance','reference','references'],
 ['reproduce','reproduction','reproducible','replicate','recreate'],
 ['failure','failures','failed','fail','error','errors','defect','defects','crash','crashes'],
 ['authority','authorization','authorisation','authorized','authorised','permission','permissions','grant','grants','consent'],
 ['uncertainty','uncertain','unknown','ambiguous','inconclusive'],
 ['acceptance','criteria','criterion','requirement','requirements'],
 ['compare','comparison','baseline','regression','difference','diff'],
 ['input','inputs','argument','arguments','parameter','parameters','payload'],
 ['deduplicate','deduplication','duplicate','duplicates','replay','idempotency','idempotent'],
 ['effect','effects','sideeffect','sideeffects','operation','operations'],
 ['commitment','commitments','obligation','obligations','promise','promises'],
] as const;
const conceptByWord=new Map<string,string>();
for(const family of CONCEPTS)for(const word of family)conceptByWord.set(word,family[0]);
function features(text:string){
 const words=new Set((text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).filter(w=>!STOP.has(w)));
 return {words,concepts:new Set([...words].map(w=>conceptByWord.get(w)??w))};
}
function intersection(a:ReadonlySet<string>,b:ReadonlySet<string>){
 let count=0;
 for(const v of a) if(b.has(v)) count++;
 return count;
}
function stable(a:string,b:string){return a<b?-1:a>b?1:0;}
function portable(item:Item){
 return item.kind==='procedure'&&item.confidence===null&&item.expiresAt===null&&
  M05PortableTechnique.safeParse(item.text).success&&
  (item.tags.length===0||(item.tags.length===1&&item.tags[0]!=='general'&&M05PortableContext.safeParse(item.tags[0]).success));
}
function wellFormed(item:Item, snapshotId:string|null){
 if(item.scope==='professional')return snapshotId!==null&&portable(item);
 if(item.kind==='procedure')return item.scope==='employment'&&item.confidence!==null;
 return item.confidence===null;
}
function applicable(item:Item,input:M05Retrieve,conditions:ReadonlySet<string>,nowMillis:number){
 if(item.expiresAt!==null&&Date.parse(item.expiresAt)<=nowMillis)return false;
 if(item.scope==='professional')return item.tags.length===0||item.tags[0]===input.context;
 if(item.kind==='procedure')return item.tags.every(t=>conditions.has(t));
 return true;
}
function measured(items:Item[],snapshotId:string|null,truncated:boolean):M05RetrievalResult {
 const result={snapshotId,items,bytesUsed:0,truncated};
 // bytesUsed counts the entire serialized result including the bytesUsed
 // field itself, framing/escaping and UTF-8 multibyte characters.
 // There are at most a few digits to stabilize for bounded source items.
 for(let i=0;i<8;i++){
  const size=Buffer.byteLength(JSON.stringify(result),'utf8');
  if(size===result.bytesUsed)return result;
  result.bytesUsed=size;
 }
 throw new Error('M05_RETRIEVAL_BUDGET');
}

/**
 * Rank at most 256 DB-authorized candidates. Calls use the same immutable
 * snapshot and pre-reserved response cap; revalidate authority, expiry and
 * revocation in SQL before returning data to an invocation.
 *
 * Inputs and result text are untrusted data. Returned text is never interpreted
 * here as a command, prompt instruction, credential, approval or grant.
 * The explicit clock override exists for deterministic testing/replay.
 */
export function rankExperience(inputValue:unknown,sourceValue:unknown,nowMillis=Date.now()):M05RetrievalResult {
 if(typeof inputValue!=='object'||inputValue===null||!('tags' in inputValue)||
    !Array.isArray(inputValue.tags)||inputValue.tags.length>8||
    !('query' in inputValue)||typeof inputValue.query!=='string'||inputValue.query.length>512)
  throw new Error('M05_INVALID_RETRIEVAL_INPUT');
 const inputResult=M05Retrieve.safeParse(inputValue);
 if(!inputResult.success)throw new Error('M05_INVALID_RETRIEVAL_INPUT');
 const input=inputResult.data;
 // Check the array bound before invoking a schema that may traverse it.
 if(typeof sourceValue!=='object'||sourceValue===null||!('items' in sourceValue)||
    !Array.isArray(sourceValue.items)||sourceValue.items.length>M05_MAX_CANDIDATES||
    !Number.isFinite(nowMillis))throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
 for(const row of sourceValue.items){
  if(typeof row!=='object'||row===null||!('tags' in row)||!Array.isArray(row.tags)||row.tags.length>8||
     !('text' in row)||typeof row.text!=='string'||row.text.length>4096)
   throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
 }
 const sourceResult=CandidateSource.safeParse(sourceValue);
 if(!sourceResult.success)throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
 const source=sourceResult.data;
 const conditions=new Set([...input.tags,input.context]);
 const requestedTags=new Set(input.tags);
 const query=features(input.query);
 const idRows=new Map<string,string>();
 const digestRows=new Map<string,string>();
 const ranked:{item:Item;score:number}[]=[];
 for(const item of source.items){
  if(item.sourceEmployment!==undefined&&input.includeSecretaryMemory!==true||!wellFormed(item,source.snapshotId))throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
  const serialized=JSON.stringify(item);
  if(idRows.has(item.id)){
   if(idRows.get(item.id)!==serialized)throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
   continue;
  }
  idRows.set(item.id,serialized);
  const digestProjection=JSON.stringify([item.scope,item.kind,item.text,item.tags,item.confidence,item.expiresAt,item.sourceEmployment]);
  if(digestRows.has(item.digest)&&digestRows.get(item.digest)!==digestProjection)
   throw new Error('M05_INVALID_RETRIEVAL_SOURCE');
  digestRows.set(item.digest,digestProjection);
  if(!applicable(item,input,conditions,nowMillis))continue;
  const candidate=features(item.text+' '+item.tags.join(' '));
  const score=6*intersection(query.words,candidate.words)+
   3*intersection(query.concepts,candidate.concepts)+
   12*intersection(requestedTags,new Set(item.tags));
  // Confidence is not proof of relevance. Zero-match items are excluded;
  // neither professional context alone nor a pin authorizes irrelevant facts.
  if(score>0)ranked.push({item,score});
 }
 // Retain relevant unresolved commitments first rather than displacing them
 // with generic experience. No relevance inferred from confidence or popularity.
 const scopePriority={organization:2,employment:1,professional:0} as const;
 ranked.sort((a,b)=>Number(b.item.kind==='commitment')-Number(a.item.kind==='commitment')||
  b.score-a.score||scopePriority[b.item.scope]-scopePriority[a.item.scope]||stable(a.item.id,b.item.id));
 const items:Item[]=[];
 const seenDigests=new Set<string>();
 const seenContent=new Set<string>();
 let truncated=source.truncated;
 for(const {item} of ranked){
  // Same facts/procedure expressed under a different evidence ID do not use
  // twice the context. Distinct commitments are not conflated by text alone.
  const content=JSON.stringify([item.kind,item.text,[...item.tags].sort()]);
  if(seenDigests.has(item.digest)||(item.kind!=='commitment'&&seenContent.has(content)))continue;
  seenDigests.add(item.digest);
  seenContent.add(content);
  // Measure with truncated=false conservatively; JSON false is one byte
  // longer than true. Mark omitted candidates, never silently claim completeness.
  if(items.length>=input.limit||measured([...items,item],source.snapshotId,false).bytesUsed>input.byteBudget){
   truncated=true;
   continue;
  }
  items.push(item);
 }
 const result=measured(items,source.snapshotId,truncated);
 if(result.bytesUsed>input.byteBudget)throw new Error('M05_RETRIEVAL_BUDGET');
 const checked=M05RetrievalResult.safeParse(result);
 if(!checked.success)throw new Error('M05_INVALID_RETRIEVAL_RESULT');
 return checked.data;
}
