# Deployment engine JSON contract v1 — DRAFT (not frozen)

The TypeScript entry point is `dispatch(data, secrets, options)` in
`src/engine.ts`. It accepts the JSON value model and returns
`[receipt, exitStatus]`; malformed envelopes throw `ContractError`.
The public `kitchen` executable accepts agent declarations, **not** engine
envelopes or `--input`; see [the CLI contract](docs/kitchen-cli.md).
Its [`update` command](docs/kitchen-cli.md#updating-a-running-agent) is
CLI orchestration of existing lifecycle steps. It adds no engine command,
engine envelope fields, or engine state migration.

## 2. The versioned CLI/JSON contract

### 2.1 Shape

Historical engine transport shape (oracle tooling, not the public launcher):

```
kitchen <command> --input <absolute.json> [--secrets-fd 0] [--receipt <absolute path>]
```

- No other flags, no positional data, no environment defaults. This keeps the
  existing rule of the spawn CLI ("No Ansible imports, environment defaults or
  writes", `spawn/cli.py:1`) and the adapter's five-name environment allowlist
  (`cook.py:23`, `cook.py:60-63`).
- **Secrets never appear in argv, the input file or the receipt.** Today they
  arrive as a `no_log` module parameter (`library/connectome_release.py:20`) or
  from the target-side file (`deploy.py:564-570`). In the CLI they arrive as one
  JSON object on a file descriptor, and must be exactly the declared names
  (`deploy.py:1226-1232`).
- stdout carries exactly one receipt line. stderr carries nothing a caller may
  parse and never raw tool output (`deploy.py:380-398`, `cook.py:42-57`).
- `--receipt` additionally writes the same bytes atomically with mode 0600;
  `[T]` already fetches such a file to the controller
  (`[T] roles/connectome_agent/tasks/spawn_entry.yml:25-33`).

Exit status: `0` success (changed or not), `1` engine refusal or failure with
an error receipt, `2` unusable invocation or contract. This matches the adapter
(`cook.py:382` exits 2 for argument errors, `cook.py:393-397` exit 1) and
changes the spawn CLI, which uses 2 for every refusal (`spawn/cli.py:63-68`).

### 2.2 Envelopes

Request:

```
{ "contract": "connectome.kitchen/v1",
  "command":  "apply",
  "request":  { ...command-specific, closed set of keys... } }
```

Receipt:

```
{ "contract": "connectome.kitchen/v1",
  "command":  "apply",
  "core":     { ...exactly today's result or error dictionary... },
  "meta":     { "kitchen": "<version>", "artifact_sha256": "<hex or null>" } }
```

`core` is the differential surface: Python oracle and TS must produce the same
canonical bytes for it on ported oracle routes (not the TS-only `retire`). `meta` is never compared and never hashed. `core` is a
closed schema per command; `meta` may grow.

### 2.3 Engine commands and options

TypeScript implements `plan`, `apply` and `retire`. The other rows describe
the historical or planned surfaces; the TS dispatcher refuses them.

| Command | Today | Mutates | Request keys |
| --- | --- | --- | --- |
| `plan` | `Deployment(check=True)`; `prepare()` then `activate()` (`deploy.py:767-768`, `:1233-1234`, `:1252-1253`). No lock is taken in check mode (`library/connectome_release.py:30-31`) | nothing | `base`, `root`, `unit_dir`, `layers` or `config`, `versions`, `engines`, `systemctl`, optional `operator_files` |
| `apply` | `prepare()` + `activate(secrets)` under the per-agent flock (`library/connectome_release.py:32-39`); `phase` selects `prepare`, `activate` or both | builds, units, pointer | as `plan` + `operator_files`, `phase`; secrets on the fd |
| `retire` | TS only (no Python oracle); journaled retirement of one named managed unit under the per-agent flock | stops the proved invocation, removes its unit artifacts and pointer, reconciles their ownership entries; retains builds, secrets and runtime state | as `apply` without `phase`; no secrets needed |
| `verify` | no single entry point on main. Composed from the read-only `_activation_plan()` (`deploy.py:1188-1215`), `_lock()` (`:687-747`), `catalog.verify` (`catalog.py:684-735`) and the install-only health branch (`deploy.py:897-914`). `[T]` adds `health`/`mcp` operations (`[T] roles/connectome_agent/tasks/engine.yml:76-88`) | nothing | as `plan` + `build` (`requested` or `current`) |
| `recover` | spawn `recover`/`reconcile` (`[S] spawn/cli.py:36`†), `abort` (`[T] spawn/cli.py:68`); deploy-level `cutover.reconciled` (`[S] inputs.py:136-148`, `[S] deploy.py:1039-1066`) | bookkeeping only | `target` (`deploy` or `spawn`), `operation`, `reason`, `observed`, `receipt_sha256` |
| `spawn` | `validate`, `plan`, `dry-run`, `status` (`spawn/cli.py:20`); `[T]` adds `apply`, `verify` | per sub-command | `action`, `template`, `instance`, `catalog`, `stores`, `observed`, `seed`, `name`, `state_root`, `agent` |
| `cutover` | `[S]`: prestage with `activation: prepare_only` (`[S] deploy.py:1461-1472`), then apply under a cutover policy (`[S] inputs.py:68-134`) | units, pointer, `state/cutover.json` | as `apply` + required `cutover` policy |

`operator_files` on `plan` is what it is on `apply`: the recipe's bytes as the controller read them. The role hands
them to its check-mode call too (`tasks/main.yml`), and without them `plan` reads the recipe at its configured path
itself (`inputs.py:139-143`), which an account that is not the controller's may not be able to read. An optional
request key, so a minor change (2.6).

`engines` replaces the free-form `cook_command` argv
(`roles/connectome_agent/defaults/main.yml:10-12`): a closed record
`{cook: {entrypoint, runtime, bun, node}}`, which is what the adapter parses out
of that argv today (`cook.py:387-391`).

**TS-only retirement.** `retire` accepts the same closed request keys as
`plan`: exactly one of `layers` or `config`, and no `phase`. It needs no
secret map, does not prepare or run Cook, and consults the deployment's
ownership records and the manager before it stops anything. Retirement is
journaled; retrying reconciles a proven interrupted removal, not a foreign
unit. Builds, their private environment files and agent state are retained.
Its `core` has `classification` (`absent`, `deployed`, `partial`, or null),
`build_dir`, `unit`, `stopped`, `confirmed`, `changes`, `remaining` and
`changed`; it can include `recovery` and closed engine error fields.
`changed` is true when effects were recorded, even if retirement failed.

**In-process options (TypeScript only).** These belong to `EngineOptions`,
not to the envelope, request or Cook spec. The four release/activation
options below default to absent/false and preserve the legacy oracle
behavior when not used:

| Option | Meaning |
| --- | --- |
| `prebuilt` | Kitchen-only materializer identity and optional in-process callback for an engine-owned fresh build. Requires empty `engines`, `config.prebuilt_host` (Host commit assertion and archive/tree SHA-256) instead of `config.cook`, and just the Host runtime commit. The materializer word occupies the legacy identity slot. The lock v2 variant requires matching `prebuiltHost` instead of `cook`, and `connectomeHost` contains only commit and app path. No new wire verb or caller-supplied executable. See [offline releases](docs/prebuilt-host.md). |
| `release_policy` | Lowercase 64-hex SHA-256 digest of the kitchen release policy. When provided, the engine hashes the canonical `{spec, cook, release_policy}` to name the build; without it, the identity remains `{spec, cook}`. It does not add a field to `deployment.json`. The caller uses the same digest for naming, prepare and activation. |
| `start_inactive` | With normal start activation, use start for a positively stopped unit even on an otherwise unchanged apply. An already-running unchanged unit is not restarted. The kitchen caller proves that the unit is stopped; this is not permission to take over an arbitrary inactive unit. |
| `restore_inactive` | For activation from a stopped deployment, roll back without starting the previous release. If the candidate is loaded, stop only the proved candidate and confirm inactivity; if the previous fragment is already loaded and proved stopped, no stop is needed. Restore the prior pointer/definition and reload, leaving it stopped. An uncertain or foreign manager state is not rollback confirmation. |
| `stable_launch` | `{check: argv}`. Install one unit text per root, no drop-in: `ExecCondition=<root>/launch check`, `ExecStart=<root>/launch run`; nothing in it or the launcher names a build. Prepare writes the check (`exec <argv> <build>`) as an immutable, content-addressed revision `<build>/checks/<sha256>` (0500, created once, never rewritten; a revision whose bytes differ is refused), points `<build>/check.sha256` (`<sha256>\n`, 0600) at it, and writes `<build>/launch.env` (DATA_DIR, also the working directory, and the codex paths; 0600); a prepared build whose files are not this option's gets a new revision and pointer, and activation refuses a mismatch. `check` first reads the engine's activation nonce `<root>/launch.nonce` (32 hex digits, 0600; refused if absent), resolves `current` once, reads that release's pointer once, verifies the revision's digest, runs exactly that file with its `launch.env` and `secrets.env`, and only if it passes marks `<build>/.launched` and writes `<root>/admitted` (`<build>\n<that digest>\n<nonce>\n`); a refusal of the check marks `<build>/.refused` and exits 78, as every other refusal of the launcher (the unit is skipped: inactive, never auto-restarted). `run` reads `admitted` once and execs that release's `run.sh`. Secret files are the release's own (`<build>/secret-files`). The start returns after the verdict; activation counts only if the unit is active and `admitted` names the candidate and the check it holds. The engine never issues `start` (a no-op on a unit another start made active): every start it makes, `start_inactive` and any secret or connector-file change included, is a `restart` after a fresh nonce written once all of the activation's changes are made, and counts only an `admitted` that carries that nonce (the verdict of that restart's check, never an earlier admission). An unchanged reapply whose check changed (re-prepared with another argv) restarts a running unit for a fresh verdict; a refusal is `ActivationFailed.rollback_refused` (no rollback: current stays). A unit rename (another configured `name`) is refused before any change. On failure (first install too) the engine writes `<root>/launch.hold` (refuses every start) and stops the unit. If a check admitted the candidate: `ActivationFailed.rollback_refused` (`ROLLBACK_REFUSED`). If the candidate's check refused it, on any path (first install, switch, reapply with rotated secrets, start of a stopped unit): no automatic restore or restart, `ActivationFailed.rollback_refused` (`CHECK_REFUSED`); the unit stays stopped, and current, the secrets and the environment are left as they are for the operator. Only a failure with no check verdict is rolled back by pointer. A build-bound unit or a previous release without launch files is refused (the migration is not the engine's). Direct values with `$` or a backquote are refused. The unit has `TimeoutStartSec=90s`; a Cook-exported unit (`launch.userUnit`, one lock unit, launch script `run.sh`) is accepted, its digest checked and its name kept, and the stable unit is installed under that name; its one `ExecStart=` must be `/bin/bash "<build>/run.sh" --headless` (else refused), and the stable unit's is then `<root>/launch run --headless`, which `run` passes on to `run.sh`, so the Host serves as under the build-bound unit (not batch mode). The launcher marks `<build>/.checking` just before it runs the check; a start whose check began and gave no verdict (killed at the start bound, or stopped) is reconciled after the hold and the stop and is `CHECK_UNDECIDED`: no restore and no start, the previous release included (`ActivationFailed.refusal` names the code of every such outcome; `.reconciled` carries what was read back). prepare refuses to discard the release `<root>/admitted` names. Once an activation has issued its restart, every failure (a timeout of the restart included) is decided only after a reconciliation (`.reconciled`: the nonce, `admitted` and whether it changed since the nonce, the candidate's markers, the unit's state and main process read before the stop, and that the unit is stopped and that process gone): a possible launch of any release (`.launched`, `admitted` carrying this nonce, a main process, or no answer from the manager) is `ROLLBACK_REFUSED`, then `CHECK_REFUSED`, then a check that began (`.checking`, or `admitted` changed) is `CHECK_UNDECIDED`; only with none of these is the previous release restored and restarted. The hold stays if the unit cannot be confirmed stopped. Every recovery or rollback stop (an upgrade, running or stopped, the start of a stopped unit of the same release, and a first install taken back, its second stop after `current` is removed included) is sent only once the manager shows, right before that stop, the unit loaded from the root's unit file (every recovery but a stopped upgrade sends no stop to a unit not loaded and stopped); otherwise no stop is sent, the hold stays, and the recovery failed. A restore by pointer is `restored` only once the ownership record is saved durably and read back as the files are (else the previous release is not restarted). A failed recovery leaves a plain hold, read back (a restore's restart that failed leaves none armed for its nonce); with none, the message says the hold is NOT set. The start of a stopped unit of the same release (`start_inactive`) is reconciled the same way after any failure; `restored` only with none of the above and the unit shown stopped. Secrets model (for this option and for every activation in a root that has held a stable release, so also after a switch back to the oracle's unit): the engine writes an activation's `secrets.env` and connector files (`<build>/secret-files/<ENV>` under this option, the oracle's `<state>/secret-files/<ENV>` otherwise) only by creating a new file (a private temporary linked to the name; `link` never replaces). It never overwrites, and never deletes, a file it did not create in the same activation. Before any change (check mode too) it compares each file with what the activation needs: one that already holds exactly those bytes (regular, agent-owned, 0600, one link) and is of known origin (`<root>/state/secrets-model.json` names it with the inode the engine created, device, inode, ctime and size, and it is still that inode; check mode decides the origin too) is left as it is and not written; an absent one is created; any other (a byte-identical file of unknown origin, an operator's file, a file written earlier with other values: a secret rotation, a link, an undeclared entry, a `secret-files` directory that is not agent-owned 0700) is `SecretFileRefused`, kind `exists`, and nothing changes. A name taken after the comparison makes the create fail (`exists`), with this activation's own files undone. A failed activation that is rolled back undoes only its own files: each goes only while it is still the inode it created (held open until the activation ends, so it cannot be reused); anything else at the name is kept (`ActivationFailed.secrets_undo`: `removed`, `kept`). Nothing is restored, since nothing was overwritten. No identity record is kept. prepare never discards an unprepared build that holds any secret file (kind `discard`). An activation that would grow `state/secrets-model.json` past its reader's 1 MiB limit is refused before the record is written (kind `record`), its own new files undone; a failure there (the record's write included) carries the undo's report as `secrets_undo` on the error. A failed fresh restart of the active release (`FRESH_CHECK_FAILED`) is reconciled before anything is reported or changed, without a stop (`.reconciled.fresh`): `running` (admitted by this restart's check with its nonce, `.launched`, the same live main process at two reads, `current` naming it, no other release's check marker written since the nonce) is left running, no hold; `not_running` (its check refused it, the unit stopped with no main process at both reads, no admission carrying the nonce, no other release checked) is left as it is; anything else is `uncertain`: nothing starts automatically, nothing is stopped or started. The hold: before every restart it issues, the engine writes `launch.hold` armed for that restart's nonce (`<nonce>\n`, written before the nonce); the launcher's check passes a hold only if it names the nonce the check read, and then makes it a plain hold before it reads `current`, or refuses if it cannot. So once a check began, every later start is refused whatever happens; the engine removes the hold once the start is proven healthy or the outcome is `running` or `not_running`. On `uncertain` (and on every failure that holds) it writes the plain hold and reads it back; if the root cannot be written and the hold is not already plain, it sets aside the check pointer of the releases a start would read (`<build>/check.sha256.held`; the launcher refuses a release without its pointer, and prepare writes it again). `.reconciled.fresh.held` and `.hold` (`root`, `release` or null) are what was read back; with none, the message says the hold is NOT set (not fail-closed: a later start is not refused). A hold of any other content refuses every start. Absent: the oracle's build-bound unit, unchanged but for one declared divergence from the oracle (which stops such a unit unproven): the engine's stop of a unit it retires (a first install taken back after `current` is removed; a unit renamed by another configured `name`, the previous release's on the way forward and the candidate's on the way back) is sent only once the manager shows, right before that stop, the unit loaded from that release's link, drop-in and environment file (a unit not loaded and stopped needs no stop). Otherwise no stop is sent: on the way forward the activation fails and is rolled back; on the way back the rollback failed (`restored` false), the unit's link and drop-in are left in place. |

