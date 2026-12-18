#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pluginCommands } from './plugins.mjs';
import { isOpencodePlugin, renderHarnessConfig } from './harness-config.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const defaultAgents = ['codex', 'opencode', 'pi', 'claude-code', 'grok', 'agy'];
const supportedAgents = [...defaultAgents, 'hermes'];
const lockPath = path.join(root, 'skills-lock.json');
const lockGuardPath = `${lockPath}.lock`;
const journalPath = path.join(root, '.nixkit-transaction.json');
const guardMaximumAgeMs = 10 * 60 * 1000;
const reviewedSnapshotRepo = 'its-nix/kit';
const reviewedSnapshotRef = 'a24db53de681fd3bfe8e5ab8a13ef2cf01c6ae2e';
const reviewedSnapshotNames = [
  'domain-modeling', 'grill-me', 'grill-with-docs', 'grilling',
  'to-spec', 'writing-for-agents', 'nix-idea-to-mvp',
];
const options = {
  apply: false, skills: false, plugins: false, tools: false,
  instructions: false, offline: false, prefix: os.homedir(), prefixExplicit: false,
  agents: [], selectedSkills: [],
};
let destinationAnchor = null;
const fail = (message) => { throw new Error(message); };
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function help() {
  console.log(`Usage: ./install.sh [options]

Without --apply, print the plan without changing files or running installers.
When no action is specified, --skills is selected.

  --skills          Fetch pinned upstream skills and install them for selected agents
  --skill NAME      Install one exact skill; repeat to select a subset (default: all)
  --plugins         Install or update the Superpowers plugin and write skill-disable config for selected agents
  --tools           Install the selected CLIs using Homebrew, npm, and uv
  --instructions    Also link AGENTS.md into supported agents' user instructions
  --agent NAME      codex, opencode, pi, claude-code, grok, agy, hermes, or all; repeat as needed
  --prefix DIR      Destination home (default: your home; Hermes: ~/.hermes)
  --offline         Use integrity-validated cached skill files; do not invoke npx
  --apply           Execute the plan
  --help            Show this help

Examples:
  ./install.sh
  ./install.sh --apply --skills --agent hermes --skill grilling
  ./install.sh --apply --skills --agent codex --agent opencode
  ./install.sh --apply --tools
  ./install.sh --apply --plugins --agent codex

--prefix changes skill, instruction and plugin config destinations only;
plugin commands such as \`claude plugin install\` use each agent's own home.
Existing conflicting files and links are never replaced.`);
}

function parse(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') { help(); return false; }
    if (['--apply', '--skills', '--plugins', '--tools', '--instructions', '--offline'].includes(arg)) {
      options[arg.slice(2)] = true;
    } else if (arg === '--agent' || arg === '--prefix' || arg === '--skill') {
      const value = args[++index];
      if (!value || value.startsWith('--')) fail(`Missing value for ${arg}`);
      if (arg === '--prefix') { options.prefix = path.resolve(value); options.prefixExplicit = true; }
      else if (arg === '--skill') options.selectedSkills.push(value);
      else if (value === 'all') options.agents.push(...defaultAgents);
      else if (supportedAgents.includes(value)) options.agents.push(value);
      else fail(`Unknown agent: ${value}`);
    } else fail(`Unknown option: ${arg}`);
  }
  if (!options.skills && !options.plugins && !options.tools) options.skills = true;
  options.agents = [...new Set(options.agents.length ? options.agents : defaultAgents)];
  const hasHermes = options.agents.includes('hermes');
  const hasNative = options.agents.some((agent) => agent !== 'hermes');
  if (hasHermes && hasNative) fail('Hermes and native agent targets cannot be mixed; run separate commands because --prefix has different home semantics.');
  if (hasHermes && !options.prefixExplicit) options.prefix = path.join(os.homedir(), '.hermes');
  return true;
}

function available(command) {
  return (process.env.PATH ?? '').split(path.delimiter).some((directory) => {
    try { fs.accessSync(path.join(directory, command), fs.constants.X_OK); return true; }
    catch { return false; }
  });
}

function run(command, args, cwd = root) {
  console.log(`  ${command} ${args.map((value) => JSON.stringify(value)).join(' ')}`);
  if (options.apply) execute(command, args, cwd);
}

function execute(command, args, cwd = root, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit', shell: false });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} failed (${result.signal ?? result.status}); fix the reported error and rerun`);
}

function lstat(destination) {
  try { return fs.lstatSync(destination); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function isContained(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertDirectoryNotLink(directory, label) {
  const entry = lstat(directory);
  if (!entry) return false;
  if (entry.isSymbolicLink() || !entry.isDirectory()) fail(`Unsafe ${label}: ${directory} must be a real directory, not a symlink or file.`);
  return true;
}

function assertNoSymlinkPath(base, target, label, { allowMissing = true, includeTarget = true } = {}) {
  const resolvedBase = path.resolve(base);
  const resolvedTarget = path.resolve(target);
  if (!isContained(resolvedBase, resolvedTarget)) fail(`Refusing ${label} outside its containment root: ${resolvedTarget}`);
  const endpoint = includeTarget ? resolvedTarget : path.dirname(resolvedTarget);
  const parts = path.relative(resolvedBase, endpoint).split(path.sep).filter(Boolean);
  let current = resolvedBase;
  const baseEntry = lstat(current);
  if (!baseEntry || baseEntry.isSymbolicLink() || !baseEntry.isDirectory()) fail(`Unsafe ${label} root: ${current} must be a real directory.`);
  const realBase = fs.realpathSync(current);
  for (const part of parts) {
    current = path.join(current, part);
    const entry = lstat(current);
    if (!entry) {
      if (allowMissing) return;
      fail(`Missing ${label}: ${current}`);
    }
    if (entry.isSymbolicLink()) fail(`Unsafe ${label}: symlink component ${current}.`);
    if (current !== resolvedTarget || !includeTarget) {
      if (!entry.isDirectory()) fail(`Unsafe ${label}: non-directory ancestor ${current}.`);
      if (!isContained(realBase, fs.realpathSync(current))) fail(`${label} escapes containment root: ${current}`);
    }
  }
}

function assertRepositoryMutationPath(target, label, options = {}) {
  assertNoSymlinkPath(root, target, label, options);
}

// Canonicalize only a trusted platform/user anchor. This accommodates standard
// macOS aliases such as /tmp -> /private/tmp while rejecting symlinks in the
// caller-controlled portion of a destination prefix.
function initializeDestinationPrefix() {
  const requested = path.resolve(options.prefix);
  const filesystemRoot = path.parse(requested).root;
  const candidates = [filesystemRoot];
  for (const candidate of [path.resolve(os.homedir()), path.resolve(os.tmpdir())]) {
    if (lstat(candidate) && isContained(candidate, requested)) candidates.push(candidate);
  }
  const [firstComponent] = path.relative(filesystemRoot, requested).split(path.sep).filter(Boolean);
  if (firstComponent) {
    const platformRoot = path.join(filesystemRoot, firstComponent);
    if (lstat(platformRoot)) candidates.push(platformRoot);
  }
  const lexicalAnchor = candidates.sort((left, right) => right.length - left.length)[0];
  const canonicalAnchor = fs.realpathSync(lexicalAnchor);
  const resolvedPrefix = path.join(canonicalAnchor, path.relative(lexicalAnchor, requested));
  const identity = pathIdentity(canonicalAnchor);
  if (!identity || identity.type !== 'directory') fail(`Unsafe destination prefix anchor: ${lexicalAnchor}`);
  destinationAnchor = { path: canonicalAnchor, identity };
  options.prefix = resolvedPrefix;
  assertNoSymlinkPath(canonicalAnchor, resolvedPrefix, 'destination prefix');
}

function assertDestinationAnchor() {
  if (!destinationAnchor || !sameIdentity(destinationAnchor.path, destinationAnchor.identity)) {
    fail('Destination prefix anchor changed during installation.');
  }
}

// Creates only at/below the user-selected prefix, checking from the pinned
// trusted anchor so a symlink above a not-yet-created prefix cannot redirect it.
function ensureSafeDirectory(directory) {
  const prefix = path.resolve(options.prefix);
  const target = path.resolve(directory);
  if (!isContained(prefix, target)) fail(`Refusing destination outside prefix: ${target}`);
  assertDestinationAnchor();
  assertNoSymlinkPath(destinationAnchor.path, target, 'destination ancestor');
  const relative = path.relative(destinationAnchor.path, target);
  let current = destinationAnchor.path;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (!lstat(current)) fs.mkdirSync(current);
    assertDirectoryNotLink(current, 'destination ancestor');
    if (!isContained(destinationAnchor.path, fs.realpathSync(current))) fail(`Destination escapes selected prefix: ${current}`);
  }
  return destinationAnchor.path;
}

function checkSafeDestination(destination) {
  const prefix = path.resolve(options.prefix);
  const target = path.resolve(destination);
  if (!isContained(prefix, target)) fail(`Refusing destination outside prefix: ${target}`);
  assertDestinationAnchor();
  assertNoSymlinkPath(destinationAnchor.path, target, 'destination ancestor', { includeTarget: false });
}

function checkLink(source, destination) {
  checkSafeDestination(destination);
  const entry = lstat(destination);
  if (!entry) return;
  if (entry.isSymbolicLink() && path.resolve(path.dirname(destination), fs.readlinkSync(destination)) === source) return;
  fail(`Refusing to replace ${destination}. Keep it, or move it aside yourself before installing this link.`);
}

function hashField(hash, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  const length = Buffer.alloc(8); length.writeBigUInt64BE(BigInt(bytes.length));
  hash.update(length); hash.update(bytes);
}

function portableMode(entry) { return entry.mode & 0o777; }

// Versioned, length-delimited serialization of paths, types, portable modes,
// file lengths/digests, and symlink targets. Root metadata is included too.
function directoryHash(directory, { skip = () => false } = {}) {
  const hash = createHash('sha256');
  hash.update('nixkit-directory-hash-v2\0');
  function record(type, relative, entry, payload = null) {
    hash.update(Buffer.from([type]));
    hashField(hash, relative);
    const mode = Buffer.alloc(4); mode.writeUInt32BE(portableMode(entry)); hash.update(mode);
    if (payload !== null) hashField(hash, payload);
  }
  function visit(current, relative = '') {
    for (const name of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, name);
      const child = relative ? `${relative}/${name}` : name;
      const entry = fs.lstatSync(absolute);
      if (skip(name, entry, absolute)) continue;
      if (entry.isDirectory()) { record(1, child, entry); visit(absolute, child); }
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(absolute);
        const length = Buffer.alloc(8); length.writeBigUInt64BE(BigInt(bytes.length));
        record(2, child, entry, Buffer.concat([length, createHash('sha256').update(bytes).digest()]));
      } else if (entry.isSymbolicLink()) record(3, child, entry, fs.readlinkSync(absolute));
      else fail(`Unsupported entry in cached skill: ${absolute}`);
    }
  }
  record(1, '', fs.lstatSync(directory));
  visit(directory);
  return hash.digest('hex');
}

