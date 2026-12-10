import assert from 'node:assert/strict';
import test from 'node:test';
import { assessment, openCodeAssessment, review } from '../skills/pre-push-review/reviewer.mjs';

const response = (model, text, result = text) => [
  { type: 'assistant', message: { model, content: [{ type: 'text', text }] } },
  { type: 'result', subtype: 'success', is_error: false, result }
];
const good = '### Assessment\n**Ready to merge:** Yes\n\n**Reasoning:** Tests cover the behavior.';
test('accepts the upstream verdict from a different underlying model', () => {
  assert.equal(assessment(response('claude-sonnet-5-5', good), ['gpt-6.2-astra']).model, 'claude-sonnet-5-5');
});
test('requires an unambiguous passing upstream verdict and a different actual model', () => {
  for (const events of [
    response('claude-sonnet-5-5', good.replace('Yes', 'With fixes')),
    response('claude-sonnet-5-5', good, 'different final output'),
    response('claude-sonnet-5-5', good).slice(0, 1),
    [{ type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [
      { type: 'tool_use', name: 'Bash' }, { type: 'text', text: good }
    ] } }, response('claude-sonnet-5-5', good).at(-1)],
    response('unknown', good),
    response('claude-sonnet-5-5', good + '\nReady to merge? No, unresolved data loss'),
    response('claude-sonnet-5-5', good + '\n**Ready to merge:** No')
  ]) assert.throws(() => assessment(events, ['gpt-6.2-astra']));
  assert.throws(() => assessment(response('claude-sonnet-5-5', good), ['anthropic/claude-sonnet-5-5']));
  assert.throws(() => assessment(response('claude-sonnet-5-5', good), []));
});

test('requires OpenCode to attest the prompt, model, allowed tools and final verdict', () => {
  const prompt = 'Review this exact patch';
  const model = { id: 'deepseek-v4-pro', providerID: 'opencode-go' };
  const evidence = {
    info: { id: 'ses_123', model, outcome: 'succeeded' },
    messages: [
      { type: 'user', text: prompt, files: [] },
      { type: 'assistant', agent: 'nixkit-review', model, finish: 'stop', content: [{ type: 'text', text: good }] },
      { type: 'idle', outcome: 'succeeded' }
    ]
  };
  const builders = ['gpt-6.2-sol'];
  assert.equal(openCodeAssessment(evidence, builders, 'ses_123', prompt).model, 'deepseek-v4-pro');
  assert.throws(() => openCodeAssessment(evidence, ['deepseek-v4-pro'], 'ses_123', prompt), /ineligible/);
  assert.throws(() => openCodeAssessment(evidence, builders, 'ses_other', prompt), /did not complete/);
  assert.throws(() => openCodeAssessment(evidence, builders, 'ses_123', 'different patch'), /prompt/);
  for (const change of [
    output => { output.messages[1].model.providerID = 'local'; },
    output => { output.messages[1].agent = 'build'; },
    output => { output.messages[1].content.push({ type: 'tool', name: 'shell' }); },
    output => { output.messages[1].finish = 'length'; },
    output => { output.messages.at(-1).outcome = 'failed'; }
  ]) {
    const changed = structuredClone(evidence);
    // The session summary and assistant identities are independently validated.
    changed.messages[1].model = { ...model };
    change(changed);
    assert.throws(() => openCodeAssessment(changed, builders, 'ses_123', prompt));
  }
  const rejection = structuredClone(evidence);
  rejection.messages[1].content[0].text = good.replace('Yes', 'With fixes');
  assert.throws(() => openCodeAssessment(rejection, builders, 'ses_123', prompt), { rejected: true });
});

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

