import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
const manifest=JSON.parse(fs.readFileSync('package.json','utf8'));
test('bin and exports name compiled files only',async()=>{
 const targets=[manifest.bin.kitchen,...Object.values(manifest.exports).flatMap(entry=>Object.values(entry))];
 assert.equal(targets.length,5);
 for(const target of targets){assert.match(target,/^(?:\.\/)?dist\//u);assert.ok(fs.statSync(target).isFile(),target);}
 // Self-reference resolves through the exports map, as a consumer would.
 const root=await import('connectome-kitchen'),contract=await import('connectome-kitchen/contract');
 assert.deepEqual(Object.keys(root).sort(),['CONTRACT','VERSION','json']);
 assert.deepEqual(Object.keys(root.json).sort(),['Float','Int','canonical','compare','dumps','loads','spaced','unicode']);
 assert.deepEqual(Object.keys(contract).sort(),['CONTRACT','VERSION']);
 assert.equal(contract.CONTRACT,'connectome.kitchen/v1');assert.equal(contract.VERSION,manifest.version);
});
test('compiled CLI refuses an unusable invocation with one receipt line and exit 2',()=>{
 for(const argv of [['plan','--input','/nonexistent.json'],[],['remove'],['remove','--secrets-fd','0','--decl','/x.yaml'],['start'],['start','--mock','--decl','/x.yaml'],['verify','--secrets-fd','0','--decl','/x.yaml'],['plan','--decl','relative.yaml'],['plan','--mock','--decl','/x.yaml']]){
  const result=spawnSync(process.execPath,[manifest.bin.kitchen,...argv],{encoding:'utf8',env:{}});
  assert.equal(result.status,2,argv.join(' '));assert.equal(result.stderr,'');
  const lines=result.stdout.split('\n');assert.equal(lines.length,2);assert.equal(lines[1],'');
  const receipt=JSON.parse(lines[0]);
  assert.equal(receipt.contract,'connectome.kitchen-cli/v1');assert.equal(receipt.core.error_code,'E_CONTRACT');
  assert.deepEqual(Object.keys(receipt).sort(),['contract','core','meta','op']);assert.equal(receipt.meta.kitchen,'0.1.0');assert.equal(receipt.meta.exit,2);
 }
 const version=spawnSync(process.execPath,[manifest.bin.kitchen,'version'],{encoding:'utf8',env:{}});
 assert.equal(version.status,0);assert.equal(JSON.parse(version.stdout).core.contract,'connectome.kitchen-cli/v1');
 assert.equal(fs.readFileSync(manifest.bin.kitchen,'utf8').split('\n')[0],'#!/usr/bin/env node');
});
test('compiled CLI recognizes remove before validating its declaration',()=>{
 const result=spawnSync(process.execPath,[manifest.bin.kitchen,'remove','--decl','/nonexistent-kitchen-declaration.yaml'],{encoding:'utf8',env:{}});
 assert.equal(result.status,2);
 const receipt=JSON.parse(result.stdout);
 assert.equal(receipt.op,'remove');assert.equal(receipt.core.error_code,'E_DECL');
});
test('npm test is the fast suite; the qualification run is explicit, and no install runs it',()=>{
 const scripts=manifest.scripts;
 // `npm test` builds and runs the unit suite plus the packaged claims matrix. The heavy vectors live in test/qualify and run through `npm run qualify`.
 assert.equal(scripts.pretest,'npm run build');
 assert.equal(scripts.test,'node --test test/unit/*.test.js test/kitchen/claims.test.js');
 assert.equal(scripts.qualify,'python3 scripts/qualify');
 assert.deepEqual(fs.readdirSync('test/qualify').filter(name=>name.endsWith('.test.js')).sort(),['port-budget.test.js','port-large.test.js']);
 // No unit file starts the two heavy differentials or the qualification run: none holds their path as an argument.
 for(const name of fs.readdirSync('test/unit').filter(name=>name.endsWith('.test.js')&&name!=='package.test.js')){
  assert.doesNotMatch(fs.readFileSync('test/unit/'+name,'utf8'),/['"`](?:test\/differential\/port_(?:budget|large)\.py|scripts\/qualify)['"`]|test\/qualify\//u,name);
 }
 // npm runs these names by itself on install, pack or publish: none is defined, so no install can start a test.
 for(const hook of ['preinstall','install','postinstall','prepare','prepublish','prepublishOnly','prepack','postpack','dependencies']){
  assert.equal(scripts[hook],undefined,hook);
 }
 for(const [name,line] of Object.entries(scripts))if(name!=='qualify')assert.doesNotMatch(line,/qualify/u,name);
 // The offline installer runs no script of any package, and neither it nor its check names a test.
 const installer=fs.readFileSync('scripts/install-offline.sh','utf8');
 assert.match(installer,/npm ci --offline --ignore-scripts /u);
 for(const name of ['scripts/install-offline.sh','scripts/check-offline-install.sh','scripts/build'])assert.doesNotMatch(fs.readFileSync(name,'utf8'),/qualify|npm (?:run )?test|node --test/u,name);
});

test('C142b/C142c: the Node engine floor and two compile-time-only dependencies are unchanged',()=>{
 assert.equal(manifest.version,'0.1.0');
 assert.deepEqual(manifest.engines,{node:'>=24'});
 assert.deepEqual(manifest.devDependencies,{'@types/node':'24.19.2',typescript:'5.9.3'});
 for(const key of ['dependencies','optionalDependencies','peerDependencies']) assert.equal(manifest[key],undefined,key);
});
