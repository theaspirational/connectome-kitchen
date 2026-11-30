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
- `oracle/`: history-preserved engine/tests/scripts; boundary references and
  fixture inputs are added in an ordinary commit. The phase-2 history is
  filtered through `f0d40741`, with all retained blobs unchanged. The working
  engine is frozen at `a49b5dc` except for the reviewed cook commit constant.
  Historical manifests, mutations and C replay use the original adapter bytes;
  the freeze check reverses exactly the authorized pin substitution and
  verifies the resulting digest. Working test fixtures use neutral noreply identities.
- `oracle/commit-map.golden`: all 46 main commit mappings through `f0d40741`. Tests resolve the
  two historical baselines through this map. `PORTING.md` is generated: it maps
  each public symbol of a ported module to its TS line and each fail-closed
  inventory row of those modules to its TS guard; every other symbol is marked
  oracle-only.
- `test/differential/`: tagged recorder/decoder (B3), pure-A replay, tar scenario
  runner, CPython property generator. `oracle/shim/kitchen_v1.py` adapts plan,
  apply and baseline spawn; verify/recover/cutover are unavailable at this freeze.
- `test/mutants/`: exact-anchor guard-site mutation runners and results, plus
  named observable-effect mutants. `scripts/check-module-ready` refuses completion
  while coverage gaps remain. All 203 semantic names are source-anchored and have
  independent mutants; 200 are killed, one is killed only with a crash-only
  vector and two stay open. `phase1-summary.golden` is authoritative; the
  older `combined-summary.golden` preserves the first slice baseline.
- `scripts/inventory-sites`: globs all engine/adaptor files and checks all 74
  rows. Branch-only rows 14, 43–46 are unavailable on this baseline. The chosen
  line matcher finds 585 sites, seven reviewed helper exemptions, no uncovered
  sites. The committed site manifest reproduces the same 585 against original
  a49 source; `docs/site-count-erratum.md` corrects the plan's 586/579 prose
  total to 585/578, plus the same seven helpers.

## Tooling index

The tracked `scripts/` tools, by purpose:

- Build and check: `scripts/build` (old publication smoke fixture),
  `scripts/bundle-esm.mjs`, `scripts/install-offline.sh`,
  `scripts/check-offline-install.sh`, `scripts/check-public.sh`,
  `scripts/check_public.py`.
- Port and oracle evidence: `scripts/porting-map.py`,
  `scripts/check-port-ready`, `scripts/check-module-ready`, `scripts/qualify`,
  `scripts/inventory-sites`, `scripts/site-manifest`,
  `scripts/export-vectors.py`, `scripts/summarize-phase1`,
  `scripts/unreachable-note`, `scripts/unicode-tables.py`.
- Local history rehearsal: `scripts/filter-history.py`,
  `scripts/verify-history.py`.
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
the heavy one; see "Two test commands" below. `scripts/build` is a different thing: it adds the
older publication smoke fixture to `dist/` and must run after `npm run build`.
`test/public-syntax.ts` still exercises the publication gate on TS syntax, and
`npm run check:public:dist` applies the gate to every compiled file.
`scripts/unicode-tables.py` regenerates `src/pylike/unicode.ts`.

```
node --test test/unit/*.test.js test/kitchen/claims.test.js
python3 -m unittest discover -s test/unit -p 'test_*.py'
python3 -m unittest discover -s oracle/tests
python3 scripts/inventory-sites
python3 scripts/verify-history.py --source /path/to/local/source
python3 scripts/check_public.py --range main --history-blobs
python3 scripts/build
python3 scripts/check_public.py test/public-syntax.ts dist/kitchen-scaffold.mjs
npm run check:public:dist
python3 scripts/check-module-ready
```

