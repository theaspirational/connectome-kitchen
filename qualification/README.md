# Kitchen 0.1.0 clean-VM qualification kit

This is a maintainer procedure, not qualification evidence. Use a disposable
Ubuntu 24.04 x64 VM with real systemd (target: 24.04.5, kernel 6.8, 4 vCPU,
8 GiB RAM). Run all steps as the fresh `qual` account, UID 1000. A separate
VM administrator controls provisioning, reboot and outbound access. No steps
run as root in the qualification account, change the VM network, call a
model, or mark the release qualified. The admin separately captures
pre-login logind history. See the [pending checklist](../docs/qualification/README.md)
and [CLI contract](../docs/kitchen-cli.md).

## 1. Supply and seal inputs on the build host

Use verified artifacts and source revisions. Staging does not download,
use remote Git, or build Kitchen. It executes the supplied Node and Bun to
check their versions (and Node to calculate the profile). It uses
`unshare -rn` for these calls when supported; otherwise it warns and records
the lack of isolation. In that case run it with external network disconnected.
Only supply trusted binaries; this is not a sandbox.
Prebuild the current tree with the verified Linux x64 Node v24.14.0 and offline
compiler pins (see `scripts/install-offline.sh` and the repo's development
instructions). The stage command needs `dist/kitchen-0.1.0.mjs`,
`dist/kitchen/release.js` (to compute the exact profile IDs) and
`dist/plugins/bundle-memory.mjs` from that build, plus Node 24.14.0, Bun 1.4.4, GNU tar, xz and Git.

| Input (required unless noted) | What to provide |
| --- | --- |
| `--node-tar` | Authentic upstream `node-v24.14.0-linux-x64.tar.xz`, checked against the upstream checksums/signature before staging. The tarball and the contained executable get separate digests. |
| `--cook-repo` | Trusted complete local Git repo containing `33ca46392867c7ca0841786cadb522b561f87ab6` (the reviewed Cook tree); not a Git remote or a shallow archive. |
| `--host-repo` | Trusted complete local Git repo containing `760d382d176c5f9b369e9e443e1fd1a4058bd5e9` (the Host with the bundle-memory pilot the shipped check was ported from). Obtain the actual source through an authorized route; don't replace it with a mock or a different public Host release. Both templates use this Host. |
| `--bun-a` | One authentic Linux x64 **executable** (not an archive), Bun 1.4.4 for all templates. Stage checks architecture/version; verify binary provenance yourself. |
| `--agent-framework` | Reviewed npm-style @animalabs/agent-framework tarball (Host lock basis: 0.30.0); always pinned by archive SHA-256. If `package/package.json` contains a valid `gitHead`, stage pins that source commit. If absent (as in the 0.30.0 npm tarball), Kitchen uses the artifact without a commit and the report records “registry artifact, commit not verifiable.” Stage does not use a registry packument’s `gitHead` as archive evidence. |
| `--agent-framework-integrity` (optional) | Independently obtain `dist.integrity` (`sha512-…`) for the exact archive, e.g. from trusted npm registry metadata before staging. Stage checks it offline against the archive bytes, rejects a mismatch, and records it in `inputs.json` and the report alongside SHA-256. This checks bytes, not source provenance or registry origin. |
| `--context-manager`, `--membrane`, `--chronicle` | Compatible, verified npm-style @animalabs packages (basis: 0.24.0, 0.8.0, and 0.5.x respectively). Include the Chronicle Linux x64 GNU native binding (for example the 2l 0.5.1 input); no lifecycle scripts are run to build it on the VM. If a supplied archive has a `gitHead`, that commit is pinned too. |
| `--memory-seed-repo` | A private, reviewed local Git repo whose HEAD is a **packaged, disposable, secret-free** initialized OKFy pack. Use the pinned Host's `recipes/pilots/bundle-memory/QUICKSTART.md` provisioning command with pinned OKFy, using its sample DNA (including `dna/10-discipline.md`); pass its generated `bundle/` repo after ensuring the complete pack is committed. Stage uses only the commit and its reachable history, not worktree edits or Git config. |
| `--okfy-launcher`, `--vm-okfy-launcher` | A reviewed executable, normally the `bin/okfy-mcp` console script from the pinned OKFy `ebb8827d0cfd587c01da666a8ad8864bf9df7d32` venv, and its absolute path on the VM. Provision the venv separately as the VM administrator. The launcher and its ancestors must be root-maintained; for the console script, build for the final location so its absolute Python shebang is correct. The exact argv is `/opt/okfy/venv/bin/okfy-mcp serve <pack>`, with no interpreter/script arguments, flags or recipe environment overrides. Kitchen checks those executable bytes, **not** the shebang interpreter or installed Python modules; independently verify and protect the complete runtime and installation digests per §2.8. |

