/** Locate source spans in an already validated instance; do not edit or re-encode other scalars. */
import { DeclSyntaxError, scalarOrFlow, stripComment } from './yaml.js';
import type { Json } from './yaml.js';

type Span = { start: number; end: number };

/** The two reference values may appear in one YAML flow mapping, a YAML block, or JSON. */
export function rewriteTemplatePin(text: string, pin: { commit: string; sha256: string }): string {
  const edits: { span: Span; replacement: string }[] = [];
  const json = /^\s*\{/u.test(text);
  const found = (key: string, start: number, end: number) => {
    if (key !== 'commit' && key !== 'sha256') return;
    const before = text.slice(start, end);
    const replacement = before.startsWith("'") ? "'" + pin[key] + "'"
      : before.startsWith('"') || json || scalarOrFlowForPin(pin[key]) !== pin[key] ? JSON.stringify(pin[key]) : pin[key];
    edits.push({ span: { start, end }, replacement });
  };
  if (json) {
    const extendsValue = jsonMemberSpan(text, 0, 'extends');
    for (const key of ['commit', 'sha256']) {
      const span = jsonMemberSpan(text, extendsValue.start, key);
      found(key, span.start, span.end);
    }
  } else {
    yamlPinSpans(text, found);
  }
  if (edits.length !== 2) throw new DeclSyntaxError(0, 'cannot locate the two extends pin scalars');
  for (const { span, replacement } of edits.sort((a, b) => b.span.start - a.span.start))
    text = text.slice(0, span.start) + replacement + text.slice(span.end);
  return text;
}

function yamlPinSpans(text: string, found: (key: string, start: number, end: number) => void): void {
  let offset = 0, block = false;
  for (const [i, raw] of text.split('\n').entries()) {
    const start = offset;
    offset += raw.length + 1;
    const body = stripComment(raw, i + 1).trimEnd();
    if (!body) continue;
    if (block) {
      if (!body.startsWith(' ')) break;
      const match = /^ +([a-z0-9]+): +(.*)$/u.exec(body);
      if (match) found(match[1]!, start + body.length - match[2]!.trim().length, start + body.length);
    } else if (body === 'extends:') {
      block = true;
    } else if (body.startsWith('extends: ')) {
      const value = body.slice('extends:'.length).trimStart(), base = start + body.length - value.length;
      // A validated extends flow map has exactly three scalar string values.
      // Match a whole quoted token before looking for the next comma.
      const members = / *([a-z0-9]+): +("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,}]+?)(?= *[,}]) *[,}]/gyu;
      members.lastIndex = 1; // skip the opening {
      for (let match; (match = members.exec(value));) {
        const scalar = match[2]!.trim(), rawAt = match.index + match[0].indexOf(':') + 1;
        const leading = value.slice(rawAt).match(/^\s*/u)![0].length;
        found(match[1]!, base + rawAt + leading, base + rawAt + leading + scalar.length);
      }
      break;
    }
  }
}
function scalarOrFlowForPin(value: string): Json | undefined {
  try { return scalarOrFlow(value, 0); } catch { return undefined; }
}

/** Token spans only; the strict reader has already verified JSON syntax and unique keys. */
function jsonMemberSpan(text: string, start: number, name: string): Span {
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/gyu;
  let at = start;
  const next = (): Span => {
    while (/[ \t\r\n]/u.test(text[at] ?? '')) at++;
    tokens.lastIndex = at;
    const match = tokens.exec(text);
    if (!match) throw new DeclSyntaxError(0, 'cannot locate a member of extends');
    const from = at;
    at = tokens.lastIndex;
    return { start: from, end: at };
  };
  const token = (s: Span) => text.slice(s.start, s.end);
  if (token(next()) !== '{') throw new DeclSyntaxError(0, 'expected a mapping');
  for (;;) {
    const key = token(next());
    if (key === '}') break;
    next(); // colon
    const value = next();
    if (JSON.parse(key) === name) return value;
    const head = token(value);
    let depth = head === '{' || head === '[' ? 1 : 0;
    while (depth) {
      const part = token(next());
      if (part === '{' || part === '[') depth++;
      else if (part === '}' || part === ']') depth--;
    }
    if (token(next()) === '}') break;
  }
  throw new DeclSyntaxError(0, 'extends pin member is missing');
}
