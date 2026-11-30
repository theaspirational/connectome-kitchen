// Test fixture only: the part of Chronicle's JsStore surface the stand-in host and kitchen's store reader use, kept in
// one JSON file per store for the fake host. Opening WRITES (counter and lock) so tests can detect accidental opens.
// setStateJson also writes a minimal v1 record frame, independent of the plugin's reader.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const { crc32 } = require('node:zlib');

function stateFrame(id, value, seq) {
  const parts = [];
  const word = text => {
    const buf = Buffer.from(text);
    if (buf.length > 255) throw new Error('fixture string too long');
    parts.push(buf.length < 32 ? Buffer.of(0xa0 + buf.length) : Buffer.of(0xd9, buf.length), buf);
  };
  const num = n => { const b = Buffer.alloc(5); b[0] = 0xce; b.writeUInt32BE(n, 1); parts.push(b); };
  parts.push(Buffer.of(0x86));
  word('record_id'); num(0);
  word('global_sequence'); num(seq);
  word('state_id'); word(id);
  word('prev_update_offset'); parts.push(Buffer.of(0xc0));
  word('operation'); parts.push(Buffer.of(0x81)); word('Set');
  const body = Buffer.from(JSON.stringify(value)), bin = Buffer.alloc(5);
  bin[0] = 0xc6; bin.writeUInt32BE(body.length, 1); parts.push(bin, body);
  word('timestamp'); num(0);
  const payload = Buffer.concat(parts), header = Buffer.alloc(57), footer = Buffer.alloc(8);
  header.write('REC\0'); header[4] = 1;
  header.writeBigUInt64LE(BigInt(seq), 6); header.writeBigUInt64LE(BigInt(seq), 14); header.writeBigUInt64LE(1n, 22);
  header.writeUInt16LE(12, 38); header.write('state_update', 40);
  header[52] = 1; header.writeUInt32LE(payload.length, 53);
  footer.writeUInt32LE(crc32(payload), 4);
  return Buffer.concat([header, payload, footer]);
}

class JsStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'fake-chronicle.json');
    this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    this.data.opens = (this.data.opens || 0) + 1;
    fs.writeFileSync(path.join(dir, 'LOCK'), String(process.pid));
    this.flush();
  }
  static open(config) {
    if (!fs.existsSync(path.join(config.path, 'fake-chronicle.json'))) throw new Error('Store not found: ' + config.path);
    return new JsStore(config.path);
  }
  static openOrCreate(config) {
    if (!fs.existsSync(config.path)) {
      fs.mkdirSync(config.path, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(config.path, 'fake-chronicle.json'), JSON.stringify({ states: {}, values: {}, opens: 0 }));
      fs.writeFileSync(path.join(config.path, 'MANIFEST'), Buffer.from('5253540001', 'hex'));
      fs.writeFileSync(path.join(config.path, 'records.log'), '');
    }
    return new JsStore(config.path);
  }
  flush() { fs.writeFileSync(this.file, JSON.stringify(this.data)); }
  close() { fs.rmSync(path.join(this.dir, 'LOCK'), { force: true }); this.flush(); }
  registerState(registration) {
    if (this.data.states[registration.id]) throw new Error('State already exists: ' + registration.id);
    this.data.states[registration.id] = { id: registration.id, strategy: registration.strategy };
    this.flush();
  }
  listStates() { return Object.values(this.data.states).map(state => ({ id: state.id, strategy: state.strategy, opsSinceSnapshot: 0 })); }
  getStateJson(id) { return Object.hasOwn(this.data.values, id) ? this.data.values[id] : null; }
  setStateJson(id, value) {
    this.data.values[id] = value;
    this.data.seq = (this.data.seq || 0) + 1;
    fs.appendFileSync(path.join(this.dir, 'records.log'), stateFrame(id, value, this.data.seq));
    this.flush();
    return {};
  }
}
module.exports = { JsStore };