Other in-process options: `host`, `adapter`, `identity` and `run` choose
the platform, adapter, identity words and child runner; `check_activation`
adds a policy check; `agreed_drift` supplies approved build drift for rehearsal;
`kitchen_secrets` opts into kitchen's opened environment-file policy
(`plan_preparation_only` restricts that plan to prepare); `retire` supplies
kitchen ownership callbacks and retirement checkpoints; `unexpected` and
`refused` are diagnostic callbacks. None is a request key.

### 2.4 Receipt `core` today (to be frozen as v1)

| Outcome | Keys | Source |
| --- | --- | --- |
| prepare, reuse | `changed:false`, `build_dir`, `secret_names`, `plan` | `deploy.py:762` |
| prepare, check | `changed:true`, same keys | `deploy.py:768` |
| prepare, built | `changed:true`, same keys | `deploy.py:816` |
| `plan` object | `state_dir`, `secrets_file`, `budgets`; optional `activation`, `exclusive_with`, `external_data_args`, `recipe_file`, `secret_files` (with `path`), `framework_archive`, `host_dependencies` | `deploy.py:586-617` |
| activate, check | `changed` only | `deploy.py:1234`, `:1253` |
| activate, no-op | `changed:false` + status keys | `deploy.py:1260` |
| activate, done | `changed:true`, `build_dir`, `build_id` + status keys | `deploy.py:1301` |
| status keys | `external_data_args`; for install-only: `activation`, `unit_state`, `exclusive_with[].state` | `deploy.py:678-685` |
| `[S]` additions | `activation:'prepare_only'`, `prestaged`; `cutover` on success | `[S] deploy.py:1461-1472`, `:1733`† |
| error | `error_code`, `msg`; optional `cook_error_code`, `cook_step`, `cook_exit`, `unit`+`scope`, `ancestor_path`, `external_server` | `errors.py:68-74`, `deploy.py:42-100`; `cook_step` and `cook_exit` are Kitchen-only |
| spawn validate | `valid`, `templateHash`, `instanceHash`, `catalogResolved` | `spawn/cli.py:50-51` |
| spawn plan | `plan`, `planHash`, `idempotenceKey`; `dry-run` adds `wouldWrite` | `spawn/planner.py:186-210`, `spawn/cli.py:59-60` |
| spawn status | persisted state + `recovery[]`, `identityNotice` | `spawn/lifecycle.py:99-115` |
| spawn refusal | `error:'spawn input refused'`, `filesWritten:false`, optional `migration` | `spawn/cli.py:64-67` |

