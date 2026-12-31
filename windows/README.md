# connectome on Windows: a first, simple installation

One line in PowerShell installs it, asks which model to use and opens the agent's chat:

```powershell
powershell -c "irm <address>/install.ps1 | iex"
```

It needs no administrator, no WSL, no Git, Node or Python. Everything is in one folder, `connectome` in the profile.

```
connectome\agent\       agent.yaml  its settings
                        conversation\  what you and it have said
                        files\  its notes and what it makes
                        secrets\  its key or its ChatGPT sign-in
                        system\  what the program keeps for it
connectome\.program\    the program: Bun, the Host from npm, this command
```

`connectome chat` opens the chat, `/quit` closes it. `connectome help` lists the rest.

Several agents can live side by side: `connectome install` makes one more. Each stays on the version it was made with, its own Host and Bun
included. `connectome update` brings a new program and moves nobody; `connectome update <name>` moves one agent.

Where the computer has no Git, the installer offers to install Git for Windows first, for this account only. A no is kept, and
everything but what needs Git works without it.

## What it needs

- Windows 10 version 1809 or newer, 64-bit, or Windows 11 on ARM.
- A processor with SSE4.2, which processors have since about 2009. AVX2 is not needed.
- About 400 MB, and about 500 MB more with ChatGPT, whose sign-in is the Codex CLI's.

## What it lacks

- The agent runs only while its window is open. There is no service and no start at login.
- One way to talk to it: the terminal. No web page, Telegram or Discord is set up.
- No template and no plugins: the agent's instructions are in `connectome.mjs`.
- There is no command that takes an agent back to the version before. Its conversation from then is kept in `system\before-<version>`.
- The key and the sign-in are files that Windows keeps to this account, SYSTEM and the administrators. They are not encrypted.

## How it is made

`seal.py` writes a folder to serve: these files, and `install.ps1` with their SHA-256. Bun is checked by its SHA-256, the packages by the
hashes in `bun.lock`, and no package's own script runs. A Windows without Microsoft's C++ runtime gets `vcruntime140.dll` beside the one
module that needs it, and its signature must be Microsoft's.

`test/windows/install.mjs` does all of it in a real console against a stand-in model; `.github/workflows/windows.yml` runs it in Windows
PowerShell 5.1 and PowerShell 7, on x64 and ARM, and as a plain user in a Windows with nothing added.
