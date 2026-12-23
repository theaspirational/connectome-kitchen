/**
 * `kitchen launch-check --locator <file> <build>`: the per-build check a stable launcher runs
 * (src/stable-launch.ts). The engine writes it into the build at prepare as `exec <node> <kitchen> launch-check
 * --locator <file> <build>`; the launcher runs it with the release's environment after it has resolved `current` once,
 * and a non-zero exit stops the start before `run.sh`.
 *
 * It checks the build it is given, never the one `current` names now: Kitchen's local build verify (the checks of
 * `verify --local`: release binding, recipe digest, externals, CLI pins, the unit environment and connector-secret
 * files, state, plugin check), then, for a build whose Host has a supported admission preflight, the Host admission
 * (src/kitchen/host-admission.ts) in the launcher's environment. A build without one gets the build verify only, and the
 * receipt says that this is not a check of state compatibility.
 *
 * No recursion: it calls the verify functions in process and starts no Kitchen command (not `verify --local`, not a
 * check); `verify --local` never starts a check.
 *
 * The preflight is the one the release's own pinned plugin declares (`host_admission`; no pin is required),
 * and a release whose declaration opted in (`launch: stable`) without one is refused, never passed on the build verify
 * alone. Time: the unit gives one start TIMEOUT_START (90 s, src/stable-launch.ts) for this whole check; the Host
 * admission gets HOST_ADMISSION_BOUND_MS of it, so a Host check that does not finish is this check's refusal (exit 3,
 * the launcher's 78: CHECK_REFUSED), not systemd's timeout. Only a check that outlasts the unit's bound otherwise (it
 * hangs before or after the admission) is killed by systemd: no verdict (CHECK_UNDECIDED).
 */
import { accountInfo } from '../io/account.js';
import path from 'node:path';
import type { Host } from '../io/host.js';
import { realHost } from '../io/host.js';
import { hostAdmissionRequest, namedPreflight, releaseLocalCheck, stableLaunchArgv, type HostPreflight } from './ops.js';
import type { Outcome } from './ops.js';
import { BindingRecordMismatch, DeployedHomeMismatch, readLocatedRelease, readReleasePlugin } from './release.js';
import type { readCurrentRelease } from './release.js';
import { runHostAdmission } from './host-admission.js';
import type { HostAdmissionRequest, HostAdmissionVerdict } from './host-admission.js';
import { SecretScrubber } from './secrets.js';

type Release = ReturnType<typeof readCurrentRelease>;

export type { HostPreflight };
/** The Host preflight of a release, or null when its Host has none Kitchen supports. */
export type HostPreflightSource = (release: Release) => HostPreflight | null;

export const BUILD_VERIFY_ONLY = 'this build\'s Host has no supported admission preflight: build verify only, which is not a check of state compatibility';

/**
 * The Host admission's share of the unit's 90 s start bound (TIMEOUT_START): Kitchen's local build verify and two Node
 * starts get the rest. Shorter than the Host CLI's own 120 s limit on its check child, so a Host check that needs longer
 * is refused here (reason `timeout`), before systemd would kill the whole check.
 */
export const HOST_ADMISSION_BOUND_MS = 75_000;

/** The default: what the release's own pinned plugin declares; the release's own Host app carries that script or is refused. */
export const releasePreflight = (uid: number): HostPreflightSource => release =>
  namedPreflight(release.decl, release.decl.plugin ? readReleasePlugin(release, uid) : null);

export interface LaunchCheckOptions {
  /** Default: releasePreflight, what the release's own pinned plugin names. */
  readonly preflight?: HostPreflightSource;
  /** Default HOST_ADMISSION_BOUND_MS. For tests. */
  readonly admissionTimeoutMs?: number;
  /** The launcher's environment, as it was before Kitchen reset its own (the unit environment and secrets.env). */
  readonly env?: Readonly<Record<string, string>>;
  /** For tests: in place of the Host-admission runner (src/kitchen/host-admission.ts). */
  readonly admit?: (request: HostAdmissionRequest) => HostAdmissionVerdict;
}