`msg` is part of `core` and is closed text: the fixed message plus, for three
classes, a bounded suffix (`deploy.py:42-45`, `:55-58`, `:67-70`).

**`core` of `plan` and `apply` (v1, decided here).** Today prepare and activate
are two module calls that return two separate dictionaries (rows above). A
combined command needs one shape. v1 nests them unchanged:

```
success   { "changed":  <prepare.changed or activate.changed>,
            "prepare":  { ...today's prepare dictionary... },
            "activate": { ...today's activate dictionary... } }

failure   { "error_code": ..., "msg": ..., ...today's optional error keys...,
            "phase":   "prepare" | "activate",
            "prepare": { ... } }     only when prepare had already succeeded
```

- For successful single-phase requests, `prepare` omits `activate` and `activate` omits `prepare`. A failure never carries `activate`; a failure in prepare has no `prepare`. A failure in activate retains `prepare` if this invocation successfully prepared first. `plan`
  is the same shape computed in check mode, so its `activate` holds `changed`
  only (`deploy.py:1234`, `:1253`).
- The two inner dictionaries are byte for byte what the Python calls return.
  Nothing is merged or renamed, so each is compared against one oracle call.
- A failure after a successful prepare keeps `prepare`, because a build was
  created and the caller must see `build_dir` and `changed`.
