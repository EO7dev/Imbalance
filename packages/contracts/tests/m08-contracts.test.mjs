import {test} from 'node:test';
import assert from 'node:assert/strict';
import {M08Terms,M08ListingCommand,M08HireIntent,M08Readiness} from '../dist/index.js';
const id='12345678-1234-4234-8234-123456789abc';
const terms={title:'Research Associate',responsibilities:'Research markets',limitations:'No live certification',capabilities:['research.read'],limits:{maxTokens:1000,maxToolCalls:5,maxSeconds:60,maxCostMicros:100},intervalSeconds:null,computePayer:'creator',price:{currency:'USD',monthlyMinor:100,settlement:'manual'}};
test('M08 rejects unsupported payouts, limits and grants before a draft can be stored',()=>{
 for(const v of [{...terms,computePayer:'employer'},{...terms,price:{...terms.price,settlement:'automatic'}},{...terms,price:{...terms.price,monthlyMinor:1.5}},{...terms,capabilities:['research.read','research.read']},{...terms,capabilities:['shell.exec']},{...terms,limitations:'x\u0000'},{...terms,title:'x'.repeat(101)},{...terms,intervalSeconds:0},{...terms,secret:'no'}])assert.equal(M08Terms.safeParse(v).success,false);
 assert.deepEqual(M08Terms.parse(terms),terms);
});
test('M08 commands prohibit publication, revisionless withdrawal and certificate bypass',()=>{
 assert.equal(M08ListingCommand.safeParse({kind:'publish',expectedRevision:1,evaluationId:id,terms}).success,false);
 assert.equal(M08ListingCommand.safeParse({kind:'withdraw',expectedRevision:0}).success,false);
 assert.equal(M08HireIntent.safeParse({expectedRevision:1,bindingDigest:'a'.repeat(64),certificateId:null,consentCode:'a'.repeat(64)}).success,false);
 assert.equal(M08Readiness.safeParse({productionReady:true,certification:'blocked',sandbox:'blocked',provider:'blocked',pilot:'blocked',reason:'independent_live_verification_required'}).success,false);
 assert.equal(M08ListingCommand.safeParse({kind:'draft',expectedRevision:0,evaluationId:id,terms}).success,true);
});
