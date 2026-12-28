import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {SecretaryState,SecretaryGrantInput,M05Retrieve,M05RetrievalResult,m05RetrievalMatchesRequest} from '../dist/index.js';
const org='00000000-0000-4000-8000-000000000001',secretaryId='00000000-0000-4000-8000-000000000002',source='00000000-0000-4000-8000-000000000003',grantId='00000000-0000-4000-8000-000000000004';
test('secretary grants bind distinct employment revisions, with revocation headroom',()=>{
 const body={secretaryId,sourceEmploymentId:source,secretaryRevision:1,sourceRevision:2,expectedRevision:0,enabled:true};
 assert.equal(SecretaryGrantInput.safeParse(body).success,true);
 for(const invalid of [{...body,sourceEmploymentId:secretaryId},{...body,organizationId:org},{...body,secretaryRevision:0},{...body,expectedRevision:2147483645}])assert.equal(SecretaryGrantInput.safeParse(invalid).success,false);
 assert.equal(SecretaryGrantInput.safeParse({...body,expectedRevision:2147483645,enabled:false}).success,true);
 const grant={id:grantId,secretaryId,sourceEmploymentId:source,sourceEmployeeName:'Worker',revision:1,secretaryRevision:1,sourceRevision:2,enabled:true,current:true};
 const state={organizationId:org,secretary:{id:secretaryId,agentName:'Secretary',status:'active',revision:1},grants:[grant]};
 assert.equal(SecretaryState.safeParse(state).success,true);
 assert.equal(SecretaryState.safeParse({...state,grants:[grant,grant]}).success,false);
 assert.equal(SecretaryState.safeParse({...state,secretary:{...state.secretary,status:'suspended'}}).success,false);
 assert.equal(SecretaryState.safeParse({...state,secretary:null}).success,false);
});
test('employee-source results require explicit secretary retrieval opt-in and cannot be procedures',()=>{
 const base=M05Retrieve.parse({query:'decision',tags:[],context:'communication',byteBudget:4096,limit:4});
 const item={id:grantId,scope:'employment',text:'Reviewed brochure',tags:[],confidence:null,kind:'fact',expiresAt:null,digest:'f'.repeat(64),sourceEmployment:{id:source,agentName:'Worker'}};
 const result={snapshotId:null,items:[item],bytesUsed:0,truncated:false};for(let i=0;i<5;i++)result.bytesUsed=Buffer.byteLength(JSON.stringify(result));
 assert.equal(m05RetrievalMatchesRequest(base,M05RetrievalResult.parse(result)),false);
 assert.equal(m05RetrievalMatchesRequest(M05Retrieve.parse({...base,includeSecretaryMemory:true}),M05RetrievalResult.parse(result)),true);
 assert.equal(M05Retrieve.safeParse({...base,includeSecretaryMemory:false}).success,false);
 assert.equal(M05RetrievalResult.safeParse({...result,items:[{...item,kind:'procedure'}]}).success,false);
});