function verdictDetail(verdict: HostAdmissionVerdict): string {
  if (verdict.ok) return 'the build\'s Host admits its runtime recipe and the data directory (admission-only)';
  return 'the build\'s Host admission refused (' + verdict.reason + (verdict.codes.length ? ': ' + verdict.codes.join(', ') : '') + ')';
}

export function launchCheck(locator: string, build: string, host: Host = realHost, scrubber = new SecretScrubber(), options: LaunchCheckOptions = {}): Outcome {
  const uid = process.geteuid!();
  let release: Release;
  try {
    if (uid === 0) throw new Error('not an agent account');
    if (!path.isAbsolute(build) || path.normalize(build) !== build || build.endsWith('/')) throw new Error('not a canonical build path');
    release = readLocatedRelease(locator, uid, host, build);
    if (release.decl.user !== accountInfo().username) throw new Error('policy must name the agent account');
  } catch (error) {
    const known = error instanceof DeployedHomeMismatch || error instanceof BindingRecordMismatch ? error.message : null;
    return { core: { changed: false, ok: false, local_only: true, error_code: 'E_CHECK', msg: known ?? 'the release binding of this build is not valid',
      build, checks: [{ name: 'unit.release', ok: false, detail: known ?? 'unit locator, build, release record or build spec do not match' }] }, status: 3 };
  }
  const local = releaseLocalCheck(release, uid, host, scrubber, 'the launched build is a prepared build bound to this release policy');
  const { current: _current, error_code: _code, msg: _msg, ...core } = local.core as Record<string, unknown>;
  const checks = [...core['checks'] as { name: string; ok: boolean; detail: string }[]];
  // Never run an admission CLI (with the service environment) out of a failed import.
  if (!release.decl.pins.cook && !local.core['ok']) return local;
  let preflight: HostPreflight | null = null;
  try { preflight = (options.preflight ?? releasePreflight(uid))(release); }
  catch { checks.push({ name: 'host.admission', ok: false, detail: 'the Host preflight of this build could not be named' }); }
  // An opted-in release is admitted by its Host check or not at all: the build verify alone never stands in for it.
  if (preflight === null && release.decl.launch === 'stable' && !checks.some(check => check.name === 'host.admission'))
    checks.push({ name: 'host.admission', ok: false, detail: 'the release opted in to the stable launcher, and its plugin names no Host admission check' });
  let admission: string;
  if (preflight === null) admission = checks.some(check => check.name === 'host.admission') ? 'unnamed' : 'none';
  else {
    let verdict: HostAdmissionVerdict;
    try {
      const request = { ...hostAdmissionRequest(release, uid, preflight.script, preflight.schema), env: { ...options.env },
        timeoutMs: options.admissionTimeoutMs ?? HOST_ADMISSION_BOUND_MS };
      verdict = (options.admit ?? runHostAdmission)(request);
    } catch {
      verdict = { ok: false, reason: 'start-failed', status: null, codes: [], checks: [] };
    }
    checks.push({ name: 'host.admission', ok: verdict.ok, detail: verdictDetail(verdict) });
    admission = 'run';
  }
  const ok = checks.every(check => check.ok);
  const result = { ...core, ok, build, checks, host_admission: admission, ...(admission === 'none' ? { scope: BUILD_VERIFY_ONLY } : {}) };
  return ok ? { core: result, status: 0 }
    : { core: { ...result, error_code: 'E_CHECK', msg: 'not every launch check is green: ' + checks.filter(check => !check.ok).map(check => check.name).join(', ') }, status: 3 };
}

/** The argv Kitchen hands the engine as `stable_launch.check`; the engine appends the build. Not `verify --local`. */
export const launchCheckArgv = stableLaunchArgv;

/** The launcher's environment, read before Kitchen resets its own. */
export const launcherEnvironment = (): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
