import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/open-update-pr.sh', import.meta.url));
const marketplaces = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json'];

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-update-pr-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const work = path.join(base, 'work');
  const env = { PATH: `${path.join(base, 'bin')}:${process.env.PATH}`, HOME: base, GIT_CONFIG_NOSYSTEM: '1', REPORT: path.join(base, 'report.md'), CALLS: path.join(base, 'calls') };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: work, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  fs.mkdirSync(path.join(base, 'bin'));
  fs.mkdirSync(work);
  // Records each call, and the pull request text it would send.
  fs.writeFileSync(path.join(base, 'bin/gh'), '#!/bin/sh\necho "$*" >> "$CALLS"\n[ "$1 $2" = "pr list" ] && grep -q "^pr create" "$CALLS" && echo 7\nfor last; do :; done\n[ -f "$last" ] && cat "$last" >> "$CALLS"\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(env.REPORT, 'report\n');
  fs.writeFileSync(env.CALLS, '');
  git('init', '-q', '--bare', '../origin.git');
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', '../origin.git');
  const person = (file, text) => {
    fs.writeFileSync(path.join(work, file), text);
    git('add', file);
    git('-c', 'user.name=Person', '-c', 'user.email=person@example.org', 'commit', '-qm', 'A person edits');
  };
  for (const folder of ['.claude-plugin', '.agents/plugins']) fs.mkdirSync(path.join(work, folder), { recursive: true });
  for (const file of marketplaces) person(file, 'old\n');
  person('sources.json', 'old\n');
  git('push', '-q', 'origin', 'main');
  // One daily run: a fresh checkout of main whose pins have moved.
  const run = (pins, flagged = 'false') => {
    git('switch', '-q', '--detach', 'origin/main');
    for (const name of git('branch', '--list', 'bot/*', '--format=%(refname:short)').split('\n').filter(Boolean)) git('branch', '-qD', name);
    for (const file of ['sources.json', ...marketplaces]) fs.writeFileSync(path.join(work, file), pins);
    fs.writeFileSync(env.REPORT, 'report\n');
    return spawnSync('bash', [script], { cwd: work, env: { ...env, FLAGGED: flagged }, encoding: 'utf8' });
  };
  const remote = () => git('ls-remote', 'origin', 'refs/heads/bot/*').split(/\s+/);
  return { git, person, run, remote, calls: () => fs.readFileSync(env.CALLS, 'utf8') };
}

test('a retry on the same day replaces the branch while only the bot has committed to it', (t) => {
  const f = fixture(t);
  assert.equal(f.run('new 1\n').status, 0);
  const [first, ref] = f.remote();
  f.git('switch', '-q', '--detach', 'origin/main');
  f.person('other.txt', 'main moves on\n');
  f.git('push', '-q', 'origin', 'HEAD:main');
  const second = f.run('new 2\n');
  assert.equal(second.status, 0, second.stderr);
  assert.notEqual(f.remote()[0], first);
  f.git('fetch', '-q', 'origin', ref);
  for (const file of ['sources.json', ...marketplaces]) assert.equal(f.git('show', `FETCH_HEAD:${file}`), 'new 2');
  assert.match(f.calls(), /pr create --base main /);
  // GitHub does not count a run that the job starts, so a person approves the one GitHub prepares.
  assert.doesNotMatch(f.calls(), /workflow run/);
  const text = /^report\n\nBefore merging: .*approve.*tests/m;
  const [created, edited] = f.calls().split('pr edit 7 --body-file');
  assert.match(created, text);
  assert.match(edited, text);
});

test('a retry after that day\'s branch was merged starts again', (t) => {
  const f = fixture(t);
  assert.equal(f.run('new 1\n').status, 0);
  f.git('push', '-q', 'origin', 'HEAD:main');
  const again = f.run('new 2\n');
  assert.equal(again.status, 0, again.stdout);
});

test("a retry stops and keeps the branch when a person has committed to it", (t) => {
  const f = fixture(t);
  assert.equal(f.run('new 1\n').status, 0);
  f.person('AGENTS.md', 'Do not use zz-new.\n');
  const [, ref] = f.remote();
  f.git('push', '-q', 'origin', `HEAD:${ref}`);
  const [edited] = f.remote();
  const calls = f.calls();
  const retry = f.run('new 2\n');
  assert.notEqual(retry.status, 0);
  assert.match(retry.stdout, /::error::.*commit that is not the bot's/);
  assert.equal(f.remote()[0], edited);
  assert.equal(f.calls(), calls);
});

test('a flagged update gets the needs:review label and an ordinary one does not', (t) => {
  const f = fixture(t);
  assert.equal(f.run('new 1\n').status, 0);
  assert.doesNotMatch(f.calls(), /needs:review/);
  const flagged = f.run('new 2\n', 'true');
  assert.equal(flagged.status, 0, flagged.stderr);
  assert.match(f.calls(), /^pr edit .*--add-label needs:review$/m);
});

test('a flagged run fails and shows the report when no pin moved', (t) => {
  const f = fixture(t);
  const flagged = f.run('old\n', 'true');
  assert.equal(flagged.status, 1);
  assert.match(flagged.stdout, /^report$/m);
  assert.match(flagged.stdout, /::error::.*no skill pin moved/);
  assert.equal(f.calls(), '');
  assert.equal(f.run('old\n').status, 0);
});

test('the workflow always starts from the newest main', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/update-skills.yml', import.meta.url), 'utf8');
  assert.match(workflow, /uses: actions\/checkout@.*\n +with:\n +ref: main\n +fetch-depth: 0\n/);
});

test('the workflows hold only the triggers and permissions they need', () => {
  const read = (name) => fs.readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const ci = read('ci.yml');
  assert.match(ci, /^on:\n  push:\n    branches: \[main\]\n  pull_request:\n\npermissions:\n  contents: read\n\n/m);
  assert.ok(ci.includes("if: github.event_name == 'pull_request' && runner.os == 'Linux'\n        run: node scripts/update-skills.mjs --check \"origin/${GITHUB_BASE_REF}\"\n"));
  assert.match(read('update-skills.yml'), /^permissions:\n  contents: write\n  pull-requests: write\n\n/m);
});