- The new keys are `phase` and the two wrapper keys. They are closed.
- `secret_names` is read from `prepare` of a prior `plan`, as the role does
  today between its two tasks (`tasks/main.yml:44-52`).

Documents the engine writes, which are also compared byte for byte:

| File | Schema marker | Writer |
| --- | --- | --- |
| `builds/<id>/deployment.json` | canonical `{config, pins}` | `deploy.py:789` |
| `builds/<id>/.prepared` | request id | `deploy.py:809` |
| `state/ownership.json` | `version: 1` | `deploy.py:1057-1059` |
| `state/activation` | literal `install_only` line | `deploy.py:1275` |
| `builds/<id>/cook-recipe.json`, `cook-layout.json` | `connectome.host-layout/v1` | `cook.py:282`, `:287-293` |
| `builds/<id>/framework.lock.json` | `connectome.framework-archive/v1` | `cook.py:276`, `archive.py:186` |
| `builds/<id>/catalog.lock.json` | `connectome.catalog-lock/v1` | `catalog.py:650-654` |
| `builds/<id>/connectome.lock` (provenance rewrite) | cook lock v2 | `cook.py:362-368` |
| unit drop-in with `EXEC_ENV` | text | `catalog.py:784-798`, `:814-855` |
| secrets environment file | `NAME="value"` lines | `deploy.py:1243-1244` |
| `<agent>/lifecycle.json` | `connectome.spawn-state/v1` | `spawn/lifecycle.py:141-147` |
| `[S] state/cutover.json` | `connectome.cutover-receipt/v2` | `[S] cutover.py:28`, `[S] deploy.py:1105` |
| `[T]` role receipt | `connectome.spawn-role-receipt/v1` | `[T] connectome_spawn_role.py:98-105` |