For example, with the local files named by the variables below:

```sh
umask 077
qualification/stage-inputs.sh --out "$SEALED" --node-tar "$NODE_TAR" \
  --cook-repo "$COOK_REPO" --host-repo "$HOST_REPO" \
  --bun-a "$BUN_A" \
  --agent-framework "$FRAMEWORK_TGZ" --context-manager "$CM_TGZ" \
  --membrane "$MEMBRANE_TGZ" --chronicle "$CHRONICLE_TGZ" \
  --memory-seed-repo "$PACK_REPO" --okfy-launcher "$OKFY_LAUNCHER" \
  --vm-okfy-launcher /opt/okfy/venv/bin/okfy-mcp
(cd "$SEALED" && sha256sum --strict -c SHA256SUMS)
sha256sum "$SEALED/SHA256SUMS" "$SEALED/kitchen-bootstrap.sh"
```

Keep those last two digests in the trusted operator record. Do not run a
bootstrap whose hash has not been independently compared; the seal provides
integrity, not authenticity. It isn't a published release tag. `plain.git`
has two commits: B changes only the recipe's `agent.systemPrompt` and
its digest in `template.yaml`. This creates a new build without changing the
stack profile or Bun. The upgrade exercise is not a stack compatibility
test. `memory.git` has the
bundle-memory check/state plugin and a frozen DNA file. It does not authorize
profile transitions and does not claim to observe a Review.
`memory-extension.git` is a sealed, local Git source pinned by the memory
recipe. It contains exactly the bundle-memory subtree of the pinned Host.
Cook checks out that tree at `app/extensions/bundle-memory`, where it can
resolve the same dependencies as Host. Keep it beside `memory.git`: `edit memory` sets
`settings.extension_repo` to its local path. Cook clones it without a build
script. The Host sample's relative extension path is not usable from a
Kitchen build's staged recipe.

Cook records the external command in its lock and preserves `source.external`
as `sourceMeta` in the runtime recipe. The pinned Host rejects unexpected stdio
fields, including that metadata. Kitchen removes only `sourceMeta` from the
validated standalone server in the runtime recipe and updates that output's
lock digest. The input recipe and external lock row remain pinned.

For a reproducibility check, stage a second time into a different directory
using the same inputs, tools and `--canary-bank "$SEALED/canaries.json"`, then
verify both manifests and compare them byte-for-byte. The default generates a
fresh private bank for each new qualification, so independent runs are not
expected to have identical seals. Reuse a bank only to reproduce that kit,
never to provision a separate qualification.

### What needs network (O6)

- Acquiring the supplied inputs (including OS packages and the pinned OKFy
  distribution/closure) may require their source or package services
  **before staging**, not from these scripts. Set up OKFy as admin in
  `/opt/okfy`, root-owned, with no other-writable parents. From the verified
  closure, create the venv and install the pinned core, MCP adapter and
  dependencies there with `pip --no-index` using a verified wheelhouse.
  The `okfy-mcp` entry point calls `okfy_mcp.__main__:main`; its default
  `serve <pack>` branch runs the same FastMCP stdio transport as the pinned
  Host pilot's `python -m okfy_mcp` launcher. The core `okfy` command does not
  implement `serve`. Use **identical launcher bytes** locally and in the
  root-owned executable on the VM. `qual` does not install or repair OKFy.
