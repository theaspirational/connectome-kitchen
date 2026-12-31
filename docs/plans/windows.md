# Connectome on Windows: what was measured, and the plan

Status: a plan; steps 2 and 3 were written on 31 December, and nothing of them is in a release or upstream yet. Read on 30 December 2026: pi 1.12.0, npm Host 0.33.0, chronicle 0.9.0, Bun 1.5.0, Host main at db07fd91. Measured on
GitHub's Windows Server 2022, 2025 and Windows 11 ARM machines, and in a container of Windows Server Core 2022 as a plain user, always
against a stand-in model. Nobody has tried it on a person's own Windows 10 yet.

The goal: the agent installs on an ordinary Windows as easily as [pi](https://github.com/badlogic/pi-mono) does, without WSL.

The division of labour decided on 30 December holds here too: what looks after one agent (service, update and way back, doctor, backup)
is the npm Host's, so its Windows support belongs there and should be offered upstream. Kitchen keeps templates, the installer and
several agents on one machine, each with its own version of the Host.

## 1. What makes pi easy, and where Connectome stands

| pi on Windows | Connectome |
|---|---|
| One line of PowerShell, no administrator | The same now: `windows/install.ps1`, 20 to 70 seconds to the first question |
| Every module is JavaScript or ready-made | chronicle has a ready x64 module, but it needs Microsoft's C++ runtime, which a new Windows lacks. No ARM module |
| Node 22.19 or its own installer | Bun, one file, which the installer brings. Node is not needed |
| Nobody's packages run scripts at install | The same: `--ignore-scripts`, hashes from the lock file |
| Finds Git Bash by itself, PowerShell on request | The Host has no shell of its own, and term-sessions-mcp starts `wsl.exe -d Ubuntu`. Ours runs PowerShell, which every Windows has |
| Passes a long Bash command in a variable, since Git Bash cuts long arguments | Ours passes PowerShell commands as base64, and long ones in a file |
| Started by hand, no service | The installed agent the same for now. The Host's branch has a service for Windows |
| Moves a locked native module aside to update itself | Not needed: each version has its own folder |
| Data in the profile, private by its access list | The same. File modes mean nothing on Windows |
| Named pipes as locks | The same for "one window per agent" |

pi's own background server (Pi Roam) has code for named pipes and Windows paths and calls Windows in progress, so pi shows the way for
installing and for the shell, not for a service. Its installer script was not read: this session's network refuses pi.dev.

## 2. What the unmodified npm Host does on Windows

Works on x64, and on ARM through x64 emulation: installing with Bun, the chat in the terminal and by pipe, Cyrillic, a profile with a
space in its name, workspace files, a tool that runs a command, a restart with the conversation kept, `/quit`, Ctrl+C, a Host ended by the
system without losing what it had stored, `--headless` with the web page.

| Breaks | Whose | What helps |
|---|---|---|
| `LoadLibrary failed` on a Windows without the C++ runtime | chronicle | Build with `-C target-feature=+crt-static`: measured, its tests pass and the clean Windows loads it. Until then `vcruntime140.dll` beside the module |
| `Cannot find module '@animalabs/chronicle-win32-arm64-msvc'` | chronicle | The same build for `aarch64-pc-windows-msvc`: measured, the whole Host then runs natively on ARM |
| `EPERM: operation not permitted, fsync` in the update files, backup, own settings, notices home | Host | Pass over a directory's sync, as agent-framework does. Done on the fork's `feat/windows` |
| `EACCES: permission denied, lstat …\ipc.sock`: no fleet child starts | Host | Do without the file's identity there. Done on the same branch |
| `quarantine socket unavailable` at every start, and stop-if-idle's likewise | Host | Listen at the path itself on Windows; the folder is private already |
| Node cannot open `ipc.sock` (`EACCES`), Bun can | Node | Clients run on Bun, or `--socket-path \\.\pipe\…` |
| `this runtime has no process.execve`: an install with releases never starts | Host | Load the Host into the launcher's process: done, section 3, step 2 |
| `service install` refuses | Host | Done, section 3, step 3 |
| No shell without WSL | term-sessions-mcp | PowerShell, or Git Bash where it is found |

The Host's own tests (main at db07fd91) say how much more there is. On Ubuntu 7,139 pass and 4 fail. On Windows 5,318 pass and 1,286 fail;
with the two fixes of the fork's branch 5,839 pass and 727 fail. What is left is mostly `process.execve`, links and modes, the service,
and tests that write POSIX paths. So the chat is close, and what looks after an agent is not.

## 3. The order

Sizes: S up to a day of one agent's work with tests, M a few days, L more.

**1. Small fixes to offer upstream (S).** chronicle's two build lines; the Host's directory sync and fleet sockets (done); the two private
sockets. Each is useful alone and changes nothing on Linux or macOS.

**2. Releases, update and the way back in the Host. Written**, on the fork's `feat/windows-service`.
- `current` is a small file there, since Windows refuses links to an ordinary account, and moving a junction over another.
- Windows has no execve, so the launcher loads the Host into its own process: the same pid for the lock, the same exit code for the service.
- A sign-out leaves the lock behind, and its pid soon belongs to another program: the lock's holder is known by its name and its start.
- A rename that Windows refuses, because an antivirus reads the new file, is tried again for some seconds.

**3. A service in the Host. Written**, on the same branch: `connectome service install`, `start`, `stop`, `remove`.
- The account's Run key starts a small script of Windows' own script host, which opens no window, and that a supervisor in Bun.
- The supervisor starts the Host again after any exit but 0, waits longer each time it fails, and writes the log.
- Stopping goes over `ipc.sock`, and after 90 seconds by force. When the supervisor ends, Windows ends the Host with it.
- The resident runs while its user is signed in. A sign-out ends it at once, and the next sign-in starts it again.

**4. Backup, restore and stop-if-idle in the Host (M).** Their guards compare the owner's number and the mode, which Windows does not have.
They need the folder's access list read once, in one place.

**5. Kitchen with the general template (M).** The smallest useful Kitchen on Windows installs from a template, lists, chats, updates and
deletes, and holds several agents, each on its own release of the Host.

`windows/connectome.mjs` does this now, for one fixed template. A version is a folder with its own Bun, Host and modules; `agent.yaml` names
the agent's version, and that version's own code opens its chat. A new program moves nobody. `connectome update <name>` moves one agent
and first copies its conversation, since a newer Host may write what an older one cannot read. The installer keeps every version that an
agent names, and the one before the last. What is left: read the template's bundle in place of the fixed recipe, take the Host's release
from it instead of from the program, and use the Host's service from step 3.

**What an agent's Host can do.** The changes of steps 1 to 4 reach only an agent whose Host has them, so Kitchen asks before it offers
anything:
- The Host's package says it in a file, per system, for instance `"win32": ["chat", "headless", "service", "update", "backup"]`. A file can
  be read without starting that Host, on any system, and before the version is put in place. This is one more small thing to offer upstream (S).
- For releases without the file, 0.33.0 and older, Kitchen carries a short table: on Windows they have the chat and `--headless` only.
- A name missing from both means "no". Kitchen then says which release has it and offers to move the agent; it never tries and fails.
- One agent's service is that agent's Host's own, under a name made of the agent's folder, so two releases never share one.

| Part of Kitchen | On Windows |
|---|---|
| Service (`launchd.ts`, `guard.ts`, systemd text in `deploy.ts`) | Not carried over: the Host's service |
| Administrator's store (`store.ts`, `prerequisites.ts`, `kitchen-store`) | Not carried over: programs live in the profile, one folder per version |
| Atomic replacement (`atomic.ts`) | "Put there unless something is" is a plain folder rename, which refuses an existing one. Exchanging two folders has no equal: two renames with a note of the first |
| Locks (`platform.ts`, `flock.ts`) | A named pipe, as in `connectome.mjs`: S |
| Private files (`0600`, owner checks in some 40 files) | One function that asks the access list: M. Without it the checks refuse everything |
| Questions (`prompt.ts`, `terminalPath`) | Its own reading of the console, as in `connectome.mjs`: S |
| Paths (`/proc/self/fd`, `/.vol`, PATH with `:`) | Behind `platform.ts`: M |
| Deployment by Cook | Not on Windows |
| Bundle Memory with OKFy | Step 6 |

The engine (`deploy.ts`, `ops.ts`, about 6,000 lines) rests on systemd, owners and descriptors. Carrying it over would be L and would give
what the Host will have by then. So Windows takes the general template's way only.

**6. Bundle Memory (M to L).** Probed on 31 December with the ninth build's sources.
- OKFy does not load on Windows at all: `import fcntl` at the top of four of its modules. With stand-ins for `fcntl` and for four names
  of `os`, 43 of its 44 tests pass there.
- The Host's extension: 1,019 of 1,711 of its tests pass with those stand-ins; on Linux, in the same setup, 1,756 of 1,876. Four files
  ran out of time there. Many of the failures are the tests' own (`PATH=/usr/bin:/bin`). What stops the extension itself: a check of owner
  and mode before OKFy may write, a sync of a directory, and an environment for Git and Python without the variables that Windows needs.
- Python 3.11 or newer has to come with it, as Bun does. Git the installer offers since 31 December.
- Order: OKFy's locks and file calls behind one small module (S to M, offered to its author), the extension (M), Python in the installer (S).

**7. The rest.** Telegram and other connectors that are plain TypeScript should run as they are; each needs one run. Windows on ARM can go
native when chronicle has the module.

## 4. What Windows cannot be promised

- **Running without a login.** Starting before the person logs in, or going on after they log out, needs an administrator once.
- **Modes.** The key and the conversation are private by the profile's access list. Administrators and SYSTEM can read them.
- **A tidy stop.** Closing the window or ending the session ends the Host at once. What was stored stays (measured); a reply under way is lost.
- **Everything that a command started.** `taskkill /T` follows parents; a program that left the tree goes on.
- **Commands written for Bash.** The agent gets PowerShell, on an old computer version 5.1.
- **A computer that sleeps.** Windows does not wake for the agent.

## 5. Computers

Windows 10 from version 1809 (Bun's own limit, and `install.ps1` checks it) or Windows 11, 64-bit. A processor with SSE4.2, so from about
2009; Bun has had one x64 build since it dropped the baseline one, and picks AVX2 by itself. chronicle's module asks for nothing newer.
Windows 7, 8 and 32-bit Windows are out. The classic console of Windows 10 is older than the one tested here; pi lists faults of its own
interface there and advises Windows Terminal.

## 6. Upstream, each only with Vasyl's yes

1. chronicle: the C runtime inside the Windows module, and an ARM64 module.
2. Host: directory sync and fleet sockets on Windows (fork branch `feat/windows`).
3. Host: releases, update and the service on Windows (fork branch `feat/windows-service`).
4. Host: a file in the package that says what this release can do on which system (section 3, step 5).
5. Host: the private sockets, then step 4 above, each as a pull request of its own.
6. term-sessions-mcp: PowerShell or Git Bash where there is no WSL.
7. Host, on every system: in a plain terminal chat each answer leaves "discord send failed … had no channel to go to" in the
   conversation, where the agent reads it too.
