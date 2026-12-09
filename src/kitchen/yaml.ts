/**
 * The declaration reader: JSON, or a strict subset of block YAML.
 *
 * Accepted: block mappings and block sequences indented with spaces, single-line flow collections (`[a, b]`,
 * `{k: v}`), plain, double-quoted and single-quoted scalars, and `#` comments. A plain scalar is a string, except
 * `null`/`~`, `true`/`false` and a decimal integer in the safe range. Everything else that YAML would read in more
 * than one way is refused rather than guessed: anchors, aliases, tags, merge keys, block scalars, complex keys,
 * multi-document markers, tabs in indentation, duplicate keys, YAML 1.1 booleans (`yes`, `on`, ...), and plain
 * scalars that some reader would take as a float, an octal or a hexadecimal number. Quote such a value.
 *
 * The result is plain JSON data: objects, arrays, strings, numbers, booleans and null.
 *
 * No error message quotes a key or a value of the text: the text is not checked yet when it is refused, and it may hold
 * anything (a token included). A message names the line and the rule only.
 */
import { loads } from '../pylike/pyjson.js';
import type { Pair } from '../pylike/pyjson.js';
import { Float, isDict, isInt, isList } from '../pylike/py.js';
import type { PyValue } from '../pylike/py.js';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A declaration that is not in the accepted format. `line` is 1-based, 0 where none applies. */
export class DeclSyntaxError extends Error {
  constructor(readonly line: number, message: string) { super(line ? 'line ' + line + ': ' + message : message); }
}

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;
const AMBIGUOUS_BOOL = /^(?:y|n|yes|no|on|off|true|false|null)$/iu;
const INTEGER = /^-?(?:0|[1-9][0-9]*)$/u;
/** YAML 1.1 base-60 numbers (`12:30` is 750) and timestamps (`2024-01-01`). */
const SEXAGESIMAL = /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?$/u;
const TIMESTAMP = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt ]|$)/u;
/** Keys that would reach an object's prototype. */
const PROTO = new Set(['__proto__', 'constructor', 'prototype']);
/**
 * What some YAML reader takes as a number: decimal and float forms, `.inf`/`.nan`, and whole hex, octal and binary
 * numerals (`0x1f`, `0o17`, `0b1010`, `0777`). A word that only starts like one (a sha256 `0b3f…`) is text in every
 * reader, and is not refused.
 */
