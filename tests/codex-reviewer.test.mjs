import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAssessment, codexModel, reviewWithCodex } from '../skills/pre-push-review/codex.mjs';

const good = '### Assessment\n**Ready to merge:** Yes\n\n**Reasoning:** Tests cover the behavior.';
const thread = '00000000-0000-0000-0000-000000000009';
const prompt = 'Review this exact patch\n';
const message = (role, text, extra) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ text }], ...extra } });
const session = (report = good, { id = thread, model = 'gpt-6.2-sol', text = prompt } = {}) => [
  { type: 'session_meta', payload: { id, model_provider: 'openai' } },
  message('user', '<environment_context>'),
  { type: 'turn_context', payload: { model, sandbox_policy: { type: 'read-only' }, approval_policy: 'never' } },
  message('user', text),
  message('assistant', 'I will read the files.', { phase: 'commentary' }),
  { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } },
  { type: 'response_item', payload: { type: 'custom_tool_call_output' } },
  message('assistant', report, { phase: 'final_answer' }),
  { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: report } }
];
const expected = { builders: ['claude-opus-5-5'], model: 'gpt-6.2-sol', thread, prompt };

test('Codex offers a model that did not build the change', () => {
  assert.equal(codexModel(['claude-opus-5-5']), 'gpt-6.2-sol');
  assert.equal(codexModel(['openai/gpt-6.2-sol']), 'gpt-6.3-astra');
  assert.equal(codexModel(['gpt-6.2-sol', 'gpt-6.3-astra']), undefined);
});

test('accepts a Codex session that proves the model, sandbox, prompt and verdict', () => {
  assert.deepEqual(codexAssessment(session(), expected), { model: 'gpt-6.2-sol', report: good });
});

test('refuses a Codex session with any mismatched evidence', () => {
  const context = rows => rows.find(row => row.type === 'turn_context').payload;
  const changes = {
    'another session': rows => { rows[0].payload.id = thread.replace('9', '8'); },
    'another provider': rows => { rows[0].payload.model_provider = 'local'; },
    'another model': rows => { context(rows).model = 'gpt-6.3-astra'; },
    'a second turn': rows => { rows.push(structuredClone(rows.find(row => row.type === 'turn_context'))); },
    'a writable sandbox': rows => { context(rows).sandbox_policy.type = 'danger-full-access'; },
    'possible approvals': rows => { context(rows).approval_policy = 'on-request'; },
    'a rerouted model': rows => { rows.push({ type: 'event_msg', payload: { type: 'model_rerouted' } }); },
    'another prompt': rows => { rows[3].payload.content[0].text = prompt.replace('patch', 'batch'); },
    'a delegated review': rows => { rows[5].payload.name = 'spawn_agent'; },
    'an unfinished review': rows => { rows.pop(); },
    'conflicting reports': rows => { rows.at(-1).payload.last_agent_message = good + ' changed'; }
  };
  for (const [name, change] of Object.entries(changes)) {
    const rows = session();
    change(rows);
    assert.throws(() => codexAssessment(rows, expected), /Codex review evidence/, name);
  }
  assert.throws(() => codexAssessment(session(), { ...expected, builders: ['gpt-6.2-sol'] }), /Codex review evidence/);
});

test('a Codex review that asks for fixes is a rejection', () => {
  assert.throws(() => codexAssessment(session(good.replace('Yes', 'With fixes')), expected), { rejected: true });
});

