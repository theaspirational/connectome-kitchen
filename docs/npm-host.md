# Agents whose Host looks after itself

A template can pin a release of the Host as npm has it, unmodified. Such a Host has its own installation, service, switch to another
release and doctor, so connectome-kitchen leaves those to it and brings what stands above one agent: which release it is, the
connectors, the settings that the person chose, the keys, and the one command for every agent of the account. The code is
`src/kitchen/host-agent.ts`; its first comment shows the files of such an agent and who owns each.

[connectome-default-agent-template](https://github.com/theaspirational/connectome-default-agent-template) is the template that uses this,
and its rehearsals do on clean machines what a person does.

## In the template

```yaml
pins:
  bun: {min_version: 1.5.0}
  host: {version: 0.33.0, commit: <40 hex>, input: host.lock.json, sha256: <digest>, tree_sha256: <tree digest>}
  connectors: {input: connectors.lock.json, sha256: <digest>, tree_sha256: <tree digest>}   # optional
connectors:                                                                                 # servers of the recipe's mcpServers
  telegram: {entry: telegram/src/index.ts, commit: <40 hex>}
```

- `version` makes it this form. Host 0.32.0 is the oldest that is looked after; an older one is refused before anything is written.
- Both `input` files are lists of the form `connectome.kitchen-assembly/v1` (`src/kitchen/assemble.ts`): archives of npm, with the
  registry's sha512, and of GitHub, with the digest of their files, plus small texts of the template. The tree is put together on the
  person's machine and checked against `tree_sha256`. Nothing is compiled and no script of a package runs.
- `commit` is for people and is not verified.
- `install.quick: true` asks a new agent only for the way to its model, and `install.releases: OWNER/REPOSITORY` says where
  `connectome update` looks for a newer release.

## What each command does

| | |
|---|---|
| `connectome install` | First: the Host's own setup and `service install`. Later: a newer Host by the Host's own switch, which copies the data and goes back by itself; other changes are written, and taken back when the agent does not come up with them |
| `update [NAME] [--all]` | Looks for the template's newest release, shows what is new, and asks |
| `update NAME back [keep\|restore]` | The Host's own way back. The next `update` offers the newer one again |
| `chat`, `web`, `start`, `stop`, `login`, `delete` | As for every agent |
| `verify`, `readback` | The Host's `doctor` |
| `doctor`, `send`, `quarantine` | The Host's own words, passed to this agent's Host as they are |
| `list` | Every agent of the account, of both forms: its Host's version, its template, and whether it runs |

A word that this agent's Host does not have is refused with what does the same for that agent. connectome-kitchen has a version of its
own, one for the account: a new one changes no agent, and an older installer does not put an older one in its place (`knows` and `built` in
`kitchen-bootstrap.sh`; installers before that do not know it, and running the newer one again brings it back).

## Limits

- The Host is shown one release only, the one that the template pins: `npm_config_registry` in the agent's `.env` is a `data:` address.
- `.env` is read by Bun, so a key with `$`, a backslash or both kinds of quotation mark is refused.
- On Linux the account must be allowed to linger. It is turned on where polkit allows it, else the installer stops before its first
  question and shows the one command for an administrator.
- On macOS the agent runs while its person is logged in at the screen.
