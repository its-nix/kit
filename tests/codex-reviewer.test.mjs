import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAssessment, codexModel, reviewWithCodex } from '../skills/pre-push-review/codex.mjs';

const good = '### Assessment\n**Ready to merge:** Yes\n\n**Reasoning:** Tests cover the behavior.';
const thread = '00000000-0000-0000-0000-000000000009';
const prompt = 'Review this exact patch\n';
const message = (role, text, extra) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ text }], ...extra } });
const turn = 'turn-1';
const session = (report = good, login = '/login/auth.json') => [
  { type: 'session_meta', payload: { id: thread, model_provider: 'openai' } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: turn } },
  message('user', '<environment_context>'),
  { type: 'turn_context', payload: { turn_id: turn, model: 'gpt-6.2-sol', approval_policy: 'never',
    sandbox_policy: { type: 'read-only' }, active_permission_profile: { id: 'nixkit-review' },
    permission_profile: { network: 'restricted', file_system: { type: 'restricted', entries: [{ path: { type: 'path', path: '/snapshot' }, access: 'read' },
      { path: { type: 'path', path: login }, access: 'deny' }] } } } },
  message('user', prompt),
  message('assistant', 'I will read the files.', { phase: 'commentary' }),
  { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } },
  { type: 'response_item', payload: { type: 'custom_tool_call_output' } },
  message('assistant', report, { phase: 'final_answer' }),
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: turn, last_agent_message: report } }
];
const expected = { builders: ['claude-opus-5-5'], model: 'gpt-6.2-sol', thread, prompt, printed: good, login: '/login/auth.json' };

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
    'the default permissions': rows => { delete context(rows).active_permission_profile; },
    'a writable path': rows => { context(rows).permission_profile.file_system.entries.push({ path: '/', access: 'write' }); },
    'a readable login': rows => { context(rows).permission_profile.file_system.entries.pop(); },
    'network access': rows => { context(rows).permission_profile.network = 'enabled'; },
    'unrestricted files': rows => { context(rows).permission_profile.file_system = { type: 'unrestricted' }; },
    'an aborted turn': rows => { rows.splice(5, 0, { type: 'event_msg', payload: { type: 'turn_aborted', turn_id: turn } }); },
    'a completion from another turn': rows => { rows.at(-1).payload.turn_id = 'turn-2'; },
    'a report written before the prompt': rows => { rows.splice(4, 0, ...rows.splice(8, 1)); },
    'possible approvals': rows => { context(rows).approval_policy = 'on-request'; },
    'a rerouted model': rows => { rows.push({ type: 'event_msg', payload: { type: 'model_rerouted' } }); },
    'another prompt': rows => { rows[4].payload.content[0].text = prompt.replace('patch', 'batch'); },
    'a delegated review': rows => { rows[6].payload.name = 'spawn_agent'; },
    'an unfinished review': rows => { rows.pop(); },
    'conflicting reports': rows => { rows.at(-1).payload.last_agent_message = good + ' changed'; }
  };
  for (const [name, change] of Object.entries(changes)) {
    const rows = session();
    change(rows);
    assert.throws(() => codexAssessment(rows, expected), /Codex review evidence/, name);
  }
  for (const change of [{ builders: ['gpt-6.2-sol'] }, { builders: [] }, { printed: good.replace('Yes', 'No') }])
    assert.throws(() => codexAssessment(session(), { ...expected, ...change }), /Codex review evidence/);
});

test('a Codex review that asks for fixes is a rejection', () => {
  assert.throws(() => codexAssessment(session(good.replace('Yes', 'With fixes')), { ...expected, printed: good.replace('Yes', 'With fixes') }), { rejected: true });
});

const said = text => ({ type: 'item.completed', item: { type: 'agent_message', text } });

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
  const fake = ({ rows = session(good, auth), events = [said(good), { type: 'turn.completed' }], body = '', status = 0, files = 1 } = {}) => {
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
  // `--sandbox` would switch off the permission profile, which is what hides the login and the rest of the disk.
  assert.ok(!args.includes('--sandbox'));
  assert.ok(args.includes('default_permissions="nixkit-review"'));
  assert.ok(args.includes(`permissions.nixkit-review.filesystem={":minimal"="read",":workspace_roots"={"."="read"},${JSON.stringify(auth)}="deny"}`));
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
    fake({ rows: session().slice(0, 5), events: [failure(text)], status: 1 });
    assert.equal(run(), undefined, text);
  }
  rmSync(join(root, 'args'));
  rmSync(auth);
  assert.equal(run(), undefined);
  assert.ok(!existsSync(join(root, 'args')), 'a missing login starts no process');
});

test('a Codex failure that is not plain unavailability blocks', t => {
  const { auth, fake, run } = fixture(t);
  for (const options of [
    { events: [{ type: 'item.completed', item: { type: 'agent_message', text: 'Reading.' } }, failure(limit)], status: 1 },
    { events: [{ type: 'item.started', item: { type: 'command_execution' } }, failure(limit)], status: 1 },
    { events: [failure('stream disconnected')], status: 1 },
    { status: 1 },
    { events: [] },
    // Codex saved progress that it never printed.
    { rows: [...session(good, auth).slice(0, 5), { type: 'response_item', payload: { type: 'reasoning', summary: [] } }], events: [failure(limit)], status: 1 }
  ]) {
    fake(options);
    assert.throws(run, /Codex review failed to complete/);
  }
  fake({ events: [{ type: 'item.completed', item: { type: 'error', message: 'model rerouted: gpt-6.2-sol -> gpt-6.3-astra (HighRisk)' } }, said(good), { type: 'turn.completed' }] });
  assert.throws(run, /Codex review evidence: the model was rerouted/);
  fake({ rows: session().slice(0, 5), events: [{ type: 'item.completed', item: { type: 'error', message: 'model rerouted: a -> b' } }, failure(limit)], status: 1 });
  assert.throws(run, /Codex review evidence: the model was rerouted/);
  fake({ files: 2 });
  assert.throws(run, /Codex review evidence/);
});

test('leaves the login to Codex, which renews it through the link', t => {
  const { auth, fake, run } = fixture(t);
  fake({ body: 'printf "renewed by Codex" > "$CODEX_HOME/auth.json"' });
  run();
  assert.equal(readFileSync(auth, 'utf8'), 'renewed by Codex');
  // A file left in place of the link is not trusted: it could be partial, or older than another session's login.
  fake({ body: 'rm "$CODEX_HOME/auth.json"; printf partial > "$CODEX_HOME/auth.json"' });
  run();
  assert.equal(readFileSync(auth, 'utf8'), 'renewed by Codex');
});
