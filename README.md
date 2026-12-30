# connectome-kitchen

Installs, runs, updates and removes [Connectome](https://animalabs.ai/connectome/) agents, on Linux and on macOS with Apple silicon. And it lets one person capture an agent as a template that others can install, follow and build on.

Connectome is Anima Labs' open-source platform for AI agents that carry on over time, with one continuous memory. Running such an agent yourself means bringing many parts together and keeping them together: exact versions of the runtime and its packages, a recipe, the agent's memory, its credentials, a service in the background. connectome-kitchen puts all of that into two files:

- a **template**, `template.yaml` in a Git repository: what makes this kind of agent, with every version pinned by commit and SHA-256, its recipe, its starting memory, and the questions to ask whoever installs it;
- an **agent**, `agent.yaml` in a folder of its own: one line that says which template, at which commit, and only what is this agent's own: its name, its model, its settings.

connectome-kitchen is a separate project, not a part of Connectome and not made by Anima Labs. Its command is `connectome`; `kitchen` is the same command by the name of the project.

## See it work

[connectome-bundle-memory-agent-template](https://github.com/theaspirational/connectome-bundle-memory-agent-template) is the first template: a personal agent with an experimental memory, which installs with one command on a Mac or on Ubuntu. [connectome-default-agent-template](docs/npm-host.md) is the plain one: Connectome as its authors publish it, with the memory that it has by default. For any template:

```sh
connectome install --from github.com/OWNER/TEMPLATE
```

It asks for a model, a name and what else the template wants to know, builds the agent, checks it and starts it. Everything of the agent is then in one folder:

```
~/connectome/mac/
  agent.yaml      its settings
  memory/         what it remembers: notes with a Git history, for you to read too
                  (memory-<id>/ beside it: the clean memory of a conversation that /session new began)
  conversation/   what you and it have said
  secrets/        the keys and sign-ins for its model
  system/         its own copy of its program
```

```sh
connectome chat mac        # talk to it; /detach leaves it running
connectome web mac         # its Web UI, where you turned it on: the address, login and password
connectome stop mac        # stop it; its memory and conversation stay
connectome start mac       # start it again
connectome update mac      # move it to a newer release: shows what would change, asks, keeps memory and settings
connectome verify mac      # check everything, changing nothing
connectome list            # every agent, its version of Connectome, and whether it runs
```

With one agent on the account the name can be left out. An agent whose files are elsewhere is named by its settings: `--decl /full/path/to/agent.yaml`.

## What it takes care of

- **Start from a template, keep exact pins.** Most agents begin from a shared template repository pinned by commit and SHA-256 digest. You set only your agent's name, account, model, paths, tool locations, Git identity, the settings the template exposes, and agreed digests for edited seed files, while inheriting pinned runtimes and packages. A [template can offer multiple model bindings](docs/kitchen-cli.md#declared-model-bindings): the model you pick selects the provider, credential slots and checks. A permitted binding switch is an explicit, stopped update that preserves the agent's state.
- **Refuses before writing when inputs do not match.** Every fetched or staged input is verified against its declared SHA-256 digest before anything reads it. Unknown keys, version ranges, unsafe directory permissions, and credential-shaped strings in declarations or recipes are refused before files are created.
- **Never overwrites existing agent state.** When a template includes initial memory or state, `prepare` creates a fresh copy in a scratch directory, runs the template's checks, and publishes it atomically without replacement (`RENAME_NOREPLACE`). If anything already exists at the target state path outside kitchen's own marker, `prepare` refuses rather than overwriting or silently adopting it.
- **Verified before every start.** `verify` checks inputs, host prerequisites, the prepared build, agent state, secrets file permissions, and service configuration read-only before the first start. `start` installs a blocking `ExecStartPre=` systemd drop-in (`connectome verify --local`) and confirms systemd has loaded it before allowing the unit to start, so restarts and reboots run the same local checks.
- **Private secrets, machine-readable receipts, no npm runtime dependencies.** Secrets live in a `0600` file (or are passed on a file descriptor) and never appear in declarations, command arguments, Git config, or receipts. Every command prints one structured JSON receipt line to `stdout` (with optional `--human` output on `stderr`), keeps numbered `0600` receipts for mutating operations (`connectome new` writes only the declaration), and uses Bun for atomic filesystem operations.

## Step by step

`connectome install` does all of this in one go. The single steps are for scripts, and for looking at each one.

The CLI runs on Bun 1.4.4 or newer (with `bun:ffi`) on Linux with glibc; the launcher `kitchen-bootstrap.sh` writes
names that Bun, and Node is not needed (the Git form runs connectome-kitchen on Node 24.14.0, whose archive reader is verified on Node
only: bootstrap it with `KITCHEN_NODE`; connectors that declare it run on Node too).
See [atomic publication](docs/kitchen-cli.md#atomic-publication). For templates that take the machine's own Bun
and Python, `connectome install` at a terminal checks them first and offers to install missing or older ones
(official, checksum-verified sources, only after you confirm); see
[machine prerequisites](docs/kitchen-cli.md#machine-prerequisites-checked-first-offered-for-installation).

For an offline install or update without building the Host, see [prebuilt Host releases](docs/prebuilt-host.md).

### 1. Create an agent from a template

Initialize a new agent declaration from a template repository:

```sh
connectome new my-agent --from github.com/<you>/my-agent-template
```

This writes a small declaration file (`~/connectome/my-agent/agent.yaml`, or where `--out` says) that extends the template at its exact commit and digest. Edit the few fields specific to your agent—such as its name, account, model, Git identity (if the template uses Git-backed state), and the path to your secrets file.

### 2. Bind your provider credentials

Anthropic and OpenAI Responses templates need only their declared provider
credentials. A ChatGPT subscription (`openai-codex`) instead takes a private
per-agent login, which `connectome install` makes with a code that you type in your
browser. See [Agent CLIs and Codex login](docs/kitchen-cli.md#agent-clis-and-codex-login).

Create your private secrets file (`0600`, inside a `0700` directory) with the secret names the template declares:

```sh
install -d -m 0700 "$HOME/connectome/my-agent/secrets" "$HOME/connectome/my-agent/secrets/keys"
install -m 0600 /dev/null "$HOME/connectome/my-agent/secrets/keys/keys.json"
# Populate with a JSON object matching the declared secret names, e.g. {"PROVIDER_API_KEY": "<your-key>"}
```

Secrets never go into `agent.yaml`, command-line arguments, or Git repositories.

### 3. Fetch, build, verify, and start

Run the lifecycle for your agent, by the name of its folder or with `--decl /full/path/to/agent.yaml`:

```sh
# Fetch pinned inputs into inputs.dir and verify SHA256SUMS (with `connectome new`, the only steps that use the network, unless `build.network` is `public`, the default, which lets `prepare` reach package registries; `build.network: none` isolates the build)
connectome fetch my-agent --human

# Preview the build id, inputs, host checks, and state plan (writes nothing)
connectome plan my-agent --human

# Create fresh initial state (when absent) and prepare the pinned build
connectome prepare my-agent --human

# Run all pre-start checks read-only (exit 0 when green, exit 3 when any check fails)
connectome verify my-agent --human

# Install the systemd user unit and blocking ExecStartPre check, then start the agent
connectome start my-agent --human
```

You can also supply secrets over a file descriptor at activation time (`connectome start my-agent --secrets-fd 0`).

### 4. Inspect or retire the agent

```sh
# Inspect the deployed build, pins, unit state, and (when stopped) agent state snapshot
connectome readback my-agent --human

# Stop the unit and remove managed unit files and active pointer (keeps builds, secrets, and state)
connectome stop my-agent --human
```

## Extending a template

A template repository provides a base declaration (`template.yaml`) with exact runtime, package, and recipe pins, plus any optional seed state and verification checks:

```yaml
# Inside github.com/<you>/my-agent-template (template.yaml)
schema: connectome.kitchen-agent/v1
build:
  network: public
pins:
  node: {version: 24.14.0, sha256: <64-hex sha256>}
  bun: {version: <x.y.z>, input: bun, sha256: <64-hex sha256>}
  cook: {commit: <40-hex commit>, input: cook.bundle, sha256: <64-hex sha256>}
  host: {commit: <40-hex commit>, input: connectome-host.bundle, sha256: <64-hex sha256>}
  packages:
    agent-framework: {name: "@animalabs/agent-framework", version: <x.y.z>, commit: <40-hex commit>, input: agent-framework.tgz, sha256: <64-hex sha256>}
agent:
  provider: <provider>
  model: <default-model>
  recipe: {input: recipe.json, sha256: <64-hex sha256>}
  secrets: [PROVIDER_API_KEY]
```

Instead of a bundle, `pins.host` may name an exact commit of an HTTPS Git repository and that commit's tree:
`host: {git: https://<host>/<org>/connectome-host.git, commit: <40-hex commit>, tree: <40-hex tree>}`. `connectome fetch`
and `prepare` fetch that commit into a private repository of the agent and check its tree before Cook uses it; `plan`
only states what it expects. See [Host from Git](docs/kitchen-cli.md#host-from-git-pinshostgit) for its limits.

Your agent's `agent.yaml` inherits that pinned base and sets only what differs for your instance:

```yaml
schema: connectome.kitchen-agent/v1
extends:
  source: github.com/<you>/my-agent-template
  commit: <40-hex template commit>
  sha256: <64-hex template digest>
name: my-agent
user: <account>
home: <home>
paths:
  base: <home>/connectome/my-agent/system/program
  root: <home>/connectome/my-agent/system/program/my-agent
  unit_dir: <home>/.config/systemd/user
  secrets_file: <home>/connectome/my-agent/secrets/keys/keys.json
  data_dir: <home>/connectome/my-agent/conversation
  state: <home>/connectome/my-agent/memory
inputs:
  dir: <home>/connectome/my-agent/system/downloads
git:
  name: My Agent
  email: 12345678+my-agent@users.noreply.github.com
agent:
  model: <your-chosen-model>
```

Because `extends` pins the template by commit and digest, upgrading an agent to a newer template release is an explicit, auditable edit to those two fields followed by `fetch`, `plan`, `prepare`, `verify`, and `start`; a release that changes the runtime stack starts only when the template's compatibility check passes.

### Make your own template

To share a reusable agent setup, publish a Git repository containing:

1. A base `connectome.kitchen-agent/v1` declaration (`template.yaml`) with exact versions, commits, and SHA-256 digests for the runtime, packages, and recipe.
2. The agent's recipe and any optional initial state seed (such as a Git bundle for starting memory or workspace files) referenced by digest.
3. Any template-specific pre-start checks and readback rules your agent type expects.

Downstream users point `connectome new <name> --from <your-template-repo>` at your repository and inherit the whole pinned stack without duplicating it.

For the full standalone declaration schema, recipe rules, exit codes, and error codes—including writing a complete declaration by hand without a template—see [docs/kitchen-cli.md](docs/kitchen-cli.md).

### Sharing external runtimes across Linux accounts

A template can pin an external package once for the whole machine. connectome-kitchen checks its full tree
under `/opt/connectome/store/sha256/` and prints one administrator command for missing packages.
Each agent keeps its own state and credentials. See [Shared external packages](docs/kitchen-cli.md#shared-external-packages).

## How it works

1. **Strict declaration and input verification.** `kitchen` parses JSON or a strict block-YAML subset (no anchors, tags, duplicate keys, or ambiguous scalars), resolves any pinned `extends` template, enforces a closed schema, refuses to run as root, and hashes every declared input in `inputs.dir` against its SHA-256 before reading it.
2. **Content-addressed builds and imports.** Under a per-agent `flock`, `kitchen` calls its deployment engine (`connectome.kitchen/v1`) to prepare `<root>/builds/<request_id>/`, where `<request_id>` is derived from the canonical configuration and pins. Each Cook build uses its own empty Bun cache; setting `build.network: none` runs Cook inside an isolated Linux network namespace (`unshare --map-current-user --net`). Prebuilt releases skip Cook and record verified runtime bytes and local materialization, not isolation.
3. **Protected state and verified service starts.** `prepare` initializes fresh agent memory/state from the template without touching `~/.gitconfig` or existing directories, and enables user linger when needed. `start` verifies all checks under lock, installs the `connectome-<name>.service` systemd user unit alongside kitchen's `50-kitchen-local-check.conf` `ExecStartPre=` drop-in, confirms systemd loaded the blocking check before starting the unit, and records numbered `0600` receipts under `<root>/kitchen/receipts/`. `readback` inspects the deployed build, unit state, and (only from a verified temporary copy while the unit is positively stopped) persistent state. `remove` stops and retires only the unit artifacts kitchen owns, leaving builds, secrets, and agent state untouched.

## Development

connectome-kitchen runs on **Bun 1.4.4** or newer. Building it (`tsc` and `scripts/bundle-esm.mjs`, which links with `node:vm`) needs **Bun 1.5.0** or newer and no Node. The `node --test` suite uses **Node `24.14.0`** on Linux x64, the version the archive reader of the Git form is verified on (`engines.node` in `package.json` is `>=24`); it also runs with `bun test` (one file per process; its Git-form fixtures run connectome-kitchen on the Node 24.14.0 at `/usr/local/bin/node`, as the Git form does). Development dependencies (TypeScript and Node typings) are compile-time only.

```sh
bun install --frozen-lockfile --ignore-scripts  # TypeScript and the Node typings, as package-lock.json pins them
bun run typecheck          # Type-check strict TypeScript sources
bun run build              # Compile src/ to dist/ (ESM)
npm test                   # Build and run the unit test suite (Node)
npm run check:public       # Scan the working tree against public-content rules
npm run check:public:dist  # Scan compiled dist/ against public-content rules
```

Further documentation:

- [docs/kitchen-cli.md](docs/kitchen-cli.md) — full CLI contract, standalone declaration schema, checks, receipts, and operational procedures.
- [CONTRACT.md](CONTRACT.md) — internal engine JSON contract (`connectome.kitchen/v1`).
- [docs/engineering-notes.md](docs/engineering-notes.md) — contributor engineering notes, repository layout, offline installation, and verification tooling.

## License

MIT — see [LICENSE](LICENSE).
