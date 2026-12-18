#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, models } from './provenance.mjs';
import { reviewBrief } from './brief.mjs';
import { review } from './reviewer.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const command = (args) => git(args).trimEnd();
const oid = /^[a-f0-9]{40}([a-f0-9]{24})?$/;
const root = realpathSync(command(['rev-parse', '--path-format=absolute', '--git-common-dir']));
const state = join(homedir(), '.local/state/nixkit/pre-push-review', hash(root));
function save(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
}
const load = path => JSON.parse(readFileSync(path, 'utf8'));
const specFile = (url, ref) => join(state, 'requirements', hash(JSON.stringify([url, ref])));
const urlFor = remote => command(['remote', 'get-url', '--push', remote]);
// One layout for the receipt identity, shared by the writer (check) and the reader (attest).
const IDENTITY = ['version', 'url', 'ref', 'base', 'start', 'head', 'builders', 'requirements', 'template'];
const identityOf = fields => JSON.stringify(IDENTITY.map(key => key === 'version' ? 3 : fields[key]));
const parseIdentity = text => Object.fromEntries(JSON.parse(text).map((value, i) => [IDENTITY[i], value]));

function target(url, ref, intended) {
  const repo = /^(?:https:\/\/(?:git@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  if (!repo && !isAbsolute(url) && !url.startsWith('file://'))
    throw new Error('Cannot verify the PR target for this remote URL');
  let branch = intended;
  if (repo) {
    const prs = JSON.parse(execFileSync('gh', ['pr', 'list', '--repo', repo[1], '--head', ref.slice(11),
      '--state', 'open', '--json', 'baseRefName,isCrossRepository'], { encoding: 'utf8' }))
      .filter(pr => !pr.isCrossRepository);
    if (prs.length > 1) throw new Error('Multiple PR bases for outgoing branch');
    if (prs.length) branch = prs[0].baseRefName;
  }
  git(['check-ref-format', 'refs/heads/' + branch]);
  const output = command(['ls-remote', '--exit-code', '--refs', '--', url, 'refs/heads/' + branch]);
  const [sha, name] = output.split('\t');
  if (!oid.test(sha) || name !== 'refs/heads/' + branch) throw new Error('Missing exact upstream target');
  return { branch, sha };
}

// At most two review rounds per registered change, and a third only when a fix added new behaviour.
// Receipts carry a sequence number per branch, written under the branch lock, so the order never
// depends on the clock. A passing review starts a new count, so later work on the branch gets its own rounds.
function rounds(url, ref, requirements) {
  const decisions = join(state, 'decisions');
  const receipts = (existsSync(decisions) ? readdirSync(decisions) : []).filter(name => /^[a-f0-9]{64}$/.test(name))
    .map(name => load(join(decisions, name)))
    .filter(receipt => { const id = parseIdentity(receipt.identity); return id.url === url && id.ref === ref; });
  const seq = receipt => Number.isSafeInteger(receipt.seq) ? receipt.seq : 0;
  const current = receipts.filter(receipt => parseIdentity(receipt.identity).requirements === requirements);
  const lastPass = Math.max(-1, ...current.filter(receipt => receipt.passed === true).map(seq));
  return { next: Math.max(0, ...receipts.map(seq)) + 1, rejected: current.filter(receipt => receipt.passed === false && seq(receipt) > lastPass).length };
}

async function check(url, ref, head, old, thirdRound = false) {
  if (!oid.test(head) || !oid.test(old)) throw new Error('Invalid outgoing ref update');
  if (/^0+$/.test(head)) return;
  if (!ref.startsWith('refs/heads/')) throw new Error('Only branch updates have review evidence');
  const registration = specFile(url, ref);
  if (!existsSync(registration)) throw new Error('Register the requirements, target and implementation sessions using gate.mjs register before pushing ' + ref);
  const spec = load(registration);
  const base = target(url, ref, spec.base);
  const start = command(['merge-base', base.sha, head]);
  if (!oid.test(start)) throw new Error('Could not establish review range');
  if (start === head && head === base.sha && /^0+$/.test(old)) return;
  if (!/^0+$/.test(old) && old !== head && command(['merge-base', old, head]) !== old)
    throw new Error('Non-fast-forward push requires separate history review');
  if (ref === 'refs/heads/' + base.branch && old !== base.sha) throw new Error('Target matches outgoing branch without a verified previous tip');
  const builders = models(spec.sessions, spec.since);
  const template = reviewBrief();
  for (const field of ['DESCRIPTION', 'PLAN_OR_REQUIREMENTS', 'BASE_SHA', 'HEAD_SHA'])
    if (!template.includes('[' + field + ']')) throw new Error('Unsupported upstream template: missing ' + field);
  const identity = identityOf({ url, ref, base: base.branch, start, head, builders, requirements: spec.requirements, template: hash(template) });
  const receipt = join(state, 'decisions', hash(identity));
  if (existsSync(receipt) && load(receipt).identity === identity) {
    if (load(receipt).passed !== true) throw new Error('Previous independent review requires changes: ' + load(receipt).report);
    console.error('Reused independent review for ' + head);
    return;
  }
  const diff = git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', '--submodule=short', '--ignore-submodules=none', '--no-relative', start, head, '--']);
  if (!diff.trim()) throw new Error('Nothing to review: the branch has no net change against its base (empty or self-cancelling commits)');
  if (/^GIT binary patch$/m.test(diff)) throw new Error('Change cannot be reviewed completely: it contains a binary patch');
  if (/^[-+]Subproject commit [a-f0-9]{40,64}$/m.test(diff)) throw new Error('Change cannot be reviewed completely: it changes a submodule');
  if (Buffer.byteLength(diff) > 200000) throw new Error('Change cannot be reviewed completely: the diff is over 200 KB');
  const prompt = template.replaceAll('[BASE_SHA]', start).replaceAll('[HEAD_SHA]', head)
    .replaceAll('[DESCRIPTION]', 'Outgoing changes for ' + ref).replaceAll('[PLAN_OR_REQUIREMENTS]', () => spec.requirements) + diff;
  mkdirSync(dirname(receipt), { recursive: true, mode: 0o700 });
  // One lock per branch, so two reviews of different heads can't both use the last round.
  const lock = join(dirname(receipt), hash(JSON.stringify([url, ref])) + '.pending');
  try { mkdirSync(lock, { mode: 0o700 }); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Review already in progress. If its process exited, remove ' + lock);
    throw error;
  }
  let seq;
  try {
    if (existsSync(receipt)) throw new Error('Concurrent review completed; retry the push');
    const { next, rejected } = rounds(url, ref, spec.requirements);
    if (rejected >= (thirdRound ? 3 : 2))
      throw new Error(rejected + ' review rounds rejected ' + ref + '. Show the open findings to the owner, who decides whether to push without a pass.' +
        (rejected === 2 && !thirdRound ? ' If a fix added new behaviour, run gate.mjs review once with --third-round.' : ''));
    seq = next;
    const result = await review(prompt, builders, head);
    save(receipt, { identity, reviewer: result.model, passed: true, seq });
    console.error(result.report);
  } catch (error) {
    if (error.rejected) save(receipt, { identity, passed: false, report: error.message, seq });
    throw error;
  } finally {
    rmdirSync(lock);
  }
}

// `--since=<ISO time>` ignores model messages before that time, for a session that did earlier work
// with other models. It makes no difference to what is reviewed: the reviewer always reads the Git diff.
export function sinceOption(args) {
  const unknown = args.find(arg => arg.startsWith('-') && !arg.startsWith('--since='));
  if (unknown) throw new Error('Unknown option ' + unknown + '; pass the start time as --since=<UTC ISO time>');
  const options = args.filter(arg => arg.startsWith('--since='));
  if (options.length > 1) throw new Error('Pass --since at most once');
  if (!options.length) return undefined;
  const value = options[0].slice('--since='.length);
  // Require an exact round trip, so rollover dates such as February 31 or 24:00 are refused, not shifted.
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? value.replace('Z', '.000Z') : value;
  const parsed = new Date(normalized);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(normalized) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString() !== normalized)
    throw new Error('--since must be a UTC ISO time such as 2026-12-05T11:59:14.046Z');
  return normalized;
}

async function run([action, remote, branch, base, requirements, ...rest]) {
  if (action === 'register' || action === 'begin') {
    const sessions = rest.filter(arg => !arg.startsWith('--since='));
    const explicit = sinceOption(rest);
    if (!sessions.length || !requirements || !base) throw new Error('Expected remote, branch, base, requirements file and session IDs');
    if (action === 'begin' && explicit) throw new Error('begin counts models from now; use register for --since');
    git(['check-ref-format', 'refs/heads/' + branch]);
    const file = specFile(urlFor(remote), 'refs/heads/' + branch);
    const since = action === 'begin' ? new Date().toISOString() : explicit ?? (existsSync(file) ? load(file).since : null);
    if (action === 'begin' && command(['status', '--porcelain']))
      throw new Error('Begin the implementation session with a clean checkout');
    save(file, { since, base, requirements: readFileSync(requirements, 'utf8'), sessions });
  } else if (action === 'review') {
    const options = [base, requirements, ...rest].filter(arg => arg !== undefined);
    const unknown = options.find(arg => arg !== '--third-round');
    if (unknown !== undefined) throw new Error('Unknown option ' + JSON.stringify(unknown) + '; review takes only --third-round');
    const ref = 'refs/heads/' + branch;
    const head = command(['rev-parse', '--verify', ref]);
    await check(urlFor(remote), ref, head, '0'.repeat(head.length), options.includes('--third-round'));
  } else if (action === 'attest') {
    // Print the passing review of the branch head as one line for the PR description and launch receipts.
    // Only receipts for the current registration, contributing models and reviewer template count, and they must agree.
    const url = urlFor(remote);
    const ref = 'refs/heads/' + branch;
    const registration = specFile(url, ref);
    if (!existsSync(registration)) throw new Error('Register the requirements before attesting ' + ref);
    const { requirements, base: intended, sessions, since } = load(registration);
    const head = command(['rev-parse', '--verify', ref]);
    const base = target(url, ref, intended);
    const start = command(['merge-base', base.sha, head]);
    const template = hash(reviewBrief());
    const builders = JSON.stringify(models(sessions, since));
    const decisions = join(state, 'decisions');
    const passing = (existsSync(decisions) ? readdirSync(decisions) : []).filter(name => /^[a-f0-9]{64}$/.test(name))
      .map(name => load(join(decisions, name))).filter(receipt => receipt.passed === true)
      .map(receipt => [receipt.reviewer, parseIdentity(receipt.identity)])
      .filter(([, id]) => id.version === 3 && id.url === url && id.ref === ref && id.head === head &&
        id.base === base.branch && id.start === start && id.requirements === requirements && id.template === template);
    const lines = new Set(passing.filter(([, id]) => JSON.stringify(id.builders) === builders)
      .map(([reviewer, id]) => 'Independent-review: APPROVE by ' + reviewer + ' at ' + head + ' builders=' + id.builders.join(',')));
    if (!lines.size) throw new Error('No passing independent review for ' + head + (passing.length
      ? '; the contributing models changed since that review (now ' + JSON.parse(builders).join(',') + '), so run review again'
      : '; run review first'));
    if (lines.size > 1) throw new Error('Ambiguous independent reviews for ' + head + '; run review for the current base');
    console.log([...lines][0]);
  } else if (action === 'pre-push') {
    const url = branch;
    const input = readFileSync(0, 'utf8');
    const backup = join(root, 'hooks/pre-push.before-nixkit');
    if (urlFor(remote) !== url) throw new Error('Push destination differs from registered remote');
    for (const line of input.trim().split('\n').filter(Boolean)) {
      const parts = line.split(' ');
      if (parts.length !== 4) throw new Error('Malformed Git pre-push input');
      await check(url, parts[2], parts[1], parts[3]);
    }
    if (existsSync(backup) && (lstatSync(backup).mode & 0o111))
      execFileSync(backup, [remote, url], { input, stdio: ['pipe', 'inherit', 'inherit'] });
  } else if (action === 'install' || action === 'uninstall') {
    const path = command(['rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push']);
    if (dirname(path) !== join(root, 'hooks')) throw new Error('Existing hooks manager: chain this gate in its pre-push entry');
    mkdirSync(dirname(path), { recursive: true });
    const source = realpathSync(fileURLToPath(import.meta.url));
    const worktrees = git(['worktree', 'list', '--porcelain', '-z']).split('\0')
      .filter(field => field.startsWith('worktree ')).map(field => field.slice(9));
    if (action === 'install' && [root, ...worktrees].some(path => source.startsWith(path + '/')))
      throw new Error('Install a trusted copy of pre-push-review outside every worktree of this repository');
    const entry = source.replaceAll("'", "'\\''");
    const marker = '#!/bin/sh\n# Managed by NixKit pre-push-review v1\n';
    const wrapper = marker + "exec node '" + entry + "' pre-push \"$@\"\n";
    const backup = path + '.before-nixkit';
    const managed = existsSync(path) && readFileSync(path, 'utf8').startsWith(marker);
    if (action === 'uninstall') {
      if (!managed) throw new Error('Hook is not owned by this installation');
      if (existsSync(backup)) renameSync(backup, path);
      else unlinkSync(path);
      return;
    }
    if (managed && readFileSync(path, 'utf8') === wrapper) return;
    if (!managed && existsSync(backup)) throw new Error('Existing hook backup requires reconciliation');
    if (!managed && existsSync(path)) {
      if (!lstatSync(path).isFile()) throw new Error('Existing hook needs its hook manager');
      linkSync(path, backup);
    }
    const temp = path + '.' + randomUUID();
    writeFileSync(temp, wrapper, { flag: 'wx', mode: 0o755 });
    chmodSync(temp, 0o755);
    renameSync(temp, path);
  } else throw new Error('Expected install, register, review, attest or pre-push');
}
try { await run(process.argv.slice(2)); } catch (error) {
  console.error('NixKit pre-push review: ' + error.message);
  process.exitCode = 1;
}