// Python writes __pycache__ folders when a skill's scripts run. When folders that hold only bytecode
// are the only difference from the lock, remove them: Python rebuilds them from the checked sources.
// Any other difference, or a cache folder holding anything else, still fails the hash check.
function bytecodeOnly(absolute) {
  return fs.readdirSync(absolute).every((name) => name.endsWith('.pyc') && fs.lstatSync(path.join(absolute, name)).isFile());
}
function dropPythonCaches(directory, expected) {
  if (directoryHash(directory) === expected) return;
  const caches = [];
  const skip = (name, entry, absolute) => {
    if (name !== '__pycache__' || !entry.isDirectory() || !bytecodeOnly(absolute)) return false;
    caches.push(absolute);
    return true;
  };
  if (directoryHash(directory, { skip }) !== expected) return;
  for (const cache of caches) {
    assertRepositoryMutationPath(cache, 'Python cache');
    const entry = fs.lstatSync(cache);
    if (!entry.isDirectory() || !bytecodeOnly(cache)) fail(`Python cache changed during cleanup: ${cache}`);
    for (const name of fs.readdirSync(cache)) fs.unlinkSync(path.join(cache, name));
    fs.rmdirSync(cache);
    console.log(`Removed Python cache ${cache}`);
  }
}

function validateSkillTree(directory, name) {
  const rootEntry = lstat(directory);
  if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink()) fail(`Cached skill files missing or unsafe: ${name}`);
  const resolvedRoot = path.resolve(directory);
  function visit(current) {
    for (const entryName of fs.readdirSync(current)) {
      const absolute = path.join(current, entryName);
      const entry = fs.lstatSync(absolute);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(absolute);
        if (path.isAbsolute(target)) fail(`Unsafe absolute symlink in skill ${name}: ${absolute}`);
        const resolved = path.resolve(path.dirname(absolute), target);
        if (!isContained(resolvedRoot, resolved)) fail(`Symlink escapes skill root ${name}: ${absolute}`);
      } else if (!entry.isFile()) fail(`Unsupported entry in cached skill: ${absolute}`);
    }
  }
  visit(directory);
  if (!lstat(path.join(directory, 'SKILL.md'))?.isFile()) fail(`Cached skill files missing: ${name}`);
}

function validateLocalSkillTree(directory, name) {
  assertNoSymlinkPath(root, directory, `local skill ${name}`, { allowMissing: false });
  validateSkillTree(directory, name);
  function visit(current) {
    for (const entryName of fs.readdirSync(current)) {
      const absolute = path.join(current, entryName);
      const entry = fs.lstatSync(absolute);
      if (entry.isSymbolicLink()) fail(`Unsafe local skill ${name}: symlink ${absolute}. Local sources must contain no symlinks.`);
      if (entry.isDirectory()) visit(absolute);
      else if (!entry.isFile()) fail(`Unsupported entry in local skill ${name}: ${absolute}`);
    }
  }
  visit(directory);
}

function sourceLabel(source) {
  if (Object.hasOwn(source, 'local')) return `local:${source.local}`;
  return `${source.repo}@${source.ref}${source.path ? `:${source.path}` : ''}`;
}

function exactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join('\0') === [...expected].sort().join('\0');
}

function validRepositoryPath(value) {
  return typeof value === 'string' && value.length > 0
    && value.split('/').every((part) => part !== '.' && part !== '..' && /^[A-Za-z0-9_.-]+$/.test(part));
}

function readReviewedSnapshots(sources) {
  const manifestPath = path.join(root, 'skills', 'snapshots.json');
  assertNoSymlinkPath(root, manifestPath, 'reviewed snapshot manifest');
  const manifestEntry = lstat(manifestPath);
  if (!manifestEntry) fail('Reviewed snapshot manifest is required.');
  if (manifestEntry.isSymbolicLink() || !manifestEntry.isFile() || (portableMode(manifestEntry) & 0o111) !== 0) {
    fail('Reviewed snapshot manifest must be a regular non-executable file.');
  }
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (error) { fail(`Invalid reviewed snapshot manifest: ${error.message}`); }
  if (!exactKeys(manifest, ['version', 'skills']) || manifest.version !== 1
      || !manifest.skills || typeof manifest.skills !== 'object' || Array.isArray(manifest.skills)) {
    fail('Invalid reviewed snapshot manifest.');
  }
  const names = Object.keys(manifest.skills).sort();
  const expectedNames = [...reviewedSnapshotNames].sort();
  if (names.join('\0') !== expectedNames.join('\0')) fail('Invalid reviewed snapshot manifest skill inventory.');
  const selfSources = sources.filter((source) => source.repo === reviewedSnapshotRepo);
  if (selfSources.length !== 1) fail('Reviewed snapshots require exactly one its-nix/kit source.');
  const [candidate] = selfSources;
  if (candidate.ref !== reviewedSnapshotRef) fail('Reviewed snapshot source uses the wrong immutable ref.');
  if (candidate.skills.length !== expectedNames.length
      || [...candidate.skills].sort().join('\0') !== expectedNames.join('\0')) {
    fail('Reviewed snapshot source must contain exactly the approved skill inventory.');
  }
  const reviewedOwners = sources.filter((source) =>
    source.skills.some((name) => reviewedSnapshotNames.includes(name)));
  if (reviewedOwners.length !== 1 || reviewedOwners[0] !== candidate) {
    fail('Reviewed skill names must belong only to the approved its-nix/kit source.');
  }
  for (const name of names) {
    const skill = manifest.skills[name];
    if (!exactKeys(skill, ['files']) || !skill.files || typeof skill.files !== 'object' || Array.isArray(skill.files)
        || !Object.hasOwn(skill.files, 'SKILL.md')) fail(`Invalid reviewed snapshot manifest entry: ${name}.`);
    for (const [relative, digest] of Object.entries(skill.files)) {
      const parts = relative.split('/');
      if (!relative || relative.includes('\\') || parts.some((part) => !part || part === '.' || part === '..')
          || path.posix.normalize(relative) !== relative || relative.startsWith('/') || relative.startsWith('../')
          || !/^[a-f0-9]{64}$/.test(digest)) fail(`Invalid reviewed snapshot manifest entry: ${name}.`);
    }
  }
  return { manifest, names: new Set(names) };
}

function validateReviewedSnapshot(directory, name, reviewed, { published = false, pathRoot } = {}) {
  const approved = reviewed?.manifest.skills[name];
  if (!approved) fail(`Missing reviewed snapshot manifest entry: ${name}.`);
  if (!pathRoot) fail(`Missing containment root for reviewed snapshot validation: ${name}.`);
  assertNoSymlinkPath(pathRoot, directory, `reviewed snapshot path for ${name}`, { allowMissing: false });
  const rootEntry = lstat(directory);
  if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink()) fail(`Reviewed snapshot missing or unsafe: ${name}.`);
  const expectedFiles = Object.keys(approved.files).sort();
  const expectedDirectories = new Set();
  for (const relative of expectedFiles) {
    let parent = path.posix.dirname(relative);
    while (parent !== '.') { expectedDirectories.add(parent); parent = path.posix.dirname(parent); }
  }
  const actualFiles = [];
  function visit(current, relative = '') {
    for (const entryName of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, entryName);
      const child = relative ? `${relative}/${entryName}` : entryName;
      const entry = fs.lstatSync(absolute);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (!expectedDirectories.has(child)) fail(`Reviewed snapshot has unexpected directory: ${name}/${child}.`);
        visit(absolute, child);
      } else if (entry.isFile() && !entry.isSymbolicLink()) {
        const mode = portableMode(entry);
        if (published && mode !== 0o644) {
          fail(`Published reviewed snapshot file must use portable mode 0644: ${name}/${child}.`);
        }
        if (!published && (mode & 0o111) !== 0) {
          fail(`Reviewed snapshot source file must not be executable: ${name}/${child}.`);
        }
        actualFiles.push(child);
        const expected = approved.files[child];
        const actual = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
        if (!expected || actual !== expected) fail(`Reviewed snapshot hash mismatch: ${name}/${child}.`);
      } else fail(`Reviewed snapshot must contain regular files only: ${name}/${child}.`);
    }
  }
  visit(directory);
  if (actualFiles.join('\0') !== expectedFiles.join('\0')) fail(`Reviewed snapshot file inventory mismatch: ${name}.`);
  const document = fs.readFileSync(path.join(directory, 'SKILL.md'), 'utf8');
  const lines = document.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 2 || !lines.slice(1, end).includes(`name: ${name}`)) {
    fail(`Reviewed snapshot SKILL.md name mismatch: ${name}.`);
  }
}

function normalizeReviewedFileModes(directory) {
  for (const entryName of fs.readdirSync(directory)) {
    const absolute = path.join(directory, entryName);
    const entry = fs.lstatSync(absolute);
    if (entry.isDirectory() && !entry.isSymbolicLink()) normalizeReviewedFileModes(absolute);
    else if (entry.isFile() && !entry.isSymbolicLink()) fs.chmodSync(absolute, 0o644);
    else fail(`Reviewed snapshot must contain regular files only: ${absolute}.`);
  }
}

function validateReviewedCache(skillsRoot, reviewed) {
  if (!reviewed) return;
  for (const name of reviewed.names) {
    const directory = path.join(skillsRoot, name);
    if (lstat(directory)) validateReviewedSnapshot(directory, name, reviewed, { published: true, pathRoot: root });
  }
}

function readLock() {
  assertRepositoryMutationPath(lockPath, 'integrity lock', { includeTarget: false });
  if (!lstat(lockPath)) return null;
  if (lstat(lockPath).isSymbolicLink() || !lstat(lockPath).isFile()) fail('Unsafe integrity lock path.');
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (!exactKeys(lock, ['version', 'skills']) || lock.version !== 2
        || !lock.skills || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) fail('Invalid integrity lock format.');
    for (const [name, entry] of Object.entries(lock.skills)) {
      const ordinary = exactKeys(entry, ['repo', 'ref', 'sha256']);
      const scoped = exactKeys(entry, ['repo', 'ref', 'path', 'sha256']);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || (!ordinary && !scoped)
          || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo) || !/^[a-f0-9]{40}$/.test(entry.ref)
          || (scoped && !validRepositoryPath(entry.path))
          || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail('Invalid integrity lock format.');
    }
    return lock;
  } catch (error) {
    if (error.message === 'Invalid integrity lock format.') throw error;
    fail(`Invalid integrity lock: ${error.message}`);
  }
}

