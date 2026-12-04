import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { identity } from './reviewer.mjs';

export function git(args, options = {}) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options
  });
}

export function transcript(id, claude = false) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid session ID');
  const dirs = [join(homedir(), claude ? '.claude/projects' : '.codex/sessions')];
  while (dirs.length) {
    const dir = dirs.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(path);
      if (entry.isFile() && (claude ? entry.name === id + '.jsonl' : entry.name.startsWith('rollout-') && entry.name.endsWith('-' + id + '.jsonl')))
        return readFileSync(path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    }
  }
  throw new Error('Local Codex session missing: ' + id);
}

function claudeEdits(id, root) {
  const calls = new Map();
  const events = [];
  for (const row of transcript(id, true)) {
    if (row.sessionId !== id || !Array.isArray(row.message?.content)) continue;
    for (const block of row.message.content) {
      if (row.type === 'assistant' && block.type === 'tool_use' && ['Write', 'Edit'].includes(block.name))
        calls.set(block.id, { model: identity(row.message.model), path: block.input.file_path });
      const call = calls.get(block.tool_use_id);
      const result = row.toolUseResult;
      if (!call || row.type !== 'user' || block.type !== 'tool_result' || block.is_error || result?.userModified !== false ||
          result.filePath !== call.path || !resolve(call.path).startsWith(root + '/')) continue;
      let change;
      if (result.type === 'create') change = { type: 'add', content: result.content };
      else {
        if (typeof result.originalFile !== 'string') throw new Error('Missing Claude pre-edit content');
        const content = result.content ?? (result.replaceAll
          ? result.originalFile.replaceAll(result.oldString, () => result.newString)
          : result.originalFile.replace(result.oldString, () => result.newString));
        change = { type: 'replace', before: result.originalFile, content };
      }
      events.push({ timestamp: row.timestamp, model: call.model, changes: [[call.path, change]] });
    }
  }
  return events;
}

// Replay native completed edits against an isolated Git index. The worktree and real index
// are never modified. Shell edits, opaque imports and unsupported record types cannot
// supply missing bytes. If the committed tree cannot be reconstructed, the push blocks.
export function prove(base, head, sessions) {
  const root = realpathSync(git(['rev-parse', '--show-toplevel']).trim());
  const events = [];
  for (const session of new Set(sessions)) {
    if (session.startsWith('claude:')) {
      events.push(...claudeEdits(session.slice(7), root));
      continue;
    }
    let model;
    const records = transcript(session);
    if (records[0]?.payload?.id !== session || records[0].payload.model_provider !== 'openai') throw new Error('Session identity mismatch');
    for (const { type, payload, timestamp } of records) {
      if (type === 'turn_context') model = payload.model;
      if (type === 'event_msg' && /rerout/i.test(payload.type)) throw new Error('Rerouted model identity needs verification');
      if (type !== 'event_msg' || payload.type !== 'item_completed' || payload.item?.type !== 'FileChange' ||
          payload.item.status !== 'completed') continue;
      const changes = Object.entries(payload.item.changes)
        .filter(([path]) => isAbsolute(path) && resolve(path).startsWith(root + '/'));
      if (changes.length) events.push({ timestamp, model: identity(model), changes });
    }
  }
  const directory = mkdtempSync(join(tmpdir(), 'nixkit-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(directory, 'index') };
  const index = (args, input) => git(args, { cwd: root, env, input });
  const models = new Set();
  try {
    const commits = git(['rev-list', '--reverse', '--parents', base + '..' + head]).trim().split('\n');
    let parent = base;
    const expected = [];
    for (const commit of commits) {
      const [sha, previous, other] = commit.split(' ');
      if (other || previous !== parent) throw new Error('Nonlinear review range needs independent evidence');
      expected.push(git(['rev-parse', sha + '^{tree}']).trim());
      parent = sha;
    }
    let reached = 0;
    function match(tree) {
      while (reached < expected.length && expected[reached] === tree) reached++;
    }
    index(['read-tree', base]);
    match(index(['write-tree']).trim());
    for (const event of events.sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
      models.add(event.model);
      for (const [absolute, change] of event.changes) {
        const path = relative(root, absolute);
        if (!/^[a-zA-Z0-9_./ @+-]+$/.test(path) || path.startsWith('-') || path.includes('\n'))
          throw new Error('Unsupported path in model evidence');
        if (change.type === 'add') {
          if (index(['ls-files', '-z', '--', path])) throw new Error('Addition overlaps reviewed base');
          const oid = index(['hash-object', '-w', '--stdin'], change.content).trim();
          index(['update-index', '--add', '--cacheinfo', '100644', oid, path]);
        } else if (change.type === 'replace') {
          if (index(['show', ':' + path]) !== change.before) throw new Error('Unattributed Claude pre-edit content');
          const oid = index(['hash-object', '-w', '--stdin'], change.content).trim();
          const mode = index(['ls-files', '-s', '--', path]).split(' ')[0];
          if (!['100644', '100755'].includes(mode)) throw new Error('Unsupported file mode');
          index(['update-index', '--cacheinfo', mode, oid, path]);
        } else if (change.type === 'update' && !change.move_path) {
          const patch = '--- a/' + path + '\n+++ b/' + path + '\n' + change.unified_diff;
          index(['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], patch);
        } else if (change.type === 'delete') {
          index(['update-index', '--force-remove', '--', path]);
        } else throw new Error('Unverifiable native edit');
      }
      match(index(['write-tree']).trim());
    }
    if (reached !== expected.length || !models.size || index(['write-tree']).trim() !== git(['rev-parse', head + '^{tree}']).trim())
      throw new Error('Local model evidence does not cover the outgoing tree');
    return [...models].sort();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
