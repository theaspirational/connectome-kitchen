import fs from 'node:fs';
import path from 'node:path';

const exact = (object, keys) => Object.keys(object).sort().join() === keys.split(' ').sort().join();
const envIs = (request, readback) => exact(process.env, readback ? 'HOME LC_ALL PATH' : 'LC_ALL PATH')
  && process.env.PATH === '/usr/bin:/bin' && process.env.LC_ALL === 'C' && process.cwd() === '/'
  && fs.readFileSync(0).length === 0 // Only the consumed protocol pipe, never the caller's stdin.
  && !JSON.stringify(request).includes('fixture-only-caller-canary');
const result = (request, hook) => ({ protocol: request.protocol, hook });

export function check(request) {
  const { phase, paths, fresh, config } = request;
  const shape = exact(request, 'protocol hook phase config agent git paths recipe unit_env tools externals'
    + (phase === 'prepare' ? ' fresh' : phase === 'upgrade' ? ' transition' : ''))
    && exact(request.agent, 'name provider model secrets') && exact(paths, 'data_dir state')
    && exact(request.unit_env, 'HOME USER LOGNAME PATH') && exact(request.tools, 'git')
    && request.recipe.agent.model === request.agent.model;
  if (!shape || !envIs(request, false)) throw new Error('wrong check request shape or environment');
  const newPaths = { ...paths.state, data_dir: paths.data_dir };
  if (phase === 'prepare' && !fresh.every(key => fs.statSync(newPaths[key]).isDirectory() && newPaths[key].includes('.kitchen-new-')))
    throw new Error('bad fresh path');
  const red = config.redPhase === phase || (phase === 'verify' && fs.existsSync(path.join(paths.data_dir, 'red-check')));
  return { ...result(request, 'check'), checks: [{ name: 'fixture_a', ok: !red, detail: config.note ? 'utf8_frame_ok' : phase,
    ...(red ? { code: 'fixture_refusal' } : {}) }] };
}

function readRequest(request, extra = '') {
  if (!exact(request, 'protocol hook config agent copies evidence release build_app' + extra) ||
    !exact(request.agent, 'name provider model') || !exact(request.release, 'request_id policy_sha256')
    || !envIs(request, true) || !Object.values(request.copies).every(copy => path.dirname(copy) === process.env.HOME)
    || !/\/kitchen\/readback-[^/]+$/.test(process.env.HOME)
    || JSON.stringify(request).includes('/.local/state/connectome/' + request.agent.name)
    || JSON.stringify(request).includes('/.local/share/connectome-state/' + request.agent.name))
    throw new Error('wrong readback request shape or environment');
  for (const key of Object.keys(request.copies))
    if (!exact(request.evidence[key], 'copy_inventory_sha256') || !/^[a-f0-9]{64}$/.test(request.evidence[key].copy_inventory_sha256))
      throw new Error('no evidence digest');
}

export function state(request) {
  readRequest(request);
  const values = { label: 'fixture_a', integer: 7, enabled: true, empty: null };
  if (request.copies.pack && fs.existsSync(path.join(request.copies.pack, 'notes/regular'))) {
    values.regularMode = fs.statSync(path.join(request.copies.pack, 'notes/regular')).mode & 0o777;
    values.executableMode = fs.statSync(path.join(request.copies.pack, 'notes/executable')).mode & 0o777;
  }
  if (request.config.mutate === 'state') fs.writeFileSync(path.join(Object.values(request.copies)[0], 'changed'), 'fixture mutation');
  return { ...result(request, 'state'), checks: [{ name: 'fixture_state', ok: true }], values };
}

export function milestone(request) {
  readRequest(request, ' milestone resource');
  const key = request.resource;
  if (!Object.hasOwn(request.copies, key)) throw new Error('milestone evidence resource missing');
  const root = request.copies[key];
  if (request.config.mutate === 'milestone') fs.writeFileSync(path.join(root, 'changed'), 'fixture mutation');
  const base = { ...result(request, 'milestone'), name: request.milestone, fields: {}, record: null };
  const unknown = reason => ({ ...base, status: 'unknown', reason });
  let text;
  try { text = fs.readFileSync(path.join(root, 'record.json'), 'utf8'); }
  catch (error) { return error.code === 'ENOENT' ? { ...base, status: 'not_observed', reason: null } : unknown('unreadable'); }
  let record;
  try { record = JSON.parse(text); } catch { return unknown('malformed'); }
  if (!record || !exact(record, 'resource requestId policySha generation through') ||
    !Number.isSafeInteger(record.generation) || !Number.isSafeInteger(record.through)) return unknown('malformed');
  if (record.requestId !== request.release.request_id || record.policySha !== request.release.policy_sha256) return unknown('wrong_release');
  if (record.resource !== key) return unknown('wrong_resource');
  if (record.generation !== 1) return unknown('stale');
  return { ...base, status: 'observed', reason: null, record, fields: { reviewedThroughSequence: record.through } };
}
