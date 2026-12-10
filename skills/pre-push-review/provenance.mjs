import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
export function identity(model) {
  // Only accept concrete model IDs whose provider and alias rules we understand.
  const id = String(model).replace(/^(?:anthropic|openai|opencode(?:-go)?)\//, '').replace(/-\d{8}$/, '')
    .replace(/^deepseek-v4\.1-flash-free$/, 'deepseek-v4.1-flash');
  if (!/^(?:claude-(?:opus|sonnet|haiku|fable)-\d+(?:-\d+)*|gpt-\d+(?:\.\d+)?-(?:astra|sol|terra|luna)|deepseek-v4-pro|deepseek-v4\.1-flash)$/.test(id))
    throw new Error('Unverified model identity: ' + model);
  return id;
}

export function git(args, options = {}) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options
  });
}

// Claude Code keeps each subagent's transcript under the session, in `<session-id>/subagents/**/agent-*.jsonl` (workflow runs nest deeper).
// Those rows carry the parent session's `sessionId`.
export function transcripts(id, claude = false) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid session ID');
  const root = claude ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects') : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const read = path => readFileSync(path, 'utf8').trimEnd().split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { throw new Error('Unreadable transcript line in ' + path); }
  });
  const agents = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? agents(join(dir, entry.name))
    : entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name) ? [read(join(dir, entry.name))] : []);
  const found = [];
  const dirs = existsSync(root) ? [root] : [];
  while (dirs.length) {
    const dir = dirs.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(path);
      if (entry.isFile() && (claude ? entry.name === id + '.jsonl' : entry.name.startsWith('rollout-') && entry.name.endsWith('-' + id + '.jsonl'))) {
        const subagents = claude ? join(dir, id, 'subagents') : '';
        found.push(read(path), ...(subagents && existsSync(subagents) ? agents(subagents) : []));
      }
    }
  }
  if (found.length) return found;
  throw new Error('Local ' + (claude ? 'Claude' : 'Codex') + ' session missing: ' + id);
}

// The contributing models are the only thing a registered session's transcripts supply: Claude's
// `message.model` on assistant rows (including its subagents') and Codex's `turn_context` model. The
// transcript is never used to rebuild or check the diff; the reviewer always reads the Git diff itself.
// `since` ignores rows before it. Codex records `turn_context` once at the start of a turn and the rest of
// the turn relies on it, so the current model is tracked through rows before `since` and counts as soon as
// any row of that turn is at or after `since`.
export function models(sessions, since) {
  const found = new Set();
  for (const session of new Set(sessions)) {
    const claude = session.startsWith('claude:');
    const id = claude ? session.slice(7) : session;
    const [rows, ...subagents] = transcripts(id, claude);
    if (!claude && (rows[0]?.payload?.id !== id || rows[0].payload.model_provider !== 'openai'))
      throw new Error('Session identity mismatch: ' + session);
    const own = new Set();
    let current;
    for (const row of [...rows, ...subagents.flat()]) {
      if (!claude && row.type === 'turn_context') current = row.payload?.model;
      if (since && row.timestamp < since) continue;
      if (claude) {
        const model = row.type === 'assistant' && row.sessionId === id ? row.message?.model : undefined;
        if (typeof model === 'string' && model !== '<synthetic>') own.add(model);
      } else if (row.type === 'event_msg' && /rerout/i.test(row.payload?.type)) {
        throw new Error('Rerouted model identity needs verification: ' + session);
      } else if (current) own.add(current);
    }
    if (!own.size) throw new Error('No readable model in session ' + session + (since ? ' since ' + since : '') +
      '; register only sessions that worked on this change');
    for (const model of own) {
      try { found.add(identity(model)); } catch (error) { throw new Error(error.message + ' in session ' + session); }
    }
  }
  return [...found].sort();
}