### 2.5 Stable error codes

**Engine codes on main (20, `errors.py:5-26`):** `E_UNIT_VERIFY`,
`E_CATALOG_INVALID`, `E_UNIT_ACTIVE`, `E_UNIT_EXCLUSIVE`, `E_ANCESTOR_WRITABLE`,
`E_EXTERNAL_COMMAND`, `E_EXTERNAL_ACCESS`, `E_EXTERNAL_DATA_ARG`,
`E_SYSTEMD_PATH`, `E_ENVIRONMENT_FILE`, `E_ARCHIVE_GITHEAD`,
`E_ARCHIVE_IDENTITY`, `E_ARCHIVE_HASH`, `E_ADAPTER_INPUT`, `E_LOCK_INVALID`,
`E_LOCK_STATE_PATH`, `E_SECRETS_MODE`, `E_BUDGETS_UNSUPPORTED`, `E_COOK_FAILED`,
`E_DEPLOY_FAILED`. Any unknown code collapses to `E_DEPLOY_FAILED`
(`errors.py:69`).

**Added by `[S]` (9, diff of `errors.py`):** `E_NOT_PRESTAGED`, `E_NOT_IDLE`,
`E_IDLE_PROBE`, `E_HOST_PROBE_UNAVAILABLE`, `E_NOT_READY`, `E_UNIT_TRANSITION`,
`E_INSTANCE_CHANGED`, `E_INTENT_NOT_RECORDED`, `E_RECONCILE_REQUIRED`.

