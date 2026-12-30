# Offline Host releases (Ubuntu 24.04 x86-64)

**Decision: import an app in connectome-kitchen, not a second Cook mode.** Cook's Host backend
checks out sources and runs `bun install`. An offline cache is not a release, and
isolating a build with `unshare` still requires user namespaces. Instead the release
author supplies the entire runnable Host tree. connectome-kitchen already owns input checks,
instance bindings, state and activation. A versioned, in-process materializer fills
a fresh engine build in place of the adapter. The ordinary Cook inputs, request
identity and network/isolation rules remain separate.

## Make the release, before delivery

1. Build and test a relocatable `app/` for the target, with `src/index.ts`, all
   runtime dependencies in `node_modules/`, extensions and any admission or
   client scripts. Use plain files and directories only (no symlinks, including
   npm bin links). No instance paths, credentials, caches or state. Pack it with
   the existing package writer as an ordinary user:

   ```sh
   bun dist/kitchen-store.mjs pack ./app ./release/host.gz
   ```

2. In the release repository's `template.yaml`, keep the ordinary Node and Bun
   pins, omit **both** `pins.cook` and `pins.packages`, and use the packer's
   output plus the author's Host revision assertion:

   ```yaml
   pins:
     node: {version: 24.14.0, sha256: <node executable digest>}
     bun: {version: 1.4.4, input: bun, sha256: <bun executable digest>}
     host: {input: host.gz, sha256: <archive digest>, tree_sha256: <tree digest>, commit: <40 hex>}
   build: {network: none}
   ```

   `pins.node` is optional here: connectome-kitchen runs on Bun and a prebuilt Host runs no
   Cook, so no Node is used (an older template's `node` pin is accepted and unused).
   A release that ships no Bun uses the system form instead,
   `bun: {min_version: 1.4.4}`, and no `bun` file: connectome-kitchen then runs on the machine's
   own Bun (the one the kitchen launcher names), and copies the machine's Bun
   (`tools.bun`, by default the first `bun` on PATH) into each build, recording its
   version and digest in the build's lock as `runtimeBun`. Both are checked before
   anything is written. `connectome install` writes the Bun it found on the PATH it was
   started with into the declaration as `tools.bun`, so a later PATH does not move
   the agent to another one. A Host that runs the Codex CLI itself takes the policy
   `agent_clis: {codex: {source: system, min_version: <x.y.z>}}`, and that CLI is
   written down as `tools.codex` in the same way. A template whose shared packages ship Python
   wheels instead of an interpreter adds `python: {min_version, tags}`: `install`
   checks the machine's root-controlled CPython (`tools.python`, by default the
   first `python3.M` or `python3` on PATH) and records it, the packages' admin
   command passes it to `kitchen-store install --python`, which builds each
   package's venv offline from its wheels, and the build's lock records it as
   `runtimePython`.

   For a service agent, also set the release's launch default so that `kitchen
   install` writes `launch: stable` (the [stable
   launcher](kitchen-cli.md#the-stable-launcher-launch-stable)) into the instance
   it creates. The plugin of every route must have the `host_admission`
   capability and name a Host admission script that the app carries:

   ```yaml
   install:
     launch: stable
     prompts: {}   # or the release's questions
   ```

   Here `none` is the only setting and the default. Use one runtime-ready recipe
   with normal connectome-kitchen bindings, default or disabled workspace, and packaged
   extension entry files relative to the app (no extension sources). No Cook
   services, credential files, container templates or fleet children. Declare
   external servers and secrets as usual. Commit **all** selected input files at
   their pin paths, even for pins with URLs: Bun, Host archive, recipe, plugins,
   Git seed bundles, exact CLI archives and shared packages as applicable.
   No LFS pointers, submodules or incremental bundles. In the release repo:

   ```sh
   git bundle create /absolute/output/agent.bundle main
   git rev-parse refs/heads/main
   ```

3. Ship this file together with the verified offline [connectome-kitchen
   bootstrap](kitchen-cli.md#building-and-installing-the-cli), host Bun for
   atomic publication, and any required [administrator-installed
   runtimes](kitchen-cli.md#shared-external-packages) and helpers. Install
   prerequisites at stable paths. Stock Git, system libraries and a working
   systemd user manager for service agents are still needed. The Git file
   carries agent inputs, not an OS image. Authenticate the release and exact
   template commit independently **before use**: connectome-kitchen checks integrity, not
   the publisher's signature or the asserted source-to-binary relationship.

## Install A, then update to B

As the agent account, using canonical absolute paths to regular bundle files:

```sh
connectome install --from bundle:main --commit "$A" --bundle /media/a/agent.bundle --dir "$HOME/connectome/my-agent"
decl="$HOME/connectome/my-agent/agent.yaml"
connectome update --decl "$decl" --bundle /media/b/agent.bundle --to "$B" --plan-only
connectome update --decl "$decl" --bundle /media/b/agent.bundle --to "$B"
```

Unattended, add `--answers <file> --yes` to the install (and `--secrets-fd` as
needed); at a terminal, answer the questions as for any install. With a release
that sets `install.launch: stable`, the installed instance is a `launch: stable`
service from the start, ready for the update without editing the declaration.
If install pauses for [administrator-installed shared
packages](kitchen-cli.md#shared-external-packages) (`E_HOST_PREREQ`), it prints
the reviewed `admin_command` and a resume command that keeps `--bundle` (and
`--answers`, `--yes`, `--tui` as given). After the administrator installs the
packages, run that resume command; connectome-kitchen reopens the template from the same media.

For a prewritten instance or to resume, use `connectome install --decl "$decl"
--bundle /media/a/agent.bundle` (normal answers, confirmation and local secrets
rules). `fetch --decl` also takes `--bundle`; subsequent prepare and verify do
not need the media. No HEAD lookup, registry resolution, device login, backup
setup or automatic chat. Use exact CLI pins and local credentials.

**Where `stable` comes from: the release's `install.launch`.** connectome-kitchen does not
make `stable` the default for all `bundle:` sources and does not add an install
flag. Reasons:

- The opt-in is valid only if the release's plugin names a Host admission check
  that its app carries. Only the release author knows that. connectome-kitchen checks the
  plugin's `host_admission` capability whenever it reads the template. The
  release's own check then decides at `plan` and `prepare`, as for any stable
  agent.
- The default is part of the pinned and verified `template.yaml` bytes. The
  operator's normal command stays the same, and no separate convention or extra
  flag has to travel with the media.
- Git installs cannot change. A template whose `pins.host` is not prebuilt
  (every Git/Cook template) still refuses `install.launch: stable` (`E_DECL`), as
  before this change. Git sources keep `tui` or the absent default: the
  build-bound unit.

How it is applied:

- `install` fills `launch: stable` only into the starter declaration of a
  `--from` install, or into a starter that an interrupted install left
  untouched.
- A declaration that you wrote or edited keeps its own `launch`. Absent `launch`
  means the build-bound unit; connectome-kitchen never adds the opt-in to an agent that
  might already be deployed without it.
- A starter is for a new agent. If its answers name a root that is already
  deployed (its `current` is present, running or stopped), install refuses
  with `E_STATE_EXISTS` before it writes anything
  ([Install](kitchen-cli.md#install-and-update-a-friends-template)). So the
  default never reaches a deployed agent. Manage that agent with the
  declaration it was installed with (`connectome update --decl …`). To move it to
  the stable launcher, follow the stable launcher's rules on opting in.
- `--tui` still selects the terminal profile. That is a separate foreground
  lifecycle (no service and no `current`) that `connectome update` does not cover
  (`E_NOT_PREPARED`). To update an agent and still chat with it at a terminal,
  install the stable service without `--tui` and attach with `connectome chat
  --decl <agent.yaml>`; a template with `install.chat: true` offers this after
  an interactive install ([Terminal chat](kitchen-cli.md#terminal-chat)).
- `update` does not read `install.launch`. It keeps the instance's `launch`.
  B's default cannot move an agent between launchers (see the stable launcher's
  rules on opting in and out).

`extends.source` is `bundle:<channel>` (one lowercase letter then up to 62
lowercase letters, digits or hyphens). The complete Git bundle must advertise
`refs/heads/<channel>` at the requested commit. The instance pins that commit
and the SHA-256 of template bytes. Changing media paths changes neither the
pin nor the release identity. A changed Host tree changes the stack profile:
follow normal profile version and compatibility-plugin or stable Host admission
rules. Updates keep model, binding, DATA_DIR, resource names and kinds. Existing
resources are required; a new seed is for fresh installations, not a rebase
or another OKFy UID initialization.

**No Git rc.1 migration.** Moving an agent installed from a Git source (such
as rc.1) to a `bundle:` source is **not supported**. Stock update requires the
deployed template source to equal the instance source, even with `--to`; it can
select revisions from that same source, not retarget it. `--bundle` cannot
override a Git source. The low-level `fetch --bundle`, `prepare` and `start`
on a hand-edited declaration (its `extends` rewritten to `bundle:…`) are
**unsupported and unguarded**: these operations compare binding, provider and
storage, not the template source, so they do not refuse the switch, and no
compatibility of state, pack or launcher with the release is claimed. Do not do
it; install the bundle release as a new agent instead.

**Rollback.** `update --to <commit-or-build-id>` re-opens the template from the
media even when the retained build is already on disk. Offline, it needs
`--bundle` media whose `refs/heads/<channel>` is exactly the target release
commit on the same channel, in practice that release's own media. Media whose
channel has moved on (a later release) or another channel are refused
(`E_TEMPLATE`).
The current state must also be compatible with the target release: the
release's compatibility plugin or stable Host admission rules apply as for any
update, and resources, model and binding are kept, not rewound. Keep the media
of each release you may want to return to.

**Interrupted prepare.** connectome-kitchen writes a build's import record before the
engine marks the build prepared. If a prepare or update is cut off (or an older
connectome-kitchen was cut off after `.prepared` but before the record), the next `prepare`
or `update` for that release recovers by itself, without manual deletion. A
prepared build that has **no record file**, was never activated (the engine's
manifest owns only its directory, no unit or environment file in it) and is
named by neither `current` nor `admitted` is discarded and materialized again
from the verified release; the receipt says so (`interrupted Host import <id>
discarded for materialization`) and the record comes from that new
materialization only. connectome-kitchen never rewrites a build that `current` or
`admitted` names, nor one whose record is present but does not match: those are
refused (`E_OFFLINE` or `E_INPUT_DIGEST`), not replaced. A prebuilt release
has no `build.network: public` escape; that is not needed for this recovery.

## Evidence

connectome-kitchen verifies the archive SHA-256 and the decoded `kitchen-package/v1`
tree before publication. It copies pinned Bun (on macOS as the program of `Connectome.app` in the build), checks the SHA-256 of the copy
in the build at copy time, and locally writes the rendered
runtime recipe, paths, launcher (`--no-install`), lock and unit; the normal
engine delivers secrets. The lock has `prebuiltHost` instead of `cook`.
`<root>/kitchen/builds/<request_id>.json` (v2) and receipt
`network.provenance` distinguish release bytes from local materialization:
`local_action: materialization`, `commit_verified: false`, `adapter_calls: 0`, `isolated: null`. A cache hit
cannot create that evidence. `offline` describes how this build was made;
`host.prebuilt` separately checks current bytes, including dependencies, at
verification and local launch. This is not a network sandbox for trusted
plugins, Host, providers or connectors, nor a guarantee that a given agent can
serve requests disconnected.