test('Git push enforces native evidence, rejection, cache invalidation and existing hooks', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-push-test-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const src = join(home, 'src');
  const remote = join(home, 'remote.git');
  const gate = fileURLToPath(new URL('../skills/pre-push-review/gate.mjs', import.meta.url));
  for (const path of ['src', 'bin', '.agents/skills/requesting-code-review', '.codex/sessions'])
    mkdirSync(join(home, path), { recursive: true });
  const env = { ...process.env, HOME: home, PATH: join(home, 'bin') + ':' + process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', TEST_PARENT_SECRET: 'must-not-reach-reviewer' };
  delete env.CODEX_HOME;
  delete env.CLAUDE_CONFIG_DIR;
  const run = (binary, args, cwd = src) => execFileSync(binary, args, { cwd, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const git = (...args) => run('git', args);
  const cmd = (...args) => run(process.execPath, [gate, ...args]);
  const file = (path, content, mode) => writeFileSync(join(home, path), content, { mode });
  file('.agents/skills/requesting-code-review/code-reviewer.md', 'Review [DESCRIPTION] [BASE_SHA]..[HEAD_SHA] against [PLAN_OR_REQUIREMENTS]');
  file('bin/claude', `#!/bin/sh
cat >/dev/null
printf '%s\n' "$@" > "$HOME/flags"
test -z "$TEST_PARENT_SECRET" && test -f one && test ! -d .git || exit 8
echo call >> "$HOME/calls"
cat "$HOME/response"
`, 0o755);
  const verdict = (answer, model = 'claude-sonnet-5-5') => {
    const text = '**Ready to merge?** ' + answer;
    file('response', response(model, text).map(row => JSON.stringify(row)).join('\n'));
  };
  git('init', '-b', 'main');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@localhost');
  // Git pathspec [id] would also match the existing static route i.
  const routes = 'app/(shop)/products';
  mkdirSync(join(src, routes, 'i'), { recursive: true });
  file('src/' + routes + '/i/page.tsx', 'static\n');
  git('add', routes);
  git('commit', '-m', 'base');
  git('init', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', 'origin', 'main');
  git('switch', '-c', 'feature');
  const prior = '#!/bin/sh\ncat >> "$HOME/hook-input"\n';
  file('src/.git/hooks/pre-push', prior, 0o755);
  cmd('install');
  cmd('install');
  const id = '00000000-0000-0000-0000-000000000001';
  const records = [{ type: 'session_meta', payload: { id, model_provider: 'openai' } },
    { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }];
  function add(name) {
    file('src/' + name, name + '\n');
    git('--literal-pathspecs', 'add', '--', name);
    git('commit', '-m', name);
    records.push({ type: 'event_msg', timestamp: new Date().toISOString(),
      payload: { type: 'item_completed', item: { type: 'FileChange', status: 'completed',
        changes: { [join(src, name)]: { type: 'add', content: name + '\n' } } } } });
    file('.codex/sessions/rollout-test-' + id + '.jsonl', records.map(row => JSON.stringify(row)).join('\n'));
  }
  file('requirements', 'Add the requested fixtures.');
  add('one');
  cmd('register', 'origin', 'feature', 'main', join(home, 'requirements'), id);
  verdict('unreadable');
  assert.throws(() => cmd('review', 'origin', 'feature'), /Unreadable independent review verdict/);
  verdict('With fixes');
  assert.throws(() => git('push', 'origin', 'feature'), /Review requires attention/);
  assert.throws(() => git('--git-dir=' + remote, 'rev-parse', '--verify', 'refs/heads/feature'));
  verdict('Yes');
  assert.throws(() => cmd('review', 'origin', 'feature'), /previous independent review/i);
  assert.throws(() => cmd('attest', 'origin', 'feature'), /No passing independent review/);
  add('fix-one');
  assert.throws(() => cmd('attest', 'origin', 'feature'), /No passing independent review/);
  cmd('review', 'origin', 'feature');
  const attested = 'Independent-review: APPROVE by claude-sonnet-5-5 at ' + git('rev-parse', 'HEAD') + ' builders=gpt-6.2-sol';
  assert.equal(cmd('attest', 'origin', 'feature'), attested);
  // Only receipts for the current reviewer template and requirements count, and they must agree.
  const templatePath = '.agents/skills/requesting-code-review/code-reviewer.md';
  const template = readFileSync(join(home, templatePath), 'utf8');
  file(templatePath, template + ' changed');
  assert.throws(() => cmd('attest', 'origin', 'feature'), /No passing independent review/);
  file(templatePath, template);
  file('other-requirements', 'Different requirements.');
  cmd('register', 'origin', 'feature', 'main', join(home, 'other-requirements'), id);
  assert.throws(() => cmd('attest', 'origin', 'feature'), /No passing independent review/);
  cmd('register', 'origin', 'feature', 'main', join(home, 'requirements'), id);
  assert.equal(cmd('attest', 'origin', 'feature'), attested);
  // A review against another base does not attest the retargeted change.
  git('--git-dir=' + remote, 'update-ref', 'refs/heads/retargeted', git('--git-dir=' + remote, 'rev-parse', 'main'));
  cmd('register', 'origin', 'feature', 'retargeted', join(home, 'requirements'), id);
  assert.throws(() => cmd('attest', 'origin', 'feature'), /No passing independent review/);
  cmd('register', 'origin', 'feature', 'main', join(home, 'requirements'), id);
  git('--git-dir=' + remote, 'update-ref', '-d', 'refs/heads/retargeted');
  const stateRoot = join(home, '.local/state/nixkit/pre-push-review');
  const decisions = join(stateRoot, readdirSync(stateRoot)[0], 'decisions');
  const passing = readdirSync(decisions).map(name => JSON.parse(readFileSync(join(decisions, name), 'utf8')))
    .find(receipt => receipt.passed && receipt.identity.includes(git('rev-parse', 'HEAD')));
  const conflicting = join(decisions, 'f'.repeat(64));
  writeFileSync(conflicting, JSON.stringify({ ...passing, reviewer: 'gpt-6.2-astra' }));
  assert.throws(() => cmd('attest', 'origin', 'feature'), /Ambiguous independent reviews/);
  rmSync(conflicting);
  assert.throws(() => cmd('attest', 'origin', 'unregistered'), /Register the requirements/);
  git('push', 'origin', 'feature');
  assert.equal(readFileSync(join(home, 'calls'), 'utf8'), 'call\ncall\ncall\n');
  const flags = readFileSync(join(home, 'flags'), 'utf8').split('\n');
  for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence'])
    assert.ok(flags.includes(flag));
  assert.equal(flags[flags.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.equal(flags[flags.indexOf('--permission-mode') + 1], 'dontAsk');
  const approved = git('rev-parse', 'HEAD');
  mkdirSync(join(src, routes, '[id]'));
  add(routes + '/[id]/page.tsx');
  verdict('No');
  assert.throws(() => git('push', 'origin', 'feature'), /Review requires attention/);
  assert.equal(git('--git-dir=' + remote, 'rev-parse', 'feature'), approved);
  verdict('Yes');
  add('fix-two');
  git('push', 'origin', 'feature');
  const linked = join(home, 'linked');
  git('worktree', 'add', '--detach', linked, 'HEAD');
  git('--git-dir=' + remote, 'update-ref', '-d', 'refs/heads/feature');
  run('git', ['push', 'origin', 'HEAD:refs/heads/feature'], linked);
  assert.equal(git('--git-dir=' + remote, 'rev-parse', 'feature'), git('rev-parse', 'HEAD'));
  const github = 'https://github.com/example/fixture.git';
  git('remote', 'add', 'hosted', github);
  // Keep the push URL canonical while routing Git transport to this fixture.
  file('bin/git', `#!/bin/sh
if test "$2" = ls-remote; then exec "$FIXTURE_GIT" -c "url.$FIXTURE_REMOTE.insteadOf=$FIXTURE_URL" "$@"; fi
exec "$FIXTURE_GIT" "$@"
`, 0o755);
  env.FIXTURE_GIT = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  env.FIXTURE_REMOTE = remote;
  env.FIXTURE_URL = github;
  file('bin/gh', '#!/bin/sh\ncat "$HOME/prs"\n', 0o755);
  cmd('register', 'hosted', 'feature', 'missing-base', join(home, 'requirements'), id);
  file('prs', JSON.stringify([{ baseRefName: 'main', isCrossRepository: false }]));
  cmd('review', 'hosted', 'feature');
  file('prs', JSON.stringify([{ baseRefName: 'retargeted', isCrossRepository: false }]));
  assert.throws(() => cmd('review', 'hosted', 'feature'), /retargeted/);
  file('prs', JSON.stringify(Array(2).fill({ baseRefName: 'main', isCrossRepository: false })));
  assert.throws(() => cmd('review', 'hosted', 'feature'), /Multiple PR bases/);
  rmSync(join(home, 'prs'));
  assert.throws(() => cmd('review', 'hosted', 'feature'), /gh pr list/);
  git('tag', 'fixture-tag');
  assert.throws(() => git('push', 'origin', 'fixture-tag'), /Only branch updates/);
  assert.throws(() => git('push', '--force', 'origin', 'HEAD~2:refs/heads/feature'), /Non-fast-forward/);
  assert.throws(() => git('push', 'origin', 'feature:refs/heads/other', 'feature:refs/heads/third'), /Register the requirements/);
  assert.throws(() => git('--git-dir=' + remote, 'rev-parse', '--verify', 'refs/heads/other'));
  assert.match(readFileSync(join(home, 'hook-input'), 'utf8'), /refs\/heads\/feature/);
  // Reuse the native transcript on the next branch after the original work is in main.
  const previousTip = git('rev-parse', 'HEAD');
  git('--git-dir=' + remote, 'update-ref', 'refs/heads/main', previousTip);
  git('switch', '-c', 'continued');
  const claudeId = '00000000-0000-0000-0000-000000000002';
  cmd('begin', 'origin', 'continued', 'main', join(home, 'requirements'), id, 'claude:' + claudeId);
  mkdirSync(join(home, '.claude/projects/fixture'), { recursive: true });
  const time = new Date().toISOString();
  const nativePath = join(src, 'one');
  const rows = [
    { type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', name: 'Edit', id: 'edit', input: { file_path: nativePath } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit' }] },
      toolUseResult: { filePath: nativePath, originalFile: 'one\n', oldString: 'one', newString: 'new', replaceAll: true, userModified: false } }
  ];
  const claudeFile = '.claude/projects/fixture/' + claudeId + '.jsonl';
  const writeTranscript = () => file(claudeFile, rows.map(row => JSON.stringify({ timestamp: time, ...row, sessionId: claudeId })).join('\n'));
  writeTranscript();
  file('src/one', 'new\n');
  git('add', 'one');
  git('commit', '-m', 'continue');
  verdict('Yes'); // same Claude model must block even when it returns a pass
  assert.throws(() => git('push', 'origin', 'continued'), /ineligible reviewer/);
  verdict('Yes', 'claude-opus-5-5');
  rows[1].toolUseResult.userModified = true;
  writeTranscript();
  assert.throws(() => git('push', 'origin', 'continued'), /evidence does not cover/);
  rows[1].toolUseResult.userModified = false;
  writeTranscript();
  git('push', 'origin', 'continued');
  // Newer Claude Code records omit originalFile; the exact edit replays on the reconstructed content.
  const later = new Date(Date.parse(time) + 1000).toISOString();
  const omitted = (id, oldString, newString, replaceAll = false) => [
    { type: 'assistant', timestamp: later, message: { model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', name: 'Edit', id, input: { file_path: nativePath } }] } },
    { type: 'user', timestamp: later, message: { content: [{ type: 'tool_result', tool_use_id: id }] },
      toolUseResult: { filePath: nativePath, originalFile: null, oldString, newString, replaceAll, userModified: false } }
  ];
  rows.push(...omitted('missing', 'absent', 'newer'));
  writeTranscript();
  file('src/one', 'newer\n');
  git('add', 'one');
  git('commit', '-m', 'omitted original');
  assert.throws(() => git('push', 'origin', 'continued'), /Unattributed Claude pre-edit content/);
  rows.splice(-2, 2, ...omitted('present', 'new', 'newer'));
  writeTranscript();
  git('push', 'origin', 'continued');
  // An ambiguous single replacement fails closed; replaceAll replays every occurrence.
  rows.push(...omitted('ambiguous', 'e', 'a'));
  writeTranscript();
  file('src/one', 'nawer\n');
  git('add', 'one');
  git('commit', '-m', 'ambiguous edit');
  assert.throws(() => git('push', 'origin', 'continued'), /Unattributed Claude pre-edit content/);
  rows.splice(-2, 2, ...omitted('every', 'e', 'a', true));
  writeTranscript();
  file('src/one', 'nawar\n');
  git('add', 'one');
  git('commit', '--amend', '-m', 'replace every occurrence');
  git('push', 'origin', 'continued');
  // A replayable edit cannot vouch for an unobserved change beside it: the replayed tree must equal the head tree.
  rows.push(...omitted('beside', 'nawar', 'final'));
  writeTranscript();
  file('src/one', 'final\nunobserved\n');
  git('add', 'one');
  git('commit', '-m', 'edit beside an unobserved change');
  assert.throws(() => git('push', 'origin', 'continued'), /evidence does not cover/);
  git('switch', 'feature');
  git('--git-dir=' + remote, 'update-ref', 'refs/heads/main', git('rev-list', '--max-parents=0', 'HEAD'));
  file('src/unobserved', 'outside session\n');
  git('add', 'unobserved');
  git('commit', '-m', 'unobserved');
  assert.throws(() => git('push', 'origin', 'feature'), /evidence does not cover/);
  git('push', 'origin', ':refs/heads/feature');
  assert.throws(() => git('--git-dir=' + remote, 'rev-parse', '--verify', 'refs/heads/feature'));
  cmd('uninstall');
  assert.equal(readFileSync(join(src, '.git/hooks/pre-push'), 'utf8'), prior);
});

test('all modeled reviewer families excluded blocks before inference', async () => {
  await assert.rejects(review('unused', [
    'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'deepseek-v4-pro', 'opencode/deepseek-v4.1-flash-free'
  ]), /No eligible/);
});

test('provider outages can fall back to OpenCode Go and then Flash Free, but a rejection cannot', t => {
  const bin = mkdtempSync(join(tmpdir(), 'nixkit-review-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const run = () => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { review } from ${JSON.stringify(new URL('../skills/pre-push-review/reviewer.mjs', import.meta.url).href)};
      console.log((await review('review prompt', ['gpt-6.2-sol'])).model)`
  ], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const model = { id: 'deepseek-v4-pro', providerID: 'opencode-go' };
  const evidence = JSON.stringify({
    info: { id: 'ses_test', outcome: 'succeeded', model },
    messages: [
      { type: 'user', text: 'review prompt', files: [] },
      { type: 'assistant', model, agent: 'nixkit-review', finish: 'stop', content: [{ type: 'text', text: good }] },
      { type: 'idle', outcome: 'succeeded' }
    ]
  });
  const flashEvidence = evidence.replaceAll('deepseek-v4-pro', 'deepseek-v4.1-flash-free').replaceAll('opencode-go', 'opencode');
  writeFileSync(join(bin, 'opencode'), `#!/bin/sh
case "$2:$3" in
  run:--archived)
    test "$(cat)" = 'review prompt' || exit 1
    test "$OPENCODE_CONFIG" = "$XDG_CONFIG_HOME/opencode.json" || exit 1
    case "$*" in
      *opencode-go/deepseek-v4-pro)
        if test -e '${join(bin, 'go-limit')}'; then
          printf '%s\\n' '{"type":"step_start","sessionID":"ses_quota"}' '{"type":"error","sessionID":"ses_quota","error":{"type":"provider.go-limit","status":429}}'
          exit 1
        fi ;;
      *opencode/deepseek-v4.1-flash-free)
        test -e '${join(bin, 'go-limit')}' || exit 3 ;;
      *) exit 3 ;;
    esac
    printf '%s\\n' '{"type":"step_finish","sessionID":"ses_test","part":{"reason":"stop"}}' ;;
  session:export)
    if test -e '${join(bin, 'go-limit')}'; then
      cat <<'JSON'
${flashEvidence}
JSON
    else
      cat <<'JSON'
${evidence}
JSON
    fi
    ;;
  session:delete) exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  const claude = (events, status) => writeFileSync(join(bin, 'claude'), `#!/bin/sh
cat >/dev/null
cat <<'JSON'
${events.map(event => JSON.stringify(event)).join('\n')}
JSON
exit ${status}
`, { mode: 0o755 });
  const quota = "You've hit your 5-hour limit";
  claude([
    { type: 'system', subtype: 'init' },
    { type: 'rate_limit_event' },
    { type: 'assistant', error: 'rate_limit', message: { model: '<synthetic>', content: [{ type: 'text', text: quota }] } },
    { type: 'result', is_error: true, result: quota }
  ], 1);
  assert.equal(run().trim(), 'deepseek-v4-pro');
  writeFileSync(join(bin, 'go-limit'), '');
  assert.equal(run().trim(), 'deepseek-v4.1-flash');
  claude(response('claude-sonnet-5-5', good.replace('Yes', 'No')), 0);
  assert.throws(run, /Review requires attention/);
  claude([{ type: 'result', is_error: true, result: 'Malformed reply' }], 1);
  assert.throws(run, /Claude review failed/);
});

