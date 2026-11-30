// Unit-only seams, none of these variables or injections is read by dist/kitchen-0.1.0.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../../dist/kitchen-0.1.0.mjs';

process.umask(0o022);
const opts = JSON.parse(process.env.FETCH_TEST ?? '{}');
const append = (file, value) => file && fs.appendFileSync(file, JSON.stringify(value) + '\n');
const exists = file => fs.existsSync(file);
// Keep these unit-only Git scratches under their fixture.
// The public-route HTTPS e2e uses the real OS temp directory, without this interception.
const mkdtemp = fs.mkdtempSync;
fs.mkdtempSync = (prefix, ...args) => {
  if (prefix !== path.join(os.tmpdir(), 'kitchen-template-')) return mkdtemp(prefix, ...args);
  const fixtureTemp = path.join(process.cwd(), '.fetch-os-tmp');
  fs.mkdirSync(fixtureTemp, { mode: 0o700, recursive: true });
  return mkdtemp(path.join(fixtureTemp, path.basename(prefix)), ...args);
};
const relocate = (file, alias) => { fs.renameSync(file, file + '.moved'); fs.symlinkSync(file + '.moved', alias); };
if (opts.streaming) {
  const open = fs.openSync, read = fs.readSync, fileRead = fs.readFileSync;
  const watched = new Set();
  fs.openSync = (file, ...args) => {
    const fd = open(file, ...args);
    if (file === opts.streaming) watched.add(fd);
    return fd;
  };
  const close = fs.closeSync;
  fs.closeSync = fd => { watched.delete(fd); return close(fd); };
  fs.readSync = (fd, bytes, offset, length, ...args) => {
    if (watched.has(fd)) {
      append(opts.streamLog, { length, buffer: bytes.byteLength });
      if (length > 65536 || bytes.byteLength > 65536) throw new Error('opaque cache hit is not streaming');
    }
    return read(fd, bytes, offset, length, ...args);
  };
  fs.readFileSync = (file, ...args) => {
    if (file === opts.streaming || watched.has(file)) throw new Error('whole-object read');
    return fileRead(file, ...args);
  };
}
const abort = AbortSignal.timeout(30_000);
process.exitCode = await main(process.argv.slice(2), { fetchSeams: {
  gitIdleMs: opts.gitIdleMs,
  async transport(url) {
    append(opts.transportLog, url.href);
    const data = opts.responses?.[url.href];
    if (!data) throw new Error('test transport has no response');
    const body = data.text === undefined ? null : (async function* () { yield Buffer.from(data.text); })();
    return { status: data.status ?? 200, headers: new Headers(data.headers), body, async cancel() {} };
  },
  git(argv) { append(opts.gitLog, argv); return argv; },
  async step(step, view) {
    if (opts.step !== step) return;
    if (opts.action === 'crash') {
      append(opts.event, view);
      process.exit(99);
    }
    if (opts.action === 'replace-store') relocate(view.store, view.store);
    if (opts.action === 'replace-ancestor') relocate(path.dirname(view.store), path.dirname(view.store));
    if (opts.action === 'replace-temp') relocate(view.temporary, view.temporary);
    if (opts.action === 'pause' && !exists(opts.event)) {
      fs.writeFileSync(opts.event, JSON.stringify(view));
      while (!exists(opts.resume)) {
        abort.throwIfAborted();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  },
} });