**Cook pass-through (38, `errors.py:29-44`), reported only as
`cook_error_code` under `E_COOK_FAILED`:** `E_HOST_LAYOUT`, `E_HOST_UNIT`;
`E_PRIVATE_` + `ANCESTOR`, `FILE`, `LINK_OWNER`, `MODE`, `OWNER`, `PATH`,
`UNSUPPORTED`; `E_HOST_DEPENDENCY_` + `ARCHIVE`, `DUPLICATE`, `FILE`, `HASH`,
`NAME`, `OPTION`, `OVERLAP`, `POLICY_FIELDS`, `RANGE`, `REINSTALL`,
`RESOLUTION`, `SOURCE`, `STORAGE`, `TRUSTED`, `UNDECLARED`, `VERSION`;
`E_HOST_ENGINE_` + `CHANGED`, `CHECKOUT`, `CLONE`, `DEPENDENCY`, `EXEC`,
`OBJECT_FORMAT`, `PACKAGE`, `PATH`, `PLAN`, `RANGE`, `REQUIREMENT`, `RESERVED`,
`VERSION`.

For an uncoded failure inside connectome-kitchen's Cook adapter, `E_COOK_FAILED` can
carry `cook_step` instead: `verify-checkout`, `install`, or
`isolation-check`. It identifies the adapter operation, not an inferred
upstream cause. It is never derived from Cook's output. A fourth value,
`adapter`, is set by the engine where the adapter process itself ended
without its envelope (killed, out of memory, an error of the runtime).

