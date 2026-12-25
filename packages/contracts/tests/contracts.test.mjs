import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as C from '../dist/index.js';
test('reject client ownership, malformed IDs, unsafe names and overflow',()=>{
 for(const val of [{name:'ok',ownerId:randomUUID()},{name:'   '},{name:'a'.repeat(101)},{name:'x\u0000'},{name:'x\u202e'}])assert.equal(C.CreateName.safeParse(val).success,false);
 for(const id of ['','not-an-id',null,123])assert.equal(C.Id.safeParse(id).success,false);
 assert.equal(C.CreateName.parse({name:'  Hello  '}).name,'Hello');
});
test('employment transitions and responses reject stale-shaped or extra fields',()=>{
 for(const revision of [0,-1,1.5,2147483647,Infinity,'1'])assert.equal(C.TransitionInput.safeParse({status:'active',revision}).success,false);
 assert.equal(C.TransitionInput.safeParse({status:'running',revision:1}).success,false);
 assert.equal(C.TransitionInput.safeParse({status:'active',revision:1,organizationId:randomUUID()}).success,false);
 assert.equal(C.Employment.safeParse({id:randomUUID(),agentId:randomUUID(),agentName:'a',organizationId:randomUUID(),status:'active',revision:1,deploymentId:randomUUID(),secret:'hidden'}).success,false);
});
test('consent and revision-bound membership contracts reject unsigned, malformed, substituted inputs',()=>{
 const code='ab'.repeat(32),id=randomUUID();
 assert.equal(C.M01ContractRevision,2);
 assert.equal(C.ConsentCode.parse(code),code);
 for(const raw of ['a'.repeat(63),'g'.repeat(64),'A'.repeat(64),code+'\n',null])assert.equal(C.ConsentCode.safeParse(raw).success,false);
 assert.equal(C.InviteInput.safeParse({organizationId:id}).success,false);
 assert.equal(C.MemberInput.safeParse({userId:id}).success,false);
 assert.equal(C.InviteInput.safeParse({consentCode:code,organizationId:id}).success,false);
 assert.equal(C.MemberInput.safeParse({consentCode:code,userId:id}).success,false);
 assert.equal(C.RevokeMemberInput.safeParse({revision:0}).success,false);
 assert.equal(C.RevokeMemberInput.safeParse({revision:1,userId:id}).success,false);
 assert.equal(C.Consent.safeParse({code,expiresAt:'invalid'}).success,false);
 assert.deepEqual(C.Member.parse({userId:id,status:'revoked',revision:2}),{userId:id,status:'revoked',revision:2});
});
test('malformed Unicode cannot be normalized into a different database value',()=>{
 assert.equal(C.CreateName.safeParse({name:'bad\ud800'}).success,false);
 assert.equal(C.CreateName.parse({name:'Valid 👋'}).name,'Valid 👋');
});
