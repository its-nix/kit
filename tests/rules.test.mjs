import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rulesDirectory = path.join(repository, 'rules');
const MAX_RULES_BYTES = 12288;
const MAX_BLOCKING_BYTES = 6144;
const manifest = JSON.parse(fs.readFileSync(path.join(rulesDirectory, 'manifest.json'), 'utf8'));
const files = Object.fromEntries(manifest.files.map((name) => [name, fs.existsSync(path.join(rulesDirectory, name))
  ? fs.readFileSync(path.join(rulesDirectory, name), 'utf8') : null]));

// A rule starts at a "### R-<n> title" or "### A-<n> title" heading and runs to the next heading.
function parseRules(text) {
  const parts = text.split(/^(?=### [RA]-\d+ )/m).filter((part) => /^### [RA]-\d+ /.test(part));
  return parts.map((body) => ({ id: body.match(/^### ([RA]-\d+) /)[1], body }));
}
const rules = Object.values(files).flatMap((text) => parseRules(text ?? ''));

test('manifest lists existing files only', () => {
  assert.ok(manifest.files.length > 0);
  for (const [name, text] of Object.entries(files)) {
    assert.ok(/^[A-Za-z0-9._-]+\.md$/.test(name), `${name} must be a plain markdown file name`);
    assert.notEqual(text, null, `${name} is listed in manifest.json but missing`);
  }
});

test('blocking IDs equal the R- headings across files', () => {
  const blockingHeadings = rules.filter((rule) => rule.id.startsWith('R-')).map((rule) => rule.id).sort();
  assert.deepEqual([...manifest.blocking].sort(), blockingHeadings);
});

test('IDs are unique', () => {
  const ids = rules.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every rule has a statement, a violation and an instead section', () => {
  assert.ok(rules.length >= 12, 'expected the four blocking and eight advisory rules');
  for (const rule of rules) {
    assert.match(rule.body, /\nViolation:/, `${rule.id} needs "Violation:"`);
    assert.match(rule.body, /\nInstead:/, `${rule.id} needs "Instead:"`);
  }
});

test('total size is at most 12288 bytes and blocking rules at most 6144 bytes', () => {
  const total = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  const blocking = rules.filter((rule) => rule.id.startsWith('R-')).reduce((sum, rule) => sum + Buffer.byteLength(rule.body), 0);
  assert.ok(total <= MAX_RULES_BYTES, `rules are ${total} bytes`);
  assert.ok(blocking <= MAX_BLOCKING_BYTES, `blocking rules are ${blocking} bytes`);
});

test('AGENTS.md links rules/ and the Superpowers review gate', () => {
  const agents = fs.readFileSync(path.join(repository, 'AGENTS.md'), 'utf8');
  assert.match(agents, /rules\//);
  assert.match(agents, /Superpowers/);
  assert.match(agents, /pre-push-review/);
});

test('the review gate ships the current blocking rules', () => {
  const blocking = files['core.md'].split('## Blocking rules')[1].split('## Advisory rules')[0];
  assert.equal(fs.readFileSync(path.join(repository, 'skills/pre-push-review/blocking-rules.md'), 'utf8'),
    '## Blocking rules' + blocking.trimEnd() + '\n');
});
