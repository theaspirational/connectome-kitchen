# Engineering notes

Engineering notes for contributors.

The slice-2 CLI builds and runs locally. **It is not release-qualified**:
the [disposable VM run](qualification/README.md) is pending. The port and
oracle notes further down record earlier milestones, not release status.
Python/PyYAML are development and oracle tools; the CLI has no npm runtime
dependencies.

## Layout and status

- `src/`: strict TypeScript. `src/cli.ts` selects the public CLI, the Cook
  adapter (`--spec`), or the JS service-manager guard (`__guard`).
  `src/engine.ts` implements the JSON deployment contract; `src/kitchen/`
  implements declarations, lifecycle, state, recipes, releases, secrets and
  plugins.
- `src/kitchen/inputs.ts` is the read-only content-addressed store reader;
  `fetch.ts`, `template-git.ts` and `download.ts` implement acquisition and
  publication. The on-disk layout is
  `<inputs.dir>/objects/<sha256>/<basename>`; `staged/` is for standalone
  imports. Template observations are recorded under the deployment's
  `kitchen/` directory rather than in an object. Releases archive the
  binding, policy, template and plugin under
  `<root>/kitchen/releases/<request_id>/`; the deployed release is selected by
  the engine's `current` pointer. `update.ts` composes the same fetch, plan,
  prepare, verify and start operations under the existing kitchen lock; it
  shares the upgrade transition check and consumes start's confirmed outcome
  to decide whether to restore the declaration. `decl-edit.ts` performs the
  atomic compare-and-replace; update preview objects exist only in private
  scratch. There is no engine update command. Template model bindings resolve
  by exact ID or explicit trailing-star prefix in `decl.ts`; only the selected
  recipe/params, CLI policy, credentials and plugin are projected. The resolved
  binding ID is part of the immutable release policy and is checked against
  `agent_binding` in the engine lock. A binding switch checks the target's
  predecessor policy and requires a clean stopped unit before touching state.
  The distinct deployed/target plugin policies must explicitly agree via
  `switch_preflight` with read-only access to authoritative stopped state,
  before credentials or publication; bundle-memory does not implement it.
  The switch keeps frozen agreements, gives the target isolated credentials and
  passes the exact pair to plugin verification. Kitchen does not project
  history or infer Review compatibility.
- `plugins/`: independently pinned plugin sources.
  `plugins/bundle-memory.ts` compiles to `dist/plugins/bundle-memory.mjs`.
  It is not linked into the CLI. `src/kitchen/plugin.ts` verifies its bytes
  and runs the out-of-process protocol; neither the runner nor readback
  treats trusted code as sandboxed.
- `dist/` (ignored): development ESM and declarations from `tsc`, plus
  `dist/kitchen-0.1.0.mjs` from `scripts/bundle-esm.mjs`. The restricted
  linker uses Node's module parser to link only first-party compiler output.
  The package's `bin` names the single-file CLI; `exports` name the
  compiled library. The packaged guard uses the platform shell only for
  the final process replacement, not for argument or policy parsing.
- `test/`: compiled-output tests, including `test/kitchen/claims.test.js`,
  which drives the bundle; `test/unit/` includes targeted regressions and
  `test/qualify/` holds the separate heavy engine qualification suites.
- `docs/`: user contract, historical plans and qualification checklist.
  `kitchen-bootstrap.sh` is the offline installer template; it needs sealed
  digests to install a release. Use `.cache/` for local build fixtures and caches.
- `qualification/`: operator kit for the pending real-systemd VM run;
  the stand-in rehearsal verifies kit plumbing only.

- `src/errors.ts`, `src/lock.ts`, `src/inputs.ts`, `src/archive.ts`,
  `src/config.ts`: ports of the oracle modules of the same name, one to one.
