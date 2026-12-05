export const CHILD_ENV_ALLOWLIST = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TZ',
  'TMPDIR', 'TMP', 'TEMP',
  'DISPLAY', 'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy',
  '__CF_USER_TEXT_ENCODING',
  // Windows equivalents, harmless elsewhere.
  // USERNAME is Windows' USER, which Python's getpass.getuser() reads there.
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME',
];

/** Environment for a stdio child: allowlisted host vars (+ LC_*), then the
 *  server's declared `env` on top. Windows names merge case-insensitively;
 *  POSIX names remain case-sensitive. `inheritEnv: true` restores full inheritance,
 *  and only `true` does: a direct caller can pass any value, unchecked. */
export function buildChildEnv(
  config: Pick<McplServerConfig, 'env' | 'inheritEnv'>,
  hostEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const win = platform === 'win32';
  const inherit = config.inheritEnv === true;
  const env: NodeJS.ProcessEnv = inherit ? { ...hostEnv } : {};
  if (!inherit) {
    for (const [key, value] of Object.entries(hostEnv)) {
      if (value === undefined) continue;
      // Windows commonly enumerates Path/SystemRoot rather than PATH/SYSTEMROOT.
      const probe = win ? key.toUpperCase() : key;
      if (CHILD_ENV_ALLOWLIST.includes(probe) || probe.startsWith('LC_')) env[key] = value;
    }
  }
  if (!win) return { ...env, ...config.env };

  // Windows spawn folds environment names case-insensitively and may choose
  // an earlier host spelling over a differently cased declared override.
  // Select Node's first lexicographic spelling within each source, then layer
  // declared values (including '') over host values. Source precedence and
  // duplicate-name resolution are separate decisions.
  const merged: NodeJS.ProcessEnv = {};
  const spellings = new Map<string, string>();
  for (const source of [env, config.env ?? {}]) {
    const seen = new Set<string>();
    for (const key of Object.keys(source).sort()) {
      const canonical = key.toUpperCase();
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      const previous = spellings.get(canonical);
      if (previous !== undefined && previous !== key) delete merged[previous];
      merged[key] = source[key];
      spellings.set(canonical, key);
    }
  }
  return merged;
}
