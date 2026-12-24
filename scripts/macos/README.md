# Bundle Memory for macOS (Apple silicon)

A personal agent that runs in your terminal, with its own Git memory. This is the same Host, OKFy, memory seed and
recipe as the Linux release; only the native libraries are their macOS builds. The agent lives as long as its terminal
window: there is no background service on macOS, and memory reviews run only while it is open.

## Install

1. In Terminal, in this directory, install what the agent runs on. It needs your administrator password once, and puts
   everything under `/opt/connectome` (Bun, Python 3.12, the package helper). It changes no Bun, Python or PATH of yours.

   ```sh
   sudo sh install-prerequisites.sh
   ```

   Add `--codex` if the agent will use your ChatGPT (Codex) subscription.

2. Install Kitchen, without `sudo`:

   ```sh
   sh kitchen-bootstrap.sh "$HOME/.local/share/connectome"
   ```

3. Create the agent. Kitchen shows the template's commit (compare it with the file `COMMIT` here) and asks for the
   model, a name and the Git identity for memory commits. Enter credentials only at its hidden prompts. For a Claude
   model, `claude-api` takes an API key and `claude` a subscription token; for a GPT model, `codex` uses the Codex CLI
   and `gate` a gateway.

   ```sh
   ~/.local/bin/kitchen install --from bundle:main --commit "$(cat COMMIT)" --bundle "$PWD/agent.bundle" --dir "$HOME/bundle-memory"
   ```

   The first time, it stops at `packages` and prints one `sudo` command, which installs the memory tools. Run that
   command, then continue:

   ```sh
   ~/.local/bin/kitchen install --decl "$HOME/bundle-memory/agent.yaml" --bundle "$PWD/agent.bundle"
   ```

   The same command changes the model later. Close the chat first; the memory and the conversation stay.

4. Talk to it:

   ```sh
   ~/.local/bin/kitchen chat --decl "$HOME/bundle-memory/agent.yaml"
   ```

## Not in this release

The Shell and Telegram connectors, a background service, and `kitchen update`.

## Remove

`sudo rm -rf /opt/connectome` removes the shared tools. The agent, its memory and its conversation are yours: they are
in the directories that `~/bundle-memory/agent.yaml` names, and nothing removes them for you.
