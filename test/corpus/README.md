# Deploy corpus

Run `npm run build` first. The three synthetic cases exercise takeover of a
running deployment, a second apply, relocation of Kitchen and Node, and an
upgrade to a new release. Each case checks calls to Cook, restarts, the
current build and filesystem changes. The test runs the compiled TypeScript
engine through `ts_driver.mjs`.

```
python3 test/corpus/corpus.py check --corpus synthetic
```

Use `--case NAME` to select a case and `--node NODE` to select a Node binary.
`npm test` runs all three cases. `import-layer` builds a private corpus outside
this checkout. Use `--corpus DIR` to exercise it.

The sandbox models ownership and uses stand-ins for Cook, the service manager
and the unit verifier. The adapter records calls to `verify_cook`. Actual
checkout verification, host services and the real Cook binary require
separate integration tests.

## The adapter's output under the name of its contract

```
python3 test/corpus/adapter_contract.py check  [--node NODE]
python3 test/corpus/adapter_contract.py record [--node NODE] [--replace]
```

Since the number in the contract name is all that tells the builds of two
adapters apart, it has to be raised when the adapter puts something else into
a build. `check` starts the TS adapter by itself on each public case, as the
engine starts it, and holds what it leaves against
`adapter-contract/<name>.golden`: status, output, how cook was called, and
every file with its mode and text (the recipe written or staged, the layout,
the framework record, the lock after post-processing). `npm test` runs it
(`test/unit/adapter-contract.test.js`), with three changed adapters that it
must fail on.

The present name is `kitchen-cook-adapter/3` (ruling D7): `/2` with the cook
pin moved to 33ca463. Its record is that of `/2` with the pin in the request
and in the call of `verify_cook`, and with nothing else changed; the record
of `/2` stays as it was made and nothing checks it. Since `/2` (ruling D6)
the record holds the environment names of each cook call as the adapter hands them, with
`BUN_INSTALL_CACHE_DIR` and `COOK_PASS_ENV`: an empty Bun cache of the
build's own is part of the contract, because it can change which package
versions an install resolves. The record of `/1` left those two names out,
on a ground a review showed false; it stays as it was made and nothing checks
it. No public case has a source repository at a local path, so no record
shows Git's configuration names; `test/unit/test_takeover.py` and
`test/unit/isolation.test.js` hold those, with a real Git.

When it fails because the adapter changed: raise the number in `src/cook.ts`,
build, and `record`; the new name gets a record of its own, the old record
stays, and every agent is built anew once. `record` refuses to rewrite a
record under a name for a change of the adapter. The cases and stand-ins can
change the output too; the record keeps their digests, `check` fails when
they are stale, and `record --replace` rewrites only then. The check sees
what the three public cases exercise and nothing beyond.

## A case that replays a real build

```
python3 test/corpus/corpus.py import-build --corpus DIR --base CASE --name NAME --build COPY [--cooked LOCK]
```

`COPY` holds the files of one build as a deployed host has them: the lock,
`deployment.json`, `cook-recipe.json`, the two layout files, the launcher, the
unit and `.prepared`. `CASE` is the case with the deploy inputs the build was
made from. The command refuses unless the two belong together: the recipe is
the one the layer pins, the launcher and the unit are the ones the lock names,
and the engine's request for `CASE`, with the committed recipe pin and the
role's cook command, is the copy's `deployment.json` and gives the copy's
request id. The new case is `CASE` with the real recipe and with `cook_build`.

In such a case `replay_cook.py` stands where `stand_in_cook.py` does. It
writes the lock, the launcher and the unit of the real build, carried to the
sandbox: paths under the sandbox root, the request id of the run in place of
the real one, and the digests of the three files whose bytes that changes. It
takes out the provenance the adapter adds, since the adapter under test has to
add it, and it refuses a call the real build could not have come from (the
unit name, the host repository and commit, Bun, Node, the layout, the recipe,
the archives and their order). The takeover test then exercises the deployment as usual.

The lock as cook wrote it. A copy holds the lock after the adapter rewrote
it, sorted, so by itself it does not say in which order cook wrote the keys,
and the replay then writes the lock sorted. `--cooked LOCK` adds the lock as
cook left it, taken before the adapter read it (`scripts/rehearse/cook-keep`
keeps it during a rehearsal). `import-build` refuses unless it says what the
copy's lock says without the provenance. The replay then writes those bytes,
carried as text: cook's key order, indentation and final newline. The TypeScript adapter reads those bytes.

Limits. The application, the engines and the per-request configuration
directory are not in a copy and are not made up. The snapshots are copied from
the archives of the case after their size and digest matched the lock. Cook
itself does not run in the corpus; a rehearsal runs it (below).

The public case `example-replay` is `example` with a made-up build in that
shape: absolute launcher and unit paths, engine records, a checkout path,
snapshots named by digest, an output outside the build, modes 0700 and 0600, a
credential name nobody declared, and a lock in the key order cook writes.

## A rehearsal: the engine and a real cook on a real account

```
node scripts/rehearse.mjs check|apply|verify --input <absolute rehearsal.json>
```

`scripts/rehearse.mjs` runs contract v1 `plan` and `apply` for one deployment
that is installed and never started (`activation: install_only`), as the
account that owns it, with the real adapter, the real `verify_cook` and a real
cook. Nothing stands in. It is not the operational CLI (phase 7).

- It logs every step as one JSON line and keeps the receipts, one file per
  call of the engine (`<NNN>-<mode>-<command>.receipt.json`, numbered on
  across runs), so a later run never writes over an earlier receipt.
- It refuses to run as root, for another account or home, with any activation
  but `install_only`, or without the user manager's runtime directory.
- `scripts/rehearse/systemctl-readonly` stands in front of the service manager
  and passes `is-active`, `show` and `daemon-reload` only.
