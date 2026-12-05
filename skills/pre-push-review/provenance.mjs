import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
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

export function transcript(id, claude = false) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid session ID');
  const dirs = [claude ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects') : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')];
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

// When the replacement is empty and the removed string does not end with a newline but is followed by
// one in the file, Claude Code's Edit deletes that newline too. Replay must do the same.
export function claudeEdit(before, oldString, newString, replaceAll) {
  const target = oldString !== '' && newString === '' && !oldString.endsWith('\n') && before.includes(oldString + '\n')
    ? oldString + '\n' : oldString;
  return replaceAll ? before.replaceAll(target, () => newString) : before.replace(target, () => newString);
}

function claudeEdits(id, root, since) {
  const calls = new Map();
  const events = [];
  for (const row of transcript(id, true)) {
    if ((since && row.timestamp < since) || row.sessionId !== id || !Array.isArray(row.message?.content)) continue;
    for (const block of row.message.content) {
      if (row.type === 'assistant' && block.type === 'tool_use' && ['Write', 'Edit'].includes(block.name))
        calls.set(block.id, { model: identity(row.message.model), path: block.input.file_path });
      const call = calls.get(block.tool_use_id);
      const result = row.toolUseResult;
      if (!call || row.type !== 'user' || block.type !== 'tool_result' || block.is_error || result?.userModified !== false ||
          result.filePath !== call.path || !resolve(call.path).startsWith(root + '/')) continue;
      let change;
      if (result.type === 'create') change = { type: 'add', content: result.content };
      else if (typeof result.originalFile !== 'string' && result.content === undefined) {
        // Newer Claude Code records omit large pre-edit files; replay the exact edit on the reconstructed content.
        if (typeof result.oldString !== 'string' || typeof result.newString !== 'string')
          throw new Error('Missing Claude pre-edit content');
        if (!result.oldString) throw new Error('Claude edit without pre-edit content or a string to replace');
        change = { type: 'edit', oldString: result.oldString, newString: result.newString, replaceAll: result.replaceAll === true };
      } else {
        if (typeof result.originalFile !== 'string') throw new Error('Missing Claude pre-edit content');
        const content = result.content ?? claudeEdit(result.originalFile, result.oldString, result.newString, result.replaceAll);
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
export function prove(base, head, sessions, worktree, since) {
  const root = realpathSync(worktree || git(['rev-parse', '--show-toplevel']).trim());
  if (git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }).trim() !== git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()) throw new Error('Implementation checkout belongs to a different repository');
  const events = [];
  for (const session of new Set(sessions)) {
    if (session.startsWith('claude:')) {
      events.push(...claudeEdits(session.slice(7), root, since));
      continue;
    }
    let model;
    const records = transcript(session);
    if (records[0]?.payload?.id !== session || records[0].payload.model_provider !== 'openai') throw new Error('Session identity mismatch');
    for (const { type, payload, timestamp } of records) {
      if (type === 'turn_context') model = payload.model;
      if (since && timestamp < since) continue;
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
  const index = (args, input) => git(['--literal-pathspecs', ...args], { cwd: root, env, input });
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
    const changedPaths = new Set(git(['log', '--format=', '--name-only', '--no-renames', '-z', base + '..' + head]).split('\0').filter(Boolean));
    let reached = 0;
    function match(tree) {
      while (reached < expected.length && expected[reached] === tree) reached++;
    }
    index(['read-tree', base]);
    match(index(['write-tree']).trim());
    for (const event of events.sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
      if (since && event.timestamp < since) continue;
      if (reached === expected.length) break;
      models.add(event.model);
      for (const [absolute, change] of event.changes) {
        const path = relative(root, absolute);
        if (!changedPaths.has(path)) continue;
        if (!/^[a-zA-Z0-9_./ @+()\[\]-]+$/.test(path) || path.startsWith('-') || path.includes('\n'))
          throw new Error('Unsupported path in model evidence');
        if (change.type === 'add') {
          if (index(['ls-files', '-z', '--', path])) throw new Error('Addition overlaps reviewed base');
          const oid = index(['hash-object', '-w', '--stdin'], change.content).trim();
          index(['update-index', '--add', '--cacheinfo', '100644', oid, path]);
        } else if (change.type === 'replace' || change.type === 'edit') {
          const before = index(['show', ':' + path]);
          const occurrences = change.type === 'edit' ? before.split(change.oldString).length - 1 : 0;
          if (change.type === 'replace' ? before !== change.before : !occurrences || (!change.replaceAll && occurrences > 1))
            throw new Error('Unattributed Claude pre-edit content');
          const content = change.type === 'replace' ? change.content
            : claudeEdit(before, change.oldString, change.newString, change.replaceAll);
          const oid = index(['hash-object', '-w', '--stdin'], content).trim();
          const mode = index(['ls-files', '-s', '--', path]).split(' ')[0];
          if (!['100644', '100755'].includes(mode)) throw new Error('Unsupported file mode');
          index(['update-index', '--cacheinfo', mode, oid, path]);
        } else if (change.type === 'update' && !change.move_path) {
          // Codex records a no-op edit as a completed update with an empty diff; it changes no bytes.
          if (typeof change.unified_diff === 'string' && !change.unified_diff.trim()) continue;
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
