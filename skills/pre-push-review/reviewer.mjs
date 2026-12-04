import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';

import { git, identity } from './provenance.mjs';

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

export function upstreamTemplate() {
  return readFileSync(join(homedir(), '.agents/skills/requesting-code-review/code-reviewer.md'), 'utf8');
}

function snapshot(head, cwd) {
  if (!head) return;
  const files = git(['ls-tree', '-r', '-z', '--full-tree', head]).split('\0').filter(Boolean)
    .map(line => /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(line)).filter(Boolean);
  if (!files.length) return;
  const blobs = git(['cat-file', '--batch'], { input: files.map(file => file[2]).join('\n') + '\n',
    encoding: null, maxBuffer: 128 * 1024 * 1024 });
  let offset = 0;
  for (const [, , oid, path] of files) {
    if (path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase())))
      throw new Error('Unsafe path in snapshot');
    const end = blobs.indexOf(10, offset);
    const [id, type, size] = blobs.subarray(offset, end).toString().split(' ');
    if (id !== oid || type !== 'blob' || !/^\d+$/.test(size)) throw new Error('Incomplete Git snapshot');
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    offset = end + 1;
    writeFileSync(file, blobs.subarray(offset, offset + Number(size)), { flag: 'wx', mode: 0o400 });
    offset += Number(size) + 1;
  }
}

export async function review(prompt, builders, head) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nixkit-review-')));
  try {
    const env = Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'CLAUDE_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const options = { cwd, input: prompt, encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024, env };
    const checkout = mkdtempSync(join(cwd, 'snapshot-'));
    snapshot(head, checkout);
    const families = ['sonnet', 'opus', 'haiku'].filter(family => !builders.some(model => identity(model).startsWith('claude-' + family + '-')));
    if (!families.length) throw new Error('No eligible verified reviewer model');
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
      throw new Error('No eligible verified reviewer available on this host');
    throw new Error('Claude review failed to complete');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