const sameProvenance = (entry, source) => entry.repo === source.repo && entry.ref === source.ref
  && (entry.path ?? null) === (source.path ?? null);

// Finds unmodified cached skills whose source moved in sources.json, for example after a merged pin update.
function outdatedSkills(names, sourceBySkill, skillsRoot, lock) {
  return names.filter((name) => {
    const entry = lock?.skills[name];
    if (!entry || sameProvenance(entry, sourceBySkill.get(name))) return false;
    const directory = path.join(skillsRoot, name);
    const { repo } = sourceBySkill.get(name);
    if (repo !== entry.repo) fail(`Provenance mismatch: ${name} now comes from ${repo} instead of ${entry.repo}. Review it, move ${directory} aside and rerun.`);
    validateSkillTree(directory, name);
    dropPythonCaches(directory, entry.sha256);
    if (directoryHash(directory) !== entry.sha256) fail(`Content hash mismatch for ${name}: its source moved, but the cached skill was edited. Move ${directory} aside and rerun.`);
    return true;
  });
}

function validateIntegrity(names, sourceBySkill, skillsRoot, lock) {
  assertRepositoryMutationPath(path.join(root, '.agents'), 'cache ancestor');
  assertRepositoryMutationPath(skillsRoot, 'cache root');
  if (!lock) fail(`Missing integrity/provenance lock ${lockPath}. Remove untrusted cached skills and fetch them online.`);
  for (const name of names) {
    const source = sourceBySkill.get(name);
    const entry = lock.skills[name];
    if (!entry) fail(`Missing integrity lock entry for ${name}.`);
    if (!sameProvenance(entry, source)) fail(`Integrity/provenance metadata mismatch for ${name}: expected ${sourceLabel(source)}.`);
    const directory = path.join(skillsRoot, name);
    validateSkillTree(directory, name);
    dropPythonCaches(directory, entry.sha256);
    const actual = directoryHash(directory);
    if (entry.sha256 !== actual) fail(`Content hash mismatch for ${name}: cached skill does not match its integrity lock.`);
  }
}

