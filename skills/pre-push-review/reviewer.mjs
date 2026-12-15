import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { codexModel, reviewWithCodex } from './codex.mjs';
import { git, identity } from './provenance.mjs';
import { passing } from './verdict.mjs';

export function assessment(events, builders) {
  if (!builders.length) throw new Error('Missing builder provenance');
  const result = events.at(-1);
  if (result?.type !== 'result' || result.subtype !== 'success' || result.is_error !== false)
    throw new Error('Reviewer did not complete');
  const messages = events.filter(event => event.type === 'assistant').map(event => event.message);
  if (messages.some(message => message.content.some(block =>
    block.type === 'tool_use' && !['Read', 'Glob', 'Grep'].includes(block.name))))
    throw new Error('Reviewer used an ineligible tool');
  const models = new Set(messages.map(message => identity(message.model)));
  const actual = messages.at(-1)?.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  if (models.size !== 1 || builders.map(identity).some(model => models.has(model)) || !actual || result.result !== actual)
    throw new Error('Missing, conflicting or ineligible reviewer identity or response');
  passing(actual);
  return { model: [...models][0], report: actual };
}

const openCodeAgent = 'nixkit-review';
const openCodeGo = { providerID: 'opencode-go', id: 'deepseek-v4-pro' };
const openCodeFree = { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' };
const openCodeReadTools = ['read', 'glob', 'grep'];

export function openCodeAssessment({ info, messages }, builders, session, prompt, expected = openCodeGo) {
  const idle = messages?.at(-1);
  if (info?.id !== session || info.outcome !== 'succeeded' || idle?.type !== 'idle' || idle.outcome !== 'succeeded')
    throw new Error('OpenCode reviewer did not complete');
  const [user, ...responses] = messages.slice(0, -1);
  if (user?.type !== 'user' || user.text !== prompt || user.files?.length)
    throw new Error('OpenCode reviewer did not receive the exact review prompt');
  const eligible = model => model?.id === expected.id && model.providerID === expected.providerID;
  const reviewer = identity(expected.id);
  if (!builders.length || builders.map(identity).includes(reviewer) || !eligible(info.model)
    || !responses.length || responses.some(response => response.type !== 'assistant'
      || response.agent !== openCodeAgent || !eligible(response.model)))
    throw new Error('Missing, conflicting or ineligible OpenCode reviewer identity');
  if (responses.some(response => !Array.isArray(response.content) || response.content.some(part =>
    !['reasoning', 'text'].includes(part.type) && !(part.type === 'tool' && openCodeReadTools.includes(part.name)))))
    throw new Error('OpenCode reviewer used an ineligible tool or response type');
  const final = responses.at(-1);
  if (final.finish !== 'stop') throw new Error('OpenCode reviewer did not finish its assessment');
  const report = final.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
  passing(report);
  return { model: reviewer, report };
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

const claudeFamilies = builders => ['sonnet', 'opus', 'haiku']
  .filter(family => !builders.some(model => identity(model).startsWith('claude-' + family + '-')));

// Another vendor first, then another model from a vendor that built the change. OpenCode is the last resort.
export function reviewerOrder(builders) {
  const built = prefix => builders.some(model => identity(model).startsWith(prefix));
  const vendors = [
    { name: 'claude', eligible: claudeFamilies(builders).length > 0, built: built('claude-') },
    { name: 'codex', eligible: Boolean(codexModel(builders)), built: built('gpt-') }
  ].filter(vendor => vendor.eligible).sort((a, b) => a.built - b.built);
  return [...vendors.map(vendor => vendor.name), 'opencode'];
}

function reviewWithClaude(builders, head, options) {
  const families = claudeFamilies(builders);
  const args = ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--tools', head ? 'Read,Glob,Grep' : '', '--permission-mode', 'dontAsk', '--no-session-persistence',
    '--model', families[0], '--verbose', '--output-format', 'stream-json'];
  if (head) args.push('--allowedTools', 'Read,Glob,Grep');
  if (families.length > 1) args.push('--fallback-model', families.slice(1).join(','));
  const run = spawnSync('claude', args, options);
  if (run.error?.code === 'ENOENT') return;
  let events;
  try { events = (run.stdout || '').trim().split('\n').map(line => JSON.parse(line)); } catch {}
  const reason = events?.at(-1);
  if (reason?.type === 'result' && reason.is_error === true
    && events.every(event => ['system', 'rate_limit_event'].includes(event.type) || event === reason
      || (event.type === 'assistant' && event.message?.model === '<synthetic>'
        && Array.isArray(event.message.content) && event.message.content.length === 1
        && event.message.content[0].type === 'text' && event.message.content[0].text === reason.result))
    && /not logged in|rate limit|usage limit|hit your .*limit|usage_limit_reached/i.test(reason.result)) return;
  if (run.status === 0 && events) return assessment(events, builders);
  throw new Error('Claude review failed to complete');
}

function reviewWithOpenCode(builders, head, options) {
  const configHome = join(options.cwd, 'config');
  mkdirSync(configHome);
  const config = join(configHome, 'opencode.json');
  const permissions = [
    { action: '*', resource: '*', effect: 'deny' },
    ...(head ? openCodeReadTools.map(action => ({ action, resource: '*', effect: 'allow' })) : [])
  ];
  writeFileSync(config, JSON.stringify({ update: 'disable', agents: { [openCodeAgent]: { mode: 'primary', permissions } } }));
  const env = { ...options.env, XDG_CONFIG_HOME: configHome, OPENCODE_CONFIG: config };
  delete env.CLAUDE_CONFIG_DIR;
  const prompt = options.input;
  const command = (args, input, timeout = options.timeout) => spawnSync('opencode',
    ['--standalone', ...args], { ...options, input, env, timeout });
  const implementedBy = builders.map(identity);
  for (const reviewer of [openCodeGo, openCodeFree]) {
    if (implementedBy.includes(identity(reviewer.id))) continue;
    const result = runOpenCodeReview(command, prompt, builders, reviewer);
    if (result) return result;
  }
  throw new Error('No eligible verified reviewer available on this host');
}

function runOpenCodeReview(command, prompt, builders, reviewer) {
  const run = command(['run', '--archived', '--agent', openCodeAgent, '--format', 'json',
    '--model', reviewer.providerID + '/' + reviewer.id], prompt);
  if (run.error?.code === 'ENOENT') throw new Error('No eligible verified reviewer available on this host');
  const events = (run.stdout || '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const session = events[0]?.sessionID;
  if (!/^ses_[A-Za-z0-9]+$/.test(session ?? '') || events.some(event => event.sessionID !== session))
    throw new Error('Missing or conflicting OpenCode review session');
  try {
    const last = events.at(-1);
    if (reviewer === openCodeGo && last.type === 'error' && last.error?.type === 'provider.go-limit'
      && last.error.status === 429 && events.slice(0, -1).every(event => event.type === 'step_start')) return;
    if (run.status !== 0 || last.type !== 'step_finish' || last.part?.reason !== 'stop'
      || events.some(event => event.type === 'error')) throw new Error('OpenCode review failed to complete');
    const exported = command(['session', 'export', session], undefined, 30000);
    if (exported.status !== 0) throw new Error('Cannot verify the OpenCode review transcript');
    return openCodeAssessment(JSON.parse(exported.stdout), builders, session, prompt, reviewer);
  } finally {
    if (command(['session', 'delete', session], undefined, 30000).status !== 0)
      console.error('Could not delete archived OpenCode review session ' + session);
  }
}

export async function review(prompt, builders, head) {
  const temporary = realpathSync(tmpdir());
  // Reviewers load skills and instructions from a surrounding repository, which is the one under review.
  for (let dir = temporary; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, '.git'))) throw new Error('The temporary folder is inside a Git repository: ' + temporary + '. Set TMPDIR to a folder outside it');
  const cwd = mkdtempSync(join(temporary, 'nixkit-review-'));
  try {
    const env = Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'CLAUDE_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const options = { cwd, input: prompt, encoding: 'utf8', timeout: 1200000, maxBuffer: 16 * 1024 * 1024, env };
    const checkout = join(cwd, 'tree');
    mkdirSync(checkout);
    snapshot(head, checkout);
    // Codex and OpenCode load skills and instructions from the folder they start in, so they start above the
    // reviewed files. Claude's safe mode ignores such files.
    const above = { ...options, input: prompt + (head ? '\nThe exact committed files are in the tree/ directory.\n' : '') };
    const reviewers = {
      claude: () => reviewWithClaude(builders, head, { ...options, cwd: checkout }),
      codex: () => reviewWithCodex(builders, above),
      opencode: () => reviewWithOpenCode(builders, head, above)
    };
    for (const name of reviewerOrder(builders)) {
      const result = reviewers[name]();
      if (result) return result;
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