- The engine may start three things: its adapter, that reload, and
  `systemd-analyze --user verify`.
- `scripts/rehearse/cook-keep` is named as the cook runtime. It runs Bun with
  the adapter's arguments unchanged and keeps what cook printed and the lock
  as cook wrote it.
- A secrets file is written only where none is, from a template of
  placeholders under the declared names.
- After `apply` it copies the build's small files in the layout `import-build`
  takes, so the build comes back as a case with `--build` and `--cooked`.

The input (`connectome.kitchen-rehearsal/v1`) holds the contract request
without `systemctl`, the service manager's path, the secrets template, the
pinned input files with their digests, and the home and build name the
rehearsal was prepared for. The runner refuses when the engine names the build
otherwise: an input is then not what the rehearsal was prepared with. Where
the bundle and Node are no longer matters to the name (ruling D5).
`test/unit/test_rehearse.py` runs it on the public `example` case behind the
corpus seams (a modelled host, a stand-in cook, the fake service manager).

## A takeover: a running deployment of the role, in two steps

```
node scripts/takeover.mjs check|prepare|verify|start --input <absolute takeover.json>
```

`scripts/takeover.mjs` runs contract v1 `plan` and `apply` for one deployment
that the role made and that is running (`activation: start`), as the account
that owns it, with the real adapter and a real cook. It is not the operational
CLI either. The build and the restart are two steps, so that two operators can
run them:

- `prepare` is `apply` with `phase: prepare`. Cook makes the new build beside
  the running one; the engine adds the build directory and one entry of
  `state/ownership.json`. The pointer, the unit, its drop-in, the enable link
  and the secrets are not touched, and the runner fails if any of them, or the
  unit's process, is not what it was before the step.
- No file of a build that was there is touched either. Bun links package
  files from its cache and sets modes on the linked inodes, so the adapter
  gives it a cache of the new build's own for the one cook run
  (`src/isolation.ts`) and refuses a build that shares a file with another
  build. Git links the objects of a repository at a local path; for one the
  recipe names, the adapter has Git take it over its transport.
- The runner measures it. Before and after a step it takes, of each build it
  measures, the build directory itself and every entry under it (type, mode,
  owner, group, size, link count, inode, modification and status change
  time, a link's target; no contents). The builds measured are all that were
  under `builds` before the step, but for the requested build in `prepare`
  and `start`, which write it; `verify` writes no build and measures the
  requested one too, also when it is the one that runs.
  `untouched_by_this_run` is true only if all of that is as it was, with the
  pointer, the links and the process; false if something changed; and null
  if nothing was seen to change and something of it could not be read: an
  entry of a build, the unit file or a drop-in file, or a property the
  service manager did not answer for: its `show` failed, or ended well
  without the number that the main process id and the restart count always
  are (0 is a number; a time stamp that is not set is empty and answered).
  Two equal "unreadable" marks, or two empty answers, are not an unchanged
  deployment. `prepare` and `verify`
  end with status 3 on false and on null, and the log names what was not
  read (`could_not_be_read`, and `first_not_read` of each build).
- The log line says what it covers: `builds_measured`,
  `requested_build_measured`, `measurement_complete`, `measured` and
  `not_measured`. Not measured, and said so there: file contents, access
  times, what a symbolic link names, the requested build where the step
  writes it, what could not be read, the directory `builds` itself and the
  rest of the root beside the pointer, the agent's state directory, the
  account's own Bun cache, a change that was put back between the two
  moments, and who made a change. It is two looks at the file system, not a
  watch and not a sandbox: a change is seen after it was made.
- `start` is `apply` with both phases on a prepared build: the environment
  file, the pointer, the links, one `daemon-reload`, one `restart`, health.
  It refuses a build that is not prepared, so it never runs cook.
- `activation: install_only` is not a first step here: the engine refuses it
  while the unit is active (`E_UNIT_ACTIVE`), and the runner refuses any
  activation but `start`.
- `scripts/takeover/systemctl-guard` stands in front of the service manager.
  In `check`, `prepare` and `verify` it passes `is-active` and `show` only; in
  `start` also `daemon-reload` and `restart` of the deployment's one unit.
- `verify` reads the secrets file in place and says, by name and yes or no,
  whether every declared name is there and whether `start` would write the
  environment file the running build has. No value, length or digest of a
  secret is logged.
- The recipe is read where the input says its bytes are (the running build's
  staged copy will do) and held against the pin of the configuration, so the
  configured path need not be readable by the account.

The input (`connectome.kitchen-takeover/v1`) holds the contract request
without `systemctl`, the service manager's path, the pinned input files, the
recipe's source, and the home, the account, the name of the running build and
the name of the new one. `test/unit/test_takeover.py` runs the four modes on
the public `example` case after the role's own apply through the Python
engine, behind the corpus seams, and a `start` whose restart fails: the engine
takes it back to the running build.

A first install is the same runner with `live_build: null` in the input:
nothing is deployed. The runner then holds, in place of an engine's root and
a pointer that names the running build, that `builds` has no build but the
requested one, that `current` is not there (in `verify` and `start` it may
name the new build), and that the account has no unit link, enable link or
drop-in directory of this deployment. `prepare` makes the root and the build;
`start` installs and starts the unit through the guard's mode `first-start`,
which passes what `start` passes and `stop` of this one unit. The engine
takes a failed first start back with that `stop`; refused, its take-back
fails and leaves the unit link, the enable link and the drop-in with a
failed unit. `test/unit/test_takeover.py` runs the four modes on a sandbox
where nothing is deployed, a first start whose restart fails (nothing is
left installed, and the next start succeeds), and the refusals where a
build, a pointer or a unit is there.
