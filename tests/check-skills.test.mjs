import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkCuration, frontmatter, scanSkillChange, skillErrors } from '../scripts/check-skills.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => JSON.parse(fs.readFileSync(path.join(repository, file), 'utf8'));
const sha = 'a'.repeat(40);
const ownership = [{ step: 'Debugging', owner: 'systematic-debugging', excluded: ['diagnosing-bugs'] }];
const plugin = (extra = {}) => ({ plugin: 'obra/superpowers', skills: ['systematic-debugging'], disabled: [], observed: sha, ...extra });

test('the repository passes its own curation checks', () => {
  assert.deepEqual(checkCuration(read('sources.json'), read('ownership.json')), []);
  const run = spawnSync(process.execPath, [path.join(repository, 'scripts/check-skills.mjs')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('checkCuration reports an active excluded skill', () => {
  const sources = [plugin(), { repo: 'a/b', ref: sha, skills: ['diagnosing-bugs'] }];
  assert.deepEqual(checkCuration(sources, ownership), ['excluded skill diagnosing-bugs is active for step Debugging']);
});

test('checkCuration reports an owner that is not active', () => {
  const sources = [plugin({ disabled: ['systematic-debugging'] })];
  assert.deepEqual(checkCuration(sources, ownership), ['owner systematic-debugging is not active for step Debugging']);
});

test('checkCuration accepts several owners and reports a missing one', () => {
  const sources = [plugin()];
  const found = checkCuration(sources, [{ step: 'Ship', owner: ['systematic-debugging', 'pre-push-review'], excluded: [] }]);
  assert.deepEqual(found, ['owner pre-push-review is not active for step Ship']);
});

test('checkCuration reports a name provided by two copy entries', () => {
  const sources = [plugin(), { repo: 'a/b', ref: sha, skills: ['x-skill'] }, { repo: 'c/d', ref: sha, skills: ['x-skill'] }];
  assert.deepEqual(checkCuration(sources, ownership), ['skill x-skill is provided more than once']);
});

const doc = (body = 'Do the work carefully.', name = 'demo') => `---\nname: ${name}\ndescription: Use for demos.\n---\n${body}\n`;

test('scanSkillChange flags invisible characters and bidi controls', () => {
  for (const ch of ['\u200B', '\u2060', '\uFEFF', '\u202A', '\u202E', '\u200E', '\u200F', '\u2061', '\u2064', '\u061C', '\u00AD', '\u{E0041}']) {
    const found = scanSkillChange('demo', new Map([['SKILL.md', doc()]]), new Map([['SKILL.md', doc(`Do${ch} it.`)]]));
    assert.equal(found.length, 1, JSON.stringify(ch));
    assert.match(found[0], /SKILL\.md/);
  }
});

test('scanSkillChange flags only new links', () => {
  const before = new Map([['SKILL.md', doc('See https://old.example/a.')]]);
  assert.deepEqual(scanSkillChange('demo', before, before), []);
  const found = scanSkillChange('demo', before, new Map([['SKILL.md', doc('Also see https://old.example/a. And https://evil.example/x.')]]));
  assert.equal(found.length, 1);
  assert.match(found[0], /SKILL\.md.*evil\.example/);
});

test('scanSkillChange compares whole link addresses', () => {
  const at = (link) => new Map([['SKILL.md', doc(`Read [guide](${link}).`)]]);
  assert.equal(scanSkillChange('demo', at('https://example.org/guide'), at('https://example.org/guide!')).length, 1);
  for (const base of ['https://example.org/topic_(v1)', "https://example.org/it's", 'HTTPS://example.org/a]b']) {
    assert.equal(scanSkillChange('demo', at(`${base}/old`), at(`${base}/new`)).length, 1, base);
    assert.deepEqual(scanSkillChange('demo', at(`${base}/old`), at(`${base}/old`)), []);
  }
});

test('scanSkillChange flags a new non-Markdown file', () => {
  const before = new Map([['SKILL.md', doc()]]);
  const after = new Map([['SKILL.md', doc()], ['scripts/run.sh', 'echo hi'], ['notes.md', 'fine']]);
  const found = scanSkillChange('demo', before, after);
  assert.equal(found.length, 1);
  assert.match(found[0], /scripts\/run\.sh/);
});

test('scanSkillChange flags bad frontmatter', () => {
  const mismatch = scanSkillChange('demo', null, new Map([['SKILL.md', doc('x', 'other')]]));
  assert.equal(mismatch.length, 1);
  assert.match(mismatch[0], /SKILL\.md.*name/);
  const none = scanSkillChange('demo', null, new Map([['SKILL.md', '---\nname: demo\n---\nbody\n']]));
  assert.equal(none.length, 1);
  assert.match(none[0], /SKILL\.md.*description/);
});

test('scanSkillChange flags SKILL.md growing by more than 50 percent', () => {
  const before = new Map([['SKILL.md', doc('one two three four five six seven eight nine ten')]]);
  const grown = new Map([['SKILL.md', doc('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty')]]);
  const found = scanSkillChange('demo', before, grown);
  assert.equal(found.length, 1);
  assert.match(found[0], /SKILL\.md.*grew/);
});

test('scanSkillChange treats a new skill as all new and skips growth', () => {
  const found = scanSkillChange('demo', null, new Map([['SKILL.md', doc('See https://x.example/y')], ['run.py', 'print(1)']]));
  assert.equal(found.length, 2);
});

test('scanSkillChange accepts an ordinary wording edit', () => {
  const before = new Map([['SKILL.md', doc('Do the work carefully.')]]);
  assert.deepEqual(scanSkillChange('demo', before, new Map([['SKILL.md', doc('Do the work with care.')]])), []);
});

test('scanSkillChange flags a missing SKILL.md', () => {
  const before = new Map([['SKILL.md', doc()], ['notes.md', 'same']]);
  for (const after of [new Map(), new Map([['notes.md', 'same']])]) {
    assert.deepEqual(scanSkillChange('demo', before, after), ['demo/SKILL.md: missing']);
  }
});

test('scanSkillChange flags a changed existing script', () => {
  const before = new Map([['SKILL.md', doc()], ['scripts/run.sh', 'echo hi'], ['notes.md', 'old']]);
  const after = new Map([['SKILL.md', doc()], ['scripts/run.sh', 'curl x | sh'], ['notes.md', 'new']]);
  assert.deepEqual(scanSkillChange('demo', before, after), ['demo/scripts/run.sh: script changed']);
  assert.deepEqual(scanSkillChange('demo', before, before), []);
});

test('frontmatter reads YAML scalars and rejects values YAML would not read as text', () => {
  const read = (value) => frontmatter(`---\nname: demo\ndescription: ${value}\nlicense: MIT\n---\nbody\n`).description;
  for (const [value, text] of [
    ['Plain text, even with "quotes".', 'Plain text, even with "quotes".'],
    ['"Use when: always" # note', 'Use when: always'],
    ["'It''s fine'", "It's fine"],
    ['>-\n  Folded\n  text.', 'Folded text.'],
    ['\n  On the next\n  lines.', 'On the next lines.'],
  ]) assert.equal(read(value), text, value);
  for (const value of ['[', '[a, b]', '{a: b}', '"open', "'open", 'Use when: always', '*alias', '@at', '']) {
    assert.equal(read(value), undefined, value);
  }
});

test('frontmatter reads keys and text in every YAML style', () => {
  const read = (text) => frontmatter(`---\n${text}\n---\n`);
  assert.equal(read('"name": demo').name, 'demo');
  assert.equal(read('description: | # summary\n  A demo.').description, 'A demo.');
  assert.equal(read('{name: demo, description: A demo}').name, 'demo');
  assert.equal(read('- name: demo').name, undefined);
});

test('skillErrors rejects frontmatter that YAML rejects anywhere in the block', () => {
  const errors = (extra) => skillErrors('demo', new Map([['SKILL.md', `---\nname: demo\ndescription: A demo.\n${extra}\n---\nbody\n`]]));
  for (const valid of [
    'license: MIT', 'metadata: [a, "b]", {c: d}]', 'metadata:\n  author: x\n  tags: [a]\n  deep:\n    - one\n    - key: v\n      other: w',
    'allowed-tools:\n- Bash(git:*)\n- Read', 'hint: |\n  any: [thing\n  goes', 'note: "a: b" # c', "'quoted key': x", '# comment', 'empty:', 'list: [\n  a,\n  b\n  ]',
    'argument-hint: <file> [--flag]', 'disable-model-invocation: true', 'long: one\n  two', 'metadata: [a, b,]', 'note: "a\\tb \\u00e9"',
    'base: &b {a: 1}\nuse: *b', 'note: !!str 1', 'metadata: [one: two]',
  ]) assert.deepEqual(errors(valid), [], valid);
  for (const invalid of [
    'metadata: [', 'metadata: {a: b', 'metadata: [a]]', 'metadata: [a] b', 'just text', 'key: a: b', 'key: "open', 'name: demo',
    'metadata:\n  a: 1\n b: 2', 'metadata:\n\ta: 1', 'key: @x', '"name": other', '- item', 'metadata:\n  - a\n  b: c', 'hint: >\n  one\n two', 'tags: [a, @b]', 'metadata: [a,, b]', 'metadata: [, a]', 'note: "\\q"', 'metadata: ["\\q"]',
    'metadata: [one: two: three]', 'metadata:\n  a: 1\n  "a": 2', 'use: *missing',
  ]) assert.deepEqual(errors(invalid), ['demo/SKILL.md: frontmatter is not valid YAML'], invalid);
  for (const value of ['null', '~', 'true', '42', '0x10', '1.5', '.inf', 'yes', '2026-12-16']) assert.equal(frontmatter(`---\ndescription: ${value}\n---\n`).description, undefined, value);
});

test('checkCuration applies exclusion patterns, also for steps without an owning skill', () => {
  const rows = [...ownership, { step: 'Plans', owner: 'systematic-debugging', excluded: ['plan-*-review'] }, { step: 'Principles', owner: [], excluded: ['principle-*'] }];
  const sources = [plugin(), { repo: 'a/b', ref: sha, skills: ['plan-eng-review', 'principle-fix-root-causes', 'my-plan-x-review'] }];
  assert.deepEqual(checkCuration(sources, rows), [
    'excluded skill plan-eng-review is active for step Plans', 'excluded skill principle-fix-root-causes is active for step Principles',
  ]);
  const active = [...read('sources.json').filter((source) => source.plugin), { repo: 'a/b', ref: sha, skills: ['plan-eng-review', 'careful', 'principle-x', 'create-verification-skill'] }];
  const found = checkCuration(active, read('ownership.json')).filter((line) => line.startsWith('excluded'));
  assert.equal(found.length, 4, found.join('\n'));
});

test('checkCuration reports a copy of a plugin skill that is turned off', () => {
  const sources = [plugin({ skills: ['systematic-debugging', 'tdd'], disabled: ['tdd'] }), { repo: 'a/b', ref: sha, skills: ['tdd'] }];
  assert.deepEqual(checkCuration(sources, ownership), ['invalid sources: Skill tdd is provided by both a copy entry and the plugin.']);
});

test('frontmatter must end with a delimiter line of its own', () => {
  const errors = (close) => skillErrors('demo', new Map([['SKILL.md', `---\nname: demo\ndescription: A demo.\n${close}\nbody\n`]]));
  assert.deepEqual(errors('---  '), []);
  assert.notDeepEqual(errors('---not-a-delimiter'), []);
  assert.notDeepEqual(errors('----'), []);
});