test('register --since bounds the evidence to records at or after that time', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-since-test-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const src = join(home, 'src');
  const gate = fileURLToPath(new URL('../skills/pre-push-review/gate.mjs', import.meta.url));
  for (const path of ['src', 'bin', '.agents/skills/requesting-code-review', '.codex/sessions'])
    mkdirSync(join(home, path), { recursive: true });
  const env = { ...process.env, HOME: home, PATH: join(home, 'bin') + ':' + process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.CODEX_HOME;
  delete env.CLAUDE_CONFIG_DIR;
  const run = (binary, args) => execFileSync(binary, args, { cwd: src, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const git = (...args) => run('git', args);
  const cmd = (...args) => run(process.execPath, [gate, ...args]);
  const file = (path, content, mode) => writeFileSync(join(home, path), content, { mode });
  file('.agents/skills/requesting-code-review/code-reviewer.md', 'Review [DESCRIPTION] [BASE_SHA]..[HEAD_SHA] against [PLAN_OR_REQUIREMENTS]');
  file('bin/claude', '#!/bin/sh\ncat >/dev/null\ncat "$HOME/response"\n', 0o755);
  file('response', response('claude-sonnet-5-5', '**Ready to merge?** Yes').map(row => JSON.stringify(row)).join('\n'));
  file('requirements', 'Add the requested fixture.');
  git('init', '-b', 'main');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@localhost');
  file('src/base', 'base\n');
  git('add', 'base');
  git('commit', '-m', 'base');
  git('init', '--bare', join(home, 'remote.git'));
  git('remote', 'add', 'origin', join(home, 'remote.git'));
  git('push', 'origin', 'main');
  git('switch', '-c', 'feature');
  file('src/one', 'one\n');
  git('add', 'one');
  git('commit', '-m', 'one');
  const id = '00000000-0000-0000-0000-000000000005';
  const change = (timestamp, edit) => ({ type: 'event_msg', timestamp, payload: { type: 'item_completed',
    item: { type: 'FileChange', status: 'completed', changes: { [join(src, 'one')]: edit } } } });
  // An earlier edit of the same path that no longer applies, then the edit that produced the commit.
  file('.codex/sessions/rollout-test-' + id + '.jsonl', [
    { type: 'session_meta', payload: { id, model_provider: 'openai' } },
    { type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    change('2026-12-06T00:00:01.000Z', { type: 'update', unified_diff: '@@ -1 +1 @@\n-gone\n+x\n' }),
    change('2026-12-06T00:00:02.000Z', { type: 'add', content: 'one\n' }),
  ].map(row => JSON.stringify(row)).join('\n'));
  const requirements = join(home, 'requirements');

  const failure = action => {
    try { action(); } catch (error) { return String(error.stderr); }
    assert.fail('expected a refusal');
  };
  cmd('register', 'origin', 'feature', 'main', requirements, id);
  // The stale earlier record no longer applies to the base.
  assert.match(failure(() => cmd('review', 'origin', 'feature')), /git --no-replace-objects --literal-pathspecs apply/);
  for (const bad of [['--since=yesterday'], ['--since=2026-02-31T00:00:00Z'], ['--since=2026-12-05T24:00:00Z'],
    ['--since=2026-12-06T00:00:02.000Z', '--since=2026-12-06T00:00:03.000Z'], ['--since', '2026-12-06T00:00:02.000Z']])
    assert.match(failure(() => cmd('register', 'origin', 'feature', 'main', requirements, id, ...bad)), /--since/);
  // A bound after the producing record leaves no evidence for the commit, so the push still blocks.
  cmd('register', 'origin', 'feature', 'main', requirements, id, '--since=2026-12-06T00:00:03Z');
  assert.match(failure(() => cmd('review', 'origin', 'feature')), /does not cover the outgoing tree/);
  assert.throws(() => cmd('begin', 'origin', 'feature', 'main', requirements, id, '--since=2026-12-06T00:00:02.000Z'), /use register/);

  cmd('register', 'origin', 'feature', 'main', requirements, id, '--since=2026-12-06T00:00:02.000Z');
  const state = join(home, '.local/state/nixkit/pre-push-review');
  const saved = readdirSync(state, { recursive: true }).filter(path => path.includes('requirements/'))
    .map(path => JSON.parse(readFileSync(join(state, path), 'utf8')));
  assert.deepEqual(saved.map(entry => [entry.since, entry.sessions]), [['2026-12-06T00:00:02.000Z', [id]]]);
  cmd('review', 'origin', 'feature');
  // A later register without --since keeps the bound.
  cmd('register', 'origin', 'feature', 'main', requirements, id);
  cmd('review', 'origin', 'feature');
});
