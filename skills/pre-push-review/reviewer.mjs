import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

export function identity(model) {
  // Only accept concrete model IDs whose provider and alias rules we understand.
  const id = String(model).replace(/^(?:anthropic|openai)\//, '').replace(/-\d{8}$/, '');
  if (!/^(?:claude-(?:opus|sonnet|haiku)-\d+(?:-\d+)*|gpt-\d+(?:\.\d+)?-(?:astra|sol|terra|luna))$/.test(id))
    throw new Error('Unverified model identity: ' + model);
  return id;
}

function passing(report) {
  const verdicts = [...report.matchAll(/^\s*\**Ready to merge[?:]?\**\s*:?[ \t]*(Yes|No|With fixes)\**[. \t]*$/gim)];
  if (verdicts.length !== 1 || verdicts[0][1].toLowerCase() !== 'yes')
    throw new Error('Review requires attention:\n' + report);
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

export function upstreamTemplate() {
  return readFileSync(join(homedir(), '.agents/skills/requesting-code-review/code-reviewer.md'), 'utf8');
}

export async function review(prompt, builders) {
  const cwd = mkdtempSync(join(tmpdir(), 'nixkit-review-'));
  try {
    const env = Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'CLAUDE_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const options = { cwd, input: prompt, encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024, env };
    const preferCodex = builders.every(model => identity(model).startsWith('claude-'));
    const claude = preferCodex ? null : spawnSync('claude', ['-p', '--safe-mode', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--permission-mode', 'dontAsk',
      '--no-session-persistence', '--model', 'sonnet', '--fallback-model', 'opus',
      '--verbose', '--output-format', 'stream-json'], options);
    if (claude?.status === 0)
      return assessment(claude.stdout.trim().split('\n').map(line => JSON.parse(line)), builders);
    // Only fall back for a positively identified availability failure. A failed review
    // must go back to the implementer, even if a second provider could approve it.
    const last = claude?.stdout?.trim().split('\n').at(-1);
    const reason = last && JSON.parse(last);
    if (claude && claude.error?.code !== 'ENOENT' && !(reason?.is_error && /not logged in|rate limit|usage limit/i.test(reason.result)))
      throw new Error('Claude review failed to complete');
    const { transcript } = await import('./provenance.mjs');
    const catalog = JSON.parse(execFileSync('codex', ['debug', 'models', '--bundled'], { cwd, env, encoding: 'utf8' }));
    const candidate = catalog.models.map(item => item.slug).find(slug => /^gpt-\d+(?:\.\d+)?-(astra|sol|terra|luna)$/.test(slug) && !builders.map(identity).includes(slug));
    if (!candidate) throw new Error('No eligible subscribed reviewer model');
    const disabled = ['shell_tool', 'unified_exec', 'apps', 'hooks', 'plugins', 'multi_agent', 'multi_agent_v2', 'browser_use', 'computer_use', 'image_generation', 'view_image'];
    const output = execFileSync('codex', ['exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      '--sandbox', 'read-only', ...disabled.flatMap(name => ['--disable', name]), '-c', 'web_search="disabled"',
      '-c', 'project_doc_max_bytes=0', '--model', candidate, '--json', '-'], options);
    const events = output.trim().split('\n').map(line => JSON.parse(line));
    const session = events[0]?.thread_id;
    const records = transcript(session);
    const meta = records[0]?.payload;
    const models = records.filter(row => row.type === 'turn_context').map(row => identity(row.payload.model));
    if (meta?.id !== session || meta.model_provider !== 'openai' || meta.cwd !== cwd ||
        !models.length || models.some(model => model !== candidate) || records.some(row => /rerout/i.test(row.payload?.type)) ||
        events.at(-1)?.type !== 'turn.completed' ||
        events.some(row => row.item && row.item.type !== 'agent_message'))
      throw new Error('Incomplete or unverified Codex reviewer session');
    const report = events.filter(row => row.item?.type === 'agent_message').at(-1)?.item.text;
    if (!report) throw new Error('Codex returned no assessment');
    passing(report);
    return { model: candidate, report };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
