import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {providerClearance,usageReceipt} from '../src/infrastructure/attestations.js';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const pem=publicKey.export({format:'pem',type:'spki'}).toString();
const now=Date.now();
function signed(value:unknown){
 const payload=JSON.stringify(value);
 return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64url')};
}
const policyDigest='a'.repeat(64);
test('final usage requires a valid signature and exact run, sandbox, policy and artifact',()=>{
 const binding={runId:randomUUID(),sandboxId:'sandbox',artifactDigest:'b'.repeat(64),policyDigest};
 const receipt=signed({...binding,kind:'imbalance.final-usage.v1',issuedAt:now,final:true,receiptDigest:'c'.repeat(64),
 usage:{maxCostMicros:0,maxTokens:5,maxSeconds:2,maxComputeSeconds:2,maxToolCalls:0,maxStorageBytes:0}});
 assert.equal(usageReceipt(receipt,pem,binding,now).usage.maxTokens,5);
 for(const key of Object.keys(binding))assert.throws(()=>usageReceipt(receipt,pem,{...binding,[key]:'other'},now));
 assert.throws(()=>usageReceipt({...receipt,payload:receipt.payload+' '},pem,binding,now));
 assert.throws(()=>usageReceipt(receipt,pem,binding,now+300001));
});
test('managed provider list is policy bound, signed and short-lived',()=>{
 const data={kind:'imbalance.providers.v1',policyDigest,providers:['github'],issuedAt:now,expiresAt:now+1000,evidenceDigest:'b'.repeat(64)};
 assert.deepEqual(providerClearance(signed(data),pem,policyDigest,now).providers,['github']);
 assert.throws(()=>providerClearance(signed(data),pem,policyDigest,now+1000));
 assert.throws(()=>providerClearance(signed(data),pem,'b'.repeat(64),now));
 for(const providers of [['other'],['google','google']])assert.throws(()=>providerClearance(signed({...data,providers}),pem,policyDigest,now));
});

import {independentReport} from '../src/infrastructure/attestations.js';
test('P04 independent report refuses reused trials, insufficient repeats and adverse results',()=>{
 const trials=Array.from({length:6},(_,i)=>({runId:randomUUID(),receipt:String(i).repeat(64),caseDigest:String(i%3).repeat(64),passed:true,isolationVerified:true,budgetVerified:true,independentReadback:true}));
 const data={kind:'imbalance.independent.v1',evaluationId:randomUUID(),bindingDigest:policyDigest,issuedAt:now,expiresAt:now+1000,
  suite:'b'.repeat(64),evaluator:'c'.repeat(64),evidence:'d'.repeat(64),heldOut:true,securityIncidents:0,trials};
 const check=(v:unknown)=>independentReport(signed(v),pem,data.suite,data.evaluator,now);
 assert.ok(check(data));
 for(const bad of [{issuedAt:now+1},{heldOut:false},{securityIncidents:1},{suite:policyDigest},{trials:trials.slice(1)},
  {trials:[trials[1],...trials.slice(1)]},{trials:[{...trials[0],passed:false},...trials.slice(1)]}])assert.throws(()=>check({...data,...bad}));
});

import {checkRelease} from '../src/modules/evaluation/release-gate.js';
test('P06 rejects stale, substituted or incomplete deployments',()=>{
 const data={kind:'imbalance.release.v1',artifact:policyDigest,policy:policyDigest,issuedAt:now,expiresAt:now+60000,
  identity:policyDigest,restore:policyDigest,tenantIsolation:policyDigest,provider:policyDigest,certification:policyDigest,
  recovery:policyDigest,operations:policyDigest,usageKey:policyDigest,routeConfig:policyDigest,
  issuer:'https://issuer.invalid',audience:'imbalance',jwks:'https://issuer.invalid/jwks'};
 assert.equal(checkRelease(signed(data),pem,policyDigest,now).policy,policyDigest);
 assert.throws(()=>checkRelease(signed(data),pem,'b'.repeat(64),now));
 assert.throws(()=>checkRelease(signed(data),pem,policyDigest,now+60000));
 assert.throws(()=>checkRelease(signed({...data,restore:undefined}),pem,policyDigest,now));
});
