import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as C from '../dist/index.js';
const id=randomUUID(),date=new Date().toISOString();
test('M02 public DTO cannot include secret, ciphertext, other owner identity or executable true',()=>{
 const provider={id,name:'Test',provider:'openrouter',model:'fixture/tool-model',endpoint:'fixture/test',revision:1,state:'unverified',validatedAt:null,lastFailure:null};
 assert.equal(C.ProviderConnection.safeParse(provider).success,true);
 for(const key of ['secret','key','ciphertext','creatorId','token','commitment'])assert.equal(C.ProviderConnection.safeParse({...provider,[key]:'must-not-serialize'}).success,false);
 const deployment={deploymentId:id,employmentId:id,organizationId:id,versionId:null,fingerprint:null,revision:0,employmentRevision:1,status:'draft',grants:[],configuredAt:null,executable:false};
 assert.ok(C.Deployment.safeParse(deployment).success);
 assert.equal(C.Deployment.safeParse({...deployment,executable:true}).success,false);
 const version={id,fingerprint:'a'.repeat(64),role:'Test',capabilities:['github.read'],limits:{maxTokens:1,maxToolCalls:0,maxSeconds:1,maxCostMicros:1},createdAt:date,publishedAt:date};
 assert.ok(C.EmployerVersion.safeParse(version).success);
 for(const key of ['credentialId','instructions','configuration','model','endpoint'])assert.equal(C.EmployerVersion.safeParse({...version,[key]:'private'}).success,false);
});
test('M02 strict mutation schemas reject free-form routes, invalid keys, malformed model aliases, missing consent and duplicates',()=>{
 const provider={name:'Test',model:'fixture/tool-model',endpoint:'fixture/test',secret:'synthetic-test-credential'};
 assert.ok(C.CreateProvider.safeParse(provider).success);
 for(const change of [{baseUrl:'https://evil.invalid'},{endpoint:'https://evil.invalid'},{model:'openrouter/auto'},{model:'fixture/model:nitro'},{secret:'synthetic-test-credential\r\nInjected:yes'}])assert.equal(C.CreateProvider.safeParse({...provider,...change}).success,false);
 assert.equal(C.ProbeProvider.safeParse({revision:1,allowProbe:false}).success,false);
 assert.equal(C.DeploymentPrepare.safeParse({versionId:id,employmentRevision:1,deploymentRevision:0,grants:['github.read','github.read']}).success,false);
 assert.equal(C.DeploymentConfirm.safeParse({intentId:id,versionId:randomUUID()}).success,false);
});
test('M02 config bounds, arbitrary fields, capabilities and limits fail closed',()=>{
 const config={role:'Research',instructions:'Validate results',responsibilities:['Search'],procedures:['Check source'],capabilities:['research.read'],limits:{maxTokens:1000,maxToolCalls:1,maxSeconds:30,maxCostMicros:1000}};
 assert.ok(C.AgentConfiguration.safeParse(config).success);
 const changes=[{instructions:'x'.repeat(10001)},{responsibilities:[]},{capabilities:['shell.exec']},{capabilities:['research.read','research.read']},{limits:{...config.limits,maxCostMicros:0}},{limits:{...config.limits,maxTokens:100001}},{credential:'not allowed'},{instructions:'漢'.repeat(9999),responsibilities:['漢'.repeat(500)]}];
 for(const change of changes)assert.equal(C.AgentConfiguration.safeParse({...config,...change}).success,false);
});
