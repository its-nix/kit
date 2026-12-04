import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

import { git, identity, transcript } from './provenance.mjs';

function passing(report) {
  const verdicts = [...report.matchAll(/^\s*\**Ready to merge[?:]?\**\s*:?[ \t]*(Yes|No|With fixes)\**[. \t]*$/gim)];
  if (verdicts.length !== 1 || verdicts[0][1].toLowerCase() !== 'yes')
    throw Object.assign(new Error('Review requires attention:\n' + report), { rejected: verdicts.length === 1 });
}

export function assessment(events, builders) {
  if (!builders.length) throw new Error('Missing builder provenance');
  const result = events.at(-1);
  if (result?.type !== 'result' || result.subtype !== 'success' || result.is_error !== false)
    throw new Error('Reviewer did not complete');
  const messages = events.filter(event => event.type === 'assistant').map(event => event.message);
  const models = new Set(messages.map(message => identity(message.model)));
  const actual = messages.at(-1)?.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  if (models.size !== 1 || builders.map(identity).some(model => models.has(model)) || !actual || result.result !== actual)
    throw new Error('Missing, conflicting or ineligible reviewer identity or response');
  passing(actual);
  return { model: [...models][0], report: actual };
}

export function confirmedCodexModel(stderr, session, candidate) {
  const lines = stderr.split('\n').filter(line => line.includes('thread_id=' + session) && line.includes('server reported model '));
  return lines.length > 0 && lines.every(line => line.endsWith('server reported model ' + candidate + ' (matches requested model)'));
}

export function upstreamTemplate() {
  return readFileSync(join(homedir(), '.agents/skills/requesting-code-review/code-reviewer.md'), 'utf8');
}

function snapshot(head, cwd) {
  if (!head) return;
  const archive = git(['archive', '--format=tar', head], { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', cwd], { input: archive });
  // Review tools can read repository data. Drop links before allowing any file reads.
  const dirs = [cwd];
  while (dirs.length) {
    const directory = dirs.pop();
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isSymbolicLink()) unlinkSync(path);
      else if (item.isDirectory()) dirs.push(path);
    }
  }
}

export async function review(prompt, builders, head) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-review-')));
  try {
    const env = Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const options = { cwd, input: prompt, encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024, env };
    const preferCodex = builders.some(model => identity(model).startsWith('claude-'));
    function askClaude() {
      const checkout = mkdtempSync(join(cwd, 'snapshot-'));
      snapshot(head, checkout);
      const families = ['sonnet', 'opus', 'haiku'].filter(family => !builders.some(model => identity(model).startsWith('claude-' + family + '-')));
      if (!families.length) return null;
      const args = ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--tools', head ? 'Read,Glob,Grep' : '', '--permission-mode', 'dontAsk', '--no-session-persistence',
        '--model', families[0], '--verbose', '--output-format', 'stream-json'];
      if (head) args.push('--allowedTools', 'Read,Glob,Grep');
      if (families.length > 1) args.push('--fallback-model', families.slice(1).join(','));
      const run = spawnSync('claude', args, { ...options, cwd: checkout });
      if (run.status === 0) return assessment(run.stdout.trim().split('\n').map(line => JSON.parse(line)), builders);
      const last = run.stdout?.trim().split('\n').at(-1);
      const reason = last && JSON.parse(last);
      if (run.error?.code === 'ENOENT' || (reason?.is_error && /not logged in|rate limit|usage limit/i.test(reason.result)))
        return null;
      throw new Error('Claude review failed to complete');
    }
    if (!preferCodex) {
      const result = askClaude();
      if (result) return result;
    }
    function unavailable() {
      const alternate = preferCodex && askClaude();
      if (!alternate) throw new Error('No eligible verified reviewer available on this host');
      return alternate;
    }
    const query = spawnSync('codex', ['debug', 'models', '--bundled'], { cwd: tmpdir(), env, encoding: 'utf8' });
    if (query.status !== 0) return unavailable();
    const catalog = JSON.parse(query.stdout);
    const candidate = catalog.models.map(item => item.slug).find(slug => /^gpt-\d+(?:\.\d+)?-(astra|sol|terra|luna)$/.test(slug) && !builders.map(identity).includes(slug));
    if (!candidate) return unavailable();
    const disabled = ['shell_tool', 'unified_exec', 'apps', 'hooks', 'plugins', 'multi_agent', 'multi_agent_v2', 'browser_use', 'computer_use', 'image_generation', 'view_image'];
    // Keep the CLI outside the snapshot so repo-owned Codex settings cannot load.
    const codexCwd = realpathSync(mkdtempSync(join(cwd, '.review-')));
    const run = spawnSync('codex', ['exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      '--sandbox', 'read-only', ...disabled.flatMap(name => ['--disable', name]), '-c', 'web_search="disabled"',
      '-c', 'project_doc_max_bytes=0', '--model', candidate, '--json', '-'], { ...options, cwd: codexCwd, env: { ...env, RUST_LOG: 'codex_core=info' } });
    if (run.status !== 0) return unavailable();
    const events = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    const session = events[0]?.thread_id;
    // turn_context is a requested model. Require the independent server-model
    // acknowledgement from the local harness for same-provider comparisons.
    if (builders.map(identity).some(model => model.startsWith('gpt-')) &&
        !confirmedCodexModel(run.stderr, session, candidate))
      return unavailable();
    const records = transcript(session);
    const meta = records[0]?.payload;
    const models = records.filter(row => row.type === 'turn_context').map(row => identity(row.payload.model));
    if (meta?.id !== session || meta.model_provider !== 'openai' || meta.cwd !== codexCwd ||
        !models.length || models.some(model => model !== candidate) || records.some(row => /rerout/i.test(row.payload?.type)) ||
        events.at(-1)?.type !== 'turn.completed' ||
        events.some(row => row.item && !['agent_message', 'reasoning'].includes(row.item.type)))
      throw new Error('Incomplete or unverified Codex reviewer session');
    const report = events.filter(row => row.item?.type === 'agent_message').at(-1)?.item.text;
    if (!report) throw new Error('Codex returned no assessment');
    passing(report);
    return { model: candidate, report };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