- Bootstrap, local-template Git, input blob reads, and verification of
  explicit Node/Bun/Cook/Host/package/seed/plugin/launcher pins need **no
  public network**. `new`/every `fetch` for the mirror use Git HTTPS on
  **IPv4 loopback port 443** only, not the Internet. No template contains a download
  `url`; the memory extension uses a local Git source, and no connector source
  Git remote or Python registry is used in Prepare.
- **A fresh public Prepare (including the first update to B)** may need DNS
  and HTTPS to `registry.npmjs.org:443`. Bun may resolve Cook's own imports
  when its Git checkout has no `node_modules`: `mri`, `picocolors`,
  `prompts` (with `kleur` and `sisteransi`), and `semver`. Cook then runs
  `bun install --ignore-scripts` for the Host: the OpenTUI core package and its
  platform packages, Host dev dependencies, and all remaining transitive /
  optional package metadata and tarballs of the Host and supplied npm
  archives (including any platform-native packages selected by Bun).
  The four supplied root package overrides are **local archives**, not a
  complete transitive closure. The exact transitive registry lookups depend
  on the supplied package manifests, platform, Bun version and its resolver;
  do not infer an exhaustive allowlist of tarballs or a reproducible closure
  from the Host's source lock. Keep the three optional local archives for
  this qualification tuple: Cook installs without `--frozen-lockfile` after
  applying local overrides and checks exact lock resolutions only for the
  supplied names. Dropping them would remove that guarantee (including the
  reviewed Chronicle native binary used by stopped readback). Record actual
  allowed registry traffic at the VM gateway if available.
  No credentials, package registry overrides,
  provider endpoints, or other remote Git sources are required by this kit.
- Allow only the VM's DNS resolver and the above public registry for the
  explicitly marked build windows. Keep **all** provider egress denied
  throughout, even in those windows. Only inert canaries are used, and no
  Host turn is requested. Existing-build Prepare replay, activation, local
  checks, deliberate rollback to prepared A, and all recovery and scans
  run with external network cut. Neither the reachability probe nor the
  fact that a build replays offline proves an offline build closure.

## 2. Provision VM and transfer (from the build host)

Before the first qualifying SSH login, the admin prepares the fresh account
with a canonical private home, permissions 0700, no Git config or previous Kitchen,
and only this validated `visudo` rule:

```sudoers
qual ALL=(root) NOPASSWD: /usr/bin/loginctl enable-linger qual
```

Do not enable linger for `qual` ahead of time; setup must record
`Linger=no`, and Kitchen should request it.
Use public-key SSH with PAM/systemd sessions, a persistent user journal
(`Storage=persistent`, `SplitMode=uid` in journald; flush and check storage
before starting) and the normal systemd instance. Before setup, provision root-maintained Node 24.14.0 and Bun 1.4.4 at
`/usr/local/bin/node` and `/usr/local/bin/bun` for the qualification helpers and atomic file operations.
The bootstrap runs Kitchen on the kit's verified Node 24.14.0 (`node`, passed as `KITCHEN_NODE`). The VM also needs Git, Python for OKFy,
sudo, CA certificates, tar/xz, util-linux and normal Ubuntu base tools.
No Git/Node/Bun shims, inherited proxy/CA variables or substitute manager.
Use SSH control multiplexing **off** throughout (first session matters for
reboot). Keep host-to-VM control access via SSH when cutting NAT/egress.

On the build host, set `VM` to the VM host name or forwarded SSH endpoint
(use `~/.ssh/config` for an explicit port), and `ADMIN` to the separate
admin destination (shown here as root for brevity). Transfer everything
**except** `canaries.json`; keep the canary bank on the build host.

