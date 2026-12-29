/**
 * Whether the person sits at this computer, and its browser. Kitchen resets its environment before it runs anything
 * (src/kitchen/process.ts); this module is evaluated first, as src/kitchen/account-path.ts, and keeps only what is named here.
 */
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { accountInfo } from '../io/account.js';
import { MAC } from '../io/platform.js';

const SCREEN = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'DBUS_SESSION_BUS_ADDRESS',
  // Where xdg-open finds the desktop and its browser, as Ubuntu's own Firefox.
  'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS', 'DESKTOP_SESSION', 'KDE_FULL_SESSION', 'KDE_SESSION_VERSION'] as const;
const started = { ssh: process.env['SSH_CONNECTION'] ?? process.env['SSH_TTY'],
  screen: Object.fromEntries(SCREEN.flatMap(name => process.env[name] ? [[name, process.env[name]!]] : [])) };
const XDG_OPEN = '/usr/bin/xdg-open';

/** Whether a browser opened here would be in front of the person. */
export const atTheScreen = (): boolean => started.ssh === undefined &&
  (MAC || ((started.screen['DISPLAY'] ?? started.screen['WAYLAND_DISPLAY']) !== undefined && fs.existsSync(XDG_OPEN)));

/** How the person reaches this computer by SSH: `<account>@<its address>`, by the address that this very connection came to. */
export function sshTarget(): string {
  const [, , address, port] = (started.ssh ?? '').split(' ');
  const known = address !== undefined && /^[0-9a-fA-F.:]{2,45}$/u.test(address);
  return (known && port && port !== '22' && /^\d{1,5}$/u.test(port) ? '-p ' + port + ' ' : '') + accountInfo().username + '@' + (known ? address : '<this computer>');
}

/** Opens the address in the person's own browser; false where that did not work. The address holds no password. */
export async function openBrowser(url: string): Promise<boolean> {
  if (MAC) return spawnSync('/usr/bin/open', [url], { stdio: 'ignore', timeout: 15_000 }).status === 0;
  try {
    // xdg-open can stay for as long as the browser does; where it finds none, it says so at once.
    const child = spawn(XDG_OPEN, [url], { stdio: 'ignore', detached: true, env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin:/snap/bin', ...started.screen } });
    const failed = new Promise<boolean>(resolve => { child.once('error', () => resolve(true)).once('exit', status => resolve(status !== 0)); });
    child.unref();
    return !await Promise.race([failed, wait(2000, false, { ref: false })]);
  } catch { return false; }
}