- `src/pylike/`: typed strict JSON, Python encoders, Unicode tables, text,
  component-wise paths, limited regex helpers, shlex, URL split/unquote, bounded
  tar reader. Added with the first ported modules: `py.ts` (the Python value
  model, insertion-ordered dicts, modelled exception classes), `pyjson.ts`
  (`json.loads` with hooks and CPython's limits), `pathlib.ts`, `codec.ts`
  (UTF-8 error handlers, UTF-16/32, filesystem encoding, strict base64),
  `datetime.ts` and `tarfile.ts` (the read path of Python's `tarfile`; the
  older `tar.ts` stays the strict reader for extraction). USTAR and a conservative per-file PAX subset are supported;
  unsupported tar extensions refuse. YAML belongs to the later spawn phase.
- `src/io/`: Linux descriptor-pinned no-follow reads, private atomic writes,
  fsync and tree manifests; explicit platform-flock child runner; redacting
  child runner. The platform tool is injectable and still needs role-side pins.
- `CONTRACT.md`: v1 draft with N1 clarified. B1 and B2 retain their later owners.
- The retired Python engine and migration runners remain in Git at
  `4eaee6d72938b2c9f24d0f48bbe01c414adfa78a`. Builds and tests work from
  a source snapshot. Historical paths in evidence and build identities are data.
- `test/fixtures/deploy/` contains the sample configuration and stand-ins for
  cook, systemctl and systemd-analyze. `test/corpus/` exercises TypeScript
  deployments against the original synthetic records.
- `test/differential/` compares standard library behavior with live CPython.
  The engine-specific helper samples and per-function digests of 32,101
  generated cases are frozen in `test/vectors/`. Changing the generators
  requires an independent review of the new expectations.
- `test/mutants/` retains the TypeScript mutation runners and historical results.
  `docs/legacy-commit-map.golden` records migration provenance.
  `PORTING.md` maps frozen public symbols to current TypeScript exports and guards.

## Tooling index

The tracked `scripts/` tools, by purpose:

- Build and check: `scripts/build` (old publication smoke fixture),
  `scripts/bundle-esm.mjs`, `scripts/install-offline.sh`,
  `scripts/check-offline-install.sh`, `scripts/check-public.sh`,
  `scripts/check_public.py`.
- Port evidence uses `scripts/porting-map.py`, `scripts/check-port-ready`,
  `scripts/qualify`, `scripts/export-vectors.py`, `scripts/unreachable-note`
  and `scripts/unicode-tables.py`.
- Lifecycle fixtures: `scripts/kitchen-e2e.mjs`,
  `scripts/kitchen-fetch-e2e.mjs`, `scripts/kitchen-new-e2e.mjs`,
  `scripts/kitchen-upgrade-e2e.mjs`, `scripts/kitchen-install-e2e.mjs`,
  `scripts/kitchen-agent-cli-e2e.mjs` (Codex provisioning and CLI-free API providers),
  `scripts/kitchen-real-codex-e2e.mjs` (opt-in real Codex binary witness).
- Historical rehearsal/takeover: `scripts/rehearse.mjs`,
  `scripts/rehearse/cook-keep`, `scripts/rehearse/systemctl-readonly`,
  `scripts/takeover.mjs`, `scripts/takeover/systemctl-guard`.

## Offline commands

Use pinned Node v24.14.0 first on PATH (package metadata keeps Node >=24). The compiler is TypeScript 5.9.3 with the
Node 24.19.2 typings (and their dependency, undici-types 7.24.6), pinned by
sha512 in `package-lock.json`. Install them from a directory holding the three
sealed tarballs; no registry is contacted and no install script runs:

```
scripts/install-offline.sh /path/to/typescript-pins
npm run typecheck
npm run build
```

The installer also switches off npm's update notifier, audit and fund lookups;
`--offline` alone leaves the notifier free to query the registry on a fresh
cache. `scripts/check-offline-install.sh /path/to/typescript-pins` is the
regression check: it runs the installer in a scratch copy with a fresh cache and
an emptied environment under `strace -f -e trace=network`, and fails on any IPv4
or IPv6 socket call, loopback and DNS included.

`npm run build` deletes `dist/` and recompiles, so stale output cannot satisfy a
test; `npm test` builds first. `npm test` is the fast suite, `npm run qualify`
the heavy one; see "Compatibility checks" below. `scripts/build` is a different thing: it adds the
older publication smoke fixture to `dist/` and must run after `npm run build`.
`test/public-syntax.ts` still exercises the publication gate on TS syntax, and
`npm run check:public:dist` applies the gate to every compiled file.
`scripts/unicode-tables.py` regenerates `src/pylike/unicode.ts`.

```
node --test test/unit/*.test.js test/kitchen/claims.test.js
python3 -m unittest discover -s test/unit -p 'test_*.py'
python3 scripts/check_public.py --range main --history-blobs
python3 scripts/build
python3 scripts/check_public.py test/public-syntax.ts dist/kitchen-scaffold.mjs
npm run check:public:dist
```

The historical module readiness gate can remain red while evidence is open.
`scripts/build` is only a publication smoke fixture; use `npm run build`
for the executable bundle. The offline compiler install is not evidence
for offline Host preparation (see [Known limits](kitchen-cli.md#known-limits-in-010)).

## Publication and limitations

The generic gate scans the working tree and all unique historical text blobs,
not just commit metadata. A scratch denylist including historical author names
rejects preserved identities/content; there is no publication clearance and no
push. No private denylist is committed and diagnostics never print matched values.

Historical port evidence: W1: float literals overflowing to infinity, including `1E400`, refuse in both
JS and the oracle shim. Fuzzing is evidence, not proof of full Python float
formatting parity. Node 24 production runtime, actual platform tool digests,
real Ansible `combine`, cook execution, independent replay of every scenario,
complete named-check mutants, and review approval remain unverified/unmet.
At that milestone, only engine modules 1–5 had been ported.

## Compatibility checks

Run `npm test` for the unit suite, deployment corpus and sampled helper checks.
Run `npm run qualify` for the full standard library generators, recorded
engine samples, generated module cases and production archive limits.
The archive checks exercise CPython's tar reader and compare the TypeScript
engine with the stored module outcomes.

- `npm run qualify` needs one Node binary for each version of
  `STEPWISE_RUNTIMES` and fails before it runs anything if one is missing:
  `python3 scripts/qualify --node /path/to/22.23.3/bin/node --node
  /path/to/24.14.0/bin/node`, or the same list in `KITCHEN_QUALIFY_NODES`,
  separated by colons. It prints one line a step with its duration, checks
  that the compiled output is the same under every Node, and writes one log a
  step to `.cache/qualify`.
- Run it before a change of the reader, of its defaults or of the pinned Node
  is called done. The full helper differential sees what the sampled one can
  miss: it is what found, in the closing step, that the `tar` kind judged its
  listings without the production byte budget.
- **Nothing runs it implicitly.** `package.json` defines no install, prepare
  or pack hook, and `scripts/install-offline.sh` installs with
  `--ignore-scripts`; `test/unit/package.test.js` holds both. No file of the
  role starts kitchen or any of its tests.
- The two mutant sets judge the tests, not the port, and are not part of
  either command; they are in the list below.

```
python3 test/differential/ts_port.py run
python3 test/differential/port_primitives.py run
python3 test/differential/port_large.py --check
python3 test/differential/port_budget.py --check
python3 test/mutants/ts_mutants.py run --check
python3 test/mutants/reader_mutants.py run --check
python3 scripts/porting-map.py --check
python3 scripts/check-port-ready
```

The last command prints what was ruled and fails on what is still owed. A
mutant that is not killed and an input on which the port differs from the
oracle block until a ruling names them; a ruled mutant is listed under its
classification (`test/mutants/ts-reviewed.golden`) and is never counted as
killed. A mutant of the archive reader has no classification: it is killed
or it blocks. The command stays red while a finding is open, while a number
is proposed and not approved, and while no delta review is recorded as passed
with the commit it read. It cannot record the review of the commit it runs
on. So it asks git what was committed after the reviewed commit: a later
commit that changes anything but `docs/` and `test/port-rulings.golden`
blocks, as work no recorded review has read. The closing step
(`06ee0cc..05298e9`, the approved defaults of D4 and what follows from them)
had no delta review: the record holds the technical owner's bounded technical
acceptance of it, as that and not as an independent review, and the check
passed at the commit that recorded it. At this commit it is red on one line
again: the deploy corpus (`test/corpus/`, below) was committed after
`05298e9` and neither a review nor that acceptance has read it. Finding F4 is
printed as ruled and not fixed: what D4 leaves of it is residual risk of the
trusted-input version.

## Deploy corpus

See [the corpus guide](../test/corpus/README.md) for the recorded deployment
cases, the stand-ins and the limits of the comparisons.
