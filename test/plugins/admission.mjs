// A template plugin with only the `host_admission` capability (kitchen fixture), standing in for
// bundle-memory's: it names a Host admission preflight for every Host commit but `config.unsupported`, at `config.script`
// (default the stand-in Host app's package.json: the stand-in Bun never reads it), with this closed verdict schema.
const SCHEMA = {
  facts: [['connectors', 'count']],
  codes: {
    recipe: { ok: [[], []], 'recipe-invalid': [[], []] },
    'host-isolation': { ok: [['connectors'], []], 'connector-tool-prefix': [[], []] },
  },
  errors: ['preflight-error'],
};

export function host_admission(request) {
  const { config, host } = request;
  const preflight = config.unsupported === host.commit ? null : { script: config.script ?? 'package.json', schema: SCHEMA };
  return { protocol: request.protocol, hook: 'host_admission', preflight };
}
