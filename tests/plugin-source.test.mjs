import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSources } from '../install.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sources = JSON.parse(fs.readFileSync(process.env.NIXKIT_TEST_SOURCES ?? path.join(repository, 'sources.json'), 'utf8'));
const copies = sources.filter((source) => !source.plugin);
const plugin = sources.find((source) => source.plugin);

test('accepts one plugin entry', () => {
  const result = validateSources([...copies, plugin]);
  assert.deepEqual(result.plugin, plugin);
  assert.equal(result.copies.length, copies.length);
});

test('rejects a second plugin entry', () => {
  assert.throws(() => validateSources([...copies, plugin, plugin]), /only one plugin entry/);
});

test('rejects disabled names outside skills', () => {
  assert.throws(() => validateSources([...copies, { ...plugin, disabled: ['nope'] }]), /disabled skill nope is not in skills/);
});

test('rejects a copied name that the plugin also provides', () => {
  const copy = { repo: 'example/skills', ref: 'a'.repeat(40), skills: ['brainstorming'] };
  assert.throws(() => validateSources([...copies, copy, plugin]), /brainstorming is provided by both/);
});

test('rejects a malformed observed commit', () => {
  assert.throws(() => validateSources([...copies, { ...plugin, observed: 'abc' }]), /observed must be a 40-character commit/);
});