function syncDirectory(directory) {
  try { const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR'].includes(error.code)) throw error; }
}

function pathIdentity(target, { fingerprint = false } = {}) {
  let stat;
  try { stat = fs.lstatSync(target, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const type = stat.isDirectory() ? 'directory' : stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'file' : 'other';
  const identity = { dev: stat.dev.toString(), ino: stat.ino.toString(), type };
  // A nonzero birth time is stable across rename and distinguishes inode
  // generations on filesystems that expose it. Directory ctime is omitted
  // because populating the directory changes it before publication.
  if (stat.birthtimeNs > 0n) identity.birthtimeNs = stat.birthtimeNs.toString();
  if (type !== 'directory') identity.ctimeNs = stat.ctimeNs.toString();
  if (fingerprint) {
    if (type === 'symlink') identity.linkTarget = fs.readlinkSync(target);
    else if (type === 'file') {
      const bytes = fs.readFileSync(target);
      identity.mode = Number(stat.mode & 0o777n);
      identity.size = stat.size.toString();
      identity.sha256 = createHash('sha256').update(bytes).digest('hex');
    } else if (type === 'directory') identity.treeSha256 = directoryHash(target);
  }
  return identity;
}

function identityMatches(actual, expected) {
  if (!actual || !expected || actual.dev !== expected.dev || actual.ino !== expected.ino || actual.type !== expected.type) return false;
  for (const field of ['birthtimeNs', 'ctimeNs', 'linkTarget', 'mode', 'size', 'sha256', 'treeSha256']) {
    if (Object.hasOwn(expected, field) && actual[field] !== expected[field]) return false;
  }
  return true;
}

function sameIdentity(target, expected) {
  if (!expected) return false;
  const fingerprint = ['linkTarget', 'mode', 'size', 'sha256', 'treeSha256'].some((field) => Object.hasOwn(expected, field));
  try { return identityMatches(pathIdentity(target, { fingerprint }), expected); }
  catch { return false; }
}

function plannedRenameIdentity(target) {
  const identity = pathIdentity(target, { fingerprint: true });
  if (!identity) fail(`Planned rename source disappeared: ${target}`);
  const { ctimeNs: _ctimeNs, ...stable } = identity;
  return stable;
}

const assertRepositoryParent = (target, label) => assertRepositoryMutationPath(target, label, { includeTarget: false });

function atomicWrite(file, contents, label, assertPath = assertRepositoryParent, mode = 0o600, assertUnchanged = () => {}) {
  assertPath(file, label);
  const temporary = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    assertPath(temporary, `${label} temporary`);
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.fchmodSync(fd, mode); fs.writeFileSync(fd, contents); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    assertPath(file, label);
    assertUnchanged();
    fs.renameSync(temporary, file);
    syncDirectory(path.dirname(file));
  } finally {
    if (lstat(temporary) && !lstat(temporary).isSymbolicLink()) fs.rmSync(temporary, { force: true });
  }
}

function writeLock(lock) { atomicWrite(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'integrity lock'); }
function writeJournal(journal) { atomicWrite(journalPath, `${JSON.stringify(journal, null, 2)}\n`, 'transaction journal'); }

function newJournal(previousLock) {
  const journal = { version: 1, token: randomBytes(16).toString('hex'), previousLock, lockIdentity: null, objects: [], retired: [] };
  writeJournal(journal);
  return journal;
}

function recordPlannedObject(journal, base, target, identity) {
  const object = { base: path.resolve(base), path: path.resolve(target), identity };
  journal.objects.push(object);
  writeJournal(journal);
  return object;
}

function createOwnedObject(journal, base, target, create) {
  // Publish the intent first so recovery accepts a crash before creation. A
  // null identity is deliberately non-removable until this process observes
  // the created object and durably refreshes the journal.
  const object = recordPlannedObject(journal, base, target, null);
  let identity = null;
  try {
    create();
    identity = pathIdentity(target);
    if (!identity) fail(`Created transaction object disappeared before it could be journaled: ${target}`);
    object.identity = identity;
    writeJournal(journal);
    return identity;
  } catch (error) {
    // A write/fsync/close failure may happen after open('wx') created the
    // object but before create() returned. Capture a strong current identity
    // in that case and remove only that exact object on this normal unwind.
    let cleanupIdentity = null;
    try { cleanupIdentity = pathIdentity(target, { fingerprint: true }); } catch {}
    if (cleanupIdentity && (!identity || identityMatches(cleanupIdentity, identity))
        && sameIdentity(target, cleanupIdentity)) {
      fs.rmSync(target, { recursive: cleanupIdentity.type === 'directory', force: true });
      syncDirectory(path.dirname(target));
    }
    throw error;
  }
}

// Moves a cached skill aside so recovery can put it back. The intent is journaled before the move.
function retireCached(journal, target, expectedHash) {
  dropPythonCaches(target, expectedHash);
  const identity = plannedRenameIdentity(target);
  // The fetch took a while; an edit made meanwhile must not be replaced.
  if (identity.treeSha256 !== expectedHash) fail(`Content hash mismatch for ${path.basename(target)}: it changed while its new revision was fetched. Move it aside and rerun.`);
  const object = { path: path.resolve(target), backup: path.join(root, `.nixkit-fetch-${randomBytes(8).toString('hex')}`), identity };
  assertRepositoryMutationPath(object.path, 'cache replacement');
  journal.retired.push(object);
  writeJournal(journal);
  fs.renameSync(object.path, object.backup); syncDirectory(path.dirname(object.path)); syncDirectory(root);
  maybeCrash('after-cache-retire');
}

// A changed copy in the way is the user's edit, so it moves to a folder that no cleanup touches.
function keepEdited(target) {
  const name = path.basename(target);
  const kept = path.join(root, `.nixkit-kept-${name}-${randomBytes(4).toString('hex')}`);
  fs.renameSync(target, kept); syncDirectory(root); syncDirectory(path.dirname(target));
  console.error(`kept your edited copy of ${name} at ${kept}`);
}

function restoreRetired(object) {
  if (!exactKeys(object, ['path', 'backup', 'identity']) || !isContained(path.join(root, '.agents/skills'), object.path)
      || path.dirname(object.backup) !== root || !/^\.nixkit-fetch-[a-f0-9]{16}$/.test(path.basename(object.backup))) fail('Invalid transaction journal object.');
  // No backup means that the move never happened.
  if (!lstat(object.backup)) return;
  assertRepositoryMutationPath(object.path, 'cache recovery');
  // An edit inside the old copy is the user's, so only the folder itself must match.
  const { treeSha256: _treeSha256, ...folder } = object.identity;
  if (!sameIdentity(object.backup, folder)) fail(`Cannot restore ${object.path}; its previous copy is kept at ${object.backup}. Move ${object.path} aside and rerun.`);
  if (lstat(object.path)) keepEdited(object.path);
  fs.renameSync(object.backup, object.path); syncDirectory(root); syncDirectory(path.dirname(object.path));
}

function removeOwnedObject(object) {
  if (!isContained(object.base, object.path)) fail(`Unsafe recovery path outside recorded root: ${object.path}`);
  assertNoSymlinkPath(object.base, object.path, 'transaction recovery path', { includeTarget: false });
  if (!object.identity) return false;
  if (!sameIdentity(object.path, object.identity)) return false;
  fs.rmSync(object.path, { recursive: object.identity.type === 'directory', force: true });
  syncDirectory(path.dirname(object.path));
  return true;
}

function recoverTransaction() {
  assertRepositoryMutationPath(journalPath, 'transaction journal', { includeTarget: false });
  if (!lstat(journalPath)) return;
  if (lstat(journalPath).isSymbolicLink() || !lstat(journalPath).isFile()) fail('Unsafe transaction journal.');
  let journal;
  try { journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')); } catch (error) { fail(`Invalid transaction journal: ${error.message}`); }
  // Journals written before pins could move have no retired list.
  const retired = journal?.retired ?? [];
  if (!exactKeys({ ...journal, retired }, ['version', 'token', 'previousLock', 'lockIdentity', 'objects', 'retired']) || journal.version !== 1
      || !Array.isArray(retired) || !/^[a-f0-9]{32}$/.test(journal.token) || !Array.isArray(journal.objects)
      || (journal.previousLock !== null && typeof journal.previousLock !== 'string')) fail('Invalid transaction journal format.');
  for (const object of [...journal.objects].reverse()) {
    if (!exactKeys(object, ['base', 'path', 'identity']) || (object.identity !== null && typeof object.identity !== 'object')) fail('Invalid transaction journal object.');
    removeOwnedObject(object);
  }
  for (const object of retired) restoreRetired(object);
  if (journal.lockIdentity && sameIdentity(lockPath, journal.lockIdentity)) {
    if (journal.previousLock === null) fs.rmSync(lockPath, { force: true });
    else atomicWrite(lockPath, journal.previousLock, 'integrity lock');
  }
  assertRepositoryMutationPath(journalPath, 'transaction journal', { includeTarget: false });
  fs.rmSync(journalPath, { force: true });
  syncDirectory(root);
}

function processStartIdentity(pid) {
  try {
    const fields = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').trim().split(' ');
    return fields.length > 21 ? fields[21] : null;
  } catch { return null; }
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

export function guardIsActive(owner, {
  isProcessAlive = processAlive,
  getProcessStartIdentity = processStartIdentity,
} = {}) {
  if (!owner || !Number.isSafeInteger(owner.pid) || typeof owner.token !== 'string' || typeof owner.createdAt !== 'number'
      || (owner.processStart !== null && typeof owner.processStart !== 'string')) return false;
  if (!isProcessAlive(owner.pid)) return false;
  const currentStart = getProcessStartIdentity(owner.pid);
  return owner.processStart === null || currentStart === null || owner.processStart === currentStart;
}

function safelyUnlinkGuard(observedText, observedIdentity) {
  assertRepositoryMutationPath(lockGuardPath, 'interprocess guard', { includeTarget: false });
  try {
    if (!sameIdentity(lockGuardPath, observedIdentity)) return false;
    if (fs.readFileSync(lockGuardPath, 'utf8') !== observedText) return false;
    fs.unlinkSync(lockGuardPath); syncDirectory(root); return true;
  } catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

function withLockGuard(callback) {
  assertRepositoryMutationPath(lockGuardPath, 'interprocess guard', { includeTarget: false });
  const token = randomBytes(16).toString('hex');
  const owner = { pid: process.pid, processStart: processStartIdentity(process.pid), token, createdAt: Date.now() };
  let fd;
  let ownedIdentity;
  for (let attempt = 0; attempt < 3000; attempt++) {
    try {
      assertRepositoryMutationPath(lockGuardPath, 'interprocess guard', { includeTarget: false });
      fd = fs.openSync(lockGuardPath, 'wx', 0o600);
      fs.writeFileSync(fd, `${JSON.stringify(owner)}\n`); fs.fsyncSync(fd); syncDirectory(root);
      ownedIdentity = pathIdentity(lockGuardPath);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let observedText = ''; let observed = null; let observedIdentity = null; let ageMs = 0;
      try {
        observedText = fs.readFileSync(lockGuardPath, 'utf8');
        observed = JSON.parse(observedText); observedIdentity = pathIdentity(lockGuardPath);
        ageMs = Date.now() - fs.statSync(lockGuardPath).mtimeMs;
      } catch {
        try { observedIdentity = pathIdentity(lockGuardPath); ageMs = Date.now() - fs.statSync(lockGuardPath).mtimeMs; } catch {}
      }
      const validOwner = observed && Number.isSafeInteger(observed.pid) && typeof observed.token === 'string'
        && typeof observed.createdAt === 'number' && Object.hasOwn(observed, 'processStart')
        && (observed.processStart === null || typeof observed.processStart === 'string');
      const stale = validOwner ? !guardIsActive(observed) : ageMs > guardMaximumAgeMs;
      if (stale) safelyUnlinkGuard(observedText, observedIdentity);
      else Atomics.wait(sleepBuffer, 0, 0, 10);
    }
  }
  if (fd === undefined) fail('Timed out waiting for the skill integrity lock.');
  try { recoverTransaction(); return callback(); }
  finally {
    try { fs.closeSync(fd); }
    finally {
      try {
        const text = fs.readFileSync(lockGuardPath, 'utf8');
        const current = JSON.parse(text);
        if (current.token === token) safelyUnlinkGuard(text, ownedIdentity);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

function maybeCrash(point) {
  if (process.env.NIXKIT_TEST_CRASH === point) process.kill(process.pid, 'SIGKILL');
}

function maybeIoError(point) {
  if (process.env.NIXKIT_TEST_ERROR === point) {
    const error = new Error(`Injected I/O failure at ${point}`);
    error.code = 'EIO';
    throw error;
  }
}

function ensureRepositoryDirectory(directory) {
  assertRepositoryMutationPath(directory, 'cache directory');
  const relative = path.relative(root, directory);
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (!lstat(current)) fs.mkdirSync(current);
    assertDirectoryNotLink(current, 'cache directory');
  }
}

function publishLock(lock, journal) {
  assertRepositoryMutationPath(lockPath, 'integrity lock', { includeTarget: false });
  const temporary = `${lockPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  let fd;
  createOwnedObject(journal, root, temporary, () => {
    fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      maybeIoError('lock-temp-after-open');
      fs.writeFileSync(fd, `${JSON.stringify(lock, null, 2)}\n`); fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  });
  journal.lockIdentity = plannedRenameIdentity(temporary);
  writeJournal(journal);
  assertRepositoryMutationPath(lockPath, 'integrity lock', { includeTarget: false });
  fs.renameSync(temporary, lockPath); syncDirectory(root);
  maybeCrash('after-lock-rename-before-journal-update');
  journal.lockIdentity = pathIdentity(lockPath, { fingerprint: true }); writeJournal(journal);
}

function preflightDestinations(links, copies, sourceDirectories, lock, reviewed) {
  for (const [source, destination] of links) checkLink(source, destination);
  for (const [source, destination, name] of copies) {
    const candidate = sourceDirectories.get(name) ?? source;
    checkHermesCopy(candidate, destination, lock.skills[name].sha256, name, reviewed);
  }
}

function fetchMissing(names, selectedSources, sourceBySkill, skillsRoot, links, copies, reviewed) {
  assertRepositoryMutationPath(path.join(root, '.agents'), 'cache ancestor');
  assertRepositoryMutationPath(skillsRoot, 'cache root');
  const reviewedNames = names.filter((name) => reviewed?.names.has(name));
  // Validate trusted checkout inputs and any existing reviewed cache before
  // creating a transaction journal or changing cache, lock, or destinations.
  for (const name of reviewedNames) {
    validateReviewedSnapshot(path.join(root, 'skills', name), name, reviewed, { pathRoot: root });
  }
  const existing = names.filter((name) => lstat(path.join(skillsRoot, name)));
  validateReviewedCache(skillsRoot, reviewed);
  let lock = readLock();
  const outdated = outdatedSkills(existing.filter((name) => !reviewed?.names.has(name)), sourceBySkill, skillsRoot, lock);
  const current = existing.filter((name) => !outdated.includes(name));
  if (current.length) validateIntegrity(current, sourceBySkill, skillsRoot, lock);
  const missing = names.filter((name) => !current.includes(name));
  const externalMissing = missing.filter((name) => !reviewed?.names.has(name));
  if (options.offline && externalMissing.length) fail(`Offline skill files missing or outdated: ${externalMissing.join(', ')}. Their provenance does not match sources.json.`);

  const previousLock = lstat(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null;
  const journal = newJournal(previousLock);
  let staging = null;
  const sourceDirectories = new Map(names.map((name) => [name, path.join(skillsRoot, name)]));
  try {
    if (missing.length) {
      if (externalMissing.length && !available('npx')) fail('Fetching missing skills requires npx. Install npm, or populate and validate the cache before using --offline.');
      assertRepositoryMutationPath(root, 'fetch staging root', { allowMissing: false });
      staging = path.join(root, `.nixkit-fetch-${randomBytes(8).toString('hex')}`);
      createOwnedObject(journal, root, staging, () => fs.mkdirSync(staging, { mode: 0o700 }));
      assertRepositoryMutationPath(staging, 'fetch staging directory', { allowMissing: false });
      for (const name of missing.filter((entry) => reviewed?.names.has(entry))) {
        const source = path.join(root, 'skills', name);
        validateReviewedSnapshot(source, name, reviewed, { pathRoot: root });
        const directory = path.join(staging, '.agents/skills', name);
        fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
        fs.cpSync(source, directory, { recursive: true, errorOnExist: true, force: false });
        normalizeReviewedFileModes(directory);
        validateReviewedSnapshot(directory, name, reviewed, { published: true, pathRoot: root });
        sourceDirectories.set(name, directory);
      }
      for (const source of selectedSources) {
        const sourceMissing = source.skills.filter((name) => externalMissing.includes(name));
        if (!sourceMissing.length) continue;
        run('npx', ['--yes', 'skills@1.7.2', 'add',
          `https://github.com/${source.repo}/tree/${source.ref}${source.path ? `/${source.path}` : ''}`, '--skill', ...sourceMissing,
          '--agent', 'codex', '--yes', '--copy'], staging);
        assertNoSymlinkPath(staging, path.join(staging, '.agents'), 'fetch staging ancestor');
        assertNoSymlinkPath(staging, path.join(staging, '.agents/skills'), 'fetch staging skills root');
        for (const name of sourceMissing) {
          const directory = path.join(staging, '.agents/skills', name);
          if (!lstat(directory)) fail(`Upstream installer did not supply: ${name}`);
          validateSkillTree(directory, name);
          sourceDirectories.set(name, directory);
        }
      }
      // An external fetcher shares only private staging, never canonical state;
      // revalidate local copies in case it attempted to alter approved bytes.
      for (const name of missing.filter((entry) => reviewed?.names.has(entry))) {
        validateReviewedSnapshot(sourceDirectories.get(name), name, reviewed, { published: true, pathRoot: root });
      }
    }

    const prospective = lock ? structuredClone(lock) : { version: 2, skills: {} };
    for (const name of missing) {
      const source = sourceBySkill.get(name);
      const staged = sourceDirectories.get(name);
      if (reviewed?.names.has(name)) validateReviewedSnapshot(staged, name, reviewed, { published: true, pathRoot: root });
      else validateSkillTree(staged, name);
      prospective.skills[name] = {
        repo: source.repo,
        ref: source.ref,
        ...(source.path ? { path: source.path } : {}),
        sha256: directoryHash(staged),
      };
    }
    for (const name of names) {
      const source = sourceBySkill.get(name); const entry = prospective.skills[name];
      if (!entry || !sameProvenance(entry, source)) fail(`Integrity/provenance metadata mismatch for ${name}.`);
      if (reviewed?.names.has(name)) validateReviewedSnapshot(sourceDirectories.get(name), name, reviewed, { published: true, pathRoot: root });
      else validateSkillTree(sourceDirectories.get(name), name);
      if (directoryHash(sourceDirectories.get(name)) !== entry.sha256) fail(`Content hash mismatch for ${name}.`);
    }

    // Local sources are committed repository trees, not cache/lock entries.
    // Their in-memory hashes drive the same destination preflight/copy checks.
    const destinationLock = structuredClone(prospective);
    for (const [source, , name] of copies) {
      if (!destinationLock.skills[name]) destinationLock.skills[name] = { sha256: directoryHash(source) };
    }
    // All known destination conflicts are rejected against the private staged
    // bytes before the canonical cache or integrity lock can change.
    preflightDestinations(links, copies, sourceDirectories, destinationLock, reviewed);

    try {
      if (missing.length) {
        ensureRepositoryDirectory(skillsRoot);
        for (const name of missing) {
          const destination = path.join(skillsRoot, name);
          if (outdated.includes(name)) retireCached(journal, destination, lock.skills[name].sha256);
          if (lstat(destination)) fail(`Cache destination appeared during serialized publication: ${name}`);
          const staged = sourceDirectories.get(name);
          recordPlannedObject(journal, root, destination, plannedRenameIdentity(staged));
          assertRepositoryMutationPath(destination, 'cache publication', { includeTarget: false });
          fs.renameSync(staged, destination); syncDirectory(skillsRoot);
          // The journal keeps the identity of the staged copy: an edit saved from here on is the user's.
          if (process.env.NIXKIT_TEST_EDIT === destination) fs.writeFileSync(path.join(destination, 'SKILL.md'), 'edited\n');
          sourceDirectories.set(name, destination);
          if (reviewed?.names.has(name)) {
            validateReviewedSnapshot(destination, name, reviewed, { published: true, pathRoot: root });
            if (directoryHash(destination) !== prospective.skills[name].sha256) {
              fail(`Published reviewed cache hash mismatch: ${name}.`);
            }
          }
          maybeCrash('after-cache-publish');
        }
        publishLock(prospective, journal);
        maybeCrash('after-lock-publish');
      }
      validateIntegrity(names, sourceBySkill, skillsRoot, prospective);
      return { lock: prospective, destinationLock, journal };
    } catch (error) {
      recoverTransaction();
      throw error;
    }
  } finally {
    if (staging && lstat(staging) && !lstat(staging).isSymbolicLink()) fs.rmSync(staging, { recursive: true, force: true });
  }
}

function checkHermesCopy(source, destination, expectedHash, name, reviewed) {
  checkSafeDestination(destination);
  const entry = lstat(destination);
  if (!entry) return;
  if (entry.isDirectory() && !entry.isSymbolicLink() && lstat(path.join(destination, 'SKILL.md'))?.isFile()) {
    try {
      if (reviewed?.names.has(name)) {
        validateReviewedSnapshot(destination, name, reviewed, { published: true, pathRoot: options.prefix });
      }
      else validateSkillTree(destination, name);
      if (directoryHash(destination) === expectedHash) return;
    } catch {}
  }
  fail(`Refusing to replace ${destination}. Hermes skill destinations must be absent or identical copied directories.`);
}

function commitDestinations(links, copies, lock, journal, reviewed) {
  try {
    // Validate the entire selected set immediately before the first mutation.
    for (const [source, destination] of links) checkLink(source, destination);
    for (const [source, destination, name] of copies) {
      checkHermesCopy(source, destination, lock.skills[name].sha256, name, reviewed);
    }

    for (const [source, destination] of links) {
      if (lstat(destination)) continue;
      const parent = path.dirname(destination);
      ensureSafeDirectory(parent);
      checkLink(source, destination);
      const temporary = path.join(parent, `.nixkit-link-${process.pid}-${randomBytes(6).toString('hex')}`);
      checkSafeDestination(temporary);
      createOwnedObject(journal, options.prefix, temporary, () => fs.symlinkSync(source, temporary));
      const planned = recordPlannedObject(journal, options.prefix, destination, plannedRenameIdentity(temporary));
      checkLink(source, destination);
      checkSafeDestination(destination);
      fs.renameSync(temporary, destination); syncDirectory(parent);
      planned.identity = pathIdentity(destination, { fingerprint: true }); writeJournal(journal);
      if (!sameIdentity(destination, planned.identity)) fail(`Destination identity changed during link commit: ${destination}`);
    }
    for (const [source, destination, name] of copies) {
      const expectedHash = lock.skills[name].sha256;
      checkHermesCopy(source, destination, expectedHash, name, reviewed);
      if (lstat(destination)) continue;
      const parent = path.dirname(destination);
      ensureSafeDirectory(parent);
      if (reviewed?.names.has(name)) {
        validateReviewedSnapshot(source, name, reviewed, { published: true, pathRoot: root });
      }
      else validateSkillTree(source, name);
      if (directoryHash(source) !== expectedHash) fail(`Content hash mismatch for ${name} before staging destination copy.`);
      const stage = path.join(parent, `.nixkit-stage-${name}-${process.pid}-${randomBytes(6).toString('hex')}`);
      checkSafeDestination(stage);
      createOwnedObject(journal, options.prefix, stage, () => fs.mkdirSync(stage, { mode: 0o700 }));
      fs.chmodSync(stage, portableMode(fs.lstatSync(source)));
      for (const entry of fs.readdirSync(source)) {
        fs.cpSync(path.join(source, entry), path.join(stage, entry), {
          recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
        });
      }
      if (reviewed?.names.has(name)) {
        normalizeReviewedFileModes(stage);
        validateReviewedSnapshot(stage, name, reviewed, { published: true, pathRoot: options.prefix });
      } else validateSkillTree(stage, name);
      if (directoryHash(stage) !== expectedHash) fail(`Staged copy hash mismatch for ${name}; cached bytes changed during copy.`);
      checkHermesCopy(source, destination, expectedHash, name, reviewed);
      if (reviewed?.names.has(name)) {
        validateReviewedSnapshot(stage, name, reviewed, { published: true, pathRoot: options.prefix });
      }
      else validateSkillTree(stage, name);
      if (directoryHash(stage) !== expectedHash) fail(`Staged copy hash mismatch for ${name} before commit.`);
      const planned = recordPlannedObject(journal, options.prefix, destination, plannedRenameIdentity(stage));
      checkSafeDestination(destination);
      fs.renameSync(stage, destination); syncDirectory(parent);
      planned.identity = pathIdentity(destination, { fingerprint: true }); writeJournal(journal);
      maybeCrash('after-destination-commit');
      checkSafeDestination(destination);
      if (!sameIdentity(destination, planned.identity)) fail(`Destination identity changed during Hermes commit: ${destination}`);
      if (reviewed?.names.has(name)) {
        validateReviewedSnapshot(destination, name, reviewed, { published: true, pathRoot: options.prefix });
      }
      else validateSkillTree(destination, name);
      if (directoryHash(destination) !== expectedHash) fail(`Final Hermes destination hash mismatch for ${name}.`);
    }
  } catch (error) {
    recoverTransaction();
    throw error;
  }
}

function finishTransaction(journal) {
  assertRepositoryMutationPath(journalPath, 'transaction journal', { includeTarget: false });
  if (lstat(journalPath)) {
    const current = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    if (current.token !== journal.token) fail('Transaction journal ownership changed before commit.');
    fs.unlinkSync(journalPath); syncDirectory(root);
    // The install is committed, so the replaced copies are no longer needed for recovery.
    for (const { path: target, backup, identity } of journal.retired) {
      if (sameIdentity(backup, identity)) fs.rmSync(backup, { recursive: true, force: true });
      else console.error(`kept ${backup}: the old copy of ${path.basename(target)} changed during the update; recover your edit from it.`);
    }
  }
}

function checkProjectLink(destination, relative) {
  assertRepositoryMutationPath(destination, 'project skill link', { includeTarget: false });
  const entry = lstat(destination);
  if (!entry) return;
  if (entry.isSymbolicLink() && fs.readlinkSync(destination) === relative) return;
  fail(`Refusing to replace ${destination}. Keep it, or move it aside yourself before installing this link.`);
}

function commitProjectLinks(planned, journal) {
  for (const item of planned) checkProjectLink(item.destination, item.relative);
  for (const item of planned) {
    if (!lstat(item.target)) fail(`Project skill is not in the checkout: ${item.target}`);
    if (lstat(item.destination)) continue;
    const parent = path.dirname(item.destination);
    ensureRepositoryDirectory(parent);
    checkProjectLink(item.destination, item.relative);
    const temporary = path.join(parent, `.nixkit-link-${process.pid}-${randomBytes(6).toString('hex')}`);
    assertRepositoryMutationPath(temporary, 'project skill link temporary', { includeTarget: false });
    createOwnedObject(journal, root, temporary, () => fs.symlinkSync(item.relative, temporary));
    const plannedObject = recordPlannedObject(journal, root, item.destination, plannedRenameIdentity(temporary));
    checkProjectLink(item.destination, item.relative);
    assertRepositoryMutationPath(item.destination, 'project skill link', { includeTarget: false });
    fs.renameSync(temporary, item.destination); syncDirectory(parent);
    plannedObject.identity = pathIdentity(item.destination, { fingerprint: true }); writeJournal(journal);
    if (!sameIdentity(item.destination, plannedObject.identity)) fail(`Destination identity changed during project link commit: ${item.destination}`);
    if (fs.readlinkSync(item.destination) !== item.relative) fail(`Project skill link is not relative: ${item.destination}`);
  }
}

// Claude Code reads CLAUDE_CONFIG_DIR when it is set. An explicit --prefix keeps <prefix>/.claude.
function claudeDirectory() {
  const configured = process.env.CLAUDE_CONFIG_DIR;
  if (options.prefixExplicit || !configured) return path.join(options.prefix, '.claude');
  const home = path.resolve(os.homedir());
  // The prefix is the canonical home, so map the directory onto it.
  const directory = path.join(options.prefix, path.relative(home, path.resolve(configured)));
  // On a disk that ignores case, another spelling can name a folder that other agents read.
  const found = lstat(directory);
  const shared = ['.agents', '.gemini/config'].map((name) => path.join(options.prefix, name));
  return shared.find((name) => found && lstat(name)?.ino === found.ino && lstat(name).dev === found.dev) ?? directory;
}

function checkClaudeDirectory() {
  if (!isContained(options.prefix, claudeDirectory())) fail(`CLAUDE_CONFIG_DIR (${path.resolve(process.env.CLAUDE_CONFIG_DIR)}) is outside your home; pass --prefix to choose the destination.`);
}

// The directory an agent reads user skills from.
function skillDirectory(agent) {
  if (agent === 'claude-code') return path.join(claudeDirectory(), 'skills');
  if (agent === 'hermes') return path.join(options.prefix, 'skills');
  // Grok already reads ~/.agents/skills. A second link under ~/.grok/skills would shadow it.
  // AGY's app and CLI both read ~/.gemini/config/skills. The CLI-only
  // ~/.gemini/skills and ~/.gemini/antigravity-cli/skills directories take priority
  // and are not read by the app, so this installer does not write them.
  return path.join(options.prefix, agent === 'agy' ? '.gemini/config/skills' : '.agents/skills');
}

function instructionPath(agent) {
  if (agent === 'claude-code') return path.join(claudeDirectory(), 'CLAUDE.md');
  const locations = {
    codex: '.codex/AGENTS.md', opencode: '.config/opencode/AGENTS.md',
    pi: '.pi/agent/AGENTS.md',
    grok: '.grok/AGENTS.md', agy: '.gemini/AGENTS.md',
  };
  return locations[agent] ? path.join(options.prefix, locations[agent]) : null;
}

const fileText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};
const fileJson = (file) => {
  try { return JSON.parse(fileText(file)); } catch { return null; }
};

// OpenCode reads opencode.json and opencode.jsonc; write to the one in use, never to a second file.
function opencodeConfig() {
  const json = path.join(options.prefix, '.config/opencode/opencode.json');
  const jsonc = `${json}c`;
  if (lstat(json) && lstat(jsonc)) fail(`${json} and ${jsonc} both exist; merge them into one file by hand.`);
  return lstat(jsonc) ? jsonc : json;
}

const claudeRecords = () => path.join(claudeDirectory(), 'plugins/installed_plugins.json');
const grokRecords = () => path.join(options.prefix, '.grok/installed-plugins/registry.json');
const claudeRecord = () => fileJson(claudeRecords())?.plugins?.['superpowers@nixkit']?.find?.(({ scope }) => scope === 'user');
// Grok's own list of installed plugins. A plugin that is turned off stays in it.
const grokSuperpowers = () => Object.entries(fileJson(grokRecords())?.repos ?? {})
  .filter(([, repo]) => /^https:\/\/github\.com\/obra\/superpowers(?:\.git)?$/.test(repo?.kind?.url));
const grokRecord = () => grokSuperpowers()[0];

// Claude Code and Grok must uninstall before they install another commit. Keeps a copy of the plugin folder
// and of the agent's records about it, and returns the step that puts them back.
function keepInstalled(agent) {
  const claude = agent === 'claude-code';
  const found = claude ? claudeRecord() : grokRecord();
  const folder = claude ? found.installPath : path.join(path.dirname(grokRecords()), found[0]);
  const entries = claude
    ? [[claudeRecords(), 'plugins', 'superpowers@nixkit'], [path.join(claudeDirectory(), 'settings.json'), 'enabledPlugins', 'superpowers@nixkit']]
    : [[grokRecords(), 'repos', found[0]]];
  const values = entries.map(([file, group, key]) => fileJson(file)?.[group]?.[key]);
  if (typeof folder !== 'string' || !lstat(folder)?.isDirectory()) return null;
  const earlier = claude ? [] : grokSuperpowers().map(([key]) => key);
  checkSafeDestination(folder);
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-plugin-'));
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  copy(folder, path.join(store, 'plugin'));
  return {
    store,
    discard: () => fs.rmSync(store, { recursive: true, force: true }),
    restore: () => {
      // Grok names each installation, so a failed one can leave its own folder and record.
      for (const [key] of claude ? [] : grokSuperpowers().filter(([name]) => !earlier.includes(name))) {
        const json = fileJson(grokRecords());
        delete json.repos[key];
        atomicWrite(grokRecords(), `${JSON.stringify(json, null, 2)}\n`, 'plugin record', checkSafeDestination, portableMode(lstat(grokRecords())));
        const partial = path.join(path.dirname(grokRecords()), key);
        if (path.dirname(partial) !== path.dirname(grokRecords())) continue;
        checkSafeDestination(partial);
        fs.rmSync(partial, { recursive: true, force: true });
      }
      checkSafeDestination(folder);
      fs.rmSync(folder, { recursive: true, force: true });
      copy(path.join(store, 'plugin'), folder);
      entries.forEach(([file, group, key], index) => {
        if (values[index] === undefined) return;
        const json = fileJson(file) ?? {};
        json[group] = { ...json[group], [key]: values[index] };
        atomicWrite(file, `${JSON.stringify(json, null, 2)}\n`, 'plugin record', checkSafeDestination, lstat(file) ? portableMode(lstat(file)) : 0o600);
      });
    },
  };
}

function runPluginCommands(agent, commands) {
  const executes = options.apply && process.env.NIXKIT_PLUGIN_RUNNER !== 'echo';
  const kept = executes && commands.some((argv) => argv.includes('uninstall')) ? keepInstalled(agent) : null;
  let removing = false;
  try {
    for (const argv of commands) {
      removing ||= argv.includes('uninstall');
      runPluginCommand(agent, argv);
    }
  } catch (error) {
    if (kept && removing) {
      try { kept.restore(); } catch (problem) {
        error.message += `; could not put the earlier Superpowers back for ${agent} (${problem.message}). Its copy is in ${kept.store}`;
        throw error;
      }
      error.message += `; put the earlier Superpowers back for ${agent}`;
    }
    kept?.discard();
    throw error;
  }
  kept?.discard();
}

// The commit of a Git checkout, or '' when it cannot be read.
function gitHead(agent, directory) {
  if (!lstat(path.join(directory, '.git'))) return '';
  const result = spawnSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: pluginEnvironment(agent) });
  return result.status === 0 ? result.stdout.trim() : '';
}

