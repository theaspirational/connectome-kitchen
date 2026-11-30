# Kitchen CLI: plan for building an agent with bundle-memory on clean Linux

Status: **historical proposal**, written against `85804c7`. For the implemented slice, see [Kitchen CLI](../kitchen-cli.md).

## 0. What was read, and what was not

| Source | Read? | Notes |
| --- | --- | --- |
| This repo at `85804c7`: `src/`, `CONTRACT.md`, `README.md`, `docs/approved-plan.md`, `docs/port-notes.md`, `scripts/takeover.mjs`, `scripts/rehearse.mjs`, `scripts/takeover/systemctl-guard`, `oracle/library/connectome_release.py`, `oracle/versions.yml`, `oracle/defaults/agent.yml`, `test/corpus/synthetic.py` | yes | `dist/` is not committed (`npm run build` makes it); the exports were read in `src/` |
| The `connectome_kitchen` role and the trial deployment's playbook, variables and input pins | **no** | Not part of the reviewed sources |
| OKFy, membrane, chronicle, context-manager, connectome-host sources | **no** | Not in this repository. Everything this plan says about their formats is marked *inferred* |

So the "role" column of section 1 cannot use the role itself. What it uses instead:

- the oracle's Ansible module, which is what the old role (`connectome_agent`) calls
  (`oracle/library/connectome_release.py:9-47`), and the approved plan's account of that role's tasks
  (`docs/approved-plan.md` §5.1–5.4);
- the two runners in this repo, which do what a caller of `dispatch` has to do around it today:
  `scripts/takeover.mjs` (a first install as well as a takeover, `check|prepare|verify|start`) and
  `scripts/rehearse.mjs` (`install_only`).

**Inference I:** the `connectome_kitchen` role drives the TS engine through
`dispatch`/`envelope`/`adapter_command`. I assume it does around `dispatch` roughly what `takeover.mjs` does: merge
the layers, check the pinned inputs, hand over the recipe bytes, guard the service manager, and call `plan` and then
`apply` with a `phase`. I also assume that it places Node, Bun, the cook checkout, the host repository and the archives
on the host, and writes the secrets file. Wherever a row below says "role (inferred)", it rests on this assumption.

## 1. The operations: what the engine covers, what sits around it today, and what the CLI must take over

The engine's only entry point is `dispatch` (`src/engine.ts:68-121`). It takes two commands, `plan` and `apply`
(`src/engine.ts:22-25`), and `apply` takes `phase: prepare|activate|both` (`src/engine.ts:72-75`). The current CLI
refuses everything and exits with status 2 (`src/cli.ts:4-8`). `verify`, `readback` and `remove` are not engine
commands; `CONTRACT.md:60` names `verify` as a future command composed from pieces.

### 1.1 `plan`

| | |
| --- | --- |
| Engine | `dispatch('plan')` runs `Deployment` in check mode without taking the lock (`src/engine.ts:93-105`). `prepare()` in check mode validates paths and ownership, reads the recipe payload, and returns `changed`, `build_dir`, `secret_names` and `plan` without writing (`src/deploy.ts:900-921`). The `plan` object holds the state directory, the secrets file, the budgets, the activation mode and the framework and host-dependency provenance (`src/deploy.ts:707-743`). `activate()` in check mode returns `changed` only (`src/deploy.ts:1379`, `:1401`). The build name is `sha256(canonical({spec, cook: [ADAPTER_CONTRACT, …words]}))` (`src/deploy.ts:594-597`, `src/engine.ts:83-88`, `src/cook.ts:58`) |
| Around it today | **Runners (read):** refuse to run as root and check the account and home (`scripts/takeover.mjs:244-247`). Merge the four layers (`:248`, `src/config.ts:51`). Require `XDG_RUNTIME_DIR` (`:258`). Check first-install preconditions: no other build, no `current`, no unit, enable link or drop-in (`:266-272`). Hash every pinned input against its digest (`:304-311`). Hand over the recipe bytes as `operator_files` (`:318-325`). Put the service manager behind a guard (`:329`, `scripts/takeover/systemctl-guard`). Compare the engine's build name with the expected one (`:439-444`). **Old role (via the plan):** a check-mode module call plus a debug task (`docs/approved-plan.md` §5.3). **Role (inferred):** the same as the runners |
| CLI must take over | Translate the declaration into the request (§3.4). Verify every input against the declaration's digest before the engine reads it. Check the host prerequisites (§4.1). Plan the memory pack: absent, so it would be created from `memory.pack.source` at `memory.pack.commit`, or present, so it would be verified only. Report the build name and whether `prepare` or `start` would change anything. Writes nothing, not even the receipts directory (the receipt goes to stdout only, or to `--receipt`) |

### 1.2 `prepare`

