import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,URL} from 'node:url';
import {permitted,verifyBoundaries} from './check-boundaries.mjs';
const f=(p)=>fileURLToPath(new URL('../'+p,import.meta.url));
test('contracts cannot import backend, browser, node builtins, or another workspace',()=>{
 const file=f('packages/contracts/src/index.ts');
 for(const spec of ['node:fs','react-dom','oidc-client-ts','fastify','../../../backend/src/http/server.js','@imbalance/backend','@imbalance/contracts/deep'])assert.equal(permitted(file,'contracts',spec),false,spec);
 assert.equal(permitted(file,'contracts','zod'),true);
});
test('frontend/backend dependency boundaries and public contract export',()=>{
 const ui=f('frontend/src/main.tsx'),api=f('backend/src/http/server.ts');
 for(const spec of ['pg','fastify','jose','node:crypto','../../backend/src/http/server.ts','@imbalance/contracts/internal'])assert.equal(permitted(ui,'frontend',spec),false,spec);
 for(const spec of ['react','react-dom','../../../frontend/src/main.tsx','@imbalance/frontend','@imbalance/contracts/internal'])assert.equal(permitted(api,'backend',spec),false,spec);
 for(const [file,kind,spec] of [[ui,'frontend','@imbalance/contracts'],[api,'backend','@imbalance/contracts'],[ui,'frontend','react-dom/client'],[api,'backend','node:crypto']])assert.equal(permitted(file,kind,spec),true);
});
test('actual source and manifests satisfy dependency boundaries',verifyBoundaries);
test('M03 sandbox SDK is pinned to the worker composition; creator SDK cannot import it or backend code',()=>{
 assert.equal(permitted(f('backend/src/entrypoints/worker.ts'),'backend','e2b'),true);
 for(const [file,kind] of [['backend/src/http/server.ts','backend'],['backend/src/modules/execution/gateway.ts','backend'],['frontend/src/main.tsx','frontend'],['packages/agent-sdk/src/index.ts','sdk'],['packages/contracts/src/m03-protocol.ts','contracts']]){
  assert.equal(permitted(f(file),kind,'e2b'),false);
 }
 assert.equal(permitted(f('packages/agent-sdk/src/index.ts'),'sdk','../../../backend/src/http/server.js'),false);
});
