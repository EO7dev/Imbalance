import { readdir,readFile } from 'node:fs/promises';
import path from 'node:path';
const exclusions=new Set(['.git','node_modules','dist','test-results','playwright-report','coverage']);
const secretPatterns=[
 {name:'private key',pattern:/-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/},
 {name:'GitHub token',pattern:/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/},
 {name:'API credential',pattern:/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/},
 {name:'JWT',pattern:/\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}\b/}
];
const safeTestPasswords=new Set(['replace-me','test-app-only','test-owner-only','test-bootstrap-only','test-worker-only']);
let findings=0;
async function walk(dir){
 for(const entry of await readdir(dir,{withFileTypes:true})){
  if(exclusions.has(entry.name))continue;const file=path.join(dir,entry.name);
  if(entry.isSymbolicLink()){console.error(file+': unreviewed symbolic link');findings++;continue}
  if(entry.isDirectory()){await walk(file);continue}
  if(/^\.env(?:\.|$)/.test(entry.name)&&entry.name!=='.env.example'){console.error(file+': non-example environment file');findings++;continue}
  if(!/\.(?:ts|tsx|js|mjs|cjs|md|json|ya?ml|sql|css|html|example|txt)$/.test(entry.name))continue;
  if(file===path.join('scripts','check-secrets.mjs'))continue;
  const data=await readFile(file,'utf8');
  for(const {name,pattern} of secretPatterns)if(pattern.test(data)){console.error(file+': possible '+name);findings++}
  for(const match of data.matchAll(/postgres(?:ql)?:\/\/[^:\s]+:([^@\s]+)@([^/\s]+)/g)){
   if(!safeTestPasswords.has(match[1])||!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(match[2])){console.error(file+': non-placeholder database credential');findings++}
  }
 }
}
await walk('.');if(findings)throw new Error('Secret exposure scan failed');console.log('Source scan: no non-placeholder credentials matching the defined patterns');
