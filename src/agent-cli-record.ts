/** Closed optional Kitchen metadata, shared by the engine config and Cook lock reader. */
import { isDict, isStr, keysEqual, type PyValue } from './pylike/py.js';

export const CLI_PATH_PATTERN = /^\/[A-Za-z0-9_./@+-]+$/u;
export const exactCliVersion = /^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})$/u;
const fields = new Set(['path', 'source', 'version', 'sha256', 'reproducible']);
export function validCliRecords(value: PyValue): boolean {
  return isDict(value) && value.size > 0 && [...value].every(([name, row]) => {
    if (name !== 'codex' || !isDict(row) || !keysEqual(row, fields)) return false;
    const path = row.get('path'), version = row.get('version'), sha = row.get('sha256'), source = row.get('source');
    return isStr(path) && CLI_PATH_PATTERN.test(path) && isStr(version) && exactCliVersion.test(version)
      && isStr(sha) && /^[0-9a-f]{64}$/u.test(sha)
      && (source === 'pinned' || source === 'system') && row.get('reproducible') === (source === 'pinned');
  });
}
