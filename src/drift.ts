/**
 * An agreed drift of the running build: the operator's word, per file, for the bytes a build that runs has now in place
 * of the bytes its lock recorded. Not in the oracle, and no field of contract v1: the takeover runner hands it to the
 * engine as an option (`EngineOptions.agreed_drift`), for the one build `current` names, never for the build a request
 * makes. Without it nothing here is asked and the engine reads every build as before.
 *
 * Which files can drift. Kitchen reads few files of a build that runs against a digest that build recorded:
 *   - `cook-recipe.json`, the installed operator recipe: read strictly against `recipe_file.sha256` of the build's own
 *     `deployment.json`, which must be `recipe.sha256` of its lock (src/lock.ts, `map_lock`; src/inputs.ts, `installed`);
 *   - explicit `units` records of a lock (path and digest; src/lock.ts and `Deployment._units`). Cook does not write
 *     them (it writes `launch.userUnit`, which is hashed as it is found, so it has nothing to drift from);
 * Unit records cannot be agreed. Lock `outputs` digests (including for app files) are checked for shape, not
 * compared to bytes on disk. That does not exempt the app from the takeover runner's before/after inventory or
 * framework sidecars from their own validation. The set of driftable paths is closed and holds one
 * name: an entry names a file by that exact name or is refused, which also refuses every absolute path, every `..`,
 * every `./` and every name of a file in a subdirectory of the build or outside it.
 */
import { LockError } from './lock.js';
import { isDict, isList, isStr, item, keysEqual } from './pylike/py.js';
import type { PyValue } from './pylike/py.js';

/** The files of a running build whose drift can be agreed: those read against a digest the build recorded, and edited by hand. */
export const DRIFTABLE: ReadonlySet<string> = new Set(['cook-recipe.json']);

/** `build`: the name of the running build (64 hex). `files`: path in that build to the sha256 its bytes are agreed to have now. */
export interface AgreedDrift { readonly build: string; readonly files: ReadonlyMap<string, string>; }

const TOP = new Set(['build', 'files']);
const ENTRY = new Set(['path', 'sha256']);
const HEX = /^[a-f0-9]{64}$/u;

/**
 * The closed record `{"build": <64 hex>, "files": [{"path": <a name of DRIFTABLE>, "sha256": <64 hex>}, ...]}`, at least
 * one file, each path once. Anything else is one refusal, `LockError`, with a fixed message and nothing of the input.
 */
export function agreed_drift(value: PyValue): AgreedDrift {
  const refuse = (): never => { throw new LockError('invalid agreed drift'); };
  if (!isDict(value) || !keysEqual(value, TOP)) refuse();
  const build = item(value as Map<string, PyValue>, 'build'), entries = item(value as Map<string, PyValue>, 'files');
  if (!isStr(build) || !HEX.test(build) || !isList(entries) || entries.length === 0) refuse();
  const files = new Map<string, string>();
  for (const entry of entries as PyValue[]) {
    if (!isDict(entry) || !keysEqual(entry, ENTRY)) refuse();
    const path = item(entry as Map<string, PyValue>, 'path'), sha256 = item(entry as Map<string, PyValue>, 'sha256');
    if (!isStr(path) || !DRIFTABLE.has(path) || files.has(path) || !isStr(sha256) || !HEX.test(sha256)) refuse();
    files.set(path as string, sha256 as string);
  }
  return { build: build as string, files };
}
