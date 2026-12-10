import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { models } from '../skills/pre-push-review/provenance.mjs';

const claudeId = '00000000-0000-0000-0000-000000000003';
const codexId = '00000000-0000-0000-0000-000000000002';

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-provenance-')));
  const previous = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
  t.after(() => {
    for (const [name, value] of [['CLAUDE_CONFIG_DIR', previous.claude], ['CODEX_HOME', previous.codex]])
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, 'claude/projects/fixture'), { recursive: true });
  mkdirSync(join(home, 'codex/sessions/2026/12/06'), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
  process.env.CODEX_HOME = join(home, 'codex');
  const write = (path, rows) => writeFileSync(join(home, path), rows.map(row => JSON.stringify(row)).join('\n'));
  return {
    claude: rows => write('claude/projects/fixture/' + claudeId + '.jsonl', rows),
    // Claude Code stores each subagent's transcript in <session-id>/subagents/agent-<agent-id>.jsonl.
    subagent: (rows, name = 'agent-a1') => {
      mkdirSync(join(home, 'claude/projects/fixture', claudeId, 'subagents'), { recursive: true });
      write('claude/projects/fixture/' + claudeId + '/subagents/' + name + '.jsonl', rows);
    },
    codex: (rows, id = codexId) => write('codex/sessions/2026/12/06/rollout-t-' + codexId + '.jsonl',
      [{ type: 'session_meta', payload: { id, model_provider: 'openai' } }, ...rows])
  };
}
const spoke = (model, timestamp = '2026-12-06T00:00:01.000Z', sessionId = claudeId) =>
  ({ type: 'assistant', sessionId, timestamp, message: { model, content: [{ type: 'text', text: 'done' }] } });
const turn = (model, timestamp = '2026-12-06T00:00:01.000Z') => ({ type: 'turn_context', timestamp, payload: { model } });

