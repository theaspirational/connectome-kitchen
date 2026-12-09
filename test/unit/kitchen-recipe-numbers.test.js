// The recipe reader admits any finite JSON number (agent options such as a temperature are fractions); every other
// Kitchen document stays integer-only. The pin is over the operator's original bytes, never a re-serialization.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDeclaration, parseJson, DeclSyntaxError } from '../../dist/kitchen/yaml.js';
import { privateScratch, world, kitchen, repinRecipe, sha256, sha256File } from '../kitchen/world.mjs';

const SCRATCH = privateScratch('recipe-numbers');
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const make = label => world({ scratch: path.join(SCRATCH, label), node: NODE, account: os.userInfo().username });
const run = (w, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER });

/** The fixture recipe with fractional agent options, spelled as an operator would (non-canonical spellings included). */
function fractional(w) {
  const text = fs.readFileSync(w.objects['recipe.json'], 'utf8');
  const recipe = JSON.parse(text);
  assert.ok(recipe.agent && typeof recipe.agent === 'object');
  const body = JSON.stringify(recipe, null, 2);
  // Insert literal number spellings JSON.stringify would not produce: 0.70, 1.250, 1e-1, 3.5E+0.
  return body.replace(/^\{\n/u, '{\n  "tuning": {"temperature": 0.70, "top_p": 0.85, "scale": 1.250, "step": 1e-1, "decay": 0.35, "big": 3.5E+0, "whole": 2.0},\n');
}

test('recipe numbers: the reader accepts finite fractions and exponents only in finite mode', () => {
  const text = '{"a": 0.7, "b": 1.25, "c": 1e-3, "d": -2.5E+2, "e": 0.1, "f": 7, "g": [0.35, {"h": 1.0}]}';
  assert.deepEqual(parseJson(text, { numbers: 'finite' }), { a: 0.7, b: 1.25, c: 0.001, d: -250, e: 0.1, f: 7, g: [0.35, { h: 1 }] });
  assert.throws(() => parseJson(text), error => error instanceof DeclSyntaxError && /integers/u.test(error.message));
  for (const bad of ['{"a": NaN}', '{"a": Infinity}', '{"a": -Infinity}', '{"a": 1e400}', '{"a": [-1e999]}'])
    assert.throws(() => parseJson(bad, { numbers: 'finite' }), error => error instanceof DeclSyntaxError && /finite/u.test(error.message), bad);
  // An integer literal outside the safe range has no exact JavaScript number: refused in both modes.
  for (const mode of ['integer', 'finite'])
    assert.throws(() => parseJson('{"a": 9007199254740993}', { numbers: mode }), /safe range/u, mode);
  // The other strict rules hold in finite mode too.
  assert.throws(() => parseJson('{"a": 0.5, "a": 0.5}', { numbers: 'finite' }), /duplicate/u);
  for (const key of ['__proto__', 'constructor', 'prototype'])
    assert.throws(() => parseJson('{"x": {"' + key + '": 0.5}}', { numbers: 'finite' }), /not accepted/u, key);
  assert.throws(() => parseJson('{"a": .5}', { numbers: 'finite' }), /not valid JSON/u);
  assert.throws(() => parseJson('{"a": 01.5}', { numbers: 'finite' }), /not valid JSON/u);
});

test('recipe numbers: a float in a declaration is still refused', () => {
  assert.throws(() => parseDeclaration('{"a": 0.7}'), /integers/u);
  assert.throws(() => parseDeclaration('{"profile": {"id": "p", "version": 1.25}}'), /integers/u);
  assert.throws(() => parseDeclaration('{"a": 1e2}'), /integers/u);
});

test('recipe numbers: a fractional recipe passes plan; the pin stays over the original bytes', () => {
  const w = make('fractional');
  const text = fractional(w);
  repinRecipe(w, text);
  const original = fs.readFileSync(w.objects['recipe.json']);
  assert.equal(original.toString('utf8'), text);
  // The declaration pins the operator's bytes exactly; a re-serialization would have another digest.
  assert.ok(fs.readFileSync(w.decl, 'utf8').includes(sha256(original)));
  assert.notEqual(sha256(JSON.stringify(JSON.parse(text), null, 2)), sha256(original));
  const plan = run(w, 'plan');
  assert.equal(plan.status, 0, JSON.stringify(plan.receipt?.core).slice(0, 1500));
  // Plan neither rewrote nor moved the pinned object.
  assert.deepEqual(fs.readFileSync(w.objects['recipe.json']), original);
  assert.equal(sha256File(w.objects['recipe.json']), sha256(original));
  // The effective recipe keeps every value; it takes the canonical spelling (its own digest, over its own bytes).
  const prepared = run(w, 'prepare');
  assert.equal(prepared.status, 0, JSON.stringify(prepared.receipt?.core).slice(0, 1500));
  const recipes = path.join(w.root, 'kitchen', 'recipes');
  const [leaf] = fs.readdirSync(recipes);
  const effective = fs.readFileSync(path.join(recipes, leaf));
  assert.equal(leaf, sha256(effective) + '.json');
  assert.deepEqual(JSON.parse(effective).tuning, { temperature: 0.7, top_p: 0.85, scale: 1.25, step: 0.1, decay: 0.35, big: 3.5, whole: 2 });
  assert.match(effective.toString('utf8'), /"scale":1\.25\b/u);
  assert.match(effective.toString('utf8'), /"step":0\.1\b/u);
  assert.deepEqual(fs.readFileSync(w.objects['recipe.json']), original);
  // The later steps reread the effective recipe, Cook's lock and the release records: none of them trips on a fraction.
  for (const argv of [['start'], ['verify', '--local'], ['readback']]) {
    const result = run(w, ...argv);
    assert.equal(result.status, 0, argv.join(' ') + ': ' + JSON.stringify(result.receipt?.core).slice(0, 1500));
  }
});

test('recipe numbers: 0.1 and 1.25 keep the pin; changing a fraction changes it', () => {
  const w = make('pin');
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  const text = JSON.stringify({ ...recipe, tuning: { temperature: 0.1, scale: 1.25 } });
  assert.match(text, /"temperature":0\.1,"scale":1\.25/u);
  repinRecipe(w, text);
  const pinned = sha256File(w.objects['recipe.json']);
  assert.equal(pinned, sha256(text));
  assert.equal(run(w, 'plan').status, 0);
  // A recipe whose fraction differs is other bytes: the old pin refuses it.
  const other = text.replace('1.25', '1.26');
  const file = w.objects['recipe.json'];
  fs.chmodSync(file, 0o600); fs.writeFileSync(file, other); fs.chmodSync(file, 0o400);
  const refused = run(w, 'plan');
  assert.equal(refused.status, 1);
  assert.equal(refused.receipt.core.error_code, 'E_INPUT_DIGEST');
});

test('recipe numbers: NaN, an infinity and a duplicate key in a recipe are E_RECIPE', () => {
  const w = make('refusals');
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  const base = JSON.stringify({ ...recipe, tuning: { temperature: 0.5 } });
  for (const text of [base.replace('0.5', 'NaN'), base.replace('0.5', 'Infinity'), base.replace('0.5', '1e400'),
    base.replace('{"temperature":0.5}', '{"temperature":0.5,"temperature":0.6}')]) {
    repinRecipe(w, text);
    const result = run(w, 'plan');
    assert.equal(result.status, 1, text.slice(-80));
    assert.equal(result.receipt.core.error_code, 'E_RECIPE');
    assert.match(result.receipt.core.msg, /not strict JSON/u);
  }
});

test('recipe numbers: an integral value beyond the safe range is refused however it is spelled', () => {
  for (const spelling of ['1e20', '1e21', '-1e20', '9007199254740993.0', '9007199254740992.0', '1.5e300', '123456789012345678901.5'])
    assert.throws(() => parseJson('{"a": ' + spelling + '}', { numbers: 'finite' }),
      error => error instanceof DeclSyntaxError && /safe range/u.test(error.message) && /quote it or use a smaller value/u.test(error.message), spelling);
  // Every accepted value survives canonical serialization and a reread unchanged.
  const text = '{"a": 9007199254740991.0, "b": -9007199254740991.0, "c": 1e15, "d": 0.7, "e": 1e-7, "f": 2.5e-300, "g": 4503599627370495.5, "h": -0.0}';
  const value = parseJson(text, { numbers: 'finite' });
  assert.deepEqual(value, { a: 9007199254740991, b: -9007199254740991, c: 1e15, d: 0.7, e: 1e-7, f: 2.5e-300, g: 4503599627370495.5, h: -0 });
  const reread = parseJson(JSON.stringify(value), { numbers: 'finite' });
  assert.deepEqual(reread, { ...value, h: 0 });
  assert.equal(JSON.stringify(reread), JSON.stringify(value));
});

test('recipe numbers: 1e20, 1e21 and 9007199254740993.0 in a recipe are E_RECIPE at plan', () => {
  const w = make('unsafe');
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  const base = JSON.stringify({ ...recipe, tuning: { scale: 0.5 } });
  for (const spelling of ['1e20', '1e21', '9007199254740993.0']) {
    repinRecipe(w, base.replace('0.5', spelling));
    const result = run(w, 'plan');
    assert.equal(result.status, 1, spelling);
    assert.equal(result.receipt.core.error_code, 'E_RECIPE', spelling);
    assert.match(result.receipt.core.msg, /not strict JSON: an integer outside the safe range .*quote it or use a smaller value/u, spelling);
  }
});

test('recipe numbers: 9007199254740991.0 and 1e15 pass prepare, verify and readback as integers', () => {
  const w = make('safe-integral');
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  const text = JSON.stringify({ ...recipe, tuning: { scale: 0.5 } }).replace('{"scale":0.5}', '{"edge":9007199254740991.0,"big":1e15}');
  assert.match(text, /"edge":9007199254740991\.0,"big":1e15/u);
  repinRecipe(w, text);
  for (const argv of [['plan'], ['prepare']]) {
    const result = run(w, ...argv);
    assert.equal(result.status, 0, argv.join(' ') + ': ' + JSON.stringify(result.receipt?.core).slice(0, 1500));
  }
  const recipes = path.join(w.root, 'kitchen', 'recipes');
  const [leaf] = fs.readdirSync(recipes);
  const effective = fs.readFileSync(path.join(recipes, leaf));
  assert.equal(leaf, sha256(effective) + '.json');
  assert.match(effective.toString('utf8'), /"tuning":\{"big":1000000000000000,"edge":9007199254740991\}/u);
  // Kitchen's own reader accepts its effective recipe with the same values.
  assert.deepEqual(parseJson(effective.toString('utf8'), { numbers: 'finite' }).tuning, { edge: 9007199254740991, big: 1e15 });
  for (const argv of [['start'], ['verify', '--local'], ['readback']]) {
    const result = run(w, ...argv);
    assert.equal(result.status, 0, argv.join(' ') + ': ' + JSON.stringify(result.receipt?.core).slice(0, 1500));
  }
});
