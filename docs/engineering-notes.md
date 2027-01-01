# Engineering notes

Engineering notes for contributors.

The slice-2 CLI builds and runs locally. **It is not release-qualified**:
the [disposable VM run](../qualification/README.md) is pending. The port and
oracle notes further down record earlier milestones, not release status.
The tools and test runners use Node. The optional OKFy initialization still uses
its pinned CPython. The CLI has no npm runtime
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
- `windows/`: what the zip for Windows has beside the program, made by `scripts/build-windows.mjs`: the installer, its `README.txt` and the
  PowerShell connector.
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
- `test/fixtures/deploy/` contains the sample configuration and stand-ins for
  cook, systemctl and systemd-analyze. `test/corpus/` exercises TypeScript
  deployments across install locations. `test/qualify/` tests the archive
  reader under production resource limits.
- `test/mutants/` contains the optional TypeScript reader mutation runner.
  The original migration scripts and comparison data remain available in Git
  at `4eaee6d72938b2c9f24d0f48bbe01c414adfa78a`. The current checks work
  from a source snapshot.

## Tooling index

The tracked `scripts/` tools, by purpose:

- Build and check
  `scripts/bundle-esm.mjs`, `scripts/install-offline.sh`,
  `scripts/check-offline-install.sh`, `scripts/check-public.sh`,
  `scripts/check-public.mjs`.
- `src/kitchen-store.ts` builds into `dist/kitchen-store.mjs` for packaging
  and installation. `scripts/kitchen-store` is the administrator launcher.
- `scripts/install-bun.sh` installs the verified Bun release that
  `kitchen-bootstrap.sh` offers when the machine has no Bun new enough.
- `scripts/qualify.mjs` runs the multi-runtime checks.
  The Unicode tables are frozen in `src/pylike/unicode.ts`.
- Lifecycle fixtures: `scripts/kitchen-e2e.mjs`,
  `scripts/kitchen-fetch-e2e.mjs`, `scripts/kitchen-new-e2e.mjs`,
  `scripts/kitchen-upgrade-e2e.mjs`, `scripts/kitchen-install-e2e.mjs`,
  `scripts/kitchen-agent-cli-e2e.mjs` (a template whose Host runs the Codex CLI, and CLI-free API providers),
  `scripts/kitchen-real-codex-e2e.mjs` (opt-in real Codex binary witness),
  (both wait for the words of the interview before rc.6 and for the sign-in of the Codex CLI, so they need a change before they run again;
  `test/unit/kitchen-chatgpt-login.test.js` and `test/unit/kitchen-chatgpt-update.test.js` hold what is there now),
  `scripts/kitchen-host-git-e2e.mjs` (the Git-form Host on a disposable stand).
- `scripts/build-release.mjs` (with `scripts/release-template.mjs`) makes a release of this checkout for macOS (Apple silicon) or Ubuntu from an unpacked
  Linux one: the Host, its stack and OKFy from checkouts of their commits, the recipe and the questions from the template's
  repository, Kitchen and its plugin from this one, and for macOS the platform binaries of the same versions. `connectors/`: the launchers it puts into the Shell
  and Telegram packages, which are the same bytes on both systems. `connectors/browser` and `connectors/computer`: the two connectors that only a release has, each a
  small MCP server of this repository around Playwright MCP or CuaDriver, with the limits that the agent cannot move. `programs.json` beside each pins what it drives. What ships beside them:
  `scripts/macos/install-prerequisites.sh`, `scripts/macos/kitchen-store` and `scripts/macos/README.md`, and
  `scripts/ubuntu/install-prerequisites.sh` and `scripts/ubuntu/README.md`.
  `--profile-step <n>`: the builds given to people since that Linux one, this one included. An agent updates from a trial build only to a higher profile version.
- `scripts/install.sh` is the one command for both systems. `scripts/build-installer.sh` writes the release's name and the
  digests of its two archives into it, so it is made last and published with them.
- `.github/workflows/install.yml` (`.github/`) runs `test/install/service.sh` on GitHub's Macs and on Ubuntu: an agent's
  whole life as a service, the same steps under launchd and under systemd, from a clean machine (on Ubuntu from the
  published release) through chat, Shell, a crash, a refused start and updates that are cut off, fail and succeed, to its
  removal; then a terminal agent that becomes a service. `test/install/connectors.mjs` runs the two connector packages
  without an agent. `test/install/browser.mjs` and `test/install/computer.mjs` do the same for the browser, with hostile pages, and for Computer Use.
  `test/install/screen.sh <release>` runs both in an installed agent on a machine with a screen, with a model that stands in.
  What the two systems name differently is in `src/io/platform.ts`; launchd in place of systemd is `src/io/launchd.ts`.
- The CLI tests keep the reference manager policy in `scripts/takeover/systemctl-guard`.
  The pre-CLI migration runners and private corpus importers were retired.

## Offline commands

The build runs on Bun 1.5.0 or newer; the tests and the offline installer use pinned Node v24.14.0, first on PATH
(package metadata keeps Node >=24). The compiler is TypeScript 5.9.3 with the
Node 24.19.2 typings (and their dependency, undici-types 7.24.6), pinned by
sha512 in `package-lock.json`. Install them from a directory holding the three
sealed tarballs; no registry is contacted and no install script runs:

```
scripts/install-offline.sh /path/to/typescript-pins
bun run typecheck
bun run build
```

The installer also switches off npm's update notifier, audit and fund lookups;
`--offline` alone leaves the notifier free to query the registry on a fresh
cache. `scripts/check-offline-install.sh /path/to/typescript-pins` is the
regression check: it runs the installer in a scratch copy with a fresh cache and
an emptied environment under `strace -f -e trace=network`, and fails on any IPv4
or IPv6 socket call, loopback and DNS included.

`bun run build` deletes `dist/` and recompiles, so stale output cannot satisfy a
test; `npm test` builds first. `npm test` is the fast suite, `npm run qualify`
the heavy one; see "Compatibility checks" below.
`test/public-syntax.ts` still exercises the publication gate on TS syntax, and
`npm run check:public:dist` applies the gate to every compiled file.

```
node --test test/unit/*.test.js test/kitchen/claims.test.js
node scripts/check-public.mjs --range main --history-blobs
node scripts/check-public.mjs test/public-syntax.ts dist/kitchen-0.1.0.mjs
npm run check:public:dist
```

Verify offline Host preparation separately (see [Known limits](kitchen-cli.md#known-limits-in-010)).

## Publication and limitations

After building, the generic gate uses the compiled Kitchen config reader. It scans the working tree and all unique historical text blobs,
not just commit metadata. A scratch denylist including historical author names
rejects preserved identities/content; there is no publication clearance and no
push. No private denylist is committed and diagnostics never print matched values.

## Compatibility checks

`npm test` exercises the TypeScript implementation and the packaged CLI.
The deployment tests check the transition to a new release, build reuse and
the adapter contract.

`npm run qualify` builds and tests under every Node version listed in
`STEPWISE_RUNTIMES` in `src/pylike/tarfile.ts`. Set `KITCHEN_QUALIFY_NODES`
to a colon-separated list of those executables. Logs go to `.cache/qualify`.
To run just the archive tests after building, use
`node --test test/qualify/*.test.js`. Node streams the compressed inputs.
Node checks the manifest, file count, error conditions, heap and peak memory
directly, including a 4 GiB stream with a damaged CRC.

See [the corpus guide](../test/corpus/README.md) for deployment fixtures and
the limits of the stand-ins.
