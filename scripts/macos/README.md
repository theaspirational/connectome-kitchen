# A Connectome agent on macOS (Apple silicon)

An agent on [Connectome](https://animalabs.ai/connectome/), Anima Labs' open-source platform for AI agents that carry on over
time, from a ready-made template. It is not a release of Anima Labs: it runs on modified versions of Connectome's packages,
with an experimental memory extension, Bundle Memory (a working title). It runs in the background while you are logged in,
and you talk to it in the terminal. It is the same agent as in the release for Ubuntu; only the native libraries are their
macOS builds. Everything of the agent is in `~/connectome/NAME`. In these commands `NAME` is that folder's name.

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

2. Install connectome-kitchen, without `sudo`:

   ```sh
   sh kitchen-bootstrap.sh "$HOME/.local/share/connectome"
   ```

3. Create the agent. connectome-kitchen shows the template's commit (compare it with the file `COMMIT` here) and asks for
   the way to its model, a name, and whether to turn on Shell and Telegram. Enter credentials only at its hidden prompts.

   ```sh
   ~/.local/bin/connectome install --from bundle:main --commit "$(cat COMMIT)" --bundle "$PWD/agent.bundle"
   ```

   If it stops, it prints the command that goes on from there.

   With `--tui` in the first command, the agent runs only while its terminal window is open, with no background service
   and no `connectome update`. Running `install.sh` again without `--tui` makes it a background service with the same memory
   and conversation.

4. Talk to it. `/detach` leaves it running:

   ```sh
   ~/.local/bin/connectome chat NAME
   ```

## In the background

macOS announces a new background item once; it is listed in System Settings > General > Login Items & Extensions. The
agent starts at your login, starts again after a crash, and sleeps when the Mac does. connectome-kitchen checks it before every
start.

```sh
launchctl print gui/$(id -u)/connectome-NAME                                          # its state
tail -f ~/Library/Logs/connectome/connectome-NAME.log                                 # its log
launchctl bootout gui/$(id -u)/connectome-NAME                                        # stop, until the next login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/connectome-NAME.plist         # start
```

## Update

`~/.local/bin/connectome update NAME` looks for a newer release and runs its `install.sh`, which shows what would change and asks. By hand, unpack the new release, run steps 1 and
2 from it, and then:

```sh
~/.local/bin/connectome update NAME --bundle "$PWD/agent.bundle" --to "$(cat COMMIT)"
```

The memory and the conversation stay. An update that is cut off can be run again. If the new release's agent does not
stay up, connectome-kitchen stops it and says so. To go back to the release you had, whose directory is still there:

```sh
o=/opt/connectome/releases/OLD/connectome-agent
~/.local/bin/connectome update NAME --bundle "$o/agent.bundle" --to "$(cat "$o/COMMIT")"
```

An earlier release may not be able to read what a newer one has written. Before an update, stop the agent and copy its
folder if you want to be able to go back later.

An agent from v0.1.0-rc.5 or earlier stays where it was installed, with its settings in `~/bundle-memory/agent.yaml`: its
name in the `connectome` commands is `bundle-memory`. The files of those releases are in
`/opt/connectome-bundle-memory-OLD/connectome-bundle-memory`.

## Remove

`~/.local/bin/connectome stop NAME` stops the agent and removes its background item; everything else of it stays.
`~/.local/bin/connectome delete NAME` deletes it with its memory, conversation, credentials and log. `~/.local/bin/connectome
uninstall` deletes every agent of the account, connectome-kitchen, `/opt/connectome` and your answers to macOS about what
Connectome may use. Both show first what goes, and ask.