// The Superpowers commit each agent has: null when it is not installed, '' when it is turned off or unknown.
// This only chooses the commands; it never decides that a link can go.
const pluginCommit = {
  // Codex keeps its Git checkout per version. Only Codex itself can say which version is on.
  codex: (plugin) => {
    const cache = path.join(options.prefix, '.codex/plugins/cache/nixkit/superpowers');
    const versions = lstat(cache)?.isDirectory() ? fs.readdirSync(cache) : [];
    const current = versions.filter((version) => gitHead('codex', path.join(cache, version)) === plugin.ref);
    if (!current.length) return null;
    const { stdout } = spawnSync('codex', ['plugin', 'list', '--json'], { encoding: 'utf8', env: pluginEnvironment('codex') });
    let installed = [];
    try { installed = JSON.parse(stdout).installed; } catch {}
    return installed.some(({ pluginId, version, enabled }) => pluginId === 'superpowers@nixkit' && enabled && current.includes(version)) ? plugin.ref : '';
  },
  'claude-code': () => {
    const record = claudeRecord();
    if (!record) return null;
    return fileJson(path.join(claudeDirectory(), 'settings.json'))?.enabledPlugins?.['superpowers@nixkit'] === true ? record.gitCommitSha ?? '' : '';
  },
  opencode: (plugin) => {
    const plugins = fileJson(opencodeConfig())?.plugins;
    return Array.isArray(plugins) && plugins.some((entry) => isOpencodePlugin(entry, plugin)) ? plugin.ref : null;
  },
  grok: () => {
    const found = grokRecord();
    return found ? found[1].kind.commit ?? '' : null;
  },
  agy: () => {
    const vendor = path.join(options.prefix, '.gemini/config/vendor/superpowers');
    return lstat(path.join(vendor, '.git')) ? gitHead('agy', vendor) : null;
  },
  // Hermes installs plugins into $HERMES_HOME/plugins/<manifest name>; the prefix is HERMES_HOME.
  hermes: () => {
    const directory = path.join(options.prefix, 'plugins/superpowers');
    return lstat(directory)?.isDirectory() ? gitHead('hermes', directory) : null;
  },
};

