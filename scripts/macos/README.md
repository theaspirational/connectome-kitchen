# Bundle Memory for macOS (Apple silicon)

A personal agent with its own Git memory. It runs in the background while you are logged in, and you talk to it in the
terminal. This is the same Host, OKFy, memory seed, recipe and connectors as the Linux release; only the native
libraries are their macOS builds.

## Which account

The agent runs as the account that installs it: your own is fine, no separate one is needed. Shell is off by default.
Turned on, it lets the agent run any command with all rights of that account, so it can read your files and credentials.
For an agent with Shell, a separate macOS account (System Settings > Users & Groups) is safer. Log in to it at the screen
once and install there; fast user switching keeps both accounts, and so the agent, running. If that account is not an
administrator, run `install.sh` with `--prepare` in yours first, or do step 1 below there.

## Install

The release's `install.sh` does all of this section with one command, and asks before it changes anything. By hand:

1. In Terminal, in this directory, install what the agent runs on. It needs an administrator password once, and puts
   everything under `/opt/connectome` (Bun, Python 3.12, the package helper, the memory tools and the connectors). It changes no Bun, Python or PATH of yours.

   ```sh
   sudo sh install-prerequisites.sh
   ```

   Add `--codex` if the agent will use your ChatGPT (Codex) subscription.

2. Install Kitchen, without `sudo`:

   ```sh
   sh kitchen-bootstrap.sh "$HOME/.local/share/connectome"
   ```

3. Create the agent. Kitchen shows the template's commit (compare it with the file `COMMIT` here) and asks for the
   model, a name, the Git identity for memory commits, and whether to turn on Shell and Telegram. Enter credentials only
   at its hidden prompts. For a Claude model, `claude-api` takes an API key and `claude` a subscription token; for a GPT
   model, `codex` uses the Codex CLI and `gate` a gateway.

   ```sh
   ~/.local/bin/kitchen install --from bundle:main --commit "$(cat COMMIT)" --bundle "$PWD/agent.bundle" --dir "$HOME/bundle-memory"
   ```

   If it stops, it prints the command that goes on from there.

   With `--tui` in the first command, the agent runs only while its terminal window is open, with no background service
   and no `kitchen update`. Running `install.sh` again without `--tui` makes it a background service with the same memory
   and conversation.

4. Talk to it. `/detach` leaves it running:

   ```sh
   ~/.local/bin/kitchen chat --decl "$HOME/bundle-memory/agent.yaml"
   ```

## In the background

macOS announces a new background item once; it is listed in System Settings > General > Login Items & Extensions. The
agent starts at your login, starts again after a crash, and sleeps when the Mac does. Kitchen checks it before every
start. In these commands, `NAME` is the agent's name:

```sh
launchctl print gui/$(id -u)/connectome-NAME                                          # its state
tail -f ~/Library/Logs/connectome/connectome-NAME.log                                 # its log
launchctl bootout gui/$(id -u)/connectome-NAME                                        # stop, until the next login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/connectome-NAME.plist         # start
```

## Update

Run the new release's `install.sh`: it shows what would change and asks. By hand, unpack the new release, run steps 1 and
2 from it, and then:

```sh
~/.local/bin/kitchen update --decl "$HOME/bundle-memory/agent.yaml" --bundle "$PWD/agent.bundle" --to "$(cat COMMIT)"
```

The memory and the conversation stay. An update that is cut off can be run again. If the new release's agent does not
stay up, Kitchen stops it and says so. To go back to the release you had, whose directory is still there:

```sh
o=/opt/connectome-bundle-memory-OLD/connectome-bundle-memory
~/.local/bin/kitchen update --decl "$HOME/bundle-memory/agent.yaml" --bundle "$o/agent.bundle" --to "$(cat "$o/COMMIT")"
```

An earlier release may not be able to read what a newer one has written. Before an update, stop the agent and copy its
directories if you want to be able to go back later.

## Remove

`~/.local/bin/kitchen remove --decl "$HOME/bundle-memory/agent.yaml"` stops the agent and removes its background item. The
memory, the conversation and the credentials stay in the directories that `agent.yaml` names; nothing removes them for
you. `sudo rm -rf /opt/connectome /opt/connectome-bundle-memory-*` removes the shared tools of every agent on this Mac and the
unpacked releases.