| | |
| --- | --- |
| Engine | `apply` with `phase: prepare` takes the per-root flock (`src/engine.ts:100-105`; `src/io/host.ts:32-48`, `/usr/bin/flock`). `prepare()` (`src/deploy.ts:900-951`) validates paths and the state directory, which must be 0700 and owned by the account (`:647-665`). It requires the secrets file to exist, as a 0600 regular file in a 0700 directory (`:675-690`, called at `:903`), even when no secret is declared. It loads the ownership manifest, reuses a build whose `.prepared` matches (`:908-913`), and otherwise discards its own incomplete build (`:928-932`). It records the build in `state/ownership.json` before cook runs (`:937-938`), writes `deployment.json`, runs the adapter (`:943-946`), checks the activation plan, and writes `.prepared` last (`:948-949`). The adapter (`src/cook.ts:284-437`) checks the cook checkout against the pin and the reviewed tree (`:118-134`, `COOK_COMMIT` at `:32`), passes cook a five-name environment (`:59`, `:102-105`), gives Bun an empty cache of the build's own and sweeps old ones (`:387-393`, `src/isolation.ts:26-52`), refuses a build that shares an inode with another (`:395`), and validates cook's lock, layout, components and host-dependency identity (`:396-433`) |
| Around it today | **Runners:** set umask 022 (`scripts/takeover.mjs:538`). `rehearse.mjs` writes a placeholder secrets file under the declared names when none exists (`scripts/rehearse.mjs:195-199`). After cook, count files shared with other builds (`scripts/takeover.mjs:463`). **Role (inferred):** place Node, Bun, the cook checkout (`bin/cook`), the connectome-host repository or bundle, and the framework and host-dependency archives at the paths the request names; write the real secrets file. **Network:** cook's `bun install` needs it. The rehearsal measured this: in a namespace with no network interface the install failed, missing six package manifests (`docs/port-notes.md`, "What the rehearsal found", first row; backlog B26) |
| CLI must take over | Lay out the inputs from a verified input set (§4.2) and create the secrets file `{}` when it is absent and the deployment declares no secret (mock mode). Create the memory pack and store when they are absent (§5), under the same root lock. Make cook's install work offline (§4.3, depends on B26). Set the umask and heap: Node 24.14.0 is required by the archive reader (`src/pylike/tarfile.ts:363-369`, B10), and units under 4 GiB need `--max-old-space-size=2048` (B14) |

### 1.3 `verify`

| | |
| --- | --- |
| Engine | No command. Read-only pieces exist: `plan` (above); `_lock()` re-reads and validates the lock against the configuration, pins, framework and dependency provenance, state path and installed recipe (`src/deploy.ts:829-893`); `_activation_plan()` checks external servers, units, the previous release and artifact ownership (`:1327-1359`); `_health()` for `install_only` checks the pointer, unit files, the drop-in's environment file as the manager reports it, that the unit is inactive, and runs `systemd-analyze --user verify` (`:1030-1046`) |
| Around it today | **Runners:** `takeover.mjs verify` checks that the secrets file gives every declared name as one line of text and that the environment file would be the one `start` writes, reporting names and yes or no only (`scripts/takeover.mjs:188-215`). It takes a value-free inventory of each build before and after (`:348-376`). **Old role:** `health`/`mcp` tasks (`CONTRACT.md:60`, citing the private branch). **Role (inferred):** none for memory |
| CLI must take over | A composed, read-only `verify` that must pass before the first model call (§5.3): engine state (plan `changed: false`, lock valid, build prepared); host prerequisites; the secrets view; the memory pack (exists, history contains the source commit, DNA hash, OKFy policy, usable git identity in the agent's environment, no credentials in the pack's Git config); the store (exists, owned by the account, mode 0700, separate from the pack); and the provider mode (mock unless declared). Exit 3 (§2.2) when something is not green |

### 1.4 `start`

| | |
| --- | --- |
| Engine | `apply` with `phase: activate` (`src/engine.ts:108`, `src/deploy.ts:1362-1446`). It checks that the supplied secrets are exactly the declared names (`:1370-1378`), takes an optional `check_activation` hook (`:1381`), and returns `changed: false` with health when nothing differs (`:1404-1408`). Otherwise it writes `secrets.env` and the secret files, the `current` pointer and the unit artifacts, then `daemon-reload` and `restart` (`:1300-1324`), then health: `is-active` and the environment-file check (`:1047-1056`). On any failure it restores the previous release, or on a first install removes what it installed, and reports a closed diagnostic (`:1423-1444`) |
| Around it today | **Runners:** refuse to start an unprepared build: `plan` must say `prepare.changed == false` (`scripts/takeover.mjs:452`). A first install uses `phase: activate` and a `check_activation` that allows exactly one unit from `managed-units` and the four artifacts of `WantedBy=default.target` (`:406-421`, `:454`). The guard allows only `daemon-reload`, `restart UNIT` and, on a first start, `stop UNIT` (`scripts/takeover/systemctl-guard`). **Old role:** controller-side secret lookup, then the activate module call with `no_log` (`docs/approved-plan.md` §5.3) |
| CLI must take over | Run `verify` first, under the root lock, and refuse on anything not green. Then `apply activate`, never `both`: `start` never runs cook. Keep the first-start `check_activation` and guard semantics from `takeover.mjs`. Read secrets from `--secrets-fd` or the secrets file, never from the declaration. Optionally (Q-T3) have the unit re-run the memory check before each start (§5.3) |

### 1.5 `readback`

| | |
| --- | --- |
| Engine | No command. `plan` and its status keys (`src/deploy.ts:816-823`), `deployment.json` of the current build (`:826`, `:954-958`), the lock reader (`:829`) |
| Around it today | **Runners:** `target()` and `shown()`: pointer, unit link, drop-in, enable link, state directory, secrets file (mode and size only), bookkeeping, builds, and ten properties from `systemctl show` (`scripts/takeover.mjs:343-353`). **Role (inferred):** none beyond a debug of the receipt |
| CLI must take over | A read-only report that answers "what is deployed and what is it built from": current build and request id; pins and engines from `deployment.json` and the lock; host-dependency provenance; unit state; memory pack HEAD, DNA, identity and policy; the store's last Review boundary (Q-T5); and the last receipts. It writes nothing outside `--receipt` |

### 1.6 `remove`

