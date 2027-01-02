# connectome-kitchen CLI contract — 0.1.0

`connectome` prepares and starts an agent on Linux x64 using the engine's `dispatch` (`src/engine.ts`).
It accepts either a standalone declaration or an instance of a pinned template, with optional state resources,
external servers and a pinned plugin. Bundle-memory uses the shipped out-of-process plugin. Fetch populates the
input store; operations that need a template resolve it offline. `new` writes an instance of a template;
`install` interviews the operator and runs the existing deployment lifecycle.
`start` can activate a prepared upgrade. `remove` retires the unit without discarding the release or its state.
This contract describes the implementation, not a release qualification. See
[Known limits in 0.1.0](#known-limits-in-010). The JSON deployment engine is documented separately in
[CONTRACT.md](../CONTRACT.md).

## Building and installing the CLI

`npm run build` compiles the development ESM tree and produces
`dist/kitchen-0.1.0.mjs`. The latter is the runnable CLI: copy just that file
and run it with the pinned Node v24.14.0 on Linux x64. It does not load
`node_modules` or a neighboring guard or adapter script. The bundle is built
with Node's module parser and a restricted linker, with no extra npm dependency.
Plugins are separately pinned inputs, not part of the CLI bundle.

For a qualified release, maintainers seal `kitchen-bootstrap.sh` with the
SHA-256 digest of the bundle. The release
artifacts are the bundle, sealed bootstrap and `SHA256SUMS`; the annotated
tag carries those same checksums. **Before executing** the bootstrap, verify its
digest against the trusted repository's tag (trust on first use of the
repository). The source-tree bootstrap is deliberately unsealed and refuses to
install. This implementation does not publish a tag or release.

Put the verified bootstrap and `kitchen-0.1.0.mjs` in one directory. As the agent account, run:

```sh
sh kitchen-bootstrap.sh "$HOME/.local/share/connectome"
```