const NUMBERISH = /^[-+]?(?:\.[0-9]|[0-9])[0-9_]*(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?$|^[-+]?0(?:x[0-9a-f_]*|o[0-7_]*|b[01_]*)$|^[-+]?\.(?:inf|nan)$/iu;

/** Reads a declaration's bytes: JSON when the first non-space character opens an object, otherwise the YAML subset. */
export function parseDeclaration(text: string): Json {
  if (text.startsWith('﻿')) throw new DeclSyntaxError(0, 'a byte order mark is not accepted');
  if (isJsonDeclaration(text)) return parseJson(text);
  return parseYaml(text);
}

export function isJsonDeclaration(text: string): boolean {
  return /^\s*\{/u.test(text);
}

/**
 * Which JSON numbers a reader accepts. `integer` (the default): integers in the safe range only; every declaration,
 * lock, record and registry document is read this way. `finite`: also any finite number with a fraction or an exponent
 * (`0.7`, `1.25`, `1e-3`), for the operator recipe only, whose agent options (a temperature, a top-p) are fractions.
 * Both refuse `NaN`, `Infinity`, `-Infinity`, a literal that overflows to an infinity (`1e400`), and any number whose
 * value is an integer outside the safe range, however it is spelled (`9007199254740993`, `9007199254740993.0`, `1e20`):
 * such a value has no exact JavaScript number, and once written in canonical spelling it would read back as an unsafe
 * integer. So every accepted value survives `JSON.stringify` and a reread unchanged (`-0` is written, and read back, as `0`).
 */
export type JsonNumbers = 'integer' | 'finite';

/** Strict JSON (the engine's reader), with duplicate keys refused. */
export function parseJson(text: string, { numbers = 'integer' }: { numbers?: JsonNumbers } = {}): Json {
  let value: PyValue;
  try {
    value = loads(text, {
      object_pairs_hook: (pairs: Pair[]) => {
        const seen = new Set<string>();
        for (const [key] of pairs) {
          if (PROTO.has(key)) throw new DeclSyntaxError(0, 'a key of __proto__, constructor or prototype is not accepted');
          if (seen.has(key)) throw new DeclSyntaxError(0, 'a duplicate key');
          seen.add(key);
        }
        return new Map(pairs);
      },
    });
  } catch (error) {
    if (error instanceof DeclSyntaxError) throw error;
    throw new DeclSyntaxError(0, 'not valid JSON');
  }
  return plain(value, numbers);
}

/** The refusal for an integral value with no exact JavaScript number; the recipe reader shows it to the operator. */
export const UNSAFE_INTEGER = 'an integer outside the safe range (beyond ±(2^53−1)) is not accepted: quote it or use a smaller value';

function plain(value: PyValue, numbers: JsonNumbers): Json {
  if (isDict(value)) return Object.fromEntries([...value].map(([key, entry]) => [key, plain(entry, numbers)]));
  if (isList(value)) return [...value as PyValue[]].map(entry => plain(entry, numbers));
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (isInt(value)) {
    const number = Number(value.value);
    if (Number.isSafeInteger(number)) return number;
    throw new DeclSyntaxError(0, UNSAFE_INTEGER);
  }
  // A Float is always finite: the reader makes NaN, the infinities and an overflowing literal a NonFinite instead.
  if (numbers === 'finite' && value instanceof Float && Number.isFinite(value.value)) {
    // An integral value beyond the safe range (`1e20`, `9007199254740993.0`) is refused like the integer literal.
    if (Number.isInteger(value.value) && !Number.isSafeInteger(value.value)) throw new DeclSyntaxError(0, UNSAFE_INTEGER);
    return value.value;
  }
  throw new DeclSyntaxError(0, numbers === 'finite' ? 'only finite numbers are accepted' : 'only integers in the safe range are accepted as numbers');
}

interface Line { no: number; indent: number; text: string; }

export function stripComment(raw: string, no: number): string {
  let quote: string | null = null;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (quote === '"') {
      if (char === '\\') index++;
      else if (char === '"') quote = null;
    } else if (quote === "'") {
      if (char === "'") { if (raw[index + 1] === "'") index++; else quote = null; }
    } else if (char === '"' || char === "'") {
      // A quote opens a quoted scalar only where a scalar starts.
      const before = raw.slice(0, index).trimEnd();
      // At the start of the value, after "key: " or "- ", or right after a flow indicator: never inside a plain scalar.
      if (before === '' || /(?:^|\s)(?:-|[^\s]*:)$/u.test(before) && /\s$/u.test(raw.slice(0, index)) || /[[{,]$/u.test(before)) quote = char;
    } else if (char === '#' && (index === 0 || raw[index - 1] === ' ')) return raw.slice(0, index);
  }
  if (quote !== null) throw new DeclSyntaxError(no, 'unterminated quoted scalar');
  return raw;
}

function lines(text: string): Line[] {
  const result: Line[] = [];
  text.split(/\r?\n/u).forEach((raw, index) => {
    const no = index + 1;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(raw) || raw.includes('\r')) throw new DeclSyntaxError(no, 'control characters are not accepted');
    const indentText = /^[ \t]*/u.exec(raw)![0];
    if (indentText.includes('\t')) throw new DeclSyntaxError(no, 'indent with spaces, not tabs');
    const body = stripComment(raw, no).trimEnd();
    if (body.trim() === '') return;
    if (body.includes('\t')) throw new DeclSyntaxError(no, 'tabs are not accepted');
    const content = body.slice(indentText.length);
    if (indentText.length === 0 && (content === '---' || content === '...' || content.startsWith('--- ') || content.startsWith('%')))
      throw new DeclSyntaxError(no, 'document markers and directives are not accepted: one declaration per file');
    result.push({ no, indent: indentText.length, text: content });
  });
  return result;
}

export function parseYaml(text: string): Json {
  const all = lines(text);
  if (!all.length) throw new DeclSyntaxError(0, 'the declaration is empty');
  let at = 0;
  if (all[0]!.indent !== 0) throw new DeclSyntaxError(all[0]!.no, 'the document must start at column 1');

  function block(indent: number): Json {
    const first = all[at]!;
    return first.text === '-' || first.text.startsWith('- ') ? sequence(indent) : mapping(indent);
  }

  function mapping(indent: number): Json {
    const result: Record<string, Json> = {};
    while (at < all.length && all[at]!.indent === indent) {
      const line = all[at]!;
      if (line.text === '-' || line.text.startsWith('- ')) throw new DeclSyntaxError(line.no, 'a sequence item where a mapping key was expected');
      const [key, rest] = splitKey(line.text, line.no);
      if (Object.hasOwn(result, key)) throw new DeclSyntaxError(line.no, 'a duplicate key');
      at++;
      result[key] = rest === '' ? nested(indent, line.no) : scalarOrFlow(rest, line.no);
    }
    if (at < all.length && all[at]!.indent > indent) throw new DeclSyntaxError(all[at]!.no, 'unexpected indentation');
    return result;
  }

  /** What follows `key:` with nothing after it: a deeper block, or a sequence at the key's own indent. */
  function nested(indent: number, no: number): Json {
    const next = all[at];
    if (next && next.indent > indent) return block(next.indent);
    if (next && next.indent === indent && (next.text === '-' || next.text.startsWith('- '))) return sequence(indent);
    throw new DeclSyntaxError(no, 'a key without a value: write null, [] or {} explicitly');
  }

  function sequence(indent: number): Json {
    const result: Json[] = [];
    while (at < all.length && all[at]!.indent === indent && (all[at]!.text === '-' || all[at]!.text.startsWith('- '))) {
      const line = all[at]!;
      const rest = line.text === '-' ? '' : line.text.slice(2).replace(/^ +/u, '');
      const offset = line.text.length - rest.length;
      at++;
      if (rest === '') {
        const next = all[at];
        if (!next || next.indent <= indent) throw new DeclSyntaxError(line.no, 'an empty sequence item: write null explicitly');
        result.push(block(next.indent));
      } else if (isKeyLine(rest)) {
        // `- key: value` opens a mapping whose further keys sit at the column of `key`.
        all[at - 1] = { no: line.no, indent: indent + offset, text: rest };
        at--;
        result.push(mapping(indent + offset));
      } else result.push(scalarOrFlow(rest, line.no));
    }
    return result;
  }

  const value = block(0);
  if (at !== all.length) throw new DeclSyntaxError(all[at]!.no, 'unexpected content');
  return value;
}

function isKeyLine(text: string): boolean {
  const match = /^([^\s:'"[\]{},#]+):(?: |$)/u.exec(text);
  return match !== null;
}

function splitKey(text: string, no: number): [string, string] {
  if (text.startsWith('? ') || text === '?') throw new DeclSyntaxError(no, 'complex keys are not accepted');
  const match = /^([^\s:'"[\]{},#]+):(?: +(.*)|)$/u.exec(text);
  if (!match) throw new DeclSyntaxError(no, 'expected "key: value"');
  const key = match[1]!;
  if (key === '<<') throw new DeclSyntaxError(no, 'merge keys are not accepted');
  if (!KEY.test(key) || PROTO.has(key)) throw new DeclSyntaxError(no, 'a key must match ' + KEY.source + ' and not be ' + [...PROTO].join(', '));
  return [key, (match[2] ?? '').trim()];
}

export function scalarOrFlow(text: string, no: number): Json {
  const reader = new Flow(text, no);
  const value = reader.value();
  reader.end();
  return value;
}

/** Single-line flow values: a flow collection or a scalar. */
class Flow {
  private at = 0;
  constructor(private readonly text: string, private readonly no: number) {}

  private fail(message: string): never { throw new DeclSyntaxError(this.no, message); }
  private space(): void { while (this.text[this.at] === ' ') this.at++; }

  end(): void { this.space(); if (this.at !== this.text.length) this.fail('unexpected text after a value'); }

  value(inFlow = false): Json {
    this.space();
    const char = this.text[this.at];
    if (char === undefined) this.fail('a value is missing');
    if (char === '[') return this.list();
    if (char === '{') return this.map();
    if (char === '"') return this.double();
    if (char === "'") return this.single();
    if ('&*!|>%@`'.includes(char)) this.fail('anchors, aliases, tags, block scalars and reserved indicators are not accepted');
    if (',]}#'.includes(char)) this.fail('a plain scalar cannot start with ' + JSON.stringify(char) + ': quote the value');
    return this.plain(inFlow);
  }

  private list(): Json[] {
    const result: Json[] = [];
    this.at++;
    this.space();
    if (this.text[this.at] === ']') { this.at++; return result; }
    for (;;) {
      result.push(this.value(true));
      this.space();
      const char = this.text[this.at++];
      if (char === ']') return result;
      if (char !== ',') this.fail('expected , or ] in a flow sequence');
    }
  }

  private map(): Record<string, Json> {
    const result: Record<string, Json> = {};
    this.at++;
    this.space();
    if (this.text[this.at] === '}') { this.at++; return result; }
    for (;;) {
      this.space();
      const match = /^([^\s:'"[\]{},#]+):(?= )/u.exec(this.text.slice(this.at));
      if (!match) this.fail('expected "key: value" in a flow mapping');
      const key = match[1]!;
      if (key === '<<') this.fail('merge keys are not accepted');
      if (!KEY.test(key) || PROTO.has(key)) this.fail('a key must match ' + KEY.source + ' and not be ' + [...PROTO].join(', '));
      if (Object.hasOwn(result, key)) this.fail('a duplicate key');
      this.at += match[0].length;
      result[key] = this.value(true);
      this.space();
      const char = this.text[this.at++];
      if (char === '}') return result;
      if (char !== ',') this.fail('expected , or } in a flow mapping');
    }
  }

  private double(): string {
    const start = this.at++;
    while (this.at < this.text.length && this.text[this.at] !== '"') {
      if (this.text[this.at] === '\\') {
        const escape = this.text[this.at + 1];
        if (escape === undefined || !'"\\/bfnrtu'.includes(escape)) this.fail('only JSON escapes are accepted in a double-quoted scalar');
        this.at++;
      }
      this.at++;
    }
    if (this.text[this.at] !== '"') this.fail('unterminated double-quoted scalar');
    this.at++;
    try { return JSON.parse(this.text.slice(start, this.at)) as string; } catch { return this.fail('invalid double-quoted scalar'); }
  }

  private single(): string {
    let result = '';
    this.at++;
    for (;;) {
      const char = this.text[this.at++];
      if (char === undefined) this.fail('unterminated single-quoted scalar');
      if (char === "'") {
        if (this.text[this.at] === "'") { result += "'"; this.at++; continue; }
        return result;
      }
      result += char;
    }
  }

  private plain(inFlow: boolean): Json {
    const start = this.at;
    while (this.at < this.text.length) {
      const char = this.text[this.at]!;
      if (inFlow && ',[]{}'.includes(char)) break;
      if (char === ':' && (this.text[this.at + 1] === ' ' || this.at + 1 === this.text.length)) this.fail('": " inside a plain scalar: quote the value');
      this.at++;
    }
    const word = this.text.slice(start, this.at).trimEnd();
    if (word === '') this.fail('a value is missing');
    if (word.startsWith('- ') || word === '-' || word.startsWith('? ')) this.fail('an indicator starts this plain scalar: quote the value');
    if (word === 'null' || word === '~') return null;
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (AMBIGUOUS_BOOL.test(word)) this.fail('a plain scalar that reads differently in YAML 1.1 and 1.2: quote it, or write true, false or null');
    if (INTEGER.test(word)) {
      const number = Number(word);
      if (!Number.isSafeInteger(number)) this.fail('an integer outside the safe range: quote it');
      return number;
    }
    if (NUMBERISH.test(word)) this.fail('a plain scalar that could be read as a number: quote it');
    if (SEXAGESIMAL.test(word) || TIMESTAMP.test(word)) this.fail('a plain scalar that is a number or a date in YAML 1.1: quote it');
    return word;
  }
}
