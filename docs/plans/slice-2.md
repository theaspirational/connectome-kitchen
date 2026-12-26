# Kitchen slice 2: make the README true

Status: **plan, revision 4**. It was written against `cb1a1cb` (the README the owner approved) and revised after the
independent reviews of revision 1 (`3e57df7`), revision 2 (`a59236f`) and revision 3 (`3602b12`). Nothing here is
implemented. Slice 1 (`00175f0`, [docs/kitchen-cli.md](../kitchen-cli.md)) is the starting point. The older
[plan](kitchen-cli.md) is historical and is cited only where it already settled a question.

The goal: every atomic claim of `README.md` is true of the code, and each claim has exactly one sub-slice that signs
it off (§5). The README can then go to `main` after the last sub-slice. A few README sentences could not be proved,
or contradicted each other or the README's own examples. They are reworded, and every edit is listed in §5.3. No
other README text changes. Kitchen is general-purpose, and nothing in the core assumes a particular agent type. The
memory-specific code of slice 1 becomes the first **template plugin**, the same kind of plugin any other agent type
would provide.

Design rule: choose the smallest design that makes each claim true **and testable**. Where the honest answer is a
smaller scope, the scope is cut and §6 says so.

## 0. This revision

### 0.1 What changed against revision 3

This revision changes only what the third review (of revision 3, `3602b12`) asked for, and keeps everything it
accepted (§9.3 maps each finding):

- **fetch beside an absent store removes only its own scratch** (§2.12 F4, F5, F8, crash boundaries). A sibling
  `.<leaf>.kitchen-new-*` directory may be another fetch's live scratch or an unrelated directory, and nothing beside
  an absent store can prove otherwise, so it is never removed, only listed (`scratch_not_owned`). A run removes
  exactly the entries it created, checked by device and inode, never recursively;
- **every input is validated for its role on the verified bytes, cache hit or not** (new step F6a), before the first
  publication. A present object's digest and name say nothing about the role it was validated for;
- **resume before the stopped checkpoint needs what a fresh R1 needs, plus the running invocation R1 approved**
  (§2.15 R1.3, R2.1, R3): the full manager checks including `DropInPaths`, no pending reload, and the journaled
  `InvocationID` and `MainPID`. A reload is never stop permission;
- **kitchen's secret policy is opt-in** (§2.11): safe opened-file I/O applies to every route, and the name, size and
  mode rules only to kitchen's own reads and to an engine `Deployment` given `EngineOptions.kitchen_secrets`. Valid
  unopted engine replays (a file destination distinct from its input name, a short direct value) stay valid;
- the owning acceptances of 2c, 2d, 2g, 2i, 2j and 2k, the C12a prerequisite and 2k's remote-access seam are
  corrected as the review listed them (§9.3). 2i joins the oracle-control list.

### 0.1a What changed against revision 2

This revision is a plan, not the implementation. For each finding of the second review it either corrects the design
where the design itself was wrong, or states the invariant the code must hold and puts the reviewer's discriminating
test into the acceptance of the sub-slice that owns it, so that sub-slice's own review enforces it. §9.2 maps each
finding to its sections. In short:

- the release policy is **not** a key of the cook spec. `deployment.json` stays exactly `{config, pins}`, as the
  adapter requires (`cook.ts:159`, `:296`). The policy id enters the request id through a `Deployment` constructor
  option that both naming routes pass, and a binding record outside the build lets `verify --local` recompute the
  build's name from `deployment.json`, the cook identity and the policy (§2.7);
- a start of a stopped unit always comes after this activation's own `daemon-reload`, and is reported as a change. A
  rollback from a stopped deployment **stops the running candidate** through the guard, confirms it positively
  stopped, and checks the previous release in the stopped state (§2.14);
- `retire` is journal first: the journal written before any effect holds the verified artifact set, and recovery
  reconciles each journaled artifact narrowly. A new stop is never sent on a stale manager view (§2.15);
- the secrets file has a defined `{}` placeholder for descriptor mode, with verification statuses; the parsed map
  reaches the locked verification as well as the activation; the engine reads the old `secrets.env` through the
  bounded reader; fd 0 is `/dev/null` for every op, so the engine's direct `subprocess.run` cannot inherit it;
  cleanup deletes only from builds proven to be the engine's (§2.11);
- an upgrade check must return a **positive, attributable compatibility result** for the requested transition. An
  empty or irrelevant result fails (§2.9, §2.14);
- state inventories are taken **before** the template's check and compared through publication. Readback copies keep
  the mode bits the frozen manifest hashes. The milestone follows the template owner's decided semantics (O16, §2.10);
- `fetch` publishes the template object, binds observation records to the source, builds an absent store in one
  private scratch so a refusal creates nothing, validates content (credential scan) before publication, and has a
  reuse rule for replays (§2.12);
- the sub-slice DAG is aligned with each sub-slice's tests (§4), and the oracle controls are re-run where engine
  options are added (2c, 2j, 2k).

### 0.1b What changed against revision 1

Revision 1 had sound pieces: disjoint layer ownership, the byte digest of the template manifest, hashing the exact
plugin source that Node runs, no-replace state initialization owned by the core, and the split between unsupported
and not reached. The review showed that the joins between those pieces were not designed. This revision designs them.
§9 maps each finding of the review to the sections that resolve it. In short:

- inputs live in a **content-addressed store** (`objects/<sha256>/<name>`). That ends same-name conflicts and makes
  upgrades and rollbacks safe. Template files default to the **template repository itself**, so the README's example
  can be fetched (§2.2, §2.3, §2.12);
- `fetch` has an all-input preflight, a per-store lock, private staging, a single publication point and stated crash
  boundaries (§2.12);
- a **release policy** (resolved declaration, plugin, agreements, provenance) enters the build's identity. `current`
  then names exactly one policy, and the engine's own pointer switch and rollback become the policy's commit and
  rollback points (§2.7);
- `start` never starts an old unit before it applies a new release. Every activation validates its exact artifact
  set. `remove` proves the whole managed artifact set and the service manager's view of the unit before its first
  stop (§2.14, §2.15);
- the path of secret values is closed end to end: reserved names, a scrubbed process environment, `env -i` in front
  of the unit's local check, one opened-bytes reader, a scrubber on every output, and a value map handed explicitly
  through to the engine (§2.11);
- the plugin protocol has one closed request and one closed result per hook. Readback hooks see copies only, the
  request travels on stdin (nothing persistent), and there is a fixed table of failure words (§2.8, §2.9, §2.10);
- state resources have a component grammar, a generic origin proof for every kind, a marker on `data_dir`, a
  multi-resource transaction and a frozen-list binding (§2.4);
- the sub-slices are re-split into 14 rounds along independently testable boundaries (§4). The README ledger is
  one-to-one (§5).

### 0.2 Decisions recorded

These are decided, not open. §7 gives each one with its consequences.

| # | Decision | By |
| --- | --- | --- |
| O1 | v1 is changed in place. Slice-1 declarations, markers and installed local checks are cut over by an explicit fresh deployment. Old deployments are left running and untouched until then | coordinator (owner delegated) |
| O2 | A plugin runs out of process. That gives crash and protocol isolation and is **not** a security sandbox. Plugins and their pinned dependencies are trusted code with the account's rights, and the user docs say so | coordinator |
| O3 | The first plugin lives in this repository | coordinator |
| O4 | Ownership is disjoint. A template never sets tools, paths or identity | coordinator |
| O5–O11, O14 | The reviewer's qualified version of each recommendation (§7) | coordinator |
| O12 | One profile per template | template owner |
| O13 | Logical credential names stay in the template and are bound by file or descriptor. Values are never exposed to a plugin | template owner |
| O15 | The agreed bytes of frozen seed files may be set before the first start. After launch, changing `agreed` is a separate, explicit change made while stopped. It never lets kitchen rewrite live state or reseed mutable state. A mismatch blocks start and explains the difference | template owner |
| O16 | Milestone metadata is read **only** from kitchen's verified copy of the stopped unit's state, bound to that copy's inventory digest, and never through a loader that might repair or write the store. A present record means only "the milestone was recorded in that snapshot", not note writes, recall quality or live state. A readable snapshot with no record is `not_observed`. Evidence that is unreadable or unverifiable (a stale, wrong-release or malformed record included) is `unknown`. `unsupported` is only for an undeclared capability. Readback exits 0 with `unsupported`, `not_read`, `not_observed` or `unknown` when every performed check is green (replaces revision 2's wording) | template owner |
| A1–A6 | The reviewer's additional decisions, each with the safest simple option (§7.2) | coordinator |

### 0.3 Words used with one meaning

These words mean exactly this, in the plan, in `docs/kitchen-cli.md` and in receipts.

- **Writes nothing** (`plan`, `verify`, `verify --local`): kitchen and the children it starts create, modify and
  remove no file anywhere. A plugin's hooks are trusted not to write (O2). The conformance suite checks the shipped
  plugin. The receipt goes to stdout. The one exception is the `--receipt <path>` copy, and only when the operator asks for it.
- **Read-only** (`verify`, `readback` with respect to agent state): the live state resources and `data_dir` are
  opened for reading only, or not at all. `readback` may create and then remove a private scratch directory for its
  copies under `<root>/kitchen/`.
- **Nothing changed** (a refusal): nothing is **published**. Published means a durable path that another op reads:
  an object, `SHA256SUMS`, a state resource or its marker, a release record, a build, a unit artifact, `current`.
  Private scratch may have existed and has been removed by the run that created it, or, after a crash, is journaled
  for recovery or left unpublished for the operator (§2.12). A refusal still prints its receipt. It keeps a numbered
  receipt only where `<root>/kitchen/receipts/` already exists, and a refusal never creates that directory.
- **Numbered receipt exception** (2g implementation, documented in 2h): numbers are never reused and final
  receipts are never overwritten. `fetch` can reserve the observation's number with a failure checkpoint,
  then atomically replace only its own checkpoint with the final receipt. A crash leaves the checkpoint;
  a later invocation never rewrites it.
- **Changes**: every receipt lists, in `changes`, what was published or removed. A failed op lists what it did before
  it failed (as slice 1 does).
- **Unsupported**: the template does not declare the capability. **Not read**: it is declared and could not be asked
  now (the unit is not positively stopped). **Not observed**: a readable, verified snapshot holds no record. **Unknown**
  (milestone only): the evidence is unreadable or unverifiable, including a stale, wrong-release or malformed record.
  **Failed** (state only): the copy or the hook gave no valid answer. A failure of kitchen's own copy or of the plugin
  protocol is always a red check (`readback.copy`, `template.plugin`), whatever section status it produces.

## 1. Where the code stands

### 1.1 The six gaps (re-verified, wording corrected)

1. **Templates.** There is no `kitchen new` (`OPS`, `src/kitchen/ops.ts:35`; `parse`, `src/kitchen/main.ts:18-40`).
   The declaration schema is closed and has no `extends` (`src/kitchen/decl.ts:127`).
2. **Live mode.** `agent.mode: live` is refused (`decl.ts:184-185`), and `agent.secrets` must be `[]`
   (`decl.ts:186-187`). The recipe's provider must be `mock` (`ops.ts:178`). `start` requires `--mock`
   (`main.ts:36`), and there is no `--secrets-fd`. The secrets file must be `{}` (`ops.ts:479-493`). Linger is
   recorded and never run in mock mode (`ops.ts:285-296`, called at `ops.ts:804`).