There is no download. The script verifies the bundle with `sha256sum -c`
and installs the 0444 bundle in its own digest-named directory under `<base>/.kitchen/`.
connectome-kitchen runs on the machine's own Bun: `KITCHEN_BUN` if set, else the first `bun` on PATH, else
`/usr/local/bin/bun` or `/usr/bin/bun`, 1.4.4 or newer; the script refuses a missing or older Bun
(or a `bun` that is not Bun) before writing anything and names it in the launcher by its canonical
path. At a terminal it offers a missing or older Bun with `install-bun.sh` beside it (the official
release zip from github.com/oven-sh/bun, checked against that release's `SHASUMS256.txt`, installed
root-owned as `/usr/local/bin/bun`, only after a yes; sudo asks for the password); without a
terminal it refuses with the same commands. Node is not needed. It refuses
different bytes, symlink destinations and a launcher it cannot prove it wrote.
It records the launcher path and byte digest in `<base>/.kitchen/launcher.json`
and prints the Bun it chose. Run it again after moving to another Bun.
A new installation path changes the drop-in: keep the old installation until
you follow **Updating the local check** below. For an incompatible release,
see [Moving an agent from an older connectome-kitchen](#moving-an-agent-from-an-older-connectome-kitchen) instead.

**The command's two names.** The launcher is `~/.local/bin/kitchen`. Beside it the bootstrap puts `connectome`, a link to
`kitchen`, which is the name that every help text, question and refusal uses: a person who has a Connectome agent need not
know what the tool is called. A later bootstrap adds it for an account that had only `kitchen`, and `uninstall` takes both.
Only a link that reads exactly `kitchen` counts as connectome-kitchen's. Whatever else is at that path stays; the bootstrap
says so, and everything then says `kitchen`. Where a person's `PATH` finds no `connectome`, or another one first, the hints
give `~/.local/bin/connectome`; `help` says so below its list. The names in the files, folders, receipts and schemas stay `kitchen`.

Anima Labs' own installation of Connectome (connectome-host) has a command of the same name, and its documents, which an
agent may read, tell agents to type it. The two are different programs:

| Typed here | What it does in this one | What the same word does in Anima Labs' own |
| --- | --- | --- |
| `connectome update [AGENT]` | Moves an agent to another release; shows what would change and asks | Says what is newer; `update install` installs it |
| `connectome help`, `version` | The commands and the version of connectome-kitchen | Those of connectome-host |
| `update check`, `install`, `restart` or `back`; `setup`, `service`, `doctor`, `send`, `shell`, `backup`, `restore`, `quarantine`, `stop-if-idle` | Nothing: `E_CONTRACT`, with what does the same here | Its own operations |

The launcher starts Bun with `--no-install --no-env-file --config=/dev/null`, so Bun reads no `.env`
file or `bunfig.toml` from the working directory and installs no package; connectome-kitchen starts its own
children (the systemd guard, the local check, the stable launch check, plugins) the same way. A
template that still declares `pins.node` for a prebuilt release is accepted, and that Node is not used.

The Git form builds with Cook, and connectome-kitchen reads its package archives (in the engine and in the Cook
adapter) with an archive reader verified on Node only: it drives Node's zlib through a call verified
on Node 22.23.3 and 24.14.0 (`src/pylike/tarfile.ts`). The Git form therefore runs connectome-kitchen on Node:
`KITCHEN_NODE=<absolute path to node 24.14.0> sh kitchen-bootstrap.sh <base>` writes a launcher that
runs connectome-kitchen on that Node with `--max-old-space-size=2048` (the archive reader requires a V8 heap
limit of 2,048 MiB, and on a host with less than 4 GiB of memory Node's default is below that); the
template's `pins.node` names that Node. connectome-kitchen on Bun refuses a Git-form declaration (`host.runtime`,
`E_HOST_PREREQ`) with these words. The Cook adapter, which connectome-kitchen starts as a Node process of its
own, gets the same flag from connectome-kitchen. Whoever starts the bundle without the launcher passes the flag
themselves; `prepare` then names it before anything is built (`E_ENGINE`, *the V8 heap limit is below
the 2048 MiB the tar reader is sized for; start Node with --max-old-space-size=2048*) in place of a
bare engine refusal. Prebuilt releases run no Cook and need no Node.

**Recovering an interrupted bootstrap.** Do this as the installation account,
with no bootstrap running. If an interrupted process left
`<base>/.kitchen/.bootstrap-lock`, confirm the process is gone before removing
the empty lock directory with `rmdir`. Keep the digest-named installations.

- If `~/.local/bin/kitchen` was published but `launcher.json` was not moved,
  the record is missing or still describes the previous launcher. Bootstrap
  will not adopt the unrecorded file. Inspect it without running it. If you can
  identify it as the interrupted install's launcher, move it and any stale
  `launcher.json` to a private backup directory, then rerun the verified
  bootstrap with the same base. If the launcher is unknown, leave it alone
  until you know who owns it; do not manufacture a record from its digest.
- If `launcher.json` is present but the launcher was deleted, rerun the verified
  bootstrap for the **same release and base**, with the same `HOME`. If the
  recorded path and digest match the launcher it would write, it recreates the
  absent launcher without replacing the record or any file at the launcher
  path. Otherwise it refuses. To install a different release when the original
  is unavailable, inspect the record and confirm the launcher path is still
  absent, move the stale record to a private backup directory, and run the
  verified bootstrap for the desired release.

## Invocation

`kitchen` is the command of connectome-kitchen. A person names an agent by its folder's name in `~/connectome`:
`connectome chat my-agent`. With only one agent there the name can be left out. `stop` is another word for `remove`. The
name stands for `--decl ~/connectome/<name>/agent.yaml`, the form below, which scripts and receipts use; it works for
`configure`, `chat`, `web`, `code`, `start`, `stop`, `remove`, `readback`, `verify`, `update`, `remote`, `login` and `delete` (which always wants the name), and a link in that folder is
followed. `connectome help` lists the commands in words.

```
connectome new <name> --from <source> [--commit <commit>] [--out <absolute path>] [--model <id>] [--human]
connectome chat [--decl <absolute agent.yaml>] [--secrets-fd <n>]
connectome web [--decl <absolute agent.yaml>]
connectome code [back] [--decl <absolute agent.yaml>]
connectome remote [--decl <absolute agent.yaml>]
connectome install --from <source> [--commit <commit>] [--bundle <absolute file>] [--dir <directory>] [--tui] [--answers <file>] [--secrets-fd <n>] [--yes]
connectome configure [<name>|--decl <absolute agent.yaml>]
connectome install --decl <absolute agent.yaml> [--bundle <absolute file>] [--tui] [--answers <file>] [--secrets-fd <n>] [--yes]
connectome fetch --decl <absolute agent.yaml> [--bundle <absolute file>] [--receipt <absolute path>] [--human]
connectome plan|prepare|verify|readback|remove --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
connectome verify --local --locator <absolute unit-locator> [--receipt <absolute path>] [--human]
connectome verify --local --decl <absolute agent.yaml> [--receipt <absolute path>] [--human]
connectome launch-check --locator <absolute unit-locator> <absolute build directory>
connectome start --decl <absolute agent.yaml> [--secrets-fd <n>] [--receipt <absolute path>] [--human]
connectome login --decl <absolute agent.yaml> [--human]
connectome adopt --decl <absolute agent.yaml> --data <absolute folder> --memory <absolute folder> [--receipt <absolute path>] [--human]
connectome update --decl <absolute agent.yaml> [--to <commit-or-build-id>] [--bundle <absolute file>] [--model <id>] [--binding <id>] [--plan-only] [--interactive] [--answers <absolute file>] [--secrets-fd <n>] [--receipt <absolute path>] [--human]
connectome delete <name>|--decl <absolute agent.yaml> [--plan-only]
connectome uninstall [--plan-only]
connectome list
connectome update --all
connectome doctor|send|quarantine [<name>] [<words of the Host>]
connectome version
```

- `configure` changes the settings of an agent whose Host looks after itself, with the release that it has: what it may use, in the template's
  categories ([install.tools](#everything-that-an-agent-may-use-in-categories)), or all its settings. It needs a terminal. `setup` is another word for it
  where the account has an agent. An agent that went back to an earlier version is updated first. Without a terminal, `connectome install --decl … --answers` does the same.
- `doctor`, `send` and `quarantine` are the words of a Host that looks after itself; see [npm-host.md](npm-host.md), also for what the
  other operations do with such an agent.
- In a terminal, chat uses stdout for Host output. Success in chat, remote setup and TUI installation uses the terminal UI. Redirected installer output keeps its JSON receipt.
- `start` of a stopped agent whose build was prepared by another connectome-kitchen release (a newer one came to the
  account with another agent) prepares it first: this release's launch files are written, nothing is built.
- `start`, `remove`, `verify`, `readback` and `update` at a terminal (stdout and stderr) say in words what they did, on stderr, and print no receipt.
- For other operations, and for those whenever stdout is not a terminal, **stdout** carries exactly one JSON line, the receipt `{"contract": "connectome.kitchen-cli/v1", "op", "core", "meta"}`.
  `meta` contains `kitchen`, `node`, `decl_sha256` (or null), and `exit`; `op` is null when invocation parsing
  fails. The withholding rules below can replace the normal envelope.
  **stderr** carries nothing a caller may parse. `--human` adds a short rendering to stderr on the operations
  that accept it. Install and login always use stderr for questions, progress and resume hints.
- `verify --local --locator` is the unit's pre-start check. The manual `--local --decl` form uses the validated
  declaration to find the root and locator, not as the source of the deployed policy.
- `launch-check` is the per-build check of the stable launcher (the unit's `ExecCondition`, for an agent with
  `launch: stable`; see [The stable launcher](#the-stable-launcher-launch-stable)): the checks of `verify --local` on
  the given build rather than `current`, then the build's Host admission, the check its own pinned plugin declares
  (run from the build's own Host app; no pin is required). A build without one (no `launch: stable`) gets the build verify only (`host_admission: none`,
  which is not a check of state compatibility); an opted-in build without one is refused. It starts no connectome-kitchen
  command; `verify --local` starts no check. Exit 0 or 3.
- **One operation per agent.** `prepare`, `start` (activate, reapply), `update` (switch, rollback), `remove`, `login`
  (and `readback`, once the lock exists) hold the agent's kitchen lock (`<root>/kitchen/.state-lock`) for the whole
  operation. A second one that finds it held writes on stderr that another connectome-kitchen operation on this agent holds it,
  with the lock's path, then waits; it does nothing until the first one ends. `launch-check` takes no lock.
- **Exit status:** 0 done (for `verify` and `readback`: every check is green); 1 refused or failed (a kitchen code, or
  `E_ENGINE` with the engine's own receipt inside); 2 unusable invocation or declaration (`E_CONTRACT`, `E_DECL`), or
  an unusable secrets source (`E_SECRETS`) or failed non-interactive linger enablement (`E_SUDO`); a missing `git.name` or `git.email` is `E_DECL`;
  3 a check is not green (`E_CHECK`); inspect `changed` for any effects. In `plan`, a missing pinned **plugin**
  is red `template.plugin: digest` (exit 3; its input row still says `E_INPUT_MISSING`), whereas a missing
  **non-plugin** input refuses with `E_INPUT_MISSING` (exit 1).
- **Exit precedence** (`EXIT_PRECEDENCE` in `src/kitchen/errors.ts`): The op's own exit status comes first; a failure after the op (the --receipt copy, the numbered receipt, a withheld receipt) turns 0 into 1 and never changes a non-zero status.
  The op's code stays `error_code`; the late failure adds `receipt_error_code: E_RECEIPT` (or, after a successful op,
  is `error_code: E_RECEIPT` itself), with `receipt_file` or `kept_receipt: "not written"`. So a red check whose
  receipt could not be kept exits 3 (`E_CHECK`, `receipt_error_code: E_RECEIPT`), and a green `verify` whose
  `--receipt` copy could not be written exits 1 (`E_RECEIPT`).
- `fetch`, `prepare`, `start` and `remove` also keep their receipt as `<root>/kitchen/receipts/NNN-<op>.json` (mode 0600).
  Receipt numbers are never reused and completed receipts are never replaced. One exception to appending only:
  to give a new Git observation a receipt number, `fetch` first reserves that number with a failure checkpoint.
  The same invocation atomically replaces its own checkpoint with the final receipt. After a crash the checkpoint
  stays as evidence; a retry never rewrites it. A pure refusal keeps a numbered receipt only if that directory already exists.
  `prepare`, `start` and `remove` also keep a receipt when they publish something and then fail.
  An absent `remove` does not create a new deployment root. Except for cutover
  refusals, `--receipt` writes the same bytes atomically with mode 0600. Where a numbered receipt is due,
  if it cannot be kept, the receipt says `kept_receipt: "not written"` with `E_RECEIPT` as above (exit precedence), and
  the `--receipt` copy is written again to say so. A mutating `update` keeps an aggregate numbered receipt;
  a preview, no-op or refusal before any change does not.
  Install emits an aggregate stdout receipt and keeps the ordinary numbered fetch, prepare and start receipts.
- **`changes`** lists completed effects in order, even on failures. A successful publication of one state resource
  is not rolled back if a later target collides, or if a later cook/build step fails. A restart requested from the
  manager is not reported as `unit started` unless the manager reported success.
- **No receipt quotes a refused value.** Parser errors name the line and the rule. Schema errors name the
  layer, and a known key in the wrong layer is named; unrecognized keys are not echoed. Pack checks forward closed words, never Git's or the Host's
  messages, file names from the pack, or a Git identity that is not the declared one. As a last guard, a receipt in
  which any field is credential-shaped or contains a bound value (raw or JSON-escaped) is replaced whole:
  only the operation, a closed diagnostic code, boolean `changed`, a fixed message and `withheld: true` remain
  (exit at least 1). The replacement contains no original `changes` or provenance.
- Deployment commands refuse to run as root (`version` is just a query). connectome-kitchen refuses a declaration whose
  `user` is not the effective account, or whose
  `home` is outside the account home from passwd. A private subtree may serve as the deployment home;
  inherited `HOME` cannot select it.
- **No secret** comes through argv, the declaration or Git. Bind declared names using the secrets file or a descriptor.

### Exit and error codes

| Exit | Codes |
| --- | --- |
| 0 | Success (no error code); a successful replay may be unchanged. |
| 1 | `E_INPUT_MISSING`, `E_INPUT_DIGEST`, `E_RECIPE`, `E_HOST_PREREQ`, `E_NOT_PREPARED`, `E_OFFLINE`, `E_ENGINE`, `E_UNIT`, `E_UNIT_CONFLICT`, `E_RECEIPT`, `E_FAILED` |
| 1 | `E_DECL_EXISTS`, `E_ABORTED`, `E_TEMPLATE`, `E_FETCH`, `E_INPUT_STORE`, `E_PLUGIN` |
| 1 | `E_STATE_EXISTS`, `E_STATE_SEED`, `E_STATE_CHECK`, `E_DATA_DIR`, `E_ADOPT` |
| 1 | `E_STATE_INIT_PIN`, `E_STATE_INIT_REFUSED`, `E_STATE_INIT_UNCONFIRMED` |
| 2 | `E_CONTRACT`, `E_DECL`, `E_SUDO`, `E_SECRETS` |
| 3 | `E_CHECK` |

The table lists the kitchen codes in [slice-2 §2.18](plans/slice-2.md#218-codes-after-slice-2).
`E_PLUGIN` is specified there but is **not emitted** in 0.1.0: see `template.plugin` and
`E_CHECK`/`E_STATE_CHECK` for hook failures. The shipped CLI additionally reports
`E_ENVIRONMENT_FILE` (exit 1) for an unsafe installed unit environment during activation;
it is also an engine diagnostic. Use the exit status and code, not the message text, for automation.
`E_STATE_EXISTS`, `E_STATE_SEED`, `E_STATE_CHECK` and `E_DATA_DIR` replace the slice-1 memory
ownership, source, check and store errors respectively.

**When Cook fails in `prepare`.** The receipt is `E_ENGINE` with `engine_error_code: E_COOK_FAILED`, and the engine's
part (`engine.apply`) says where and how: `cook_step` (`verify-checkout`, `install`, `isolation-check`, or `adapter`
where the adapter process itself ended without a diagnostic) and `cook_exit` (the exit status, or the negative number
of the signal that ended the command). Where the command ran in the build, `cook_log` names a file in the failed
build, `cook-failure.log` (mode 0600): the last 64 KiB of what Cook wrote to stderr, with the userinfo of URLs withheld.
Read it there, as the account; its content is never in a receipt, in `kitchen.log` or in `--human` text. The file is
made only where the build is a directory of the account with no symbolic link on its path and nothing has the name
yet; a link left at the name is not followed, and then the receipt names no file. The next `prepare` of the same
request discards the incomplete build with it.

## Machine prerequisites: checked first, offered for installation

A template with the system forms of `pins.bun` and `pins.python` (and a binding whose Codex CLI policy is
`source: system`) runs on the machine's own tools. `connectome install` at a terminal checks them right after the template
is trusted, before the interview, and shows one line per tool: `OK`, `MISSING`, `TOO OLD`, `NOT USABLE` or `OPTIONAL`,
with the version and path found. Bun is checked where the administrator's package helper runs it (the first of
`/usr/local/bin/bun`, `/usr/bin/bun`, root-owned, at the minimum), together with the Bun running connectome-kitchen and
`tools.bun`; Python is `tools.python` (or the first `python3.M`/`python3` on PATH), root-controlled CPython with `venv`.
The Codex CLI is shown as optional until the route is chosen; for the local Codex route it is checked again after the
interview, and offered the same way.

Node is checked only where something needs it. The Git form, which runs connectome-kitchen on Node, needs the system `pins.node`
(checked before the interview, at `/usr/local/bin/node` or `/usr/bin/node`). A connector that runs on the machine's Node declares
`externals.<id>.node: {min_version}` in the template; once the interview enables it, connectome-kitchen checks the root-owned
`/usr/local/bin/node` (the path such a connector's command or launcher names) and offers it the same way, and `verify`
reports it as `host.external.<id>.node`. A disabled connector needs nothing.

#### Programs a connector drives

A connector may drive a program that is too large to ship with every agent, or that the person has anyway: a browser, for
example. `externals.<id>.programs.<name>` names it, with a record for each system (`macos-arm64`, `linux-x64`):

| Key | What it says |
| --- | --- |
| `title` | What the installer calls it |
| `when?: {setting, is: […]}` | It is needed only with one of these answers to that setting |
| `systems.<system>` with `url`, `sha256`, `size`, `version`, `path` | connectome-kitchen downloads exactly this archive (`.zip` or `.tar.gz`), and `path` is the program in it. `min_system` is the oldest macOS, `userns: true` a program whose own sandbox needs user namespaces |
| `systems.<system>` with `at`, and `apt` or `from` | The person's own program at that root-owned path. `apt` names the Ubuntu packages that bring it. `from` is where the person gets it: connectome-kitchen does not install it |
| `apt?` | Ubuntu packages that either form needs |

A downloaded program lies in `/opt/connectome/programs/<sha256 of the archive>`, belongs to root, and is shared by the agents of the
machine. The digest is checked after the download and once more by root, on its own copy, before it is unpacked. Where Ubuntu
restricts user namespaces, a program with `userns` gets an AppArmor profile (`/etc/apparmor.d/connectome-chromium`) that lets it
make its sandbox. `uninstall` removes both.

The installer gets a program after the questions and before it asks for keys, and only for a box that is ticked. On a system
without a record for it the box is not offered, and an answer that stands for a program of the person's own that is not there is
left out, with a line that says so. An update gets the programs of its target before it touches the agent. `verify` reports
`host.external.<id>.program`. The source `externals.<id>.programs.<name>` gives a binding its path, or an empty text where that
program is not needed.

For each missing or older tool, on Ubuntu or Debian (x86-64), connectome-kitchen shows the exact commands and runs nothing until the
user chooses *Install all of them* or answers yes per tool (the default answer installs nothing):

| Tool | Method | Verification |
|---|---|---|
| Bun | `https://github.com/oven-sh/bun/releases/download/bun-v<min>/bun-linux-x64.zip` (`-baseline` without AVX2), `bun` installed with `install -D -o root -g root -m 0755` to `/usr/local/bin/bun` | SHA-256 against the release's `SHASUMS256.txt`, then the zip member's size and CRC-32 |
| Node.js (only where needed) | `https://nodejs.org/dist/v<min>/node-v<min>-linux-x64.tar.gz`, unpacked root-owned into `/usr/local` (`tar --strip-components=1 --no-same-owner --no-overwrite-dir`, members `bin include lib share`) | SHA-256 against the release's `SHASUMS256.txt` |
| Python | `apt-get update`, `apt-get install -y python3.M python3.M-venv`, only where the release's default archive has that Python (Ubuntu 24.04 for 3.12); no other package archive is added | apt's signed archive |
| Codex CLI | `env BUN_INSTALL_GLOBAL_DIR=/usr/local/lib/bun-global BUN_INSTALL_BIN=/usr/local/bin BUN_INSTALL_CACHE_DIR=<cache> bun add -g @openai/codex@<min>` with the root-owned Bun, run as `sh -c` so that root makes the cache directory and removes it (no Node; Bun runs no install scripts). connectome-kitchen runs the native executable of the platform package `codex-linux-x64` (beside the wrapper as Bun installs it, or under it as npm does), not its Node wrapper | the registry's integrity hash, checked by Bun |

connectome-kitchen installs the minimum version the template names (the version it was verified with). Downloads go to a private
scratch directory under `/tmp` and are refused on a checksum mismatch, before anything privileged runs; the scratch is
removed afterwards. As the agent account the privileged commands run through `sudo` (`sudo -v` first; sudo asks for the
password on the terminal, and connectome-kitchen neither sees nor keeps it). Without `sudo`, when sudo refuses, when the user
declines, on another system, or without a terminal, connectome-kitchen refuses with `E_HOST_PREREQ` and the receipt's
`install_commands`: the same steps as shell commands (`curl`, `sha256sum -c`, `sudo ...`) for an administrator. After
installing it checks again and continues the install. `connectome prerequisites --bun <x.y.z> --python
<x.y.z>:<cp3NN,...> [--node <x.y.z>] [--codex <x.y.z>]` runs the same check and offer for the root-owned copies only (the
release's `install-prerequisites.sh` uses it as root; `--node` checks `/usr/local/bin/node` for connectors that run on
Node). `kitchen-bootstrap.sh` offers Bun itself with `install-bun.sh` (the same GitHub release zip and check), since
connectome-kitchen cannot run without it.

On macOS (Apple silicon) the same checks and offers put every tool under `/opt/connectome`, root-owned: Bun's
`bun-darwin-aarch64.zip` and a CPython 3.12 of `astral-sh/python-build-standalone` by their published SHA-256 lists, and
the Codex CLI as above. `--secrets-fd` takes a file there, not a pipe. A service needs `launch: stable`
([The service on macOS](#the-service-on-macos)).

## Install and update a friend's template

After installing the verified connectome-kitchen launcher and meeting the template's host prerequisites,
run this as the account that will own the agent:

```sh
connectome install --from example.org/team/my-template
# Later, review and apply changes from the same template source:
connectome update my-agent --plan-only
connectome update my-agent
```

**One folder per agent.** A new agent lives in `~/connectome/<name>`, or in `--dir`:

| In the folder | What it is | Slot |
|---|---|---|
| `agent.yaml` | its settings (the declaration) | |
| `memory/` | its Git resource, if the template has exactly one: the repository itself | `paths.resources.<key>` |
| `conversation/` | the Host's DATA_DIR | `paths.data_dir` |
| `secrets/keys/`, `secrets/sign-in/` | the secrets file; other state, with the private Codex login | `paths.secrets_file`, `paths.state` |
| `system/program/`, `system/downloads/` | its own copy of the program; the read-only input store | `paths.base`, `inputs.dir` |

Outside it are only what the account's agents share (the store and the runtimes under `/opt/connectome` or
`/usr/local`, the `kitchen` command) and the service's entry (`paths.unit_dir`). `connectome delete` deletes the agent
with all of it ([below](#deleting-an-agent-and-uninstalling)). An agent installed before this layout keeps its own places, and `update` moves nothing: the ownership
records name each directory by its path, and connectome-kitchen never adopts a moved one. The one-line installer
makes a link to its folder in `~/connectome`, so that its name works.

Install resolves the source like [new](#starting-from-a-template). Compare the
displayed commit and SHA-256 of `template.yaml` with the author's published
values before answering `y`. Even with an explicit commit, use only a source
you trust: `plan` can run its pinned plugin. The installer writes nothing
before your answers are accepted: if you decline or cancel, it has not
written `agent.yaml` (or created its folder), fetched pinned inputs, run
template code or written a secrets file. `--dir` is the agent's folder
(default: `~/connectome/<name>`, once the name is answered); a declaration
that you wrote keeps the paths in it. connectome-kitchen will not replace an existing `agent.yaml`
on the `--from` form.

**A new install never takes over a deployed agent.** The `--from` form (and
a resumed starter that is still byte-for-byte what an interrupted install
wrote) declares a new agent. If its answers resolve to an agent root whose
`current` is present, the agent is already deployed, whether it is running
or stopped. Install then stops at `answers` with `E_STATE_EXISTS`. The
message names that root. Install has published no declaration or secrets
file, created no `--dir` and run no step: it does not fetch, prepare or
start, so it does not restart a running agent or start a stopped one. The
receipt has no resume hint. connectome-kitchen does not record where that agent's
declaration lives. Use the `agent.yaml` it was installed with for its
supported lifecycle: `connectome update --decl …` (or `start`, `readback` or
`chat` with that `--decl`). To install a separate agent, answer with
another agent name, or another `paths.base` where the starter prompts for
it; the root is derived from them. The same refusal covers a name whose service
file is already in `paths.unit_dir`, wherever that agent's root is: two agents
of one account cannot share a name. A root that was only prepared and never
started has no `current` and is installed as new. A declaration you answered
or edited (including one that `install` itself completed) is not a starter.
`install --decl` resumes it onto its deployed root as before, within the
usual checks of that root's template and route.

Answer the ordinary questions in the terminal. For choices, use the up/down
arrows and Return, or enter the option number; Return alone accepts a
displayed default. Enter credentials **only** at
the prompts marked `(hidden)`. The names come from `agent.secrets` and the
terminal will not echo the value. Install needs both stdin and stderr to
be terminals for questions; stdout can be redirected to a receipt file.
Terminal sessions show framed steps, a busy marker during work and an
outcome for each deployment step. Non-terminal output and `NO_COLOR`
use plain text; a `NO_COLOR` terminal can still answer the questions.
It publishes the answers and the private secrets file, then runs
`fetch → plan → prepare → verify → start`. It stops at the first refusal;
the receipt names `failed_step` and includes completed operation results
under `steps`.

**Resume.** Ctrl+C, EOF at a question or declining trust leaves no
starter and no partially entered secrets file: run the same `--from`
command again. Answers still in the interview have not been committed.
Once the answers are accepted, install writes the pinned starter;
if it stops before publishing the answers (for example, while it asks for
secrets), the starter remains and the receipt's resume hint uses it. A later refusal normally leaves the
completed declaration and private file. Fix the reason in the receipt
and run its `connectome install --decl /absolute/path/to/agent.yaml` hint.
Resume uses the same commit and checks its digest again, not the source's
current HEAD. If resume changes a YAML declaration, connectome-kitchen warns on stderr
before rewriting it as JSON; comments are not kept. Skipping an optional
question keeps an existing value even if it fails that prompt's validation;
connectome-kitchen reports the prompt key and still checks the declaration itself.
A valid existing secrets file is reused without asking for
or replacing its contents. Where the answers changed which names are declared (a connector turned on or off, another
way to the model), the values that are still declared stay, only the missing ones are asked for, and one that is no
longer declared is deleted from the file and named on the screen. Once the new build runs, `install` also deletes the secret files of earlier builds, those that
the engine's record proves to be its own; a way back to one of them (`update --to`) makes them again from the secrets file. An empty file is a descriptor placeholder: supply the descriptor again, or
answer the questions, and the values are kept in the file from then on. A value that is missing only because an
earlier change was cut off before its build is taken from the build that runs (from an empty file only after a yes, since
that may be of an agent whose keys come by `--secrets-fd`). To give a connector another key, turn it off, let the installation finish, and turn it on. If a process was killed during publication,
a private `.kitchen-secrets-*` or `.kitchen-declaration-*` staging directory may remain **inside** the
secrets directory. Once you know no install is still using it, remove the
exact stale directory privately; it may contain values.

**Without a terminal.** Use an answers file containing a flat YAML or JSON
mapping from prompt keys to non-secret **strings**, and take responsibility
for the trust decision with `--yes`. Prefer an explicitly reviewed commit
when skipping confirmation. Without `--commit`, connectome-kitchen prints a trust-on-first-use
warning and includes it in the receipt. If the terminal cannot be opened for
input (for example, after `su`), log in as the agent account or use the
unattended options. For the example block below, a YAML file might be:

```yaml
name: my-agent
agent.model: small
```

```sh
connectome install --from example.org/team/my-template --commit "$reviewed_commit" \
  --dir "$HOME/my-agent" --answers ./answers.yaml --yes \
  --secrets-fd 5 5<"$HOME/private/provider-values.json"
```

Every required answer must be supplied explicitly in this mode, even if
the template offers a default. An omitted optional question uses its
default (or keeps the current accepted value on resume), and a box, which is
something the agent may use, the default of its parameter: nobody saw it
ticked. Unknown keys refuse. Supply the same required answers again when resuming with
`--answers`. If a terminal cannot be reopened, `--yes` can also resume
without an answers file when the edited declaration already satisfies the
required questions and no hidden entry is needed. The descriptor uses the
[existing secret JSON format](#secrets-and-live-mode)
and is passed only to start; install writes `{}` as the operator file in
this mode. Omit the descriptor when no secrets are declared or when
reusing a valid populated operator file. A descriptor must not be a
terminal and must be supplied again on retry.

### The questions: back, and the list of all answers

For an agent whose Host looks after itself (`pins.host` an npm or a packed Host), and on Windows, nothing of the agent is made or changed until every
question is answered (`src/kitchen/way-back.ts`):

- **Back.** Shift+Tab goes to the question before, from every kind of question; in a list the left arrow does too, and where a console gives no
  Shift+Tab, Tab. What was answered stays and is offered again. Where a changed answer makes a later one invalid, or brings up another question, only
  that is asked. What was done meanwhile, as an installed prerequisite, is not gone back behind.
- **The way to the model first** (`src/kitchen/way-in.ts`). Its key, its token or the sign-in to ChatGPT comes right after the model. An agent that
  has a key keeps it with Enter alone. What is given stays in memory: a sign-in made once serves through every step back, and it is written down only
  when the agent is wanted.
- **The menu of what the agent may use** counts as one question. What was changed in it stays when somebody goes back from it, and a box that an
  earlier question is about follows a new answer there.
- **The list.** At the end all answers are in one list, keys as `set`; picking a line opens that question.

Without a terminal (`--answers`, `--secrets-fd`) nothing of this changes.

### A Gate: one server for the models of both makers

Two routes of a template can lead to one server of the person's own, the *Gate*: `openai-codex` with `CODEX_GATE_TOKEN` and `CODEX_BASE_URL`, and
`anthropic` with `CLAUDE_GATE_TOKEN` and `CLAUDE_GATE_URL`. The installer offers them as one way, and the model says which is used.

| Models | The agent asks | The server has to speak |
|---|---|---|
| Claude | `<address>/v1/messages`, the token as `x-api-key` | Anthropic's Messages API |
| GPT | `<address>/responses`, the token as `Bearer` | OpenAI's Responses API, streaming; Chat Completions alone is not enough |

The address is asked first and tried without a token. One that answers 404 or a web page there, that redirects, or that is Anthropic's or OpenAI's own is
refused; where nothing answers, the person decides. The Host refuses to start with a token and no address, and follows no redirect of a Gate. The
address is not secret: it is shown, and no credential may be part of it.

### Writing an install block

Add this optional block to the **template**'s `template.yaml`, not to an
instance or standalone declaration. Questions run in mapping order:

```yaml
install:
  prompts:
    name:
      label: Agent name
      help: Use a short lowercase name for the user unit.
      default: my-agent
      required: true
      validation: {pattern: '^[a-z][a-z0-9-]{0,30}$'}
    agent.model:
      label: Model
      default: small
      choices: [small, large]
      validation: {minLength: 3, maxLength: 12}
      required: true
```

- Each key targets one existing instance slot: `name`, `agent.model`,
  `git.name`, `git.email`, `home`, `inputs.dir`, `paths.base`,
  `paths.unit_dir`, `paths.secrets_file`, `paths.data_dir`, `paths.state`,
  a `settings.<parameter>` declared in the template, or a known `tools.<key>`.
  Tool paths are explicitly entered by the operator, never author defaults,
  choices or enums. `user` stays the effective account; `paths.root` derives
  from the base and name. Pins, plugins, secrets, frozen agreements and
  arbitrary declaration keys are not prompt targets.
- `label` is required; `help` is optional. Both are single-line terminal
  text. `required` defaults to false. `default` and `choices` values are
  literal strings, not substitutions, commands or templates. Only a `git.name` or `git.email` default may hold `{title}`
  (what the person calls the agent) and `{name}` (its folder and service), as in `{title} agent` and
  `{name}@agent.noreply`; a title that does not fit there, as one in another alphabet, gives way to the name. If there is
  no declared question, install still asks for a missing model (if there
  is no template model) and missing Git identity for Git-backed state.
- `validation` can add `enum` (an allowed list of strings), `minLength`
  and/or `maxLength` (1–4096 UTF-16 code units), and `pattern`. The pattern
  matches the whole string and supports simple ASCII atoms (including
  `.` and character classes), optional `^`/`$` anchors, and at most one
  variable repetition (`?`, `*`, `+`, `{n,m}`, `{n,}`); fixed repeats such
  as `{2}` are also allowed. `min` and `max` bound the setting of an `integer` parameter. Groups, alternation, lookarounds and backreferences
  are not supported. Defaults and choices must satisfy the target type
  and added constraints. The block is closed; at most 64 prompts and 32
  strings in each choices/enum list are allowed.
- A prompt for a parameter of kind `title` asks for the agent's own name in any script; when the template also asks for
  `name`, install derives that folder and service name from it (`Мій Mac` becomes `mii-mac`) instead of asking twice.
- Paths must still pass the [closed schema and path layout](#closed-standalone-schema)
  against the chosen home, and filesystem ancestors must be safe. Changing
  name or home recomputes unchanged generated starter paths; explicitly
  chosen paths are not automatically moved. For portable templates, prefer
  connectome-kitchen's layout defaults unless the operator needs to choose a path.
- `launch` (optional) is a default for the instance `install` creates. `tui`:
  see [Standalone terminal](#standalone-terminal). `stable`: only for a
  [prebuilt Host release](prebuilt-host.md). Install writes `launch: stable`
  into the starter it creates. Every route's plugin must have the
  `host_admission` capability. A template with a Cook (Git) Host refuses this
  value.
- Declare credential **names** in the existing `agent.secrets` list.
  Never include credential values in the template, prompt metadata or
  answers file. There is no install-specific secret schema. The prompt
  block is interview metadata, not a new engine field or a requirement
  for manually running the individual operations.

## Starting from a template

`connectome new my-agent --from example.org/team/my-template` fetches the chosen commit into a private bare Git
scratch and reads and validates only its `template.yaml`. The source is a lowercase DNS host and path with
no scheme, user or port, or a canonical absolute path to a trusted local repository owned by this account.
With no `--commit`, connectome-kitchen resolves `HEAD`: this is **trust on first use**. Compare the commit and
`template.yaml` SHA-256 in the receipt (also shown with `--human`) with the author's published values
**before** running `fetch` or `plan`; `plan` runs the pinned template plugin. An explicit commit avoids
following `HEAD`, but does not by itself tell you who authored it.

Run `new` in a real directory owned by your account. It writes only `agent.yaml` there (or the file named by
`--out`, whose parent must already exist). Existing entries, including links, are left alone (`E_DECL_EXISTS`).
It makes no store, deployment root or numbered receipt and runs no template plugin. The starter inherits all
template pins without copying them, except that it freezes tracking CLI pins of the chosen binding. Edit the name, account/home paths as needed, `agent.model` if overriding
the default, and `paths.secrets_file`. Git-backed state adds a Git identity block with an invalid email
placeholder; replace it before `fetch` or `plan`. Then fetch and plan using the edited declaration.

## Declarations and offline templates

Use `schema: connectome.kitchen-agent/v1` in UTF-8 JSON or the strict YAML subset in **each** file.
A leading byte order mark (BOM) is refused in both the caller declaration and the template. No anchors,
aliases, tags, block scalars, duplicate keys, ambiguous scalars or credential-shaped strings.
The standalone form combines the instance and template fields below, without `extends`.
An instance has `extends: {source, commit, sha256}`: a host/path (no scheme), canonical absolute local path or
`bundle:<channel>` (only for [prebuilt Host releases](prebuilt-host.md); moving an agent from a Git source
to a `bundle:` source is not supported, including through low-level `fetch`/`prepare`/`start` on a hand-edited
`extends`, which do not guard it: see [No Git rc.1 migration](prebuilt-host.md#install-a-then-update-to-b)),
an exact Git object ID (40 or 64 lowercase hex digits), and the lowercase SHA-256 of the **bytes** of `template.yaml`.

- Run `fetch` to populate the store. You can also stage verified objects manually for offline use: the manifest
  belongs at `<inputs.dir>/objects/<extends.sha256>/template.yaml` (0400 or 0500, at most 1 MiB). Place the
  template's recipe, optional seed, plugin and other pinned inputs in the same store by their own digests.
  For an offline operation, a missing manifest is `E_INPUT_MISSING` at `extends`; a wrong digest or unsafe
  object is `E_INPUT_DIGEST`. `new`, `install`, `fetch` and `update` are the operations that contact a template source.
- connectome-kitchen validates both documents before merging: strict syntax, credential scan and a closed schema for
  each layer. Templates declare the available routes and own the recipe, stack pins and state
  seeds. Instances own identity, paths, tools, input-store location, Git identity, settings,
  frozen agreements and frozen CLI pins. `agent.model` selects a declared route;
  `agent.binding` records the chosen route and can disambiguate an overlapping match.
  Neither field lets an instance inject a provider or plugin. Settings select declared
  parameters without changing their defaults. Templates cannot extend other templates.
  The result goes through the same closed validator as a standalone declaration.
- Receipts report `template: {source, commit, sha256, bytes_verified, commit_observed}` when a template
  reference is checked. The digest verifies the bytes; `commit_observed: "fetch receipt <n>"` names an
  observation of the exact source, commit and digest. `"not observed"` means there is no usable local observation
  for that reference. It is not a refusal. Offline operations report the record; they do not recheck Git.
  A standalone release reports `template: null`.

### Declared model bindings

A template can offer several provider routes. For example, replace the `agent` section of
a template with this fragment (keep the shared `pins` and other template resources):

```yaml
agent:
  model: example-sonnet
  recipe: {input: recipe.json, sha256: "<64-hex digest>"}
  model_bindings:
    messages:
      provider: anthropic
      models: [example-sonnet, "example-opus-*"]
      secrets: [ANTHROPIC_API_KEY]
      params: {thinking: {type: enabled, budgetTokens: 1024}}
    subscription:
      provider: openai-codex
      models: [example-codex]
      secrets: []
      agent_clis: {codex: {source: system}}
    responses:
      provider: openai-responses
      models: [example-responses]
      secrets: [OPENAI_API_KEY]
      params: {reasoning: {effort: medium}}
      switch_from: [messages]
```

The model IDs and recipe parameters here are illustrative; use exact IDs and fields
your pinned Host supports.

- Binding IDs are lowercase words matching `^[a-z][a-z0-9-]{0,31}$`. Each entry
  declares a provider, a nonempty list of models and an explicit list of credential
  slot names (possibly empty). Each matcher is either a **case-sensitive literal ID** or
  a **literal nonempty prefix followed by one final `*`**. The star matches zero or
  more characters within a valid model ID. There is no regex, substring or provider
  inference; exact and prefix matches have equal priority. Multiple matching entries
  require a choice in a TUI or `E_DECL` with the options. No match is `E_DECL` listing
  the providers and matchers.
- `install` first offers exact model IDs and, when there is a prefix, an option to
  enter a model ID. It then uses only the selected route's credential slots and login
  method. With `--answers`, use keys `agent.model` and (only if needed) `agent.binding`.
  `new` offers the same choices on a TTY or takes `--model <id>`; without input it can
  use a uniquely matched template default. It writes the model and binding to the
  instance but does not collect credentials. An author-supplied `install.prompts.agent.model`
  is for legacy templates only; the table supplies the explicit template's prompt.
- A binding can set `params` (shallow replacements of fields on the recipe's `agent`
  object, never its provider or model), optionally use a different `recipe` pin, and
  append recipe pointer `bindings`. Keep provider-specific options out of a common
  recipe unless all routes need them. Each binding may declare its own
  `profile: {id, version}`, pinned `plugin` (including check and readback capabilities),
  and `agent_clis.codex` (only for a local `openai-codex` subscription). In an explicit
  table these last three fields belong to the entries, not the template top level.
  An entry with no plugin does not fall back to another route's plugin.
- A single-provider template without the table still works: the old route is the implicit
  `legacy` binding, with the historical unrestricted model slot and unchanged file paths.
  The explicit legacy `agent.auth: api-key` choice maps to `legacy-api-key` and
  adds `OPENAI_API_KEY` to the template's own credential slots while skipping Codex
  login and CLI provisioning. Without a table even `openai-codex` accepts any valid
  model ID: connectome-kitchen does not infer the provider or validate provider support from
  the model string. New tables declare an `openai-responses` binding instead of using `agent.auth`.
- The selected binding is stored in the resolved declaration, release policy, build
  lock (`agent_binding`) and receipts. Other bindings' inputs, plugins and credential
  slots are not activated. For an explicit binding `id`, the effective secrets file
  is `<paths.secrets_file>.binding-<id>`; a local Codex login has a separate
  `<paths.state>/codex-home-<id>`. A [binding adopted from a legacy deployment](#updating-a-running-agent)
  keeps its legacy paths. State and DATA_DIR are not scoped by binding.
  Existing standalone and legacy releases without a binding record can still be read.

### Closed standalone schema

A key marked `?` is optional. Map keys in angle brackets are user-defined, not literal keys. No additional
keys are accepted. The resolved form after merging an instance and template must satisfy this same schema.

| Key | Value |
| --- | --- |
| `schema` | Literal `connectome.kitchen-agent/v1` |
| `name`, `user`, `home` | Agent name `^[a-z][a-z0-9-]{0,30}$`; account name `^[a-z_][a-z0-9_-]{0,31}$`; the effective account's home or a private subtree of it |
| `paths` | `{base, root, unit_dir, secrets_file, data_dir?, state?, resources?}`; `root` must be exactly `base/<name>`. Defaults: `data_dir = <home>/.local/state/connectome/<name>`, `state = <home>/.local/share/connectome-state/<name>`. `resources` places single state resources, `{<key>: <absolute path>}`, instead of `<state>/<key>`; each key must be a state resource of the template, and no two paths may contain one another |
| `tools?` | `{systemctl?, loginctl?, git?, sudo?, bun?, env?, codex?}`; Codex and Bun have separate lookup rules. Other tools default to `/usr/bin/<key>`. Use maintained system executables, not shell command strings |
| `inputs` | `{dir}`: absolute store directory |
| `git?` | `{name, email}`: plain Git identity, required if any resource is `git`. Otherwise it is unused |
| `settings?`, `agreed?` | Map from declared parameter to value, and from declared state key to a SHA-256 digest, respectively |
| `launch?` | Instance only: `stable` opts this agent in to [the stable launcher](#the-stable-launcher-launch-stable). Absent (the default): the build-bound unit and its local check, unchanged (its rollback stop is proven first: [A first start that failed](#operations)). `install` writes `stable` into its own starter for a prebuilt release whose template sets `install.launch: stable` ([prebuilt-host.md](prebuilt-host.md)) |
| `build?` | `{network?}`: for prebuilt Host only `none` (default); for Cook, `public` (default) or `none` (isolation policy, not a guarantee of an offline install) |
| `profile?` | `{id, version}`: one profile, ID is a word and version a positive safe integer |
| `parameters?` | `{<name>: {kind, default?, connector?, module?, needs?, from?}}`; name matches `^[a-z][a-z0-9_]{0,31}$`, kind is `word`, `text`, `title` (a name in any script), `sha256`, `integer`, `port` (1024 to 65535), `optional_id`, `toggle` or `tools` (single tools that are off); default, when supplied, follows that kind. `connector`, `module`, `needs` and `from`: [Template settings](#template-settings) |
| `module_secrets?` | Template and standalone: `{webui: {username, password}}`, where `password` is the **name** of the secret that Kitchen makes; see [The agent's Web UI](#the-agents-web-ui) |
| `pins.node` | `{version, sha256}`: `24.14.0` and digest of the Node **executable**; or the system form `{min_version}`: the Node running connectome-kitchen must be that version or newer (a Cook build also needs a Node its archive reader is verified on, 24.14.0) |
| `pins.bun` | `{version, input, sha256, url?}`; or the system form `{min_version}`: the machine's Bun, `tools.bun` (by default the first `bun` on PATH, else `/usr/local/bin/bun`, one beside Node, or `~/.bun/bin/bun`), at that version or newer. A prebuilt build copies it and records its digest; Cook runs it in place |
| `pins.python?` | System form only: `{min_version, tags}`, the machine's CPython for shared packages with `python/venv.json` (`tools.python`, by default the first `python3.M` for each tag, then `python3`, on PATH); required with any `state.<key>.init`. See [State init](#state-init-a-fresh-bundle_uid-from-okfy) |
| `pins.cook` | Cook only: `{commit, input, sha256, url?}` |
| `pins.host` | [Prebuilt](prebuilt-host.md) `{commit, input, sha256, tree_sha256}`; a Host that looks after itself `{version, …}`, also as a build of the template's own (`packed: true`), see [npm-host.md](npm-host.md); otherwise Cook takes either the source bundle form `{commit, input, sha256, url?}`, or the Git form `{git, commit, tree}` (never both; see [Host from Git](#host-from-git-pinshostgit)) |
| `pins.packages` | Cook only: `{<key>: {name, version, input, sha256, commit?, url?}}`; distinct npm package names; required entry `agent-framework` names @animalabs/agent-framework; omitting `commit` pins the archive as an artifact, not as verified source provenance |
| `agent_clis?` | An optional `codex` policy for a local Codex subscription; see [Agent CLIs](#agent-clis-and-codex-login). A standalone declaration uses exact pins. |
| `agent` | `{provider, model, recipe, secrets?, bindings?, params?, binding?, auth?, legacy_storage?}`; resolved `auth: api-key` records the explicit Codex-template alternative; provider/model are words, recipe is `{input, sha256, url?}`, secrets is a list of distinct logical names, bindings is a list of `{at, value}` |
| `state?` | `{<key>: {kind: git, seed, frozen?}}` or `{<key>: {kind: empty, frozen?}}`, mixed kinds allowed. Seed is `{input, sha256, commit, url?}`. A resource lives at `<paths.state>/<key>` |
| `externals?` | `{<server>: {command, script?, sha256, commit, data?, package?}}`; absolute command/script paths, digest of the script (or command if no script). `data` names a declared state resource and is required without `script`. |
| `connector_secrets?` | `{<server>: {files: [{secret, env}, ...]}}` for a declared external, or `{<server>: {token}}` for a websocket server of the recipe; names only. See [Connector secrets](#connector-secrets) |
| `plugin?` | `{input, sha256, url?, config?, capabilities, readback?, milestone?}`; see [Pinned plugins](#pinned-plugins) |

- All declaration paths are canonical absolute paths (characters `[A-Za-z0-9_./@+-]`, no trailing slash,
  dot components or redundant separators). `base`, `unit_dir`, `data_dir`, `state`, `inputs.dir` and
  the secrets-file directory must be strictly inside `home` and pairwise disjoint. The root and state
  resources are direct children of their respective parents.
- A word matches `^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`. Runtime/package versions are exact
  `x.y.z` versions (no leading zeroes, tags or ranges); commits are 40 lowercase hex, not all zero;
  SHA-256 digests are 64 lowercase hex, not prefixed.
- An `input` is a relative path of 1–8 slash-separated components matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` each, at most 512 bytes. No empty, dot, dot-dot or `.git`
  components. A pin's optional `url` is an HTTPS URL with lowercase DNS host and nonempty path,
  no port, user, query, fragment or IP literal. An HTTPS template `source` has no scheme and a
  stricter path of 1–8 components of 1–100 characters, using the same component character set.
- State keys match `^[a-z][a-z0-9-]{0,31}$`. Reserved: `data_dir`, `kitchen`, `builds`, `state`,
  `current`, `inputs`, `tmp`, `codex-home` and the prefix `codex-home-`. A frozen entry is a relative path or a prefix ending in `/`.
  At most 64; no duplicates or overlaps. Origin markers and Git internals are not frozen state.
- An instance must supply `extends`, `name`, `user`, `home`, `paths` and `inputs`. A template must
  supply `pins`, `agent.recipe` and either `agent.model_bindings` or legacy `agent.provider`; either layer can omit `agent.model`
  but the combined declaration must supply one. `pins.host_packages`, `pins.okfy`, `agent.mode`,
  `memory` and `plugin.builtin` are not accepted.

### Hand-written standalone declaration

This example is complete for a plain mock agent with no state seed, dependencies beyond its framework pin,
or secrets. The paths, commits and digests are illustrative, **not** downloadable artifacts: replace them with
your account and the exact pins for your own runtime stack before using it. Supply the pinned files through
the [store](#read-only-input-store) or stage them and run `fetch`.

```yaml
# Standalone declaration (hand-written)
schema: connectome.kitchen-agent/v1
name: desk-agent
user: alex
home: /var/lib/desk-agent
paths:
  base: /var/lib/desk-agent/.local/share/connectome
  root: /var/lib/desk-agent/.local/share/connectome/desk-agent
  unit_dir: /var/lib/desk-agent/.config/systemd/user
  secrets_file: /var/lib/desk-agent/.config/connectome-secrets/desk-agent.json
inputs:
  dir: /var/lib/desk-agent/kitchen-inputs
build:
  network: public
pins:
  node: {version: 24.14.0, sha256: "1111111111111111111111111111111111111111111111111111111111111111"}
  bun: {version: 1.4.4, input: bun, sha256: "2222222222222222222222222222222222222222222222222222222222222222"}
  cook:
    commit: "3333333333333333333333333333333333333333"
    input: cook.bundle
    sha256: "3333333333333333333333333333333333333333333333333333333333333333"
  host:
    commit: "4444444444444444444444444444444444444444"
    input: host.bundle
    sha256: "4444444444444444444444444444444444444444444444444444444444444444"
  packages:
    agent-framework:
      name: "@animalabs/agent-framework"
      version: 0.34.0
      commit: "5555555555555555555555555555555555555555"
      input: agent-framework.tgz
      sha256: "5555555555555555555555555555555555555555555555555555555555555555"
agent:
  provider: mock
  model: mock
  recipe: {input: recipe.json, sha256: "6666666666666666666666666666666666666666666666666666666666666666"}
```

For this route, use a plain Host recipe with `agent.provider` and `agent.model` absent or null;
`mock` declares no secrets and makes no model call. When you add Git-backed state, an external,
and the shipped plugin, also supply their respective bytes and recipe bindings.

Here is the state/plugin part of a standalone bundle-memory declaration (replace the illustrative values):

```yaml
state:
  pack:
    kind: git
    seed: {input: bundles/seed.bundle, commit: <40-hex>, sha256: <64-hex>}
    frozen: [protocols/]
  spare: {kind: empty}
git: {name: Example Agent, email: agent@example.invalid}
externals:
  memory: {data: pack, command: /opt/okfy/venv/bin/okfy-mcp, sha256: <64-hex>, commit: <40-hex>}
plugin:
  input: bundle-memory.mjs
  sha256: <64-hex>
  capabilities: [check, state]
  readback: [pack, data_dir]
```

Use `dist/plugins/bundle-memory.mjs` from `npm run build`. Place its bytes at
`${inputs.dir}/objects/<sha256>/bundle-memory.mjs` and pin that digest. The plugin selects the Git pack
from `externals.memory.data` (`config.pack` names the matching copied resource if its key is not `pack`).
It checks the recipe's `extensions["bundle-memory"].config.dnaSha256`, unless the recipe has `gitPublication: true`
(the Host then takes the DNA from the commits and needs no pin), and requires
`bundlePath` to match the positional pack argument in `["serve", <pack path>]`.
Keep `mcpServers.memory.source: {external: true}` and use a root-maintained executable that implements
legacy stdio. Host's bundle-memory tool isolation requires this exact invocation, not an interpreter with a script arg.
The generic launcher check reports **launcher verified, external server commit expected but not verified**
when the launcher hash matches; the template author must supply a pinned OKFy runtime (see [Known limits](#known-limits-in-010)).
`plugin: {builtin: ...}` is no longer accepted; deploy with a pinned plugin.
A plain agent may omit `state`, `git`, `externals`, and `plugin`; it does not use a bundle-memory recipe.

### Effective recipe and externals

The pinned recipe is strict JSON: no duplicate keys, no `__proto__`, `constructor` or `prototype` key, and no
`NaN` or infinities. Unlike the declaration and connectome-kitchen's own records, which accept integers only, a recipe may hold
any finite number, with a fraction or an exponent (`0.7`, `1.25`, `1e-3`). A literal that overflows (`1e400`) is
refused, and so is any number whose value is an integer beyond ±(2^53−1) (9007199254740991), however it is spelled:
`9007199254740993`, `9007199254740993.0`, `1e20` and `1e21` are all `E_RECIPE`; quote such a value or use a smaller
one. The pin is the digest of your original bytes. The effective recipe connectome-kitchen publishes is written from the parsed
value, so the spelling is normalized: `1.250` becomes `1.25`, `1e-3` becomes `0.001`, an integral value written with a
fraction or an exponent (`1.0`, `2e3`, `1e15`) becomes the integer (`1`, `2000`, `1000000000000000`), and `-0`
becomes `0`. Every other value is kept exactly, so the effective recipe reads back with the values you wrote.
Leave `agent.provider` and `agent.model` absent or `null`: kitchen fills both
from the declaration. In `agent.bindings`, each other `{at, value}` sets one existing JSON `null` slot at the
JSON pointer `at` (including array indices). A missing, non-null, or duplicate slot is `E_RECIPE`. Sources are
`name`, `agent.provider`, `agent.model`, `paths.data_dir`, a declared `state.<key>` (its path),
`externals.<name>.command`, `externals.<name>.script`, or `parameters.<name>`.
For example, `{at: /extensions/bundle-memory/config/bundlePath, value: state.pack}` can bind the pack.
Each declared parameter needs a setting in `settings` or a default, of kind `word`, `text` (up to 1024 printable
ASCII characters), or `sha256` (64 lowercase hex). Settings take precedence. Neither parameters nor the effective
recipe may hold credentials; interpolation placeholders and credential-named environment bindings are refused.
The one exception is a reference declared in [`connector_secrets`](#connector-secrets), and only with its exact
`${NAME}` value.

Each named external server has an exact `source: {external: true}` block in the recipe, its pinned `command`,
and no `url`. The recipe's `mcpServers` are exactly the declared externals plus the websocket servers that
`connector_secrets` gives a token. Both forms require root ownership and no group/other write permission on the launcher and
its resolved ancestry:

- With `script`, the pinned non-executable script must be `args[0]`, and `sha256` pins that file.
  An optional `data` resource must appear once, as a plain positional argument to a supported interpreter.
- Without `script`, `sha256` pins the regular executable itself. The only supported argv is
  `["serve", <absolute path to declared data>]` over legacy stdio, with no recipe environment overrides.
  The engine binds that invocation and executable digest to the private 0700 state directory.
  The standalone Cook adapter identity (`/4`) removes Cook's build-only `sourceMeta` from that
  server's installed recipe entry after checking the recorded output and invocation. The input
  recipe is not changed. The engine and local start guard recheck the installed invocation;
  requests without a standalone launcher retain their existing adapter identity (`/3`).

Checks are `host.external.<name>`, `external.<name>.launcher` for the digest, and
`external.<name>.engine` for the engine path rules. A receipt's `externals.<name>` reports
`command`, `script` (only for interpreter/script declarations), `commit`, `launcher_verified`,
`commit_verified: false` and the corresponding wording:
**launcher verified, external server commit expected but not verified**.

### Atomic publication

connectome-kitchen uses Bun for the two Linux `renameat2` flags that Node 24 cannot pass.
A publish uses `RENAME_NOREPLACE`. A declaration edit uses `RENAME_EXCHANGE`,
checks the displaced inode, metadata and contents and swaps back on a conflict.
If the exchange cannot be confirmed, inspect the retained scratch directory.
There is no overwrite fallback.

For the initial installation, install Bun at `/usr/local/bin/bun` or beside the Node
executable of the user installation. An agent declaration can select another absolute
path with `tools.bun`. Older `tools.python3` paths are accepted but unused. The host
Bun must be available before fetching the template's pinned Cook runtime. A template with
`pins.python` also needs the machine's root-controlled CPython (`tools.python`, see State init).

### Shared external packages

Use an optional `externals.<name>.package` to share a public runtime between agents on one Linux machine.
One content digest selects one root-owned directory, even when the agents have different Linux UIDs.
Every account can read the entire directory. Keep state, seeds, home directories, login files and keys
outside it. Keep the existing private state argument and connector secret bindings for each agent.
Agents under one UID can read one another's files subject to that UID's permissions.

**Template authors** build a relocatable directory of public files. Include libraries and a launcher that
finds them relative to itself. For example, a Python launcher can use an absolute system interpreter
with isolated mode and add its sibling library directory to the import path. System interpreters and
system libraries outside the package remain separate host prerequisites. Review all files before packing.

```sh
bun dist/kitchen-store.mjs pack ./runtime ./runtime.gz
sha256sum ./runtime/bin/server
```

Use the printed `input`, `sha256` and `tree_sha256` in the package record. Use the second command's
digest on the launcher. Keep the recipe's command bound to `externals.memory.command` and its data
argument bound to `state.pack`. This example assumes a declared state resource named `pack`.

```yaml
externals:
  memory:
    command: /opt/connectome/store/sha256/<tree_sha256>/bin/server
    sha256: <launcher sha256>
    commit: <source commit>
    data: pack
    package:
      input: runtime.gz
      url: https://downloads.example.org/runtime.gz
      sha256: <archive sha256>
      tree_sha256: <tree_sha256>
```

With an interpreter and a script, place the non-executable `script` under the tree and pin its bytes.
The existing command and script rules apply. Two servers may share a package with the same pair of
digests. Use HTTPS for large archives to skip transferring them on subsequent installations. Without
`url`, the archive is a template Git blob or a staged input under the usual fetch rules. Fetching the
template repository itself can still transfer Git objects.

**Administrators** install the reviewed helper once from a trusted checkout. It requires Linux with
glibc and `renameat2`. The launcher runs the helper on the machine's trusted Bun (1.4.4 or newer) at
`/usr/local/bin/bun` or `/usr/bin/bun`, from `/`, with an empty environment and without `.env`, `bunfig.toml` or
package installs; it refuses a Bun whose file or any directory above it is not root-owned or is writable by group or
others. No Node is used. Keep the Bun, the launcher, the bundle and all their ancestors under root control. Build as a
normal user before installation.

```sh
npm run build
sudo install -D -o root -g root -m 0644 dist/kitchen-store.mjs /usr/local/libexec/kitchen-store.mjs
sudo install -D -o root -g root -m 0755 scripts/kitchen-store /usr/local/sbin/kitchen-store
```

**Operators** run connectome-kitchen as the agent account. On a miss, `connectome fetch --human` stages the verified
archives in the account's private inputs and prints one `admin_command` covering all missing trees.
`connectome install` pauses at `packages` with `E_HOST_PREREQ` and prints that command and a resume command.
Even `--yes` leaves package installation to the administrator. Check the pins against the approved release
before running the command. The left side reads the archives as the agent. If the agent has no sudo
rights, an administrator can run the left side with `sudo -u <agent>` and the right side as root.
Afterwards resume with the printed `connectome install --decl ...` command, or continue with `plan` and
`prepare` for the individual operations.

The helper accepts only a byte stream and ordered `SIZE,ARCHIVE_SHA256,TREE_SHA256` arguments.
It checks each archive before decoding, recomputes the [runtime manifest](#state-init-a-fresh-bundle_uid-from-okfy)
from the staged files, then publishes each tree atomically without replacing anything. No package code
runs during installation. A successful prefix survives a failed batch. Rerun fetch to get the remaining
command. Different versions coexist. Removing an agent leaves the shared trees in place for other agents
and rollback. The original account retains its private fetch cache.

On a hit connectome-kitchen verifies the installed tree directly and skips staging its archive. Fetch reports
`shared_packages` with `verified` or `needs_install`. Plan, prepare, verify and the local launch check
validate the whole tree in addition to the launcher. Receipts report `tree_verified` separately from
`launcher_verified`. A changed tree fails verification and requires administrator attention.
The source commit remains an assertion by the template author.

The gzip stream starts with `connectome.kitchen-package/v1\n`. Each entry has one UTF-8 JSON line
`[relativePath,mode,size]` followed by exactly `size` raw bytes for a file. Directories have size -1
and precede their children. Packing normalizes directory and executable modes to 0755 and other files
to 0644. The format supports regular files and directories only. Links, special files, traversal,
startup hooks, duplicates and unknown modes are refused. Limits are 1 GiB compressed, 4 GiB of files,
250,000 entries including the root and 32 MiB of path names. Keep the output outside the source.

## Read-only input store

Populate `<inputs.dir>/objects/<sha256>/<basename of input>` out of band. Files must be regular, owned by the
account, single-linked and mode 0400 or 0500 (Bun must be 0500); object directories must be real directories of
the account; their ancestors cannot be group- or other-writable. Readers open files with `O_NOFOLLOW` and hash the descriptor before treating them as inputs.
`E_INPUT_MISSING` means an object is missing; `E_INPUT_DIGEST` means it has the wrong form or bytes.
Offline readers take no store lock and do not read `SHA256SUMS`, `staged/`, or name-addressed slice-1 files.
The engine still receives archive paths and rechecks the digests its request carries.

### Fetch

`connectome fetch --decl /absolute/agent.yaml` verifies and imports the pinned inputs. It does not prepare or run
a build, install host packages, or activate a unit. Create the parent of `inputs.dir` first; the store itself can
be absent. Store ancestors must be real directories of the account or root, not group/other-writable.

- For an instance, Git fetches the exact commit into a private bare repository, with no checkout or caller Git
  configuration. A local source is trusted operator configuration: use a real Git directory owned by the account,
  not group/other-writable. Otherwise Git uses HTTPS, without redirects or interactive credentials. If a shallow
  fetch of the commit fails, connectome-kitchen tries the advertised branches and tags and still requires the exact commit.
  It checks the manifest's digest before parsing it. Every pin with no `url` names a regular blob at its
  `input` path in that commit. Even with a complete cache, Git must supply the manifest and resolve those entries.
- An absent pin with a `url` uses HTTPS with the system trust store. Downloads follow at most five HTTPS
  redirects, without URL credentials; redirects may have a query. Fetch refuses inherited `NODE_OPTIONS`,
  `NODE_EXTRA_CA_CERTS`, or `NODE_USE_ENV_PROXY` at entry: these can affect Node before its environment is
  scrubbed. It does not use caller CA-file, proxy or Git configuration overrides.
- Downloads allow 15 seconds for DNS, TCP and TLS setup, then 120 seconds without socket activity while waiting
  for headers or body bytes. Git fetch, HEAD lookup and blob reads allow 120 seconds without stdout or stderr
  progress (including the initial wait). Neither has a total transfer deadline. During a streaming Git
  call, kitchen forwards SIGINT or SIGTERM to the whole Git process group, force-stops lingering helpers,
  removes its private Git scratch, and exits 130 or 143 without retrying Git.
- A standalone pin with no `url` can be copied from `<inputs.dir>/staged/<input>`. Hand-stage a regular file of
  the same account; connectome-kitchen never changes it. Move old name-addressed inputs here, keeping their declared
  relative paths. Missing pins with no source are reported together (`E_INPUT_MISSING`).
- Inputs are limited to 1 GiB, the template to 1 MiB, and the parsed recipe to 8 MiB. connectome-kitchen verifies the
  pinned digest on the opened descriptor and checks content for the declared role, even on cache hits.
  In particular, a pinned recipe must be strict JSON (finite numbers allowed, see
  [Effective recipe and externals](#effective-recipe-and-externals)) without credential-shaped content, credential bindings
  or interpolation. The effective-recipe checks run separately at `plan`. Git failures are `E_TEMPLATE`;
  download failures are `E_FETCH`; wrong bytes are `E_INPUT_DIGEST`; unsafe store layout, changed inodes and
  conflicting observation records are `E_INPUT_STORE`.
- The store is locked across checking, staging, publishing and final confirmation. A failed digest or role
  check publishes no object, index or observation—even on the last input. With an existing store, a failure
  or crash during publication can leave complete, verified objects and an old index; rerun `fetch` to
  regenerate it. The first use of a manually staged store creates any missing lock or staging metadata.
  With an absent store, one no-replace rename publishes the full store. Concurrent creators
  leave each other alone; the loser discards only its own files and retries on the published store.
- `SHA256SUMS` lists all stored objects, including pins of earlier releases. It is a derived index, not authority.
  Run `(cd /absolute/inputs && sha256sum -c SHA256SUMS)` for an independent check. Fetch never replaces
  existing objects; two versions of the same basename can coexist at different digests.
- The first successful observation writes an immutable 0400 record under `<root>/kitchen/observed/` with the
  source, commit, manifest digest, resolved blob IDs and numbered fetch receipt. If interrupted between recording
  the observation and finishing its receipt, the numbered receipt is an observation checkpoint, not a completed
  fetch. Re-fetching equal pins leaves the index and observation unchanged, reports `reobserved: true` for the
  template, and keeps only a new numbered receipt if there are no other changes.
- Fetch cleans stale scratch inside a published store's `.tmp/` under its lock. It never enters or removes a
  sibling named `.<store-basename>.kitchen-new-*`. Such paths are listed under `scratch_not_owned` and might
  belong to another writer, a crashed run, or the operator. After confirming no fetch is running and that a
  sibling is an abandoned fetch directory, the operator may remove it. Do not edit or replace the store and
  its ancestors while fetching; the inode checks detect accidental replacements, not a hostile writer of the
  same account.

### Host from Git (`pins.host.git`)

Instead of a Git bundle in the store, a template or standalone declaration may pin the Host as an exact commit of an
HTTPS Git repository:

```yaml
pins:
  host:
    git: https://git.example.com/example-org/connectome-host.git
    commit: 0123456789abcdef0123456789abcdef01234567
    tree: 89abcdef0123456789abcdef0123456789abcdef
```

- The form is closed: exactly `git`, `commit` and `tree`. `input`, `sha256` or `url` beside `git` is refused
  (`E_DECL`); the bundle form `{commit, input, sha256, url?}` is unchanged. `git` follows the rules of a pin's `url`: an
  HTTPS URL with a lowercase DNS host and a path, no port, user, query, fragment or IP literal. `file://`, a local path,
  `http`, `ssh` and scp-style sources are not accepted. `commit` and `tree` are full SHA-1 object ids
  (40 lowercase hex, not all zero): `tree` is the tree of `commit` (`git rev-parse <commit>^{tree}`). SHA-256
  repositories are not supported in this form: a 64-hex `commit` or `tree` is refused at declaration (`E_DECL`).
- The Host is then no object of `inputs.dir`: `inputs` receipts and `verify` have no store row for it.
  `connectome fetch` and `prepare` fetch exactly that commit and its history (`git fetch --no-tags <url> <commit>`, no
  depth; where the server refuses a want by id, its branches and tags, then the commit alone into a clean repository)
  into `<paths.base>/.kitchen/host-v2/<commit>.git`: a bare repository of the agent account with that commit and its
  whole history (never shallow), one branch `refs/heads/kitchen-host` at the commit, no other ref or tag, no remote,
  no hooks, no alternates, every file private with a single name. Cook needs the history: besides its `--depth=1`
  engine check, its host-dependency preflight fetches the commit from this repository with `git fetch --tags -- origin
  <commit>`, which Git refuses at a shallow root (the fetch exits 0 without `FETCH_HEAD`; Cook reports
  `E_HOST_DEPENDENCY_SOURCE`). Git runs as for templates: no caller or system configuration, no credential helper or prompt,
  no redirects, HTTPS only, objects checked on receipt (`transfer.fsckObjects`). The fetch is made in a scratch
  directory beside it (`.<commit prefix>.kitchen-new-*`) and published by a no-replace rename.
- After every fetch, and before every use, connectome-kitchen checks the repository: real directories and single-name regular
  files of this account that others cannot write (no symbolic link, hard link or alternates; parents real directories
  of the account or root), the commit is a commit, its tree is `pins.host.tree`, every object of that tree is present,
  the repository is not shallow and every object of the commit's history is present, and the branch is at the commit.
  A copy that fails (a shallow one too) is refused and **never repaired, replaced or removed**: remove it to fetch
  again. A fetch never publishes over anything: where a concurrent fetch published first, its copy is used after the
  same check (and refused if it fails it), and this fetch removes only its own scratch.
- The directory is versioned (`host-v2`). An earlier connectome-kitchen of this form fetched `--depth=1` into
  `<paths.base>/.kitchen/host/<commit>.git`; Cook cannot use such a shallow copy. This connectome-kitchen never reads, uses, moves
  or removes anything under `.kitchen/host/`: it fetches a complete copy into `host-v2` (`connectome fetch`, or `prepare`
  with `build.network: public`). Until then, offline `prepare` refuses with `E_OFFLINE` and `verify` reports
  `input.pins.host` red, both saying there is no fetched copy and, where the old copy is there, naming it as not used
  and left as it is. Remove the old directory yourself once nothing needs it.
- Cook gets that private repository as `cook.host_repo` and the commit as `--ch-ref`; it never gets the declared URL.
  The release identity binds commit and tree: the declaration (with `git`, `commit` and `tree`) is in the release
  policy, and the profile records `{commit, tree}` (the URL, like a bundle's `input` and `url`, is provenance only).
  The private path is part of the build request (`cook.host_repo`), as a bundle's input path is: a build prepared by
  an earlier connectome-kitchen of the Git form (from `.kitchen/host/`) has another request id and is not reused; `prepare` makes a
  new one. The bundle form's request is unchanged.
- `plan` fetches and checks nothing: its `host_git` says `commit_expected`, `tree_expected`, the path and
  `checked: false`. `prepare` and `connectome fetch` report `host_git` with `verified: true` only after the check above
  in that op, and `fetched` (whether this op fetched). `verify` (and `start`, which runs it) reports
  `input.pins.host` from a check of the copy that is there, without the network; a missing copy is red.
- Network: `connectome fetch` always may fetch the commit (it is the explicit network step). `prepare` fetches only with
  `build.network: public`; with `none` it uses only a copy already in the agent's store (from `connectome fetch` or an
  earlier prepare) and otherwise refuses with `E_OFFLINE`, before anything is written. `verify` and `start` never fetch.
- Refusals: `E_FETCH` (the source did not supply the commit or its whole history: missing, unreachable, refused, or
  a shallow source), `E_INPUT_DIGEST` (not a commit, the wrong tree, missing objects of the tree or the history),
  `E_INPUT_STORE` (an unsafe or linked repository or parent), `E_OFFLINE` (no copy in `host-v2` and no network for
  prepare). A refused fetch publishes nothing and removes the directories it
  made. Each Git fetch may take at most 10 minutes; there is no idle limit or signal forwarding as for template Git.
  A scratch left by a killed fetch is not removed; `uncertain_temporary_left` counts those beside it.
- Pinning a commit and tree proves which source Cook builds, not that the source is reviewed or safe. A private
  repository needing credentials is not supported (no credential helper runs); there is no SSH form.

### Terminal chat

For a service installation, `connectome chat` launches the native Connectome TUI
from the active release. It verifies the resident PID on the private IPC socket. A template with `install.chat: true` offers this after
starting the user service. The deployed Host must include `src/attach.ts`. Enter
`/detach` or press Ctrl+C to leave the service running. Reconnect with the
same command. The terminal shows recent session text and live streaming replies
and shares its session with enabled connectors. One terminal can attach
at a time. Use separate agents for separate trust boundaries.

When the agent's conversation is gone from its data directory, the Host does not
start and does not begin another one in its place. `connectome chat`, a `start` that
fails, and `readback` then say so first, with what is missing and what to put back.
Where nothing shows that the agent ever ran (its first start was refused, or a
start was tried again after the loss), the reason of the failure comes first and
the lost conversation is named as a possibility.

#### Standalone terminal

A template can default to an interactive Host with `install.launch: tui`.
For a new instance of another template, use `connectome install --tui --from <source>`.
Install records `launch: tui` in the instance and runs fetch, plan, prepare,
verify and the selected provider login. It offers to open chat when all
three streams are terminals. Decline to finish setup and chat later.

```sh
cd "$HOME/my-agent"
connectome chat
connectome remote
```

Both commands also accept `--decl /absolute/path/to/agent.yaml`. Chat
requires a terminal. It verifies the prepared build under the agent lock,
runs the plugin's Host admission check if declared, and runs Cook's
`run.sh` in the foreground without headless arguments. Each launch uses
the agent's DATA_DIR, declared secrets and private Codex home. If you use
a secret descriptor, supply it again with `connectome chat --secrets-fd <n>`.
Exit chat before another operation that takes this agent's lock.

This mode needs no user bus or linger and creates no running service or
`current` symlink. Use a fresh name and separate state. Service start,
deployed-release updates, service readback and service removal are not a
lifecycle for terminal profiles. Preparation still needs the pinned tools,
external packages and normal input and state checks.

`--tui` is therefore a separate foreground lifecycle, not a terminal on a
service. `connectome update` does not cover it: with no deployed release it stops
at `deployed` with `E_NOT_PREPARED`, changing nothing. connectome-kitchen offers no
locator or service for a terminal profile to make it updateable. For an agent
you want both to update and to chat with at a terminal, install the service
(without `--tui`; for a [prebuilt release](prebuilt-host.md), one whose
template sets `install.launch: stable`) and attach to it with `connectome chat
--decl /absolute/path/to/agent.yaml` ([Terminal chat](#terminal-chat)). A
template with `install.chat: true` offers that attachment at the end of an
interactive install. `connectome update` then moves the service, and the next
`connectome chat` attaches to the updated Host.

### Optional private Git backup

A template can set `install.remote` to a Git state key to offer setup at
the end of an interactive install. A TUI installation with just one Git
resource offers it automatically. For example, a template with a Git
resource named `pack` can include the following.

```yaml
install:
  launch: tui
  remote: pack
  prompts: {}
```

Create an empty **private** repository. At the prompt enter `owner/repo`
for GitHub over SSH, paste an SSH or HTTPS repository address without
credentials, or press Enter to skip. `connectome remote` offers the same
setup later. It checks state ownership, leaves any existing origin alone,
and asks separately before enabling automatic pushes. It cannot verify the repository's visibility.
The printed Git command sends the entire committed history, including
memory and authorship. Confirm the destination before running it. Use the
agent account's normal Git access. If you opt in, a systemd user timer
(on macOS a launchd agent, while the account is logged in)
pushes committed main to the approved address shortly after setup and every
five minutes thereafter, and with it each branch whose name starts with `memory-`:
there the Host keeps the memory of a conversation that went back to an earlier message.
No other branch is sent. `main` goes first and alone, so a server that refuses one of the others
still has it. A schedule made by an earlier release pushes main alone; the next
`prepare` or update gives it this push, to the same address, unless its file was changed by hand;
where launchd does not take the new one, the old one stays and it is tried again. This requires noninteractive Git credentials and a
trusted SSH host key for SSH. The timer never commits working files or
force-pushes. Run `connectome remote` again to remove the timer. A change to
the origin URL requires new approval. `connectome readback` says how the last push
ended (the check `backup.<state>`, red when it failed); the printed service
name with `systemctl --user status` says why.
The optional prompt is skipped with `--answers` or `--yes`.

### Template settings

Use a parameter of kind `integer` to bind a positive decimal setting to a
numeric recipe slot. Settings in agent.yaml are strings. A binding can
supply a `map` from setting values to scalar replacements. A model binding
can narrow prompt choices with this map. Use `value: paths.data_dir` with
`filename` for one file in the agent's data directory, or with `folder` for a
folder there, which `prepare` makes (mode 0700) when it is not there yet. An
update runs `prepare`, so an agent from before the binding gets it too, and
`connectome delete` deletes it with the rest of the conversation's directory.

A `toggle` (on or off) or `optional_id` (positive decimal ID or off)
parameter may name a declared external in `connector`. The latter offers
enablement before asking for the ID. An off value omits the server, its
ordinary connector entry, launcher bindings and secrets from the resolved
profile. Quote setting values such as "off" in YAML.

A `toggle` without a `connector` is a setting that is on or off. The installer
shows it as a box, as it does the connectors, under its own label. There are two
lists of boxes, in the order of their first prompts: a prompt with
`menu: connectors` is on the one of the connectors, every other on that of the
tools. One with `menu: memory` is about what the memory keeps: those have a list
of their own, asked right after the kind of memory and before the model. A kind
that lacks them (`without.prompts` of the variant) brings no such list. The value of `default` on the prompt is what a new agent is offered: `on`
shows the box ticked. The `default` of the parameter is what an agent has that
nobody asked: one from before the setting, also where it is stopped, and a new one
installed with `--answers`, for which the file ticks what it names. An
installation that was cut off before its answers were kept (they are written once
the keys are there) begins again as a new agent.

An update turns no box on by itself. It names what is new and off
(`new_choices` in the receipt), and the installer's questions, gone through
again, show all of them. Where a prompt has `askOnUpdate: true` and
`default: on`, and the parameter `default: off`, `update` asks an agent from
before it once at a terminal (`--interactive`), after the prompt's help, and
keeps the answer in `settings`. Without a terminal it asks nothing, leaves it
off and says so (`left_off` in the receipt). An update back to a template that
does not have a setting takes it out of `agent.yaml`.

#### Everything that an agent may use, in categories

With `install.tools` the installer shows one menu in place of the lists of boxes: categories, each with its boxes and with every single tool behind
a row "Advanced".

```yaml
parameters:
  files: {kind: toggle, default: "off"}
  tools_off: {kind: tools, default: none}
agent:
  bindings: [{at: /agent/withheldTools, value: parameters.tools_off}]
install:
  prompts:
    settings.files: {label: "Files: a folder of its own", default: "on"}
    settings.tools_off: {label: Single tools that stay off, default: none}
  tools:
    - title: Thinking
      group: Built in          # a heading over the categories that share it
      about: How it thinks.    # optional, on the category's page
      rows: [think]            # what its first page shows: boxes by their prompts, and single tools of this category
      tools:                   # every tool, by the name that the Host has for it
        think: {label: a note to itself}
        memory--search: {label: searches its notes, always: "its memory is of no use without this."}
    - title: Files
      group: Built in
      rows: [settings.files]
      tools:
        workspace--read: {label: reads a file, needs: [files]}
```

- **One setting of kind `tools`** holds the single tools that are off: full names with commas between them, or `none`, which is its default. The recipe
  gets them as a list. Resolving leaves out a name that the template does not have, one whose box is off and one of another system, so the Host is told only of what the
  agent would have. In `agent.yaml` those of a box that is off and of the other system stay. In an answers file a wrong name is an error.
- **A tool** has a `label` (what it does, after its name), and may have `help`, `needs` (the boxes that it is there with), `always` (it stays on, and
  why), `whole: true` (it is all of its one box, and goes on and off with that) and `on: windows` or `on: others`.
- Each box of the prompts has to be in one category, and each tool is there once. A variant leaves out the tools of the servers and the questions that it is `without`,
  and those that `without.tools` names.
- `menu: memory` still asks for its boxes with the kind of memory, for a new agent. The menu then shows them with that answer, which is changed where it was asked; for an agent that is there they are changed in the menu.

A `word` may have `needs: <box>`, which names a toggle: it is asked only when that box is ticked, and its prompt
comes after the box's.

A setting may take the place of one that an earlier template had. Its `from`
says which one, and what an agent with that one gets here:

```yaml
parameters:
  context_soft_limit: {kind: integer, default: "160000", from: {setting: context_max, percent: 60}}
  context_hard_limit: {kind: integer, default: "272000", from: {setting: context_max, percent: 100}}
  pass_hard_limit: {kind: word, default: "no", from: {setting: context_max, answer: "yes"}}
```

- `percent` is a share of the old number, the agent's own or the old template's
  default. An update writes it into `agent.yaml`. A share of 100 is the number
  itself, which goes back under its old name in an update back to a template
  that has that one, where it differs from the default there. A value that
  `agent.yaml` has already is never written over, so an update that was cut off
  can run again.
- `answer` is what the agent did without anybody having been asked. An update at
  a terminal asks whether it may go on, starting at that answer. Without a
  terminal it goes on. The receipt names all that was taken over (`kept`).

A digest (`kind: sha256`) is of something that the agent has already, such as
files of its memory. Where the template's default of one changes, that is for
new agents: an update writes the default of before into `agent.yaml`, unless a
digest is there already.

### Several kinds of an agent in one template

A template can hold agents that differ in more than a switch, as in how they
remember. One setting names the kind, and `variants` says what each other answer
has in place of the template itself, which is the kind of the setting's `default`:

```yaml
parameters:
  memory: {kind: word, default: notes}
variants:
  setting: memory
  of:
    summaries:
      recipe: {input: recipe-summaries.json, sha256: <64-hex sha256>}
      profile: summaries
      plugin: {config: {pack: false}, readback: [data_dir]}
      without:
        bindings: [/extensions/notes, /mcpServers/memory]
        state: [pack]
        externals: [memory]
        prompts: [git.name, git.email]
      prompts:
        settings.size: {help: What the size means here}
```

- `recipe` and `profile` are its own. `profile` takes the place of the `id` in the
  profile of every route, with the same version. Each kind needs another one: that
  is what keeps an update from turning one kind into another.
- `without` names what the kind does not have: slots by the beginning of their
  pointer, state resources, servers, questions and single tools. Each name has to be there.
- `bindings` are slots that it has beside those of the template, `seeds` other
  seeds of its state resources, `prompts` what a question says otherwise, and
  `plugin` another `config` and `readback` of the plugin.
- Pins, models, credentials and settings are the same for all kinds.

A `warning` on a prompt (up to 400 characters) stands out right above its question,
for what somebody has to know before they answer.

The prompt `settings.<setting>` offers the default and each name in `of`. Its
`labels` are what the installer shows for them, in the order of `choices`. The
installer asks it before everything else, since the other questions hang on it, and
only of a new agent. Once the agent runs, or its memory was filled from a seed, the kind stays: going through
the questions again says which it is, and another value in `agent.yaml` is refused.
An update never asks about it. An agent from before the setting is of the default.

A binding can put words around its value: `text: "Your name is {}."` fills the slot
with the value in place of `{}`. It stands alone, without `map`, `filename` or
`folder`.

### What a model takes

`limits` of a model binding says how many tokens the provider takes in one
request for a model, by its name or by a prefix with a `*`: an exact name wins,
then the longest prefix. `value: agent.model_limit` puts the number of the chosen
model into the recipe, and `null` where the list has none. It is not in
`agent.yaml`, so it follows a new template and `update --model` by itself.

```yaml
      models: [example-codex, "example-*"]
      limits: {example-codex: 272000, "example-large-*": 872000}
```

The question of an integer setting can go by it, and by another setting:

- `validation: {model: true}` takes no more than the model does, and the
  installer says what that is.
- `validation: {below: {setting: context_hard_limit, by: 45000, start: 60}}` stays
  that many tokens under the other setting, whose question comes before this one.
  Its default is no more than `start` percent of the other one's answer.

These two hold where a question is asked, and one that `agent.yaml` has over them
is offered as the largest that fits. `model: true` on a setting that is no integer
only has the installer say so where the template does not know what the model takes.
Where nothing is asked, a number that is in `agent.yaml` already stays: where the model takes less than the hard limit there, as after a change of
the model, the update says so (`lowered` in the receipt), and the Host goes by
what the model takes. `alone: true` on a prompt asks it by itself, and not in the
one question about the settings that have a good answer already.

A label like `Files: a folder of its own` is shown whole in the list, and by the
part before the colon where several are named in one line. A list that is taller
than the terminal explains only the row it stands on, and shows only the rows
around it where even that is too tall.

- `module` names a Host module that has settings of its own in the recipe
  (`webui`, `workspace`, `fetch`, `retrieval`, `instructions`). Off, the recipe
  gets `false` in its place and the bindings into it are dropped. A module that
  is only on or off needs no `module`: a binding with a `map` does it.
- `needs` names another toggle without which this one does nothing, as the
  recall of lessons without the lessons. Both have to be on one list of the
  installer. There this box is dim and cannot be ticked until that one is, and
  goes off with it. In `agent.yaml` one without the other is refused.

A prebuilt Host takes `modules.workspace` off, or with mounts whose paths are
absolute: bind them to `paths.data_dir` with a `folder`.

### The agent's Web UI

The Host has a Web UI of its own (`modules.webui`). A template offers it with a
toggle that names the module, two settings and a password that Kitchen makes:

```yaml
parameters:
  web: {kind: toggle, module: webui, default: "off"}
  web_host: {kind: word, default: 127.0.0.1}
  web_port: {kind: port, default: "7340"}
module_secrets:
  webui: {username: admin, password: WEBUI_PASSWORD}
agent:
  bindings:
    - {at: /modules/webui/host, value: parameters.web_host}
    - {at: /modules/webui/port, value: parameters.web_port}
```

The pinned recipe has the module with `basicAuth` of that user name and
`${WEBUI_PASSWORD}`. A reference to a secret stands nowhere else in a recipe, and
no connector gets this one.

- **Off** (the default) the recipe gets `webui: false`. There is no password, no
  binding and no port, and nothing listens.
- **On**, `install` writes `web_port` into the settings once: the template's port,
  or the next one that no other agent of the account has and nothing listens on.
  It makes the password and puts it beside the agent's other keys. Whoever turns
  it on later goes through the questions again (`install`); the other keys stay as
  they are, and an older release's update asks nothing and leaves it off.
- **The way in** is shown at the end of an installation at a terminal, and by
  `connectome web`, once the page has answered to that password: address, user name,
  password. The password is sent to the agent's own process only, never to another
  program that has its port. At the computer's own screen a browser is offered;
  from another computer the `ssh -L` command is shown. Without a terminal the
  receipt has the address and the user name, never the password. A page that is
  not there is said with its reason and fails no installation.
- **An own password** (8 characters or more; letters, digits, spaces and
  hyphens only, since a `$`, a backquote, a quote or a backslash is refused or needs
  escaping; and no word that stands in the settings, like the agent's name): stop the agent, write it into the secrets file
  as `WEBUI_PASSWORD`, delete `secrets.env` in the folders of `<root>/builds` (it
  holds the old one; [the secrets model](#the-stable-launcher-launch-stable)) and
  start the agent. Installations and updates keep it.
- **With `--secrets-fd`** Kitchen writes no key down and makes none: the
  descriptor holds a `WEBUI_PASSWORD` of your own.
- **Going back** to a release whose template has no Web UI is refused while it is
  on. Turn it off first.
- For a terminal profile (`launch: tui`) the page is there while the chat is open.

### The agent's own program

With `modules.ownCode` in the recipe (an object, `{on, alone?}`, which a template binds to toggles) the agent may change a copy
of the Host, Agent Framework and Context Manager, and the Host may restart into it. The build stays as it is and is checked at
every start as ever. Its `run.sh` starts `app/src/own-code/start.ts` in place of `app/src/index.ts`. That file, of the
build, decides which program runs, the build's own or a sealed one of the agent's, and becomes it. Everything of the agent's is in
`<paths.root>/own-code`. An agent with `launch: tui` has no service, so for it the setting is off. A recipe without that object, and one where it is off and never was on, starts `index.ts` as before.

`connectome code` shows what the agent wants to change, in its own words and as a diff, and asks at a terminal whether it may run.
`connectome code <name> back` returns to the build's program: it waits up to 30 seconds for the agent to stop by itself, and
ends it where it does not; the service starts it again. It also takes a change out that waits or has a yes. Both are refused inside the agent, which Kitchen tells by the programs above
the command. That keeps the agent from answering for the person by mistake. It is no boundary: a program that the agent starts
has the account's rights.

`readback` and `verify` are about the build; where the agent runs its own program they say so (`own_code` in the receipt).

An update to another build starts that build's program. The agent's change stays in its folder and waits for a new yes.

## State ownership and prepare

`prepare` preflights **every** declared resource (`<paths.state>/<key>`) and the implicit `data_dir`, checks
all of the inputs, the effective recipe, host prerequisites, the engine's path preflight, and the secrets file
before writing. A missing secrets file is allowed and made later as `{}`, 0600 in an account-owned 0700 directory.
A state target is either absent or already kitchen's. An empty directory or dangling link is occupied, too:
`E_STATE_EXISTS`. Even a safe empty `data_dir` is not adopted. An existing target must match the marker's path
and its nonce file. One put back at its path from a full backup, nonce file included, is still kitchen's; the marker's
device and inode only record where it was made. Markers live at `<root>/kitchen/state/<key>.json` (0400), including
`data_dir.json`. A new `empty` or `data_dir` is 0700 and empty apart from its 0400 `.kitchen-origin` file.
For a Git resource the nonce is in `.git/kitchen-origin`. connectome-kitchen initializes a private Git work tree from its
verified seed bundle, checks out the pinned commit on `main`, removes the temporary seed refs, compacts it,
sets only its local identity and checks its HEAD, repository root, modes and Git configuration. Seed failures
are `E_STATE_SEED`; failed generic or template checks are `E_STATE_CHECK`. connectome-kitchen never reseeds or repairs an
existing target.

1. A per-target pending journal precedes each private 0700 scratch beside the target. The scratch's private
   wrapper has a nonce; the initialized payload inside it is what gets published.
2. connectome-kitchen takes a value-free inventory as soon as it initializes and checks each scratch. The prepare-phase template check
   runs once with a single view: fresh targets use scratch paths, existing targets use live paths. A red check
   removes the scratches and publishes no resource.
3. connectome-kitchen compares each inventory immediately after the check returns and again before writing the marker.
   The marker is written exclusively; then the payload is published using kernel `RENAME_NOREPLACE` via
   `tools.bun` and `bun:ffi`. The target's inventory, including its device/inode, must still match
   the initial inventory. Changing bytes **or mode** fails the check. A change detected after rename is reported
   as a publication with a red `state.<key>.content`. Do not race prepare: these checks detect, not prevent,
   interference by another process of the same account.
4. If the kernel reports a collision, kitchen leaves the other entry untouched, removes only its own scratch
   and marker, and reports what it already published. After moving the collision out of the way, rerun `prepare`.
   Crash recovery removes only a scratch that the journal **and** the wrapper's nonce prove; it clears a matching
   marker for an absent target only when the journal also proves the marker. Unproved scratch is left alone.
   A journal over a published target is cleared only when the initial inventory still matches; otherwise
   `verify` and `prepare` remain red. Inspect and recover the resource rather than deleting marker files to
   bypass the check.

**Frozen files.** On publication the marker binds the sorted list and a digest of the seed under that list.
A trailing slash selects a directory prefix; a name without it selects a regular file. The manifest hashes
relative paths, permission bits, sizes and contents under the `connectome.kitchen-frozen/v1` domain. Missing
entries, links (also in ancestor components), special files and hard-linked files are red. Each frozen regular
file must be owned by the account and on the resource's device.

If the operator edits frozen bytes before first start, `verify` prints the disk and agreed digests; set
`agreed.<key>` to the intended digest. Without `agreed`, the marker's seed digest applies only to its original
list. A changed list without an explicit agreement reports both lists and the current digest. Mutable paths
are not bound by the frozen manifest. Run `prepare` again to make a build for the changed agreement.
Even after first start, `prepare` can make that candidate, but the unit still checks the agreement of its
deployed release. Follow [Start, rotation and upgrades](#start-rotation-and-upgrades) to activate a different agreement.

### State init: a fresh `bundle_uid` from OKFy

When checking an existing release during an update, connectome-kitchen recognizes the earlier
`init.okfy.python` field that recorded an interpreter inside the package. It verifies
the stored policy and template in their original form. The update target needs the
current `venv` form below. connectome-kitchen preserves the existing pack and its UID.

A Git state resource can opt in so that each fresh install of a template gets its own OKFy `bundle_uid`, rather than a
copy of the seed's:

```yaml
pins:
  python: {min_version: 3.12.0, tags: [cp312]}   # the machine's own CPython; required with any state init
state:
  pack:
    kind: git
    seed: {input: memory-seed.bundle, sha256: <64-hex>, commit: <40-hex>}
    init:
      okfy:
        runtime: /opt/connectome/store/sha256/<tree>  # a shared package tree (externals.<name>.package) with python/venv.json
        venv: /opt/connectome/venv/sha256/<tree>      # the venv kitchen-store built for that tree from the machine's Python
        command: /opt/connectome/store/sha256/<tree>/bin/okfy  # the console script, inside the runtime; run by the venv's interpreter
        sha256: <tree>                # the digest of the whole runtime tree (below)
        commit: <40-hex>              # OKFy's source commit: recorded in the marker, not verified
```

OKFy owns the format and mints the UID. connectome-kitchen runs it **once**, only for a **fresh target**, inside the private scratch.
The order is: after the seed checkout and identity setup, before the inventory, the template check, the marker and the
`RENAME_NOREPLACE`. connectome-kitchen never runs it for `import`, `update` (which requires every resource to exist), an existing or
adopted pack, or a target that is already published. Declaring `init` later on an existing pack changes nothing in it. Plugin
hooks stay read-only.

**The machine's Python (`pins.python`, `tools.python`).** No interpreter is shipped. The package tree holds wheels
(`python/wheels/`), a hash-pinned `python/requirements.txt` and `python/venv.json` (schema `connectome.python-venv/v1`:
`min_version`, and for each CPython wheel tag such as `cp312` the wheels pip installs there, each with its `.dist-info`
directory and the sha256 of every file it installs). `install` finds the machine's Python like Bun: `tools.python`, by
default the first `python3.M` (for each tag of `pins.python.tags`) and then `python3` on the caller's PATH, else at
`/usr/local/bin` or `/usr/bin`. Before anything is written it must be CPython at `pins.python.min_version` or newer, with
one of the tags, with its `venv` and `ensurepip` modules (Ubuntu: `python3.12-venv`), and root-controlled (the file and
every directory above it root's and not group/other-writable), because the administrator's helper runs it as root.
`install` records it as `tools.python`; a declared `tools.python` is the user's override. `verify` repeats the check as
`host.python`.

**The venv is part of the shared package.** The package's admin command passes `--python <tools.python>` to
`kitchen-store install`. After it installs or reuses the tree, the helper (root) re-checks that Python (root-controlled,
version, tag, venv module; without `--python` it takes the first of `/usr/local/bin/python3.M`, `/usr/bin/python3.M`,
`/usr/local/bin/python3`, `/usr/bin/python3`), creates `/opt/connectome/venv/sha256/<tree>` with `python -I -m venv`,
installs the package's wheels with `pip install --no-index --find-links python/wheels --only-binary :all: --no-deps
--require-hashes --no-compile -r python/requirements.txt` (no network; the wheels are unpacked, none of their code runs),
uninstalls pip, keeps only the interpreter links in `bin/`, checks the result like connectome-kitchen does and publishes it with
a no-replace rename. A package tree with `python/venv.json` counts as installed only with a venv that checks out:

- the venv holds exactly `bin/`, `lib/` and `pyvenv.cfg`; `pyvenv.cfg` says `include-system-site-packages = false` and
  the Python version; `bin/python3.M` links to a root-controlled base interpreter named `python3.M` in the `home` that
  `pyvenv.cfg` names, and every other `bin/` entry links to `python3.M`;
- the version is at least `min_version` and its tag (`cp3M`) is one `venv.json` lists;
- `lib/python3.M/site-packages` holds exactly the files of that tag's wheels, each with its recorded sha256, plus pip's
  `INSTALLER`, `RECORD` and `REQUESTED` in each `.dist-info`; no other file, no startup hook (`*.pth`, `__editable__*`,
  `*.egg-link`, `._pth`), no link; every entry root's and not group/other-writable.

connectome-kitchen checks this on every use of the package (`package.<tree>`), and the prebuilt build records the base interpreter
it found (path, version, sha256 per package tree) in its lock as `runtimePython`.

**The runtime pin.** Before anything of the runtime runs, connectome-kitchen checks:

- the runtime directory, its ancestors and the console script follow the engine's external-server rule: root-maintained,
  not group/other-writable, readable by the agent account, with no link in the runtime's own path;
- every entry in the tree is root's, not group/other-writable and without set-id bits; every link resolves inside the
  tree; special files, dangling links, non-UTF-8 names and startup or editable-install hooks are refused;
- `sha256` equals the digest of the tree's canonical manifest (`connectome.kitchen-runtime/v1`, below), which covers
  `python/venv.json`, the requirements and the wheels. A mismatch reports both digests;
- the tree has `python/venv.json`, and `venv` follows the external-server rule and checks out against it as above; its
  `bin/python` is a root-maintained executable; the base interpreter lies in `<prefix>/bin/`.

Each rule refuses with `E_STATE_INIT_PIN` ("OKFy was not run: ...") before any process is started. Right before the
start, connectome-kitchen checks again that the base interpreter is the file it hashed (device, inode, size, mtime, ctime).

**The manifest, `connectome.kitchen-runtime/v1`.** It is UTF-8 text: the line `connectome.kitchen-runtime/v1`, then one
line per entry of the tree, the runtime directory itself included. Every line, the last one too, ends in `\n`. Each entry
line is one compact JSON object (no whitespace, keys in exactly the order shown):

- a directory: `{"p":"<path>","t":"d","m":<mode>}`;
- a regular file: `{"p":"<path>","t":"f","m":<mode>,"s":"<size>","h":"<sha256>"}`;
- a symbolic link: `{"p":"<path>","t":"l","l":"<target>"}`, with the target text as stored, not resolved.

`<path>` is the entry's path relative to the runtime directory, with `/` separators and no leading `./` or trailing `/`.
The runtime directory itself is `""`. `<mode>` is the permission bits (`st_mode & 0o7777`) as a decimal JSON number,
`<size>` the byte size as a decimal string, and `<sha256>` the lowercase hex SHA-256 of the file's bytes. Strings use
plain UTF-8. Names and link targets with control characters are refused, so no string needs an escape beyond `\"` and
`\\`.

**Order: one global sort, not a directory walk.** Sort all entry lines together by the UTF-8 bytes of `<path>`, compared
as unsigned bytes. The sort is over the whole relative path, not directory by directory. `a`, `a/child` and `a-file`
are ordered `a`, `a-file`, `a/child`, because `-` (0x2d) sorts before `/` (0x2f). Likewise a package directory `okfy/`
and its `okfy-1.0.dist-info/` interleave as `okfy`, `okfy-1.0.dist-info`, `okfy-1.0.dist-info/METADATA`,
`okfy/__init__.py`. This is the order of `LC_ALL=C sort` over the path list. A depth-first walk that sorts each
directory's children gives a different digest for such trees. The digest is the lowercase hex SHA-256 of the whole
text.

**The call.** connectome-kitchen starts the venv's `bin/python` with `-I -S -B -c <bootstrap>`: isolated (no environment, no user
site, no script directory on the path), **without automatic site startup** (`-S`: no `site-packages` on the path, no `.pth`
file read, no `sitecustomize`), and with no bytecode writes. Its environment is exactly `PATH=/usr/bin:/bin`,
`HOME=/nonexistent`, `LC_ALL=C`, connectome-kitchen's Git isolation variables, and `core.hooksPath=/dev/null` and
`core.fsmonitor=false` through `GIT_CONFIG_COUNT`. Its working directory is `/`. The interpreter's own startup (its
frozen modules and the standard library's `encodings`) comes from the machine's root-controlled installation. The
bootstrap then checks, before any code of the console script runs:

- the flags (isolated, no environment, no user site, no site, no bytecode writes), that `site` was never imported, and
  that the version is the venv's `major.minor`;
- `sys.prefix`, `sys.exec_prefix` and their `base_` forms are the base interpreter's `<prefix>`, the executable lies in the
  venv, and every `sys.path` entry, every importer-cache path and every module loaded so far lie in `<prefix>/lib` (the
  standard library) or in the venv (normalised paths, no `.` or `..` components);
- `sys.meta_path` is exactly the interpreter's stock `BuiltinImporter`, `FrozenImporter` and `PathFinder`.
  `sys.path_hooks` is exactly the stock `zipimporter` and `FileFinder` hook with the stock loaders, and the importer
  cache holds only stock finders. Nothing can map a module name to another place.

It then appends the venv's `site-packages` to `sys.path` as a plain entry; no `.pth` file in it is read. It resolves
`okfy`, the console script's module, through those stock finders without importing it. The module's file (and, for a
package, its search locations) must lie in that `site-packages`. Only then does it run the console script from the
runtime, never through a shebang. If any check fails, the bootstrap prints `E_KITCHEN_RUNTIME_NOT_CONFINED <check>` and
exits 125. If the scratch is untouched, the result is `E_STATE_INIT_PIN` naming the check, and OKFy's code has not run.

**What the pin does not cover.** It is not a hermetic build, and connectome-kitchen does not claim one. The machine's Python (its
binary, standard library and `lib-dynload`), the dynamic loader and shared libraries, the kernel and the host's
`/usr/bin/git` (which OKFy runs) are the machine's own, trusted because root controls them; connectome-kitchen records the base
interpreter's version and digest, and a change to them does not change the package digest. The pin binds bytes, not
intent: the bootstrap's checks are a second layer against accidents, not a sandbox.

**The CLI contract** (agreed with OKFy; the argv and codes live in one place, `OKFY_CONTRACT` in
`src/kitchen/okfy-init.ts`): `<okfy> migrate seed-uid <bundle>`.

| OKFy outcome | connectome-kitchen |
| --- | --- |
| exit 0, one stdout line `{"bundle_uid":"<uuid4>","commit":"<40-hex>"}` | Accepted only if `commit` is HEAD on `main`, its only parent is the seed commit, the diff touches only `meta/purpose.md`, the work tree and index are clean with no other ref, and the new `meta/purpose.md` contains the UID (the seed's does not). |
| exit 2 with stderr's first line starting with `E_SEED_UID_PRESENT`, `E_SEED_UID_NOT_FRESH`, `E_SEED_UID_STATE` or `E_MIGRATE_TARGET`, and the scratch untouched | `E_STATE_INIT_REFUSED` with `okfy_code`; the scratch is discarded and nothing is published. |
| exit 3 `E_SEED_UID_UNCONFIRMED`, or anything else (exit 2 with no known code, another exit, a signal or timeout of 120 s, bad output, a mismatching commit, extra changes, a refusal after a write) | `E_STATE_INIT_UNCONFIRMED`; the scratch is never published and OKFy is not run on it again; it is discarded through the journal. Rerun `prepare`: a new scratch gets a new private UID. |

On success the marker records `init.okfy: {bundle_uid, commit, runtime_sha256, okfy_commit}`. The prepare receipt shows
`bundle_uid` on the resource row, and `verify` shows it in `state.<key>.origin`. Once a pack is published, OKFy is not run
for it again.

**Interruption.** The UID exists only in the scratch until the no-replace rename, so a crash before the rename publishes
nothing. The rerun's journal recovery removes the proved scratch, and the clean prepare that follows mints in a new one. A crash after
the rename is recognised: the journal's publication record, the marker (path, nonce) and the initial
inventory prove the pack. The rerun clears the journal and takes the existing-target path, with no OKFy call and the
recorded UID. If the published pack changed meanwhile, `prepare` and `verify` stay red with `state.<key>.content`
(`E_STATE_CHECK`) as above.

With `frozen` covering `meta/purpose.md`, the marker's frozen digest includes the minted UID, so each install has its own
digest. A template cannot pin one `agreed` digest for all installs.

**Core boundary.** This is the one place where the core names OKFy: an explicit, visible exception to the slice-2 rule
that `src/` names no agent type ([slice-2, 2e](plans/slice-2.md)). The exception is the module `src/kitchen/okfy-init.ts`,
its import and single call site in the state path, the `init.okfy` schema fields and the three `E_STATE_INIT_*`
descriptions. The guard test lists these as exact lines; any other mention fails it.

## Release records

`plan` names the build without writing. The engine hashes canonical JSON containing its normalized spec, the cook
identity words, and a digest of the release policy. The canonical policy includes the resolved declaration, effective
recipe and pinned plugin digests, selected model binding, profile, frozen choices and template provenance (`source`, `commit`, `sha256`).
Provenance gives a templated release a different policy and build ID even if its effective configuration is
identical to a standalone declaration. Standalone template provenance is null; so is the
plugin digest when the plugin is absent. Receipts include `profile: {id, version, sha256}` (id and version are null when not declared);
the profile digest covers the stack pins and external commands, scripts and digests, not mirror URLs, input
filenames or the network choice.

`prepare` publishes the effective recipe as `<root>/kitchen/recipes/<sha256>.json` (0400) and the release as
`<root>/kitchen/releases/<request_id>/` (0700), containing `policy.json`, `binding.json`, `plugin.mjs` if pinned,
and the verified original `template.yaml` for instances (all 0400). The binding
records the request id, the policy digest and the exact cook identity words. The effective recipe, release record
and unit locator are written in private scratch and published without replacement; identical records are reused.
A conflicting recipe or release record is `E_STATE_EXISTS` and is checked before state publication. The engine's
`deployment.json` is still exactly `{config,pins}`: policy is an internal engine option on both naming routes,
not a key passed to cook. No release files are written into the build. The unit's `current` link is the only
selector for the deployed policy; preparing a candidate does not change it. Request identity and effective recipe
bytes match at the same logical input paths; this is not a claim of byte-reproducible build trees.

## Pinned plugins

A standalone declaration or template can pin one ESM source file in the object store. For example:

```yaml
plugin:
  input: hooks/example.mjs
  sha256: <64-hex>
  capabilities: [check, state, milestone]
  readback: [data_dir]
  milestone: reviewed
```

`capabilities` is a nonempty subset of `check`, `state`, `milestone`,
`switch_preflight` and `host_admission`; omit `plugin` if none apply. `switch_preflight` is used only for
[stopped binding switches](#switching-a-running-agents-binding). `host_admission` (request
`{protocol, hook, config, host: {commit}}`, result `{protocol, hook, preflight}`) declares which check runs: the
Host's admission CLI as a plain relative path inside the Host app and its closed verdict schema (`facts`, the
codes of the `recipe` and `host-isolation` checks with the facts each carries, the CLI's own `errors`), or `null`:
connectome-kitchen's core names no strategy. The Host commit in the request is information only: the pin fixes which release is
checked, never whether a check is named, and connectome-kitchen keys nothing on it. The shipped bundle-memory plugin names
`extensions/bundle-memory/scripts/preflight-bundle-memory.ts` (with the verdict schema as at connectome-host a7e82f56,
which the Host's extension-only layout keeps unchanged; the Host moved the CLI there from `scripts/pilot/`) for every Host
commit; a release whose Host app lacks that script is refused at prepare (`script-missing`), and one whose CLI answers
outside the schema is refused too. A state or milestone
hook needs a nonempty list of declared resource keys or `data_dir` in `readback`. A milestone hook also
needs a name. Optional `config` is a data mapping, not a place for credentials or live state paths.

The dependency paragraph below describes Cook builds. For [prebuilt releases](prebuilt-host.md),
the release tree supplies these dependencies and connectome-kitchen re-hashes the tree before readback.
The same plugin trust and no-write requirements apply.

- **A plugin is trusted code.** It runs as the agent's account, with that account's rights to read and write files,
  open sockets and start processes. Pinning makes sure kitchen runs the bytes the template's author published. It
  says nothing about what those bytes do.
- **The out-of-process runner** isolates crashes and the protocol: a plugin's failure, hang or garbage output
  becomes a red check and cannot corrupt kitchen's state or receipt. **It is not a security sandbox.**
- **Dependencies are trusted too.** A plugin may load modules of the prepared build (`build_app`). Those modules are
  trusted code of the same rank: pinned by cook's lock, installed by the pinned cook when the build was prepared,
  and protected by account-only permissions. Before a readback hook runs, kitchen checks that `build_app` and its
  ancestors up to the build are directories of this account, not group/other-writable, and that `current` names a
  prepared build. connectome-kitchen does **not** re-hash `node_modules` before readback, and the docs say so.
- **Writes.** All hooks are specified to write nothing. `switch_preflight` uses the read-only
  Node permission mode described below. The other hooks run with the account's ordinary rights.
  The conformance suite (§4, 2e) checks that for the shipped plugin, with value-free inventories of every path a
  hook is given, before and after. That is evidence about this plugin, not isolation.

connectome-kitchen reads at most 8 MiB of source and verifies the opened bytes. `plan`, `prepare` and `verify` use the
pinned object; `verify --local` and stopped readback use `kitchen/releases/<request-id>/plugin.mjs`, published
with the release policy and checked against it. A different plugin pin changes the request ID. A candidate
release never selects the local check or readback plugin.

connectome-kitchen checks the running executable against `pins.node`, then starts it via `process.execPath`
with a fixed loader under `/` and exactly `PATH=/usr/bin:/bin`
and `LC_ALL=C` plus `HOME=<private scratch>` for readback hooks. The loader reads a length-prefixed request
and the module bytes from its own stdin pipe; it does not inherit the caller's fd 0 or create a request file.
The module is imported from a `data:` URL, so relative imports and bare imports are not supported. The hook
must return one result. Do not log to stdout; stderr is discarded. The process is limited to 120 seconds and
1 MiB of stdout.

See [the v1 request and result schema](plans/slice-2.md#29-plugin-protocol-connectomekitchen-pluginv1). Results
are closed, strict JSON with bounded checks and scalar fields. Check names are prefixed with `template.` and
details with `template:`. A failed protocol reports only a fixed reason on `template.plugin` (for example
`digest`, `timeout`, or `schema`), never the plugin's output. `node_pin` means the running executable's version or digest does not
match `pins.node`; the hook was not started. Verify exits 0 if green and 3 for any red check.
A red prepare hook gives `E_STATE_CHECK` before publishing any of the staged state. Its request maps new
resources to private scratches and names them in `fresh`. On a stack digest change, `start` also calls the
target plugin with `phase: upgrade` and the deployed and target profiles in `transition`. It requires an
affirmative `compatibility` result naming both requested digests and a basis, with no red checks.

## The stable launcher (`launch: stable`)

Opt-in per agent: the instance declaration says `launch: stable` (written by `install` for a [prebuilt release](prebuilt-host.md) whose template sets `install.launch: stable`). Absent, nothing changes (the build-bound unit, its drop-in and `50-kitchen-local-check.conf`); its stops are proven as the stable unit's are (*A first start that failed*, below).

- **Opt-in.** Refused (`E_DECL`, `launch: stable is refused: ...`, before anything is written, by `plan`, `prepare`,
  `verify` and `start` alike) unless the agent's plugin has the `host_admission` capability and declares a check
  (script and verdict schema). No pin and no version pair is required for the opt-in: the target release's own Host
  app carries the script, or its prepare refuses it (`script-missing`, not activatable). An agent without one keeps the build verify only, which connectome-kitchen does not call a check of
  state compatibility. Every engine call of an opted-in agent passes `stable_launch: {check: [node, kitchen,
  launch-check, --locator, <root>/kitchen/unit-locator]}`. connectome-kitchen does not migrate an agent deployed with the
  build-bound unit in place, nor take a stable one back. Adding `launch: stable` to such an agent: `prepare` is refused by
  the engine (`E_ENGINE`, `engine_error_code: E_DEPLOY_FAILED`, its message redacted), `verify` reports `unit.launch`
  red (the deployed unit is bound to a build), and `start` changes nothing (`E_NOT_PREPARED`; `E_UNIT` if it finds a
  prepared stable build). The way to opt in is remove first: `connectome remove` (it retires the unit, its links and
  drop-ins and `current`; builds, state, data and secrets stay: [Retiring a deployed unit](#retiring-a-deployed-unit)), then `prepare` and `start`.
  Leaving the stable launcher is the same: removing `launch: stable` from a deployed stable agent makes `start` refuse
  (`E_UNIT`, nothing changed); `connectome remove` it first, then `prepare` and `start` without the opt-in.
- **No pair gate.** An update of an opted-in agent to another stack (a new exact Host pin, say)
  asks no plugin to approve the version pair: an unknown pair does not on its own block it, and the plugin's `upgrade`
  hook is not run. The Host admission check of the exact target release decides: at prepare (red: not activatable),
  in verify and start (`host.admission` must be green, or nothing starts; `start` reports `template.compatibility`
  and `compatibility: {basis: host_admission, decided: true}`), and in the launch check of the start itself. A target
  that cannot run its check (`script-missing`) or whose check does not admit the actual state starts nothing. The
  other transition rules stay (`profile.id` may not change, a changed stack under the same profile version is
  `E_DECL`, a binding switch keeps its `switch_preflight`). An agent that has not opted in keeps the plugin
  compatibility check as before (`the target has no compatibility check` without one; `not_assessed` is a refusal).
- **Unit.** One unit file per root, `<unit_dir>/<unit>` (a file, no link into a build, no drop-in):
  `ExecCondition=<root>/launch check`, `ExecStart=<root>/launch run --headless` (Cook's run.sh argument, as the build-bound unit passes it), `TimeoutStartSec=90s`,
  `UnsetEnvironment=MCPL_AGENT_OVERLAY_FILE BASH_ENV SHELLOPTS BASHOPTS PS4` (so the service
  manager's environment gives none of them to the check, the launcher, run.sh's bash or the Host).
  A stable unit an earlier connectome-kitchen release wrote without that line (exactly those bytes, recorded as owned) is the engine's own file: verify and
  readback report `unit.launch` red and name `connectome start`, which rewrites it, reloads and restarts the service. `update`
  does not repair it: at the deployed commit or any other it refuses at its first step (`E_CHECK`, failed_step `deployed`,
  nothing changed) and names start; run start, then update. `remove` retires that unit as it is (no start first); any other
  bytes at the unit path are still `E_UNIT_CONFLICT`. The root's launcher an earlier connectome-kitchen release wrote (its check
  does not remove an earlier check's `.refused` as it begins; exactly those bytes, recorded as owned) is the engine's own
  file too: verify and readback report `unit.launch` red (not the bytes the engine writes), the next activation replaces
  it before `current` moves, and `remove` retires it as it is, with either unit; any other bytes at the launcher path are
  `E_UNIT_CONFLICT`. The launcher (`check`)
  resolves `current` once and runs that release's check revision, `connectome launch-check`; admitted, it records the
  release in `<root>/admitted`, and `run` starts exactly that release's `run.sh`.
- **prepare B** builds B with its check revision and `launch.env`, then runs B's Host admission (B's Bun, B's Host app,
  B's runtime recipe, in `DATA_DIR`, with B's environment as far as prepare has it: the secrets file's direct values
  and B's own secret-file paths). It is recorded (`<root>/kitchen/admissions/<id>.json`: the verdict only) and
  reported as `launch.host_admission` (`preliminary: true`). Red: exit 3, `E_CHECK`, `release <id> is prepared, and its
  Host admission refused (<reason>: <codes>): not activatable`; `script-missing` adds that the build's Host has no
  supported preflight. prepare touches nothing of the live release: no `current` move, no unit write, no manager call.
- **verify** reports `host.admission` from B's recorded verdict (red, or none recorded: not activatable, and `start`
  refuses before any change) and `unit.launch` in place of `unit.local_check`; the receipt's `launch` says what
  `current` and `admitted` name and whether a hold is set. **start** (and so `update`) activates through the engine:
  `current` moves, the unit is restarted, and the start's own check runs a fresh admission of B against `DATA_DIR`;
  it alone decides. Success is confirmed when `current` and `admitted` name B and the unit is active.
- **Not rolled back by design** (no automatic restart of A), each named in the message as
  `release <id>: <CODE>: ...` and in `launch.refusal` (`update`'s `activation` is the code in lower case):
  `CHECK_REFUSED` (B's latest check refused it before `run.sh`: the unit is skipped and stays stopped, `current` names
  B; a check of B removes an earlier check's `.refused` as it begins, while `.checking` and `.launched` stay, and an
  activation installs that launcher, replacing a former one, before `current` names B, so every check of B is one that
  does so);
  `CHECK_UNDECIDED` (B's latest check began and gave no verdict: killed at the unit's 90 s start bound, or stopped; the engine
  holds every start, stops the unit, reads back the nonce, `admitted` and the markers into `launch.reconciled`, then
  starts nothing); `ROLLBACK_REFUSED` (a start may have launched a release: B's `run.sh` started, or `admitted` carries
  the nonce the activation wrote for its own start, for whichever release, or the unit had a main process before the
  stop, or the manager did not answer; then the activation failed, a timeout included); `FRESH_CHECK_FAILED` (the active release, its
  check changed or with no admission of it, was restarted for a fresh verdict and that failed). `FRESH_CHECK_FAILED` is
  reconciled too, without a stop, and the message says which of three it is (`launch.reconciled.fresh.outcome`):
  `running` (this restart's check admitted the release, its main process ran through both reads, `current` names it
  and no other release's check began since the nonce: it is left running, no hold); `not_running` (its check refused
  it and the unit is stopped: left as it is); `uncertain` (anything else: nothing is stopped or started; the operator
  decides). The message and `launch.reconciled.fresh.held`/`.hold` say what the engine read back about the hold:
  `the launch hold is set` (in the root, or, when the root cannot be written, by the release's check pointer set aside
  as `check.sha256.held`: `connectome prepare` writes it again), or plainly `the launch hold is NOT set` when nothing could
  be written: then a later start (Restart=, an operator's) is not refused, and this is not fail-closed.
- **The hold.** Before every restart it issues, the engine writes `launch.hold` armed for that restart's nonce; the
  launcher's check passes it only with that nonce and first makes it a plain hold (or refuses). So once a check began,
  the hold is already set whatever happens next (the root becoming unwritable included); the engine lifts it only once
  the start is proven or decided. A failed recovery leaves a plain hold: when the restore of A fails (its restart
  never sent, say, or failed before A's check took the hold armed for it), the engine writes the plain hold again (or,
  the root not writable, sets aside the check pointers of B and A) and reads it back; if neither holds, the message
  says the hold is NOT set. `verify`'s `launch.hold` is true while any hold is there. An engine cut after the check took
  its armed hold and before the start is proven (a closed terminal during an update) leaves that hold: the agent runs, and
  its next start would be refused. The next `connectome start` lifts it once the running release is proven; the installer,
  run again, does that `start` too. A hold written after that start's admission was set by somebody else and stays.
- **Reconciliation before any decision.** Once an activation has issued its restart, a failure (a timeout of the
  restart included) is decided only after the engine has held every start, read the unit's state and main process,
  stopped it, confirmed that process gone, and read back the nonce, `admitted` (and whether it changed since the
  nonce) and B's markers. The same holds when the activation failed before its own restart but another start (an
  operator's, the manager's) began a check of B once `current` named it: B's `.checking`, `.launched` or `.refused`,
  or an `admitted` record of B written during the activation, after the stop. That start may still be under way, so
  the failure is reconciled (with no nonce) and decided as above (`CHECK_UNDECIDED`, `CHECK_REFUSED` or
  `ROLLBACK_REFUSED`); A is not restored or restarted. `launch.reconciled` reports all of it (never a value). The
  fresh restart of the active release (`FRESH_CHECK_FAILED`) is the exception: it is reconciled without a stop, a
  release proven running is left running, and an `uncertain` outcome is held only if one of the two hold mechanisms
  succeeds (otherwise the message says the hold is NOT set). A is never restarted automatically after a possible
  launch: a start that failed before any check of B began (no marker, `admitted` unchanged, and, for a restart the
  activation issued, no main process) is the only one undone by pointer and restart, as before. A nonce armed is not a
  restart issued: a restart is the activation's own only once it was sent (or its call failed with the outcome
  unknown). A restart that connectome-kitchen's gate refused before sending it (`service-manager gate refused`), or one never
  sent because its nonce or hold could not be written, is no restart issued: with no check of B begun, A is restored
  and restarted, and `launch.reconciled.nonce` is null whenever no restart was sent. A stop that was sent and failed
  (its reply lost included) is read back the same way. Before every recovery or rollback stop, of a running or a
  stopped unit, an upgrade, a cold start of the deployed release or a first install alike, the engine shows what the
  manager loaded under the name, right before that stop (the unit file on disk proves nothing about that, and neither
  does a proof made before other recovery work): the root's unit file, or (except for a stopped upgrade) nothing
  loaded and stopped, which needs no stop. This includes the second stop of a first install taken back, sent once
  `current` is removed: shown loaded from another fragment by then, no stop is sent to it, and the rollback is not
  confirmed. A stop not
  sent, because the unit under the name could not be shown to be the candidate's (the manager shows it loaded from
  another fragment, or does not answer), is no lost reply: the hold stays, nothing starts, and it is a failed recovery
  with no code and no `launch.reconciled`. The readback counts the unit stopped only when the manager shows it loaded
  from the root's unit file (or not loaded at all): the state of another fragment under the name is not the
  candidate's. If the unit cannot be confirmed stopped, the hold stays and nothing starts, and this is a failed
  recovery, not a check verdict: no code (`launch.refusal` null), and `launch.reconciled` with `unit_stopped` false.
  The start of a stopped unit of the deployed release (a cold start, same release) is reconciled the same way,
  whatever failed: a restart cut off after the Host ran is `ROLLBACK_REFUSED`, never "previous deployment restored";
  only a start that failed before any check began, with the unit shown stopped, is reported as back where it was
  (stopped, `current` unchanged). A restore by pointer is reported as such only once the engine's ownership record is
  saved and read back as the files are: a save of the record that failed after its file was written (the new launcher
  replacing a former one, say) leaves the record behind that file, and the restore writes it again. If the record
  cannot be saved or read back so, A is not restarted: a failed recovery, the hold stays.
- **Time.** The unit gives one start 90 s (`TimeoutStartSec=90s`, systemd's default, written out). `launch-check`
  gives the Host admission 75 s of it (the Host CLI's own limit on its check child is 120 s): a Host check that does
  not answer by then is a refusal (`timeout`, `CHECK_REFUSED`). Only a check that outlasts the unit's bound otherwise
  is killed by systemd (`CHECK_UNDECIDED`). A start the engine issues waits for that verdict.
- **Secrets.** Secret files are the release's own, `<build>/secret-files/<env>`, and so are the paths in its
  `secrets.env` ([`connector_secrets`](#connector-secrets): each child's `*_FILE` names the admitted release's file; a websocket token
  stays a direct value). Nothing of an opted-in agent reads `state/secret-files`.
- **The secrets model.** connectome-kitchen and the engine write a release's secret files (`secrets.env`,
  `secret-files/<env>`) only by creating a new file of their own (a private temporary linked to the name: nothing is
  ever replaced). They never overwrite, and never delete, a file they did not create in the same operation, and an
  existing file of unknown origin is a refusal, decided before any change, never "check, then replace". At start (and
  at prepare's plan) each of the release's files is compared with what the start needs: one there with exactly those
  bytes is used as it is (not written: re-selecting a release with the same secrets), but only if it is of known
  origin: `<root>/state/secrets-model.json` names it with the inode the engine created (device, inode, ctime,
  size), and it is still that inode. An absent one is created; any other, a byte-identical copy of unknown origin
  included (prepare's plan refuses that one already: it knows the origin without the values), is refused (`an existing secret file of the release ... does not hold exactly what this
  activation needs`, with the release's secret file paths), nothing changes and the unit is not touched. That covers
  an operator's file at the name (even one that appears during the final manager show: the create fails), a replaced
  connector file, and a **secret rotation** of a release whose files exist: inspect them, delete that release's
  `secrets.env` and `secret-files/` yourself, then start again (new files are created; until then a restart of the
  unit is refused by the launcher, which needs `secrets.env`). A start that fails and is undone by pointer removes only
  the files it created, each only while it is still that file; anything else at the name is kept
  (`rollback.secrets_env`: `removed`, `kept` or `not_created`; `rollback.secret_files_undo`). A `secret-files/`
  directory the start made is removed only while empty: one that now holds a file the start did not create (or is no
  longer that directory) is left in place and named in `secret_files_undo.left` and the message, for separate cleanup.
  `state/secrets-model.json` (0600, schema `connectome.secrets-model/v1`, paths and identities only, never a value) is
  written before the first secret file of the model and never removed by connectome-kitchen or the engine (`remove` keeps it); it
  only ever allows a file to be left as it is. Do not delete it: without it (and with every build's launch metadata
  gone) the root falls back to the oracle's behaviour, and existing files of a stable release are refused as unknown.
- **Superseded releases.** After a confirmed start, connectome-kitchen deletes no secret file of another release (an earlier
  operation wrote them; only `install` deletes those that this record proves, once the build it made runs, and names them in its `changes`): they are listed, paths only, in `secrets_cleanup.left` for the operator to inspect and delete
  (`secrets_cleanup.removed` is always empty). prepare never discards an unprepared build holding a secret file (a
  doubtful tree): it refuses, leaves the tree in place and names it for separate cleanup. The
  model holds for the whole root once it has held a stable release, after the stable launcher was removed too, and
  after its launch metadata was pruned and `state/secret-files` cleared (the record says so): an
  opt-off start there creates its files (its `secrets.env` and the shared `state/secret-files`) only as new files,
  uses ones that hold exactly what it needs, refuses any other, lists the superseded files in `secrets_cleanup.left`
  instead of sweeping them, and its rollback deletes only what it created. prepare never discards the release `admitted`
  names. `remove` stops the unit and removes the unit file, its wants link, the launcher and `current`; it keeps every
  release (the admitted one, its checks and secrets included) and `admitted`, `launch.nonce` and `launch.hold`
  (`retained.launch`).
- **Readers.** `verify`, `readback` (`unit.launch`, `unit.admitted`, `running.launch`), `start`'s gates and
  confirmation, the stopped-unit guard of a binding switch, and `remove` learn `current`/`admitted` and the unit file;
  none of them expects a unit link, a drop-in or an `EnvironmentFile`.

### The service on macOS

On macOS (Apple silicon) the same stable unit runs under launchd. The unit file, its enablement link, the launcher, the
ownership records and every check, hold and proof above are the same; connectome-kitchen's manager guard answers the `systemctl
--user` calls with `launchctl` (`src/io/launchd.ts`). A build-bound service has no equivalent there: `host.platform`
refuses a declaration without `launch: stable` (or `tui`), and `paths.unit_dir` must be `~/.config/systemd/user`.

- **What launchd gets.** `daemon-reload` writes `~/Library/LaunchAgents/connectome-<name>.plist` from the unit and
  removes it with the unit. It holds the launcher's path and no secret, build or model. A file of that name connectome-kitchen did
  not write is refused, never replaced. macOS announces the new background item once and lists it as Connectome, the name
  of a link to `/usr/bin/env` beside the launcher.
- **Every start is checked.** launchd has no `ExecCondition=`, so the job itself runs `<root>/launch check` first, within
  the same 90 s, and becomes `<root>/launch run` only when admitted. That covers connectome-kitchen's starts, the login's and
  launchd's own. A refused start ends and is not repeated. `start` and `update` return after the verdict, as with systemd.
  A start or a stop once asked for is carried out even if that connectome-kitchen is killed or its terminal closed.
- **The name macOS shows.** When the agent, or a command it runs, asks for something that macOS protects (the music
  library, Documents, the local network), the window names the program that launchd started. So a build's Bun is there the
  program of a small application, `Connectome.app` in the build, and the window says "Connectome" and that the agent works
  without it. Bun's bytes and signature are unchanged and nothing needs a developer account. macOS keeps an answer for the
  application's identifier and Bun's signature, so it outlives an update; builds before this had a plain `bun` and asked
  as "bun", per build. An agent run in a terminal asks under the terminal's name.
- **Log.** `~/Library/Logs/connectome/connectome-<name>.log` in place of the journal, readable by the account only. A
  start sets a log over 10 MB aside as `.log.1`.
- **By hand.** `launchctl print gui/$(id -u)/connectome-<name>` shows the service, `launchctl bootout
  gui/$(id -u)/connectome-<name>` stops it until the next login, and `launchctl bootstrap gui/$(id -u)
  ~/Library/LaunchAgents/connectome-<name>.plist` starts it, through the launch check.

What launchd does not guarantee, and so differs from Linux:

- An agent runs only while its account is logged in at the Mac's screen, and not while the Mac sleeps. There is no
  linger: after a restart it starts at the login. Another account of the same Mac keeps its agent while it stays logged
  in through fast user switching. `host.login_session` refuses a start from an account that is not logged in.
- A Host that keeps failing is started again every ten seconds, without systemd's limit on repeated starts.
- A stop gives the agent 60 seconds, not 90, before it is killed. launchd ends a job's process group, not a control
  group. connectome-kitchen's own stop also ends the other processes the agent had started; `launchctl bootout` and a logout do
  not reach one that made a session of its own, such as a background command of the Shell connector.

## Moving an agent from an older connectome-kitchen

For releases that recorded `tools.python3` instead of `tools.bun`, use a first start, not an
in-place upgrade. This works for standalone agents and `launch: stable` template instances.
The agent is down from the old connectome-kitchen's `remove` until the new connectome-kitchen's `start` confirms.
This is not a zero-downtime update.

1. Make sure [host Bun](#atomic-publication) and the pinned inputs are available. With the
   **old version**, run `connectome remove --decl <decl>` and wait for `confirmed: true`.
   If `<root>/state/secret-files/` contains files, the new connectome-kitchen's `start` refuses to run until you
   inspect and remove them as described in the [retirement notes](#retiring-a-deployed-unit).
2. Keep the same declaration, root, state paths and `paths.data_dir` (`DATA_DIR`). Leave `<root>/kitchen/` intact:
   its state records establish ownership, and the retired records in `releases/` do not block a first start.
3. With the **new version**, run `connectome prepare --decl <decl>`,
   then `connectome verify --decl <decl>`. Check that existing state reports `created: false` in the
   prepare receipt. Once verification passes, run `connectome start --decl <decl>` and verify again.

## A conversation with a memory of its own

`/session new` in the chat of a Bundle Memory agent begins a new conversation over a new, clean memory. The Host makes it
beside the installed one and names it after the conversation: `memory-<session id>` next to `memory` in the agent's folder
(`pack-<session id>` next to `pack` for an agent of the older layout). It holds what the agent started with, in a Git
repository of its own. The Host names it in the conversation's entry of `sessions.json` (`memory`), so
`/session switch` goes back to an older conversation together with its memory. connectome-kitchen makes, moves and deletes none
of these folders, and the declaration and the recipe go on naming the installed one.

What connectome-kitchen checks of the memory, it checks of the one in use: `prepare`, `verify`, `start` and `readback` run
the generic, frozen and template checks on it, and `readback` copies that one. Its path stands in the check
`state.<key>.in_use`, which is there only where it is not the installed one. The ownership record stays on the installed
folder, so that one has to stay in its place, also when no conversation uses it. If the folder in use is gone, the agent
does not start, and `start`, `chat` and `readback` say what to put back.

**A new memory has no backup.** Its repository has no remote, and an existing schedule goes on pushing the older memory
only. `readback` says so (`backup.memory-<session id>`). `connectome remote` is about the memory in use and asks for a
private repository of its own: one that another memory of the agent has is refused.

**A release from before this** knows one memory only. While the conversation in use has one of its own, `sessions.json`
says `version: 2`. The older Host's check refuses that, and so does `connectome update --to` such a release, with nothing
changed. Go back to the first conversation (`/session switch`) before you go back to such a release.

## Going on with an older agent's conversation

For an agent of an ordinary Connectome Host, whose memory is another strategy's (`autobiographical`), that is to go on
with Bundle Memory. The older agent and its folder are only read. They are the way back.

1. **Install a new agent** from the template, with a name of its own. Leave the connectors that the older one uses off
   for now: two agents must not answer in the same places. Have a word with it if you like; what it says before the
   move is set aside.
2. **Clone its memory for the older agent to fill:** `git clone ~/connectome/<new>/memory <folder>`. The older agent
   goes on as it is, writes there and commits. Whatever only its old memory, its lessons, its identity files or its
   workspace holds has to be in there: none of these is taken along.
3. **Give the new agent the older one's name in the conversation** (`agent.name` of the old recipe) in its
   `agent.yaml`, under `settings`, where the template has a setting for it (`agent_name`). Without it the agent would
   take its own messages for someone else's. `adopt` compares the two, and says what to write.
4. **Stop the older agent** and keep it from starting by itself: `systemctl --user disable --now <its service>`.
5. `connectome adopt <new> --data <the older one's DATA_DIR> --memory <folder>`
6. Turn the connectors on (run the install command again).

`adopt` first looks at everything, and refuses with `E_ADOPT` and what to do, with nothing changed: the older Host still
has its store open (Chronicle's lock); the names differ; the filled memory is not committed, does not go on from the new
agent's own, changes `dna/`, holds a link, or has a page that the pinned OKFy finds wrong (`okfy validate`); the new
agent has reviewed a conversation of its own already; the disk is too small. It builds the agent if its settings
changed. Then it copies the store of the older agent's active session into the new `DATA_DIR` and compares every file by
its SHA-256, holding Chronicle's lock on the original. Only then it stops the new agent, writes `<root>/kitchen/adopt.json`,
moves the new memory forward to the filled one, puts the conversation in place (the new agent's own goes to
`.before-adopt` in its `DATA_DIR`) and starts it. After an interruption run the same command again; until then `start`
refuses. Where only the start is left (it failed, or the agent was stopped since), the same command starts the agent. Run
once more after it is done, it changes nothing.

The Host finds the older conversation on that start and begins its account at its last complete turn: older messages are
not reviewed and stay in the history search, and the first window opens with a note that says so and with the last turns
word for word. The older agent's summaries stay in the store and are not shown.

Not taken over, and named in the receipt (`not_carried`): modules that this agent does not have, and every other file of
the older `DATA_DIR`. Other sessions of the older agent stay with it.

**The way back:** `connectome stop <new>`, then start the older agent. It goes on from where it was stopped, and knows
nothing of what was said after the move.

## Deleting an agent, and uninstalling

`connectome delete <name>` deletes one agent without a trace on this computer. `connectome uninstall` does that for every agent
of the account, and then removes connectome-kitchen and Connectome. Both print every path that goes, what stays and why,
and what of a memory is in no backup. Then they ask for the agent's name (or the word `uninstall`) to be typed. They need a
terminal for that; `--plan-only` prints the same as a receipt and changes nothing. There is no option that says yes.

`delete` stops the agent as `remove` does, with the same proofs, and refuses with nothing deleted where `remove` refuses.
Then go: the backup schedules of its memories (`connectome remote`), its logs on macOS, its memories (those of `/session new`
too), conversation, credentials and sign-ins, inputs, program and Kitchen's records, and last its `agent.yaml`, its folder
and its link in `~/connectome`. What goes is what the declaration names and Kitchen's marks prove (`.kitchen-origin` in the
state directories, `kitchen/` in the root):

- Anything else in the agent's folder is printed by name, and goes only on a yes of its own. Without it the folder stays
  with just that.
- What another agent of the account uses too stays (the inputs of agents from before the one-folder layout).
- A link is deleted as a link; what it leads to stays, and is printed. Nothing is deleted through a link.
- The Git copy of a memory on a server is never touched. Every branch of a memory is compared with it, and stashes, uncommitted changes and what
  `.gitignore` leaves out are named.
- While another file system is mounted in what goes, nothing is deleted. Nor is it when the agent, going on while the
  question is open, has made something that was not in the list or written to its memory.

A deletion that was cut off is finished by the same command: the declaration goes last, and a directory is renamed to
`.<name>.deleting` before it is emptied.

`uninstall` reads the settings of every agent first and refuses if it cannot read one, or if a service of Kitchen's leads to
an agent whose settings it cannot find. It also ends the services and backup schedules of agents whose folder was deleted by
hand. An agent in a folder of its own choice (`--dir`) is found by its service, by its link in `~/connectome`, which
`connectome install` makes, or if its folder is directly in `~`; the list says that one with none of these is not in it. Of the account go the `connectome` and `kitchen` commands (a `connectome` that is another program stays), `~/.local/share/connectome/.kitchen`, OKFy's working files in the temporary
directory, Bun's cache of translated programs (`@t@`), on macOS the privacy answers for Connectome, and the directories
that are empty then. With `sudo`, once every agent of the account is gone, it deletes `/opt/connectome` and on Linux `kitchen-store`, unless
another account of the computer has an agent or connectome-kitchen. Without `sudo` it does the rest, exits 1 (`E_SUDO`) and
prints the command for an administrator. On Linux it leaves Bun, Node, Codex and Python, which other programs may use, the
setting that lets the account's services run after logout, and the system journal; it says so.

## Retiring a deployed unit

Run `connectome remove --decl /absolute/path/to/agent.yaml` as the deploying account. This does not need the
template object, cook, a secret value, or network access. The declaration selects the user unit and
deployment paths; the deployed release and the engine's ownership manifest establish which files are
managed. A normally retired deployment reports `classification: deployed`, `confirmed: true`.
Running `remove` on a unit already absent is a no-op (`classification: absent`, `changed: false`, exit 0).

connectome-kitchen holds both the kitchen and deployment locks. Before its first stop it checks all unit artifacts and
the manager's loaded fragment and drop-ins, then fsyncs a private `<root>/kitchen/retire.json`. It only
stops an owned, active or activating invocation. After confirming inactivity, it removes the unit link,
enablement links, engine drop-in and `current`; it reloads and confirms that the manager shows
no fragment **of this deployment** and a positively stopped unit. This includes an inactive,
lower-priority same-name fragment that was uncovered by the reload. Only then does it remove its local-check drop-in, ownership record and locator. The unit's `.d` directory is
removed only if empty. Unrelated unit files are never retired.

After an interruption, rerun the same `remove` (`classification: partial`). It uses the journal even if
`current` and the unit link are gone. Before the stopped checkpoint, any new stop still needs the exact
proved fragment and drop-in set, no pending reload, and the same `InvocationID` and `MainPID`. After that
checkpoint, if someone started the unit, kitchen refuses instead of sending another stop. connectome-kitchen never
reloads to authorize a stop. Foreign bytes, targets or file kinds cause `E_UNIT_CONFLICT`; there is no
automatic adoption or replacement. On a late refusal, inspect `changes` and `remaining` along with the
manager and `retire.json` / `retire-step`. An incomplete initial journal is never
overwritten or replayed: the receipt names it and the checkpoint. Only after verifying
that it is a torn initial write and that no retirement effects occurred, move it aside
and retry `connectome remove`; otherwise restore the verified journal before retrying. If the manager
cannot confirm retirement (`E_UNIT`), the journal, local check and locator stay for inspection and retry. Do not edit the unit or start it during retirement;
kitchen's locks do not serialize external service-manager operations. If you manually deleted the deployment
without reconciling the engine manifest, `remove` can report it absent without repairing those stale records.

The receipt lists the retained locations: builds, engine state (only unit ownership rows change), runtime
data and state resources, the operator's secrets file, input store and cook checkout. For an instance whose
template is not read, the state and cook locations are their parent directories. **The retired build's private
`secrets.env` is kept** with the build. To discard it after confirmed retirement, run
`rm -- /absolute/path/to/the/retired/build/secrets.env` as its owner. **Connector secret files stay too**, under
`<root>/state/secret-files/` (the receipt's `retained.secret_files`): `remove` never deletes one, since nothing
proves a file there is still the one the engine wrote. It deletes their identity record instead, so nothing keeps
authority over those names, and the next `start` refuses any file it finds there and leaves it as it is
([Connector secrets](#connector-secrets)). Before starting again, inspect that directory and delete it as its owner. A
subsequent `start` of the same prepared release uses that retained build as a first start; there is no need to
rebuild it.

## Readback sections

- `readback.config`: `ok` or `red`, deployed request ID, policy, profile, effective recipe digest, template
  provenance, pins and lock facts, and the caller's independently computed release ID and match. An edited
  caller that names another release reports `matches_deployed: false`. If the caller cannot be resolved (for
  example, the template is gone from the input store), both caller fields are null and a reason is reported.
  The deployed checks still use the archived template and policy.
- `readback.running`: `running`, `stopped` or `other`, with manager properties and local-check uptake.
- `readback.state`: `ok` or `red` on the checks, `failed` on invalid copy/result, `not_read` when the
  manager has not positively confirmed a stop, or `unsupported` when undeclared. connectome-kitchen reports ownership
  metadata even when it cannot open any live resource files. For requested copies it also checks the origin
  and frozen digest; plugin values go under `state.template`.
- `readback.milestone`: `observed` means a verified stopped snapshot holds the record, not that live state
  changed or that notes or recall worked. A readable snapshot without a record is `not_observed`. Unreadable
  or unverifiable evidence is `unknown` (including stale, malformed, wrong-release and wrong-resource records).
  Like state, it is `unsupported` if undeclared and otherwise `not_read` when there is no positive stop.
  The evidence names the first declared readback resource, its copy inventory digest, the deployed release
  and the record, if any. Both readback hooks receive all declared copies and their digests;
  the milestone request's `resource` explicitly selects the entry the hook must use for the record.

A stopped unit is inactive or failed, with a dead or failed substate and MainPID 0, before and after copying.
A running unit's live resource files are not opened, except `sessions.json`, read to tell whether the conversation it
names is there (the red check `conversation` when it is not). Missing or ambiguous manager status is red. Copies
preserve modes, are verified against the live inventory, and are rechecked after every hook. A bad copy,
changed copy, or invalid protocol is red; a valid `unknown` answer is not. Readback exits 0 when every
performed check is green, regardless of `unsupported`, `not_read`, `not_observed` or a valid `unknown`.
Bundle-memory's `state` checks use verified copies of the pack and `data_dir`. Its diagnostic reads
the pack's DNA and policy, and parses framed session logs without opening the Chronicle store. Boundary fields
describe logged updates, not a reconstructed current branch or a verified Review milestone. The diagnostic
reads the known v1 framing with bounded readahead and no total log size cutoff. A state frame over 16 MiB or
a session with more than 65,536 logged Review slots yields a green `inspection_budget` diagnostic with no
template values. An oversized frame leaves uncertain only the semantic validity of Review heads in that
session at or before the last oversized frame; that frame could have superseded them. Later damaged heads
are still red. At the slot limit, new slots are not retained or checked for head validity; existing slots
still are. Framing, state-encoding tags and checksums are checked throughout, even for skipped frames.
Unreadable logs, detected damage, and unsupported formats are red rather than repaired. The existing
version-3 boundary record does not bind to a kitchen release, so the shipped plugin does **not** declare
`milestone`: it reports `unsupported`, never `observed` from those diagnostics.

## Operations

| Op | Effect |
| --- | --- |
| `new` | Pin a template in an instance; writes only the declaration. |
| `fetch` | Verify and publish inputs and provenance, not a build. |
| `plan` | Read-only: hashes every declared object, checks recipe, host and state ownership, runs declared template checks, and names the build. The engine's plan is deferred until a secrets file exists. |
| `prepare` | Transaction above, then cook checkout, private secrets file and engine `apply` with `phase: prepare`. No unit start. |
| `verify` | Read-only: input and recipe checks, host prerequisites and linger, engine build and current pointer, generic state and frozen checks, secrets-file names and permissions, declared template checks, local-check uptake once deployed, and network provenance. |
| `verify --local` | Read-only and no input store or engine call. Proves the release binding from the current build's spec and checks the archived template digest, then checks its effective recipe digest, local state, frozen digests, externals, the operator secrets file and the installed `secrets.env` (names only), and declared checks from the deployed plugin copy. Runs before the Host on every service start. |
| `start` | Binds one opened secrets source before the lock, runs verification under the lock, activates the prepared build (first start, same release or upgrade), never cooking. Gates every start on the blocking local check. |
| `readback` | Reports the deployed release, unit state, and declared readback hooks, which see verified copies only while the unit is positively stopped. Caller input failures explain why its release ID is unavailable; they do not stand in for facts about the deployment. |
| `login` | Bind or renew a stopped agent's private Codex subscription login. |
| `remove` | Retire managed unit artifacts; keep builds, secrets and state. |
| `version` | Print the CLI version and contract, with no declaration or writes. |

**Policy and Memory type** are read twice, and both must pass: the Host preflight's own text rules, unchanged, and the
same fields as structured data with exact membership. Each top-level frontmatter line must be a plain `key:`, a field
read may appear once, and its block must be in the strict YAML subset of the declaration reader (no anchors, aliases,
tags, block scalars, ambiguous scalars or duplicate keys); else the check is red as ambiguous. Then `write_policy` is
the string `proposals`, `direct.prefixes` is a list of strings with the members `core/` and `notes/` (`archive-core/`
is not one), there is no `direct.types`, and `types` in `meta/extraction-plan.md` is a list of strings with the member
`Memory` (`NotMemory` is not one). Extra members and other keys are allowed.

**DNA.** A pack may have no `dna/`, or an empty one. That has a digest of its own, which the recipe pins like any other; the other refusals
carry the Host's codes (`link`, `layout`, `empty`). The receipt words are kitchen's closed ones: the Host's messages
quote file names from the pack. A recipe with `gitPublication: true` needs no pin, and one that is there counts for nothing:
the Host uses a committed change of `dna/` from the agent's next window on, and keeps the DNA it has where a file can't be
used. There the check `memory.dna` only says which of the two it is, and is never red for it.

**Git identity.** `git.name` and `git.email` are required fields of the declaration, with no
default for Git state; a missing one is `E_DECL` (exit 2) before anything is read beyond the declaration. `prepare` writes them into
the NEW work tree's own `.git/config` only. The account's `~/.gitconfig`, the system configuration and the environment are
never touched, and an existing pack's configuration is never written. The check mirrors the Host's `checkEffectiveOkfyGitIdentity`. The environment is the unit's
(HOME, USER, LOGNAME, the manager's PATH, XDG_RUNTIME_DIR), filtered as `composeMcplChildEnv`, then agent-framework's
child allowlist, then OKFy's `git_env()`. Git is the one OKFy would run: `git` resolved in that environment's `PATH`
(absolute entries only; the Host's `runGitIdentVar` spawns plain `git`), not `tools.git`; none there is red. The check
is then `git -c user.useConfigOnly=true var GIT_COMMITTER_IDENT`, and the same for `GIT_AUTHOR_IDENT`, and both must be
exactly the declared `git.name <git.email>`. Another identity is red (it is not reported, and not repaired).

**The local check of every start.** `start` installs kitchen's own drop-in beside the engine's,
`<unit_dir>/<unit>.d/50-kitchen-local-check.conf`:

```
[Service]
ExecStartPre=<env> -i HOME=<home> USER=<user> LOGNAME=<user> PATH=/usr/bin:/bin LC_ALL=C <node> <installed-kitchen.mjs> verify --local --locator <root>/kitchen/unit-locator
```

`unit-locator` is a private 0400 record of the root, account id, agent and unit, published from private scratch with no replacement by
`start`. It is constant across releases. The local check reads it, follows `current` to a prepared build and
recomputes the request id from that build's strict `deployment.json` and the adjacent release binding. Any
binding, policy or spec mismatch is red (`unit.release`) before any other check.
The deployed declaration's home must be the effective account home or below it.
Changing the caller's inherited `HOME` does not select a different account home. A recipe mismatch is red
(`recipe`). The unit reads neither the caller's declaration nor the input store. On **every** start (including
boot, restart on failure or an operator's restart), a red check stops the unit before the Host. There is no build,
engine plan or Review in the local check. The drop-in is not an engine-managed artifact.

connectome-kitchen's engine runner only admits its own guard invocation, its exact adapter
argv during prepare, or the health argv declared by the validated lock of the
build used as the child's working directory. If a running release is restored,
its own lock supplies the expected health command. The guard has five modes:
read-only; restart-only (`start`); first start and stopped upgrade (also allow
start and stop of this unit); and remove (reload and stop of this unit, but no
start or restart). Its argv does not enter the release identity. The bundle's
reserved first arguments `--spec` and `__guard` select internal subprocess
protocols, not receipt-producing kitchen operations.

*Taken up, not just written.* Bytes on disk do not change what systemd runs: the manager keeps the definition it loaded
until a `daemon-reload`. So the local check counts as installed only when the manager confirms it, read through the
guard's read-only `show`: the drop-in is among the unit's `DropInPaths`; the unit's effective `ExecStartPre` holds
kitchen's command as a **blocking** command, that is a record with `path=<env>`, the full command above in `argv[]=`, and `ignore_errors=no` (the same argv with `ignore_errors=yes`, an
`ExecStartPre=-...` line of a later drop-in, does not count: its failure would not stop the start; nor does anything
an empty `ExecStartPre=` of a later drop-in has reset); and `NeedDaemonReload=no`. connectome-kitchen reads the property as
such records, whitespace around braces and `;` not significant; a value it cannot read so (a brace or `;` inside a
command line, a field without `=`, no `path`, `argv[]` or `ignore_errors`) is not counted as taken up: fail closed. `verify` and `readback` report `unit.local_check` red until then; `start` asks for the reload
whenever the check is not taken up (so a reload that failed, or one interrupted after the files were written, is asked
for again) and never lets the unit start, by kitchen or by the engine, before the manager shows it.
The blocking check is exercised against a stand-in manager; real-manager restart and reboot evidence is pending.

*connectome-kitchen's, and nobody else's.* The drop-in path is claimed with an ownership record,
`<root>/kitchen/local-check.json`: the digests of the bodies kitchen published there, the next one written before it is
published. Writing the record is an effect of `start` and is listed in its `changes` (`ownership record <path>`) the
moment it is written, even if publication fails. A first claim (nothing at the path) is published with a
no-replace rename. On first or same-release start, a file with exactly the body kitchen would write is recorded
as kitchen's, including on a running unit. A build upgrade requires an existing ownership record and matching
locator; it never adopts an unrecorded drop-in. **connectome-kitchen never replaces a
file at that path**: not an operator's drop-in, a directory or another account's file, and not a body kitchen itself
published earlier for another connectome install, Node or root either. connectome-kitchen cannot replace a file conditionally and
atomically (an operator saving it between kitchen's look and the rename would lose the edit), so each of these refuses
`start` with `E_UNIT_CONFLICT` before anything is written; the update of kitchen's own earlier body is the operator's
(below). A first start whose retirement kitchen confirms (next paragraph) removes the drop-in again: kitchen first renames it aside, to a name
the manager does not load, reads the renamed file, and deletes it only if its bytes are in the record; a file that is
not kitchen's is put back with a no-replace rename, or left aside and named in `changes` if something is at the path
again by then. The node, CLI and root paths must be plain (`E_HOST_PREREQ` otherwise).

*A first start that failed.* When the activation of a first start fails (the gate refused the engine's restart, or
the engine failed), the engine **attempts** a rollback: it removes `current`, then stops the unit and removes its
links. Right before that stop, the engine shows what the manager loaded under the name (the link on disk proves
nothing about it): the stop is sent only to the candidate's unit, loaded from its link, `90-connectome-env.conf` and
the candidate's `secrets.env`; a unit not loaded and stopped needs no stop. A unit loaded from another fragment by
then (or a manager that does not answer) gets no stop, and its links are left in place: the rollback failed and is
not confirmed. This proof, and the same proof before the stop of a unit renamed between releases, is the engine's on
purpose: the oracle's unit stops it unproven (a declared divergence, `CONTRACT.md`, `stable_launch`). That attempt
can itself fail (the manager refuses the stop, say), and the engine then reports "rollback recovery also failed". So a missing `current` is no evidence that the unit is gone. connectome-kitchen **confirms** the
retirement itself: no `current`, no unit link `<unit_dir>/<unit>`, no `<unit_dir>/default.target.wants/<unit>` (a
dangling link counts as there), and the manager confirms positive inactivity (`inactive` or `failed`, dead or failed
substate, and PID 0). Only a confirmed retirement removes kitchen's drop-in and the failed candidate's `secrets.env` (in either delivery mode,
and only with proof that the engine owns the build and the leaf is safe). The receipt gives `rollback.confirmed`,
`rollback.detail`, `local_check.kept`, and `rollback.secrets_env`: `removed` or `absent`, or a reason cleanup did
not complete (`not_owned`, `unsafe_environment`, `cleanup_failed`). The prepared build remains available for retry.
If retirement is **not confirmed** (incomplete or uncertain: a link left, the manager not answering, the unit active),
the candidate's environment is not removed (`kept_unconfirmed`), and the local check is **kept** so a later start of
the surviving enabled unit (a boot, an operator's start) still runs it before the Host. The operator must then
**inspect the remaining unit** (`systemctl --user status <unit>`, and the two links, as `rollback.inspect` names
them) and either run `start` again once the cause is gone, or retire the unit by hand (stop it, remove the two links,
`daemon-reload`). A dangling drop-in of a unit that is gone does nothing. Hand retirement leaves the
candidate's `secrets.env` behind. After the next confirmed successful `start` for this root, kitchen's
proven-build sweep removes that file if the build is no longer current. If you will not deploy this root again,
review and remove that private file yourself only once you have confirmed retirement.

The start gate also checks the loaded release. A manager can report the installed symlink itself as
`FragmentPath`, not its build target. connectome-kitchen checks the symlink on disk and requires the loaded
`90-connectome-env.conf` and the single non-optional `EnvironmentFiles` entry for this build's
`secrets.env`. Do not add or reset `EnvironmentFile=` in operator drop-ins; the symlink alone
cannot distinguish a previous definition still cached by the manager.

*Concurrency (residual).* The uptake and fragment checks and the manager's start are not a transaction, and the
removal of the drop-in renames it aside and reads it, but does not freeze it against a writer that already holds it
open: **do not edit the deployment root, the unit or its drop-ins, or `daemon-reload` the manager, while `start` or
its rollback runs**.

*Updating the local check* (the installation of connectome-kitchen, Node or the root moved, so the body kitchen would write changed;
`verify` says so in `unit.local_check`). The operator does it, under their own control:

1. `systemctl --user stop <unit>`, so no start runs with a half-updated definition.
2. Check that the file is kitchen's: `sha256sum <unit_dir>/<unit>.d/50-kitchen-local-check.conf` is one of the
   `sha256s` in `<root>/kitchen/local-check.json`. If it is not, it is someone's edit: keep it, under another drop-in
   name, and decide about it first.
3. Move it out of the drop-in directory (for instance into a 0700 backup directory); do not edit it in place.
4. `connectome start --decl <decl>` records and publishes the new drop-in without replacement, reloads the manager,
   checks uptake and starts the stopped unit. This also works when upgrading to a newly prepared build.
5. Run `connectome verify --decl <decl>` again. Before the update, only `unit.local_check` should have been red;
   now it should be green too.

### Start, rotation and upgrades

1. Use [`connectome update`](#updating-a-running-agent) to update an existing template deployment in one command.
   To do it by hand, edit `extends.commit` and `extends.sha256` to the published values;
   run `fetch`, `plan`, `prepare`, `verify`, then `start`, with the same `--decl`.
   Preparing a candidate does not change the deployed policy. Going back uses the same sequence with the earlier
   commit and digest; prepare reuses the earlier build, and its plugin judges any stack change in that direction.
2. An ordinary upgrade must keep the profile ID. A qualified [stopped binding switch](#switching-a-running-agents-binding)
   can select a different profile. If an explicit profile retains the same ID and version but has
   a different stack digest, the declaration is refused, unless it is `launch: stable` and of the same template commit:
   then the person changed a setting, such as turning a connector on, and the Host admission decides. Any other digest change needs the target template's check
   to approve that exact transition; unsupported, absent, irrelevant and negative results are not approval.
   Changing `agreed` after launch is a separate explicit policy change, allowed only while positively stopped.
   If the frozen list changes, an agreement under the new list is required. Where a template names nothing as frozen any more,
   a resource that is there keeps the list and the digest that it was made with. connectome-kitchen never reseeds or migrates state.
3. The deployed unit must be active or positively stopped, and the manager must show the deployed fragment.
   The locator stays byte-identical, as does the drop-in unless you follow *Updating the local check* above.
   connectome-kitchen reloads a stale manager view and refuses
   if the existing check still is not taken up. The engine installs the candidate, reloads and only then starts
   its unit. It never starts the old release on the way to the new one. Same-release starts also go through the
   engine: stopped units start after a reload even if nothing else differs; an unchanged running unit does not
   restart. Rotate credentials separately from a release upgrade, with a same-release `start`.
4. If activation fails after writing the candidate environment, kitchen confirms rollback against the previous
   pointer, fragment, expected active or stopped state, and local-check uptake. If the previous unit was stopped
   and the manager shows the candidate fragment, rollback stops only that unit and confirms inactivity and that
   its sampled main PID is gone. If the candidate reload did not complete and the manager still shows the previous
   fragment positively stopped (`MainPID=0`), rollback needs no stop. In either case kitchen restores and reloads
   the previous definition **without** starting it. For a foreign fragment, or a previous fragment that cannot
   be proved stopped, kitchen sends no stop and leaves rollback unconfirmed. The failed candidate's proven
   private environment is removed only after confirmation; you can then retry `start`. A failed same-build
   rotation retains its restored old bytes. If rollback cannot be confirmed, kitchen exits 1, keeps the
   environments and reports what to inspect; do not blindly retry.
5. After confirmed success (target pointer, loaded fragment, active unit and blocking local check), kitchen
   sweeps `secrets.env` from noncurrent builds proven by the engine ownership manifest, their prepared markers
   and their kitchen release bindings. It pins the build directory, verifies the leaf without following links,
   unlinks only a proven file and fsyncs the directory. Foreign builds and directory links are listed as
   `not_owned`; unsafe leaves and cleanup errors are reported, never repaired. This sweep also heals an
   interruption between rollback and cleanup.

**Linger.** After the no-write preflight is green, `prepare` runs
`<tools.sudo> -n <tools.loginctl> enable-linger <user>` if needed, even for `mock`. It checks
that Linger is now `yes`; otherwise it refuses with `E_SUDO`. `plan` only describes the step;
`verify` and `start` require Linger=yes.


## Updating a running agent

```sh
connectome update --decl /path/to/agent.yaml --plan-only --human
connectome update --decl /path/to/agent.yaml --human
connectome update --decl /path/to/agent.yaml --to <previous-commit>
```

**An agent that a release's install command set up** has a `bundle:` source: its template comes in the release's archive.
For it, `connectome update` alone (no `--to`, `--bundle`, `--model`, `--binding`, `--answers`, `--plan-only` or
`--secrets-fd`) asks GitHub for the releases of the repository that the newest release in `/opt/connectome/releases` names (`repository` in its `RELEASE.json`), and runs the `install.sh` of the newest one for this agent
where that release is newer, is another build of the same name, or is one whose update was cut off. An agent on a final release is offered no candidate (`-rc.`).
 The installer shows what would change, and asks. It never
goes back to an earlier release. It needs a terminal, and refuses with nothing changed without one, or when it is typed in
the agent's own Shell: an update stops the agent, and the command with it. The rest of this section is for the other sources,
and for `--bundle`.

Use the same instance declaration and template source as the deployed release.
For a `bundle:` source, rollback offline needs `--bundle` media carrying the target release at
`refs/heads/<channel>` and a current state compatible with it ([Rollback](prebuilt-host.md#install-a-then-update-to-b)).
By default, `update` follows the source's current `HEAD` like `new`.
`--to` takes a full lowercase Git commit ID (40 digits for SHA-1 or 64 for
SHA-256), or a retained 64-hex build ID, not a branch, tag or abbreviation. connectome-kitchen fetches the exact commit
in isolated Git scratch, validates `template.yaml` and computes its SHA-256.
If that reference and CLI pins/selection match both the deployed release and the declaration,
the receipt says `changed: false`; nothing is written or started. If only
the deployed release matches, apply realigns the declaration to it with the
same atomic compare-and-replace. The receipt says `changed: true` and
`declaration: "target"`, and `--human` reports "declaration realigned to the
deployed release". connectome-kitchen checks the target template bytes but skips the
deployment lifecycle, including `verify` and `start`; the running agent is
not restarted. If Git cannot supply the target, the receipt names the
fetch failure with `E_FETCH`.

**Use only a template source you trust.** Following `HEAD` trusts its latest
contents, not just the commit you last installed. An explicit commit avoids
following `HEAD` but does not authenticate its author. Even `--plan-only` can
run the target's pinned plugin. This is trusted code, not a sandbox.

The receipt compares the deployed policy with the target: changed Host, Bun,
Node and Cook pins, Host package pins, MCP connector names and external
launcher pins, plugin, profile ID/version/stack digest, and template and
effective models, binding IDs, providers and logical credential slots. It does not
quote secret values. An ordinary update keeps the deployed binding and effective
model on an explicit-table template. `--human` also renders the summary and any
refusal reason on stderr.

When a legacy template adds a model table, an entry can adopt the deployed
`legacy` or `legacy-api-key` route. The entry must allow the deployed model
and have the same provider, credential slots, declared CLI policy, and
plugin/profile policy. Run `update` without `--model` or pass the same model.
connectome-kitchen reports mismatches if no entry qualifies. If several qualify, use
`--binding <id>` to select one without a prompt, or use `--interactive`.
Adoption is a plain update, not a switch: it can run while the agent is active,
keeps existing credentials, frozen CLI pins and Codex home, and records the new
binding ID in the release and lock and the ID change in the diff. connectome-kitchen records
`agent.legacy_storage: true` in the agent declaration to keep its existing
credential and Codex paths on future runs. Do not edit that field to move storage.
To undo adoption, use `update --to <pre-adoption build ID or commit>`. The
implicit route must still match the deployed provider, model, credential slots,
CLI policy and plugin/profile; connectome-kitchen reports any mismatch and leaves the
deployment unchanged. This is also a plain update: it keeps the same secrets
file and Codex home with no credential collection or switch preflight. The diff
shows the return to the implicit binding ID, and connectome-kitchen clears
`agent.legacy_storage`. A binding that did not retain legacy storage cannot
roll back to an implicit route this way.

#### Switching a running agent's binding

Preview the exact selection, stop the old unit cleanly after Review and all writers
have quiesced, and then apply the same selection:

```sh
connectome update --decl /path/to/agent.yaml --model example-responses --plan-only --human
systemctl --user stop connectome-my-agent.service
connectome update --decl /path/to/agent.yaml --model example-responses --interactive
```

`--plan-only` for a binding switch shows the diff without opening state under the
new route. If more than one entry matches, pass `--binding <id>` to select
non-interactively. A switch still needs a different explicit `--model`.
Apply checks that the old unit is inactive, with the deployed fragment and
current pointer, a successful result, control-group shutdown, and no
main/control PID or pending systemd job. It rechecks the same monotonic stop
timestamp through the activation gate and refuses if the stop interval changed.
Keep the unit enabled; it must have stopped at least once since the user manager
started so that the manager can report a stop timestamp.
connectome-kitchen never stops the unit for you or checks for writers outside its cgroup:
the operator must keep those writers and Review quiescent through activation.
Do not edit the binding in place to switch a deployed agent. The target's optional
`switch_from` list names allowed predecessor binding IDs; an empty list denies every
switch. Plugin-free templates have no plugin-held state. If neither route has a
plugin, `switch_from` is the template author's authority to permit the pair;
if the list is omitted, the profile must be unchanged. A disallowed pair is `E_DECL` before any stop or credential
prompt. If either route has a plugin, every distinct deployed/target plugin
policy must also declare and approve `switch_preflight`; a missing hook
does not support switching. There is no force option. The shipped
bundle-memory plugin does not yet provide this hook, so its binding switches
are refused until it can prove Review has settled.

The switch preserves state paths, resources and frozen agreements. Before
changing anything or collecting credentials, connectome-kitchen calls `switch_preflight`
on the stopped release. The plugin receives
`{protocol, hook: "switch_preflight", from, to, config, paths: {data_dir, state}}`:
binding IDs, the pinned plugin config and the authoritative state paths.
It returns `{protocol, hook: "switch_preflight", status, reason?}`: only
`ok` permits a switch. `refused` and `unknown` require a short printable
reason and are reported without changing the deployment. This hook uses
Node permission limits: file reads are allowed at the state paths and can
follow symlinks there, including links to targets outside state. Network
access (including loopback and `fetch`) and signals remain available. File
writes, subprocesses, workers and native add-ons are blocked. This is trusted
code with Node permission limits, not a sandbox.

connectome-kitchen does not reseed, re-agree DNA, reset frontiers or project history;
a preflight-approved pair still has to pass the target's ordinary checks. When the target
declares a check hook, its verify request includes
`binding_switch: {from, to}` and the new agent's binding, provider and model.
The check runs before start and is repeated at the activation gate. Readback
uses the deployed binding's pinned plugin and capabilities, not the old route.
The update receipt records `previous_binding` and `target_binding`.

Apply asks again for the new slots, even if the target has been used before.
Use `--interactive` for hidden entry or `--secrets-fd` for an exact map of the
new slots; entering a local Codex binding requires interactive login.
New credentials remain in a separate target source if activation fails; the
old source and the old release's state identity are not replaced.

Rolling back a **successful** switch is a reverse switch, not an ordinary
template rollback. Preview and stop as above; use `update --to <old-build-id>
--model <old-model> --binding <old-binding>` and supply fresh credentials.
Allow that reverse pair in the old route's `switch_from` (it must name the
current binding), and satisfy the same preflight and local checks. If the
retained template has no model table or its declared route does not allow
the reverse switch, that build cannot be restored this way; use a template
revision that declares and authorizes the old route.

When moving to a different pinned template, update refuses with
`E_DECL` and `required_prompts` if required fields on the target template
are missing or invalid in the instance. An inherited model or parameter
default does not count as an instance answer. Edit the instance to supply
the listed values, or run `update --interactive` on a TTY to answer missing
model, Git identity or settings questions. Update does not interactively
change placement, identity of the unit or tool paths. No new secret names
or values are prompted by update; use the ordinary secrets source. A
preview can ask the same questions but discards the answers, unless
`--answers <absolute file>` names a file for them: a JSON mapping of prompt keys to
answers. Valid answers in it are not asked for again, and those given at the
terminal are added to it, so the same file given to the update after its
preview carries them over. A key that the update does not ask for is refused.

- **Preview:** connectome-kitchen stages candidate inputs in disposable private scratch
  and runs `plan`, not `prepare` or `start`. It writes no declaration, live
  store object, deployment metadata or numbered receipt; only an optional
  `--receipt` output is kept. The plan's top-level request ID names the real
  candidate; `preview_inputs: true` means its nested engine plan read from
  scratch paths because the live inputs were not yet staged. If the target
  is already deployed, preview only checks the target bytes and leaves the
  declaration alone, even if its pin differs.
- **Apply:** Under the deployment's kitchen lock, the CLI checks the same
  profile/stack transition required by `start` before writing the declaration.
  It replaces just the `extends.commit` and `extends.sha256` scalars, preserving
  the rest of the bytes, file mode and ownership. An interactive apply that
  collected answers also writes those fields and re-encodes the instance as
  JSON, with other values unchanged. connectome-kitchen warns on stderr before this
  removes YAML comments. Use a real, single-linked
  file of this account, not writable by group or others. The atomic replace
  requires Linux `renameat2` exchange. connectome-kitchen refuses if the file changed
  since it was read. Do not edit the declaration or replace its parents
  during the update; the lock coordinates kitchen, not arbitrary editors.
- **Activate:** The CLI runs `fetch → plan → prepare → verify → start`, and
  `start` rechecks the transition. Use `--secrets-fd <n>` as for `start` when
  the secrets file is empty and a descriptor supplies the values. Every
  declared state resource and `DATA_DIR` must already exist; update does
  not initialize, migrate, or reseed state. Earlier builds are retained.
- **Failure:** A failed step before activation or a confirmed activation
  rollback restores the original declaration bytes, provided the file still
  matches the candidate. Verified inputs, build records and other completed
  effects are not undone. If activation or rollback is unconfirmed, connectome-kitchen
  keeps the candidate and reports what to inspect. If an unrelated edit
  races the restore, it is not overwritten; inspect the receipt and compare
  the declaration with the deployed `current` before retrying.

**After an interruption:** The declaration may already name the target
while `current` still points to the previous release; the file is not
partially written. Check `current` and the service manager if activation
is uncertain. For an agent of a release's install command, run that command again: it goes on from there (`connectome update`
alone does the same where that release is the newest). For the others, re-run `connectome update --decl /path/to/agent.yaml` to finish
toward the source's current HEAD (add `--to <target-commit>` to retry the
same commit if HEAD moved and the template does not track CLI latest; for a tracking template, use a retained build ID), or use `connectome update` with the same
`--decl` and `--to <previous-commit>` to go back. An interrupted run does
not have a numbered `update` receipt if it stopped before writing the
aggregate receipt; a numbered `fetch` receipt may already exist.

An interruption or an unconfirmed exchange can leave a private
`.kitchen-declaration-*` directory beside the declaration. Its
`declaration` file holds the displaced bytes after an exchange (the
original bytes when publishing the update), or the staged bytes if the
exchange had not taken place. A `~/.kitchen-update-*` directory in the
declared account's home may hold disposable preview or transition inputs.
Once no update or helper is still using them, inspect the exact
directories from the interrupted run and save any declaration backup you
need in a private location. Then remove those scratch directories, not the live
declaration or deployment; do not use a wildcard to remove them. connectome-kitchen
does not automatically remove scratch left by prior runs.

The aggregate receipt records `previous_extends`, `target_extends`, each
attempted step (`steps`), `failed_step`, and `declaration` (`original`, `target`,
or `other` for a concurrent change or an unrecognized file). It keeps a
numbered `update` receipt when there were changes. A new Git observation
still has its normal numbered fetch receipt. Don't point `--receipt` at
the declaration. To deliberately go back, give `--to` the earlier commit:
`prepare` reuses the earlier build and the earlier plugin judges any stack
change in that direction. A deliberate `--to` round trip restores the two
pin values, but may retain added quotes. Byte-exact restoration applies
to failure before activation or confirmed rollback, as described above.

## Agent CLIs and Codex login

An `openai-codex` subscription route without a policy needs no CLI:
connectome-kitchen [signs in](#friend-flow-one-subscription-login-per-agent), and the
Host renews the login itself (`src/chatgpt-auth.ts` there). A Host of before
December 2026 runs `codex app-server` for that. The template of such a Host
must declare a Codex policy; without one its agent installs, but cannot reach its
model. For example:

```yaml
agent_clis:
  codex:
    source: auto
    min_version: '0.172.0'
    pin: {track: latest}
```

The Host calls Anthropic and OpenAI Responses directly with the declared
credentials. These routes do not fetch, provision, record, or log into a CLI.
Remove `agent_clis.claude`, `tools.claude` and `cli_pins.claude` from old declarations: they are
rejected with `E_DECL` because the Anthropic route does not use Claude Code.
A Codex policy on a non-subscription route also fails with `E_DECL`. To use
Anthropic, select a model allowed by the template's Anthropic binding (or use
a legacy Anthropic template).

- **`system`:** use an existing CLI; optionally require `min_version`. No pin.
  **`pinned`:** always use the pinned CLI. **`auto`:** use the system CLI if
  its reported stable version meets the required `min_version`; otherwise use
  the pin. `pinned` and `auto` require a pin. Version comparisons are numeric,
  not lexical. System discovery uses the normal fixed systemd executable search
  directories, not your inherited shell PATH. To choose a trusted executable
  elsewhere, set the instance's `tools.codex` to its absolute
  path. connectome-kitchen records and invokes the resolved file; supported Codex npm
  launchers are resolved to their native payloads rather than hashing the JS wrapper.
  If `auto` rejects a system candidate or finds none, the plan and prepare receipts
  give the first relevant system rejection in `agent_cli_system_skips`, keyed by CLI:
  `size`, `permissions`, `ancestors`, `unparseable-version`, `below-minimum`,
  `not-found`, `changed` or `unusable`. The reason is not part of the build identity.
- **Exact pin:** `version` and the archive SHA-256, with an optional HTTPS
  `url` or template-relative `input` for a mirror/staged archive. With
  neither, connectome-kitchen uses the exact public npm tarball. The supported packages
  are the Linux x64 native variants of the [OpenAI Codex npm package](https://www.npmjs.com/package/@openai/codex)
  (the `<version>-linux-x64` npm version). Fetch verifies the archive
  like the other inputs. connectome-kitchen extracts only the native executable at the
  expected member path in a gzip-compressed USTAR or GNU tar without extended
  headers. It streams the archive and native member, with separate 1 GiB
  limits for the compressed archive and executable, and a 2 GiB ceiling for
  the expanded tar. It does not run npm lifecycle scripts, install the
  JS launcher, or provision auxiliary Codex resources. Prepare checks the
  executable's reported version. This is not an installation of the full
  interactive coding environment.
- **`track: latest`:** `new`, first `install` or an unqualified `update`
  may read the npm dist-tag, verify the versioned native archive against npm's
  SHA-512 integrity, and freeze the version and archive SHA-256 in the instance's
  `cli_pins`. This is trust on first use of the registry; review the result.
  Subsequent fetches use the frozen digest, not the tag. Prepare never
  resolves a tag or downloads CLI inputs. Cook can still reach registries when
  `build.network: public` (O6); this is not a guarantee of offline builds.
- `update --plan-only --human` shows frozen pin changes (for example,
  `codex 0.172.0 → 0.173.0`) and the CLI selection without changing the
  instance or the live store. Apply resolves the tag again, so recheck its
  receipt if the tag moved between preview and apply. A new CLI pin can make a
  new build even when the Git commit did not change. Edits to `cli_pins` can
  re-encode the declaration as JSON (YAML comments are not kept).
- `update --to` uses a retained release's exact frozen pins and selection, not
  today's tag. If several CLI versions or selections were built from one
  commit, use the retained build ID shown in the ambiguous-commit receipt.
  A system CLI is **outside connectome-kitchen's control**. The prepare receipt and
  `connectome.lock` record its resolved path, version and executable SHA-256
  with `reproducible: false`. They do not capture its libraries or mutable
  dependencies. Verify flags changed or missing executable bytes, and rollback
  cannot restore a changed system CLI; it refuses rather than calling the
  replacement the old build's binary.

### Friend flow: one subscription login per agent

For a ChatGPT subscription, select an `openai-codex` binding without the gateway's
secrets (or use a legacy Codex template). Install as the agent account
in a terminal:

```sh
connectome install --from <template-source> --dir "$HOME/my-agent"
```

After reviewing the pins and answering the setup questions, choose a method in
**Bind credentials**:

1. **Device-code (default).** Once the build is prepared, connectome-kitchen asks
   `auth.openai.com` for a code and shows it with the page to type it on. It waits
   up to 15 minutes, then writes the login to the agent's `auth.json`. An earlier
   login of the agent stays until the new one is written. Continue only if you initiated the login; do not share the code.
2. **Import `auth.json`.** Only for transfer of a dedicated ChatGPT login.
   Codex refresh tokens are single-use and rotate: two clients using copies
   can revoke the entire token family. connectome-kitchen asks you to acknowledge this
   explicitly before it copies a private 0600 file. Stop using the source
   profile and all other copies. Do not copy the login into multiple agents.
3. **API key (legacy templates only).** Explicit tables offer OpenAI Responses
   through the model choice. For legacy templates this selects the Host's `openai-responses` provider and collects
   `OPENAI_API_KEY` together with the template's own slots at the hidden prompts
   (or from an explicit `--secrets-fd`). This explicit switch opts out of the template's inherited
   Codex policy, bypassing CLI pin lookup, provisioning, and login.
   For unattended setup of this route, set `agent.auth: api-key` in the instance
   or `agent.auth: api-key` as a dotted field in the install answers mapping.
   Use a model supported by the OpenAI Responses API. Rotate this key via the
   ordinary private secrets source and restart, not via the Codex login command.

connectome-kitchen sets `CODEX_HOME` in the managed service environment, and
`CODEX_BINARY` where the template has a Codex policy. The Host reads and renews
`auth.json` in that home; the file keeps the Codex CLI's own format, so an agent
stays signed in over an update from a Host that ran the CLI, and over the way
back. The install signs in so that an operator can authorize before the Host
starts. An inference-gate configuration using `CODEX_GATE_TOKEN` does not use this
login.

The home is `<paths.state>/codex-home`, a distinct, deployment-owned 0700
directory. connectome-kitchen does not read or reuse `~/.codex` by default. The login
file is secret state, not a build artifact: no contents in receipts, unit env
files, logs or readback copies. The one-time device code is only displayed
in the terminal. `remove` keeps the home, including `auth.json`. A rollback
changes the executable and release configuration, not the current login.
A reinstall with the same deployment root and `paths.state` reuses that login.
To discard it after a confirmed removal, delete just that
agent's `codex-home` directory (and any private copies you no longer need).
These are local cleanup steps; for server-side revocation use the account's
session controls. Do not log out of or delete your personal Codex home by mistake.

To re-authenticate, stop the agent (`systemctl --user stop <agent-unit>`),
run `connectome login --decl "$HOME/my-agent/agent.yaml" --human` in a terminal,
and restart the agent after status is confirmed. Do not start the unit
out of band during login. At a first unattended install, if there is no
private login yet, install stops before start with a prepared build; use
this same login command, then resume `install --decl`. If a newer CLI
changes the device-output format, connectome-kitchen refuses rather than relaying raw
child output; use a supported pin or explicitly import a dedicated login.

`connectome login` reports that there is nothing to log into for deployments
without a local Codex subscription. Rotate their credentials using the
ordinary secrets source.

## Secrets and live mode

Declare logical environment names on each model binding (or in `agent.secrets`
for standalone and legacy templates).
Names are uppercase environment identifiers, excluding the process, loader, systemd and connectome-kitchen namespaces
and the names forwarded in the unit environment (for example `PATH`, `HOME`, `NODE_OPTIONS`,
`LD_PRELOAD`, `XDG_RUNTIME_DIR` and `DATA_DIR`), and the five names the stable unit unsets
(`MCPL_AGENT_OVERLAY_FILE`, `BASH_ENV`, `SHELLOPTS`, `BASHOPTS`, `PS4`: the launcher sources `secrets.env`
after systemd removed them, so a secret under one would give it back to run.sh's bash and the Host). This holds for
every agent secret, connector token, and secret file name and environment name, so a release prepared before the
rule is refused at its next prepare, start, update or verify before its `secrets.env` is read. Under stable_launch the engine
refuses such a direct or file environment name too, before it plans, writes or reads `secrets.env`.
`remove` alone still reads such a declaration (one an earlier connectome-kitchen release accepted), so a deployment that already
holds one is retired with its unchanged declaration; the reservation refuses activation, never retirement.
Reserved names are `E_DECL`; `agent.mode` and
`--mock` are not accepted.

The effective secrets path (`paths.secrets_file`, with `.binding-<id>` appended
for an explicit model binding) must be a real, single-link 0600 file in a real 0700 directory, both of this account.
Its strict UTF-8 JSON object has exactly the declared names (`agent.secrets` and the
[connector secrets](#connector-secrets)). Each string value is 8–8192 UTF-8 bytes,
with no NUL, CR or LF. A value that is only written to a connector secret file may also contain LF. Input is capped at 64 KiB. `prepare` creates `{}` if the file is absent.
Receipts report `secrets_file.values` (never the values themselves):

| File | Status | At start |
| --- | --- | --- |
| Exact declared names and usable values | `file` | Use the file; a descriptor is refused |
| `{}`, names declared | `descriptor_required` | Supply `--secrets-fd <n>` (or let `install` ask for the values) |
| `{}`, no names declared | `none` | Do not supply a descriptor |
| Unusable file | `invalid` | Refuse with `E_SECRETS` |

`verify` and `prepare` accept the descriptor placeholder before any descriptor is supplied.
For descriptor mode, feed the JSON object through a pipe or socket, or open a regular file as the
descriptor; the filesystem mode rules above apply to path-based inputs. A terminal, directory, closed
descriptor, stdout or stderr is refused. Use a blocking descriptor: a nonblocking read that returns
`EAGAIN` is refused as `E_SECRETS` (`descriptor`). Close the writing end to signal EOF. Do not pass both
ends of a socket to connectome-kitchen: if the peer's write side stays open, connectome-kitchen can hang waiting for EOF.
`--secrets-fd` is accepted by `start`, `update` and `install`; other ops refuse it as `E_CONTRACT`. In particular,
`start --secrets-fd 0` is for piped input, not interactive terminal input. Do not put values in the
command or shell history.

connectome-kitchen replaces its inherited environment with the effective account's `HOME`, `USER`, `LOGNAME`,
fixed `PATH=/usr/bin:/bin` and `LC_ALL=C`, and the user-manager runtime directory and bus under
`/run/user/<uid>`. It closes the supplied descriptor and replaces fd 0 with `/dev/null` before any child
runs. The install and interactive update interviews use a separate terminal
handle, not the inherited fd 0, and close it before the lifecycle. A plugin gets
a fresh protocol pipe carrying only its request, never the input descriptor. Engine
and plugin requests contain names only. This is not a sandbox or protection from shell or loader configuration
that runs *before* the CLI enters. Node has no supported atomic replacement for fd 0 from JavaScript,
and Node's startup system-CA loader can open descriptors on a background thread. All kitchen ops refuse
`--use-system-ca` (in `NODE_OPTIONS` or on Node's command line) and `NODE_USE_SYSTEM_CA=1` with
`E_CONTRACT` before touching fd 0. Unset the flag to run kitchen. This does not disable `fetch`'s own
system-trust setup after startup or change Git's normal TLS verification.

For every unit start, systemd passes its `EnvironmentFile=` to both the Host and the root-maintained
`env` wrapper; `env -i` clears it before executing `verify --local`. The checker reads the installed
file separately to verify exact names and private modes. On activation, a bad installed `secrets.env`
refuses with `E_ENVIRONMENT_FILE` instead of being followed or overwritten. File mode and descriptor mode
both leave the current build's `secrets.env` at 0600 so the unit can restart. Descriptor mode avoids
keeping an operator file with values, not writing them to disk altogether. See the confirmation and
cleanup rules above for failed starts and superseded builds.

**Recovering from `E_ENVIRONMENT_FILE` on a deployed build.** Neither `prepare` nor `start` repairs a missing
or invalid installed file. Stop the unit (`systemctl --user stop <unit>`) and confirm it is stopped before
repairing the build that `<root>/current` points to. Restore a known-good `secrets.env` for that build, or
recreate it as the service account. In the private build directory, stage a new 0600 regular file with
one `NAME="value"` line per declared name, each terminated by a newline. Inside a value, escape a
literal backslash as `\\` and a literal double quote as `\"`. For no declared names, use an empty file.
Do not put values on a command line or follow an unexpected link. Rename the staged single-link file
into place as `secrets.env`, run `connectome verify --local --decl <decl>`, then retry `connectome start` with the
usual file or descriptor input once verification is green.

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

### Connector secrets

`connector_secrets` (a template field, like `externals`) gives a recipe server the secrets it needs at start, by
name. Values stay in the [secrets source](#secrets-and-live-mode) and never appear in the recipe, the declaration,
the lock, receipts or logs. Each key is a server of the recipe's `mcpServers`:

```yaml
connector_secrets:
  telegram:                     # a declared external (stdio)
    files: [{secret: TELEGRAM_BOT_TOKEN, env: TELEGRAM_BOT_TOKEN_FILE}]
  terminal:
    files: [{secret: TERMINAL_SESSION_TOKEN, env: SESSION_SERVER_TOKEN_FILE}]
  zulip:
    files: [{secret: ZULIPRC_CONTENT, env: ZULIP_RC_PATH}]
  mcpl:                         # a websocket MCPL server, not an external
    token: MCPL_SERVER_TOKEN      # recipe: {"url": "wss://…", "token": "${MCPL_SERVER_TOKEN}", "tokenTransport": "header"}
```

- `files` is for a declared external only. Each `{secret, env}` is one of the engine's `secret_files` records. On
  `start` the engine writes the secret's value to `<root>/state/secret-files/<env>`, a regular file of the
  account with mode 0600 in a 0700 directory. The unit environment (`secrets.env`) gets the env name set to
  that path, not the value. The server's recipe entry must reference it as exactly
  `"env": {"<env>": "${<env>}"}`. A binding whose env name that server does not reference, or whose server is
  not a declared external, is refused. Another server that references `${<env>}` is refused too.
- `token` is for a websocket server that is **not** a declared external. Its recipe entry has a `ws://` or
  `wss://` `url` with a host and no user information, as the WHATWG URL parser (the runtime's) reads it; no
  `command`, `args`, `env` or `source`; no `transport` other than `websocket` (the framework picks the transport
  from an explicit `transport` before the url); no `#` fragment, which the framework's dial refuses; no `protocol`
  (a network server's family is its url's) and no `credentialRequired: true`, which forbids a static token; no
  `access`, whose identity credential the Host would dial with instead of the declared token;
  `"token": "${<NAME>}"` exactly; and `"tokenTransport": "header"` exactly, with no `token` parameter in the url.
  The token then goes only in the upgrade request's `Authorization: Bearer` header, never in the url: at the pinned
  agent-framework an absent, `null` or `"query"` mode appends it to the url as `?token=`, and any other value is
  refused by the framework, so connectome-kitchen refuses all of those. The bound token value must be one a header carries as
  configured (printable ASCII, no space at either end, the framework's own rule); another value is refused before
  any Host starts (`E_SECRETS` `route`, and a red `secrets.env` in `verify --local`). These are refused (`E_RECIPE`) without quoting the url or field. The secret goes into the unit environment directly. connectome-kitchen does not resolve
  the reference: the Host does at start, as for a connector's `${NAME}` env reference. A literal token, another name, or a token with anything else (`"Bearer ${...}"`) is refused.
- Every secret and env name is a valid, non-reserved secret name ([Secrets and live mode](#secrets-and-live-mode)).
  Each is declared once and does not occur in `agent.secrets`. A token and a file binding's env name go into the
  Host's own environment, so neither may be a name the Host passes to **every** stdio child whatever its recipe
  `env` says, or one it reads itself: the pinned agent-framework's default child environment (`PATH`, `HOME`,
  `DISPLAY`, `TMP`, `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`, the TLS bundle names, `LC_*` and the rest of its
  `CHILD_ENV_ALLOWLIST`), `AGENT_TIMEZONE` and `DISCORD_SUPPRESSED_REACTIONS_BASELINE`, which the Host and framework
  set over a child's env, and the names the pinned Host and framework read from their own environment, directly or
  through a helper handed it: provider keys and endpoints, `CODEX_GATE_TOKEN` (the Codex gate credential),
  `SLEEP_PRIVILEGED_FILE` (the wake gate's privileged-user list), `MCPL_AGENT_OVERLAY_FILE`, `GATE_TELEMETRY`,
  `NO_UPDATE_NOTIFIER`, `ALL_PROXY`, `DEBUG_CONTEXT`, `SUPPRESS_INFERENCE_FAILED_MARKER`, `AGENT_FRAMEWORK_WS_URL`,
  and every `AWS_*` (Bedrock), `ANTHROPIC_*` (the Anthropic SDK) and `CODEX_*` (the local Codex app-server) name.
  Otherwise every connector would receive another's token or path, or the Host would use it for something else.
  (A file binding's `secret` name is not in the Host's environment and may be any of these.) A declared external
  server key has `files`, and a websocket server key has `token`.
- With `connector_secrets` declared, each `agent.secrets` name of the selected route (a model binding's, or the
  implicit api-key route's) goes into the same Host environment, so it may not be a name every child receives (the
  list above, first part), nor a Host-read name other than an input of its own provider: `anthropic` takes
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` and the two `ANTHROPIC_OAUTH_*` settings;
  `openai-responses` `OPENAI_API_KEY` and `OPENAI_BASE_URL`; `openai-codex` `CODEX_GATE_TOKEN` and `CODEX_BASE_URL`;
  `openai-compatible` `OPENAI_COMPATIBLE_API_KEY`; `openrouter` `OPENROUTER_API_KEY`; `bedrock` `AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_REGION` and `BEDROCK_BASE_URL`. So `DISPLAY` or
  `AGENT_TIMEZONE` is refused, and `ANTHROPIC_BASE_URL` on an `openai-responses` route; other names (a tool's
  token) are not restricted. Without `connector_secrets`, `agent.secrets` is unchanged.
- With `connector_secrets` declared on `openai-codex`, the Codex Gate takes `CODEX_GATE_TOKEN` and `CODEX_BASE_URL`
  **together**: declaring only one of them is refused (`E_DECL`). A token without its base URL stops the pinned Host,
  and a base URL without a token selects the local Codex login (see [the Gate route's boundary](#the-codex-gate-route-what-is-isolated)).
  Each bound Gate value must also be present as the pinned Host reads it: the Host trims each value and treats an
  empty result as absent, and with the token absent it starts the local Codex login instead of the Gate. So a value
  that is empty after `trim()` (spaces, tabs, no-break or ideographic spaces) is refused before any Host starts:
  `E_SECRETS` with reason `route` at `plan`, `prepare` and `start`, and a red `secrets.env` check in `verify --local`,
  which runs before every unit start. connectome-kitchen never lets a bad Gate value switch the provider; it fails closed.
- `CODEX_BASE_URL` is supplied through the secrets source like `agent.secrets`, but it is **not a confidential
  value**: it is the Gate's route address, declared explicitly by name, and the pinned Host shows it whole. The Host
  names the endpoint in its credential source (`openai-codex via <CODEX_BASE_URL>`), and on an auth failure (401/403)
  that name goes into the auth-rejected message and the ops alert's data, which the framework writes to
  `failures.log` and its traces. connectome-kitchen keeps it out of its own receipts and logs, but cannot keep it out of the
  Host's diagnostics. So no credential may ride in it: with connector secrets declared, the Gate base URL must be
  an absolute `https://` or `http://` URL in printable ASCII without spaces, with no userinfo (no `@` at all), no
  backslash, no query and no fragment (no `?` or `#` at all, even empty). Anything else is refused like a blank Gate
  value (`E_SECRETS` `route`, and a red `secrets.env` in `verify --local`). Its **path must not contain a secret or a
  private identifier** either; connectome-kitchen cannot tell a path segment from a token, so that part is the operator's.
- Every other credential-named env name or field, and every other `${...}`, is still refused (`E_RECIPE`).
  The one exception for a declared reference is matched by its structural member path (`mcpServers` → server →
  `env` → name, or → `token`), so no other key, however spelled, gets it.
  With `connector_secrets` declared, no recipe server may set `inheritEnv: true`. So a server gets only the names
  its own recipe entry references (through the Host's filtered child environment), and a server that is not
  named here gets nothing.
- The Host takes a server whose id its working directory's `mcpl-servers.json` also defines from that file: the
  recipe then overrides only some fields, not `env`, and an `inheritEnv: true` in the file stays. The working
  directory is the data directory (`paths.data_dir`). So with `connector_secrets` declared, `verify`, `start` and
  `verify --local` (before each Host start) check `host.mcpl_servers`: red when `<data_dir>/mcpl-servers.json`
  defines any recipe server, or is not strict JSON, or is not a plain file of the account; a file that names
  only other servers is fine (the Host ignores them). The agent's own connectors (`own-connectors.json`, or `mcpl-servers.agent.json` with another extension) cannot set
  `inheritEnv` and is not substituted, and is not checked.

The secrets source holds the names of `agent.secrets` and every `connector_secrets` secret. A value bound to a
file may contain line feeds, as a `zuliprc` does. Supply it with `--secrets-fd` or the secrets file (JSON
`\n`); hidden install entry is one line. `verify --local` checks that `secrets.env` holds the direct names and
the file names, each file name exactly the engine's path for its own file (`<root>/state/secret-files/<env>`), not
another's. It also checks (`secret_files`) that each of those files is a regular, single-link file of the account
with mode 0600 in a 0700 directory of the account. It never reads a secret file.

A file under `<root>/state/secret-files/` is the engine's to replace or delete only on positive authority: the
deployed release (the build `current` names) declares it, or this same activation wrote it. Under that authority the
engine also checks that the file is still the one it recorded in `<root>/state/secret-files.identity.json` (0600;
names with each file's device, inode, change time and size, no value). That record only detects a change; it is not
proof of ownership by itself (a file created in the same clock tick, on a reused inode, with the same size, matches).
So:

- **While deployed**, `start` rotates the deployed release's files (same release or the next), and a failed activation
  rolls back to the old bytes or, on a first start, deletes the files it wrote. A file the deployed release does not
  name is refused (`E_ENGINE`, with a message naming the case) and left as it is. A file the deployed release names
  but that has *detectably* changed since the engine recorded it (moved there, written again, renamed and moved back)
  is refused the same way. A replacement the record cannot tell apart (same tick, reused inode, same size) is not
  detected, and the next rotation replaces it; refusal while deployed covers detectable changes only.
- **After `remove`**, the files stay and the record is gone. There is no deployed release and no proof, so the next
  `start` (and `plan`) refuses any file there (`E_ENGINE`: *connector secret files are present that no deployed release proves the
  engine wrote*), even the engine's own: it never adopts, overwrites or deletes one. This is a **documented manual
  step**: inspect `<root>/state/secret-files/`, delete it as the account, and `start` again; the start writes the files
  from the secrets source. An operator's file at a managed name therefore survives `remove` and every later `start`:
  with no deployed release, nothing reauthorizes a name, whatever the file's identity. This inspection runs only when
  an activation has secret-file destinations; a release that declares none skips it and leaves retained files untouched.
- **After an interruption** (a crash or kill between writing a file and recording it, or between the release pointer
  and the record), the next `start` may find a file without authority or one that no longer matches. It refuses it
  in the same way; recover by the same manual step (delete the refused files, or the whole directory while the unit
  is stopped). A malformed identity record is refused too (`not repaired`): with the unit stopped, delete the record
  and the files together. Deleting only the record leaves the files unproven, and the next `start` refuses them.

The engine without connectome-kitchen's policy keeps the oracle's rule: before activation it inspects only the previous
release's file names, and a file already at a name only the new release declares is refused (*secret file must be
declared*), its bytes untouched.

The Cook that builds the release must list every direct and file env name in its lock (`credentials` or
`requirements`). Otherwise the engine refuses the build with "lock omits a declared required secret". The pinned Cook
(33ca463) lists only names it finds in the recipe: each `${NAME}` reference, the Anthropic pair for any provider but
`openai-codex`, and each `requirements` entry. So connectome-kitchen adds every other delivered name (for example the Gate pair,
or `OPENAI_API_KEY`) to the **effective** recipe as a cook-only requirement, `{exposeAs: NAME, required: false}`: a
name, no value, as the engine's generated recipe does. The pinned recipe is not changed and must still declare no
requirements. A deployment whose names Cook already finds gets no block, so its effective recipe and release digest
stay the same.

connectome-kitchen adds the block only to a recipe that Cook walks on its own. Cook also walks every
`modules.fleet.children[].recipe`, whether or not fleet is enabled (33ca463 `src/walker.ts`). It merges `requirements`
over all walked recipes by key, and the parent's entry wins (`src/requirements.ts`). connectome-kitchen does not read child
recipes, so an entry added to the parent could change what a child's requirement exposes. So a recipe that names child
recipes gets no added block, and each runtime-only name must come from a walked recipe. If every name is declared that
way, prepare works with the recipe as written. Otherwise Cook's lock leaves a name out, and prepare fails with
`E_RECIPE`: connector_secrets with runtime-only agent secrets is unsupported with child recipes unless a walked recipe
declares each name. No child requirement is changed.

The block reaches the Host's configuration as Cook ships it, and Cook records that file's digest in its lock. The
pinned Host (0d316aaa) does not read `requirements` and logs only the key name as ignored. Keeping the block there is a
compatibility choice. Provenance does not force it: a scoped lowering of the runtime copy could remove it and rebind
that output's digest, as is done for standalone stdio servers. The engine on its own, given an operator's
`recipe_file`, adds nothing: that recipe is bound to its digest.

### The Codex Gate route: what is isolated

Connector secrets keep each connector's token and file path away from the other connectors and from the agent's
provider values. That holds for **one** configuration, checked at the pinned Host (connectome-host 0d316aaa) and
agent-framework (aa134e75): the `openai-codex` route with both Gate inputs bound and present (`CODEX_GATE_TOKEN`,
`CODEX_BASE_URL`), no fleet module, and the Host started directly by the managed unit (Cook's `run.sh` execs the
pinned Bun on the Host's entry point). On that route:

- **Isolated:** each stdio connector gets the framework's filtered child environment and its own recipe `env`, so its
  own file path, and no other connector's token or path and no agent secret. The websocket token goes into the Host
  and is sent only in the dial's `Authorization` header. The Gate token stays in the Host process: the Host
  authenticates to the Gate with it and starts no local Codex app-server, and no local quota reader.
- **Visible, not confidential:** `CODEX_BASE_URL` may appear whole in Host diagnostics, ops alerts and the
  framework's `failures.log` (see the `CODEX_BASE_URL` rule above). Keep secrets and private identifiers out of it.

**Not isolated** (limits; connectome-kitchen does not claim them, and does not change them):

- **Local Codex login.** `openai-codex` without the Gate pair starts the local Codex app-server with the Host's
  **whole** environment, every connector token, path and agent secret included. connectome-kitchen still accepts that route
  beside connector secrets; it is not isolated.
- **Fleet.** With a fleet module enabled in the recipe, each fleet child gets the Host's whole environment, with a few
  names set or removed.
- **The Host's update launcher.** A Host installation started through its own service entry runs the update
  launcher first, which replaces itself with the Host and keeps its whole environment. connectome-kitchen's managed unit does
  not start it, but a deployment that does is not isolated by these rules.
- **Before and inside the Host.** The unit's shell wrapper has the whole unit environment before the Host starts.
  Inside the Host, trusted modules, extensions, plugins and SDKs share one process environment, and an executable
  they start is outside these rules; a `/bug` report or an update's maintenance commands are among those.
- **Other provider routes** follow the same name rules ([Connector secrets](#connector-secrets)), but only this
  route's selection and recipients were reviewed in the Host's code.

### Pinned Host provider-key measurement

A read-only inspection of the pinned Host commit
`cef933981dc0699fc00e5189b129d854ff8d43f6` (2026-11-28 UTC) found that
`src/index.ts:133–146` reads the provider keys from `process.env`, not from
the recipe's `requirements`. For example, `anthropic` reads
`ANTHROPIC_API_KEY` (the Host also supports alternate OAuth inputs), and
`openai-responses` reads `OPENAI_API_KEY`. The startup checks at lines
871–887 use those environment-derived values. Declare the selected provider's
environment names in `agent.secrets`; no credential goes into the recipe.
This was source inspection only; no Host or provider was invoked. The cook adapter also requires the
prepared lock to advertise the declared names. The pinned Cook derives the Anthropic names from the
provider; for other names connectome-kitchen declares them to Cook in the effective recipe (see above).

## Network

[Prebuilt releases](prebuilt-host.md) use `--bundle` with an exact commit instead of network
fetches. Their v2 build record and `network.provenance` identify a verified release import
and local materialization, not an isolated build (`isolated: null`). No Cook or unshare runs.

### Cook builds

`build.network: public` (the default) means that cook's install may fetch public dependencies from their registries
(backlog B26). Every receipt then says `"offline": false`, and such a build is never called offline. `build.network` is
in the release policy, not the profile. The policy requests isolation; kitchen records how each build was actually made:
`<root>/kitchen/builds/<request_id>.json`, with the policy requested then (`requested`) apart from what was observed
(`isolated`: every adapter call of that run was wrapped in a network namespace; `adapter_calls`). The record is written
only by a `prepare` in which the engine ran cook for that build; an engine cache hit writes nothing, so no build is
labelled by a declaration it was not made with. Receipts (`plan` included) label the build by its record: `declared`
is the policy requested now, `made_with` and `isolated` the record's, and `offline` is true only for an isolated build.
`built` says whether the build is there (its `.prepared` marker), and `record` whether kitchen knows how it was made:
`present`, `missing` (a build made without a kitchen record)
or `not built`. A build without a record is never called offline. `verify` is red (`build.network`) when the
declaration says `none` for a build that is not recorded isolated, and `plan` (exit 1) and `prepare` refuse it with
`E_OFFLINE`. `prepare` checks this before anything is written, **again once it holds the kitchen lock** (a prepare that
finished while it waited may have made the build), and **again after the engine** when the engine found the build
already made (a cache hit: no cook ran in this prepare), so an offline declaration is never satisfied by a build it did
not make.
`build.network: none` runs cook in a network namespace of its own (`unshare --map-current-user --net`). Where the host
cannot make one, `prepare` refuses with `E_OFFLINE` before it writes anything.
A [Git-form Host](#host-from-git-pinshostgit) follows the same policy: with `none`, `prepare` fetches nothing and uses
only a copy `connectome fetch` (or an earlier prepare) left in the agent's store, and otherwise refuses with `E_OFFLINE`
before it writes anything.

## Paths the engine refuses

The engine refuses any group- or other-writable ancestor, with no sticky-bit exemption (`check_ancestors`,
`E_ANCESTOR_WRITABLE`). A home under `/tmp` is therefore refused before anything is written, and kitchen applies the same
rule to all state resource paths, which must also have real, non-linked ancestors of this account or root.

## Tests and the synthetic run

After `npm run build`, run the synthetic chain with a local cook checkout containing the current adapter pin.
Choose a new scratch path under your home, with no group- or other-writable ancestors:

```sh
node scripts/kitchen-e2e.mjs --scratch "$HOME/kitchen-smoke" \
  --evidence "$PWD/.cache/kitchen-smoke-evidence" --cook-repo /path/to/local/connectome-cook
```

- `test/unit/kitchen-*.test.js` (in `npm test`) cover the declaration reader and schema, and DNA vectors computed by the
  Host's own `readDnaManifest`. They also cover the policy, Memory-type, identity and credential checks, and the whole
  chain against the packaged file on a clean world through `test/kitchen/driver.mjs` (the corpus adapter seam and host model), with a non-credential-shaped canary.
- `test/unit/kitchen-packaging.test.js` invokes a copy of the one file for both
  start-gate controls: with no local-check uptake the manager sees no start or
  restart; with uptake it starts the unit and runs the lock-declared health
  command once in that build. Separate tests cover the linker refusals,
  shell/JS guard parity and the offline bootstrap's ownership and digest checks.
- `scripts/kitchen-e2e.mjs` runs `dist/kitchen-0.1.0.mjs` itself, with no seam, on a fresh home. With `--cook-repo` it uses a real
  cook bundle at `COOK_COMMIT`, which the same-file adapter (`<cli> --spec`) verifies. With `--chronicle` it uses a real Chronicle.
  The stand-ins are listed in `test/kitchen/world.mjs`: Bun as cook's runtime (it builds nothing, but models pinned
  cook's strict source detection, refusing an MCP server without a `source` block under `--strict`, and writes the
  lock's closed external rows `{name, command}`), the Host (one mock turn), OKFy (a system interpreter with a
  root-owned text file as its script: the external-server shape, never run by a mock start), and the user
  service manager (it keeps the definition it loaded until `daemon-reload`, loads a unit on its first `show` or start,
  answers `DropInPaths`, `ExecStartPre` and `NeedDaemonReload` from it, and on a start runs every loaded
  `ExecStartPre=`, then `ExecStart`, as systemd does; an empty `ExecStartPre=` resets the list and a `-` prefix ignores
  a failure, for execution and `show` alike). Bundle-memory runs as a template and instance with a hand-staged
  store. It prepares an agreement-only candidate, removes the staged template, and restarts the deployed unit.
  The live scenario starts through a real fd-0 pipe, then fd 5, then the README's file setup. The stand-in
  Host confirms the canary without logging it or making a model call. The summary records the selected policy
  at each local check (`unit_local_checks`). No real provider or systemd session is used.
  The lifecycle, fetch, new and upgrade e2es all drive the bundle and check that their drop-ins invoke it.
  The local-source new e2e also needs `--cook-repo` to start the edited instance.
- `test/unit/kitchen-real-systemd.test.js` is skipped by default. On Linux with a live user manager,
  build under Node v24.14.0, then run (without the no-IP wrapper; it uses local inputs only):

  ```sh
  KITCHEN_TEST_REAL_SYSTEMD=1 KITCHEN_TEST_COOK_REPO="$HOME/src/connectome-cook" \
    node --test test/unit/kitchen-real-systemd.test.js
  ```

  The test uses a disposable `kitchen-repro-…` unit in `~/.local/share/systemd/user` and a mock Host.
  It checks first start, a manager restart, stop, second start, and updates over both stopped and
  running units. It records and removes only its own files, reloads the manager after cleanup,
  and does not invoke the real `loginctl` or change linger. Use a test account's user manager.
- `scripts/kitchen-install-e2e.mjs` uses a util-linux `script` PTY with the
  packaged CLI and a local template repo. It checks confirmation, defaults,
  arrow selection and numbered fallback, rich and `NO_COLOR` output,
  terminal restoration and hidden entry, a descriptor and
  answers-file install, cancellation and resume, and an update that needs a
  new answer. Its canary scan covers the PTY transcript, stdout receipts and
  the stand-in world except the allowed private value files. Run it with
  `--scratch`, `--evidence` and `--cook-repo` like the new e2e.
- `scripts/kitchen-agent-cli-e2e.mjs` exercises Codex login in a real PTY, CLI selection and rollback
  with fake native executables and a fake npm registry, and scans receipts, transcripts and logs for
  secret canaries. Run it with the same fixture options under the no-IP wrapper.
- `scripts/kitchen-real-codex-e2e.mjs` is an opt-in Linux x64 gate (allow about
  1 GiB of scratch space). It repacks the locally installed Codex 0.172.0 native
  npm package with `npm pack --offline --ignore-scripts`, serves it from a fake
  registry, and runs plan, prepare and verify for pinned, system and auto.
  The pinned plan and prepare must each stay below 256 MiB peak RSS.
  It probes real device login only behind seccomp with an empty Codex home;
  without a server response the prompt cannot render, so it checks the embedded
  strings and leaves the rendered prompt to the fake PTY test.

  With Node v24.14.0 and its npm on PATH, the local reviewed Cook checkout,
  and GNU `time` installed, build connectome-kitchen using `npm run build`, then run:

  ```sh
  scratch=$(mktemp -d "$HOME/.kitchen-real-codex.XXXXXX")
  bun --no-install --no-env-file --config=/dev/null test/kitchen/no-ip.mjs "$(command -v node)" scripts/kitchen-real-codex-e2e.mjs \
    --scratch "$scratch/world" --evidence "$PWD/.cache/real-codex-evidence" \
    --cook-repo "$HOME/src/connectome-cook" \
    --codex-package /opt/node-v22.23.3-linux-x64/lib/node_modules/@openai/codex \
    --system-codex /opt/node/bin/codex
  ```

  The script expects the native package in the wrapper package's `node_modules`.
  The scratch ancestors must not be group- or other-writable; remove that
  scratch directory once you have reviewed the evidence.
- `test/unit/kitchen-fetch.test.js` covers the README examples from an absent store, digest/role refusal and
  replay, store races and crash boundaries, Git isolation and tree-entry checks, and the streaming/download
  limits. Unit downloads use the injected test transport; nothing in the shipping CLI selects it.
- `scripts/kitchen-fetch-e2e.mjs` takes the same scratch/evidence and local cook/Chronicle options. It runs a
  loopback HTTPS Git and input mirror with an OpenSSL-generated test CA, injects the CA only in the fixture
  transports, and verifies that the production CLI rejects that CA on both transports. It closes the mirror
  and runs the lifecycle under `unshare --net` (with a user namespace if needed). If namespaces are forbidden,
  the test uses an inherited Linux seccomp filter that denies all new non-UNIX sockets and `io_uring_setup`,
  and verifies the filter denies IPv4 and IPv6 before each operation.
- `test/unit/kitchen-host-git.test.js` covers the Git-form Host: the closed form and its https-only source, the
  unchanged bundle form (profile and release-policy digests of a fixed declaration), the private repository (exact
  commit, wrong tree, missing commit, SHA-256, symbolic link/hard link/alternates/writable refusals, a tampered copy,
  `build.network: none` with and without a copy, the whole history with the pinned Cook's two fetch shapes run against
  it, an earlier connectome-kitchen's shallow copy in the old layout left exactly as it was offline, online and when a fetch or
  publication fails, a shallow copy or a missing or moved branch in `host-v2` refused and not replaced, a copy missing
  history, a shallow source, competing publishers: a complete or bad winner kept and used or refused, a failed late
  publication), and plan/prepare/verify/start and fetch through the driver with a
  local bare repository standing in for the https source.
- `scripts/kitchen-host-git-e2e.mjs` runs the same on a disposable stand and keeps the receipts:
  `node scripts/kitchen-host-git-e2e.mjs --scratch "$HOME/kitchen-host-git" --evidence "$PWD/.cache/host-git-evidence"`,
  then again with `--network none` where `unshare --map-current-user --net true` works. It uses a plain agent with the
  mock provider and the stand-in service manager (no systemd unit, no network), and checks that plan only expects, a
  wrong tree is refused with nothing written, prepare hands cook the private repository, both of the pinned Cook's
  fetches from it (shallow, and full-history with `FETCH_HEAD`) give the pinned commit and tree, verify and start are green, and a tampered copy is red and not repaired.
- `test/unit/kitchen-review*.test.js` cover regressions in pack validation, local checks and reloads, provenance
  reporting, receipt handling and rollback. They exercise the fresh-deployment procedure below as written.
  Their sandboxes are fresh 0700 directories under the account's home because the unit's own `verify --local`
  runs without a host model and the engine refuses group- or other-writable ancestors.

## Cutover and fresh deployment

The old declaration keys `memory` and `agent.mode` and the transitional `plugin.builtin` form produce
`E_DECL`. A persisted release with the transitional builtin cannot pass the new local-check binding; qualify a
fresh deployment with the pinned plugin rather than replacing its release policy in place. A slice-1 root is refused without a
write or a numbered/explicit receipt copy. Keep that deployment running until you can retire it using the
[slice-1 procedure](plans/kitchen-cli.md). Use new paths, or stop the unit and move the old root and **all** its
state targets aside with a backup. Removing the root alone leaves foreign targets. connectome-kitchen provides no import,
migration or adoption. Move staged files as described above. Slice 2b's development builds do not have release or locator records;
use a fresh deployment for them too. Slice 2 uses
`<root>/kitchen/.state-lock`, not slice 1's lock; do not try to add it to a slice-1 root.

The following POSIX shell procedure is for switching a one-pack mock deployment to a fresh one after retirement.
Set the variables from the retired declaration. For more resources, move every target out of the way too.
Use a new backup directory on the home filesystem, so moves rename rather than copy. Operator drop-ins
other than the two listed stay in place. Confirm the unit, its links and these two drop-ins belong to the
old deployment before moving them. Do not start the unit or run another deployment command during cutover.

```sh
# kitchen: fresh-deployment procedure (test/unit/kitchen-review3.test.js runs this block as it is written here)
# UNIT=connectome-<name>.service UNIT_DIR=<paths.unit_dir> ROOT=<paths.root>
# PACK=<paths.state>/<pack-key> STORE=<paths.data_dir> BACKUP=<a new directory>
set -eu
# 0. The unit is stopped, and stays stopped until the fresh start.
systemctl --user stop "$UNIT"
active=$(systemctl --user show -p ActiveState --value "$UNIT")
sub=$(systemctl --user show -p SubState --value "$UNIT")
pid=$(systemctl --user show -p MainPID --value "$UNIT")
case "$active:$sub:$pid" in
  inactive:dead:0|failed:failed:0|failed:dead:0|inactive:failed:0) ;;
  *) echo "the manager did not confirm that the unit is stopped" >&2; exit 1 ;;
esac
mkdir -m 0700 "$BACKUP"
mkdir -m 0700 "$BACKUP/unit" "$BACKUP/unit/wants" "$BACKUP/unit/dropins"
keep() { if [ -e "$1" ] || [ -L "$1" ]; then mv "$1" "$2"; fi; }
# 1. The engine's and kitchen's unit files only; the operator's other drop-ins in "$UNIT_DIR/$UNIT.d" stay.
keep "$UNIT_DIR/$UNIT" "$BACKUP/unit/"
keep "$UNIT_DIR/default.target.wants/$UNIT" "$BACKUP/unit/wants/"
keep "$UNIT_DIR/$UNIT.d/90-connectome-env.conf" "$BACKUP/unit/dropins/"
keep "$UNIT_DIR/$UNIT.d/50-kitchen-local-check.conf" "$BACKUP/unit/dropins/"
rmdir "$UNIT_DIR/$UNIT.d" 2>/dev/null || true   # only where nothing of the operator's is left in it
systemctl --user daemon-reload
# 2. The pack (outside the root; its ownership marker is in the root), then the store, then the root.
keep "$PACK" "$BACKUP/pack"
for own in "$PACK"-????????; do keep "$own" "$BACKUP/"; done   # memories that /session new made
keep "$STORE" "$BACKUP/store"
keep "$ROOT" "$BACKUP/root"
```

Stage the verified inputs for the new declaration, or fetch them. Run `plan`, `prepare`, `verify`, then
`start` using its absolute path. Do not copy old markers, release bindings or runtime data into the
new targets. Keep the backup private (it can include `secrets.env`). A drop-in left in place
that resets the blocking local check still prevents activation.

## Known limits in 0.1.0

- **Secrets model: the scan-to-unlink window**. connectome-kitchen and the engine never delete a doubtful tree
  or file they can see: prepare's discard refuses a build holding any secret file (left in place, named), and a
  rollback's undo deletes a file only while it is the inode it created, and its `secret-files/` directory only while
  empty. Nothing closes the window between that look and the unlink: a secret file that arrives in an unprepared build
  between prepare's scan and its recursive discard (src/deploy.ts, `prepare`, the `rmtree` after `releaseSecretFiles`)
  is deleted with the tree, and a file put at the undo's aside name between its inode check and its unlink
  (`removeCreatedFile`) is deleted instead of the engine's own. Both need another writer in the agent's own
  `builds/<id>` while connectome-kitchen holds the agent's lock.
- **Credential overwrites outside the secrets model** (operator-commanded writes to input files, not release files).
  `connectome update` with a binding switch (an explicit different `--model` and a declared target binding) replaces an
  existing `paths.secrets_file` with the fresh credentials it collected (src/kitchen/update.ts, `replaceDeclaration`
  of the secrets file: an exchange checked against the bytes it read; the displaced file is then deleted). `connectome login --import <file>` (and the import choice of
  install's or a binding switch's interactive Codex login) replaces the agent's `CODEX_HOME/auth.json`
  (src/kitchen/login.ts, `atomic_write`). Neither is reached by a stable migration (adding `launch: stable`, then
  prepare and start or update without `--model`) or by the qualification run (fetch, plan, prepare, verify, readback,
  start, update to B and back, start with `--secrets-fd`, remove): none of them switches the binding or imports a login.
- **Secrets model: the record's size**. `state/secrets-model.json` only grows: an entry stays after
  its file is gone. Its reader accepts at most 1 MiB, and an activation that would write past that is refused before the
  record is written (`SecretFileRefused('record')`), its own new files undone. The operator then deletes the entries for
  files that no longer exist (never the record itself) and starts again. An entry is a path and its identity, about
  100 to 200 bytes.
- **The launch hold, when it cannot be written**. After a refusal or a failed recovery that honestly
  reports the hold NOT set (the root could not be written), the next manager restart, once write access returns, starts
  the Host once.

- **Bundle-memory milestone readback is `unsupported`.** The shipped plugin can parse
  `records.log` read-only from a verified stopped copy. That does not prove the latest logged
  Set is authoritative or that its boundary came from a completed Review. Revisit only with a
  read-only way to identify authoritative state and positive evidence tying a completed Review
  to the release that ran it.
- **Node system-CA startup is refused for every operation.** Remove `--use-system-ca` from
  `NODE_OPTIONS` and Node's command line, and unset `NODE_USE_SYSTEM_CA`. The startup loader can
  race the replacement of fd 0 with `/dev/null`; scrubbing the environment after Node starts is
  not enough.
- **Offline Cook builds are not guaranteed.** Use a [prebuilt release](prebuilt-host.md) instead. `build.network: public`
  can reach package registries. Pinning and fetching connectome-kitchen's inputs do not provide Cook's whole
  package closure, and `build.network: none` only enforces isolation. Offline CLI installation
  and store-only checks are separate from building the Host.
- **External runtime coverage depends on the template.** Legacy external records pin launcher bytes.
  [Shared external packages](#shared-external-packages) also pin all files under the package root.
  connectome-kitchen leaves the source commit unverified. The separate `state.<key>.init.okfy` pin
  ([State init](#state-init-a-fresh-bundle_uid-from-okfy)) applies to the first prepare. It may point
  into the same installed runtime: a package with `python/venv.json`, whose venv the helper builds from the machine's
  Python. Its pin does not cover the machine's Python, the shared libraries the system's dynamic loader supplies (libc
  and the like), the host's Git, or other host files; it is not hermetic
  ([what the pin does not cover](#state-init-a-fresh-bundle_uid-from-okfy)). The venv holds exactly the pinned wheels'
  files; if the machine's Python fails the bootstrap's isolation check, its own startup (frozen modules and the
  standard library's `encodings`) has already run. Editable installs and `.pth` files in the runtime or the venv are refused.
- **Connector secrets are isolated on the Codex Gate route only.** The local Codex login, a fleet module, the Host's
  update launcher, and code inside or before the Host get the whole environment; see
  [the Gate route's boundary](#the-codex-gate-route-what-is-isolated). After `remove`, the kept connector secret files
  need a manual deletion before the next `start`.
- **A Git-form Host is HTTPS only and public.** `pins.host.git` takes no credentials, SSH or local source; a
  `file://` repository is reachable only through the in-process test seam of `test/kitchen/driver.mjs`
  (`KITCHEN_TEST_HOST_GIT`), never from a declaration or the shipped CLI. `scripts/kitchen-host-git-e2e.mjs` therefore
  runs through that driver and its adapter seam, not the no-seam bundle with a real cook.
- **No real-systemd qualification yet.** In-tree checks exercise the packaged CLI and a stand-in
  manager, not a boot or a restart by real systemd. The [maintainer checklist](qualification/README.md)
  tracks the pending disposable-VM qualification.

## Acceptance tests

- `test/kitchen/claims.test.js` exercises cross-command receipts, validation refusals and
  locking on the packaged CLI and checks the contract documents. This is not VM qualification.

- `test/unit/kitchen-*.test.js` (in `npm test`) preserve the mock bundle-memory chain, DNA vectors, policy,
  effective Git identity, receipt, reload, rollback, and readback regressions on the standalone shape.
- `test/unit/kitchen-state.test.js` covers the plain chain, all-target preflight, a single check over all scratches,
  content locks (including immediately after the check returns, and chmod-only races), no-replace collision and
  continuation, crash recovery, frozen manifests and agreement checks, O11 ordering, bad object forms and cutover.
- `test/unit/kitchen-release.test.js` covers the adapter's own main, policy-free spec compatibility, release identity,
  binding and recipe tampering, no-replace reuse, recipe slots and sources, profile digest, multiple named externals,
  a manager restart after preparing a different policy, and refusal of a bound 2d builtin record by `verify --local`.
- `test/unit/kitchen-template.test.js` covers executable README-shaped layers, their equivalence to the same
  standalone configuration, distinct release identity, strict ownership and digest checks before writes,
  initial state from a template seed, and deployed checks after editing the caller or removing its cached template.
- `test/unit/kitchen-bundle-plugin.test.js` pins the vendored YAML subset and checks a healthy real Chronicle
  log above 64 MiB, over-budget individual frames, damage and Host-sized Git commit fields.
- The no-seam e2e runs both the pinned bundle-memory chain and a fresh plain agent through `dist/kitchen-0.1.0.mjs`, offline with stand-ins,
  in fresh 0700 homes. A local cook repository supplying the adapter's pinned commit is required for the adapter
  itself to verify the checkout. The summary for each scenario records the manager's local checks and the canary
  scan, including successful plugin checks at restart and stopped copy readback. The test fixtures can stand in
  for Chronicle; `--chronicle` takes a local package at an exact version. Set `KITCHEN_TEST_CHRONICLE` to that same
  package directory to exercise real-format inventory conformance in `npm test`.

```sh
npm run build
node scripts/kitchen-e2e.mjs --scratch "$HOME/kitchen-smoke" \
  --evidence "$PWD/.cache/kitchen-smoke-evidence" --cook-repo /path/to/local/connectome-cook
```
