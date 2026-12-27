import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {M07Send,M07Replay,M07PreferenceInput,M07Preferences,M07Dashboard,M07Inbox,M07Acknowledge} from '../dist/index.js';
const id=randomUUID(),id2=randomUUID(),hash='a'.repeat(64),time='2026-12-26T16:00:00Z';
test('M07 message rejects injected authority, unknown parent, and oversized UTF8',()=>{
 const body={pinId:id,eventId:id2,message:'Check the evidence',parent:null};assert.equal(M07Send.safeParse(body).success,true);
 for(const b of [{...body,organizationId:id},{...body,message:'💬'.repeat(1100)},{...body,parent:{taskId:id,runId:id2,ordinal:1,digest:'bad'}},{...body,parent:{taskId:id,runId:id2,ordinal:0,digest:hash}}, {...body,role:'agent'},{...body,message:'a\u0000b'},{...body,message:'\ud800'}])assert.equal(M07Send.safeParse(b).success,false);
});
test('M07 replay rejects duplicates, cursor substitution, and wrong employment',()=>{
 const event={id:id2,employmentId:id,kind:'task',subjectId:randomUUID(),createdAt:time},page={employmentId:id,events:[event],nextCursor:id2,resyncRequired:false,hasMore:false};assert.equal(M07Replay.safeParse(page).success,true);
 for(const p of [{...page,events:[event,event]},{...page,nextCursor:id},{...page,events:[{...event,employmentId:id2}]},{...page,resyncRequired:true},{...page,events:[{...event,raw:'secret'}]}])assert.equal(M07Replay.safeParse(p).success,false);
 assert.equal(M07Replay.safeParse({employmentId:id,events:[],nextCursor:id2,resyncRequired:true,hasMore:false}).success,true);
});
test('M07 preferences and inbox do not claim external push or invalid quiet hours',()=>{
 const p={revision:1,work:true,approvals:true,progress:false,timezone:'Africa/Lagos',quietStart:1260,quietEnd:420};assert.equal(M07PreferenceInput.safeParse(p).success,true);assert.equal(M07Preferences.safeParse({...p,externalDelivery:'disabled'}).success,true);
 for(const v of [{...p,quietEnd:null},{...p,quietEnd:1260},{...p,quietEnd:1440},{...p,timezone:'https://evil.invalid/'},{...p,endpoint:'https://example.invalid'}])assert.equal(M07PreferenceInput.safeParse(v).success,false);
 assert.equal(M07Preferences.safeParse({...p,externalDelivery:'delivered'}).success,false);assert.equal(M07Inbox.safeParse({items:[],unreadCount:0,readCursor:null,retentionTruncated:false,externalDelivery:'delivered'}).success,false);assert.equal(M07Acknowledge.safeParse({cursor:'guessed'}).success,false);
});
test('M07 dashboard distinguishes unavailable runtime, queued assignments and reserved costs',()=>{
 const dash={employmentId:id,execution:{status:'blocked',pin:null,runtimeAvailable:false,blocker:'sandbox_verification_required'},counts:{queued:1,running:0,submitted:0,failed:0,cancelled:0,reconciliation_required:0},tasks:[],approvalProposals:0,costs:{settledMicros:0,outstandingReservedMicros:100,uncertainRuns:0},cursor:null};assert.equal(M07Dashboard.safeParse(dash).success,true);assert.equal(M07Dashboard.safeParse({...dash,costs:{...dash.costs,settledMicros:-1}}).success,false);assert.equal(M07Dashboard.safeParse({...dash,verifiedSuccesses:1}).success,false);
});
