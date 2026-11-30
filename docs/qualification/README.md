# 0.1.0 release qualification — pending

An owner-approved disposable VM is required. Do not treat the in-tree tests as
qualification, and do not write `0.1.0.md` until the maintainers have run the procedure.
The [operator kit](../../qualification/README.md) stages inputs, runs these checks
and renders the actual results without treating a public Prepare retry as an offline build.

| Pending claim | Evidence still needed |
| --- | --- |
| C3 | Clean-machine run of both a bundle-memory template and a plain agent template. |
| C5c | The full quick start on the clean machine with the pinned Host. |
| C12c | Real systemd restart and reboot with linger; a red frozen-file check must block the Host. |

## Checklist from [slice-2 §4, 2n](../plans/slice-2.md#2n-release-qualification-and-documentation)

**Clean-machine qualification**, run by the maintainers on a disposable VM with a real systemd user manager. It is
not `npm test`. The report is committed as `docs/qualification/0.1.0.md`.

- [ ] **Setup**: a fresh non-root account; a sudoers rule only for `loginctl enable-linger <user>`; no `~/.gitconfig`;
  a template in a local repository and on a loopback mirror; the network removed after `fetch`.
- [ ] **The quick start, command by command**: bootstrap, `new`, edit, secrets file, `fetch`, `plan`, `prepare`,
  `verify`, `start` (the real pinned Host).
- [ ] **Live-key delivery by the real manager**: the test reads `/proc/<MainPID>/environ` of the running Host, compares
  the declared name's value with the canary inside the test, and prints only the result. The **non-network Host
  probe** is whatever 2i's measurement found (for example a provider pointed at a closed loopback port, so that no
  request leaves the machine). If 2i found none, the report says that provider integration is not shown, and no
  README claim depends on it.
- [ ] **Idle replay** on the running deployment: `fetch`, `plan`, `prepare`, `verify`, `start`, `readback`, each
  `changed: false`. `fetch` always contacts its source (§2.2), so the replay runs on the instance whose
  `extends.source` is the **local** template repository, which stays reachable with the network removed; the
  loopback-mirror instance is replayed before the network is removed. `new` is excluded (its output exists by
  design), and so is `remove`.
- [ ] **Destructive and recovery sequences**, each on its own:
  - [ ] `systemctl --user restart` (the `ExecStartPre` runs, and the journal holds no value);
  - [ ] a reboot with linger;
  - [ ] a stop, then `readback` (copies, milestone);
  - [ ] an upgrade to a second template commit, and back;
  - [ ] a rotation (`start --secrets-fd 0`);
  - [ ] `remove`, `remove`, `start`.
- [ ] **The canary is scanned for in every file of the account and in the journal.** The only hits allowed are the
  two copies of §2.11.

Run the quick start for both templates. During restart/reboot qualification include
the C12c red frozen-file case; prove the failed local check prevented the Host from
starting, then restore the agreed bytes.

**Record limits rather than substituting evidence.** The checklist is the plan's
procedure. O6 leaves offline `prepare` unsupported: if the removed network prevents
a public build, record that limitation and coordinate any change to the procedure
with the owner. The shipped bundle-memory milestone is `unsupported`; record that
status, not a synthetic Review success. The canary scan may find the operator file
(in file mode) and the current build's private environment; after confirmed
retirement the retired build's environment is explicitly retained. Follow the
[retention rules](../kitchen-cli.md#secrets-and-live-mode) for each sequence, and
record any unexpected hit without printing its value.