test('reads the models from Claude and Codex transcripts and nothing else', t => {
  const files = fixture(t);
  files.claude([
    { type: 'user', sessionId: claudeId, timestamp: '2026-12-06T00:00:00.000Z', message: { content: 'hello' } },
    spoke('claude-opus-5-5'), spoke('claude-sonnet-5-5-20261001'), spoke('<synthetic>'),
    // Tool calls and results, including shell edits and files of any size, are not interpreted.
    { type: 'assistant', sessionId: claudeId, message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'python3 edit.py' } }] } },
    // Another session's rows in the same file do not count.
    spoke('claude-haiku-5-5', undefined, 'other')
  ]);
  files.codex([turn('gpt-6.2-sol'), turn('gpt-6.2-sol'), { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange' } } }]);
  assert.deepEqual(models(['claude:' + claudeId], undefined), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(models([codexId], undefined), ['gpt-6.2-sol']);
  assert.deepEqual(models(['claude:' + claudeId, codexId, codexId], undefined), ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-6.2-sol']);
});

test('since ignores earlier messages and their models', t => {
  const files = fixture(t);
  files.claude([spoke('claude-haiku-5-5', '2026-12-06T00:00:01.000Z'), spoke('claude-opus-5-5', '2026-12-06T00:00:02.000Z')]);
  files.codex([turn('gpt-6.2-astra', '2026-12-06T00:00:01.000Z'), turn('gpt-6.2-sol', '2026-12-06T00:00:02.000Z')]);
  const since = '2026-12-06T00:00:02.000Z';
  assert.deepEqual(models(['claude:' + claudeId, codexId], undefined), ['claude-haiku-5-5', 'claude-opus-5-5', 'gpt-6.2-astra', 'gpt-6.2-sol']);
  assert.deepEqual(models(['claude:' + claudeId, codexId], since), ['claude-opus-5-5', 'gpt-6.2-sol']);
  assert.throws(() => models([codexId], '2026-12-06T00:00:03.000Z'), /No readable model in session 0000.* since 2026-12-06T00:00:03.000Z/);
});

test('a registered session whose model cannot be read fails and names the session', t => {
  const files = fixture(t);
  files.claude([{ type: 'user', sessionId: claudeId, message: { content: 'hello' } }, spoke('<synthetic>')]);
  files.codex([{ type: 'event_msg', payload: { type: 'task_started' } }]);
  assert.throws(() => models(['claude:' + claudeId], undefined), new RegExp('No readable model in session claude:' + claudeId));
  assert.throws(() => models([codexId], undefined), new RegExp('No readable model in session ' + codexId));
  files.claude([spoke('gpt-9-mystery')]);
  assert.throws(() => models(['claude:' + claudeId], undefined), /Unverified model identity: gpt-9-mystery in session claude:/);
  files.codex([turn('gpt-6.2-sol'), { type: 'event_msg', payload: { type: 'model_rerouted' } }]);
  assert.throws(() => models([codexId], undefined), /Rerouted model identity/);
  files.codex([turn('gpt-6.2-sol')], '00000000-0000-0000-0000-0000000000ff');
  assert.throws(() => models([codexId], undefined), /Session identity mismatch/);
  assert.throws(() => models(['claude:00000000-0000-0000-0000-0000000000aa'], undefined), /Local Claude session missing/);
  assert.throws(() => models(['not-a-session'], undefined), /Invalid session ID/);
});

test('since keeps the Codex model that a turn chose before it', t => {
  const files = fixture(t);
  const at = second => '2026-12-06T00:00:0' + second + '.000Z';
  const work = second => ({ type: 'response_item', timestamp: at(second), payload: { type: 'function_call' } });
  const since = at(5);
  // turn_context is written once at the start of a turn; the later rows of that turn rely on it.
  files.codex([turn('gpt-6.2-astra', at(1)), work(2), turn('gpt-6.2-terra', at(3)), work(4), work(6), work(7)]);
  assert.deepEqual(models([codexId], since), ['gpt-6.2-terra']);
  assert.deepEqual(models([codexId], undefined), ['gpt-6.2-astra', 'gpt-6.2-terra']);
  // A later turn on another model counts as well.
  files.codex([turn('gpt-6.2-terra', at(3)), work(4), work(6), turn('gpt-6.2-sol', at(7)), work(8)]);
  assert.deepEqual(models([codexId], since), ['gpt-6.2-sol', 'gpt-6.2-terra']);
  // A turn that ended before `since` does not count.
  files.codex([turn('gpt-6.2-astra', at(1)), work(2), turn('gpt-6.2-sol', at(5)), work(6)]);
  assert.deepEqual(models([codexId], since), ['gpt-6.2-sol']);
  assert.throws(() => models([codexId], at(9)), /No readable model in session/);
});

test('reads the models of Claude subagent transcripts with the same bounds and failures', t => {
  const files = fixture(t);
  const since = '2026-12-06T00:00:05.000Z';
  files.claude([spoke('claude-opus-5-5', '2026-12-06T00:00:06.000Z')]);
  files.subagent([spoke('claude-sonnet-5-5', '2026-12-06T00:00:01.000Z'), spoke('claude-haiku-5-5', '2026-12-06T00:00:07.000Z'),
    spoke('<synthetic>', '2026-12-06T00:00:08.000Z'), spoke('claude-fable-5-2', '2026-12-06T00:00:09.000Z', 'other')]);
  files.subagent([spoke('claude-sonnet-5-5', '2026-12-06T00:00:06.000Z')], 'agent-a2');
  assert.deepEqual(models(['claude:' + claudeId], undefined), ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(models(['claude:' + claudeId], since), ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(models(['claude:' + claudeId], '2026-12-06T00:00:07.000Z'), ['claude-haiku-5-5']);
  // A subagent on an unverified model fails the same way as the main session.
  files.subagent([spoke('gpt-9-mystery', '2026-12-06T00:00:06.000Z')], 'agent-a3');
  assert.throws(() => models(['claude:' + claudeId], since), /Unverified model identity: gpt-9-mystery in session claude:/);
  // Subagent models count even when the main transcript has no model of its own in the window.
  files.claude([{ type: 'user', sessionId: claudeId, timestamp: '2026-12-06T00:00:06.000Z', message: { content: 'hi' } }]);
  files.subagent([spoke('claude-sonnet-5-5', '2026-12-06T00:00:06.000Z')], 'agent-a3');
  assert.deepEqual(models(['claude:' + claudeId], since), ['claude-haiku-5-5', 'claude-sonnet-5-5']);
});

test('finds nested subagent transcripts and a session stored under two project directories', t => {
  const files = fixture(t);
  files.claude([spoke('claude-opus-5-5')]);
  // Workflow runs nest their agents deeper than <session-id>/subagents/.
  const nested = join(process.env.CLAUDE_CONFIG_DIR, 'projects/fixture', claudeId, 'subagents/workflows/run-1');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, 'agent-w1.jsonl'), JSON.stringify(spoke('claude-haiku-5-5')));
  // The same session ID under another project directory is read too, not just the first match.
  const other = join(process.env.CLAUDE_CONFIG_DIR, 'projects/other');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, claudeId + '.jsonl'), JSON.stringify(spoke('claude-sonnet-5-5')));
  assert.deepEqual(models(['claude:' + claudeId], undefined), ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
  // A live session's half-written line names the file instead of a raw JSON error.
  writeFileSync(join(nested, 'agent-w2.jsonl'), '{"type":');
  assert.throws(() => models(['claude:' + claudeId], undefined), /Unreadable transcript line in .*agent-w2\.jsonl/);
});