function isRetiredCopy(agent, destination, name, lock) {
  const entry = lstat(destination);
  if (!entry) return false;
  if (agent !== 'hermes') {
    return entry.isSymbolicLink()
      && path.resolve(path.dirname(destination), fs.readlinkSync(destination)) === path.join(root, '.agents/skills', name);
  }
  if (entry.isSymbolicLink() || !entry.isDirectory() || !lock?.skills[name]) return false;
  try { return directoryHash(destination) === lock.skills[name].sha256; } catch { return false; }
}

// Claude Code also reads the links that --skills puts in this checkout.
const skillDirectories = (agent) => [skillDirectory(agent), ...(agent === 'claude-code' ? [path.join(root, '.claude/skills')] : [])];

// Splits the agent's existing skill paths for plugin skills into NixKit-installed copies and the user's own.
export function retiredLinks(agent, names) {
  const lock = agent === 'hermes' ? readLock() : null;
  const remove = []; const keep = [];
  for (const destination of skillDirectories(agent).flatMap((directory) => names.map((name) => path.join(directory, name)))) {
    const name = path.basename(destination);
    if (lstat(destination)) (isRetiredCopy(agent, destination, name, lock) ? remove : keep).push(destination);
  }
  return { remove, keep };
}

function checkRetirable(destination) {
  if (isContained(root, destination)) assertRepositoryParent(destination, 'project skill link');
  else checkSafeDestination(destination);
}

function removeRetired(agent, destinations) {
  const lock = agent === 'hermes' ? readLock() : null;
  for (const destination of destinations) {
    checkRetirable(destination);
    if (!isRetiredCopy(agent, destination, path.basename(destination), lock)) fail(`${destination} changed during installation; rerun.`);
    fs.rmSync(destination, { recursive: agent === 'hermes', force: true });
    syncDirectory(path.dirname(destination));
  }
}

function keptWarning(destination) {
  const entry = lstat(destination);
  if (entry?.isSymbolicLink()) {
    const target = path.resolve(path.dirname(destination), fs.readlinkSync(destination));
    if (target.endsWith(path.join(path.sep, '.agents/skills', path.basename(destination)))) {
      return `kept ${destination}: links to another NixKit checkout (${target})`;
    }
  }
  return `kept ${destination}: not a NixKit link`;
}

function readHarnessConfig(file) {
  checkSafeDestination(file);
  const entry = lstat(file);
  if (!entry) return null;
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`Refusing to replace ${file}: it must be a regular file, not a symlink. Merge the Superpowers settings by hand.`);
  return fs.readFileSync(file, 'utf8');
}

// Returns the agent's config file, its current and new text, and any skills left to turn off by hand.
function pendingHarnessConfig(agent, plugin) {
  // Rendering from an empty config only names the agent's config file.
  const settings = {
    ...(agent === 'claude-code' && { claudeDir: claudeDirectory() }),
    ...(agent === 'opencode' && { opencodeFile: opencodeConfig() }),
  };
  const file = renderHarnessConfig(agent, null, plugin, options.prefix, settings)?.file;
  if (!file) return null;
  const current = readHarnessConfig(file);
  return { current, ...renderHarnessConfig(agent, current, plugin, options.prefix, settings) };
}

