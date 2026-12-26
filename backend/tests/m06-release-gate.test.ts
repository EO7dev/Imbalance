import assert from 'node:assert/strict';
import {test} from 'node:test';
import {requireCertifiedLiveExecution} from '../src/modules/evaluation/release-gate.js';
import {startWorker} from '../src/entrypoints/worker.js';
test('production worker cannot instantiate a sandbox before independent certification is enabled',async()=>{
 assert.throws(requireCertifiedLiveExecution,/independent release certification/);
 let calls=0;
 // Even the first provider-classification callback must never be touched.
 const forbidden=()=>{calls++;throw new Error('Unexpected provider access')};
 const fakeSdk=new Proxy(class {},{get:forbidden,construct:forbidden});
 await assert.rejects(startWorker({SDK:fakeSdk as unknown as Parameters<typeof startWorker>[0]['SDK'],isNotFound:forbidden,exitCode:forbidden}),/independent release certification/);
 assert.equal(calls,0);
});
