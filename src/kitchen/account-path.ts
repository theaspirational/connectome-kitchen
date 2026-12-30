/**
 * The account's PATH as Kitchen was started with it. Kitchen resets its own environment before it runs anything
 * (src/kitchen/process.ts); this module is evaluated first, so the PATH it keeps is the caller's. It is read only to
 * find the machine's own Bun and Codex CLI (atomic.ts, agent-cli.ts), whose paths install then writes into the
 * declaration; nothing is run from it.
 */
const startPath = process.env['PATH'] ?? '';
export const accountPath = (): string => startPath;

/** What the shell of the person says about the network and its terminal, for a program of their own that Kitchen starts for them (newest.ts). */
const NAMES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy', 'CURL_CA_BUNDLE', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NO_COLOR', 'LANG', 'LC_ALL', 'LC_CTYPE'];
const startShell = Object.fromEntries(NAMES.flatMap(name => { const value = process.env[name]; return value === undefined ? [] : [[name, value]]; }));
export const accountShell = (): Record<string, string> => ({ ...startShell });
