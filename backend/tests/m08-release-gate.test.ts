import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('production API startup refuses development hiring before attempting external connectivity',()=>{
 const api=fileURLToPath(new URL('../src/entrypoints/api.ts',import.meta.url));
 for(const [mode,args] of [['production',['--development-only']],['development',[]],['production',[]]] as const){
 const result=spawnSync(process.execPath,['--import','tsx',api,...args],{encoding:'utf8',timeout:15000,env:{...process.env,NODE_ENV:mode}});
 assert.equal(result.error,undefined);assert.equal(result.status,1);
 assert.match(result.stderr,/Production API startup blocked: independent release certification unavailable/);
 assert.doesNotMatch(result.stdout,/listening on port/);
 }
});
