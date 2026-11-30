export function check(request) {
  return { protocol: request.protocol, hook: 'check', checks: [{ name: 'fixture_b', ok: true, detail: request.phase }] };
}
