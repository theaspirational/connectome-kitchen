// The Host's own tests, file by file. usage: node suite.mjs <checkout> <shard>/<shards>
import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const root = path.resolve(process.argv[2]), [shard, shards] = process.argv[3].split('/').map(Number), BUN = process.env.BUN ?? 'bun';
const files = fs.readdirSync(path.join(root, 'test')).filter(f => f.endsWith('.test.ts')).sort().filter((_, i) => i % shards === shard - 1), rows = [];
const one = file => new Promise(done => { const t = Date.now(); let out = '';
  const c = spawn(BUN, ['test', 'test/' + file, '--timeout', '30000'], { cwd: root, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const timer = setTimeout(() => { out += '\nCUT AFTER 150s'; process.platform === 'win32' ? spawnSync('taskkill', ['/F', '/T', '/PID', String(c.pid)]) : c.kill('SIGKILL'); }, 150_000);
  for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', d => { out += d; });
  c.on('close', code => { clearTimeout(timer); const n = w => Number(out.match(new RegExp('^\\s*(\\d+) ' + w + '$', 'mu'))?.[1] ?? 0);
    rows.push({ file, code, pass: n('pass'), fail: n('fail'), skip: n('skip'), s: Math.round((Date.now() - t) / 1000), failed: [...out.matchAll(/^\(fail\) (.*)$/gmu)].map(m => m[1].slice(0, 160)), errors: [...new Set([...out.matchAll(/^(?:error|.*Error): .{0,220}/gmu)].map(m => m[0]))].slice(0, 6), cut: out.includes('CUT AFTER') }); done(); }); });
const queue = [...files]; await Promise.all(Array.from({ length: Math.max(2, os.availableParallelism()) }, async () => { for (let f; (f = queue.shift());) await one(f); }));
const bad = rows.filter(r => r.code !== 0).sort((a, b) => a.file < b.file ? -1 : 1), sum = k => rows.reduce((a, r) => a + r[k], 0);
for (const r of bad) console.log(`\n## ${r.file}: ${r.pass} pass, ${r.fail} fail${r.cut ? ', CUT' : ''} (${r.s}s)\n` + [...r.failed.slice(0, 12).map(f => '  - ' + f), ...r.errors.map(e => '    ' + e)].join('\n'));
console.log(`\nTOTAL files ${rows.length}, with failures ${bad.length}; tests ${sum('pass')} pass, ${sum('fail')} fail, ${sum('skip')} skip`);