| | |
| --- | --- |
| Engine | No command. The pieces exist: the rollback of a failed first install does exactly the unit half, `_remove(current)` and `_install(new Map(), units, build)` (`src/deploy.ts:1436-1439`), with `stop` of the retired unit (`:1304-1308`) and removal of only manifest-owned unit-directory artifacts (`:1310-1316`, `:1226-1234`) |
| Around it today | Nothing in the repo or the old role. **Role (inferred):** nothing |
| CLI must take over | A new engine method `retire()`, a TS addition not in the oracle and held by a corpus case. Under the root lock: stop the unit, remove the owned unit-directory artifacts and `current`, `daemon-reload`, and save the ownership manifest. Builds are kept by default (`--builds` removes the builds the manifest owns). The memory pack, the store, `state_dir` and the secrets file are **never** removed by kitchen; `remove` prints their paths |

## 2. CLI contract

### 2.1 Shape

```
kitchen <op> --decl <absolute path to agent.yaml> [--inputs <absolute dir>] [--secrets-fd <n>]
             [--receipt <absolute path>] [--human]
op ∈ plan | prepare | verify | start | readback | remove | synthetic-check
kitchen fetch --decl <agent.yaml> --inputs <dir>     (the only networked command; §4.2)
kitchen version
```

- No environment defaults, positional data or free-form commands. This keeps `CONTRACT.md` §2.1. `--inputs` defaults
  to the declaration's `inputs.dir`.
- Secrets never come through argv, the declaration or Git. They come as one JSON object on `--secrets-fd`, or from the
  declared `secrets_file`, which the engine reads in place (`src/deploy.ts:693-704`). In mock mode no secret is
  declared.
- `kitchen` refuses to run as root, and refuses a declaration whose `user` is not the effective account or whose
  `home` is not `$HOME`. This is the same rule as `scripts/takeover.mjs:244-247`.

### 2.2 Exit status

| Status | Meaning |
| --- | --- |
| 0 | done; `core.changed` says whether anything changed. For `verify` and `readback`: all checks green |
| 1 | refused or failed, with an error receipt: an engine diagnostic (`CONTRACT.md` §2.5) or a kitchen code (below) |
| 2 | unusable invocation or declaration (`E_CONTRACT`, `E_DECL`): nothing was read beyond the declaration |
| 3 | a check ran and is not green: `verify`, `readback` drift, `synthetic-check`. Nothing was changed |

Statuses 0–2 are `CONTRACT.md:26-29` unchanged. Status 3 is new, and it is what the runners use for their own refusals
(`scripts/takeover.mjs` header, "Exit status"). Here a refusal before the engine becomes status 1 with a kitchen code,
and status 3 means only "checked, not green".

New closed kitchen codes, in the same closed table rules as `src/errors.ts`: `E_DECL`, `E_INPUT_DIGEST`,
`E_INPUT_MISSING`, `E_HOST_PREREQ` (no linger, no `XDG_RUNTIME_DIR`, a tool missing), `E_NOT_PREPARED`,
`E_MEMORY_EXISTS` (a create was asked where a pack is), `E_MEMORY_DNA`, `E_MEMORY_POLICY`, `E_MEMORY_IDENTITY`,
`E_MEMORY_SOURCE`, `E_STORE`, `E_OFFLINE` (an install would need the network), `E_SYNTHETIC`. A code's meaning never
changes within a major version (`CONTRACT.md` §2.6).

### 2.3 Output

- **stdout:** exactly one JSON line, the receipt. **stderr:** nothing a caller may parse. With `--human`, a short text
  rendering goes to stderr. This is `CONTRACT.md:20-21`.
