import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claudeEdit, prove } from '../skills/pre-push-review/provenance.mjs';

test('replays a Claude deletion the way Claude Code applies it, including the trailing newline', () => {
  const before = 'a,\n  b,\n  c\n';
  // Deleting a line written with its leading newline: Claude Code also drops the newline after it.
  assert.equal(claudeEdit(before, '\n  b,', '', false), 'a,  c\n');
  // A deletion that already ends with a newline, or any non-empty replacement, is a plain replace.
  assert.equal(claudeEdit(before, '  b,\n', '', false), 'a,\n  c\n');
  assert.equal(claudeEdit(before, '\n  b,', 'X', false), 'a,X\n  c\n');
  // Without a following newline there is nothing extra to remove.
  assert.equal(claudeEdit('a b', ' b', '', false), 'a');
  assert.equal(claudeEdit('x\ny\nx\ny\n', 'x', '', true), 'y\ny\n');
  // An empty string to replace is never extended to a newline.
  assert.equal(claudeEdit('a\n', '', '', false), 'a\n');
});

for (const withOriginal of [true, false]) {
  test(`a Claude deletion followed by another edit of the file replays (${withOriginal ? 'originalFile' : 'old/new only'})`, t => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-provenance-claude-')));
    const previous = { cwd: process.cwd(), claude: process.env.CLAUDE_CONFIG_DIR };
    t.after(() => {
      process.chdir(previous.cwd);
      if (previous.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous.claude;
      rmSync(home, { recursive: true, force: true });
    });
    const src = join(home, 'src');
    const project = join(home, 'claude', 'projects', 'fixture');
    mkdirSync(src, { recursive: true });
    mkdirSync(project, { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
    process.chdir(src);
    const git = (...args) => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'fixture');
    git('config', 'user.email', 'fixture@localhost');
    const file = join(src, 'list.txt');
    writeFileSync(file, 'a,\n  b,\n  c\n');
    git('add', 'list.txt');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    // What Claude Code wrote: the deletion also removed the newline after it.
    writeFileSync(file, 'a,  d\n');
    git('commit', '-q', '-am', 'change');

    const id = '00000000-0000-0000-0000-000000000003';
    const rows = [];
    const edit = (n, before, oldString, newString) => {
      const at = `2026-12-06T00:00:0${n}.000Z`;
      const result = { filePath: file, oldString, newString, replaceAll: false, userModified: false };
      if (withOriginal) result.originalFile = before;
      rows.push({ type: 'assistant', sessionId: id, timestamp: at, message: { model: 'claude-opus-5-5',
        content: [{ type: 'tool_use', id: 'call' + n, name: 'Edit', input: { file_path: file } }] } });
      rows.push({ type: 'user', sessionId: id, timestamp: at, toolUseResult: result,
        message: { content: [{ type: 'tool_result', tool_use_id: 'call' + n }] } });
    };
    edit(1, 'a,\n  b,\n  c\n', '\n  b,', '');
    edit(2, 'a,  c\n', 'c', 'd');
    writeFileSync(join(project, id + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
    assert.deepEqual(prove(base, 'HEAD', ['claude:' + id], src), ['claude-opus-5-5']);
  });
}

test('a Codex no-op edit with an empty diff does not block replay, and a real diff is still required', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-provenance-test-')));
  const previous = { cwd: process.cwd(), codex: process.env.CODEX_HOME };
  t.after(() => {
    process.chdir(previous.cwd);
    if (previous.codex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous.codex;
    rmSync(home, { recursive: true, force: true });
  });
  const src = join(home, 'src');
  const sessions = join(home, 'codex', 'sessions');
  mkdirSync(src, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  process.env.CODEX_HOME = join(home, 'codex');
  process.chdir(src);
  const git = (...args) => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@localhost');
  writeFileSync(join(src, 'a.txt'), 'one\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(src, 'a.txt'), 'two\n');
  git('commit', '-q', '-am', 'change');
  const head = git('rev-parse', 'HEAD');

  const id = '00000000-0000-0000-0000-000000000002';
  const update = (unified_diff, timestamp) => ({ type: 'event_msg', timestamp, payload: { type: 'item_completed',
    item: { type: 'FileChange', status: 'completed', changes: { [join(src, 'a.txt')]: { type: 'update', unified_diff } } } } });
  const write = rows => writeFileSync(join(sessions, 'rollout-test-' + id + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
  const meta = [{ type: 'session_meta', payload: { id, model_provider: 'openai' } }, { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }];

  write([...meta, update('', '2026-12-06T00:00:01.000Z'), update('@@ -1 +1 @@\n-one\n+two\n', '2026-12-06T00:00:02.000Z')]);
  assert.deepEqual(prove(base, head, [id], src), ['gpt-6.2-sol']);

  // An empty diff alone supplies no bytes, so the committed change stays unproven.
  write([...meta, update('', '2026-12-06T00:00:01.000Z')]);
  assert.throws(() => prove(base, head, [id], src), /does not cover the outgoing tree/);
});
