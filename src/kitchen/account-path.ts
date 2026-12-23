/**
 * The account's PATH as Kitchen was started with it. Kitchen resets its own environment before it runs anything
 * (src/kitchen/process.ts); this module is evaluated first, so the PATH it keeps is the caller's. It is read only to
 * find the machine's own Bun and Codex CLI (atomic.ts, agent-cli.ts), whose paths install then writes into the
 * declaration; nothing is run from it.
 */
const startPath = process.env['PATH'] ?? '';
export const accountPath = (): string => startPath;
