# Bundle Memory for Ubuntu 24.04 x86-64

A personal agent with its own Git memory. It runs as a service of your account, and you talk to it in the terminal.

The agent runs as the account that installs it, which needs a systemd user session: log in to it at the console or over
SSH, not through `su` or `sudo`. Shell is off by default. Turned on, it lets the agent run any command with all rights of
that account, so use a dedicated account for an agent with Shell.

## Install

The release's `install.sh` does all of this section with one command, and asks before it changes anything. By hand:

1. As the administrator, check the archive against its published SHA-256 and unpack it into a new root-owned directory
   whose parents only root can write to, `/opt/connectome-bundle-memory-RELEASE`. Then, in the account of the agent:

   ```sh
   m=/opt/connectome-bundle-memory-RELEASE/connectome-bundle-memory
   sudo sh "$m/install-prerequisites.sh"
   sudo loginctl enable-linger "$(id -un)"
   ```

   The first command checks the release's own checksums, offers to install Bun 1.5 and Python 3.12 with `venv` where they
   are missing, and installs the memory tools and the connectors under `/opt/connectome`. Add `--codex` for the Codex CLI
   if the agent will use a ChatGPT (Codex) subscription. On a machine without network access, provide Bun at
   `/usr/local/bin` or `/usr/bin` and `python3.12` with `venv` first. The second keeps the agent running after you log out.

2. Install Kitchen, without `sudo`:

   ```sh
   sh "$m/kitchen-bootstrap.sh" "$HOME/.local/share/connectome"
   ```

3. Create the agent. Kitchen shows the template's commit and asks for the model, a name, the Git identity for memory
   commits, and whether to turn on Shell and Telegram. Enter credentials only at its hidden prompts.

   ```sh
   ~/.local/bin/kitchen install --from bundle:main --commit "$(cat "$m/COMMIT")" --bundle "$m/agent.bundle" --dir "$HOME/bundle-memory"
   ```

   If it stops, it prints the command that goes on from there.

4. Talk to it. `/detach` leaves it running:

   ```sh
   ~/.local/bin/kitchen chat --decl "$HOME/bundle-memory/agent.yaml"
   ```

## Update

Run the new release's `install.sh`: it shows what would change and asks. By hand, run steps 1 and 2 with the new release,
and then:

```sh
~/.local/bin/kitchen update --decl "$HOME/bundle-memory/agent.yaml" --bundle "$m/agent.bundle" --to "$(cat "$m/COMMIT")"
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

`~/.local/bin/kitchen remove --decl "$HOME/bundle-memory/agent.yaml"` stops the agent and removes its service. The memory,
the conversation and the credentials stay in the directories that `agent.yaml` names.
