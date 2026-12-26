import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const ts=require('typescript');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const rules={
 frontend:{dir:'frontend/src',manifest:'frontend/package.json',packages:new Set(['@imbalance/contracts','@tanstack/react-query','lucide-react','oidc-client-ts','react','react-dom','react-router-dom','zod'])},
 backend:{dir:'backend/src',manifest:'backend/package.json',packages:new Set(['@imbalance/contracts','drizzle-orm','e2b','fastify','jose','pg','zod'])},
 sdk:{dir:'packages/agent-sdk/src',manifest:'packages/agent-sdk/package.json',packages:new Set(['@imbalance/contracts'])},
 contracts:{dir:'packages/contracts/src',manifest:'packages/contracts/package.json',packages:new Set(['zod'])}
};
const packageRoot=spec=>spec.startsWith('@')?spec.split('/').slice(0,2).join('/'):spec.split('/')[0];
export function permitted(file,kind,spec){
 const rule=rules[kind];if(!rule||typeof spec!=='string'||!spec||spec.includes('\\')||spec.startsWith('/'))return false;
 if(spec.startsWith('.')){
  const target=path.resolve(path.dirname(file),spec),scope=path.resolve(root,rule.dir);
  return target.startsWith(scope+path.sep);
 }
 if(packageRoot(spec)==='e2b')return kind==='backend'&&spec==='e2b'&&path.resolve(file)===path.resolve(root,'backend/src/entrypoints/worker.ts');
 if(spec.startsWith('node:'))return kind==='backend'||kind==='sdk';
 if(spec.startsWith('@imbalance/'))return spec==='@imbalance/contracts'&&kind!=='contracts';
 return rule.packages.has(packageRoot(spec));
}
function imports(file,content,kind){
 const ast=ts.createSourceFile(file,content,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const problems=[];
 function check(arg){if(arg&&ts.isStringLiteral(arg)){if(!permitted(file,kind,arg.text))problems.push(`forbidden import ${arg.text}`);}else problems.push('nonliteral module import');}
 function visit(n){
  if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier)check(n.moduleSpecifier);
  if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||(ts.isIdentifier(n.expression)&&n.expression.text==='require')))check(n.arguments[0]);
  if(ts.isImportEqualsDeclaration(n)&&ts.isExternalModuleReference(n.moduleReference))check(n.moduleReference.expression);
  if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument))check(n.argument.literal);
  ts.forEachChild(n,visit);
 }
 visit(ast);return problems;
}
export async function verifyBoundaries(){
 let failures=0;
 function fail(file,message){console.error(`${path.relative(root,file)}: ${message}`);failures++;}
 async function walk(dir,kind){for(const e of await readdir(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isSymbolicLink()){fail(f,'source symlink not permitted');continue;}if(e.isDirectory())await walk(f,kind);else if(/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(f)){for(const problem of imports(f,await readFile(f,'utf8'),kind))fail(f,problem);}}}
 for(const [kind,rule] of Object.entries(rules)){
  const manifest=JSON.parse(await readFile(path.join(root,rule.manifest),'utf8'));
  for(const dep of Object.keys(manifest.dependencies??{}))if(!rule.packages.has(dep))fail(path.join(root,rule.manifest),`unapproved runtime dependency ${dep}`);
  await walk(path.join(root,rule.dir),kind);
 }
 if(failures)throw new Error(`Architecture boundary check failed (${failures})`);
 console.log('AST and runtime dependency boundary scan passed');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await verifyBoundaries();