// Without --prefix, a run must stop if the agent itself would read another folder than the one NixKit writes.
function checkAgentHome(agent) {
  if (options.prefixExplicit) return;
  const homes = {
    codex: { CODEX_HOME: '.codex' }, grok: { GROK_HOME: '.grok' },
    opencode: { XDG_CONFIG_HOME: '.config', OPENCODE_CONFIG_DIR: '.config/opencode', OPENCODE_CONFIG: '.config/opencode/opencode.json' },
  };
  for (const [key, usual] of Object.entries(homes[agent] ?? {})) {
    const value = process.env[key];
    if (value && path.resolve(value) !== path.join(path.resolve(os.homedir()), usual)) fail(`${key} points at another folder (${value}); unset it for this run, or pass --prefix to choose the home.`);
  }
}

// The command must install in the home whose links and config this run changes, whatever the caller's
// environment points at. Without --prefix, Claude Code keeps the CLAUDE_CONFIG_DIR that was resolved.
function pluginEnvironment(agent) {
  const env = { ...process.env };
  // Git must act on the folder it is given, also inside a Git hook.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX']) delete env[key];
  if (agent === 'hermes') return { ...env, HERMES_HOME: options.prefix };
  env.HOME = options.prefix;
  const elsewhere = ['CODEX_HOME', 'GROK_HOME', 'XDG_CONFIG_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT'];
  if (options.prefixExplicit) elsewhere.push('CLAUDE_CONFIG_DIR', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME');
  for (const key of elsewhere) delete env[key];
  // The caller's value may be relative to another folder.
  if (env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = claudeDirectory();
  return env;
}

function runPluginCommand(agent, argv) {
  console.log(`run: ${argv.join(' ')}`);
  if (options.apply && process.env.NIXKIT_PLUGIN_RUNNER !== 'echo') execute(argv[0], argv.slice(1), root, pluginEnvironment(agent));
}

// AGY's plugin is a plain clone that NixKit pulls, so it must be that clone and nothing else.
function checkVendorClone(plugin) {
  const vendor = path.join(options.prefix, '.gemini/config/vendor', plugin.plugin.split('/').pop());
  checkSafeDestination(vendor);
  if (!lstat(vendor)) return;
  const url = `https://github.com/${plugin.plugin}`;
  const gitDirectory = path.join(vendor, '.git');
  const real = [vendor, gitDirectory].every((directory) => lstat(directory)?.isDirectory());
  const git = (...args) => spawnSync('git', ['-C', vendor, ...args], { encoding: 'utf8', env: pluginEnvironment('agy') }).stdout?.trim();
  // Git looks in the parent folders when this one is not a whole repository.
  const whole = real && git('rev-parse', '--absolute-git-dir') === fs.realpathSync(gitDirectory);
  const origin = whole && git('config', '--local', '--get', 'remote.origin.url');
  if (origin !== url && origin !== `${url}.git`) fail(`${vendor} is not a clone of ${url}; move it aside.`);
  const edited = git('status', '--porcelain', '--untracked-files=all', '--', 'skills');
  if (edited) fail(`${vendor} has local changes in skills/: ${edited.split('\n').map((line) => line.trim()).join(', ')}. Move them aside.`);
}

const shellQuoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

// Agents that read this skill directory and are not selected. Whether they have the plugin
// cannot be read safely from their config, so their shared links stay.
function waitingReaders(directory) {
  return defaultAgents.filter((reader) => !options.agents.includes(reader) && skillDirectories(reader).includes(directory));
}

// Plans every selected agent and fails, listing each problem, before anything changes.
function planPlugins(plugin) {
  const seen = new Set();
  const plans = []; const problems = [];
  const executes = options.apply && process.env.NIXKIT_PLUGIN_RUNNER !== 'echo';
  for (const agent of options.agents) {
    const { remove, keep } = retiredLinks(agent, plugin.skills);
    // Several agents share ~/.agents/skills; handle each path once.
    const kept = keep.filter((destination) => !seen.has(destination)).map(keptWarning);
    let retired = remove.filter((destination) => !seen.has(destination));
    for (const destination of [...keep, ...remove]) seen.add(destination);
    // AGY's command line loads the skills named in its personal skills.json, but its app is not confirmed yet.
    // So links in the folder AGY reads stay, also when another agent shares that folder.
    const forAgy = retired.filter((destination) => path.dirname(destination) === skillDirectory('agy'));
    kept.push(...forAgy.map((destination) => `kept ${destination}: remove it once both AGY's command line and its app list this skill from vendor/superpowers`));
    retired = retired.filter((destination) => !forAgy.includes(destination));
    retired = retired.filter((destination) => {
      const waiting = agent === 'hermes' ? [] : waitingReaders(path.dirname(destination));
      if (waiting.length) kept.push(`kept ${destination}: still used by ${waiting.join(', ')}`);
      return !waiting.length;
    });
    let commands = [];
    try { commands = pluginCommands(agent, plugin, { commit: pluginCommit[agent]?.(plugin) ?? null, prefix: options.prefix }); }
    catch (error) { problems.push(`${agent}: ${error.message}`); }
    if (executes) {
      // These two may have no command of their own here, but a missing agent never loads the plugin.
      for (const command of new Set([...commands.map(([name]) => name), ...(['opencode', 'agy'].includes(agent) ? [agent] : [])])) {
        if (!available(command)) problems.push(`${agent}: ${command} is not installed or not on PATH`);
      }
    }
    let config = null;
    try { checkAgentHome(agent); retired.forEach(checkRetirable); if (agent === 'agy') checkVendorClone(plugin); }
    catch (error) { problems.push(`${agent}: ${error.message}`); }
    try { config = pendingHarnessConfig(agent, plugin); }
    catch (error) { problems.push(`${agent}: ${error.message}`); }
    plans.push({ agent, kept, retired, commands, config });
  }
  if (problems.length) fail(`Nothing was changed. Fix these and rerun --plugins:\n  ${problems.join('\n  ')}`);
  return plans;
}

// For each agent: run the plugin commands, then write the config. Old copies go only after every
// agent has its replacement, so a failed command leaves them all working.
function installPlugins(plugin) {
  console.log(`Superpowers plugin for: ${options.agents.join(', ')}`);
  const plans = planPlugins(plugin);
  for (const { agent, kept, commands, config: planned } of plans) {
    for (const warning of kept) console.error(warning);
    runPluginCommands(agent, commands);
    // The plugin commands may have edited the same file, so render it again.
    const config = options.apply ? pendingHarnessConfig(agent, plugin) : planned;
    if (config?.manual) console.error(`${config.file} has its own skills settings. Turn these off there by hand: ${config.manual.join(', ')}`);
    if (!config || config.text === config.current) continue;
    console.log(`write: ${config.file}`);
    if (options.apply) {
      ensureSafeDirectory(path.dirname(config.file));
      const existing = lstat(config.file);
      atomicWrite(config.file, config.text, 'harness config', checkSafeDestination, existing ? portableMode(existing) : 0o600, () => {
        if (process.env.NIXKIT_TEST_EDIT === config.file) fs.writeFileSync(config.file, 'edited\n');
        if (readHarnessConfig(config.file) !== config.current) fail(`${config.file} changed while it was being updated; rerun.`);
      });
    }
  }
  for (const { agent, retired } of plans) {
    for (const destination of retired) console.log(`remove: ${destination}`);
    if (options.apply) removeRetired(agent, retired);
  }
  // Links in homes that this run did not select may still point into the checkout's cache.
  const cache = path.join(root, '.agents/skills');
  const present = plugin.skills.filter((name) => lstat(path.join(cache, name)));
  let lock = null;
  if (present.length) try { lock = readLock(); } catch { /* Then no copy counts as unchanged. */ }
  const cached = present.filter((name) => {
    try { return directoryHash(path.join(cache, name)) === lock.skills[name].sha256; } catch { return false; }
  });
  for (const name of present) if (!cached.includes(name)) console.error(`${path.join(cache, name)}: ${name} is not an unchanged NixKit copy, so check it by hand. Agents started in this checkout still find it.`);
  if (!cached.length) return;
  const directories = [...defaultAgents.flatMap(skillDirectories), path.join(options.prefix, '.claude/skills')];
  const linked = directories.some((directory) => cached.some((name) => isRetiredCopy('', path.join(directory, name), name)));
  console.error(`kept the old copies in ${cache}: ${cached.join(', ')}. Agents started in this checkout still find them. ${linked
    ? 'Links in this home still use them, so leave them for now.'
    : `When no other home links to them, remove them:\n  rm -r ${cached.map((name) => shellQuoted(path.join(cache, name))).join(' ')}`}`);
}

export const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateSources(sources) {
  const isPlugin = (source) => source && typeof source === 'object' && Object.hasOwn(source, 'plugin');
  const copies = sources.filter((source) => !isPlugin(source));
  const plugins = sources.filter(isPlugin);
  if (plugins.length > 1) fail('sources.json may have only one plugin entry.');
  for (const source of copies) {
    const github = exactKeys(source, ['repo', 'ref', 'skills']) || exactKeys(source, ['repo', 'ref', 'path', 'skills']);
    const local = exactKeys(source, ['local', 'skills']);
    if (!github && !local) fail('Each source must be exactly {repo,ref,skills}, {repo,ref,path,skills}, or {local,skills}.');
    if (!Array.isArray(source.skills) || source.skills.length === 0
        || !source.skills.every((name) => typeof name === 'string' && skillNamePattern.test(name))) fail('Invalid skill name in sources.json');
    if (github && (!/^[\w.-]+\/[\w.-]+$/.test(source.repo) || !/^[a-f0-9]{40}$/.test(source.ref)
        || (Object.hasOwn(source, 'path') && !validRepositoryPath(source.path)))) fail('Each GitHub source needs a repository, full commit SHA, and optional normalized repository path.');
    if (local) {
      if (typeof source.local !== 'string' || !source.local || path.isAbsolute(source.local)
          || path.normalize(source.local) !== source.local || source.local === '.' || source.local.startsWith(`..${path.sep}`)) fail('Local source paths must be normalized relative paths contained in the repository.');
      const localRoot = path.resolve(root, source.local);
      if (!isContained(root, localRoot)) fail('Local source path escapes the repository.');
      assertNoSymlinkPath(root, localRoot, 'local source', { allowMissing: false });
      for (const name of source.skills) validateLocalSkillTree(path.join(localRoot, name), name);
    }
  }
  let plugin = null;
  if (plugins.length) {
    plugin = plugins[0];
    if (!exactKeys(plugin, ['plugin', 'skills', 'disabled', 'ref'])) fail('The plugin entry must be exactly {plugin,skills,disabled,ref}.');
    if (plugin.plugin !== 'obra/superpowers') fail(`Unsupported plugin: ${plugin.plugin}`);
    for (const key of ['skills', 'disabled']) {
      if (!Array.isArray(plugin[key]) || !plugin[key].every((name) => typeof name === 'string' && skillNamePattern.test(name))) fail(`Invalid ${key} names in the plugin entry.`);
    }
    if (plugin.skills.length === 0 || plugin.skills.length !== new Set(plugin.skills).size) fail('Plugin skills must be a non-empty list of unique names.');
    for (const name of plugin.disabled) if (!plugin.skills.includes(name)) fail(`The disabled skill ${name} is not in skills.`);
    if (plugin.disabled.length !== new Set(plugin.disabled).size) fail('Duplicate disabled skill in the plugin entry.');
    if (typeof plugin.ref !== 'string' || !/^[a-f0-9]{40}$/.test(plugin.ref)) fail('The plugin ref must be a 40-character commit.');
    const copied = new Set(copies.flatMap((source) => source.skills));
    for (const name of plugin.skills) if (copied.has(name)) fail(`Skill ${name} is provided by both a copy entry and the plugin.`);
  }
  return { copies, plugin };
}

function main() {
  if (!parse(process.argv.slice(2))) return;
  if (Number(process.versions.node.split('.')[0]) < 24) fail('Node.js 24 or newer is required.');
  if (options.skills || options.instructions || options.plugins) initializeDestinationPrefix();
  let sources;
  try { sources = JSON.parse(fs.readFileSync(path.join(root, 'sources.json'), 'utf8')); }
  catch (error) { fail(`Invalid sources.json: ${error.message}`); }
  if (!Array.isArray(sources)) fail('sources.json must contain an array.');
  const validated = validateSources(sources);
  sources = validated.copies;
  if (options.plugins && !validated.plugin) fail('sources.json has no plugin entry for --plugins.');
  // Plugin skills install through the plugin, so copy installs skip those selectors.
  const pluginNames = new Set(validated.plugin?.skills ?? []);
  for (const name of options.selectedSkills) {
    if (pluginNames.has(name)) console.error(`${name} comes from the Superpowers plugin; use --plugins`);
  }
  const copySelected = options.selectedSkills.filter((name) => !pluginNames.has(name));
  const reviewed = readReviewedSnapshots(sources);
  for (const name of reviewed.names) {
    validateReviewedSnapshot(path.join(root, 'skills', name), name, reviewed, { pathRoot: root });
  }
  const allNames = sources.flatMap((source) => source.skills);
  if (allNames.length !== new Set(allNames).size) fail('Duplicate skill name in sources.json');
  for (const name of options.selectedSkills) if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) fail(`Malformed skill selector: ${name}`);
  if (options.selectedSkills.length !== new Set(options.selectedSkills).size) fail('Duplicate --skill selector.');
  const unknown = copySelected.filter((name) => !allNames.includes(name));
  if (unknown.length) fail(`Unknown skill: ${unknown.join(', ')}`);
  const names = options.selectedSkills.length ? copySelected : allNames;
  const selectedSet = new Set(names);
  const selectedSources = sources.map((source) => ({ ...source, skills: source.skills.filter((name) => selectedSet.has(name)) })).filter((source) => source.skills.length);
  const sourceBySkill = new Map(sources.flatMap((source) => source.skills.map((name) => [name, source])));
  const upstreamNames = names.filter((name) => !Object.hasOwn(sourceBySkill.get(name), 'local'));
  const selectedUpstreamSources = selectedSources.filter((source) => !Object.hasOwn(source, 'local'));
  const localHashes = new Map(names.filter((name) => Object.hasOwn(sourceBySkill.get(name), 'local'))
    .map((name) => [name, directoryHash(path.join(root, sourceBySkill.get(name).local, name))]));

  const skillsRoot = path.join(root, '.agents/skills');
  if (options.apply && options.skills) {
    assertRepositoryMutationPath(path.join(root, '.agents'), 'cache ancestor');
    assertRepositoryMutationPath(skillsRoot, 'cache root');
    validateReviewedCache(skillsRoot, reviewed);
  }
  const skillSourcePath = (name) => {
    const source = sourceBySkill.get(name);
    return Object.hasOwn(source, 'local') ? path.join(root, source.local, name) : path.join(skillsRoot, name);
  };
  const skillExists = (name) => lstat(path.join(skillsRoot, name, 'SKILL.md'))?.isFile() ?? false;
  if ((options.skills || options.plugins || options.instructions) && options.agents.includes('claude-code')) checkClaudeDirectory();
  const nativeAgents = options.agents.filter((agent) => agent !== 'hermes');
  const nativeDestinations = [...new Set(nativeAgents.map(skillDirectory))];
  const hermesDestination = options.agents.includes('hermes') ? path.join(options.prefix, 'skills') : null;
  const links = [];
  const copies = [];
  const skillMappings = [];
  const projectLinks = [];
  if (options.skills) {
    for (const name of names) {
      const source = sourceBySkill.get(name);
      if (Object.hasOwn(source, 'local')) {
        const sourceDirectory = path.join(root, source.local, name);
        projectLinks.push({
          destination: path.join(skillsRoot, name),
          relative: path.relative(skillsRoot, sourceDirectory),
          target: sourceDirectory,
        });
      }
      projectLinks.push({
        destination: path.join(root, '.claude/skills', name),
        relative: `../../.agents/skills/${name}`,
        target: path.join(skillsRoot, name),
      });
    }
  }
  if (options.skills) {
    for (const directory of nativeDestinations) for (const name of names) {
      const source = skillSourcePath(name); const destination = path.join(directory, name);
      if (source !== destination) { links.push([source, destination]); skillMappings.push(['Link', name, source, destination]); }
    }
    if (hermesDestination) for (const name of names) {
      const source = skillSourcePath(name); const destination = path.join(hermesDestination, name);
      copies.push([source, destination, name]); skillMappings.push(['Copy', name, source, destination]);
    }
  }
  if (options.instructions && nativeAgents.length) {
    const source = path.join(root, 'AGENTS.md');
    links.push([source, path.join(options.prefix, '.agents/AGENTS.md')]);
    for (const agent of nativeAgents) {
      const destination = instructionPath(agent);
      if (destination) links.push([source, destination]);
    }
  }

  // Read-only preflight. Ancestors are checked again when writes occur.
  for (const pair of links) checkLink(...pair);
  for (const [, destination] of copies) checkSafeDestination(destination);
  for (const item of projectLinks) checkProjectLink(item.destination, item.relative);

  if (options.apply && options.tools && !available('brew')) fail('--tools requires Homebrew on macOS or Linux. See README.md for manual alternatives.');

  console.log(options.apply ? 'Applying installation.' : 'Preview only. Add --apply to execute.');
  if (options.skills) {
    console.log(`Selected ${names.length} skill${names.length === 1 ? '' : 's'}.`);
    for (const source of selectedSources) console.log(`  Source ${sourceLabel(source)}: ${source.skills.join(', ')}`);
    const destinations = [...nativeDestinations, ...(hermesDestination ? [hermesDestination] : [])];
    console.log(`${hermesDestination && nativeDestinations.length === 0 ? 'Copy' : 'Install'} into: ${destinations.join(', ')}`);
    for (const [action, name, sourcePath, destination] of skillMappings) {
      const source = sourceBySkill.get(name);
      console.log(`  ${action} ${sourceLabel(source)} ${sourcePath} -> ${destination}`);
    }
  }

  // A plugin problem must stop a combined run before the skills or tools change anything.
  if (options.plugins) planPlugins(validated.plugin);

  const performTools = () => {
    if (!options.tools) return;
    run('brew', ['install', 'git', 'gh', 'ripgrep', 'fd', 'jq', 'uv', 'ffmpeg', 'yt-dlp']);
    run('npm', ['install', '--global', 'agent-browser@0.39.1', 'ctx7@0.8.1', '@tobilu/qmd@2.8.3', '@googleworkspace/cli@0.22.5']);
    run('uv', ['tool', 'install', '--python', '3.12', 'auto-editor==29.3.1']);
    run('agent-browser', ['install']);
  };

  if (options.instructions) console.log(`Link shared instructions for: ${nativeAgents.join(', ') || 'no supported instruction target'}`);
  if (options.apply && options.skills) {
    withLockGuard(() => {
      let transaction;
      try {
        transaction = fetchMissing(upstreamNames, selectedUpstreamSources, sourceBySkill, skillsRoot, links, copies, reviewed);
        for (const [name, sha256] of localHashes) transaction.destinationLock.skills[name] = { sha256 };
        performTools();
        validateReviewedCache(skillsRoot, reviewed);
        validateIntegrity(upstreamNames, sourceBySkill, skillsRoot, transaction.lock);
        for (const [name, expected] of localHashes) {
          const source = skillSourcePath(name);
          validateLocalSkillTree(source, name);
          if (directoryHash(source) !== expected) fail(`Local source changed during installation: ${name}. Rerun after reviewing the checkout change.`);
        }
        preflightDestinations(links, copies, new Map(), transaction.destinationLock, reviewed);
        commitDestinations(links, copies, transaction.destinationLock, transaction.journal, reviewed);
        commitProjectLinks(projectLinks, transaction.journal);
        // Still inside the transaction, so a failed plugin command also restores the skills.
        if (options.plugins) installPlugins(validated.plugin);
        finishTransaction(transaction.journal);
      } catch (error) {
        if (lstat(journalPath)) recoverTransaction();
        throw error;
      }
    });
  } else {
    performTools();
    if (options.apply && options.instructions) withLockGuard(() => {
      const journal = newJournal(lstat(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null);
      try { commitDestinations(links, [], { skills: {} }, journal, reviewed); finishTransaction(journal); }
      catch (error) { if (lstat(journalPath)) recoverTransaction(); throw error; }
    });
  }
  if (options.plugins && !(options.apply && options.skills)) {
    if (options.apply) withLockGuard(() => installPlugins(validated.plugin));
    else installPlugins(validated.plugin);
  }
  if (options.apply) console.log('Selected actions completed. Restart active agents to discover added skills.');
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    // Node records import.meta.url after resolving symlinks. argv keeps the
    // path the caller typed, so /tmp and /private/tmp must compare as the same file.
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try { main(); }
  catch (error) { console.error(`Error: ${error.message}`); process.exitCode = 1; }
}