Beside `cook_step`, and only there, `cook_exit` says how the command of
that step ended: an integer, the exit status (1 to 255) or the negative
number of the signal that ended it (-1 to -64). It is the number the
operating system reported, never a word of the command's output. Where
the command ran in the build (Cook's own run, or the adapter), the last
64 KiB of what it wrote to stderr are kept in the failed build as
`cook-failure.log`, mode 0600, made with `O_EXCL` and `O_NOFOLLOW` in a
directory of the account whose path holds no symbolic link. No byte of
that file is in the envelope or in a receipt; the connectome-kitchen CLI's receipt
names its path (`cook_log`). The next prepare of the same request
discards the incomplete build, the file with it.

connectome-kitchen (not the frozen Python oracle) also accepts a standalone external
stdio launcher binding in `external_data_args`: `launcher_sha256` pins the
root-maintained executable itself, and requires a directory bound by the
exact argv `["serve", path]`, with no flag or recipe environment overrides.
Without that field, the engine's existing interpreter/script data rule applies.

**New in the contract (2):** `E_CONTRACT` (unsupported contract major or
malformed envelope, exit 2) and `E_SPAWN_REFUSED` as the code for today's
value-free spawn refusal, whose `error` text is kept unchanged.

Rules that must survive: codes are a closed set; no free text from a tool,
exception or input crosses the boundary (`errors.py:77-97`); only the three
suffix classes above extend `msg`.

### 2.6 Versioning

- `connectome.kitchen/v<major>`. Removing or renaming a `core` key, changing
  the bytes of an emitted document, or changing an error code's meaning is a
  major bump. New optional request keys and new `meta` keys are minor.
- connectome-kitchen refuses an unknown major with `E_CONTRACT`; it never guesses.
- On-disk schema markers (table in 2.4) version independently. connectome-kitchen N reads
  what N-1 and the frozen Python engine wrote and never migrates silently.
- A `compilerVersion` integer (spawn already has one, `spawn/planner.py:186`)
  is bumped whenever emitted recipe or unit bytes change, and enters the
  release identity so that such a change shows up as an explicit rebuild in
  `plan` (Q1 decides whether the artifact digest enters it too).
- Q1 is decided (ruling D5, `test/port-rulings.golden`): neither the artifact
  digest nor a path of Node or of kitchen enters the release identity. What
  stands for the cook adapter in it is the name of a versioned contract,
  `kitchen-cook-adapter/<n>`, and `n` is raised whenever what the adapter puts
  into a build changes, or how it has cook acquire it. It is `2` since ruling
  D6: an empty Bun cache of the build's own for each cook run, which can
  change the package versions an install resolves, is part of the contract.
  It is `3` since ruling D7: the cook pin moved to 33ca463, and the record of
  the adapter's output holds the pin.


## Waiver W1
Refuse float literals overflowing to infinity, including 1E400, with E_CONTRACT.

B1 (spawn refusal reconciliation) is reserved for freeze-2. B2 (input file lifecycle) is reserved for phase 7; do not use this draft operationally. Migration hints on v1-template spawn refusals are retained (N3).
