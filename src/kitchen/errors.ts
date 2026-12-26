/**
 * Kitchen's own closed codes (docs/plans/kitchen-cli.md §2.2). A code's meaning never changes within a major version.
 * Exit status: 2 for `E_CONTRACT` and `E_DECL` (unusable invocation or declaration; a missing `git.name` or
 * `git.email` is E_DECL) and for `E_SUDO` (linger must be enabled and sudo cannot) and `E_SECRETS` (unusable secrets source), 3 for
 * `E_CHECK` (a check ran and is not green; inspect `changed`), 1 for every other refusal or failure.
 */
export const KITCHEN_CODES = Object.freeze({
  E_CONTRACT: 'unusable invocation',
  E_DECL: 'the declaration is not a valid connectome.kitchen-agent/v1 document',
  E_DECL_EXISTS: 'the declaration output exists and is not replaced',
  E_ABORTED: 'the operator abandoned the interview or declined trust',
  E_TEMPLATE: 'the pinned template cannot be obtained from the source',
  E_FETCH: 'a source could not supply the input',
  E_INPUT_STORE: 'the input store or provenance record is not usable',
  E_INPUT_MISSING: 'a pinned input is not in inputs.dir',
  E_INPUT_DIGEST: 'a pinned input is not the bytes the declaration pins',
  E_RECIPE: 'the recipe cannot be rendered or does not satisfy the declared agent and external bindings',
  E_HOST_PREREQ: 'a host prerequisite is missing',
  E_SUDO: 'linger must be enabled and sudo -n cannot do it here (no sudo, or not without a password)',
  E_NOT_PREPARED: 'the build is not prepared: run prepare first',
  E_STATE_EXISTS: 'a state target or ownership record is foreign',
  E_STATE_SEED: 'the seed bundle or initialized repository is not usable',
  E_STATE_CHECK: 'a generic state or template check is not green',
  E_STATE_INIT_PIN: 'the OKFy runtime of a state init is not the pinned, root-maintained tree; OKFy was not run and nothing was published',
  E_STATE_INIT_REFUSED: 'OKFy refused the seed before writing (see okfy_code); the scratch was discarded and nothing was published',
  E_STATE_INIT_UNCONFIRMED: 'OKFy\'s effect on the scratch is unconfirmed; the scratch was discarded and nothing was published; rerun prepare',
  E_ADOPT: 'the older agent\'s conversation or the memory it filled cannot be taken over',
  E_DATA_DIR: 'the directory for DATA_DIR is not usable',
  E_SECRETS: 'the secrets source is not usable',
  E_ENVIRONMENT_FILE: 'the installed unit environment file is not usable',
  E_OFFLINE: 'an offline build was declared and cannot be enforced',
  E_CHECK: 'a check ran and is not green',
  E_ENGINE: 'the engine refused or failed',
  E_UNIT: 'the service manager did not start the unit, has not taken up kitchen\'s local check, or the unit is neither running nor positively stopped',
  E_UNIT_CONFLICT: 'something kitchen did not write is where kitchen\'s drop-in goes: it is not replaced',
  E_RECEIPT: 'a receipt kitchen must keep could not be written (the op itself may have changed things: see changes)',
  E_FAILED: 'kitchen failed unexpectedly (see the private log)',
} as const);
export type KitchenCode = keyof typeof KITCHEN_CODES;

export const REVERSE_ADOPTION_HINT = 'use update --to <pre-adoption build ID or commit> with an equal implicit route';

/**
 * The one exit-precedence rule (docs/kitchen-cli.md, "Exit status"). The op's own status comes first. What fails after
 * the op (the `--receipt` copy, the numbered receipt, a receipt withheld as credential-shaped) turns a 0 into 1 and never
 * changes a non-zero status: the op's code stays `error_code`, and the late failure is `receipt_error_code: E_RECEIPT`
 * (or `receipt_file` / `kept_receipt: "not written"`, `withheld: true`).
 */
export const EXIT_PRECEDENCE = 'The op\'s own exit status comes first; a failure after the op (the --receipt copy, the numbered receipt, a withheld receipt) turns 0 into 1 and never changes a non-zero status.';
export const lateFailureStatus = (status: number): number => (status === 0 ? 1 : status);

export class KitchenError extends Error {
  constructor(readonly code: KitchenCode | string, readonly detail: string, readonly extra: Record<string, unknown> = {}) { super(detail); }
  get status(): number { return this.code === 'E_CONTRACT' || this.code === 'E_DECL' || this.code === 'E_SUDO' || this.code === 'E_SECRETS' ? 2 : this.code === 'E_CHECK' ? 3 : 1; }
}
