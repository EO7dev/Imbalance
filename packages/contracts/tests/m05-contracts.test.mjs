import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as C from '../dist/index.js';

test('M05 strict memory input denies tenant injection, malformed revision, duplicate tags and oversized UTF8',()=>{
 const good={key:'product-constraint',kind:'decision',text:'Retain authorized baseline.',tags:['software'],expiresAt:null,expectedRevision:0};
 assert.equal(C.M05MemoryInput.safeParse(good).success,true);
 for(const b of [{...good,organizationId:randomUUID()},{...good,expectedRevision:null},{...good,expectedRevision:-1},{...good,tags:['software','software']},{...good,text:'😀'.repeat(300)},{...good,text:'hidden\u200Btext'},{...good,expiresAt:'tomorrow'}])assert.equal(C.M05MemoryInput.safeParse(b).success,false);
});
test('M05 untrusted lesson cannot self-validate or fabricate a source identifier',()=>{
 const good={content:{topic:'source-check',applicability:['research'],procedure:['Verify primary evidence.'],exceptions:['Record unknown outcomes.'],confidence:80,expiresAt:null},evidenceOrdinal:1,supersedes:null};
 assert.equal(C.M05LessonProposal.safeParse(good).success,true);
 for(const b of [{...good,state:'validated'},{...good,sourceRunId:randomUUID()},{...good,evidenceOrdinal:0},{...good,content:{...good.content,confidence:101}},{...good,content:{...good.content,procedure:[]}}])assert.equal(C.M05LessonProposal.safeParse(b).success,false);
});
test('M05 transfer vocabulary has no free text or private source metadata, and decisions are exact',()=>{
 const good={lessonId:randomUUID(),expectedRevision:1,content:{technique:'verify-source',context:'research'}};
 assert.equal(C.M05TransferInput.safeParse(good).success,true);
 for(const b of [{...good,content:{...good.content,source:'customer data'}},{...good,content:{...good.content,technique:'secret-value'}},{...good,content:{...good.content,context:randomUUID()}}])assert.equal(C.M05TransferInput.safeParse(b).success,false);
 assert.equal(C.M05TransferDecision.safeParse({expectedRevision:1,digest:'a'.repeat(64),decision:'approve'}).success,true);
 assert.equal(C.M05TransferDecision.safeParse({expectedRevision:1,decision:'approve'}).success,false);
});
test('M05 snapshot and retrieval budgets reject duplicate, overflowing and unauthorized inputs',()=>{
 const id=randomUUID();
 assert.equal(C.M05SnapshotInput.safeParse({transferIds:[id],previousId:null}).success,true);
 assert.equal(C.M05SnapshotInput.safeParse({transferIds:[id,id],previousId:null}).success,false);
 const good={query:'source evidence',tags:['research'],context:'research',byteBudget:8192,limit:16};
 assert.equal(C.M05Retrieve.safeParse(good).success,true);
 for(const b of [{...good,byteBudget:8193},{...good,limit:17},{...good,byteBudget:0},{...good,snapshotId:id},{...good,context:'anything'}])assert.equal(C.M05Retrieve.safeParse(b).success,false);
});