- **Receipt envelope** (illustrative; `//` marks comments, not JSON; a new contract beside `connectome.kitchen/v1`, which stays the engine's):

```json
{"contract": "connectome.kitchen-cli/v1", "op": "prepare",
 "core": {"changed": true, "request_id": "<64 hex>", "build_dir": "...",
          "engine": {"plan": {...}, "apply": {...}},     // the v1 receipts' `core`, unchanged
          "memory": {"pack": {"path": "...", "created": true, "head": "<40 hex>", "dna": "<hash>", "identity": "new-pack-service"},
                     "store": {"path": "...", "created": true}},
          "checks": [{"name": "memory.policy.direct_prefixes", "ok": true}, ...]},
 "meta": {"kitchen": "<version>", "kitchen_sha256": "<hex>", "decl_sha256": "<hex>", "node": "24.14.0"}}
```

  On failure, `core` carries `error_code`, `msg`, `op_stage` and whatever had already completed (the same rule as
  `CONTRACT.md` §2.4: a failure keeps `prepare` when prepare had succeeded).
- `--receipt <path>` writes the same bytes atomically with mode 0600.
- Every mutating op (`prepare`, `start`, `remove`) also keeps its receipt under `<root>/kitchen/receipts/NNN-<op>.json`,
  numbered and never overwritten, as the runners do (`scripts/takeover.mjs` header). No value, length or digest of a
  secret ever appears in a receipt or log (the rule of `secretsView`, `scripts/takeover.mjs:186-188`).

## 3. Declaration schema

### 3.1 Format

The engine has no YAML reader and no runtime dependencies (`README.md`, "YAML belongs to the later spawn phase"). Two
options; **Q-O1** decides between them:

- (a) For v1, accept JSON (which is valid YAML) and a strict block-YAML subset: maps, lists, plain and double-quoted
  scalars, no anchors, tags, merge keys or multi-documents. Kitchen writes this parser itself, with refusal vectors.
- (b) Vendor a pinned YAML library into the bundle.

Recommendation: (a). The declaration is a closed schema, and every unknown key is refused (`E_DECL`).

### 3.2 Schema (v1)

```yaml
schema: connectome.kitchen-agent/v1
name: example                      # ^[a-z0-9][a-z0-9-]{0,62}$ (src/deploy.ts:369-372); the unit is connectome-<name>.service
user: example                      # must equal the effective account
home: <absolute home>             # must equal $HOME; every path below must lie in it unless listed under paths.external
paths:                             # all absolute, canonical, no whitespace or specials (src/deploy.ts:993-1000)
  base: <home>/.local/share/connectome
  root: <home>/.local/share/connectome/example
  unit_dir: <home>/.config/systemd/user
  state_dir: <home>/.local/state/connectome/example      # outside root (src/deploy.ts:647-665)
  secrets_file: <home>/.config/connectome-secrets/example.json   # default as src/deploy.ts:609
inputs:
  dir: <home>/kitchen-inputs     # read-only for kitchen; the only place inputs are read from
pins:                                   # every pin: exact commit and/or exact digest. No ranges, no tags, no "latest"
  kitchen: {version: <semver>, sha256: <64 hex>}            # the bundle's own digest, checked by the bootstrap (§4.2)
  cook:    {commit: <40 hex>, input: cook.bundle, sha256: <64 hex>}   # HEAD = commit, and its tree = the tree of COOK_COMMIT (src/cook.ts:32, :131-132)
  host:    {commit: <40 hex>, input: connectome-host.bundle, sha256: <64 hex>}   # runtime.connectome-host; cook --ch-repo/--ch-ref
  node:    {version: 24.14.0, input: node-v24.14.0-linux-x64.tar.xz, sha256: <64 hex>}   # the reader's runtime (B10)
  bun:     {version: <x.y.z>, input: bun-linux-x64.zip, sha256: <64 hex>}
  packages:                             # host dependencies: cook --host-dependency (src/cook.ts:361), each verified by
    agent-framework:                    #   archive digest and package.json gitHead (src/archive.ts:242-265)
      {name: "@<scope>/agent-framework", version: <x.y.z>, commit: <40 hex>, input: agent-framework.tgz, sha256: <64 hex>}
    context-manager: {name: ..., version: ..., commit: ..., input: ..., sha256: ...}
    okfy:            {name: ..., version: ..., commit: ..., input: ..., sha256: ...}    # inferred to be an npm package of the host (Q-T1)
    membrane:        {name: ..., version: ..., commit: ..., input: ..., sha256: ...}    # inferred (Q-T1)
    chronicle:       {name: ..., version: ..., commit: ..., input: ..., sha256: ...}    # inferred (Q-T1)
  host_lock:  {input: host-packages.tar, sha256: <64 hex>}  # the rest of the host's packages, for offline install (§4.3, B26)
agent:
  mode: mock                        # default; `live` requires provider, model and declared secret names
  provider: mock                    # mock: no secret, no network, no model call
  model: mock
  system_prompt: "..."              # optional
  activation: start                 # start | install_only (src/inputs.ts:94)
  secrets: []                       # names only, ^[A-Z_][A-Z0-9_]*$ (src/deploy.ts:449-461); values never appear here
memory:
  pack:
    path: <home>/.local/share/connectome-memory/example/pack    # outside root, state_dir and store
    source: {input: memory-seed.bundle, sha256: <64 hex>, url: <public URL, recorded only>}   # a Git bundle in inputs
    commit: <40 hex>                # the initial pack's exact commit
    dna: <hash>                     # the expected DNA hash; algorithm per OKFy (Q-T2)
    identity:                       # applied to a NEW pack only (§5.2)
      name: "connectome-agent example"
      email: "example@agents.invalid"
  store:
    path: <home>/.local/state/connectome-memory/example/store   # separate from the pack
  policy:                           # what verify requires of the pack's OKFy policy (§5.1)
    direct_prefixes: [core/, notes/]
    memory_allowed: true
```

`<home>` stands for the literal absolute home: the engine expands `~` only in `base`, `root` and `unit_dir` (`src/deploy.ts:402-417`), and `state_dir` must be a canonical absolute path (`src/deploy.ts:603-605`).

Rules:

- **Exact pins only.** A commit is 40 lowercase hex characters and not all zeros, as `resolve_pins` already requires
  (`src/deploy.ts:477-497`). An archive digest is 64 hex characters (`src/archive.ts:93-131`). There are no defaults for
  any pin. Kitchen ships no "stock" AF or CM pin, and the runtime pins of `oracle/versions.yml` (Sylva's runtime) are
  neither defaults nor examples. The example declaration carries placeholder pins and fails `plan` with `E_DECL` until
  real ones are filled in.
- **Digests bind bytes in `inputs.dir`.** Each `input` is a file name relative to `inputs.dir`, with no `/` or `..`.
  Kitchen hashes it before anything reads it. A Git input is a bundle: its digest binds the file, and after the clone
  `rev-parse HEAD` must equal `commit`, the same check as `verify_cook` (`src/cook.ts:131`).
- **Credentials.** Every string in the declaration is passed through `credential_shaped` (`src/lock.ts:131`), and
  every URL through `repository` (`src/lock.ts:142`). A token-shaped value is `E_DECL`. `url` fields are recorded for
  provenance and never fetched by any op but `fetch`.
- **Mock is the default.** `agent.mode` is `mock` unless written otherwise. In mock mode `agent.secrets` must be empty
  and the provider must be `mock` (the shape the synthetic corpus case uses, `test/corpus/synthetic.py:151`).

### 3.3 What enters the build's name

All of `pins` except `kitchen`, together with `agent`, `name`, `paths.state_dir`, `memory.pack.path` and
`memory.store.path`, reach the engine's `spec` through `config`. They therefore enter the request id
(`src/deploy.ts:594-597`). `pins.kitchen`, `node.input` paths and the inputs directory do not, by ruling D5. A change
of memory paths therefore gives a new build. The memory **contents** (pack HEAD, store) are state, not build input, and
never enter the name.

### 3.4 Translation to the engine request

| Request key | From |
| --- | --- |
| `base`, `root`, `unit_dir` | `paths.*` |
| `layers` → `config` | kitchen builds a single final `config` (`CONTRACT.md` §2.3: `layers` or `config`), not four layers. `name`, `state_dir`, `secrets_file`, `activation`, `agent: {provider, model, systemPrompt}`, `modules: {memory: {settings: {pack, store}}}` (the key names are inferred, Q-T4), `cook: {host_repo: <inputs>/host.bundle, connector_state: {}, host_dependencies: [...from pins.packages, kind git_commit...]}`, `required_secrets` |
| `versions` | `{runtime: {connectome-host: pins.host.commit, agent-framework: pins.packages.agent-framework.commit, cook: pins.cook.commit}}` (`src/deploy.ts:477-497`); CM, OKFy, membrane and chronicle are bound by their `host_dependencies` records |
| `engines.cook` | `{entrypoint: <laid-out cook>/bin/cook, runtime: <bun>, bun: <bun>, node: <node>}` (`src/engine.ts:77-81`): the paths where kitchen laid out the verified inputs (§4.2) |
| `systemctl` | `[<absolute systemctl>, "--user"]`, behind kitchen's own guard (§6) |
| `operator_files` | empty: the adapter writes the recipe (no `recipe_file`) |

## 4. Clean Linux x64

### 4.1 Assumptions and what kitchen checks (`E_HOST_PREREQ`)

| Assumption | Check |
| --- | --- |
| x86_64 Linux with systemd and a user manager for the account | `uname -m`; `systemctl --user show -p Version` answers |
| Non-root account; units are user units in `~/.config/systemd/user` | effective uid ≠ 0; `unit_dir` under `home` |
| Linger enabled, so the unit runs without a login session and at boot (`WantedBy=default.target`) | `loginctl show-user <user> -p Linger` is `yes`. Enabling it needs root or polkit **once**, and kitchen does not do it (Q-O3) |
| `XDG_RUNTIME_DIR` set to the user manager's directory | as `scripts/takeover.mjs:258`. Without it `systemd-analyze --user verify` fails late (`docs/port-notes.md`, rehearsal findings) |
| Tools: `/usr/bin/flock` (`src/io/host.ts:32`), `git`, `systemctl`; optional `systemd-analyze`; `tar`, `xz`, `unzip` (or the bootstrap's extractor) for Node and Bun | present and executable; versions are logged, not pinned (B23, Q6) |
| **No `~/.gitconfig`** | nothing needs it. `verify_cook` passes its configuration with `-c` (`src/cook.ts:126`). Cook clones need no identity. The only commits are the agent's, in the pack, whose identity lives in the pack's `.git/config` (§5.2). The tests run with an empty `HOME` |
| **No machine-specific paths** | the declaration's paths must lie under `home` (or be listed in `paths.external`). The bundle contains no absolute path (`npm run check:public:dist` already gates `dist/`). The e2e test runs as a fresh account in a fresh container with only `inputs.dir` mounted |
| Memory at least 4 GiB, or the flag | the launcher passes `--max-old-space-size=2048` always (B14) |

### 4.2 Inputs: how an outside user gets them and how they are verified

```
inputs.dir/
  SHA256SUMS                      # sha256sum format, one line per file; itself pinned by the declaration's digests
  kitchen-<version>.mjs           # the bundled CLI and adapter (slice S8)
  node-v24.14.0-linux-x64.tar.xz  # from nodejs.org, digest from its SHASUMS256.txt, re-pinned in the declaration
  bun-linux-x64.zip               # from Bun's GitHub release
  cook.bundle                     # git bundle of cook at COOK_COMMIT
  connectome-host.bundle          # git bundle of connectome-host containing pins.host.commit
  agent-framework.tgz, context-manager.tgz, okfy.tgz, membrane.tgz, chronicle.tgz    # npm pack of each at its commit
  host-packages.tar               # §4.3
  memory-seed.bundle              # git bundle of the initial pack containing memory.pack.commit
```

- **Bootstrap.** Node cannot extract itself, so a POSIX `sh` script, `kitchen-bootstrap.sh`, small and published
  beside the bundle, does the first step. It runs `sha256sum -c` on Node and on the kitchen bundle against the
  declaration's digests, then extracts Node into `<base>/.kitchen/node/<sha256>/` and the bundle into
  `<base>/.kitchen/<sha256>/kitchen.mjs` (mode 0555), the placement of `docs/approved-plan.md` §5.2. From then on
  `kitchen` runs on that Node and verifies its own version (B10).
- **Layout.** `prepare` lays out Bun, cook and the host (clones of the bundles at their commits) under
  `<base>/.kitchen/inputs/<sha256>/…`. Each target is created only when absent and verified when present, and is
  digest-addressed, so two declarations share inputs safely.
- **Fetching for an outside user** is a separate, explicit step, and the only one that uses the network:
  `kitchen fetch --decl agent.yaml --inputs dir`. It downloads each input from its declared public `url` (or builds a
  bundle with `git clone --mirror` of the URL plus `git bundle create … <commit>`). It verifies each file against the
  declaration's digest and writes `SHA256SUMS`. A user without kitchen can do the same by hand: `curl` each URL,
  `sha256sum -c SHA256SUMS`, and `git bundle verify` each bundle. The declaration's digests, not the download source,
  are the authority. The trial deployment's input pins were not inspected.
- **Kitchen itself** is pinned by the bundle digest. Building the bundle from source at a commit is an alternative
  (`scripts/install-offline.sh` already installs the compiler offline), not the user path.

### 4.3 Offline install: the one hard gap (B26)

Cook's install is not offline today. Bun resolves the host's unpinned packages against the registry, and with the
adapter's empty per-build cache (ruling D6, `src/cook.ts:45-56`) it always asks. The rehearsal measured the failure
without a network. "Offline from ready inputs" therefore needs a decision with cook's owner (**Q-T6**). The options:

| Option | What it is | Cost / effect |
| --- | --- | --- |
| A (recommended) | `host-packages.tar`: the host's frozen lockfile and the package tarballs it resolves to, pinned by digest. The adapter extracts it, as a copy and not a link, into the build's own cache `ROOT/.bun-cache-REQUEST`, and cook runs `bun install --frozen-lockfile --offline` | a cook change (pass the flags) and a new adapter contract `kitchen-cook-adapter/3` (every build renamed once, as D6). It also makes builds reproducible from the request, which closes B26. Isolation still holds: the cache is the build's own and removed afterwards (`src/isolation.ts`) |
| B | a loopback registry mirror served from the inputs | no cook change, but a server process and an open port during `prepare` |
| C | a prebuilt, digest-pinned build tree | no cook at build time. This contradicts "build from pins with the existing engine" |

Until this is decided, `prepare` gets an `--allow-network` switch. Without the switch, kitchen runs cook inside
`unshare -rn` where available and reports `E_OFFLINE` when the install needs the network, so the gap is visible and
not silent. *Inference:* the switch is acceptable as a temporary step; that is part of Q-T6.

## 5. Bundle-memory

Nothing in the engine knows memory today. Formats below are inferred from the task body; the open questions are
marked.

### 5.1 `prepare`: create the pack, never overwrite one

Under the root lock, after the input checks and before cook (cook does not need the pack):

1. **Path checks.** `pack.path` and `store.path` are absolute and canonical, lie under `home`, have no symlink in
   their ancestors (`check_ancestors`, `src/deploy.ts:121`), and do not overlap each other, `root`, `state_dir`,
   `unit_dir` or `inputs.dir`.
2. **Pack is present** (any directory entry at the path, empty directories included; Q-T7): it is **never written**.
   Go to verify (§5.3). The receipt says `created: false`.
3. **Pack is absent.** Clone `memory-seed.bundle` into a sibling temporary directory `<path>.kitchen-new-<random>`
   (0700). Check out `memory.pack.commit` and require `rev-parse HEAD` to be that commit. Remove the bundle remote, or
   set `origin` to the declared public `url`, which has no credential. Check DNA and policy on the temporary copy, and
   set the service identity in its `.git/config` (§5.2). Then, still under the lock and after `lstat` shows the target
   still absent, `rename(2)` it into place. `rename` would replace an empty directory, which is why step 2 counts an
   empty directory as present. On any failure the temporary directory is removed and nothing is at `pack.path`.
4. **DNA.** Compute the pack's DNA with OKFy's own definition (**Q-T2**: which files, which hash, which command) and
   require it to equal `memory.pack.dna`. Mismatch: `E_MEMORY_DNA`.
5. **OKFy policy.** Read the pack's policy (*inferred* to be a file in the pack; its path and format are part of
   Q-T2). Require `direct.prefixes` to contain `core/` and `notes/`, and Memory to be allowed. Anything else:
   `E_MEMORY_POLICY`. Kitchen never edits the policy.
6. **Store.** If absent, create it with mode 0700. If present, require a directory owned by the account with mode
   0700 (`E_STORE`), and never write into it. *Inference:* the store is chronicle's directory and the Review boundary
   lives there (Q-T5).
7. **Marker.** Record what kitchen created in `<root>/state/memory.json`: pack path, source commit, DNA and created
   time. This is how `readback` distinguishes "created by kitchen" from "adopted", not a claim that kitchen may
   overwrite the pack.

### 5.2 Git identity

- **Existing pack:** kitchen never writes its config. Its identity must be *usable*: `git -C <pack> config user.name`
  and `user.email` both resolve to non-empty values in the environment the unit gives the agent. That means
  `HOME=<home>`, no `~/.gitconfig` assumed, and `GIT_CONFIG_NOSYSTEM` unset, so it is measured with the unit's own
  environment. If they do not resolve: `E_MEMORY_IDENTITY`, with a hint to set them in the pack's `.git/config` by
  hand. Kitchen never "fixes" an existing pack.
- **New pack only:** kitchen writes `user.name` and `user.email` from `memory.pack.identity` into
  `<pack>/.git/config`, and nothing global. The documented defaults, used when the declaration leaves `identity` out,
  are `connectome-agent <name>` and `<name>@agents.invalid` (**Q-O2**: the actual service values). `.invalid` is
  reserved (RFC 2606), so no real mailbox is implied.
- **No tokens in Git:** verify refuses a pack whose `.git/config` holds a credential-shaped URL or a `credential.*` or
  `http.*.extraheader` key (`credential_shaped`, `src/lock.ts:131`).

### 5.3 `verify` before the first model call

`verify` runs the memory checks without writing: the pack exists; `merge-base --is-ancestor <commit> HEAD`; DNA
(Q-T2: the DNA of HEAD or of the seed); policy; identity as in §5.2; the store; no credentials. It also runs the engine
and host checks of §1.3. `start` always runs `verify` first and refuses on anything not green, so a kitchen-driven
start never reaches a model call on a bad pack. In mock mode there is no model call at all.

The gap: systemd restarts the unit by itself (`Restart=on-failure`, and boot via linger), and those starts bypass
kitchen. Two ways to close it (**Q-T3**):

- (a) The engine's drop-in also carries `ExecStartPre=<node> <kitchen.mjs> verify --memory-only --decl <path>`. This
  changes the drop-in bytes for declarations that opt in (`src/deploy.ts:1275-1277`), a TS-only extension like D5 that
  enters the request id;
- (b) the host checks its own pack at startup. That needs OKFy and host support, outside kitchen.

Recommendation: (a), because it is under kitchen's control and testable here.

### 5.4 The synthetic check: Review → OKFy note commit → stored Review boundary

A separate op, `kitchen synthetic-check --decl`. It is never part of `start`, never touches the real pack or store,
and runs in mock mode only:

1. Copy the pack (`git clone --no-hardlinks` of the real pack, keeping its identity config) and an empty store into a
   scratch directory under `<root>/kitchen/synthetic/<random>`.
2. Run the prepared build's launcher once, with `DATA_DIR`, the pack and the store pointed at the scratch copies and a
   scripted mock provider that triggers one Review. *Inferred:* the host can run one bounded turn and exit (Q-T8:
   which entry point, or which mock fixture, makes the host do one Review and stop).
3. Require exactly one new commit in the scratch pack. Its parent is the old HEAD, it touches only `notes/` (within
   `direct.prefixes`), and its author and committer are the pack's identity.
4. Require that the store records a Review boundary equal to that commit (*inferred*: chronicle keeps the last
   reviewed commit; Q-T5 asks for its record format).
5. Remove the scratch directory. The receipt lists the three facts. Anything else: exit 3 with `E_SYNTHETIC`.

## 6. Failure, rollback and idempotence

| Op | Writes | On failure | Run twice |
| --- | --- | --- | --- |
| `plan` | nothing | nothing to take back | same receipt |
| `prepare` | inputs layout (digest-addressed), pack and store when absent, the build | Inputs: per-target temporary directory and rename, otherwise removed. Pack: temporary directory removed, nothing at the path (§5.1). Build: no `.prepared` is written, and the next `prepare` discards only its own incomplete, manifest-owned build (`src/deploy.ts:925-932`). A Bun cache a killed run left is swept by the next cook run (`src/isolation.ts:42-52`). `current`, units and secrets are not touched | `changed: false`: the build is reused (`src/deploy.ts:908-913`), the pack and store are verified and not written |
| `verify`, `readback`, `synthetic-check` | nothing (the synthetic check writes only its scratch directory, removed at the end) | nothing to take back | the same result unless the world changed |
| `start` | `secrets.env`, secret files, `current`, unit artifacts, one restart | the engine restores the previous release and restarts it, or for a first install stops and removes what it installed (`src/deploy.ts:1423-1444`). The receipt says whether the restore succeeded (`ActivationFailed(step, cause, restored)`, `src/deploy.ts:81-93`). A failed `verify` gate writes nothing | `changed: false` with health (`src/deploy.ts:1404-1408`) |
| `remove` | unit artifacts, `current`, the manifest; builds only with `--builds` | every step is an owned-artifact removal (`src/deploy.ts:1226-1234`), and a missing owned unit link is treated as gone (`:1185-1189`). A failure leaves a manifest that matches what is left, and running `remove` again finishes the job | `changed: false` |

Further rules:

- **One lock.** Every mutating op holds the root's flock (`src/engine.ts:100-105`) for its whole duration, memory
  included. So does `verify` when `start` calls it, so nothing can change between the check and the activation.
- **Guarded service manager.** Kitchen ships the guard of `scripts/takeover/systemctl-guard`. `prepare` may only use
  `is-active`/`show`. `start` may also use `daemon-reload` and `restart <unit>`, plus `stop <unit>` on a first start.
  `remove` may use `stop <unit>` and `daemon-reload`. A refused call is exit 97 and becomes an engine refusal.
- **No silent repair.** Bad modes, foreign files and an unusable identity are refused, never repaired. This is the
  engine's rule ("not repaired", `src/deploy.ts:662`, `:688`).
- **Release rollback** is running `start` with the previous declaration: same request id, build reused, pointer
  switched back (`docs/approved-plan.md` §5.4). The memory pack is not rolled back; it is the agent's history.

## 7. Implementation slices

Estimates are in implementation hours, including tests but not review. Each slice ends with
`npm test` green and its own tests added.

| # | Slice | Tests | Est. |
| --- | --- | --- | --- |
| S1 | CLI skeleton: argument parser, exit statuses, receipt envelope, `--receipt` (atomic, 0600), receipts directory, umask, root refusal, Node self-check (B10), heap flag | unit: every status; one stdout line; nothing on stdout on status 2; no secret in output (a canary secret on the fd); `package.test.js` extended to `bin` | 4 |
| S2 | Declaration: strict YAML subset and JSON, closed schema, pin and digest rules, credential refusal, translation to the v1 request | golden declaration → request; one refusal vector per rule; a placeholder-pin example refused; `oracle/versions.yml` runtime pins are not referenced by the source (a grep test) | 7 |
| S3 | `plan` and `prepare` on the engine: input verification and layout, secrets-file bootstrap for mock mode, host prerequisites, the guard | through the corpus seams (stand-in cook, `test/corpus/ts_driver.mjs`): first install from nothing in a scratch home; second `prepare` gives `changed: false`; a wrong input digest gives `E_INPUT_DIGEST` before the engine; a killed run (cook stand-in that dies) followed by `prepare` succeeds; the `test_takeover.py` cases ported | 7 |
| S4 | Memory: pack create and verify, identity, DNA, policy, store, marker | scratch Git repos and bundles: new pack created and identity in `.git/config` only; existing pack untouched (byte inventory before and after, as `inventory()` in `takeover.mjs`); empty directory refused; DNA mismatch; policy without `notes/`; Memory disallowed; existing pack without identity refused with `HOME` empty; a credential URL in the pack refused; failure in the middle of a create leaves nothing | 8 (+ depends on Q-T2) |
| S5 | `verify`, `start`, `readback`: composed checks, the `verify` gate under the lock, first-start `check_activation`, secrets on the fd | the `test_takeover.py` first-start and take-back cases on the CLI; `start` on an unprepared build gives `E_NOT_PREPARED` with nothing written; `start` after a bad pack gives exit 1 with nothing written; `readback` exits 3 on a modified unit file | 7 |
| S6 | `remove`: engine `retire()` as a TS addition, plus a corpus case | corpus case "install, start, remove, remove": unit artifacts gone, builds, pack, store and state kept; `--builds`; foreign file in `unit_dir` refused | 5 |
| S7 | Offline: input manifest, `kitchen fetch`, cook under `unshare -n`, `E_OFFLINE`; then option A once Q-T6 is answered (adapter `/3`, `adapter_contract.py` record) | `prepare` under `unshare -rn` with prepared inputs gives a build; `strace -f -e trace=network` shows no inet socket (as `scripts/check-offline-install.sh`); `fetch` refuses a digest mismatch | 6 + cook work (Q-T6) |
| S8 | Synthetic check | with a stand-in host that makes one note commit and writes a boundary: green; no commit → exit 3; a commit outside `notes/` → exit 3; wrong author → exit 3; boundary ≠ commit → exit 3; real pack untouched in every case. Against the real host once Q-T8 is answered | 6 (+ host) |
| S9 | Packaging and the clean-machine end-to-end: single-file bundle (CLI and adapter), `kitchen-bootstrap.sh`, `check:public` on the bundle | a fresh container, fresh non-root account, empty `HOME` (no `~/.gitconfig`), linger on, no network, only `inputs.dir` mounted: `plan → prepare → verify → start → readback → synthetic-check → remove` in mock mode, then a second run that is all `changed: false` | 8 |
| S10 | Docs: README section, example declaration with placeholder pins, `CONTRACT.md` CLI section | doc lint (`check_public`) | 2 |

Total: about **60 hours**, plus cook work for offline install (Q-T6) and host work for the synthetic check (Q-T8), which
are outside this repo. Order: S1 → S2 → S3 → S4 → S5 is the first usable path (an agent with memory in mock mode,
online). S6–S9 can then run in parallel. S7's option A and S8's real run wait on their questions.

Not in the slices, carried as risk: `deploy.ts` and `cook.ts` have no mutants or hostile vectors (B19). Using the CLI
on declarations that are not ours needs that work first.

## 8. Open questions

### For the owner

- **Q-O1** Declaration format: a strict YAML subset written in kitchen (recommended), a vendored YAML library, or JSON
  only for v1?
- **Q-O2** The service Git identity for new packs: name and email. Is `<name>@agents.invalid` acceptable?
- **Q-O3** Linger needs root once. Is that a documented prerequisite of the outside user (recommended), or should
  kitchen offer a `sudo loginctl enable-linger` hint only?
- **Q-O4** Where do outside users get inputs: public URLs per input (GitHub releases for kitchen, Node, Bun; tarballs
  for the packages; bundles for host, cook and the seed pack), or one published inputs archive per release with its
  `SHA256SUMS`?
- **Q-O5** Can read access to the role be granted for a follow-up pass? This plan could not read the `connectome_kitchen` role
  or the trial deployment's playbook, variables or input pins (section 0).

### For the technical owner

- **Q-T1** Are OKFy, membrane and chronicle npm dependencies of connectome-host at the pinned commit, so that cook's
  `--host-dependency` can replace them? Cook refuses an undeclared one (`E_HOST_DEPENDENCY_UNDECLARED` in
  `CONTRACT.md` §2.5). Or are they separate components?
- **Q-T2** DNA: what is hashed (the seed commit's tree, `core/` only, a manifest file?), with which algorithm and by
  which command? And where and in which format does the OKFy policy (`direct.prefixes`, Memory allowed) live in the
  pack?
- **Q-T3** Verify before *every* start (a kitchen `ExecStartPre=` in the drop-in, which changes the drop-in bytes) or
  only before kitchen's own `start`?
- **Q-T4** How the host is told the pack and store paths: recipe `modules.memory.settings` keys, environment names, or
  host defaults under `DATA_DIR`?
- **Q-T5** The store: is it chronicle's directory, and what is the record of a stored Review boundary (so that the
  synthetic check and `readback` can read it without the host)?
- **Q-T6** Offline install (B26): option A (frozen host lockfile and package set, cook flags, adapter `/3`), B or C? A
  needs a cook change.
- **Q-T7** Is an empty directory at `pack.path` "an existing pack" (refused, recommended), or may kitchen create into
  it?
- **Q-T8** Which host entry point or mock fixture makes the built agent perform exactly one Review and exit, for the
  synthetic check?
- **Q-T9** For an existing pack: must its HEAD descend from `memory.pack.commit`, or is the declared commit only the
  seed for new packs?
