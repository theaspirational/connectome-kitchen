import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
// Compare normalized TypeScript deployment records with the original migration goldens.
test('the synthetic deploy corpus reproduces all three frozen deployment records',()=>{
 const done=spawnSync('python3',['test/corpus/corpus.py','compare','--corpus','synthetic','--node',process.execPath],{encoding:'utf8',timeout:600000});
 assert.equal(done.status,0,done.stdout+done.stderr);
 const lines=done.stdout.trim().split('\n');
 assert.deepEqual(lines.map(line=>line.split(':')[0]),['PASS example','PASS example-replay','PASS example-trial'],done.stdout);
 for(const line of lines){
  const [,calls]=/: (\d+) module calls; golden reproduced; engine equal: role view, plan, apply, tree, re-apply, rebuild, release back, install only, activation switch, unit verifier, refusals; build named by kitchen-cook-adapter\/\d+: the baseline record except for the adapter words and [1-9]\d* digests that follow the name; taking over: one new build, cook run and restart, then none from another Node path and install location \(kitchen-cook-adapter\/\d+\)$/u.exec(line)??[];
  assert.ok(Number(calls)>=17,line);
 }
});
