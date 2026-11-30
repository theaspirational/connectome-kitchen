function bad(request, good) {
  switch (request.config.case) {
    case 'missing': delete good.protocol; return good;
    case 'extra': return { ...good, extra: true };
    case 'nested': return { ...good, values: { value: { deeper: true } } };
    case 'unsafe_number': return { ...good, values: { value: 2 ** 53 } };
    case 'control': return { ...good, checks: [{ name: 'bad', ok: false, detail: 'not\nprintable' }] };
    case 'reserved_check': return { ...good, checks: [{ name: 'plugin', ok: true }] };
    case 'duplicate_check': return { ...good, checks: [{ name: 'again', ok: true }, { name: 'again', ok: false }] };
    case 'wrong_hook': return { ...good, hook: 'unrelated' };
    case 'wrong_milestone': return { ...good, name: 'unrelated' };
    case 'credential': if (request.hook === 'milestone') return good; return { ...good, values: { value: ['g', 'hp_', 'SyntheticFixtureOnly'].join('') } };
    case 'escaped_credential': return output(JSON.stringify({ ...good, values: { value: ['g', 'hp_', 'SyntheticFixtureOnly'].join('') } }).replace('g' + 'hp_', '\\u0067hp_') + '\n');
    case 'duplicate_key': return output(JSON.stringify(good).replace(/^\{/, '{"protocol":"duplicate",') + '\n');
    case 'two_lines': return output(JSON.stringify(good) + '\n' + JSON.stringify(good) + '\n');
    case 'console': console.log('untrusted extra output'); return good;
    case 'not_json': return output('{no}\n');
    case 'too_big': return output('A'.repeat((1 << 20) + 1));
    case 'timeout': awaitForever(); return new Promise(() => {});
    case 'exit': console.error('untrusted stderr'); process.exit(9); break;
    case 'compatibility': return { ...good, compatibility: { from: 'a'.repeat(64), to: 'b'.repeat(64), compatible: true, basis: 'fixture' } };
    case 'bad_compatibility': return { ...good, compatibility: { from: 'a'.repeat(64), to: 'b'.repeat(64), compatible: 'true', basis: 'fixture' } };
  }
  return good;
}
function output(text) { process.stdout.write(text, () => process.exit(0)); return new Promise(() => setInterval(() => {}, 1000)); }
function awaitForever() { setInterval(() => {}, 1000); }
const answer = (r, fields) => bad(r, { protocol: r.protocol, hook: r.hook, ...fields });
export const check = r => answer(r, { checks: [] });
export const state = r => answer(r, { checks: [], values: {} });
export const milestone = r => answer(r, { name: r.milestone, status: 'not_observed', reason: null, record: null, fields: {} });
