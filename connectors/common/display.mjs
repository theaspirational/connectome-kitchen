/** What a program needs to find the person's screen on Linux. A service starts without it, and the login session's manager has it. */
import { execFileSync } from 'node:child_process';

const NAMES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP'];
export function displayEnv(env = process.env) {
  if (process.platform !== 'linux') return { ...env };
  const found = {};
  try {
    for (const line of execFileSync('/usr/bin/systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')) {
      const at = line.indexOf('='), name = line.slice(0, at);
      if (NAMES.includes(name)) found[name] = line.slice(at + 1).replace(/^\$'(.*)'$/u, '$1');
    }
  } catch { /* no such session */ }
  return { ...found, ...env };
}
export const hasScreen = env => process.platform === 'darwin' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