```sh
# These functions run on the build host; never enable shell tracing.
q() (
  export LC_ALL=C
  IFS=' '
  approval_next=no
  for arg do
    case "$arg" in
      ''|*[!a-zA-Z0-9._-]*) echo 'q: invalid remote argument' >&2; return 2 ;;
    esac
    if [ "$approval_next" = yes ]; then
      if [ "${#arg}" -gt 64 ]; then echo 'q: approval too long' >&2; return 2; fi
      approval_next=no
    elif [ "$arg" = --approval ]; then
      approval_next=yes
    fi
  done
  if [ "$approval_next" = yes ]; then echo 'q: approval missing' >&2; return 2; fi
  ssh -T -o ControlMaster=no -o ControlPath=none "qual@$VM" \
    "/bin/sh \"\$HOME/qualification/qual-steps.sh\" $*" < "$SEALED/canaries.json"
)
admin() { ssh -T -o ControlMaster=no -o ControlPath=none "$ADMIN" "$@"; }
tar --exclude='./canaries.json' -C "$SEALED" -cf - . |
  ssh -T "qual@$VM" 'umask 077; mkdir -m 0700 ~/qualification && tar -xf - -C ~/qualification'
ssh -T "qual@$VM" 'cd ~/qualification && sha256sum SHA256SUMS kitchen-bootstrap.sh'
# Compare with the two saved trusted digests before executing any transferred scripts.
```

The bank travels through the encrypted SSH stdin for each invocation, not in
an argument, environment variable, here-document in shell history, journal,
or VM file. Three deployments use **distinct** canaries (the fourth is for
rotation). This preserves the maximum of two copies **per canary**, not
shared copies across deployments. Do not copy, echo, or inspect the raw
secrets files or export the raw journal. Use only the literal step names and
value-free flags shown here as arguments to `q`.

### Loopback mirror (admin, before running setup)

Create the mirror from the sealed **plain.git** and trusted server helper, not
from files subsequently modified by `qual`. Using an admin-only SSH session,
copy only those components (no bank). Install a disposable VM-local CA/leaf
with DNS SAN `kitchen-qual.test`; this is needed because Kitchen's Git
transport doesn't honor caller CA overrides. These exact commands use a
self-signed local cert trusted only inside this disposable VM:

```sh
admin 'umask 077; mkdir -m 0700 /var/lib/kitchen-qualification'
tar -C "$SEALED" -cf - plain.git mirror.mjs |
  admin 'umask 077; tar -xf - -C /var/lib/kitchen-qualification'
admin 'set -eu
  cd /var/lib/kitchen-qualification
  openssl req -x509 -newkey rsa:3072 -nodes -days 7 -subj /CN=kitchen-qual.test \
    -addext subjectAltName=DNS:kitchen-qual.test -keyout mirror.key -out mirror.crt
  install -m 0644 mirror.crt /usr/local/share/ca-certificates/kitchen-qual.crt
  update-ca-certificates
  loopback=$(getent ahostsv4 localhost | head -n 1 | cut -d " " -f 1)
  test -n "$loopback"
  printf "%s %s\n" "$loopback" kitchen-qual.test >> /etc/hosts
  chmod 0755 /var/lib/kitchen-qualification
  chmod 0644 mirror.mjs mirror.crt
  chmod -R a+rX plain.git
  systemd-run --unit=kitchen-qualification-mirror --property=DynamicUser=yes \
    --property=AmbientCapabilities=CAP_NET_BIND_SERVICE \
    --property=LoadCredential=mirror.key:/var/lib/kitchen-qualification/mirror.key \
    /usr/local/bin/node /var/lib/kitchen-qualification/mirror.mjs /var/lib/kitchen-qualification \
    /var/lib/kitchen-qualification/mirror.crt /run/credentials/kitchen-qualification-mirror.service/mirror.key
'
```

The original key remains 0600; systemd passes a private copy via
`LoadCredential`. The mirror binds only
the IPv4 loopback. The helper permits only the static Git paths, not key/cert reads.
If the admin uses another TLS setup, equivalently trust the disposable CA
through the VM system store and make the only source address the IPv4 loopback.
Remove this trust when done (or discard the VM). Do not weaken TLS or use
the synthetic transport seam.

## 3. Operator runbook

Execute these commands in order from the build host. Stop at an unexpected
failure. Each invocation writes `~/qualification/results/<step>.json`
(`<target>-<step>.json` for instance steps), a new private attempt directory,
and evidence named in the result. Do not rerun a mutating failure blindly;
use the CLI's recovery documentation and preserve the failed attempt.
`q` returns nonzero on failure and only prints the step status (for
`live-key`, only `match` or `no-match`).