The historical module readiness gate can remain red while evidence is open.
`scripts/build` is only a publication smoke fixture; use `npm run build`
for the executable bundle. The offline compiler install is not evidence
for offline Host preparation (see [Known limits](kitchen-cli.md#known-limits-in-010)).
The historical oracle commands below reproduce port evidence, not the
0.1.0 VM qualification.

Extract against a **fresh local clone** of the original source at `a49b5dc`, with
its remotes removed. Keep that clone and all generated records under ignored
scratch. The unmodified historical tests need their source-layout fixtures.

```
python3 test/differential/record.py --source /path/to/scratch/baseline --out .cache/recording
python3 scripts/export-vectors.py .cache/recording
python3 test/differential/replay_a.py --modules oracle/module_utils --vectors .cache/recording/functions.jsonl
python3 test/mutants/oracle.py --source /path/to/scratch/baseline --recording .cache/recording --out .cache/mutations
python3 test/mutants/replay.py --anchors .cache/mutations/anchors.golden --vectors .cache/recording/functions.jsonl --results .cache/a-results.golden
python3 test/mutants/invisible.py
```

Recorder tests that patch internals are explicitly listed rather than silently
promoted to independent A vectors. Full raw records and initial tar snapshots
remain private ignored scratch; only the portable canonical subset is committed.
All 279 recorded B scenarios remain pending independent conversion/replay
through the contract shim. Of the 60 recorded C entries, which are patched
cook-error calls, 49 are reproduced through the unpatched adapter and 11 cannot
be produced by any contract request; `docs/phase1-unreachable.md` lists every
B and C entry with its reason. The precise audit
and residual raw nondeterminism are in `docs/phase1-replay-limits.md`.
Tests and subprocess captures are not automatically conformance vectors.

For history rehearsal, clone locally into a new scratch repo, remove remotes,
check out `main` at `f0d40741`, then run `scripts/filter-history.py --repo <clone> --tip f0d40741`.
It refuses a dirty/already-filtered checkout, preserves metadata/topology, keeps
only the approved paths, and records `commit-map.json` beside the clone. The
source repository is never rewritten. In-flight branches were intentionally not
included because the coordinator explicitly requested main through f0d40741 for phase 2. The gate is based on f0d40741, while phases 0–1 remain a49b5dc.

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

## Phase-1 continuation

Guard kills increased from 165 to **296/573**. **277 remain unreviewed**; the
committed equivalence waiver list is deliberately empty. The 154 committed
negative vectors pass with zero mismatches/runtime errors and independently
kill 155 guard-site mutants; these overlap prior unit kills. Errors and timeouts
are never kills. The 151,885-case exploratory builder is byte-reproducible from
the preserved recording (also checked with a different Python hash seed), not
from a fresh legacy extraction. A fixture collision detected during minimization
was repaired and its exploratory results discarded before final counting.

Additional offline reproduction (the original `.cache/kitchen` is preserved
outside this nested repository):

```
python3 scripts/site-manifest --source /path/to/local/source
python3 test/differential/guard_vectors.py replay --vectors test/vectors/guard-negative.golden
python3 test/mutants/guard_vectors.py --anchors test/mutants/guard-anchors.golden --vectors test/vectors/guard-negative.golden --out .cache/guard-reproduction
python3 test/mutants/named_effects.py
python3 test/mutants/guard_vectors.py --anchors test/mutants/named-guard-anchors.golden --vectors test/vectors/guard-negative.golden --out .cache/named-reproduction
python3 test/mutants/named_checks.py
python3 scripts/summarize-phase1
python3 scripts/check-module-ready
```

To reconstruct the large exploratory corpus, use `guard_vectors.py build
--recording ../recording-v2/functions.jsonl --out .cache/exploratory.golden`.
For bounded legacy retries, derive covering tests from `coverage.golden`, then
run `test/mutants/extend.py --source ../baseline --anchors <anchors> --out
.cache/legacy-reproduction --max-trials 8`. The committed guard anchors retain
the original three candidates, not the full coverage-derived candidate list;
see the dispatch report for the exact preparation command.

## Phase-1 deficit slice

`scripts/check-module-ready` is still red; `test/mutants/phase1-summary.golden`
has the current counts:

| Measurement | Count |
| --- | ---: |
| Guard-site mutants | 573 |
| Killed (clean evidence) | 564 |
| ... of these with ordinary evidence | 557 |
| ... of these only by a Python-only witness (shown apart) | 7 |
| Waived as equivalent or unreachable, each with a written justification | 4 |
| Killed only by a crash-only kind-A vector (separate category) | 3 |
| Unreviewed, each with a written analysis | 2 |
| Named checks killed | 200 of 203 |
| ... of these leaning on a Python-only witness | 1 |
| Named checks killed only with a crash-only vector (separate category) | 1 |
| Named checks open | 2 |
| C entries replayed through the unpatched adapter | 49 of 60 (11 unreachable) |
| B scenarios replayed | 0 of 279 |

The two unreviewed guards sit in methods whose mutant can only crash and which
no module-level function reaches, so no function-level vector exists for them.
One open name has the same mutation as one of those guards; the other protects
a check that an earlier audit on the same words always subsumes, and a name
cannot be waived.

What this slice added:

- **Purpose-built killing tests** (`test/unit/test_guard_*.py`), one area per
  file, mapped to exact mutants in `test/mutants/purpose/*.golden`. A kill is a
  solo run that passes unmutated and fails, without an error, on the mutant.
- **Site-level named mutants** (`test/mutants/named_sites.py`). A named check
  is killed only when every one of its site mutants is, and two names may not
  share a mutation. Names cannot be waived.
- **Waivers** (`test/mutants/equivalence-waivers.golden`), one written
  justification per guard-site mutant, class `equivalent` or `unreachable`
  only. Repeated justification text is refused.
- **Crash-only kind-A vectors** (`test/vectors/crash-only.golden`,
  `test/mutants/crash_only.py`). Some mutants can only turn a declared refusal
  into a Python runtime error. They are counted separately as
  `killed-kind-A-crash-only`, never in the clean killed total, and the
  readiness gate keeps its own blocking line for them until the category is
  accepted in review.
- **Unresolved notes** (`test/mutants/unresolved.golden`): written analysis for
  what is neither killed, waived nor crash-only. These stay blocking.
- **C replay** (`test/differential/replay_c.py`) and the per-entry B/C
  accounting in `docs/phase1-unreachable.md`.
- **Observed calls per B record** (`test/differential/scenario_calls.py`,
  `test/vectors/scenario-calls.golden`): how often each recorded test method
  called an entry point and which commands it built a `Deployment` with. The
  accounting words its reasons from these facts, and a record that differs
  from its group gets its own reason. Nothing is patched; no status changes.
- **Python-only witnesses, shown apart** (`test/mutants/portable.py`). Eight
  purpose-built tests give their function an input that no JSON document
  decodes to (a `UserDict`, an `OrderedDict`, a look-alike object, a `str`
  subclass, a one-shot iterator, an integer key, a patched reader). They are
  clean unit-test kills of the Python oracle, declared under `python_only` in
  `test/mutants/purpose/*.golden`. The summary counts the mutants and names
  that have no other evidence separately, and the readiness gate prints them
  in a `NOTE` line; whether they suffice is a review decision. One of the
  eight inputs, the integer key, is expressible in the tagged `$mapping`
  encoding: `test/vectors/guard-portable.golden` holds that vector and its
  mutant counts as ordinary evidence.

```
python3 test/mutants/named_sites.py
python3 test/mutants/guard_vectors.py --anchors test/mutants/named-site-anchors.golden --vectors test/vectors/guard-negative.golden --out .cache/named-site-reproduction
python3 test/mutants/purpose.py run --check
python3 test/mutants/crash_only.py build --check
python3 test/mutants/crash_only.py run --check
python3 test/mutants/portable.py build --check
python3 test/mutants/portable.py run --check
python3 test/mutants/sweep.py verify --anchors test/mutants/guard-anchors.golden --results test/mutants/sweep-results.golden --out .cache/sweep-verify
python3 test/mutants/sweep.py verify --anchors test/mutants/named-site-anchors.golden --results test/mutants/named-site-sweep-results.golden --out .cache/named-sweep-verify
python3 test/mutants/assemble.py
python3 test/differential/replay_c.py run --cook-source /path/to/local/cook/clone
python3 test/differential/replay_c.py relocated --cook-source /path/to/local/cook/clone
python3 test/differential/replay_c.py shim-mutants --cook-source /path/to/local/cook/clone
python3 test/differential/scenario_calls.py
python3 scripts/unreachable-note
```

`purpose.py try --area AREA --id MUTANT --test TEST` runs one pair without
writing anything. `sweep.py search` runs every frozen test against a mutant and
confirms each failing test on its own. The C replay needs a local clone that
holds the reviewed cook commit, and a checkout path the engine accepts as a
deployment root (no whitespace or special characters); without either the
command exits 3 and counts nothing. Its golden does not depend on the checkout root or the interpreter
path: `relocated` reruns the gate from three second roots to show that (one of
them longer than a `#!` line, one with the interpreter in a directory with a
space). `shim-mutants` also checks that a broken engine in the selected
oracle prevents every build.
`docs/phase1-replay-limits.md` lists the four host values it names instead of
hashing. `scenario_calls.py` re-observes all 279 recorded test methods and
takes about two minutes; methods that skip on the host are reported as not
compared.

## Modules 1–5: errors, lock, inputs, archive, config

Plan section 3.1, modules 1–5, ported from the oracle at `a49b5dc`.
`docs/port-notes.md` has the details: how each Python/JavaScript divergence of
plan section 3.2 is handled, what the oracle does that the plan did not list,
the lazy imports, where the port deliberately differs from the oracle (D1,
D2, D3, D4), the runtime the gzip reader is tied to, the memory the archive
reader needs and the budgets that bound it, the rulings on those points, the
backlog and what is still open.

- **Differential.** `test/differential/ts_port.py run` calls the oracle live on
  every vector and the TS port on the same input at the same paths, and compares
  canonical outcomes. Vectors: the committed guard-negative and crash-only
  vectors of these modules, `test/vectors/port.golden` (hand-written
  inputs, outcomes written by the oracle through `ts_port.py build`) and a
  generated perturbation corpus that is not stored. `--recording` and
  `--exploratory` add the private recorded calls and the phase-1 exploratory
  corpus. `test/differential/port_primitives.py run` fuzzes each
  Python-semantics helper against CPython.
- **Unit suite.** `test/unit/port.test.js` replays the committed vectors on the
  compiled port, one test per vector, without Python.
  `test/unit/port-lazy.test.js` covers the lazy imports.
  `test/unit/test_ts_port.py` checks that the committed corpus, the mutant
  anchors, the recorded results, the named divergences and `PORTING.md` are
  current.
- **Mutants.** `test/mutants/ts_mutants.py run --check` applies every anchor of
  `test/mutants/ts-anchors.golden` to a scratch copy of `src/`, compiles it and
  replays the committed vectors; `ts-results.golden` records the outcome per
  mutant and `ts-unkilled.golden` the written analysis of each one that is not
  killed. Guard-site and named-check ids are those of the oracle mutants.
  None of those mutants is in the archive reader. Its own set is
  `test/mutants/reader_mutants.py run --check`: each mutant removes or weakens
  one check of `src/pylike/tarfile.ts` or of the manifest-name test, and must
  fail the reader's unit files or the helper differential
  (`reader-results.golden`). None of them is ruled; one that is not killed
  blocks.
- **Large archives.** `test/differential/port_large.py --check` builds an
  archive of 4.1 GiB and four with a long-name or pax block at the metadata
  limit of 2^28 bytes (D3) and one byte above it, asks both engines, and
  bounds the port's peak memory. The limit lies above the byte budget of D4,
  so `archive_manifest` refuses all four without reading the block (at the
  limit under D4, above it under D3); the reader lists a block of exactly the
  limit only under a byte budget raised to it, which the harness also does.
  `test/qualify/port-large.test.js` runs it (about a minute); it is part of
  `npm run qualify`, not of `npm test`.
- **Admission budgets (D4).** The tar reader counts metadata bytes, pax
  records, sparse numbers and members over one listing and refuses an archive
  that would pass a budget: 2^24 bytes, 2^21 records, 2^16 numbers, 2^17
  members, approved for the success path on trusted input
  (`test/port-rulings.golden`, ruling D4). `test/differential/port_budget.py
  --check` meets each budget at its production value from three sides in both
  engines, with the port at exactly the heap limit the budgets are sized for
  (`test/qualify/port-budget.test.js` runs it, about a minute and up to
  0.6 GiB; part of `npm run qualify`). In the fast suite,
  `test/unit/port-tar-budgets.test.js` holds each budget from both sides
  under budgets of a few units and calls `archive_manifest` at each of the
  four production values, and the kind `tarbudget` of the helper differential
  runs sampled.
- **Heap.** The reader refuses to list under a V8 heap limit
  (`heap_size_limit`) below 2,048 MiB. Node's default is above that in a unit
  of 4 GiB of memory or more (2,096 MiB on 22.23.3, 2,240 MiB on 24.14.0), so
  there nothing is needed. In a smaller unit the default is lower: the suites
  need `NODE_OPTIONS=--max-old-space-size=2048` there, and kitchen itself
  such a flag on its command line. The role was not changed.
- **Input.** The budgets are a first-version contract for archives that come
  from a trusted source and are checked against their pinned digest before
  they are parsed. That is a precondition on the caller, to be confirmed at
  catalog integration (`test/port-rulings.golden`, ruling C1).
- **Runtime.** The gzip reader steps Node's zlib through a call that is no
  documented interface. It runs on Node 24.14.0, the pin of
  `oracle/versions.yml`, and on 22.23.3, the development host's, and refuses
  any other (`test/unit/port-runtime.test.js`). `engines.node` (`>=24`, from
  the approved plan) is wider; the reader is the narrower of the two.
- **Rulings.** `test/port-rulings.golden` quotes the rulings received on the
  divergences, on the mutants that are not killed, on the reproduced oracle
  behaviours and on plan risk R6, with the obligations and the backlog that
  follow from them. `test/differential/r6_combine.py --ansible <lib> --check`
  reproduces the R6 comparison against an ansible-core source tree.

### Two test commands

| Command | What it runs | Measured on the development host |
| --- | --- | --- |
| `npm test` | builds, then `node --test test/unit/*.test.js`: the unit and regression tests. Budgets of a few units, each production budget once through `archive_manifest`, and the helper differential sampled (`--scale 0.05`) | about 8 s, 2,079 tests, on either Node |
| `npm run qualify` | for each verified Node: typecheck, build, the unit suite, the boundary vectors of `test/qualify` (`port_large.py`, `port_budget.py`: archives of 4 GiB, the limit of D3, every budget of D4 from three sides at its production value), and the helper and module differentials in full | about 6 minutes for both Nodes, about 1 GiB resident at most (the oracle on a block of 2^28 bytes) |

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
python3 test/differential/ts_port.py run --no-generated --recording /path/to/recording/functions.jsonl --exploratory .cache/exploratory.golden
python3 test/differential/port_primitives.py run
python3 test/differential/port_large.py --check
python3 test/differential/port_budget.py --check
python3 test/differential/port_divergences.py --check
python3 test/differential/r6_combine.py --ansible /path/to/ansible-core/lib --check
python3 test/mutants/ts_mutants.py run --check
python3 test/mutants/reader_mutants.py run --check
python3 test/mutants/shadowed_repository.py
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

`test/corpus/` runs whole deployments through the Python oracle and keeps
what came out as goldens: the merged configuration, the plan, the files,
links and units an apply leaves, the adapter's call of cook, the calls of the
service manager, and the refusals met in practice. The modules still to port
(catalog, deploy, cook, spawn) are ported against these. The steps already
ported are compared with the oracle on the same files; `npm test` does that
for two synthetic cases (`test/unit/corpus.test.js`). Cook, the service
manager and file ownership are stand-ins, and `test/corpus/README.md` says
what a golden therefore does not show. A corpus of real deployments is built
with `corpus.py import-layer` and is kept, with its goldens, outside this
repository.
