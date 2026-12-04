import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';

import { git, identity } from './provenance.mjs';

function passing(report) {
  const lines = report.split('\n').filter(line => /^[\s>*_#`-]*Ready to merge\b/i.test(line));
  const verdict = lines.length === 1 && /^\s*\**Ready to merge[?:]?\**\s*:?[ \t]*(Yes|No|With fixes)\**[. \t]*$/i.exec(lines[0]);
  if (!verdict) throw new Error('Unreadable independent review verdict:\n' + report);
  if (verdict[1].toLowerCase() !== 'yes')
    throw Object.assign(new Error('Review requires attention:\n' + report), { rejected: true });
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
  // Write exact committed blobs, including files hidden by export-ignore. Stream
  // unusually large blobs directly to disk and batch small files together.
  const files = git(['ls-tree', '-rlz', '--full-tree', head]).split('\0').filter(Boolean)
    .map(line => /^(100644|100755) blob ([a-f0-9]+) +([0-9]+)\t([\s\S]+)$/.exec(line)).filter(Boolean);
  let batch = [];
  let bytes = 0;
  function flush() {
    if (!batch.length) return;
    const data = git(['cat-file', '--batch'], { input: batch.map(item => item.oid).join('\n') + '\n', encoding: null });
    let offset = 0;
    for (const { oid, size, file } of batch) {
      const end = data.indexOf(10, offset);
      if (data.subarray(offset, end).toString() !== oid + ' blob ' + size) throw new Error('Incomplete Git snapshot');
      writeFileSync(file, data.subarray(end + 1, end + 1 + size), { flag: 'wx', mode: 0o400 });
      offset = end + size + 2;
    }
    batch = [];
    bytes = 0;
  }
  for (const [, , oid, length, path] of files) {
    if (path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase())))
      throw new Error('Unsafe path in snapshot');
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    const size = Number(length);
    if (size > 8 * 1024 * 1024) {
      const fd = openSync(file, 'wx', 0o400);
      try { execFileSync('git', ['--no-replace-objects', 'cat-file', 'blob', oid], { stdio: ['ignore', fd, 'pipe'] }); }
      finally { closeSync(fd); }
    } else {
      batch.push({ oid, size, file });
      bytes += size + 100;
      if (bytes > 8 * 1024 * 1024) flush();
    }
  }
  flush();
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