**Begin with external egress cut** (leave the host SSH link and loopback
intact). Allow DNS plus registry-only egress briefly to learn live registry
addresses for the later TCP probes; this runs no build. Cut it again before
bootstrap so the probe can test known addresses even with DNS disabled:

```sh
q setup
# Temporarily allow DNS + registry-only egress.
q public-window --attest
# Cut external IPv4, IPv6 and upstream DNS, leaving SSH and loopback.
q bootstrap
for t in mirror plain memory; do
  q new "$t" && q edit "$t" && q secrets-file "$t" && q fetch "$t" || break
done
```

**Open DNS + registry-only egress** for mirror's first public build (never
provider egress). Mirror replay is completed before the checklist's cut:

```sh
q public-window --attest
q plan mirror
q prepare mirror
q verify mirror
q start mirror
q live-key mirror
q idle-replay mirror
```

**Cut external egress (IPv4, IPv6, and upstream DNS)** now; leave it cut for
the strict local attempt, including after reboot. `--attest` means you
performed the actual cut, not just a failed outbound probe.

```sh
q cut-network --attest
q plan plain
q plan memory
q prepare plain
q prepare memory
```

Run both Prepare attempts even if the first fails. A failed public Prepare
under the cut is an actual failed item, not a pass and not, by itself, proof
of the cause. Inspect the value-free receipt and coordinate with the owner.
**Do not** reopen merely to turn the item green. If the owner authorizes a
public retry, record their decision reference in `APPROVAL` (letters,
digits, dot, underscore or hyphen, max 64). Resume only failed Prepare
instances after verifying recovery is safe:

```sh
# Only with owner's approval; enable DNS + registry-only egress again.
q public-window --attest --approval "$APPROVAL"
q prepare plain --approval "$APPROVAL"   # only if plain failed
q prepare memory --approval "$APPROVAL"  # only if memory failed
# Cut external egress again.
q cut-network --attest
```

If approved retry still fails, report it; downstream checks requiring that
build remain untested. A public retry retains the original failure and does
not establish the strict offline-after-fetch build. If both local builds
prepared successfully, keep external egress cut and continue:

```sh
for t in plain memory; do
  q verify "$t" && q start "$t" && q live-key "$t" && q idle-replay "$t" || break
done
q host-probe   # untested: provider integration not shown
for t in mirror plain memory; do q restart "$t" || break; done
q red-frozen
q pre-reboot
```

The red test appends different bytes to the one frozen DNA file, confirms
local status 3 and the manager's PID 0 with failed blocking pre-start, stops
automatic retries, restores the agreed bytes/mode and clears the unit's
failed status and rate limit before starting again.
If the step is interrupted, stop the unit, restore the exact agreed file
from its original seed if unchanged previously (or the private attempt
backup), check `verify --local` and preserve the failed evidence.

**Reboot using the admin channel**, e.g. `admin 'systemctl reboot'`.
Do not log in as `qual`, do not manually start the services, and keep
external egress cut. Wait for boot to settle using the admin channel. Run
the sealed history helper as root over a **separate admin PAM SSH session**
with `XDG_SESSION_ID` set (no multiplexing). It queries this boot's logind
journal before any `qual` login and writes only a root-owned
`/run/kitchen-qualification-boot.json` summary. Use the sealed build-host
copy, not code from the `qual` VM account. Do not grant `qual` system
journal privileges or export the system journal.

```sh
admin '/usr/local/bin/node --input-type=module -' < "$SEALED/reboot-witness.mjs"
# Stop if the helper fails. The first qual SSH login must be this command:
q post-reboot
for t in mirror plain memory; do q stop-readback "$t" || break; done
```

Post-reboot checks a new boot ID, enabled active units, new invocations and
their executed pre-start checks, and per-unit journal witnesses on both
boots. Unprivileged `loginctl` must show only the current `qual` PAM SSH
session. Its time must follow the root-owned witness, which must record no
`qual` login since reboot, even an ended, non-PTY SSH login (`loginctl
list-sessions` only lists current sessions; wtmp can miss `ssh -T`). Each
Host must have started strictly before the witness was sampled. Missing
history, session evidence, or failure to prove that ordering is not a pass.
Neither source proves sessions that bypass PAM/logind or log entries that
were lost; use normal VM PAM/logind logging and retain the current boot
journal. If the witness is spoiled, preserve results and redo the reboot
sequence rather than deleting the witness.