// Runs the real adapter against a fake `codex` that records how it was started and then runs `body`.
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-codex-test-')));
  const previous = process.env.CODEX_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous;
    rmSync(root, { recursive: true, force: true });
  });
  for (const dir of ['bin', 'real/skills/personal', 'tree']) mkdirSync(join(root, dir), { recursive: true });
  const auth = join(root, 'real/auth.json');
  writeFileSync(auth, 'original login', { mode: 0o600 });
  writeFileSync(join(root, 'real/AGENTS.md'), 'personal instructions');
  process.env.CODEX_HOME = join(root, 'real');
  const seen = name => readFileSync(join(root, name), 'utf8');
  const json = (...rows) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const fake = ({ rows = session(), events = [{ type: 'turn.completed' }], body = '', status = 0, files = 1 } = {}) => {
    writeFileSync(join(root, 'rows'), json(...rows));
    writeFileSync(join(root, 'events'), json({ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }, ...events));
    writeFileSync(join(root, 'bin/codex'), `#!/bin/sh
cat > '${root}/input'
printf '%s\\n' "$@" > '${root}/args'
printf '%s\\n' "$HOME" "$CODEX_HOME" > '${root}/homes'
ls -A "$HOME" "$CODEX_HOME" > '${root}/listing'
pwd > '${root}/cwd'
mkdir -p "$CODEX_HOME/sessions/2026/12/15"
cp '${root}/rows' "$CODEX_HOME/sessions/2026/12/15/rollout-a-${thread}.jsonl"
test ${files} = 1 || cp '${root}/rows' "$CODEX_HOME/sessions/2026/12/15/rollout-b-${thread.replace('9', '8')}.jsonl"
${body}
cat '${root}/events'
exit ${status}
`, { mode: 0o755 });
  };
  const run = (path = join(root, 'bin') + ':' + process.env.PATH) => reviewWithCodex(['claude-opus-5-5'],
    { cwd: join(root, 'tree'), input: prompt, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, env: { HOME: root, PATH: path } });
  return { root, auth, seen, fake, run };
}
const failure = text => ({ type: 'turn.failed', error: { message: text } });
const limit = "You've hit your usage limit.";

test('runs Codex read-only in a private home that holds only the login', t => {
  const { root, auth, seen, fake, run } = fixture(t);
  fake();
  assert.deepEqual(run(), { model: 'gpt-6.2-sol', report: good });
  assert.equal(seen('input'), prompt);
  assert.equal(seen('cwd').trim(), join(root, 'tree'));
  const args = seen('args').trim().split('\n');
  for (const flag of ['exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', 'approval_policy="never"',
    'project_doc_max_bytes=0', 'web_search="disabled"', 'model_reasoning_effort="high"', '-']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(args[args.indexOf('--model') + 1], 'gpt-6.2-sol');
  const disabled = args.filter((_, i) => args[i - 1] === '--disable');
  assert.deepEqual(disabled, ['apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2', 'memories', 'browser_use', 'computer_use',
    'image_generation', 'in_app_browser']);
  const homes = seen('homes').trim().split('\n');
  for (const home of homes) {
    assert.ok(!home.startsWith(root) && !existsSync(home), home);
  }
  assert.deepEqual(seen('listing').split('\n').filter(line => line && !line.endsWith(':')), ['auth.json']);
  assert.equal(readFileSync(auth, 'utf8'), 'original login');
});

test('reports Codex as unavailable without a binary, a login file or quota', t => {
  const { root, auth, fake, run } = fixture(t);
  assert.equal(run(join(root, 'empty')), undefined);
  for (const text of [limit, 'Your access token could not be refreshed. Please log out and sign in again.']) {
    fake({ events: [failure(text)], status: 1 });
    assert.equal(run(), undefined, text);
  }
  rmSync(join(root, 'args'));
  rmSync(auth);
  assert.equal(run(), undefined);
  assert.ok(!existsSync(join(root, 'args')), 'a missing login starts no process');
});

test('a Codex failure that is not plain unavailability blocks', t => {
  const { fake, run } = fixture(t);
  for (const options of [
    { events: [{ type: 'item.completed', item: { type: 'agent_message', text: 'Reading.' } }, failure(limit)], status: 1 },
    { events: [{ type: 'item.started', item: { type: 'command_execution' } }, failure(limit)], status: 1 },
    { events: [failure('stream disconnected')], status: 1 },
    { status: 1 },
    { events: [] }
  ]) {
    fake(options);
    assert.throws(run, /Codex review failed to complete/);
  }
  fake({ files: 2 });
  assert.throws(run, /Codex review evidence/);
});

test('keeps a login that Codex renewed during the review', t => {
  const { root, auth, fake, run } = fixture(t);
  const renew = 'rm "$CODEX_HOME/auth.json"; printf "renewed login" > "$CODEX_HOME/auth.json"';
  fake({ body: renew });
  run();
  assert.equal(readFileSync(auth, 'utf8'), 'renewed login');
  assert.equal(statSync(auth).mode & 0o777, 0o600);
  // The real login may itself be a link, and a failed review must not lose a renewal either.
  const target = join(root, 'elsewhere.json');
  writeFileSync(target, 'original login', { mode: 0o600 });
  rmSync(auth);
  symlinkSync(target, auth);
  fake({ body: renew, events: [failure('stream disconnected')], status: 1 });
  assert.throws(run, /failed to complete/);
  assert.ok(lstatSync(auth).isSymbolicLink());
  assert.equal(readFileSync(target, 'utf8'), 'renewed login');
});