3. **Fetch.** There is no `fetch` and no `SHA256SUMS`. Inputs must already be staged by name (`checkInputs`,
   `ops.ts:123-141`, which iterates the declaration's pins and hashes each by path). `build.network: none` isolates cook
   (`ops.ts:349-353`, `:826-829`), but there is no offline package closure.
4. **Remove.** There is no `remove` (`ops.ts:35`; `test/unit/package.test.js:18` asserts exit 2). The engine
   dispatches `plan` and `apply` only (`src/engine.ts:22-25`).
5. **Packaging.** `package.json` is private `0.0.0-incubation`, and `bin.kitchen` is `dist/cli.js`. There is no
   bundle and no bootstrap.
6. **Agent-type code in the core.** `pins.okfy` (`decl.ts:42`, `:155`, `:178-179`), `memory.pack` and `memory.store`
   (`decl.ts:46-49`, `:190-205`), the unconditional `git` identity block (`decl.ts:199-200`), the bundle-memory
   recipe rules (`ops.ts:154-209`), OKFy's checks and receipt wording (`ops.ts:251-263`, `:863-925`), the pack and
   store calls in every op, DNA, policy, Memory type and OKFy identity (`memory.ts`), the whole of `store-reader.ts`,
   and the memory error codes (`errors.ts:16-21`).

### 1.2 Gaps the list does not name

| Gap | Where | Why it matters |
| --- | --- | --- |
| **No upgrade.** `verify` is red when `current` names another build | `ops.ts:971-972` | README line 120. Relaxing this check alone is unsafe. Non-first starts assume the same build. Target artifacts are validated on first installs only (`ops.ts:1074-1082`), and a stopped deployed unit is restarted **before** `apply` (`ops.ts:1099-1108`). §2.14 replaces all three |
| **Policy is not identity.** The request id hashes the spec and cook's identity (`deploy.ts:606-611`; kitchen's request, `ops.ts:369-393`). A plugin change or an agreement change alters neither | as cited | One build can carry two policies. §2.7 |
| **Instance paths are inside the pinned recipe** (`bundlePath`, the memory server's args) | `ops.ts:183`, `:197-200` | A shared recipe cannot know an instance's home (§2.5) |
| **The model is not a declaration key.** The recipe is pinned bytes (`ops.ts:156` reads it as an object), and the model is whatever those bytes say | `decl.ts:45`, `ops.ts:156` | README lines 9, 25 and 117 let the instance choose the model (§2.5) |
| **The engine always requires the secrets file**, in prepare and in activate | `deploy.ts:974`, `:1437` | `--secrets-fd` still needs the file, as `{}` (§2.11) |
| **Secrets given on a descriptor are stored** in `<build>/secrets.env` (0600), and the `EnvironmentFile=` covers the whole service, `ExecStartPre=` included | `deploy.ts:1084`, `:1346-1348`, `:1483` | The unit's local check receives the values in its environment, on every start and boot (§2.11) |
| **Children inherit kitchen's environment and stdin.** The engine's `subprocess.run` defaults to `stdin: 'inherit'` and the parent environment (`pylike/subprocess.ts:14-20`), for example `_check_environment_file` (`deploy.ts:1087-1097`). The guard call passes no `env` (`ops.ts:695-697`) | as cited | A secrets descriptor or a value in the environment would reach them (§2.11) |
| **`callEngine` passes no secrets**: `dispatch(..., null, ...)`, so the engine re-reads the file | `ops.ts:420-433` | A descriptor's values must be handed through explicitly (§2.11) |
| **Prepare runs sudo before validating everything**: linger at `ops.ts:804`, before the store check (`:806`) and the secrets file (`:820`) | as cited | O11: no sudo before every path, input and secret check is green (§2.4) |
| **Runtime code outside the single file.** The guard is `scripts/takeover/systemctl-guard`, **outside** `dist/` (`ops.ts:40`). The store reader (`ops.ts:41`) and the cook adapter (`engine.ts` `adapter_command`) are **sibling files inside** `dist/` | as cited | The issue is "outside the one released file", not three missing dist assets (§2.17) |
| **The guard is recognized by its argv.** `gatedRun` finds the verb at a fixed offset after `argv[0] === SYSTEMCTL_GUARD` | `ops.ts:1116` | Packaging the guard changes argv[0] and the offsets (§2.17) |
| **Fixed requirements of the engine and the adapter.** The engine requires an `agent-framework` commit in `versions.runtime` (TASK-9M3YR). The adapter accepts only the reviewed cook tree (`cook.ts:141`: `HEAD^{tree}` equals `COOK_COMMIT^{tree}`) | as cited | A profile may vary the Host, framework, Bun and packages. It cannot choose a cook tree, and it cannot drop the framework commit (§2.7) |
| **`inputs.dir` is "read in place, never written"** | `docs/kitchen-cli.md:72` | It becomes a store that only `fetch` writes (§2.3) |
| **The engine adopts an existing safe `data_dir`** (`_ensure_state`, `deploy.ts:682-686`) | as cited | README line 11 refuses silent adoption. §2.4 puts `data_dir` under a marker |
| **README sentences that conflict or cannot be proved** | README lines 5, 9, 13, 44, 80, 120, 136, 137 | §5.3 |

### 1.3 Corrections to revision 1

- `snapshot` and `copyIsPrivate` are in `ops.ts:1302ff`, not in `memory.ts`.
- slice 1's ownership proof of the pack reads a nonce inside `.git` (`memory.ts:340-348`). It cannot move to a
  generic resource unchanged (§2.4).
- the conditional thing is the Git **identity** block (`git:`). The Git **executable** (`tools.git`) is always
  required: for cook's checkout, for `fetch`, and for `new`.
- `repository()` (`lock.ts:142`) accepts `https://example.invalid:443/demo`, so it is not the template-source
  validator. §2.1 defines that validator.

## 2. Design

### 2.0 Requirements from the first template's owner

| # | Requirement | Where the design meets it |
| --- | --- | --- |
| R1 | The runtime stack pins are one versioned profile in the template. Users override identity, model, credential bindings and connector settings. A changed stack is a different profile and reruns compatibility checks. There are no free-form pin edits | §2.1 ownership table (no instance sets a pin). §2.14 profiles, fail-closed. §2.5 `parameters`/`settings`. §2.11 credential names (O13) |
| R2 | Editable seed files are separate from live state. The seed is applied once to a fresh resource, and prepare and upgrades never overwrite. Agreed edits before the first launch, verified afterwards. Other files are mutable | §2.4 (initializers, frozen lists, agreements), §2.14 (stopped agreement change, O15) |
| R3 | The template plugin declares pre-start checks and readback. Readback separates resolved config, initialized state, the running agent and a milestone. An unsupported capability is explicit, never routed elsewhere | §2.8, §2.9, §2.10 |

### 2.1 The declaration

There is one schema, `connectome.kitchen-agent/v1`, changed in place (O1). A document is a **standalone**
declaration, an **instance** layer (it has `extends`), or a **template** layer (the file `template.yaml` of a template
repository). The resolved declaration is the instance and template merged, or a standalone declaration as it is. It
is always validated by the same closed validator.

**Every layer is validated on its own before the merge.** Each layer goes through the strict YAML/JSON reader (no
anchors, tags, duplicate keys or ambiguous scalars) and the credential scan. Then its **own-key check** runs: every key,
nested keys included, must be one that this layer may set. Only then does the merge run, and then the closed validator.

**The schema discriminator.** Both layers must carry `schema: connectome.kitchen-agent/v1`. A missing or different
value is `E_DECL` at `schema` in that layer. The merged result carries it once.

**Ownership** (O4). Each key path belongs to one layer:

| Owner | Keys |
| --- | --- |
| both, equal | `schema` |
| instance only | `extends`, `name`, `user`, `home`, `paths.*`, `tools.*`, `inputs.dir`, `git.*`, `settings.*`, `agreed.*`, `agent.model` (an override) |
| template only | `profile`, `build`, `pins.*`, `externals.*`, `parameters.*`, `agent.provider`, `agent.recipe`, `agent.secrets`, `agent.bindings`, `state.*`, `plugin.*` |
| template default, instance override | `agent.model` (the template's is the default), each `parameters.<p>.default` (through `settings.<p>`) |

**2r decision (TASK-29CFP; supersedes O12/O14 where they assumed one fixed
provider/profile).** This table describes the original single-provider shape,
now an implicit binding. A template can instead declare
`agent.model_bindings` for multiple provider/profile routes. An instance selects
`agent.model` and records `agent.binding`; matching uses only the declared IDs
and prefixes. The resulting recipe fields, credential slots, CLI policy,
checks and readback come from that binding. A stopped `update --model`
can switch only a qualified pair (`switch_from`, otherwise equal profiles for plugin-free
routes, and explicit read-only `switch_preflight` approval from each
deployed/target plugin policy where present), without changing state identity, frozen agreement, or Review frontier.
The target verifies the exact pair and receives fresh credentials before start.
Bundle-memory does not implement preflight and cannot switch bindings yet.
See [declared model bindings](../kitchen-cli.md#declared-model-bindings).

**The resolved declaration** (`?` marks optional keys):

```yaml
schema: connectome.kitchen-agent/v1
name: <identifier>                                    # ^[a-z][a-z0-9-]{0,30}$, as slice 1
user: <account>
home: <home>
paths:
  base: <home>/.local/share/connectome
  root: <home>/.local/share/connectome/<name>
  unit_dir: <home>/.config/systemd/user
  secrets_file: <home>/.config/connectome-secrets/<name>.json
  data_dir?: <home>/.local/state/connectome/<name>        # default shown; the Host's DATA_DIR
  state?: <home>/.local/share/connectome-state/<name>     # default shown; parent of every state resource
tools?: {systemctl, loginctl, git, sudo, python3, env}    # absolute, root-maintained; defaults as slice 1, env=/usr/bin/env
inputs: {dir: <absolute directory>}                       # the input store (§2.3)
build?: {network: public | none}
git?: {name: <display name>, email: <address>}            # required iff a state resource has kind git
settings?: {<parameter>: <value>}
agreed?: {<state key>: <64 hex>}
profile?: {id: <word>, version: <positive integer>}
parameters?: {<name>: {kind: word | text | sha256, default?: <value>}}
pins:
  node: {version: 24.14.0, sha256: <64 hex of the node executable>}
  bun: {version: <x.y.z>, input: <path>, sha256: <64 hex>, url?: <https URL>}
  cook: {commit: <40 hex>, input: <path>, sha256: <64 hex>, url?: ...}
  host: {commit: <40 hex>, input: <path>, sha256: <64 hex>, url?: ...}
  packages: {agent-framework: {name: "@animalabs/agent-framework", version: <x.y.z>, commit: <40 hex>, input: <path>, sha256: <64 hex>, url?: ...}, ...}
  host_packages?: {input: <path>, sha256: <64 hex>, url?: ...}        # only if sub-slice 2l lands (§2.16)
agent:
  provider: <word>
  model: <word>
  recipe: {input: <path>, sha256: <64 hex>, url?: ...}
  secrets?: [<SECRET NAME>]
  bindings?: [{at: <JSON pointer>, value: <source>}]
state?: {<key>: {kind: git, seed: {input: <path>, sha256: <64 hex>, commit: <40 hex>, url?: ...}, frozen?: [<frozen entry>]} | {kind: empty, frozen?: [...]}}
externals?: {<server>: {command: <absolute>, script: <absolute>, sha256: <64 hex>, commit: <40 hex>, data?: <state key>}}
plugin?: {input: <path>, sha256: <64 hex>, url?: ..., config?: <mapping>, capabilities: [check | state | milestone | switch_preflight],
          readback?: [data_dir | <state key>], milestone?: <word>}
```

Removed: `agent.mode`, `pins.okfy`, `memory`. A slice-1 declaration (it has `memory` or `agent.mode`) is `E_DECL` at
the first such key, and its message names the cutover procedure (O1, §7).

**Grammars.** One validator for each, used everywhere the value appears:

| Value | Rule |
| --- | --- |
| `input` (every pin) | a **canonical relative path**: 1 to 8 components, each `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, joined by `/`. No `.` or `..` component, no empty component, no leading `/`, no component `.git` in any case, at most 512 bytes. It names a path in the template repository when the pin has no `url` (§2.2), and the file name kept in the store (§2.3) |
| state `<key>` | `^[a-z][a-z0-9-]{0,31}$`. `data_dir`, `kitchen`, `builds`, `state`, `current`, `inputs` and `tmp` are reserved |
| frozen entry | a canonical relative path (rule above), or such a path followed by `/` (a prefix). At most 64 entries, no duplicates, and no entry may be a prefix of another. No entry may be `.kitchen-origin`, and none may be under `.git/` |
| `parameters` name | `^[a-z][a-z0-9_]{0,31}$` |
| `extends.source` | either **https**: `<host>/<path>`, where host is a lowercase DNS name of at least two labels (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$` each), with no port, no user, no IP literal, and no `:`, `@`, `?`, `#`, `%`, `\` or whitespace; and path is 1 to 8 components of `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`, with no `.` or `..`. Fetched as `https://<source>`. Or **local**: an absolute canonical path (it equals its `realpath`, and every component is safe) to a Git repository that this account owns. This is its own branch, separate from https |
| `url` | `https://<host>/<path>` with the host rule above, no port, no user, no query and no fragment |
| secret name | the engine's `^[A-Z_][A-Z0-9_]*$`, at most 64 characters, and not reserved (§2.11) |

`paths.data_dir`, `paths.state`, every resource `<paths.state>/<key>`, `paths.root`, `paths.base`, `inputs.dir`,
`paths.unit_dir` and the secrets file's directory must not be equal, and none may be inside another. Exceptions are
`root` inside `base`, as slice 1 requires, and each resource inside `paths.state` as a direct child. All of them must
be inside the home.

### 2.2 Templates and provenance

**What a template repository holds.**

| Path | Required | Use |
| --- | --- | --- |
| `template.yaml` at the root | yes | the template layer. Its bytes are pinned by `extends.sha256` |
| every pinned input without a `url` | as `template.yaml` references them | read from the repository at the **same commit**, at the path given by `input` |
| anything else | no | never read |

That is the default retrieval source the review asked for. The README's example names `input` and `sha256` only, so
each of its files is fetched from the template repository at `extends.commit`. A template author who does not want to
commit a large file (Bun, the Host bundle) gives it a `url` instead. A **standalone** declaration has no template
repository: its pins need a `url`, or the file is staged by hand (§2.12).

**The chain of pins.** The instance pins `extends.sha256`, the sha256 of the bytes of `template.yaml`. `template.yaml`
pins every other file by sha256. The digest is the authority. `extends.commit` records where the bytes came from.

**Hash verification and observed provenance are two facts.**

- Every op hashes every input before reading it (§2.3). That is **verified**.
- Only `fetch` and `new` run Git against the source, and both always do. A cache hit on the bytes does not skip Git.
  When `git cat-file` at `extends.commit` gives exactly the bytes of `extends.sha256`, `fetch` writes an observation
  record, `<root>/kitchen/observed/<sha256 of the source string>-<commit>-<sha256>.json` (0400): source, commit,
  sha256, the paths and blob ids it read, and the receipt number. **The lookup is bound to the source too**: the same
  commit and digest observed from another source is not an observation from this one, and reports `not observed`.
  The record is written once (`O_EXCL`) and reused: a later fetch that observes the same source, commit, digest and
  blob ids leaves it as it is and reports `commit_observed: "fetch receipt <n>"` with `reobserved: true`. Other
  bytes at that name are `E_INPUT_STORE`, never replaced.
- Every receipt reports `template: {source, commit, sha256, bytes_verified: true|false, commit_observed: "fetch receipt <n>" | "not observed"}`.
  An offline op never says the commit was verified. It names the record or says `not observed`. A hand-staged
  template (§2.12) is `not observed`.
- `commit_observed` is provenance, not a gate. Ops do not refuse on `not observed`: the digest chain is what makes the
  bytes the right ones.

**Git against an untrusted source** (`fetch`, `new`). It runs in a fresh private scratch (`mkdtemp` under the OS
temporary directory, 0700, removed in `finally`), with an environment kitchen builds from nothing:

```
env: PATH=/usr/bin:/bin  HOME=<scratch>/home  XDG_CONFIG_HOME=<scratch>/home  GIT_CONFIG_NOSYSTEM=1
     GIT_CONFIG_GLOBAL=/dev/null  GIT_TERMINAL_PROMPT=0  GIT_ALLOW_PROTOCOL=https (file for a local source)  LC_ALL=C
git -c credential.helper= -c core.askPass= -c core.hooksPath=/dev/null -c core.fsmonitor=false
    -c protocol.allow=never -c protocol.https.allow=always (protocol.file.allow=always for a local source)
    -c http.followRedirects=false -c transfer.fsckObjects=true -c fetch.recurseSubmodules=false
    -c submodule.recurse=false --no-optional-locks
```

- `git init --bare --template=<empty dir>`, then `git fetch --no-tags --depth=1 <url> <commit>`. If the server does
  not allow that, fall back to `+refs/heads/*` and `+refs/tags/*`, and then require the commit.
- Kitchen never checks out, never uses `-C <source>`, and never runs Git with the source as its working directory. A
  local source is fetched as `file://<source>` into the scratch, like a remote.
- Each path is read in two steps:
  1. `git ls-tree -z <commit> -- <input>`. It must give exactly one entry with mode `100644` or `100755` and type
     `blob`. Mode `120000` (a symbolic link, which is also a blob), `160000` (a submodule) or a tree is refused
     (`E_TEMPLATE`), and the target is never read. Because the path is canonical and `ls-tree` resolves it through
     trees only, an ancestor that is a link gives no entry, which is refused.
  2. `git cat-file -s <oid>` against the size limit, then `git cat-file blob <oid>`.

  Blob contents are data and are never read as paths.
- **Local sources are trusted operator configuration**, as the operator's own files are. The repository must be
  owned by this account and not group/other-writable. `upload-pack` runs in it and reads its configuration. Git does
  not take `uploadpack.packObjectsHook` from repository configuration, and kitchen depends on nothing else there.
  **https sources are untrusted**: nothing on the caller's machine (system or global configuration, a credential
  helper, an askpass program) reaches that Git.

### 2.3 The input store

`inputs.dir` is a store shared by every declaration that names it. Inside it:

| Path | What | Written by |
| --- | --- | --- |
| `objects/<sha256>/<name>` | an input's bytes, where `<name>` is the last component of its `input`. 0400, or 0500 for `pins.bun`, which must be executable. The directory is 0700 | `fetch` only, never replaced |
| `SHA256SUMS` | a derived index: one `<sha256>  objects/<sha256>/<name>` line per object, sorted. So `cd <inputs.dir> && sha256sum -c SHA256SUMS` works without kitchen. Never an authority: no reader trusts it | `fetch`, rewritten under the store lock |
| `staged/<input>` | files the operator staged by hand. Read by `fetch` and never written by kitchen | the operator |
| `.lock` | the store's lock file (`flock`), shared by all agents | `fetch` |
| `.tmp/` | `fetch`'s private staging | `fetch` |

Anything else in `inputs.dir` is never read. Slice-1 files staged by name are ignored, and the cutover note says to
move them to `staged/`.

**Why content-addressed.** One name can stand for two digests across releases (`recipe.json` changes on an upgrade).
Two names can stand for one digest. Every release then has its own path, and nothing is ever replaced. An upgrade and
its rollback can both live in the store, and two agents' manifests cannot conflict. The cost: the store only grows
(no garbage collection in slice 2, §6).

**Readers** (`plan`, `prepare`, `verify`, `readback`, `start`). Each reader:

1. opens `objects/<sha256>/<name>` with `O_NOFOLLOW`;
2. requires, on the descriptor, a regular file of this account with one link and mode 0400 or 0500, and that
   `objects/<sha256>` is a real directory of this account;
3. hashes the descriptor.

A missing object is `E_INPUT_MISSING`. A wrong digest or wrong form is `E_INPUT_DIGEST`. Readers take no lock,
because objects are immutable and nothing removes them. The engine then reads archives by path. Where the engine
request carries a digest (packages, the recipe), the engine checks it again.

### 2.4 State resources

The template declares **what** state exists and how it is seeded. Only kitchen's generic code writes it. A plugin
never writes state.

| `kind` | Initializer (core) | Origin proof (core) | Generic checks (core) |
| --- | --- | --- | --- |
| `git` | slice 1's pack creation without the memory rules: `git init` of a scratch, `bundle verify`, fetch of the seed into a temporary namespace, checkout of `seed.commit` on `main`, removal of the seed refs, `gc`, `HEAD == seed.commit`, then `git.name`/`git.email` in the scratch's own `.git/config` | a nonce in `.git/kitchen-origin` (slice 1's place) | a real 0700 directory of this account; a work tree at its root with a HEAD; the declared identity in its local configuration; no credential in its Git configuration (`checkGitConfigClean`) |
| `empty` | a new 0700 directory | a nonce in `<resource>/.kitchen-origin` (0400). The resource is "empty" apart from this one file, and the docs say so | a real 0700 directory of this account |
| `data_dir` (implicit, always) | a new 0700 directory, made by **kitchen** before the engine runs | a nonce in `<data_dir>/.kitchen-origin` (0400) | slice 1's `checkStore` |

**Markers.** One per resource: `<root>/kitchen/state/<key>.json` (0400), `data_dir.json` for `data_dir`. Each holds
schema, key, kind, path, device, inode, nonce, the seed's sha256 and commit, and the frozen binding (below). A
resource is **kitchen's** only if all of these hold: its marker exists; path, device and inode match; and the nonce
file in the resource holds the marker's nonce.

**`data_dir` is marker-protected, not an exception** (A6). An existing `data_dir` without kitchen's marker refuses
`prepare` with `E_STATE_EXISTS`. That holds even when it is a safe, empty 0700 directory that the engine would accept
(`deploy.ts:682-686`). Kitchen adopts nothing: an operator with existing agent data uses a fresh deployment and
imports by hand (§6).

**`prepare` is one transaction over every target.**

1. **Preflight, no write.** Every target (each resource and `data_dir`) is checked:
   - it is absent, or kitchen's;
   - its ancestors are canonical (no links, and each a directory of this account or root that is not
     group/other-writable, checked with `check_ancestors`);
   - the overlap rules of §2.1 hold.

   Every input is checked too (§2.3), and so are the recipe, host prerequisites, the secrets file (modes, names,
   §2.11) and the engine's own path preflight (`nameBuild`). Any red refuses, and nothing changes. **Linger runs only
   after this step** (O11).
2. **Scratch.** For each absent target, a journaled scratch beside it (`.<key>.kitchen-new-<nonce>`, 0700, same
   filesystem) receives the initializer and its origin nonce. Then the target's generic checks run on the scratch.
3. **Content lock, before validation.** Kitchen takes a value-free tree inventory `I0` of each scratch (paths, types,
   mode bits & 0o777, sizes, content sha256, device and inode) **as soon as the initializer and the generic checks
   are done, and before the template's check runs**. `I0` is what the checks below are about.
4. **One coherent view for the template's checks.** The plugin's `check` hook runs **once**, with `phase: prepare`.
   `paths` maps each new resource to its scratch and each existing one to its live path, and `fresh` lists the new
   keys (§2.9). Cross-resource rules therefore see one consistent picture. A red check removes every scratch, and
   nothing is published (`E_STATE_CHECK`). Right after the hook returns, each scratch's inventory must still equal
   `I0` (the hook is specified to write nothing; this catches a writer during the hook).
5. **Publish.** For each new target:
   - re-take the inventory; it must equal `I0`, else the scratch is removed and the op stops with `E_STATE_CHECK`
     (`changed during prepare`). After the rename, the target's inventory must equal `I0` again; a difference
     there stops the op with the published resources listed and a red `state.<key>.content` that `verify` keeps red
     until the operator acts;
   - write the marker (`O_EXCL`), recording the scratch's device and inode (rename keeps them);
   - `RENAME_NOREPLACE` (through `tools.python3`, as slice 1 does);
   - check that the target has the scratch's device and inode.

   **Invariant and trust model.** The bytes and modes published are the bytes and modes the template's check was
   about: one inventory `I0`, taken before validation, is compared after the hook, before the marker, and after the
   rename. Within the trust model (§2.8: the plugin and the account are trusted not to race kitchen) the comparison
   detects, and does not prevent, a same-account writer; another account cannot reach the 0700 scratch.

   A rename that finds something at the target (`exists`) removes that scratch and its marker. It leaves the
   resources already published in this run, which are valid, checked and marked. The op then stops with
   `E_STATE_EXISTS`, and the receipt lists what was published. A second `prepare` treats the published resources as
   kitchen's and re-runs steps 3 and 4 over the new view.
6. **Crash.** A crash leaves journaled scratches and maybe a marker without a resource. The next `prepare`:
   - removes the scratch (slice 1's `recoverScratch`, per target);
   - removes a marker whose resource is absent **and** whose journal names it;
   - treats every other mismatch as foreign (`E_STATE_EXISTS`).

**Frozen paths and agreements** (R2, O15).

- **The frozen digest** of a resource is the sha256 of a manifest. The manifest holds the domain
  `connectome.kitchen-frozen/v1`, the canonical (sorted) frozen list, and one record per regular file under the list:
  relative path, mode bits & 0o777, size and sha256.
- **The walk.** Each component from the resource root is `lstat`ed: an ancestor that is a link, or not a directory,
  is red. Each file is opened with `O_NOFOLLOW` and checked on its descriptor: a regular file of this account, on the
  resource's device, with one link. A link, a special file or a hard-linked file under a frozen path is red. A named
  file entry that is missing is red, and so is a prefix entry whose directory is missing. For `git`, `.git/` is never
  part of a frozen path (§2.1).
- **Binding.** The marker records the list's sha256 and the digest at creation, which is the seed's bytes. That is
  the default agreement.
- **The agreement in force** is `agreed.<key>` when set, else the marker's digest. If the template's frozen list
  differs from the marker's (an upgrade changed it), the marker's digest no longer applies and `agreed.<key>` is
  required. Until it is set, `verify` is red with both lists, the current digest under the new list, and the words
  "agree by setting `agreed.<key>`".
- **When it is checked.** `verify` and `verify --local` (so every start of the unit) check the frozen digest against
  the agreement in force (`state.<key>.frozen`). A frozen file edited at runtime stops the next start.
- **Before the first start**, `agreed` may be set freely (O15).
- **After launch**, a changed `agreed` is a new release policy (§2.7). It reaches the unit's local check only through
  `start`. `start` refuses it unless the unit is positively stopped, and the receipt names the change
  (`agreement_changed: {<key>: {from, to}}`). A template change never carries an agreement with it: only the
  operator's own `agreed` value changes one.
- **Never written.** Kitchen never writes, reseeds or migrates a frozen file or any other state.

### 2.5 The effective recipe

A template's recipe cannot hold an instance's paths or model. Kitchen renders an **effective recipe** from the
pinned bytes, through a closed list of JSON-pointer bindings:

- **Sources**: `name`, `agent.provider`, `agent.model`, `paths.data_dir`, `state.<key>` (its path),
  `externals.<server>.command`, `externals.<server>.script`, and `parameters.<p>` (the setting, else the default).
- **Kinds** close a parameter's values: `word` is `^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`, `text` is at most 1024
  printable ASCII characters, and `sha256` is 64 lowercase hex. Every value is credential-scanned. A parameter never
  holds a secret.
- **Slots.** `/agent/provider` and `/agent/model` are always bound, and must be absent or `null` in the pinned
  recipe. Every other `at` must resolve to a JSON `null`, the template's visible marker for a bound slot. A pointer
  that misses, hits a non-null value, or is named twice is `E_RECIPE`.
- **Rendering.** The pinned bytes are parsed with the strict JSON reader, the slots are set, and the result is
  serialized canonically. The effective bytes are written to `<root>/kitchen/recipes/<sha256>.json` (0400,
  content-addressed, `O_EXCL`, and reused when equal). They go to the engine as `recipe_file`, with the bytes as
  `operator_files`.
- **Rules on the result.** The generic recipe rules of slice 1 (the credential scan, no credential-named
  environment binding, no `${`) apply to the effective recipe.
- **`verify --local`** does not re-render. It checks that the build's `cook-recipe.json` hashes to the effective
  sha256 recorded in the release policy (§2.7).

The bundle-memory rules of `checkRecipe` leave the core and become the plugin's `check` (§2.9).

### 2.6 External servers

`pins.okfy` becomes `externals.<server>`: any host-installed stdio MCP server that cook records as
`source: {"external": true}`. The checks are slice 1's, with the server's name in place of `memory`:

- `host.external.<server>`: the interpreter and the script are root-maintained, and the script is not executable;
- `external.<server>.launcher`: the script is the pinned bytes;
- `external.<server>.engine`: `external_paths`, `check_external_data_arg`. `data`, when set, names a state resource,
  which becomes `config.external_data_args` (`kind: dir`);
- the recipe: `source: {"external": true}`, `command` equal to the pin, `args[0]` the script, the data path at most
  once as a plain positional argument, and no `url`.

The receipt field `okfy` becomes
`externals: {<server>: {commit, command, script, launcher_verified, commit_verified: false, provenance}}`, with slice
1's wordings. The commit is still not verified (§6).

### 2.7 Releases: identity, policy and the local check

**The release policy** is everything the unit's local check enforces. It is a canonical JSON document
(`connectome.kitchen-release/v1`) holding:

- the resolved declaration;
- the template provenance (`source`, `commit`, `sha256`, or `null` for a standalone declaration);
- the plugin's sha256 (or `null`);
- the effective recipe's sha256;
- the profile (below);
- per resource, the frozen binding in force: `{list_sha256, agreed: <64 hex> | "marker"}`.

Its sha256 is the **policy id**. It can be computed without writing anything, so `plan` can print the build id.

**The policy is part of the build's identity, not of the cook spec.** The cook spec is what the adapter reads: the
engine writes `canonical(this.spec)` to `<build>/deployment.json` (`deploy.ts:1011-1012`) and starts the adapter with
`--spec` on that file, and the adapter requires its top-level keys to be **exactly** `config` and `pins`
(`cook.ts:159`, `recipe_from_spec` at `:174`, `adapt` at `:296-328`). It also requires the build to hold nothing but
`deployment.json` and the optional `cook-recipe.json` before cook runs (`cook.ts:327`). So:

- `deployment.json` stays byte for byte as today: `{config, pins}`. Nothing of the release is written into the build
  before cook runs, and nothing is added to the spec;
- the engine gets one new **`Deployment` constructor option**, `release_policy` (64 hex), TS only, not a request
  field and not in the oracle. Given, the request id becomes `sha256(canonical({spec, cook, release_policy}))`
  (`deploy.ts:610`); absent, it is the same expression as today. `EngineOptions.release_policy` forwards it from
  `dispatch` to the constructor;
- **both naming routes pass it**: kitchen's `nameBuild` (`ops.ts:402ff`), which constructs a `Deployment` directly,
  and `callEngine → dispatch → Deployment` for `plan`/`apply` (`ops.ts:420ff`). One kitchen function,
  `releaseOptions(ctx)`, computes the policy id once per op, and both routes take it from there. `prepare` already
  holds `nameBuild`'s name against the engine's build directory; that check stays and now covers the policy too;
- **the binding record** lives outside the build, in the release record (below): `binding.json` (0400),
  `{schema, request_id, policy_sha256, cook_identity}`, where `cook_identity` is the exact identity word list the
  request id was computed with (`[ADAPTER_CONTRACT, ...words]`, `engine.ts`). It binds the release to the build:
  `sha256(canonical({spec: <parsed deployment.json>, cook: cook_identity, release_policy: policy_sha256}))` must
  equal `request_id`, which is the build directory's name.

Two consequences:

- `current` names exactly one policy. A plugin-only or an agreement-only change is a new build. Cook runs again, and
  the plan accepts that cost (§8) in exchange for having no second pointer protocol.
- the engine's existing pointer switch is the policy's **commit point**, and the engine's previous-release rollback
  is the policy's **rollback point**.

**Release records.** `prepare` writes `<root>/kitchen/releases/<request_id>/` (0700) before it asks the engine to
build. It holds:

- `policy.json` (0400), whose bytes hash to the policy id;
- `binding.json` (0400), above;
- `plugin.mjs` (0400), the plugin's verified bytes;
- `template.yaml` (0400), the template layer's bytes, so that a deployed release can be read back with no store and
  with a changed `agent.yaml`.

The directory is written as a scratch with `RENAME_NOREPLACE`. If it exists, every file must be byte-equal, and is
then reused. Otherwise it is `E_STATE_EXISTS` and is never replaced. A record no build refers to is harmless.

**The unit's local check reads the release, not the caller's file.** The drop-in body is constant (§2.11 gives the
command). It names `<root>/kitchen/unit-locator`, a small 0400 file `{schema, name, root, unit, uid}` written once at
the first start (`O_EXCL`; later starts require it byte-equal). `verify --local`:

1. reads `current`, which must name a prepared build `<root>/builds/<id>`;
2. reads `releases/<id>/policy.json` and `binding.json`. The policy's sha256 must equal `binding.policy_sha256`, and
   the request id recomputed from the build's own `deployment.json` (read through the bounded reader, strict JSON,
   keys exactly `config` and `pins`), `binding.cook_identity` and `binding.policy_sha256` must equal `<id>`. A
   mismatch anywhere is red (`unit.release`), and nothing else is checked;
3. checks, from that policy only:
   - the build's `cook-recipe.json` against the policy's effective sha256;
   - each resource's origin, generic checks and frozen digest against the binding in force;
   - `data_dir`;
   - the external servers;
   - `secrets.env` names (§2.11);
   - the plugin's `check` with `phase: local`, using `releases/<id>/plugin.mjs`, which must hash to the policy's
     plugin sha256.

If the engine rolls back, `current` names the previous build, and the previous release's own policy is checked. A
candidate that has been prepared but not started changes nothing the deployed unit reads.

**The profile** (R1, O12). The stack is named by its **profile digest**: the sha256 of the canonical JSON of the
semantic stack, which is:

- `pins.*` without `input`, `url` or any storage name: node {version, sha256}, bun {version, sha256}, cook {commit,
  sha256}, host {commit, sha256}, each package {name, version, commit, sha256}, host_packages {sha256};
- `externals.*` {command, script, sha256, commit}.

Mirror locations and file names are not in it. `build.network` is not stack identity and is not in it either.
`profile: {id, version}` is optional; the README's example has none. When it is present, a deployed release with the
same `id` and `version` but another digest is `E_DECL` (the stack changed without a new version). A different `id`
over a deployed agent is refused as another agent type (§2.14). Every receipt reports `profile: {id, version, sha256}`.

What a profile may vary: the Host, `agent-framework` (its commit stays mandatory, as the engine requires), Bun, other
packages and externals. What it may not vary: the cook **tree**, which the adapter fixes (`cook.ts:141`). A
`pins.cook` whose tree is not the reviewed one is refused by the adapter, and `verify` says why.

### 2.8 Plugins: trust and execution

**Trust** (O2; this text goes into the user docs as written).

- **A plugin is trusted code.** It runs as the agent's account, with that account's rights to read and write files,
  open sockets and start processes. Pinning makes sure kitchen runs the bytes the template's author published. It
  says nothing about what those bytes do.
- **The out-of-process runner** isolates crashes and the protocol: a plugin's failure, hang or garbage output
  becomes a red check and cannot corrupt kitchen's state or receipt. **It is not a security sandbox.**
- **Dependencies are trusted too.** A plugin may load modules of the prepared build (`build_app`). Those modules are
  trusted code of the same rank: pinned by cook's lock, installed by the pinned cook when the build was prepared,
  and protected by account-only permissions. Before a readback hook runs, kitchen checks that `build_app` and its
  ancestors up to the build are directories of this account, not group/other-writable, and that `current` names a
  prepared build. Kitchen does **not** re-hash `node_modules` before readback, and the docs say so.
- **Writes.** All hooks are specified to write nothing. `switch_preflight` uses the read-only
  Node permission mode described below. The other hooks run with the account's ordinary rights.
  The conformance suite (§4, 2e) checks that for the shipped plugin, with value-free inventories of every path a
  hook is given, before and after. That is evidence about this plugin, not isolation.

**The shipped plugin** (`plugins/bundle-memory.ts`) is **one TypeScript source file** importing only `node:`
modules. `tsc` emits one ESM file, `dist/plugins/bundle-memory.mjs`, so no bundler is needed for it. It loads exactly
one module from the build, the Chronicle package (@animalabs/chronicle), through `createRequire` on `<build_app>/package.json`. That is its
one dynamic load. A test scans the emitted file: only `node:` static imports, and exactly one `createRequire` call
site. It uses no helper from the template repository.

**Execution.** For every call, kitchen:

1. reads the plugin's bytes into memory from the store (`plan`, `prepare`, `verify`) or from the release record
   (`verify --local`, `readback`, `start`'s upgrade check);
2. checks their sha256 against the policy or the resolved declaration. A mismatch is a red `template.plugin`
   (`digest`) and nothing runs;
3. checks the running executable against `pins.node` and runs
   `process.execPath --input-type=module --eval <LOADER>`. For `switch_preflight`
   only, Node permission mode allows file reads at the state paths, following
   symlinks there even to targets outside state. Network access (including
   loopback and `fetch`) and signals remain available. File writes, subprocesses,
   workers and native add-ons are blocked. This is trusted code with Node
   permission limits, not a sandbox. `<LOADER>` is fixed text in Kitchen's source,
   not template code. It is given:
   - **stdin**: a frame, `<decimal length of request>\n<request JSON>\n<plugin source>`. The request and the module
     travel only through the pipe, and **no request file exists**. That keeps "plan writes nothing" literal;
   - **environment**: exactly `PATH=/usr/bin:/bin` and `LC_ALL=C`, plus `HOME=<readback scratch>` for the readback
     hooks only;
   - **working directory**: `/`;
   - **stdio**: stderr is discarded. There is a timeout of 120 s, and stdout is capped at 1 MiB.
4. The loader:
   - parses the frame and imports the plugin from a `data:text/javascript;base64,…` URL of the verified bytes. A
     `data:` module cannot import relative files or bare packages, so a plugin that needs a second file fails loudly;
   - calls the export named by the hook with the request object;
   - writes `JSON.stringify(result)` and a newline to fd 1, then exits 0.

### 2.9 Plugin protocol `connectome.kitchen-plugin/v1`

One hook per capability. `plugin.capabilities` lists the ones provided. Kitchen calls only declared hooks,
and every hook has exactly one request and one result.

**Requests** (every request has `protocol` and `hook`; no request holds a secret name's value):

| Hook | Called by | Request fields |
| --- | --- | --- |
| `check` | `plan` (`phase: plan`), `prepare` (`prepare`), `verify` (`verify`), `verify --local` (`local`), `start` over a deployed release with a profile change (`upgrade`) | `phase`; `config` (`plugin.config`); `agent: {name, provider, model, secrets: [names]}`; `git` or `null`; `paths: {data_dir, state: {<key>: path}}`, which are live paths, or scratch paths for `fresh` keys in `prepare`; `fresh: [keys]` (prepare only); `recipe` (the effective recipe); `unit_env: {HOME, USER, LOGNAME, PATH}`; `tools: {git}`; `externals`; `transition: {from: profile, to: profile}` (upgrade only) |
| `state` | `readback`, unit positively stopped | `config`; `agent: {name, provider, model}`; `copies: {<entry>: path}`, kitchen's verified expendable copies of `plugin.readback` and **no live path**; `evidence: {<entry>: {copy_inventory_sha256}}`; `release: {request_id, policy_sha256}` of the deployed release; `build_app` |
| `milestone` | `readback`, unit positively stopped | as `state`, plus `milestone: <plugin.milestone>` |
| `switch_preflight` | Explicit stopped binding switch, before credentials or publication | `from` and `to` (binding IDs); `config`; `paths: {data_dir, state}` of the stopped deployed release, read-only |

In `plan` a path may not exist yet. The hook reads what exists and treats the rest as "to be created".

**Results.** A result must be one JSON object of exactly these keys:

| Hook | Result |
| --- | --- |
| `check` | `{protocol, hook: "check", checks: [Check]}`; for `phase: upgrade` only, and then required: `{protocol, hook: "check", checks: [Check], compatibility: {from: <64 hex>, to: <64 hex>, compatible: true \| false, basis: Word}}` |
| `state` | `{protocol, hook: "state", checks: [Check], values: {<value name>: Scalar}}` |
| `milestone` | `{protocol, hook: "milestone", name: <the requested name>, status: "observed" \| "not_observed" \| "unknown", reason: Word \| null, record: {<field name>: Scalar} \| null, fields: {<field name>: Scalar}}` |
| `switch_preflight` | `{protocol, hook: "switch_preflight", status, reason?}`; only `ok` approves; `refused` and `unknown` require a 1–160 character printable reason |

- `Check` is `{name, ok, detail?, code?}`:
  - `name` matches `^[a-z][a-z0-9_.]{0,63}$`, and names are unique;
  - `ok` is a boolean;
  - `detail` is at most 160 characters of printable ASCII (`[ -~]`, so no control character);
  - `code` matches `^[a-z][a-z0-9_]{0,31}$`;
  - at most 64 checks.
- `Scalar` is a safe integer, a boolean, `null`, or a string of at most 128 characters of `^[A-Za-z0-9._:/@+-]*$`.
- Value and field names follow `^[a-z][a-zA-Z0-9_]{0,31}$`, with at most 32 of them. `Word` is
  `^[a-z][a-z0-9_]{0,31}$`.
- No other key is allowed, and nothing may nest beyond the one level shown (`compatibility`, `record`).

**An upgrade check is a positive, attributable statement** (A3, E5). An empty check list, a list of irrelevant green
checks, or every check green is **not** compatibility evidence. Kitchen accepts a profile transition only when the
`phase: upgrade` result:

- carries `compatibility`;
- has `from` and `to` equal to the profile digests of the request's `transition` (the deployed and the target
  profile), so the answer is about this transition and no other;
- says `compatible: true`, with a `basis` word naming the rule the plugin applied (reported in the receipt);
- and has no red check.

Anything else (`compatibility` missing, other digests, `compatible: false`, a red check, a protocol failure) refuses
the start before any switch, with `E_CHECK` and `template.compatibility` naming which of these failed. In every other
phase `compatibility` must be absent (`schema`).

**A milestone answer is attributed to kitchen's evidence** (O16). The hook reads only `copies`, with a reader that
does not repair or write (for bundle-memory: a read-only parse of the copied record, never the store's normal open
through Chronicle, which may repair). `observed` means the record exists in that snapshot, and says nothing about
note writes, recall quality or live state. `not_observed` means the snapshot is readable and holds no record.
`unknown` means the record cannot be read or verified: `reason` is one of `unreadable`, `malformed`, `stale`,
`wrong_release`, `wrong_resource`. `record` carries the record's own binding fields (for bundle-memory, its
generation and sequence fields), and the plugin compares them with `release` and the entry; a record that does not
belong is `unknown`, never `not_observed`. `reason` is `null` exactly when the status is not `unknown`.

Kitchen parses the result with its strict JSON reader (duplicate keys refused), credential-scans the whole line, and
then validates it against the schema above.

**Kitchen's names stay kitchen's.**

- Plugin checks appear as `template.<name>` under `checks`, and their `detail` is shown as `template:` text. A plugin
  can never produce a name kitchen uses (`engine.*`, `input.*`, `state.*`, `unit.*`, `secrets_file`, ...), and it
  cannot set a section's status.
- `values` go under `readback.state.template` and `fields` under `readback.milestone.fields`, namespaced and typed.
- The human renderer prints printable ASCII only.

**Failures** give one red check, `template.plugin`, whose detail is one fixed word from kitchen's set: `digest`,
`exit_status`, `timeout`, `output_limit`, `not_one_line`, `not_json`, `schema`, `duplicate`, `credential_shaped`,
`wrong_hook`, `wrong_milestone`, `copy_changed` (a copy's inventory differs after the hook). Nothing the plugin printed is ever quoted. In `prepare`, a red template check, or a
`template.plugin`, refuses publication with `E_STATE_CHECK`, the check's name and its optional `code`.

**Capability rules** (`E_DECL` at validation):

- `state` or `milestone` requires a non-empty `plugin.readback`;
- `milestone` requires `plugin.milestone`;
- without either, `plugin.readback` and `plugin.milestone` must be absent;
- `capabilities` is non-empty and has no duplicates;
- a template with no `plugin` is valid.

### 2.10 Readback

Readback has four sections, each with its own status, and never one merged status.

| Section | Filled by | Status |
| --- | --- | --- |
| `config` | kitchen, from the **deployed** release record | `ok` or `red`. It holds the policy id, request id, template provenance, profile, effective recipe sha256, pins and lock of the deployed build, and `caller: {release_id, matches_deployed}`. `release_id` is `null`, with the reason, when the caller's release cannot be computed offline, for example with no template in the store |
| `state` | kitchen (markers, origin, frozen digests of **copied** resources), plus the plugin's `state` | `ok`, `red`, `failed`, `not_read` or `unsupported`. Kitchen's part is reported in every case |
| `running` | kitchen | `running`, `stopped` or `other`: `ActiveState`, `SubState`, `MainPID`, and whether the local check is taken up |
| `milestone` | the plugin, from kitchen's copy | `observed`, `not_observed`, `unknown`, `not_read` or `unsupported`, with the declared name, the `reason` for `unknown`, and `evidence` |

**Precedence**, the first rule that applies wins, for `state` and `milestone` alike (the two differ only in rule 4's
word):

1. The capability is not declared: `unsupported`. The plugin is not called.
2. The service manager does not answer, or the unit is neither running nor positively stopped: `not_read`, plus a red
   `unit.answered` or `unit.state` check.
3. The unit is running: `not_read`. Readback reads **no live file** to fill any section. Frozen digests are not
   computed while running, and `verify` reports those.
4. The copy cannot be taken or checked, the unit left the stopped state while it was copied, the copy changed during
   the hook, or the hook gave no valid answer: `state` is `failed` and `milestone` is `unknown`
   (`reason: unreadable`), with a red `readback.copy` or `template.plugin`. It is never `not_observed`.
5. The hook answers: its status. For `state`, `ok` or `red` from its checks. For `milestone`, `observed`,
   `not_observed`, or `unknown` with its reason (a malformed, stale, wrong-release or wrong-resource record). This
   `unknown` is the plugin's verified answer about the evidence, and is not by itself a red check.

**Copies.** Each entry of `plugin.readback` is copied with slice 1's `snapshot` and `copyIsPrivate`, changed in two
ways:

- only while the unit is positively stopped, checked before and after;
- with an equal value-free live inventory before and after. **That inventory includes mode bits.** Slice 1's
  copy-content equivalence (`treeInventory`'s `content`, `ops.ts:1199ff`) omits the mode, and is extended with
  `mode & 0o777`;
- into `<root>/kitchen/readback-<nonce>/` (0700), removed afterwards;
- **mode bits are preserved**: slice 1 creates every copied file 0600 (`ops.ts:1318`). The copy is created 0600 and
  then `fchmod`ed to the source descriptor's `mode & 0o755` (a group/other-writable source is already red). That is
  safe because the copy's directory is 0700. `copyIsPrivate` accepts exactly these modes;
- the copy's own inventory, `copy_inventory_sha256`, is taken once the copy is complete, compared with the live
  inventory's content part, and taken again after each hook (a difference is `copy_changed`).

Kitchen computes the frozen digests of copied resources from the copies. Because the manifest hashes mode bits
(§2.4), a 0644 or 0755 frozen seed file gives the same digest on the copy as on the resource, and a mode-only change
to a frozen file is a difference.

**The milestone** (O16, as the template owner decided). Kitchen reads existing milestone metadata **only** from its
verified copy of the stopped unit's state, bound to that copy's inventory digest, and never opens the store through a
loader that might repair or write it. For bundle-memory the record is the stored Review boundary record
(`reviewedThroughSequence` and the generation fields), never the core's text. Its meaning:

| Evidence | Status |
| --- | --- |
| the capability is not declared | `unsupported` |
| a readable, verified snapshot holds the record, and the record belongs to this resource and release | `observed`: the milestone was recorded in that snapshot. Not note writes, not recall quality, not live state |
| a readable, verified snapshot holds no record | `not_observed` |
| the snapshot or the record is unreadable or unverifiable: copy failed, hook failed, copy changed, or a stale, wrong-release, wrong-resource or malformed record | `unknown`, with `reason` |

None of these is a check, so none appears as `ok: true`. The receipt names the evidence as
`milestone.evidence: {resource, copy_inventory_sha256, release: {request_id, policy_sha256}, record}`. The
authoritative evidence is kitchen's copy, identified by its inventory digest and the deployed release it was taken
under. The plugin's answer is attributed to it, never to the live store.

**Exit status** (O16): 0 when every check performed is green, whatever the `unsupported`, `not_read`,
`not_observed` and `unknown` sections say. 3 when any check is red. `failed`, and an `unknown` from rule 4, always
come with a red check.

### 2.11 Secrets and live mode

**Names** (O13). `agent.secrets` lists logical names, owned by the template. They follow the engine's pattern and are
**not reserved**. Reserved means:

- `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `PWD`, `OLDPWD`, `SHLVL`, `TERM`, `TZ`, `TMPDIR`, `LANG`, `IFS`, `ENV`,
  `BASH_ENV`, `PS4`, `DATA_DIR`, `WORKSPACE_DIR`, `MAINPID`, `MANAGERPID`, `INVOCATION_ID`, `JOURNAL_STREAM`,
  `NOTIFY_SOCKET`, `CREDENTIALS_DIRECTORY`, `RUNTIME_DIRECTORY`, `STATE_DIRECTORY`, `CACHE_DIRECTORY`,
  `LOGS_DIRECTORY`, `CONFIGURATION_DIRECTORY`;
- any name with the prefix `LC_`, `XDG_`, `DBUS_`, `SYSTEMD_`, `LISTEN_`, `WATCHDOG_`, `NODE_`, `BUN_`, `NPM_`, `LD_`,
  `GIT_`, `SSH_`, `CONNECTOME_` or `KITCHEN_`;
- any key the unit or the plugin request forwards (`unit_env`).

A reserved name is `E_DECL`. Values are bound by the instance's file or descriptor and are never exposed to a plugin.

**Two layers: safe opened-file I/O for every route, and kitchen's policy where kitchen opts in.** The engine's
`secrets.env` is a file of the engine's own format, written for any engine caller. Its names are the **environment
destinations** (`environment_names`, `deploy.ts:423`), not the logical input names: a `secret_files` record with
`secret: EXAMPLE_KEY` and `env: EXAMPLE_FILE` writes `EXAMPLE_FILE="<path>"`, and a direct legacy value may be
short (`deploy.ts:455-475`, `:1450-1470`). Kitchen's name and size rules would reject such a valid legacy file on its
own replay or rotation. So:

- **safe opened-file I/O** applies to every read of a secret-bearing file, on every route: open with `O_NOFOLLOW`
  (descriptor: the given fd), then on the descriptor a regular file of this account with one link, read to EOF from
  that descriptor only, and every later decision (equality, mode, rollback content) made from those opened bytes and
  that `fstat`. A link, a non-regular file, another owner or a second link is refused (`E_ENVIRONMENT_FILE` for
  `secrets.env`, `E_SECRETS` for kitchen's sources). The engine never writes such a file, so no valid legacy replay
  is affected;
- **kitchen's secret policy** (below: the parent directory, mode 0600 as a refusal, the 64 KiB bound, the exact
  declared names, values of 8 to 8192 bytes, the strict parse, the scrubber) applies to kitchen's own reads (the
  secrets file, the descriptor, `verify --local`'s read of `secrets.env`) and, inside the engine, **only** to a
  `Deployment` constructed with the new TS-only option `EngineOptions.kitchen_secrets` (not a request field, not in
  the oracle). Kitchen passes it on every engine call, as it passes `release_policy`. Without it, the engine keeps
  today's semantics on the safe I/O above: `secrets.env` is compared as text, a mode other than 0600 makes it
  "different" (today's `same_env`), no name or size rule applies, and the old text is kept for rollback as it is
  today.

**One reader for kitchen's secret-bearing bytes.** This covers the secrets file, `secrets.env` (on the kitchen route)
and the descriptor. The reader adds kitchen's policy to the safe I/O above:

- opens the file with `O_NOFOLLOW` (descriptor: uses the given fd) and checks, on the descriptor, a regular file of
  this account with mode 0600 whose parent directory, by `lstat`, is a real 0700 directory of this account. A
  descriptor must be a pipe, socket or regular file, and not a terminal;
- reads at most 64 KiB and parses those **opened bytes** once: strict JSON for the file and the descriptor, and the
  engine's `NAME="value"` lines for `secrets.env`;
- requires an object of exactly the declared names, each value a string of 8 to 8192 bytes of UTF-8 without NUL,
  CR or LF, **or**, for the secrets file only, the placeholder `{}` (below).

Errors are fixed words (`mode`, `not_json`, `names`, `value`, `size`, `terminal`, `descriptor`). Exception text is
never used. Whatever op uses the reader **registers every value with the scrubber** (below) before anything else
happens. Since `verify`, `verify --local` and `readback` read secret-bearing files too, they are bound exactly as
`start` is.

**The file is always required; `{}` is the descriptor-mode placeholder.** The engine requires the secrets file in
prepare and activate (`deploy.ts:974`, `:1437`), so a descriptor deployment still has one, holding exactly `{}`.
`prepare` creates it as `{}` when absent (slice 1's `ensureSecretsFile`). The file has three states, which every op
reports the same way under `secrets_file`:

| File | `secrets_file.values` | `verify`, `verify --local`, `prepare` | `start` |
| --- | --- | --- | --- |
| exactly the declared names | `file` | green | uses the file; a descriptor too is `E_SECRETS` |
| `{}`, names declared | `descriptor_required` | green: the placeholder is valid and says values come at start | requires `--secrets-fd`; without it, `E_SECRETS` |
| `{}`, no names declared | `none` | green | no descriptor allowed |
| anything else (other names, bad value, bad mode) | `invalid` | red | `E_SECRETS` |

So a full `verify` and an independent `prepare` pass **before** the descriptor is supplied. At activation, exactly
one source satisfies the exact declared names: the file (`file`) or the descriptor (`descriptor_required`), and the
`secrets_file` check of `start`'s locked verification is computed from **that** source's parsed map, not re-read.

**`--secrets-fd <n>`.** On any op other than `start` it is `E_CONTRACT` (exit 2), and that is the one code for it.
On `start`:

- `n` is decimal. The descriptor is read to EOF in `main`, before the declaration is loaded and before any child
  process exists, so no child can inherit it;
- descriptor `n` is then closed, which matters because a descriptor inherited from the shell has no close-on-exec;
- **for every op, with or without `--secrets-fd`**, `main` reopens descriptor 0 on `/dev/null` before any child
  exists. That is what reaches the engine's direct `subprocess.run` calls, which bypass the runner kitchen wraps
  (`_check_environment_file`, `deploy.ts:1087ff`, defaults to `stdin: 'inherit'`). Forcing `stdin` in `gatedRun`
  alone would not;
- refusals, all `E_SECRETS` (exit 2), checked before the kitchen lock or any write:
  - names in the secrets file **and** a descriptor;
  - `{}` in the file, names declared, and no descriptor;
  - the names do not match;
  - a value that is not usable;
  - a bad, closed or terminal descriptor.

**The value map is handed through, never re-read.**

`main` → `runOp('start', ctx, {secrets})` → `start` → the locked `verify` (its `secrets_file` check, from the map)
and `startVerified` → `callEngine(..., {secrets})` → `dispatch(data, secrets, options)` →
`Deployment.activate(secrets)`.

In file mode, `start` reads the file **once** with the reader above, and that map is handed through. The engine's
`activate` receives a non-null map, so it never calls `_read_secrets()` and never opens another file. It still runs
its own path check (`_check_secrets_file`), which reads modes only. No other op hands values to the engine.

**The engine's own reads of `secrets.env` go through one opened read.** `activate` reads the existing
`<build>/secrets.env` by pathname, twice: for equality (`same_env`, `deploy.ts:1470`) and to keep the old content for
a same-build rollback (`old_env`, `:1482`). Both become one read with the safe I/O above, on every route. Then:

- **with `kitchen_secrets`**, those bytes go through kitchen's reader (0600, at most 64 KiB, the engine's
  `NAME="value"` lines parsed strictly, exactly the kitchen environment names, which for a kitchen request are
  `agent.secrets`, since kitchen sends no `secret_files`), and the values are registered with the scrubber.
  Invariant: **an existing `secrets.env` that is a link, not regular, of another mode or malformed refuses the
  activation before any write** (`E_ENVIRONMENT_FILE`, nothing changed). It is never followed, never treated as
  "different" and overwritten, and never kept as rollback content;
- **without it** (the unopted engine route), a link, a non-regular file, another owner or a second link refuses the
  same way, and everything else is today's behaviour, decided from the opened bytes: a file destination distinct
  from its input name and a short direct value stay valid on replay and rotation.

**Value-free children and environment.**

- At entry, for **every** op, `main` replaces `process.env` with the allowlist: `HOME`, `USER`, `LOGNAME`,
  `PATH=/usr/bin:/bin`, `LC_ALL=C`, plus `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` for service-manager access.
  The values come from the account's passwd entry and `/run/user/<uid>`, not from what was inherited. Every child,
  the engine's `subprocess.run` included, inherits only that.
- Kitchen's own `spawnSync` calls pass `stdio[0]: 'ignore'`, except the plugin runner: a plugin's fd 0 is a fresh
  pipe that carries only its request frame (§2.8), never the inherited descriptor. The engine's runner, wrapped by
  kitchen (`gatedRun`), forces `stdin: 'ignore'` and the allowlisted environment.
- Values never appear in argv, the engine request, a plugin request, `kitchen.log` or a receipt. The engine request
  carries names only (`required_secrets`).

**The unit's local check never sees a value.** systemd applies the service's `EnvironmentFile=` to `ExecStartPre=` as
well. Kitchen's drop-in therefore runs:

```
ExecStartPre=<tools.env> -i HOME=<home> USER=<user> LOGNAME=<user> PATH=/usr/bin:/bin LC_ALL=C <node> <kitchen> verify --local --locator <root>/kitchen/unit-locator
```

- The values live only in the environment of the root-maintained `env` program, which execs Node with none of them.
- `verify --local` also scrubs `process.env` at entry, as every op does.
- It then reads `secrets.env` with the reader, for names only, so its values are registered with the scrubber.
- `localCheckLoaded` compares the manager's `ExecStartPre` argv with exactly this command.
- This holds on every start, restart and boot.

**The scrubber covers every sink.** In any process that registered values, every value is searched for, raw and
JSON-escaped, before each write to:

- stdout, `--receipt`, the numbered receipt and `kitchen.log`;
- the `--human` stderr lines;
- a failure receipt and its re-render (`main.ts:76-139`).

A hit withholds the line whole. The replacement is built only from fixed fields: `op`, a closed `error_code`,
`changed` as a boolean, `withheld: true`, and a fixed message. **Untrusted `changes` entries or other fields are never
reused.** The exit status is at least 1. A hit in a log line drops that line.

The same withheld path applies to a credential-shaped receipt (slice 1's guard), which also stops reusing `changes`.
Plugin output and readback values are scanned and typed too (§2.9). They are processed outside `start`, and nothing
assumes them to be credential-shaped.

**Where values exist on disk** (O10, with the approval recorded in §7):

- the operator's `paths.secrets_file`, in file mode;
- `<build>/secrets.env` (0600) of the **current** build, written by the engine, because systemd needs it for every
  restart. A descriptor keeps values out of a long-lived operator file and out of argv. It does not keep them off the
  disk.
- after a **confirmed successful** activation, kitchen deletes `secrets.env` from every other **proven engine-owned
  build**. A file's name, uid and leaf `lstat` are not ownership of its parent. A build `<root>/builds/<id>` is
  proven only when all of these hold: the engine's ownership manifest records `<id>` as `{kind: directory}`;
  `lstat` shows a real directory of this account (not a link) whose name is 64 hex; `.prepared` holds `<id>`; and
  kitchen's release record `releases/<id>/binding.json` names it. Then the leaf is opened `O_NOFOLLOW` under that
  directory and must be a regular single-link file of this account. Anything under `builds/` that is not proven (a
  foreign directory, a link to a directory elsewhere) is left alone and listed in the receipt as `not_owned`.
  This sweep also covers a candidate retained after an unconfirmed first-start rollback and later hand-retirement,
  or an interruption after rollback but before cleanup. After each anchored unlink, fsync that build directory.
- after a **confirmed** rollback it deletes the failed candidate's, by the same rule, and **never the file of the
  build `current` names after the rollback**: on a failed same-build rotation the candidate and the restored release
  are one build, and its restored `secrets.env` stays. So an upgrade or a rotation leaves no older copy.
- after `remove`, the retired build keeps its `secrets.env`, because `remove` keeps builds (README line 68). The docs
  say so and give the one command that deletes it.

What this prevents is **accidental** disclosure through kitchen's outputs. A trusted program of the same account (a
plugin, the Host, the operator's own tools) can read the operator's files, and the docs say exactly that. "Secrets out
of logs" covers kitchen's own outputs: receipts, `kitchen.log`, `--human` text, and the output of `verify --local`
in the journal. The Host's own logging is the Host's.

**Provider and linger.**

- `agent.provider` is any provider word. `mock` is a provider that declares no secret and makes no model call.
  `start` takes no `--mock`.
- `prepare` runs `sudo -n loginctl enable-linger <user>` whenever Linger is not `yes`, for every provider (O11), and
  only after the whole preflight of §2.4 step 1 is green.
- The engine config gets `required_secrets: agent.secrets`.
- How the pinned Host reads its key is *measured* at the start of sub-slice 2i: an environment variable named by
  `agent.secrets`, or the recipe's `requirements`. If the measurement contradicts this design, 2i stops and reports.

### 2.12 `kitchen fetch`

```
kitchen fetch --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
```

`fetch` is the one command that writes the store. Its steps and their boundaries:

| Step | Does | Writes | On failure |
| --- | --- | --- | --- |
| F1 validate | the instance layer; the `inputs.dir` path (absolute, in the home, canonical ancestors that are not group/other-writable, overlap rules); an existing store's layout: each reserved entry of the right type via `lstat`, every `objects/*` entry a real directory with a 64-hex name holding regular single-link files, `SHA256SUMS`, `.lock` and `.tmp/` of this account. A link anywhere is refused | nothing | `E_DECL` / `E_INPUT_STORE`, nothing changed |
| F2 template | Git as in §2.2, in a private OS-temp scratch. `template.yaml` is read and must hash to `extends.sha256` (`E_TEMPLATE`). The template layer is validated, credential-scanned, merged and validated again. For every pin without a `url`, its tree entry is resolved (mode, type, size). **The verified `template.yaml` bytes are kept in memory as one more input of the transaction**, `objects/<extends.sha256>/template.yaml`: the offline resolver of every later op (2f) reads that object | private scratch only, removed | `E_TEMPLATE` / `E_DECL`, nothing changed |
| F3 all-input preflight | the **input set** is the pins of the resolved declaration plus the template object. For each: present (in the store), or the source of its bytes (`url`; template blob; `staged/<input>`, opened `O_NOFOLLOW`, regular, of this account). An input with **no** source is listed | nothing | `E_INPUT_MISSING` listing **every** missing input, nothing changed |
| F4 lock, or a private store | **existing store**: takes the store's exclusive `flock` (`.lock`), which every agent sharing the store takes, and records the device and inode of `inputs.dir` and `objects`. **Absent store**: nothing is created at `inputs.dir`. A private scratch `<parent of inputs.dir>/.<leaf>.kitchen-new-<nonce>/` (0700, same filesystem, a 128-bit random nonce, created by `mkdir`, which fails on an existing name) receives the whole layout (`objects/`, `.tmp/`, `.lock`). Its creator takes the `flock` of the scratch's own `.lock` at once and holds it until F9. It records the device and inode of everything it creates there (its **creation list**), and F5 to F7 run inside it | existing: nothing. Absent: its own private scratch only | `E_INPUT_STORE`, nothing changed |
| F5 recover and re-check | **existing store**: every `.tmp/*` entry is stale, since every writer of a published store's `.tmp/` holds its lock: entries of this account are removed, without following links. **Beside an absent store, nothing is recovered.** A `.<leaf>.kitchen-new-*` directory that is not this run's own scratch may be another fetch's live scratch, a crash leftover or an unrelated directory of the account, and its name, owner and contents are no proof of which. It is never opened, entered, renamed or removed; the receipt lists its path under `scratch_not_owned`. Each object of the input set that is present is hashed through its descriptor, and **its bytes are kept from that same read** for F6a | existing store: stale `.tmp` entries removed. Absent: nothing | a present object with another digest or form: `E_INPUT_DIGEST`, **never replaced**, nothing published |
| F6 stage and validate | each absent input goes into `.tmp/<nonce>/`: written through a descriptor (download stream, blob or staged copy, a copy and never a link), `fsync`, `fchmod` to its final mode, then hashed by reading the **same descriptor** from offset 0. Every input is staged before any is published | private `.tmp/<nonce>` | `E_INPUT_DIGEST` / `E_FETCH`: this run's own `.tmp/<nonce>` (or its own private store) removed, **nothing published**, even when the bad input is the last one |
| F6a validate each input for its role | **every input of the set, present or staged**, is validated for the role this declaration gives it, on the verified bytes (the bytes F5 or F6 hashed, never a re-read by path). An object's digest and name say nothing about the role it was last validated for: the same bytes may be an opaque archive in one declaration and the recipe in another. The roles with content rules: `agent.recipe` is parsed strictly, credential-scanned and held to the generic recipe rules of §2.5 (the effective-recipe rules run again at `plan`); `template.yaml` was validated in F2, from Git bytes that hash to the same digest. Other inputs have only the digest and form rules. This runs for a cache hit exactly as for a download, and before the first publication | nothing | `E_RECIPE` (or the role's code): as F6, **nothing published**: no object, no `SHA256SUMS`, no observation record |
| F7 stage the index | the new `SHA256SUMS`: listing of `objects/` (`lstat`, no follow) plus the staged objects. If its bytes equal the present `SHA256SUMS`, it is not staged | `.tmp/<nonce>/SHA256SUMS` | as F6 |
| F8 publish | **absent store**: the staged objects and index are moved into the private store's `objects/` and `SHA256SUMS`, its own `.tmp/<nonce>` is removed, then the private store is renamed to `inputs.dir` with `RENAME_NOREPLACE`. That one rename publishes the whole store, and its creator still holds the store's `.lock`. `exists` (another fetch created it first): this run removes its **own** private store and `fetch` starts again at F4 on the existing store, once. **Existing store**: for each staged object: check that `inputs.dir` and `objects` keep their device and inode; `lstat` the temporary path, which must have the device and inode of the hashed descriptor; `mkdir objects/<sha256>` (0700; an existing real directory is fine); `RENAME_NOREPLACE`; then the target must have the descriptor's device and inode. `exists`: the present file is hashed, equal is fine (idempotent), and anything else stops with `E_INPUT_DIGEST`. Then a staged `SHA256SUMS` is renamed over the old one (replacement is allowed: it is a derived index). **Both**: then the observation record (§2.2), written only if absent | objects, `SHA256SUMS`, `<root>/kitchen/observed/…`, each listed only when it was published | stops at the first problem. Every object already published is complete and verified, and the receipt lists them |
| F9 confirm | every line of this declaration in `SHA256SUMS` is checked against its file, hashed through the descriptor | nothing | `E_INPUT_DIGEST` |
| F10 receipt | one receipt line, and a numbered receipt under `<root>/kitchen/receipts/` (`fetch` creates `<root>/kitchen`, O9) | receipts | as every op |

**Removing scratch is limited to one's own.** Whenever this section says a run removes its scratch, it removes
exactly the entries of its creation list, deepest first: each one is `lstat`ed (no follow) and must still have the
recorded device and inode, files are unlinked and directories removed with `rmdir`, which refuses a non-empty
directory. Nothing is removed recursively, and nothing the run did not create is removed. An entry that fails the
check, or a directory that is not empty, is left and listed in the receipt. The one other deletion is a published
store's stale `.tmp/*` under that store's lock (F5): the store is kitchen's by F1's layout check, and the lock
excludes a live writer. Beside an absent store there is no such lock, so no sibling is ever proven stale.

**Crash boundaries.**

- Before F4: nothing durable exists.
- F4 to F7: nothing is published. `.tmp` of an existing store holds leftovers that the next `fetch` removes under the
  lock. A private store beside an absent one is left as it is: the next `fetch` cannot tell it from a live writer's
  scratch, so it lists it under `scratch_not_owned` and builds its own. The docs say how to remove one after checking
  that no `fetch` is running. It is never published and no reader reads it.
- During F8: for an existing store, a prefix of the objects is published, each one complete, verified and immutable,
  and `SHA256SUMS` may be stale; the next `fetch` rewrites it, and no reader trusts it. For an absent store, the
  store exists completely or not at all.
- After F8: a re-run is `changed: false`. **Reuse rule**: a replay publishes nothing, does not rewrite an equal
  `SHA256SUMS`, and does not rewrite the observation record. Only its numbered receipt is new, and a receipt is not
  a change (§0.3).

**What a refusal leaves.** A refused `fetch` (bad declaration, missing input, bad digest, credential-shaped content,
no source reachable) leaves the store's published inventory unchanged, and, from an absent store, creates nothing at
`inputs.dir` and leaves every sibling directory it did not create as it was. The only exception is the numbered
receipt, under an existing `<root>/kitchen/receipts/` only (§0.3). This is what C5i and C10b require of `fetch`.

**What the lock and the checks defend against.** Two `fetch` runs sharing a store are serialized: the second one sees
the first one's objects in F5, and the first one's `SHA256SUMS` lines stay. Two runs that both find no store are not
serialized by any lock: each builds its own scratch, touches no other, and the one no-replace rename decides which
store is published; the other removes its own scratch and continues on the published store. Another account cannot
swap `inputs.dir` or an ancestor, because the ancestors are not group/other-writable. A swap by this account, or by
root, between the checks is outside what kitchen defends against. The device/inode checks in F8 catch an accidental
swap, and the receipt says the store was changed under it.

**Downloads.** Node's built-in HTTPS client, with the system trust store: `fetch` refuses (`E_CONTRACT`)
when `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS` or `NODE_USE_ENV_PROXY` was in its inherited environment, because Node applied them before
kitchen's scrub. Redirects are followed by hand, at most 5, https only (a
redirect target may have a query). There is a size limit per input of 1 GiB, and 1 MiB for `template.yaml`. The
transport is an injected seam for tests. 2h gives DNS/TCP/TLS a 15 s setup deadline and then allows 120 s without
socket activity, not a total transfer cap. Git fetches and blob reads likewise allow 120 s without child output.

**Bundles are downloaded, not made.** Git bundle bytes depend on the Git version, so a bundle kitchen made could not
match a pin. Git inputs are published files, given by a template blob or a `url`.

### 2.13 `kitchen new`

```
kitchen new <name> --from <source> [--commit <40 hex>] [--out <absolute path>] [--human]
```

1. Validate `name` and `source` (§2.1). The default `--out` is `<cwd>/agent.yaml`, and the working directory must be
   a real directory of this account.
2. Resolve the commit: `--commit`, or else `git ls-remote <source> HEAD`, which is **trust on first use** (O8).
3. Read `template.yaml` at that commit as `fetch` does (§2.2, private scratch), hash it, and validate it as a
   template layer.
4. Write the instance with `O_EXCL`. An existing file is `E_DECL_EXISTS` and is left untouched. The instance holds:
   - `schema` and `extends`;
   - `name`;
   - `user` and `home` from the effective account's passwd entry, not the caller's environment; an edited
     instance may use a private subtree of that account home for deployment;
   - the default `paths`, and `inputs.dir: <home>/kitchen-inputs`;
   - `git`, only when the template has a `kind: git` resource. Its email is a placeholder that fails validation until
     it is edited;
   - a comment naming the fields an instance may set (§2.1).

`new` writes the declaration and nothing else: no store, no root, no numbered receipt (O9). It runs no template code.
Its receipt and `--human` output print the commit and digest. Without `--commit` they also say, in so many words:
"compare this commit and digest with the values the template's author publishes **before** running `fetch` or
`plan`; `plan` runs the template's plugin".

### 2.14 `start`: first, same release, upgrade

`start` classifies the start under the kitchen lock, after a full `verify`. Any red check means exit 3, nothing
changed.

| Case | Condition | Activation |
| --- | --- | --- |
| first | no `current` | as slice 1: the locator (`O_EXCL`) and drop-in are installed before `apply`, and `check_activation` and the gate apply |
| same release | `current` is the target | `apply` with the values. The engine rewrites `secrets.env` and restarts when the values or units differ, for example on a rotation. A **stopped** unit is started by the engine after it applies, through the new option `EngineOptions.start_inactive` (TS only, below). Kitchen never starts the unit itself before `apply`, so a rotation never starts the old values |
| upgrade | `current` names another prepared build of this root | as below |

**`start_inactive` and the unchanged path.** Unchanged values and artifacts take the engine's early return
(`deploy.ts:1477-1480`), which runs `_health` without `_install`, so without any `daemon-reload`. Kitchen's gate
refuses a `start`/`restart` that no `daemon-reload` of this activation preceded (`ops.ts:1114ff`). The option is
therefore specified by three invariants, not by where the restart sits:

- **one reload before any start**: a start the engine asks for under `start_inactive` comes after a `daemon-reload`
  of the same activation and a confirmed uptake of the local check. In the unchanged path the engine asks for that
  reload itself when a unit is positively stopped. The per-activation gate stays as it is;
- **a start is a change**: an activation that started a unit returns `changed: true` and `started: [<unit>]`. It
  never keeps the unchanged path's `changed: false`;
- **health matches the state asked for**: a started unit is then checked by the normal running `_health`.

**Upgrade.**

1. **Preconditions.** The unit is running or positively stopped (`E_UNIT` otherwise). The deployed policy is read
   from its release record. Then the rules apply in this order:
   - a different `profile.id` is refused as another agent type (`E_CHECK`, `profile.change`);
   - a profile digest change requires the target's plugin to declare `check`, and its `phase: upgrade` call, with
     `transition`, to return the positive compatibility result of §2.9 for exactly that transition. **A template
     without `check` cannot change the profile over a deployed agent** (fail-closed, A3). `unsupported`, an empty
     check list and irrelevant green checks are never evidence of compatibility. Refusals are exit 3, nothing
     changed;
   - a changed `agreed` requires the unit positively stopped (`E_UNIT`, with the difference explained).
2. **No old start.** Kitchen does **not** restart the deployed unit before `apply`, whatever its state.
3. **The local check.** The drop-in body is constant (§2.7), so an upgrade never rewrites it. Kitchen checks that the
   drop-in is kitchen's current body and is taken up by the manager. If it is not, kitchen asks for a `daemon-reload`
   (guard) and checks again. If it is still not taken up: `E_UNIT`, nothing else.
4. **`apply` (phase `activate`)**, with:
   - the values, as a separate argument;
   - `release_policy`;
   - `check_activation` on **every** activation, not only the first: the planned build is the target, `previous`
     equals the `current` that kitchen read under its lock, the units are exactly `{connectome-<name>.service}` from
     the **target's** `managed-units`, and the artifacts are exactly the four of `WantedBy=default.target`;
   - the gated runner: no `restart` or `start` before this activation's `daemon-reload` and a confirmed uptake,
     and no `restart` or `start` of the previous release during a stopped upgrade;
   - `EngineOptions.restore_inactive` (TS only): if the previous unit was positively stopped, a rollback returns
     the deployment to that stopped state. Restoring links and `current` and reloading is not enough: the candidate
     may have started and then failed its health command, and is running. Today's rollback installs and
     health-checks the previous release as running (`deploy.ts:1503-1508`): `_install` restarts it, and `_health`
     requires `is-active`. Under `restore_inactive` the rollback is instead:
     1. **stop only the owned candidate**: ask for one `stop <this unit>` only when the manager shows the
        **candidate's** fragment. The guard's `start` mode allows `restart <this unit>`, not `start` or `stop`;
        `stopped-upgrade`, like `first-start`, adds `start <this unit>` and `stop <this unit>`.
        If activation fails before the candidate reload completes (secret files, artifact/link installation,
        exclusivity check or the reload itself), the candidate cannot have been started. When the manager still
        shows the **previous** fragment, positive inactivity and `MainPID=0`, send no stop and go straight to
        step 3. A foreign fragment, a previous fragment after a successful candidate reload, or a previous fragment
        without positive stopped-state proof means no stop, no restore, and an unconfirmed rollback;
     2. **after a candidate stop, confirm positive inactivity**: `show` gives inactive or failed, a dead or failed
        sub-state, and `MainPID=0` (slice 1's `isStopped`), and the sampled candidate PIDs are gone, within a
        bounded wait;
     3. restore the previous artifacts and `current`, `daemon-reload`, and **no start**;
     4. **rollback health for a stopped release**: the unit is loaded from the previous fragment, positively stopped,
        and its local check is taken up. Not `is-active`, and no health command;
     5. **failure retention**: if the stop, the inactivity confirmation or the stopped health fails, the rollback is
        unconfirmed: kitchen keeps every file (the candidate's `secrets.env` included), exits 1, and names what to
        inspect. It never retries a start.
5. **Outcomes.**
   - **Success** is confirmed by kitchen: `current` is the target, the manager shows the unit loaded from the target's
     fragment, active, with the local check taken up. Then the other builds' `secrets.env` files are deleted (§2.11).
   - **Failure before the switch** (`check_activation`, writing the environment file): `current` is unchanged, and
     no unit start was asked for.
   - **Failure after writing the candidate environment** (secret files, switch, installation, reload or health):
     the engine attempts rollback. Kitchen confirms that `current` is the previous build, that the unit is loaded
     from the previous fragment, and that it has the prior active or positively stopped state and the blocking
     local check. For a stopped rollback the engine has also proved that the candidate never started (step 4.1)
     or that its sampled PIDs are gone (step 4.2). Then the failed candidate's `secrets.env` is deleted (§2.11,
     never the restored current build's). An unconfirmed rollback keeps the environments, exits 1, and names
     what to inspect.
   - A failed upgrade restores the previous release **as it was**, its credentials file included. The docs say that
     a rotation should be its own `start`.

**State is kept.** A new template's seed never touches an existing resource. Prepare verifies existing resources
under the new release's checks. A red check stops `verify` and `start`, and the operator decides: agree, roll back
the template commit, or make a fresh deployment. There is no migration (§6).

**Rolling back an upgrade** is an edit of `extends` back to the earlier commit, then the same lifecycle. The earlier
release's record and build still exist, so `prepare` is a cache hit. It is a profile change in the other direction,
judged by the target's (the earlier) plugin.

### 2.15 `kitchen remove` and the engine's `retire`

```
kitchen remove --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
```

`retire` is a new engine command, TS only and not in the oracle. Its request is `apply`'s without `phase`
(CONTRACT.md gets a row). It is **its own branch** of `dispatch`, with its own entry in the `KEYS` table
(`engine.ts:22`) and in the public `Command` type (`src/contract.ts`); it never falls through to the phase-less
default `both` of `plan`/`apply`. Kitchen calls it under its own lock, and the engine runs it under the engine's
lock. The guard's new `remove` mode allows `is-active`, `show`, `daemon-reload` and `stop <this unit>`, and nothing
else.

**Why the journal comes first.** Two facts of the engine shape recovery. `_remove` unlinks an artifact **before** it
saves the manifest without it (`deploy.ts:1298-1306`), and on the next run `_load_ownership → _verify_ownership`
refuses a recorded artifact that is absent (`deploy.ts:1245`, `:1263-1269`), tolerating only an absent recorded
`.service` link under the unit directory. So a crash in that gap leaves a still-recorded, absent `90-connectome-env.conf`
or `current`, and the normal preflight refuses. And a crash after unlinking the unit link or `current`, before the
`daemon-reload`, leaves the manager's cached view (a `FragmentPath` that no longer exists on disk). A retirement must
therefore not need the current build's lock or a resolvable unit link to know where it is: the journal says.

**R1 Preflight: nothing is stopped or deleted yet** (no `retire.json` present).

1. Read the engine's ownership manifest, `current` and the current build's lock. Derive the **complete managed
   artifact set** for this unit:
   - engine: `current`, the unit link, every `.wants` link of the unit's `[Install]` section, and
     `90-connectome-env.conf`;
   - kitchen: `50-kitchen-local-check.conf`, its record, and the locator.
2. Check every artifact: it matches its ownership record (`_matches`), or it is already absent. Any modified or
   foreign artifact is `E_UNIT_CONFLICT`, with nothing stopped.
3. Check the manager's identity of the unit: `show -p LoadState,FragmentPath,DropInPaths,ActiveState,SubState,MainPID,InvocationID`.
   - `FragmentPath` must be the unit link kitchen owns, resolving into the current build's `managed-units`, and
     `DropInPaths` must be a subset of kitchen's two drop-ins.
   - A same-name unit loaded from anywhere else (`/etc/systemd/user`, another directory, a foreign file at the link
     path) is `E_UNIT_CONFLICT`, and **no stop** is sent.
4. Classify:
   - **absent**: no `retire.json`, no `current`, no managed artifact, and the manager shows `not-found` or no
     fragment of ours. The result is `changed: false`, exit 0, and a second `remove` is identical to the first;
   - **deployed**: everything present and ours.

**R2 Retire.**

1. **Journal first.** Write `<root>/kitchen/retire.json` (`O_EXCL`, `fsync`, 0400) before the first effect. It holds
   the unit, the build, and **every verified artifact of R1 with its record** (path, kind, link target or sha256,
   the drop-in bytes' sha256), and the manager identity seen in R1 (`FragmentPath`, `DropInPaths`, `ActiveState`,
   and, when active, `InvocationID` and `MainPID`: the invocation R1 approved). Progress is a
   separate file, `retire-step` (`stopped`, `removed`, `reloaded`), rewritten atomically after each step.
2. `stop`, only if the unit is active or activating **and** its identity is ours (R1.3, fresh). Then the manager must
   show it positively stopped. Record `stopped`.
3. The engine's `retire` removes its artifacts by manifest (`_remove` each, verified again), then `current`. The
   `.d` directory is **not** removed here: kitchen's drop-in is still in it, and it is not empty while it exists.
   Record `removed`.
4. `daemon-reload`, and save the manifest. Record `reloaded`.
5. Confirm: the manager shows `not-found`, or no fragment of ours.
6. Kitchen then removes its drop-in (slice 1's rename-aside and byte check, `removeLocalCheck`), its record and the
   locator, then the `.d` directory if it is now empty, deletes `retire-step` and `retire.json`, and keeps a numbered
   receipt.

**R3 Resume** (`retire.json` present). The classification is **partial**, decided from the journal alone, before
`current`, the lock or the unit link is needed. Recovery is narrowly idempotent, per journaled artifact:

- present and equal to its journaled record: removed as in R2;
- absent: done. In `retire` only, the engine drops a manifest entry whose path is absent **and** whose journaled
  record equals the manifest's (the unlink/manifest gap). No other absent entry is tolerated, and `apply` keeps
  today's rule;
- present with other bytes, another target or another kind: `E_UNIT_CONFLICT`. Nothing further is removed, and the
  receipt lists what remains.

The manager is handled the same way:

- **a new stop is never authorized on a stale identity.** If `retire-step` is `stopped` or later and the manager
  shows the unit active, something started it after the stop: `E_UNIT_CONFLICT`, no stop;
- if the step is earlier, nothing has been removed yet, and a stop is sent only on the **same evidence a fresh R1
  would need, plus positive ownership of the running invocation**. Kitchen takes one `show` with R1.3's properties
  and `NeedDaemonReload`, **without reloading first**, and sends the stop only when all of these hold:
  - every applicable R1 check passes on that view: `LoadState` loaded; `FragmentPath` is the journaled one, the unit
    link kitchen owns, present on disk, equal to its journaled record and resolving into the journaled build's
    `managed-units`; `DropInPaths` is a subset of kitchen's two drop-ins **and equal to the journaled set**, each
    present and equal to its journaled digest. An additional drop-in, even one that changes no journaled file, is a
    conflict, exactly as it would veto R1;
  - `NeedDaemonReload` is `no`, so the view is the disk's;
  - the unit is active with the journaled `InvocationID` and `MainPID`. A reload refreshes the configuration view
    and not the identity of a process started under an older view, so only the invocation R1 approved may be
    stopped. Active with another invocation, or active when R1 journaled it inactive, means something started it
    after R1.

  Anything else, or any doubt, is `E_UNIT_CONFLICT` with **no stop**, nothing removed, and the journal and the local
  check kept. A unit that is positively stopped (`isStopped`) with every other check passing is recorded `stopped`
  with no stop sent. **A reload is never stop permission**: kitchen does not reload on this route to make a
  conflicting view pass, and a reload on a later route can only confirm absence or refuse;
- kitchen's drop-in is retained until R2.5 confirms, and is removed only if its bytes equal the journaled digest.

**Late conflict.** If an artifact changes after R1, `_remove` refuses it. Everything not yet removed is kept, and the
local check is kept. The receipt says the unit was stopped (a real side effect) and what remains. A re-run refuses
until the artifact is repaired. An unconfirmed retirement keeps the local check, the locator and the journal, and
names what to inspect.

`remove` never touches builds (`secrets.env` included, §2.11), the engine's `state/`, `data_dir`, state resources,
the secrets file, the store or the cook checkout. It prints their paths. A `start` after `remove` is a first start of
the retained build (`prepare` is a cache hit).

### 2.16 The offline closure (conditional)

With `build.network: public`, cook's install in `prepare` may reach registries (slice 1, B26). Sub-slice 2l first
**measures** whether the pinned cook and Bun install from a seeded per-build cache under `unshare --net` (O6: a
conditional measurement, not a proven closure).

- **If they do**: `pins.host_packages` is a pinned archive of the package closure. It is fetched like any input, and
  the adapter extracts it (a copy, within the hardened tar reader's budgets) into the build's own Bun cache before
  cook runs. That is a new adapter contract, `kitchen-cook-adapter/4` (CONTRACT.md §2.6), a ruling in
  `test/port-rulings.golden`, every build renamed once, and a deterministic `host-packages.tar` script for template
  authors. Then README edits E1 and E3 apply (§5.3). The README's own template example keeps `network: public`:
  it pins no `host_packages`, and making it offline would need a new pin line, which §5.3 does not allow. E1 says
  that public builds reach registries, so the example and line 44 agree either way (O5).
- **If they do not**: 2l stops at the measurement, the README keeps the conditional wording of E1-alt, and O6 goes
  back to the owner.

**2l result (TASK-AY0DG, 2026-11-28): NO.** With local cache seeds and IP sockets denied by the test seccomp
wrapper (`unshare --net` returned EPERM), cook `33ca463` invoked Bun 1.4.4 with `install --ignore-scripts`.
Bun attempted DNS for package manifests and cook exited 3, even with a preassembled cache for the tested
host tuple. A separate direct Bun run of the same cook-shaped inputs succeeded with `--offline`, which
the pinned cook does not pass. E1-alt applies; no closure support or adapter change lands.

**The offline evidence is the actual `prepare`.** `scripts/check-offline-prepare.sh` runs `kitchen prepare` with
`build.network: none` under `strace -f -e trace=network,execve`. It passes only when all three hold:

- the trace shows the `bun` and cook processes under kitchen (`execve`);
- there is no `AF_INET` or `AF_INET6` socket call;
- a **positive control** fails it: the same harness, with a traced child that opens a loopback TCP socket, must be
  reported as FAIL.

`scripts/check-offline-install.sh` remains what it is: evidence about installing kitchen's own build tools.

### 2.17 Packaging

**One file** (O7): `kitchen-<version>.mjs`.

- **The bundler** is `scripts/bundle-esm.mjs` (Node builtins). It joins `tsc`'s ESM output: each module is wrapped in
  a function that returns its exports, and `node:` imports are kept at the top. It accepts only the restricted form
  `tsc` emits for this repository (static relative imports and `export` declarations), refuses anything else, and
  its tests feed it each refused form.
- **Why not an existing bundler.** esbuild and rollup would be the first non-TypeScript build dependency, with
  platform binaries (esbuild) or optional native packages (rollup 4). They are not in the offline-installable pinned
  set (`scripts/install-offline.sh` installs exactly three tarballs). They would also make README line 142
  ("TypeScript and Node typings") false. The bundler's input is first-party `tsc` output only, and the whole CLI test
  suite runs against the bundle. That bounds the risk (§8).
- **Modes of the same file.** The cook adapter runs as `[node, kitchen.mjs, --spec, ...]`; a first word `--spec` is
  never a kitchen op. The guard is ported to JS as `kitchen.mjs __guard <mode> <log> <unit> <systemctl> --user
  <args>`, with the shell guard's rules and its tests. The store reader is gone; since 2e it is the plugin's.

**Guard argv is defined once.**

- `guardArgv(mode, log)` builds the argv for both `engineRequest` and kitchen's own guard calls.
- `guardVerb(argv)` reads it back for `gatedRun`. It recognizes the guard by `argv[0..2]` equal to
  `[node, kitchen.mjs, '__guard']`, and finds the verb after the fixed prefix length that the same constant defines.
- The run boundary accepts exactly three forms and refuses every other argv, never passing it through: the guard's
  form; the adapter's form; and the **health command** of the build being health-checked, word for word as the
  engine read it from that build's lock (`deploy.ts:1123-1128` sends `health.command` through the same runner). The
  boundary is told the expected health argv by kitchen (the target build's lock, and on rollback the previous
  build's), so a lock-declared health command is the one non-guard child allowed, and only with `cwd` that build.
- **The test drives the packaged file**, in two halves that must both pass. Denied: the engine's activation runs
  through `kitchen-<version>.mjs` with a stand-in `systemctl`, and the local check is not taken up; the stand-in's
  log must show **no** `restart` or `start` verb at all. Allowed: the same, with the local check taken up and a lock
  that declares a health command; the unit starts, the health command runs once and succeeds, and the activation is
  green. A bundle that refuses every start passes the first half and fails the second. Guard unit tests alone are
  not enough.
- The guard's argv is not part of the request identity, and a test asserts that.

**`kitchen-bootstrap.sh`** (POSIX sh, offline). The release digests are written into it at release time.

1. Refuse to run as root.
2. `sha256sum -c` the Node tarball and `kitchen-<version>.mjs`.
3. Install the files into content-addressed directories: Node into `<base>/.kitchen/node/<sha256>/`, and the bundle,
   0444, into `<base>/.kitchen/kitchen/<sha256>/kitchen.mjs`. An existing directory is reused only if its files
   hash to the expected digests. Otherwise it is refused and never overwritten.
4. Write the launcher `~/.local/bin/kitchen` (`exec <node> <kitchen.mjs> "$@"`), with byte ownership: the bootstrap
   records the exact bytes it wrote in `<base>/.kitchen/launcher.json` (path, sha256). A later bootstrap replaces
   the launcher only when its present bytes hash to a recorded digest. Anything else at that path is refused.
5. Print the node executable's sha256, the value for `pins.node.sha256`.

**Distribution.**

- The release artifacts (`kitchen-<version>.mjs`, `kitchen-bootstrap.sh`, `SHA256SUMS`) are attached to an annotated
  tag of this repository. The tag message carries the same `SHA256SUMS`.
- The operator checks the bootstrap's digest against the tag before running it. That step is trust on first use of
  the repository, as the docs say.
- The first release is `0.1.0`.
- The repository maintainers own the release: they run the qualification of sub-slice 2n before tagging.

**A new kitchen install is a new path in the drop-in.** Slice 1's "Updating the local check" procedure applies.

### 2.18 Codes after slice 2

Closed kitchen codes:

- slice 1's codes: `E_CONTRACT`, `E_DECL`, `E_INPUT_MISSING`, `E_INPUT_DIGEST`, `E_RECIPE`, `E_HOST_PREREQ`,
  `E_SUDO`, `E_SECRETS`, `E_NOT_PREPARED`, `E_OFFLINE`, `E_CHECK`, `E_ENGINE`, `E_UNIT`, `E_UNIT_CONFLICT`,
  `E_RECEIPT`, `E_FAILED`;
- new: `E_DECL_EXISTS`, `E_TEMPLATE`, `E_FETCH`, `E_INPUT_STORE`, `E_PLUGIN`,
  `E_ABORTED` (install/update interview cancelled or first-use trust declined);
- renamed from slice 1: `E_STATE_EXISTS`, `E_STATE_SEED`, `E_STATE_CHECK`, `E_DATA_DIR`.
- added with `state.<key>.init.okfy` ([State init](../kitchen-cli.md#state-init-a-fresh-bundle_uid-from-okfy)): `E_STATE_INIT_PIN`,
  `E_STATE_INIT_REFUSED`, `E_STATE_INIT_UNCONFIRMED`;
- added with [`kitchen adopt`](../kitchen-cli.md#going-on-with-an-older-agents-conversation): `E_ADOPT`.

Exit statuses: 2 for `E_CONTRACT`, `E_DECL`, `E_SUDO` and `E_SECRETS`; 3 for `E_CHECK`; 1 for everything else.

Renames (O1):

| Slice 1 | Slice 2 |
| --- | --- |
| `E_MEMORY_EXISTS` | `E_STATE_EXISTS` |
| `E_MEMORY_SOURCE` | `E_STATE_SEED` |
| `E_MEMORY_DNA`, `E_MEMORY_POLICY`, `E_MEMORY_IDENTITY` | `E_STATE_CHECK`, with the check's name (`template.bundle_memory.dna`, ...) and the plugin's optional `code` |
| `E_STORE` | `E_DATA_DIR` |

## 3. Where slice 1's code goes

| Slice 1 | Slice 2 |
| --- | --- |
| `decl.ts` | core: layers, own-key checks, the merge, the grammars of §2.1 |
| `ops.ts` `checkInputs`, `inputPath` | core, the store reader (§2.3) |
| `ops.ts` `checkRecipe` | core: the generic rules on the effective recipe, and the external-server rules. Plugin: the bundle-memory rules |
| `ops.ts` `okfyInstalled`, `okfyChecks`, `okfyReceipt`, `packDataArg` | core, generalized to `externals.<server>` |
| `ops.ts` `snapshot`, `copyIsPrivate`, `treeInventory` (`ops.ts:1302ff`) | core, `src/kitchen/state.ts` |
| `ops.ts` `readStoreCopy` | core "copy the readback entries", plus the plugin's `state`/`milestone` |
| `ops.ts` `secretsCheck`, `ensureSecretsFile` | core, on the secrets reader (§2.11) |
| `ops.ts` `startVerified` | core, the three cases of §2.14 |
| `memory.ts` `occupied`, `canonicalAncestors`, `renameNoReplace`, `journaledScratch`, `recoverScratch`, `writePrivate`, the marker, `checkGitConfigClean`, `git` | core, `src/kitchen/state.ts`. The marker generalizes to every kind (§2.4) |
| `memory.ts` `createdByKitchen` | core: the generic origin proof (§2.4) |
| `memory.ts` `preparePack` | core: the `git` initializer |
| `memory.ts` `readDnaManifest`, `checkPolicy`, `checkMemoryType`, `frontmatterFields`, `effectiveOkfyEnv`, `checkIdentity`, `inspectPack`'s DNA/policy/type/identity | plugin `plugins/bundle-memory.ts` |
| `store-reader.ts` | plugin `plugins/bundle-memory.ts`, the `milestone` and `state` hooks |
| `errors.ts` memory codes | renamed (§2.18) |
| `scripts/takeover/systemctl-guard` (for kitchen) | `kitchen.mjs __guard` (2m). The takeover runner keeps the shell guard |

## 4. Sub-slices

Each sub-slice is one implement-and-review round. Each one ends with `npm test`, `check:public` and
`check:public:dist` green. `docs/kitchen-cli.md` is updated to exactly what it implements, and each test named under
"Owns" lands in it.

- "**e2e**" means `scripts/kitchen-e2e.mjs` on `dist/`: a fresh 0700 `HOME`, a login's environment, no
  `~/.gitconfig`, no network, a non-credential-shaped canary secret, and the stand-ins of `test/kitchen/world.mjs`.
- A sub-slice **owns** the README claims (§5) whose final acceptance test it adds. It **keeps** every claim already
  signed off: the claims tests of earlier sub-slices stay in `npm test` and must stay green.

```
2a ─▶ 2b ─▶ 2c ─▶ 2d ─▶ 2e ─▶ 2f ──┐
                   │                ├─▶ 2g ─▶ 2h
                   └──▶ 2i ─────────┤    ├──▶ 2l (measurement first; owner if it fails)
                         │          │    └──▶ 2j (also needs 2e, 2f, 2i)
                         └──▶ 2k
all ─▶ 2m ─▶ 2n
```

Each edge is a test prerequisite, not only a code one:

- 2i needs 2d: its canary search covers plugin requests captured by a fixture plugin;
- 2g needs 2i: the README's `agent.yaml` declares a secret, so running `plan` on it needs the placeholder state of
  §2.11;
- 2j needs 2g: its README upgrade test fetches a second template commit; and 2e (the upgrade hook), 2f (templates),
  2i (values, for rotation);
- 2k needs 2i: its lifecycle tests start the unit, and after 2i there is no `--mock`.

2e and 2f can run in parallel with 2i, and 2k in parallel with 2e to 2j. Recommended serial order: 2a, 2b, 2c, 2d,
2i, 2e, 2f, 2g, 2h, 2j, 2k, 2l, 2m, 2n.

**Oracle controls.** Every sub-slice that adds an engine option or changes an engine route (2c `release_policy`, 2i
`kitchen_secrets` and the safe opened read of `secrets.env`, 2j `start_inactive` and `restore_inactive`, 2k
`retire`) re-runs, with the options absent: the port corpus (`test/corpus`), the legacy
explicit-identity **exact** replay (`ts_driver.mjs` with `identity`), and the normal D5 adapter-identity comparison
(`test/unit/corpus.test.js`, which is not byte-for-byte the oracle even today), and `test/port-rulings.golden`. It
adds positive kitchen tests with the options present.

### 2a. Declaration schema (pure)

- **Depends on:** nothing.
- **Scope:**
  - `src/kitchen/decl.ts` for §2.1: the three document kinds, the discriminator, own-key checks per layer (nested
    keys included), the merge, every grammar and reserved name, the capability rules of §2.9, the reserved secret
    names of §2.11 and the overlap rules;
  - the schema only. Ops still run slice 1's reader. The new validator is exported and tested, and nothing calls it
    yet;
  - schema validity is separate from executable modes. A declaration with secrets, `extends` or a live provider is
    **valid** here, and whether an op can run it is decided by the ops in later sub-slices.
- **Unit tests:**
  - every key in the wrong layer, nested keys included, gives `E_DECL` naming the key and the layer;
  - discriminator missing or different in either layer;
  - a template with `extends`;
  - every grammar: each refused form, including `../`, `.git`, a leading `/`, an empty component, an over-long
    path, `example.invalid:443/demo`, a user in a source, an IP literal, a URL with a query;
  - reserved state keys and secret names;
  - overlapping paths;
  - capability rule combinations;
  - a slice-1 declaration names the cutover.
  - **README examples:** the two YAML blocks of `README.md`, read from the file, with their placeholders replaced by
    fixture values, parse, pass their own-key checks, merge, and validate. That includes the non-empty
    `agent.secrets` of line 92.
- **Owns:** none (prerequisite of C9b, C10b, C76, C95, C136a, C136c).

### 2b. State ownership and the input store reader

- **Depends on:** 2a.
- **Scope:**
  - the ops move to the new standalone schema, and slice 1's reader goes;
  - the input store **reader** (§2.3). Tests write objects directly;
  - §2.4 in full: the kinds `git` and `empty`, `data_dir` under a marker, the generic origin proof, the prepare
    transaction (preflight of every target, scratches, one coherent view, content lock, publication, crash recovery),
    frozen digests and agreements **before the first start**;
  - O11 ordering: no sudo before the preflight is green; linger stays recorded-only until 2i;
  - the recipe keeps slice 1's literal-path rules until 2c. The bundle-memory checks stay in process behind
    `plugin: {builtin: bundle-memory}`, a transitional key that no release carries. `start` still needs `--mock`;
  - the cutover: a slice-1 root is refused without a write.
- **Unit tests:**
  - every slice-1 test on the new shape;
  - a plain agent (no state, externals or plugin) through `plan → prepare → verify → start --mock → readback`;
  - `E_STATE_EXISTS` for each of: an empty directory, a dangling link, a safe existing `data_dir` with no marker;
  - **two resources where the second is occupied: nothing is written for either**;
  - a symbolic-link ancestor of a target;
  - a failed cross-resource check: no scratch is left, and nothing is published;
  - **a scratch modified between the check and publication: refused**, at each interval: during the check, **between
    the check's return and the next inventory** (a seam that fires immediately after the check returns), before the
    marker, and after the rename. Each is refused or red as §2.4 step 5 says, and a mode-only change (`chmod`) counts;
  - a collision found by `RENAME_NOREPLACE` after the first resource was published: the receipt lists what was
    published, and a re-run continues;
  - a crash at each step (seam): recovery;
  - frozen: the seed digest is recorded; an edited frozen file is red with both digests; `agreed` makes it green; a
    runtime edit makes `verify --local` red and the stand-in manager does not start the Host; a mutable edit changes
    nothing; a link, a hard link, an **intermediate link** and a missing named file under a frozen path are each red;
  - linger: a bad input, path or secrets-file mode refuses before the stand-in `sudo` is called;
  - store reader: a link object, a wrong mode, two links, a wrong digest;
  - a slice-1 root.
- **e2e:** the slice-1 chain on the new shape with `builtin`, then the plain agent.
- **Owns:** C11a, C11c, C11d, C5j, C136e.

### 2c. Release identity, effective recipe, externals

- **Depends on:** 2b.
- **Scope:**
  - §2.5, §2.6 and §2.7: bindings and `parameters`/`settings`; `externals.<server>`; the policy; the engine option
    `release_policy` and `deployment.json`'s record;
  - release records; the locator and the constant drop-in;
  - `verify --local` from the release record;
  - the profile digest in receipts. Profile changes come in 2j.
- **Unit tests:**
  - bindings: a pointer that misses, hits a non-null value, or is named twice; a non-null `/agent/model`;
  - a changed model, setting or home is a new request id;
  - **an agreement-only change is a new request id with its own release record**. A plugin-only change is tested
    with real plugin bytes in 2d; here only the pure function: a policy whose plugin digest differs has another id;
  - **the adapter boundary** (finding 1 of the second review): CLI `plan` → `prepare` **through the adapter's own
    `main`** (`test/corpus/adapter_seam.mjs`, which takes out only the cook-tree check, or the real adapter with a
    reviewed cook repository) → `start --mock` (which activates the release: it sets `current` and installs the
    locator; `prepare` alone does neither) → `verify --local`. `deployment.json` has keys exactly `config` and `pins` and equals
    the policy-free spec byte for byte; `plan`'s build id (from `nameBuild`) equals `prepare`'s build directory
    (from `dispatch`); a second `prepare` reuses the build; a tampered `binding.json`, `policy.json` or
    `deployment.json` each makes `verify --local` red (`unit.release`). A unit test of the request id, or an adapter
    that only writes a fixture lock, does not count. Control: a spec with one more top-level key is refused by the
    adapter (`normalized deployment spec required`);
  - **with a candidate prepared and not started, restart the deployed unit through the stand-in manager: its local
    check uses the deployed policy, not the candidate's, and is green.** The candidate differs by policy only (an
    agreement-only change); the same case with real plugin bytes is 2d's;
  - `verify --local` is red on a `policy.json` whose sha256 differs from `binding.json`'s `policy_sha256`, and on a
    `cook-recipe.json` that is not the policy's. The plugin-copy case is 2d's;
  - an existing release record with other bytes is refused, never replaced;
  - engine: without `release_policy`, the oracle controls of §4's preamble;
  - externals: a name other than `memory`, two servers, the receipt wording;
  - **independent runs at the same logical absolute paths** (two fresh worlds, each with the same `HOME` path,
    removed in between) give the same request id and the same effective recipe bytes, and a **different home is a
    different id** (C5e). This is a statement about request identity, not about the build tree's bytes (E8).
- **e2e:** the chain with bindings; restart after a candidate is prepared.
- **Owns:** C5e, C137b.

### 2d. Plugin runner and protocol

- **Depends on:** 2c.
- **Scope:**
  - §2.8 execution: the fixed loader, the stdin frame, the environment, the limits;
  - §2.9 in full;
  - §2.10's sections, statuses, precedence and copies;
  - tested with **fixture plugins** (small `.mjs` files in `test/plugins/`). Bundle-memory stays `builtin`, adapted
    to return the same typed results.
- **Unit tests:**
  - for each of the 8 capability combinations, one conforming plugin gives the specified sections, and one
    malformed result gives `template.plugin` with the fixed word. Malformed cases include a missing key, an extra key,
    a duplicate key, a nested value, a control character in `detail`, a duplicate check name, the wrong hook, the
    wrong milestone name, a credential-shaped scalar, two lines, oversized output, a timeout and a non-zero exit;
  - a plugin that prints to `console.log` as well as returning;
  - a plugin that imports a relative file fails (`exit_status`);
  - replacing the plugin copy while a hook runs changes nothing, because the bytes came from stdin;
  - **a plugin-only change** (two fixture plugins, same declaration otherwise) is a new request id with its own
    release record;
  - **the deployed plugin copy**: with the release of fixture plugin A started (`start --mock`) and a candidate with
    fixture plugin B prepared and not started, a restart through the stand-in manager runs the local check with
    `releases/<deployed id>/plugin.mjs` (A's bytes: the hook records which plugin ran) and is green; `verify --local`
    is red (`template.plugin`, `digest`) when that copy is replaced by bytes that do not hash to the policy's plugin
    sha256, B's included;
  - the `phase: upgrade` result schema: `compatibility` required there and refused in every other phase (its
    semantics are 2j's);
  - a wrong digest is `template.plugin` (`digest`) and nothing runs;
  - **`plan` with a plugin: a value-free inventory of the root, the home, the store and a private `TMPDIR`, taken before and
    after, is equal** (C47);
  - the plugin's environment and request hold no canary value, and the request of a `state`/`milestone` hook holds
    no live path;
  - readback precedence:
    - a running unit gives `not_read` for both sections, and no live file is opened (a seam on `open` that throws on
      live paths);
    - a manager that does not answer gives `not_read` plus a red `unit.answered`;
    - an unreadable copy gives `state: failed` and `milestone: unknown` (`reason: unreadable`), each with a red
      check, never `not_observed`;
    - milestone, from a fixture plugin over copies: a valid record is `observed`; a readable snapshot with no record
      is `not_observed`; a **stale**, **wrong-release** and **malformed** record are each `unknown` with that reason,
      never `not_observed`; a hook that writes into its copy gives `copy_changed`;
    - copies keep modes: frozen seed files of mode 0644 and 0755 give the same frozen digest on the copy as on the
      resource, with no drift; a mode-only change to a frozen file is red;
    - no plugin gives `unsupported` and the plugin is not called;
    - readback exits 0 with `unsupported`, `not_read` or `not_observed` and every check green;
  - a red `phase: prepare` check refuses publication of every new resource.
- **Owns:** C47, C53.

### 2e. Plugin migration: bundle-memory leaves the core

- **Depends on:** 2d.
- **Scope:**
  - `plugins/bundle-memory.ts`, one file emitted by `tsc` (§2.8);
  - every bundle-memory function of `memory.ts`, and `store-reader.ts`, moves into it;
  - `builtin` is removed;
  - `test/plugins/conformance.mjs`.
- **Unit tests:**
  - every former memory test (DNA vectors, policy, type, identity, boundary fields) passes through the plugin;
  - conformance: each hook on fixtures, with value-free inventories of every path given, before and after, equal;
  - the emitted file has only `node:` static imports and one `createRequire` site;
  - `build_app` with a group-writable ancestor stops readback;
  - a grep test: no file under `src/` names bundle-memory, OKFy, Chronicle or DNA. One documented exception:
    the opt-in fresh-pack initialisation `state.<key>.init.okfy` may name OKFy, and only in
    `src/kitchen/okfy-init.ts`, its import and single call site in `prepareState`, the `init.okfy` schema fields in
    `decl.ts` and the three `E_STATE_INIT_*` descriptions; and `kitchen adopt`, which has the same pinned OKFy check a
    filled memory and looks for the ref OKFy sets at a first Review. The guard lists these as exact lines, each allowed once, so
    the dependency stays visible and is not renamed away. A control test shows that any other mention still fails;
    see [State init](../kitchen-cli.md#state-init-a-fresh-bundle_uid-from-okfy);
  - readback copies of the pack and the store; `milestone: observed` from a stand-in boundary record; `not_observed`
    for an empty store; `unknown` for a malformed and for a stale boundary record;
  - the milestone hook reads the copied record with a read-only parse: the copy's inventory is equal before and
    after the hook, with the real Chronicle where `world.mjs` has it. If no non-writing reader can be built for the
    record, the template does not declare `milestone` (it is `unsupported`), and the 2e report says so.
- **e2e:** the bundle-memory chain through the out-of-process plugin, a restart that runs `verify --local` with the
  plugin, and readback from copies.
- **Owns:** C5g, C11b, C65, C138d.

### 2f. Templates offline

- **Depends on:** 2e.
- **Scope:**
  - §2.2 without Git: ops resolve `extends` from the store (`objects/<extends.sha256>/template.yaml`), staged in tests;
  - the template provenance field (`commit_observed: "not observed"` until 2g);
  - release records keep `template.yaml`;
  - readback's `config` section from the deployed record.
- **Unit tests:**
  - README-shaped fixtures (the README's two examples with placeholders replaced and `agent.secrets: []`, since
    live secrets are 2i's) run `plan` and `prepare` against a fixture store holding the template. The README's own
    bytes stay 2a's schema fixtures, and run executably in 2g;
  - the resolved declaration and the standalone declaration written by hand have **equal effective configuration**
    (resolved declaration apart from provenance, effective recipe bytes, engine config) and **distinct policy and
    build ids**, because the policy holds `null` against non-null provenance (§2.7);
  - a missing template object is `E_INPUT_MISSING` (`extends`), and a wrong digest is `E_INPUT_DIGEST`;
  - `verify --local` and `readback` of the deployed release stay green after the template is removed from the store
    and after `agent.yaml` is edited (`config.caller.matches_deployed: false`);
  - a credential-shaped string in a template is refused;
  - `git` set without a `kind: git` resource is accepted and reported `unused`;
  - template checks inherited: the plugin is pinned by the template, and the instance cannot name it.
- **e2e:** the bundle-memory agent as template plus instance, with the store staged by hand.
- **Owns:** C5f, C9a, C9b, C9c, C10b, C50, C74, C126, C127, C128, C136a, C136b, C136c, C138a.

### 2g. `kitchen fetch`

- **Depends on:** 2f, 2i.
- **Scope:**
  - §2.12 F1 to F10: the store writer, the store lock, `staged/`, downloads (injected seam), template Git (§2.2) for
    local and https sources (https through a loopback mirror in e2e only), observation records and `SHA256SUMS`;
  - `fetch` without `host_packages`.
- **Unit tests:**
  - **the README's pins from an absent store**, using a fixture template repository whose files sit at the README's
    `input` paths: every object fetched from template blobs, `template.yaml` published at
    `objects/<extends.sha256>/template.yaml`, `SHA256SUMS` passes `sha256sum -c`, and `plan` on the README's own
    `agent.yaml` (one declared secret, placeholder file) is green offline;
  - **refusals from an absent store**, each leaving nothing at `inputs.dir` (and an existing store's inventory and an
    innocent agent's content unchanged): a bad last digest; a correctly digest-pinned **credential-shaped recipe**
    (`E_RECIPE`); a `url` input with **no transport** (the seam refuses, `E_FETCH`);
  - two fetches creating the same absent store at once: one rename wins, the other continues on the existing store,
    both green;
  - **a paused writer beside an absent store** (forced interleaving, not a race left to chance): fetch A is paused by
    a seam after its private store is populated and before its rename. Fetch B then runs from start to end on the
    same absent store. B lists A's scratch under `scratch_not_owned`, never opens or removes it (A's scratch inventory,
    device and inode are equal before and after B), and publishes by its own rename. A resumes, gets `exists`,
    removes only its own scratch and finishes on the published store. Both green. Variant: B is refused (a bad last
    digest) while A is paused: B removes only its own scratch, and A then publishes;
  - **a pre-existing matching sibling**: a directory `.<leaf>.kitchen-new-sentinel/` of this account, holding a
    sentinel file, exists beside the absent store before the test. Its inventory (names, bytes, modes, device and
    inode) is equal afterwards in each of: a successful fetch; a refused fetch (bad last digest; credential-shaped
    recipe); and a re-run after a crash at each of F4 to F8. Each receipt lists it under `scratch_not_owned`;
  - **a cache hit does not skip role validation**: declaration D1 pins, as an opaque input, bytes that are a
    credential-shaped recipe, under the basename `recipe.json`, and its fetch publishes them. Declaration D2, sharing
    the store, pins **the same bytes and name** as its `agent.recipe`, plus one other input that is absent and has a
    source. D2's fetch is `E_RECIPE`, and publishes nothing: the other object is absent, `SHA256SUMS` and the
    observation records keep their bytes and inode. (The uncached bad recipe is the refusal case above; this is the
    cached one);
  - **observation bound to the source**: the same commit and digest from another source reports `not observed`;
  - **replay**: a second fetch is `changed: false`; `SHA256SUMS` and the observation record keep their bytes and inode;
  - **a same-name upgrade**: a second template commit changes `recipe.json`'s digest. Both objects coexist, the
    upgrade fetch succeeds, and fetch back at the first commit is `changed: false`;
  - **cached-correct bytes**: with the commit absent from the source, `E_TEMPLATE` and `commit_observed` stays
    `not observed`; with a commit whose blob differs, `E_TEMPLATE`. Neither claims Git verification, and the cached
    objects are untouched;
  - **a bad last input** (the third of three downloads has a wrong digest): nothing is published, and `.tmp` is empty
    afterwards;
  - two missing inputs with no source are both listed, and nothing is changed;
  - **racing fetches** of two declarations sharing the store and an input: serialized. Both end green, and after
    both, each one's `SHA256SUMS` lines are present;
  - **replacement** (seams between steps): `inputs.dir` replaced by a link, an ancestor replaced, the temporary file
    replaced before the rename. Each refuses and publishes nothing further, and the receipt says so;
  - a **link** existing at `objects/<sha256>/<name>`, at `objects/<sha256>` and at `SHA256SUMS`: refused without
    following;
  - a crash at each of F4 to F8 (seam), then a re-run: green. For an existing store the re-run removes the stale
    `.tmp` entries; beside an absent store the crashed run's scratch is left untouched and listed under
    `scratch_not_owned`;
  - Git isolation:
    - a `HOME/.gitconfig`, `GIT_CONFIG_SYSTEM` and `GIT_CONFIG_GLOBAL` in the caller's environment that set a
      credential helper, an askpass program and `include.path`, each a script writing a canary: no canary is
      written;
    - a local source whose own config sets `core.fsmonitor` and hooks: no canary;
  - tree entries: a symbolic link (`120000`), a submodule (`160000`), a tree, and a too-large blob are each refused
    **before** `cat-file blob`;
  - redirects: to http, a loop over 5, and the size limit;
  - **the two inherited TLS flags, each on its own**: `NODE_EXTRA_CA_CERTS` alone, and `NODE_OPTIONS` alone, at
    `fetch`'s entry. Each is `E_CONTRACT`, checked before `process.env` is replaced and before any fetch work: no
    scratch, no Git argv (stand-in `git`), the transport not called, nothing at `inputs.dir`. These are entry
    preconditions. They do not by themselves show which roots the download client trusts; the e2e does;
  - `plan`, `prepare`, `verify`, `readback` and `start` make **no remote access**: the transport seam throws, and a
    stand-in `git` records every argv; none names the template source, an https URL or a repository other than the
    seed bundle inside `prepare`'s scratch (the `git` initializer fetches that local bundle, `memory.ts:564`, and
    that is allowed). `remove` is 2k's;
- **e2e:** `fetch` against a loopback HTTPS mirror with a throwaway CA made by `openssl` at test time. The fixture
  trust root reaches **each actual transport**: Node's download through the injected transport seam's own `ca`
  option, and Git through a test-only seam of the e2e harness that adds `-c http.sslCAInfo=<fixture CA>`. Neither is
  reachable from the CLI or the environment: with `GIT_SSL_CAINFO` and `SSL_CERT_FILE` set to the fixture CA, the
  CLI's `fetch` still fails TLS (Git's environment is built from nothing, §2.2); and since Node applies
  `NODE_EXTRA_CA_CERTS` and `NODE_OPTIONS` before kitchen can scrub them, `fetch` refuses with `E_CONTRACT` when
  either is present at entry. **The download's production trust path is tested apart from Git**: the template comes
  from a local source, so Git succeeds; one pinned input has a `url` on the loopback mirror; and the CLI's `fetch`
  runs with the production transport (not the seam's `ca` option) and with `SSL_CERT_FILE`, `SSL_CERT_DIR` and
  `GIT_SSL_CAINFO` pointing at the fixture CA. The download fails TLS (`E_FETCH`, naming that input), and nothing is
  published. A Git TLS failure before any download is not this control. Production trust is never widened. Then the
  lifecycle with the network removed (`unshare --net` around every later op).
- **Owns:** C5d, C10a, C44a, C76, C95.

### 2h. `kitchen new`

- **Depends on:** 2g.
- **Scope:** §2.13.
- **Unit tests:**
  - with `--commit`, and resolving `HEAD` (the TOFU wording appears in both the receipt and `--human`);
  - an existing output file is `E_DECL_EXISTS` and is left untouched;
  - the written instance parses. With a Git-backed template, `plan` is `E_DECL` at `git.email` until the README's
    edits are made, and green after them with the inputs fetched;
  - a template without Git state gives no `git` block;
  - an invalid name, a source with a port or a user, and a relative `--out` are each refused;
  - `new` creates nothing but the declaration (inventory of the home before and after).
- **e2e:** `new` from a local template repository, edit, `fetch`, `plan`.
- **Owns:** C5b, C22, C25a, C25b, C130.

### 2i. Secrets and live mode

- **Depends on:** 2c (the locator drop-in), 2d (fixture plugins, for the plugin-request sink). It can run in
  parallel with 2e and 2f.
- **Scope:**
  - first, measure how the pinned Host takes its key, and record it in `docs/kitchen-cli.md`;
  - then §2.11: reserved names, the reader, `--secrets-fd`, the value map through `dispatch`, the environment
    allowlist for every op, stdin, the `env -i` drop-in, the scrubber on every sink, the withheld replacement, and
    the `{}` placeholder and its statuses, the engine's safe opened read of `secrets.env` on every route and
    kitchen's policy on it only under `EngineOptions.kitchen_secrets`, fd 0 for every op, and the
    proof of an engine-owned build used by every `secrets.env` deletion (the deletion after an upgrade is 2j's);
  - linger for every provider;
  - `start` without `--mock`.
- **Unit tests:**
  - **the canary**, a value that is not credential-shaped, given once on descriptor 0, once on descriptor 5 and once
    in the file. It appears in no file except the secrets file (file mode only) and the current build's
    `secrets.env`. The search covers:
    - the root, the home, the store, the unit directory and the receipts;
    - `kitchen.log`;
    - the stand-in manager's journal file;
    - every captured stdout and stderr, including `--human` and the output of `verify --local`;
    - every plugin request (captured by a fixture plugin) and every engine request (captured by a seam);
    - every child's argv and environment, recorded by stand-in tools;
  - **every refusal** of §2.11: `E_SECRETS`, exit 2, with no deployment effect (no build, unit artifact or `current`
    change). Refusals still emit their receipt, and the test checks that separately. It covers both sources at once,
    names that differ, a short value, a value with NUL or LF, a closed descriptor, a directory as descriptor, a pty
    (terminal), oversized input and not-JSON. `--secrets-fd` on another op is `E_CONTRACT`;
  - **hostile replacement**: the secrets file replaced by a link before `start`, a file of mode 0644, a parent
    directory of mode 0755. Each is refused before the lock;
  - **the file replaced after it was read** (seam): the engine receives the values read, and nothing re-opens the
    file (a seam on `_read_secrets` that throws);
  - a reserved name (`PATH`, `NODE_OPTIONS`, `LD_PRELOAD`, `HOME`, `XDG_RUNTIME_DIR`) is `E_DECL`;
  - children: the stand-in `systemctl`, cook adapter and health command each record their environment and fd 0. None
    holds a value, and fd 0 is `/dev/null` or closed. The fixture plugin records its environment and fd 0 too: no
    value, and fd 0 is the **fresh protocol pipe** that carried its own request frame (§2.8), not `/dev/null` and not
    the inherited descriptor (its device and inode differ from kitchen's original fd 0 and from the `--secrets-fd`
    descriptor, and the frame holds no value);
  - **`verify --local` started the way the unit starts it**, with the values in its parent's environment (the
    stand-in manager applies the `EnvironmentFile`): its own `process.env` holds no value, and its output holds no
    value;
  - a receipt that would hold a non-credential-shaped value is withheld. The replacement holds no `changes` and no
    field of the original;
  - `agent.mode` is an unknown key, and `--mock` is an unknown argument;
  - linger runs through a stand-in `sudo` for a mock provider too;
  - `verify --local` is red when the names in `secrets.env` differ from the declared names;
  - **descriptor mode from an empty-file setup**: `prepare` creates `{}`; `verify` is green with
    `secrets_file.values: descriptor_required` before any descriptor exists; `start --secrets-fd 5` is green;
    `start` without it is `E_SECRETS`. The locked verification of `start` takes the map: a seam counts opens of the
    secrets file, exactly one per `start` in either mode;
  - **the old `secrets.env`**: a link, a mode 0644 file, and a malformed line at `<build>/secrets.env` before a
    rotation each refuse with `E_ENVIRONMENT_FILE` before any write (`current`, units and the file unchanged);
  - **kitchen's policy stays off the unopted engine route**, two cases side by side on the same `secrets.env` shape:
    - positive legacy replay: an engine request **without** `kitchen_secrets` whose config has a `secret_files`
      record `{secret: EXAMPLE_KEY, env: EXAMPLE_FILE}` and a direct secret with a 3-byte value. The first activation
      writes `secrets.env` holding `EXAMPLE_FILE` (not `EXAMPLE_KEY`) and the short value. A replay with the same
      values takes the unchanged path, and a rotation of the short value activates, both green, as today; a link at
      that `secrets.env` is still refused (the safe I/O applies to every route);
    - the strict kitchen refusal: the same `secrets.env` read with `kitchen_secrets` (names other than the declared
      ones, a value under 8 bytes) refuses with `E_ENVIRONMENT_FILE` before any write;
  - **fd 0 on the direct route**: in file mode, with kitchen's own stdin a pipe holding a marker, the stand-in
    `systemctl` records fd 0 for the engine's direct `show -p EnvironmentFiles` call (`_check_environment_file`,
    which bypasses `gatedRun`) and for the health command: `/dev/null` both times. The same for every op;
  - the owned-build proof: a foreign directory and a link to a directory under `builds/` are not proven, and a
    proven build with a `secrets.env` link is refused without following;
  - the oracle controls of §4's preamble, without `kitchen_secrets`.
- **e2e:** a stand-in Host checks, from its own environment, that the declared name holds the canary, and makes no
  network call. Three starts: `--secrets-fd 0`, `--secrets-fd 5`, then from the file.
- **Owns:** C5h, C5k, C12a, C13a, C13b, C29, C32, C37, C56, C60, C138b.

### 2j. Starting over a deployed release

- **Depends on:** 2c, 2e, 2f, 2g, 2i.
- **Scope:**
  - §2.14 in full: the three cases, `check_activation` on every activation, the engine options `start_inactive` and
    `restore_inactive`, success and rollback confirmation, profiles fail-closed, agreements after launch only while
    stopped, and deletion of superseded `secrets.env`;
  - O15 enforcement.
- **Unit tests:**
  - upgrade over a running old release and over a **stopped** one. The stand-in Host's log shows the old release was
    **never started** during an upgrade over a stopped unit;
  - **rotation**, same release, stopped: the unit starts once, with the new values only. Same release, running: one
    restart with the new values;
  - **same release, stopped, identical values** (the engine's unchanged path): the manager's log shows one
    `daemon-reload` and then one start, the gate passes, the receipt is `changed: true` with `started`, and the Host
    runs once;
  - **failure before the switch** (`check_activation` refuses, environment-file write fails): `current` is
    unchanged, and no `restart`/`start` appears in the manager's log;
  - **failure after the switch** (health fails): rollback. The previous release is active exactly if it was before
    (both variants). Its `verify --local` is green against its own policy. The candidate's `secrets.env` is gone;
  - **rollback over a stopped deployment with the candidate actually active at failure**: the stand-in Host of the
    candidate is a live process when its health command fails. Afterwards the candidate's process is gone (its PID
    is not alive), the manager shows the previous fragment and `isStopped`, the previous release was never started,
    and the log shows exactly one guarded `stop` of this unit. Process identity and state are checked, not only the
    pointer and a restart count. Variant: the stand-in refuses the stop, or the unit stays active: unconfirmed,
    everything kept (the candidate's `secrets.env` included), exit 1;
  - **a same-name unit on the wrong fragment at rollback**: over a stopped deployment, the candidate's health fails
    while the stand-in manager shows `connectome-<name>.service` active but loaded from a fragment other than the
    candidate's (a copy under `/etc/systemd/user`, and, separately, the previous build's fragment). The operand is
    this unit, so the guard alone would allow the stop; the engine must refuse it. The manager's log has **no
    `stop`**, the rollback is unconfirmed, everything is kept, exit 1;
  - **a failed same-build rotation**: the restored `secrets.env` holds the old bytes and is not deleted by cleanup;
  - a stopped upgrade fails before candidate load (secret files, unit-link write, exclusivity check or reload):
    when the previous fragment is positively stopped, restore it without stop or start, confirm rollback and remove
    the candidate environment; rerun `start` normally. A foreign fragment or missing stopped-state proof leaves
    the rollback unconfirmed, sends no stop, and keeps both environments;
  - the gated runner refuses both `start` and `restart` of the previous release during a stopped upgrade. The
    guard in `stopped-upgrade` mode limits either `start` or `stop` to this unit; a running upgrade uses
    `start` mode, which allows `restart` of this unit but refuses any `start` or `stop`;
  - **bounded cleanup on a successful upgrade**: a foreign directory and a link to a directory under `builds/`, each
    holding a `secrets.env`, keep it and are listed `not_owned`;
  - success: no `secrets.env` remains except the current build's;
  - unconfirmed rollback (the stand-in manager lies): everything kept, exit 1, the inspect list;
  - a plugin-only upgrade and an agreement-only upgrade go through the same path;
  - an agreement change while running is `E_UNIT` and explains the difference; while stopped it is accepted, and the
    unit's next local check uses the new agreement;
  - a frozen-list change without `agreed` is red with both lists; with it, accepted while stopped;
  - profiles:
    - a digest change with the positive compatibility result is accepted, and a red one is exit 3 with nothing
      changed;
    - **an otherwise conforming `phase: upgrade` result that proves nothing is refused before the switch**
      (`current` unchanged, no start or restart in the log): an empty check list without `compatibility`; only
      irrelevant green checks; `compatibility` with another `from` or `to`; `compatible: false`;
    - **a digest change in a template without `check` is refused**, exit 3, `compatibility: unsupported`;
    - the same `id`/`version` with another digest is `E_DECL`;
    - another `id` is refused;
    - a new template commit with the same profile digest is no profile change;
  - the drop-in's bytes are equal before and after;
  - state is kept, byte for byte (inventory);
  - going back to the earlier commit reuses the earlier build.
  - the README's upgrade sequence (line 120) on a fetched second template commit;
  - the oracle controls of §4's preamble, without `start_inactive` and `restore_inactive`.
- **e2e:** an upgrade across two template commits, then back.
- **Owns:** C12b, C120, C138c.

### 2k. `kitchen remove` and `retire`

- **Depends on:** 2c (locator), 2i (`start` without `--mock`). It can run in parallel with 2e to 2j.
- **Scope:** §2.15, and the guard's `remove` mode (shell guard; the JS port is 2m).
- **Unit tests:**
  - install, start, remove, **remove** (identical: `changed: false`, exit 0, the same receipt core), then start
    again: a first start of the retained build;
  - **an unmanaged same-name unit**: loaded from another directory, or a foreign file at the link path, active. It
    gets **no stop** (the manager's log), and `remove` is `E_UNIT_CONFLICT`;
  - a deployment already removed by hand: `absent`, no stop;
  - a modified managed artifact found by the preflight: nothing stopped;
  - **a late conflict**: an artifact modified after the preflight (seam). The stop happened and is reported, the
    rest is kept, the local check is kept, and a re-run refuses;
  - **interrupted retirement** (a crash after the stop, after the artifact removal, after `current`): each re-run
    completes from `partial`;
  - **the unlink/manifest gap**: a crash (seam) after `_remove` has unlinked and before it saved the manifest, for
    each of `90-connectome-env.conf`, `current`, the unit link and the `.wants` link. The re-run classifies `partial`
    from the journal and completes. **`apply` keeps its own rule, case by case**: for each of the four, on a
    **separate copy** of the interrupted state (before the re-run), `apply` gives the same result as the engine before
    2k on another identical copy. It refuses the absent `90-connectome-env.conf` and the absent `current` (`_verify_ownership`), and
    tolerates the absent unit link and `.wants` link, which `_missing_unit_link` deliberately accepts
    (`deploy.ts:1257-1261`). The two refusals are the discriminating ones;
  - **missing `current` and a stale fragment**: a crash after `current` and the unit link are unlinked and before the
    `daemon-reload`; the stand-in manager keeps showing the old `FragmentPath`. The re-run reloads before it trusts
    the view, sends no stop, and completes;
  - **a start after the journaled stop**: the unit shown active on re-run is `E_UNIT_CONFLICT`, with no second stop;
  - **resume before the stopped checkpoint** (a crash after `retire.json` is written and before `retire-step` is
    `stopped`, the unit active). Each case checks the stand-in manager's stop log:
    - a **foreign additional drop-in** (`connectome-<name>.service.d/60-foreign.conf`) added to the same active unit,
      with no journaled artifact and no unit link changed, then a `daemon-reload` by the test, so `FragmentPath`, the
      link and the active state all still match: `E_UNIT_CONFLICT`, **no stop**, nothing removed, the journal and the
      local check kept. The same without the test's reload (`NeedDaemonReload=yes`): refused, no stop, and kitchen
      sends no reload of its own;
    - a **changed running invocation**: the stand-in restarts the unit (new `InvocationID` and `MainPID`, same
      fragment and drop-ins): `E_UNIT_CONFLICT`, no stop;
    - the unit journaled inactive in R1 and active on resume: `E_UNIT_CONFLICT`, no stop;
    - control: the same crash with nothing changed: exactly one guarded stop of this unit, then completion;
    - replacing journaled bytes after an unlink is the separate foreign-bytes case below, not this one;
  - **foreign bytes at each recovery point**: each journaled artifact, at each crash point, replaced by foreign bytes
    or another link target: `E_UNIT_CONFLICT`, nothing further removed, the local check and the journal kept;
  - the `.d` directory remains while kitchen's drop-in is in it, and is removed after it;
  - `retire` is its own dispatch branch: an `apply` request without `phase` is still `both`, a `retire` request with
    `phase` is `E_CONTRACT`, and `Command` in `src/contract.ts` names `retire`;
  - `remove` makes no remote access, through seams local to this test, since 2k may land before 2g: the test
    process replaces `globalThis.fetch` and the `node:net`/`node:tls` connect functions with functions that throw,
    and a stand-in `git` first on `PATH` records every argv; none is called. This test is the sign-off of `remove`'s
    case, and 2g's list does not repeat it;
  - the oracle controls of §4's preamble;
  - unconfirmed retirement (the stand-in says active) keeps the local check and the locator;
  - inventories: builds (with `secrets.env`), `state/`, `data_dir`, resources, the secrets file, the store and the
    cook checkout are unchanged;
  - the guard in `remove` mode refuses `stop` of another unit, and refuses `restart`;
  - `package.test.js` moves `remove` out of its exit-2 list.
- **e2e:** `remove` at the end of the chain, then `start` again.
- **Owns:** C68, C138e.

### 2l. Offline closure (conditional)

- **Depends on:** 2g.
- **Scope:** §2.16. The measurement comes first. If it fails, this sub-slice ends with the measurement report, the
  E1-alt wording, and O6 back to the owner.
- **Tests (if it lands):**
  - unit: a digest refusal; the extraction is a copy and not a link; tar budget refusals; the record says isolated;
  - **a closure template** (a fixture with `pins.host_packages` and `network: none`, not the README's example,
    which keeps `public`): `fetch` with the real fetched closure, then `prepare` from an **empty** Bun cache, under
    `scripts/check-offline-prepare.sh` with its positive control, on a real cook and Bun;
  - with E1: the README's example with `network: public` is labelled as reaching registries in `plan`'s receipt.
- **Owns:** C44b, C137c, C137d.

### 2m. Packaging and the guard

- **Depends on:** all of 2a to 2l.
- **Scope:**
  - §2.17: the bundler with its refusal tests, the adapter mode, the JS guard (`__guard`), `guardArgv`/`guardVerb`,
    and the bootstrap;
  - `package.json` gets version `0.1.0`, and `check:public` runs on the bundle.
- **Unit tests:**
  - the whole CLI suite against `kitchen-0.1.0.mjs` (one receipt line, exit statuses, every op);
  - **the packaged-file gate test of §2.17**, both halves: the denied reload control, and a successful packaged
    activation whose lock-declared health command runs through the run boundary;
  - the run boundary refuses an argv that is neither the guard, the adapter, nor the expected health command;
  - the adapter mode is selected by `--spec` only;
  - the bundle imports nothing but `node:` (a scan);
  - the bootstrap refuses root, a wrong digest, a launcher that is not its own, and a content-addressed directory
    with other bytes;
  - `npm ci` from `scripts/install-offline.sh`'s three tarballs still builds everything.
- **Owns:** C13e, C136d, C142a, C142b, C142c, C142d, C145.

### 2n. Release qualification and documentation

- **Depends on:** 2m.
- **Scope:**
  - `docs/kitchen-cli.md` is rewritten as the slice-2 contract, including a standalone declaration written by hand
    and the cutover procedure;
  - `CONTRACT.md` gets `retire`, `release_policy`, `start_inactive` and `restore_inactive`;
  - `docs/engineering-notes.md` gets the new layout (plugins, bundler, store);
  - the trust text of §2.8 and the retention text of §2.11 go into the user docs as written;
  - the claims matrix test `test/kitchen/claims.test.js` lands. It runs every cross-command claim over the packaged
    file.
- **Clean-machine qualification**, run by the maintainers on a disposable VM with a real systemd user manager. It is
  not `npm test`. The report is committed as `docs/qualification/0.1.0.md`.
  - **Setup**: a fresh non-root account; a sudoers rule only for `loginctl enable-linger <user>`; no `~/.gitconfig`;
    a template in a local repository and on a loopback mirror; the network removed after `fetch`.
  - **The quick start, command by command**: bootstrap, `new`, edit, secrets file, `fetch`, `plan`, `prepare`,
    `verify`, `start` (the real pinned Host).
  - **Live-key delivery by the real manager**: the test reads `/proc/<MainPID>/environ` of the running Host, compares
    the declared name's value with the canary inside the test, and prints only the result. The **non-network Host
    probe** is whatever 2i's measurement found (for example a provider pointed at a closed loopback port, so that no
    request leaves the machine). If 2i found none, the report says that provider integration is not shown, and no
    README claim depends on it.
  - **Idle replay** on the running deployment: `fetch`, `plan`, `prepare`, `verify`, `start`, `readback`, each
    `changed: false`. `fetch` always contacts its source (§2.2), so the replay runs on the instance whose
    `extends.source` is the **local** template repository, which stays reachable with the network removed; the
    loopback-mirror instance is replayed before the network is removed. `new` is excluded (its output exists by
    design), and so is `remove`.
  - **Destructive and recovery sequences**, each on its own:
    - `systemctl --user restart` (the `ExecStartPre` runs, and the journal holds no value);
    - a reboot with linger;
    - a stop, then `readback` (copies, milestone);
    - an upgrade to a second template commit, and back;
    - a rotation (`start --secrets-fd 0`);
    - `remove`, `remove`, `start`.
  - **The canary is scanned for in every file of the account and in the journal.** The only hits allowed are the
    two copies of §2.11.
- **Owns:** C3, C5c, C5i, C5l, C12c, C13c, C13d, C41, C132, C137a, C154, C155, C156, C160.

### 2o. Updating a running agent

The public CLI [orchestrates the 2j path](../kitchen-cli.md#updating-a-running-agent)
under the existing kitchen lock. It resolves HEAD as in `new`, or uses an exact
template commit; it never changes the engine or reseeds state. The same
transition check runs before any declaration edit and at `start`. A preview
plans from scratch inputs and writes nothing to the deployment. A confirmed
rollback restores the previous declaration bytes; a deliberate rollback uses
`update --to <previous commit>` and reuses the prior build.

### 2p. Interactive installation

The [install interview](../kitchen-cli.md#install-and-update-a-friends-template)
uses the same pinned resolution as `new` and calls the existing five lifecycle
ops. The template-only `install` block constrains non-secret instance answers;
it is not merged into the resolved declaration. The operator's private file or
the existing start descriptor remains the only installer route for secret values.
A cancelled interview leaves no starter: install publishes it only once the answers name a
root that no deployed agent holds (a starter never takes over a deployed agent). Updating to a different commit
checks its required prompts before publication and can collect missing answers on
an explicitly requested terminal.

## 5. README claims, one by one

### 5.1 How to read the ledger

- Claims are atomic. `Cnn` is the README line at `cb1a1cb`, and a letter splits a line. Line numbers do not move with
  the edits of §5.3, which are in-line.
- **Final owner** is the one sub-slice whose acceptance test signs the claim off. **Prerequisites** must land first
  but do not sign it off.
- "**Kept**" claims are true now. Their owner lands a preservation test named here, and every later sub-slice keeps
  it green.

### 5.2 The ledger

| Claim | Text (short) | Now | Final owner | Prerequisites | Acceptance test |
| --- | --- | --- | --- | --- | --- |
| C3 | Declarative builds, preflight verification and systemd user service management for Connectome agents on Linux (any agent type) | one agent type | 2n | 2e (no agent type in the core) | the clean-machine run with two templates, bundle-memory and a plain agent |
| C5a | "Running a self-hosted agent means coordinating …" | framing, no claim | — | — | — |
| C5b | Start from a template repository and edit a handful of fields | no | 2h | 2f, 2g | `new` e2e: new, edit the README's fields, fetch, plan green |
| C5c | One predictable lifecycle | partly | 2n | all | the quick-start sequence on the clean machine |
| C5d | `kitchen` fetches and verifies pinned inputs | no | 2g | 2b | the README's pins from an empty store |
| C5e | Prepares a content-addressed build from pinned inputs (E8) | partly | 2c | 2b | independent runs at the same logical absolute paths give the same request id and effective recipe; a different home and policy changes give new ids |
| C5f | Fresh initial state from the template | pack only | 2f | 2b | the template e2e: the resource is created from the template's seed |
| C5g | Checks everything before the first start | slice-1 checks | 2e | 2d | a red template check makes `verify` exit 3 and `start` refuse |
| C5h | Runs the agent as a systemd user service under your account | mock only | 2i | 2c | the live e2e: start without `--mock`, the stand-in Host gets the key |
| C5i | Refuses before changing anything when inputs or paths fail validation (E7) | partly | 2n | 2b, 2g, 2h, 2i, 2k | `claims.test.js` refusal matrix: every op × {bad input, bad path} → inventory unchanged except receipts; for `fetch` also from an absent store (nothing at `inputs.dir`) |
| C5j | Never overwrites existing agent memory or state | pack only | 2b | — | `E_STATE_EXISTS` for every kind and for `data_dir`; the second-resource test |
| C5k | Keeps secrets out of declarations, receipts and kitchen's logs (E9) | trivially (no secrets) | 2i | — | the canary search |
| C5l | One machine-readable JSON receipt per command | slice-1 ops | 2n | 2g, 2h, 2k | `claims.test.js`: every op, success and refusal, exactly one stdout line |
| C9a | Templates pinned by commit and SHA-256 | no | 2f | 2a | a template digest mismatch refuses; the commit is reported |
| C9b | You set only the listed instance fields (E4) | no | 2f | 2a | each template-only key in an instance is `E_DECL` |
| C9c | Inheriting pinned runtimes, packages and checks | no | 2f | 2e | the instance gets the template's pins and plugin and cannot name them |
| C10a | Every fetched or staged input is verified against its SHA-256 before anything reads it | staged by name only | 2g | 2b | bad-last-input; staged import with a wrong digest; reader tests |
| C10b | Unknown keys, version ranges, unsafe permissions and credential-shaped strings refused before files are created | true for slice 1 | 2f | 2a, 2c | the matrix over both layers and the effective recipe: refused, inventory unchanged |
| C11a | Template seed: a fresh copy in a scratch directory | pack only | 2b | — | the scratch is observed (seam) before publication |
| C11b | Runs the template's checks on it | kitchen's checks | 2e | 2d | the plugin's `phase: prepare` red refuses publication |
| C11c | Publishes atomically without replacement (`RENAME_NOREPLACE`) | pack only | 2b | — | the collision test; device/inode equal after the rename |
| C11d | Anything at the target outside kitchen's marker: refuse, never adopt | pack only | 2b | — | an empty directory, a link, and a safe `data_dir` without a marker |
| C12a | `verify` checks inputs, host, build, state, secrets-file permissions and service config, read-only, before the first start | true for mock | 2i | 2d (its fixture plugin covers the template's checks; 2e is not needed, so 2i can run before it) | `verify` with names in the secrets file; inventory unchanged |
| C12b | `start` installs a blocking `ExecStartPre=` (`kitchen verify --local`) and confirms the manager loaded it before the unit starts | first start | 2j | 2c, 2i | uptake gate on first, same-release and upgrade starts |
| C12c | Restarts and reboots run the same local checks | stand-in | 2n | 2i | real restart and reboot on the clean machine; a red frozen file stops the start |
| C13a | Secrets live in a 0600 file or come on a descriptor | `{}` only | 2i | — | file mode and descriptors 0 and 5 |
| C13b | Never in declarations, argv, Git config or receipts | trivially | 2i | — | the canary search, argv and Git config included |
| C13c | One JSON receipt line on stdout, optional `--human` on stderr | slice-1 ops | 2n | 2m | `claims.test.js` over the packaged file |
| C13d | Numbered 0600 receipts for mutating ops; `new` writes only its declaration (E6) | prepare, start | 2n | 2g, 2k | `claims.test.js`: fetch, prepare, start, remove keep 0600 receipts; `new` keeps none |
| C13e | Runs on Node builtins alone | `dist/` | 2m | — | the bundle import scan |
| C22 | `kitchen new my-agent --from github.com/<you>/…` | no | 2h | 2g | `new` against the loopback mirror with an https-form source |
| C25a | Writes a small `agent.yaml` extending the template at its exact commit and digest | no | 2h | — | the written instance's `extends` equals the resolved commit and digest |
| C25b | Edit name, account, model, Git identity (if Git-backed), secrets path | no | 2h | 2f | the placeholder email fails until edited; the fields are exactly the instance's |
| C29 | Secrets file 0600 in 0700, with the declared names | `{}` only | 2i | — | `verify` green with exact names, red with others |
| C32 | The two `install` commands give a valid setup | `{}` only | 2i | — | the e2e runs README lines 32-33 literally, then writes the JSON of line 34 |
| C37 | Secrets never in `agent.yaml`, argv or Git repositories | trivially | 2i | — | the canary search covers state resources' Git objects |
| C41 | `--decl` takes an absolute path | true | 2n | — | kept: `package.test.js` relative-path refusal, over the bundle |
| C44a | `fetch` into `inputs.dir` and verify `SHA256SUMS` | no | 2g | — | `sha256sum -c SHA256SUMS` passes after fetch |
| C44b | The networked-step wording (E1 or E1-alt) | conflicts with lines 22 and 80 | 2l | 2g | with E1: a closure template built offline from an empty Bun cache under `check-offline-prepare.sh` with its positive control, plus the `network: public` label test for the README's example; with E1-alt: the same check for `fetch`-free ops plus the label test |
| C47 | `plan` previews build id, inputs, host checks and state plan, and writes nothing | pack only | 2d | 2c | the `plan` inventory test with a plugin |
| C50 | `prepare` creates fresh initial state when absent and prepares the build | pack only | 2f | 2b | template e2e |
| C53 | `verify` exits 0 green, 3 red | true | 2d | — | kept: a red template check gives exit 3 |
| C56 | `start` installs the unit and the blocking check, then starts | `--mock` | 2i | — | live e2e |
| C60 | `start --secrets-fd 0` | no | 2i | — | descriptor 0 e2e |
| C65 | `readback`: build, pins, unit state, and (when stopped) a state snapshot | store from a copy, pack live | 2e | 2d | readback from copies of every declared entry; no live open |
| C68 | `remove` stops the unit, removes managed unit files and the pointer, and keeps builds, secrets and state | no | 2k | 2c | the remove tests |
| C74 | A template provides `template.yaml` with exact pins, optional seed state and checks | no | 2f | 2e | template e2e |
| C76 | The `template.yaml` example | not valid | 2g | 2a, 2f, 2i | the README's pins from an absent store, then `plan` on the README's `agent.yaml` (validation in 2a, offline fixtures in 2f, the declared secret in 2i) |
| C95 | The `agent.yaml` example | not valid | 2g | 2a, 2f, 2i | same test |
| C120 | Upgrade: edit `commit` and `sha256`, then fetch, plan, prepare, verify, start; a stack change needs the template's compatibility check (E5) | no | 2j | 2f, 2g | the two-commit upgrade e2e and the fail-closed test |
| C126 | Item 1: `template.yaml` with exact versions, commits and digests | no | 2f | 2a | the template layer validator refuses ranges and missing digests |
| C127 | Item 2: the recipe and an optional seed, referenced by digest | no | 2f | 2b | a template seed resource created from its pinned bytes |
| C128 | Item 3: template-specific pre-start checks and readback rules | no | 2f | 2e | the template's plugin runs for an instance |
| C130 | `new --from` inherits the whole pinned stack | no | 2h | 2f | the `new` instance has no pins and resolves to the template's |
| C132 | `docs/kitchen-cli.md` has the full standalone schema, recipe rules, exit and error codes, and a hand-written declaration | slice-1 schema | 2n | all | a test parses the hand-written declaration block from `docs/kitchen-cli.md` and validates it; the code table equals §2.18 |
| C136a | JSON or a strict YAML subset (no anchors, tags, duplicates, ambiguous scalars) | true for one layer | 2f | 2a | the reader tests run on both layers |
| C136b | Resolves any pinned `extends` template | no | 2f | — | template e2e |
| C136c | Closed schema | true | 2f | 2a | own-key checks per layer and the merged validator |
| C136d | Refuses to run as root | true | 2m | — | kept: the root refusal test over the bundle |
| C136e | Hashes every declared input in `inputs.dir` before reading it (E2) | true by name | 2b | — | the store reader tests |
| C137a | A per-agent `flock` | true | 2n | — | kept: the concurrent-prepare test over the bundle |
| C137b | The engine `connectome.kitchen/v1` builds into `<root>/builds/<request_id>/`, the id derived from the canonical configuration and pins | true | 2c | — | the id is a function of the canonical config, pins and release policy (part of the configuration); a test recomputes it |
| C137c | Each build's own Bun cache (E3 wording) | true (empty) | 2l | — | with E3: a seeded-cache test; else kept: the empty-cache test |
| C137d | `build.network: none` runs cook in `unshare --map-current-user --net` and records it | true | 2l | — | kept: the isolation record test, with the new adapter contract |
| C138a | `prepare` initializes state from the template without touching `~/.gitconfig` or existing directories | pack only | 2f | 2b | template e2e with no `~/.gitconfig`; inventory of the home |
| C138b | … and enables user linger when needed | recorded, not run | 2i | 2b | the stand-in `sudo` runs for every provider, and only after preflight |
| C138c | `start` verifies under lock, installs unit and drop-in, confirms uptake, numbered 0600 receipts under `<root>/kitchen/receipts/` | first mock start | 2j | 2i | the three start cases |
| C138d | `readback` reads persistent state only from a verified temporary copy while the unit is positively stopped | store only | 2e | 2d | the no-live-open seam with bundle-memory |
| C138e | `remove` retires only kitchen's unit artifacts, leaving builds, secrets and state | no | 2k | — | the foreign-unit and inventory tests |
| C142a | Linux x64, Node 24.14.0 verified by the declaration check and the archive reader | true | 2m | — | kept: the node-pin and archive-reader tests over the bundle |
| C142b | `engines.node` is `>=24` | true | 2m | — | kept: a `package.json` test |
| C142c | Development dependencies (TypeScript, Node typings) are compile-time only | true | 2m | — | `package.json` devDependencies are exactly the two; no bundler dependency |
| C142d | Compiled output uses Node builtins only | true | 2m | — | the import scan of `dist/` and of the bundle |
| C145 | The five npm scripts work | true | 2m | — | a test runs each script |
| C154 | `docs/kitchen-cli.md` covers the CLI contract, standalone schema, checks, receipts and operational procedures | slice 1 | 2n | all | review checklist in the 2n report, plus the C132 test |
| C155 | `CONTRACT.md` is the engine JSON contract | true | 2n | 2c, 2k, 2l | a test checks that CONTRACT.md names every engine command and option |
| C156 | `docs/engineering-notes.md` covers notes, layout, offline installation and tooling | true | 2n | 2m | a test checks that every top-level directory and script is named in it |
| C160 | MIT, see LICENSE | true | 2n | — | kept: `LICENSE` exists and `package.json` says `MIT` |
| U1 (owner request; README unchanged) | Preview, update, and roll back a template deployment without overwriting state | implemented | 2o | 2g, 2h, 2j | packaged `claims.test.js` no-op/refusals; `kitchen-update.test.js` preview, byte preservation, failures, rollback and canaries; `kitchen-upgrade-e2e.mjs` A → B → A |

### 5.3 README edits

Each edit replaces words within one line of `README.md`, so line numbers stay put. **Applied in this commit** are the
edits that need no measurement. The **conditional** edits are applied by 2l according to its measurement. No other
README text changes.

| # | Line | Was | Becomes | Why | When |
| --- | --- | --- | --- | --- | --- |
| E2 | 136 | "hashes every file in `inputs.dir` against its declared SHA-256 before reading it" | "hashes every declared input in `inputs.dir` against its SHA-256 before reading it" | a shared store holds other agents' files and `SHA256SUMS` (review §8) | applied |
| E4 | 9 | "You override only your agent's name, model, paths, and identity while inheriting …" | "You set only your agent's name, account, model, paths, tool locations, Git identity, the settings the template exposes, and agreed digests for edited seed files, while inheriting …" | O14: the actual override surface (§2.1) | applied |
| E5 | 120 | "… followed by `fetch`, `plan`, `prepare`, `verify`, and `start`." | "… followed by `fetch`, `plan`, `prepare`, `verify`, and `start`; a release that changes the runtime stack starts only when the template's compatibility check passes." | fail-closed profile changes (A3) | applied |
| E6 | 13 | "keeps numbered `0600` receipts for mutating operations" | "keeps numbered `0600` receipts for mutating operations (`kitchen new` writes only the declaration)" | O9 | applied |
| E7 | 5 | "It refuses before writing anything when inputs or paths fail validation" | "It refuses before changing anything when inputs or paths fail validation" | a refusal prints a receipt and may have used private scratch (§0.3) | applied |
| E8 | 5 | "prepares a reproducible build" | "prepares a content-addressed build from pinned inputs" | byte reproducibility of builds is not shown by anything in this plan; build identity is (C5e). Scope cut (§6) | applied |
| E9 | 5 | "keeps secrets out of declarations and logs" | "keeps secrets out of declarations, receipts, and kitchen's own logs" | A5: what "logs" covers (§2.11) | applied |
| E1 | 44 | "(the only networked step)" | "(with `kitchen new`, the only steps that use the network unless the template sets `build.network: public`, which lets `prepare` reach package registries; a template that pins its package closure can set `network: none`)" | O5: qualifies public builds even when some templates build offline | 2l, if the closure lands |
| E1-alt | 44 | "(the only networked step)" | "(with `kitchen new`, the only steps that use the network unless the template sets `build.network: public`, which lets `prepare` reach package registries)" | O5, O6 | 2l, if the closure does not land |
| E3 | 137 | "Each build uses its own empty Bun cache" | "Each build uses its own Bun cache, empty or seeded only from the pinned package closure" | O6 | 2l, if the closure lands |

Revision 2's E10 (the example's `network: public` to `none`) is withdrawn: the example pins no closure, so it would
have been false (§2.16).

The release gate (2n) needs E1 or E1-alt chosen by 2l, and O5, O6, O9 and O14 as recorded in §7.

## 6. Deliberately left out

- **Template chains**, more than one plugin per template, and plugin hooks that write state.
- **Overriding pins from an instance**, and **more than one profile per template** (O12).
- **Byte-reproducible builds.** Kitchen claims a content-addressed build identity (C5e), not identical build trees.
  Bun's install output is not measured for determinism (E8).
- **A plugin sandbox** (namespaces, seccomp, a separate account). Unprivileged user namespaces are not available
  everywhere, and the runner is crash isolation only (O2). Also left out: re-hashing a build's `node_modules` before
  readback.
- **Private templates and inputs**: Git or https credentials, proxies, and mirrors other than the declared `url`.
- **Garbage collection** of store objects, builds, release records, effective recipes and observation records, and
  `remove --builds`.
- **State migration, adoption or import**, preexisting `data_dir` included (A6). The fresh-deployment procedure is
  the way.
- **Generic-only profile transitions**: a stack change without the template's compatibility check (A3).
- **Verifying an external server's source commit** (`commit_verified: false`).
- **systemd credentials** (`LoadCredential=`) in place of the `EnvironmentFile`. That needs engine and Host changes.
- **Updating the local-check drop-in automatically** after a kitchen upgrade.
- **Signed releases.** Distribution is TOFU of the repository's tag (§2.17).
- **Provider integration evidence** beyond what 2i's measurement allows (§4, 2n).
- **The synthetic Review check** of the historical plan (S8). **Non-x64 and non-systemd hosts.**

## 7. Decisions

### 7.1 The owner's questions, decided

- **O1. Schema and codes.** v1 is changed in place. Nothing is released. Cutover is an explicit fresh deployment:
  - slice-1 declarations are `E_DECL`, naming the procedure;
  - a slice-1 root (its `memory.json`, `unit-decl` or drop-in) is refused without a write;
  - slice-1 deployments keep running on their own content-addressed kitchen install, which their drop-in names,
    until the operator retires them by slice 1's procedure and deploys afresh.
- **O2. Plugins.** Out of process, as crash and protocol isolation. **Not a security sandbox.** Plugins and their
  pinned dependencies are trusted code with the account's rights. The user docs carry §2.8's trust text.
- **O3.** The first plugin lives in this repository. It is tested here, and the template pins its released bytes.
- **O4.** Disjoint ownership (§2.1), the shared discriminator `schema`, and the two overrides. A template never sets
  tools, paths or identity.
- **O5.** "Only networked step" is qualified to building the agent (E1 or E1-alt). It says nothing about the live
  agent's network or about public builds.
- **O6.** The offline closure is a conditional measurement (2l), not a proven closure. If it fails, the owner decides.
  2l measured **NO** (§2.16), so O6 returns to the owner to decide how to make the pinned host install offline.
- **O7.** A single file, an offline bootstrap, trusted distribution through the repository's annotated tag, verified
  reuse and byte-owned launchers (§2.17). Version `0.1.0`. The repository maintainers own release and qualification.
- **O8.** Public https and local sources. `new` without `--commit` is TOFU, and both its receipt and `--human`
  output tell the operator to compare commit and digest before `fetch`/`plan`, before any plugin runs.
- **O9.** `fetch`, `prepare`, `start` and `remove` keep numbered receipts. `new` keeps none, and README line 13 says
  so (E6).
- **O10.** The `EnvironmentFile` is accepted, and the coordinator (delegated by the owner) approves retention, as
  limited by §2.11:
  - the current build's `secrets.env` while deployed;
  - nothing in superseded or failed builds once kitchen confirms the activation or rollback;
  - the retired build's file after `remove`, documented with the command that deletes it.

  A descriptor does not mean memory-only, and the docs say so.
- **O11.** Linger for every provider, only after every input, path and secrets check is green.
- **O12.** Originally one profile per template (superseded by the 2r note in §2.1). `profile: {id, version}` is optional. When present, the same id and version
  with another digest is `E_DECL`, and another id over a deployed agent is refused. A missing compatibility
  capability on a transition refuses (A3).
- **O13.** The template owns the logical names. The instance binds values by file or descriptor. Names follow §2.11's
  reservation rules. Values never reach a plugin.
- **O14.** The override surface is defined in §2.1 (E4); see the 2r note for explicit model selection and stopped binding switches.
- **O15.** Agreements before the first start are free. After launch, an agreement change is its own explicit change,
  accepted only while the unit is positively stopped. It reaches the local check only through a new release, and it
  never makes kitchen write or reseed state. A mismatch blocks start and explains the difference (§2.4, §2.14).
- **O16** (template owner; replaces revision 2's wording). Existing milestone metadata is read only from kitchen's
  verified copy of the stopped unit's state, bound to the copy's inventory digest. The store is never opened through
  a loader that might repair or write it. A present record means only "the milestone was recorded in that snapshot",
  not note writes, recall quality or live state. A readable snapshot with no record is `not_observed`. Evidence that
  is unreadable or unverifiable, a stale, wrong-release or malformed record included, is `unknown`. `unsupported` is
  only for an undeclared capability. Readback exits 0 with `unsupported`, `not_read`, `not_observed` or `unknown`
  when every performed check is green; a copy or protocol failure is a red check (§2.9, §2.10).

### 7.2 The review's additional decisions

- **A1. No-write, read-only and refusal** mean exactly §0.3.
- **A2. Input names across releases and agents.** Names are labels within one declaration. The store is
  content-addressed, so the same name may carry different digests in different releases, and agents may share a
  store (§2.3).
- **A3. Profile transitions are fail-closed.** A stack change over a deployed agent needs the target template's
  `phase: upgrade` check to return a positive compatibility result for exactly that transition (§2.9). An empty or
  irrelevant result is not one. Otherwise the agent needs a fresh deployment.
- **A4. Trust.** https template sources are untrusted. Local sources and a build's installed dependencies are
  trusted operator-side code and configuration, with the checks stated in §2.2 and §2.8.
- **A5. "No secrets in logs"** covers kitchen's own outputs: receipts, `kitchen.log`, `--human` text, and
  `verify --local`'s journal output. The Host's own logging is the Host's (E9).
- **A6. A preexisting `data_dir`** is refused like any other occupied target. There is no adoption.

## 8. Risks

- **Rebuilds for policy-only changes** (§2.7). A plugin or agreement change runs cook again. That costs time, not
  safety, and it buys having one commit point.
- **The custom bundler (2m)** relies on the form `tsc` emits. It refuses unknown forms, the whole suite runs on the
  bundle, and a `tsc` upgrade may need bundler work.
- **The offline closure (2l)** depends on unmeasured cook and Bun behaviour. If it fails, E1-alt is the README text.
- **The Host's key delivery (2i)** is not read here. If the measurement contradicts §2.11, 2i stops and reports.
- **Engine options that are not in the oracle**: `release_policy`, `kitchen_secrets`, `start_inactive`,
  `restore_inactive` and `retire` (with its narrow manifest tolerance). They are TS only, have no oracle and no
  mutants (B19), and their tests are kitchen's own. Each is inert when absent, and the oracle controls re-run in 2c,
  2i, 2j and 2k show that. The one change on the unopted route is the safe opened read of `secrets.env` (§2.11),
  which refuses only forms the engine never writes (a link, a non-regular file, another owner, a second link); if an
  oracle control depends on one of them, 2i stops and reports.
- **Crashed fetches beside an absent store leave scratch** (§2.12). `fetch` cannot prove a sibling is not a live
  writer's, so it never removes one; it lists them, and the operator removes them by hand. That costs disk, not
  safety.
- **Rollback from a stopped deployment may have to stop a process.** `restore_inactive` sends one guarded stop
  only for the candidate fragment. If the candidate reload did not complete and the manager still shows the previous
  fragment positively stopped, rollback sends no stop. Ambiguous state or a foreign fragment leaves it unconfirmed.
- **Trusted-code boundaries.** Plugins, build dependencies and local sources are trusted. Kitchen defends against
  other accounts, concurrent kitchens and accidents, and not against the agent's own account. The docs say exactly
  that.
- **Engine rollback state.** A failed upgrade can leave state touched by the new Host before its health check
  failed. Kitchen restores the release, not the data. Templates whose state format changes need a green
  `phase: upgrade` check to say so.
- **Kitchen upgrades move the local check's path.** Slice 1's procedure handles it, by hand.
- **`scripts/check-port-ready` stays BLOCKED** by design on every commit outside `docs/` after `e62b4cf`.

## 9. Review findings and where they are resolved

### 9.3 Third review (of revision 3, `3602b12`)

The review accepted H1, H2, H5 and H6, the S7/S8 designs, and the H3/H4 corrections apart from findings 3 and 4.
Those parts are unchanged. (a) and (b) as in §9.2.

| Finding | Kind | Resolved in |
| --- | --- | --- |
| 1. Absent-store recovery has no authority over sibling directories | (a) | §2.12 F4 (own scratch: random nonce, `mkdir`, its own `.lock` held to F9, a creation list), F5 (nothing recovered beside an absent store; siblings listed `scratch_not_owned`, never opened or removed), F8 (own scratch removed on `exists`), "Removing scratch is limited to one's own", crash boundaries, the lock paragraph, §0.3, §8; tests in §4 2g (forced paused-writer interleaving with a success and a refusal of the other run; a pre-existing matching sibling with sentinel content through success, refusal and crash recovery; crash re-runs leave the scratch) |
| 2. A cache hit skips the recipe refusal | (a) | §2.12 F5 (present bytes kept from the hashed read), F6 (staging only), new F6a (validation for the current role on the verified bytes of every input, present or staged, before the first publication); test in §4 2g (same bytes and name as an opaque input of D1 and as D2's recipe, with another absent input: `E_RECIPE`, nothing published) |
| 3. Resume can stop a unit R1 would refuse | (a) | §2.15 R1.3 (`InvocationID`), R2.1 (journaled `ActiveState`, `InvocationID`, `MainPID`), R3 (pre-stop route: no reload first; every applicable R1 check including `DropInPaths` equal to the journal; `NeedDaemonReload=no`; the journaled invocation; otherwise no stop; a reload is never stop permission); journal-first classification and the narrow absent-entry reconciliation unchanged; tests in §4 2k (a foreign additional drop-in, with and without a reload; a changed running invocation; inactive-then-active; a no-change control; the stop log checked in each) |
| 4. Keep kitchen's secret policy off the unopted engine route | (a) | §2.11 (safe opened-file I/O for every route; kitchen's name/size/mode policy only for kitchen's own reads and under `EngineOptions.kitchen_secrets`; the engine's `secrets.env` read split accordingly; plugin fd 0 is its protocol pipe), §4 preamble (2i in the oracle-control list), §8; tests in §4 2i (a positive unopted replay and rotation with `EXAMPLE_KEY` → `EXAMPLE_FILE` and a 3-byte direct value, beside the strict kitchen refusal; the oracle controls without `kitchen_secrets`) |
| Should fix: 2c | (b) | §4 2c (`binding.json`'s `policy_sha256`, not `deployment.json`; `start --mock` before the positive local check; the restart is policy-only; plugin bytes moved to 2d) |
| Should fix: 2d | (b) | §4 2d (the deployed plugin copy: restart runs the deployed `plugin.mjs`, a replaced copy is red) |
| Should fix: 2i fd 0 | (b) | §2.11 (the plugin runner's exception), §4 2i (the fixture plugin's fd 0 is the fresh protocol pipe, not `/dev/null` and not the inherited descriptor) |
| Should fix: 2k legacy control | (b) | §4 2k (per-artifact `apply` on a separate copy, compared with the engine before 2k: the env drop-in and `current` refused, the unit and `.wants` links tolerated) |
| Should fix: 2j | (b) | §4 2j (same-name unit on a wrong fragment at rollback: no stop, unconfirmed) |
| Should fix: 2g TLS | (b) | §4 2g (each inherited flag refused on its own before any work; the e2e tests the download's production trust path apart from Git) |
| Should fix: DAG | (b) | §5.2 C12a (prerequisite 2d, not 2e), §4 2k (`remove`'s no-remote-access test has local throwing seams; 2g does not repeat it) |

### 9.2 Second review (of revision 2, `a59236f`)

(a) = the design is corrected; (b) = an invariant is stated and the reviewer's discriminating test is in the owning
sub-slice's acceptance.

| Finding | Kind | Resolved in |
| --- | --- | --- |
| H1. Release metadata breaks the adapter boundary | (a) | §2.7 (`deployment.json` stays `{config, pins}`; `release_policy` a `Deployment` constructor option forwarded by `EngineOptions`; both naming routes take it from one function; `binding.json` outside the build; `verify --local` recomputes the request id), §0.1a; test in §4 2c (CLI `plan → prepare` through the adapter's own `main` → `verify --local`, reuse, tampered metadata, adapter control) |
| H2. Restart and rollback need manager transitions | (a) rollback stop, (b) unchanged path | §2.14 (`start_inactive` invariants: reload before any start, a start is a change, matching health; `restore_inactive`: guarded stop of the owned candidate, positive inactivity, stopped-state rollback health, failure retention), §2.11 (cleanup never unlinks the restored current env file); tests in §4 2j (stopped + identical values; candidate active at failure, process identity; same-build failed rotation) |
| H3. Retire cannot resume the crash points | (a) | §2.15 (journal first with the verified artifact set; partial from the journal alone; per-artifact idempotent reconciliation, the narrow manifest tolerance in `retire` only; reload before trusting the view; no stop on a stale identity; drop-in kept until confirmed, `.d` not removed while it holds it); tests in §4 2k (unlink/manifest gap per artifact, missing `current` with stale fragment, start after the journaled stop, foreign bytes at each recovery point) |
| H4. File/fd policy and engine I/O disagree | (a) placeholder, (b) I/O | §2.11 (the `{}` placeholder and statuses; exactly one source at activation; the map reaches the locked verification; the engine's `secrets.env` reads through the bounded reader, refusing before any write; fd 0 on `/dev/null` for every op, reaching direct `subprocess.run`; deletion only from proven engine-owned builds); tests in §4 2i (descriptor mode from an empty-file setup, malformed/symlinked old env file, fd 0 on the direct show and health routes) and 2j (foreign directory and link under `builds/` on a successful upgrade) |
| H5. A green upgrade hook can perform zero checks | (a) | §2.9 (`compatibility: {from, to, compatible, basis}` required for `phase: upgrade`, echoing the transition), §2.14, §7.2 A3; tests in §4 2d (schema) and 2j (empty, irrelevant, mismatched and negative results refused before the switch) |
| H6. Checked state differs from published/read-back state | (a) | §2.4 (one inventory `I0` before validation, compared after the hook, before the marker and after the rename; trust model stated), §2.10 (copies keep mode bits; equivalence includes the mode; `state: failed`; milestone semantics O16 with evidence and release/resource binding), §2.9 (milestone `unknown` with reasons, `copy_changed`), §0.2, §0.3, §7.1; tests in §4 2b (change after the hook returns, mode-only), 2d (0644/0755 copies, mode-only drift, valid/absent/stale/wrong-release/malformed record), 2e (read-only record reader) |
| S7. Fetch publication and refusal tests | (a) | §2.12 (template object in the transaction, observation bound to source and written once, an absent store built privately and published by one rename, content rules before publication, the replay reuse rule, what a refusal leaves), §2.2; tests in §4 2g (absent store: bad last digest, credential-shaped recipe, no transport, innocent content; racing creation; source-bound observation; replay) |
| S8. Mutually exclusive or premature gates | (a) DAG, (b) tests | §4 DAG with test prerequisites (2i after 2d; 2g after 2i; 2j after 2g; 2k after 2i); 2c same logical paths plus a different-home negative; 2f equal configuration with distinct ids, executable README tests moved to 2g; 2g no remote access instead of no `git fetch`, a fixture trust root per transport, `remove` moved to 2k; 2l a closure template, E10 withdrawn and E1 qualifying public builds (§2.16, §5.3); 2m the health route at the run boundary and the allowed half of the packaged test (§2.17); 2n replay on the local source |
| Oracle note | (b) | §2.15 (`retire` its own branch, `KEYS`, `Command`), §4 preamble (oracle controls re-run in 2c, 2j and 2k with the options absent) |

### 9.1 First review (of revision 1, `3e57df7`)

| Finding | Resolved in |
| --- | --- |
| 1. Fetch does not implement the example, upgrade or provenance contract | §2.2 (default source: the template repository at the same commit; hash verification versus observed provenance; Git on every fetch), §2.3 (a content-addressed store: no same-name conflicts, upgrade and rollback coexist), §2.12 (staged inputs, `SHA256SUMS` as an index), §4 2g (the README pins from an empty store, the same-name upgrade and rollback, cached bytes with an absent or wrong commit) |
| 2. No all-input preflight or shared-store publication boundary | §2.12 (F3 all-input preflight, F4 the per-store lock, F6/F7 private staging of every input and the index, F8 publication bound to the hashed descriptor by device/inode, the crash boundaries), §0.3 ("nothing published", not "nothing written"), §4 2g (bad last input, racing fetches, replacement of the source, ancestor or temporary file, links at objects and `SHA256SUMS`, the innocent agent's lines afterwards) |
| 3. Upgrade identity and local-check ownership can alias | §2.7 (the release policy enters the request id; release records per request id; a locator-based local check reading the deployed record; the engine's switch and rollback as commit and rollback points; provenance kept for deployed readback; the profile digest on semantic pins), §2.14 (fail-closed profile change without a checker), §4 2c and 2j (plugin-only and agreement-only changes, restart during a prepared candidate, failed activation and rollback, the no-checker refusal) |
| 4. Start and retire need ownership and ordering rules | §2.14 (no start of the old unit before `apply`; `check_activation` on every activation; `start_inactive`; `restore_inactive`; failure before and after the switch; confirmation), §2.15 (preflight of the complete artifact set and the manager's identity before the first stop; absent, deployed and partial; the journal; the late conflict; the local check kept until confirmed), §4 2j and 2k (stopped old, changed keys, foreign same-name unit gets no stop, identical second remove, late conflict, interrupted retirement) |
| 5. Live secrets cross more boundaries than one start dispatch | §2.11 (reserved names; the opened-bytes reader for every op; the value map through `main → runOp → start → callEngine → dispatch → activate`; the environment allowlist and stdin for every op and child; `env -i` in `ExecStartPre`; the scrubber on every sink and the fixed withheld replacement; on-disk copies and retention; accidental disclosure versus trusted same-account programs; `E_CONTRACT` as the one code), §4 2i (descriptors 0 and 5, `verify --local` as the unit starts it, a non-credential-shaped canary at every sink, both legitimate copies, no deployment effect versus emitted receipts, hostile replacement) |
| 6. A single verified plugin does not close the code or data protocol | §2.8 (trust stated for plugins and build dependencies, and how they are checked before readback; the shipped plugin as one `tsc` file with one dynamic load and no template helpers; the `data:` loader; the request on stdin, so `plan` writes nothing), §2.9 (one closed request and result per hook; copies only for readback; namespaced, typed scalars; strict keys, types, duplicates and control characters; fixed failure words), §2.10 (precedence, `failed` for an unreadable store, no live reads while running), §2.2 and §2.1 (Git isolation, the regular-blob mode check, refusal of links and submodules, the path grammar, the source validator that refuses a port, the separate local branch), §4 2d and 2g (a conforming and a malformed result for each capability combination; helper and config canaries) |
| 7. Frozen and multi-resource checks lack an agreed object boundary | §2.1 (key and component grammars, reserved names, overlap rules), §2.4 (the generic origin proof per kind; `data_dir` under a marker; preflight of every target; one coherent view; publication of checked scratch identities with a content lock; recovery after a collision; the frozen list bound in the marker; changed lists need `agreed`; a stopped agreement after launch through a new release), §4 2b and 2j (second occupied resource, intermediate link, failed cross-resource check, replacement before publication, changed frozen list, re-agreement after the first launch) |
| 8. The README ledger is not one-to-one or complete | §5.1 and §5.2 (atomic claims, one final owner each, prerequisites apart, preservation tests for kept claims, C154 to C156 by what each document covers, C160 for the licence, C136e for every declared input, C137b with derivation, C142a to C142d), §5.3 (every README edit listed: E7 for "writing", E6 for numbered receipts, E8 for "reproducible", E9 for logs), §7 (the release gate needs O5, O6, O9 and O14) |
| 9. Sequencing and size do not support one round each | §4 (14 sub-slices: schema first, apart from executable modes; state ownership; recipe and identity; the hook runner; plugin migration; templates; fetch; new; secrets; upgrade; remove; closure; packaging and guard; qualification), §2.8 (no bundler for the plugin), §2.17 (the custom CLI bundler justified; guard argv defined once and traced through the caller; the packaged-file denied-reload test), §2.16 (an offline check of the actual `prepare`, with a positive control), §4 2n (idle replay apart from destructive and recovery sequences; real live-key delivery by the manager; a non-network Host probe) |
| 10. The gap list overstates what is verified | §1.1 and §1.2 (`ops.ts:156` reads a recipe object; the guard outside `dist/` and the store reader and adapter as siblings inside it; the engine's mandatory framework commit and the adapter's reviewed cook tree, apart from what a profile may vary), §2.1 (the discriminator in the ownership table; own-key checks per layer before the merge, nested keys and reserved names included), §1.3 (the Git identity versus the Git executable; `snapshot`/`copyIsPrivate` in `ops.ts`; `repository()` with a port) |