The stop/readback test expects memory state from a verified private
copy; its milestone stays `unsupported`. The plain/mirror templates have
no state plugin. Don't coerce a live readback into stopped copy evidence.

**Open only with owner approval** for the fresh public build inside A→B
update. The plain unit was stopped for readback; the step starts its
prepared A, then invokes `kitchen update` (local HEAD is B). Preserve any
failure and consult the CLI update/realignment guidance before retrying.

```sh
# Enable DNS + registry-only egress for B, with a recorded owner decision.
q public-window --attest --approval "$APPROVAL"
q update --approval "$APPROVAL"
# Cut external egress again, then stay offline until the end.
q cut-network --attest
q update-back
q file-mode-scan
q rotation
q remove-remove-start
q canary-scan
```

Both scans first stop all three Host units and confirm they are stopped.
This quiesces Host writers without excluding append-only logs or relaxing
the race check; stopping preserves the operator and deployed environment
files. Rotation starts the memory Host again; all three are left stopped
after the final scan. Keep other account writers idle while scanning.

Both scans search every regular file (including dotfiles and caches) of
the account home, plus account-owned regular files in `/run/user/1000`,
`/tmp`, `/var/tmp` and `/dev/shm`, without following symlinks and while
checking links and pathnames for canary bytes too. Do not place any
account state outside these roots; add such locations to the audit before
claiming complete coverage. Unreadable or raced account files fail the
scan. The only special exception is the named, user-owned mode-0000
`$XDG_RUNTIME_DIR/systemd/inaccessible/{dir,reg,chr,fifo,sock}` placeholders
of their corresponding types: the tmpfs directory must be empty and the
regular file zero bytes. Each skipped node is recorded with a reason.
The full visible `journalctl --user` is streamed byte-for-byte and
never exported into evidence. The scanner tests exact canary bytes (not
arbitrary transformed, encrypted or compressed representations). Only
the operator's private file and the current build's private `secrets.env`
may contain each file-mode value. Memory's old value must vanish after
rotation, with `{}` left in its operator file. The confirmed retirement
retains the rotated value in the retired build until reactivation;
`remove-remove-start` checks this in between the removals and before reuse.
A retained or unexpected stale copy after successful upgrade/rotation is
a failure, not an extra allowlist entry.

## 4. Render and review

On the build host, copy **results only** (use a fresh private directory).
Review value-free evidence and annotate observed deviations, environment
changes or missing evidence before committing the report. Do not commit
the input kit, runtime state, canaries, or raw journal.

```sh
mkdir -m 0700 "$COLLECT"
ssh -T "qual@$VM" 'tar -C ~/qualification -cf - results' | tar -xf - -C "$COLLECT"
node "$SEALED/report.mjs" "$COLLECT/results/" > docs/qualification/0.1.0.md
```

`protocol.json` is the checklist → step → criterion mapping used by both
collection and reporting. The report keeps both latest outcomes and the
history of failed/retried attempts. Missing results remain **UNTESTED**.
The report is not an automatic release verdict; neither source-tree tests
nor the in-tree stand-in rehearsal establish any real-systemd, reboot,
or provider claim.

## Developer smoke test: memory Prepare with real Cook

Restage the kit using the Kitchen build under test and the verified inputs
above. Run:

```sh
node test/kitchen/qualification-real-prepare.mjs "$SEALED" --start-host
```

Use the same registry-only egress rule as for a fresh VM Prepare (no provider
egress). The test creates a private subtree of the caller's home and uses the
real bootstrap, local Git, memory seed and Cook. It checks a fresh prepared
build, the extension pin in the lock, and the pinned Host extension's own
`toolIsolation` on Cook's lowered recipe with IP sockets blocked. The optional
`--start-host` then starts Host with the mock provider, the same memory
connector and IP sockets blocked. It checks discovery of `memory--okfy_show`
and shuts Host down without sending any turn. It uses an inert value and a
fake linger query and never invokes the real manager. This does not substitute
for VM systemd activation, reboot or qualification.
