import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { guardIsActive } from '../install.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function hashField(hash, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  const length = Buffer.alloc(8); length.writeBigUInt64BE(BigInt(bytes.length));
  hash.update(length); hash.update(bytes);
}

function directoryHash(directory) {
  const hash = createHash('sha256');
  hash.update('nixkit-directory-hash-v2\0');
  const record = (type, relative, entry, payload = null) => {
    hash.update(Buffer.from([type])); hashField(hash, relative);
    const mode = Buffer.alloc(4); mode.writeUInt32BE(entry.mode & 0o777); hash.update(mode);
    if (payload !== null) hashField(hash, payload);
  };
  function visit(current, relative = '') {
    for (const name of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, name);
      const child = relative ? `${relative}/${name}` : name;
      const entry = fs.lstatSync(absolute);
      if (entry.isDirectory()) { record(1, child, entry); visit(absolute, child); }
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(absolute); const length = Buffer.alloc(8); length.writeBigUInt64BE(BigInt(bytes.length));
        record(2, child, entry, Buffer.concat([length, createHash('sha256').update(bytes).digest()]));
      } else if (entry.isSymbolicLink()) record(3, child, entry, fs.readlinkSync(absolute));
      else throw new Error(`unsupported fixture entry: ${absolute}`);
    }
  }
  record(1, '', fs.lstatSync(directory));
  visit(directory);
  return hash.digest('hex');
}

const homeVariables = Object.fromEntries(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'XDG_CONFIG_HOME'].map((key) => [key, undefined]));
function fixture(t, {
  cached = true, skills = ['sample-skill'], locked = cached, selectFixtureSkills = true,
} = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harness-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'checkout with spaces');
  const prefix = path.join(base, 'link destinations');
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'commands.jsonl');
  fs.mkdirSync(root); fs.mkdirSync(bin);
  for (const file of ['install.mjs', 'plugins.mjs', 'harness-config.mjs']) fs.copyFileSync(path.join(repository, file), path.join(root, file));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Shared fixture instructions.\n');
  fs.cpSync(path.join(repository, 'skills'), path.join(root, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sources.json'), JSON.stringify([
    reviewedSource(),
    { repo: 'example/skills', ref: '1'.repeat(40), skills },
  ]));
  const skill = path.join(root, '.agents/skills/sample-skill');
  if (cached) {
    for (const name of skills) {
      const directory = path.join(root, '.agents/skills', name);
      fs.mkdirSync(path.join(directory, 'references'), { recursive: true });
      fs.writeFileSync(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: Test fixture.\n---\n`);
      fs.writeFileSync(path.join(directory, 'references', 'detail.txt'), `${name} detail\n`);
      if (name === 'sample-skill') fs.symlinkSync('detail.txt', path.join(directory, 'references', 'detail-link.txt'));
    }
  }
  if (locked) {
    const entries = Object.fromEntries(skills.map((name) => [name, {
      repo: 'example/skills', ref: '1'.repeat(40),
      sha256: directoryHash(path.join(root, '.agents/skills', name)),
    }]));
    fs.writeFileSync(path.join(root, 'skills-lock.json'), `${JSON.stringify({ version: 2, skills: entries }, null, 2)}\n`);
  }
  function mock(name, { fail = false, fetch = false, body = '' } = {}) {
    const program = `#!${process.execPath}\n` +
      `const fs = require('node:fs'); const path = require('node:path');\n` +
      `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({name:${JSON.stringify(name)},args:process.argv.slice(2)})+'\\n');\n` +
      (fetch ? `const folder=path.join(process.cwd(),'.agents/skills/sample-skill');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),'upstream fixture');\n` : '') +
      body +
      `process.exit(${fail ? 42 : 0});\n`;
    fs.writeFileSync(path.join(bin, name), program, { mode: 0o755 });
  }
  const selectSkills = (args) => selectFixtureSkills && !args.includes('--skill')
    ? [...args, ...skills.flatMap((name) => ['--skill', name])]
    : args;
  function run(args = [], environment = {}) {
    return spawnSync(process.execPath, [path.join(root, 'install.mjs'), ...selectSkills(args)], {
      cwd: root, encoding: 'utf8',
      // The caller's own Claude config dir must not leak into fixture runs.
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: log, ...homeVariables, ...environment },
    });
  }
  function runWithUmask(args, mask) {
    const selectedArgs = selectSkills(args);
    return spawnSync('/bin/sh', ['-c', `umask ${mask.toString(8)}; exec "$@"`, 'sh',
      process.execPath, path.join(root, 'install.mjs'), ...selectedArgs], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: log },
    });
  }
  const commands = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { base, root, prefix, skill, bin, log, mock, run, runWithUmask, commands };
}

const reviewedRef = 'a24db53de681fd3bfe8e5ab8a13ef2cf01c6ae2e';
const reviewedNames = [
  'domain-modeling', 'grill-me', 'grill-with-docs', 'grilling',
  'to-spec', 'writing-for-agents', 'nix-idea-to-mvp',
];

function reviewedSource() {
  return { repo: 'its-nix/kit', ref: reviewedRef, skills: [...reviewedNames] };
}

function setRegularFilesMode(directory, mode) {
  for (const entryName of fs.readdirSync(directory)) {
    const absolute = path.join(directory, entryName);
    const entry = fs.lstatSync(absolute);
    if (entry.isDirectory()) setRegularFilesMode(absolute, mode);
    else if (entry.isFile()) fs.chmodSync(absolute, mode);
  }
}

function reviewedFixture(t, { cached = false, external = false } = {}) {
  const f = fixture(t, {
    cached: false, skills: ['placeholder'], locked: false, selectFixtureSkills: false,
  });
  // A real Git checkout under umask 0002 commonly materializes 100644 blobs as
  // physical 0664 files. Source validation must not confuse that with Git mode.
  setRegularFilesMode(path.join(f.root, 'skills'), 0o664);
  const sources = [reviewedSource()];
  if (external) sources.push({ repo: 'example/skills', ref: '1'.repeat(40), skills: ['sample-skill'] });
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify(sources));
  if (cached) {
    const entries = {};
    for (const name of reviewedNames) {
      const source = path.join(f.root, 'skills', name);
      const destination = path.join(f.root, '.agents/skills', name);
      fs.cpSync(source, destination, { recursive: true });
      setRegularFilesMode(destination, 0o644);
      entries[name] = { repo: 'its-nix/kit', ref: reviewedRef, sha256: directoryHash(destination) };
    }
    fs.writeFileSync(path.join(f.root, 'skills-lock.json'), `${JSON.stringify({ version: 2, skills: entries }, null, 2)}\n`);
  }
  return f;
}

function assertNoReviewedMutation(f, { lockBytes = null } = {}) {
  assert.deepEqual(f.commands(), []);
  if (lockBytes === null) assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  else assert.equal(fs.readFileSync(path.join(f.root, 'skills-lock.json'), 'utf8'), lockBytes);
  assert.equal(fs.existsSync(f.prefix), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json.lock')), false);
}

function assertRegularFilesMode(directory, expectedMode) {
  for (const entryName of fs.readdirSync(directory)) {
    const absolute = path.join(directory, entryName);
    const entry = fs.lstatSync(absolute);
    if (entry.isDirectory()) assertRegularFilesMode(absolute, expectedMode);
    else {
      assert.equal(entry.isFile(), true, `${absolute} must be a regular file`);
      assert.equal(entry.mode & 0o777, expectedMode, `${absolute} has the wrong mode`);
    }
  }
}

test('preview does not fetch, create destinations, or expose environment values', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fail: true });
  const result = f.run(['--prefix', f.prefix], { HARNESS_TEST_SECRET: 'sentinel-secret-value' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Preview only/);
  assert.equal(fs.existsSync(f.prefix), false);
  assert.deepEqual(f.commands(), []);
  assert.equal((result.stdout + result.stderr).includes('sentinel-secret-value'), false);
});

test('project setup leaves an unselected skill link alone and refuses a foreign Claude path', (t) => {
  const f = fixture(t);
  const kept = path.join(f.root, '.claude/skills/kept-skill');
  fs.mkdirSync(path.dirname(kept), { recursive: true });
  fs.symlinkSync('../../.agents/skills/kept-skill', kept);
  const foreign = path.join(f.root, '.claude/skills/sample-skill');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'mine.txt'), 'keep');
  const result = f.run(['--apply', '--offline', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace/);
  assert.equal(fs.readlinkSync(kept), '../../.agents/skills/kept-skill');
  assert.equal(fs.readFileSync(path.join(foreign, 'mine.txt'), 'utf8'), 'keep');
});

test('project setup links Claude at the downloaded skill with a relative path', (t) => {
  const f = fixture(t);
  const instructions = path.join(f.root, 'AGENTS.md');
  const before = fs.readFileSync(instructions, 'utf8');
  const args = ['--apply', '--offline', '--prefix', f.prefix];
  assert.equal(f.run(args).status, 0);
  assert.equal(f.run(args).status, 0);
  const link = path.join(f.root, '.claude/skills/sample-skill');
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(link), '../../.agents/skills/sample-skill');
  assert.equal(path.isAbsolute(fs.readlinkSync(link)), false);
  assert.equal(fs.realpathSync(link), f.skill);
  assert.equal(fs.readFileSync(instructions, 'utf8'), before);
});

test('setup runs when the checkout path is a symlink', (t) => {
  const f = fixture(t);
  const alias = path.join(f.base, 'linked-checkout');
  fs.symlinkSync(f.root, alias);
  const result = spawnSync(process.execPath, [
    path.join(alias, 'install.mjs'), '--apply', '--offline', '--prefix', f.prefix, '--skill', 'sample-skill',
  ], {
    cwd: alias, encoding: 'utf8',
    env: { ...process.env, PATH: `${f.bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: f.log },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Applying installation/);
  assert.equal(fs.readlinkSync(path.join(f.root, '.claude/skills/sample-skill')), '../../.agents/skills/sample-skill');
});

test('offline install is repeatable and uses every default discovery and instruction path', (t) => {
  const f = fixture(t);
  const args = ['--apply', '--offline', '--instructions', '--prefix', f.prefix];
  for (let iteration = 0; iteration < 2; iteration++) assert.equal(f.run(args).status, 0);
  for (const directory of ['.agents/skills', '.claude/skills', '.gemini/config/skills']) {
    const target = path.join(f.prefix, directory, 'sample-skill');
    assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
    assert.equal(fs.realpathSync(target), f.skill);
  }
  assert.equal(fs.existsSync(path.join(f.prefix, '.grok/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/skills')), false);
  const sharedInstructions = path.join(f.prefix, '.agents/AGENTS.md');
  assert.equal(fs.lstatSync(sharedInstructions).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(sharedInstructions), path.join(f.root, 'AGENTS.md'));
  for (const target of [
    '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.pi/agent/AGENTS.md', '.claude/CLAUDE.md',
    '.grok/AGENTS.md', '.gemini/AGENTS.md',
  ]) {
    assert.equal(fs.realpathSync(path.join(f.prefix, target)), path.join(f.root, 'AGENTS.md'));
  }
  assert.deepEqual(f.commands(), []);
});

test('existing skill directories are preserved and no other link is installed', (t) => {
  const f = fixture(t); const existing = path.join(f.prefix, '.agents/skills/sample-skill');
  fs.mkdirSync(existing, { recursive: true }); fs.writeFileSync(path.join(existing, 'mine.txt'), 'keep');
  const result = f.run(['--apply', '--offline', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace/);
  assert.equal(fs.readFileSync(path.join(existing, 'mine.txt'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
});

test('different or dangling symlinks are preserved', (t) => {
  const f = fixture(t); const destination = path.join(f.prefix, '.agents/skills/sample-skill');
  fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.symlinkSync('/nonexistent/user-choice', destination);
  const result = f.run(['--apply', '--offline', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readlinkSync(destination), '/nonexistent/user-choice');
});

test('existing instructions stop the optional instruction install without overwriting anything', (t) => {
  const f = fixture(t); const destination = path.join(f.prefix, '.codex/AGENTS.md');
  fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, 'personal rules');
  const result = f.run(['--apply', '--offline', '--instructions', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(destination, 'utf8'), 'personal rules');
  assert.equal(fs.existsSync(path.join(f.prefix, '.agents')), false);
});

test('a failed upstream fetch returns failure without installing links', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fail: true });
  const result = f.run(['--apply', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(f.prefix), false);
  const [command] = f.commands();
  assert.equal(command.name, 'npx');
  assert.ok(command.args.includes('skills@1.7.2'));
  assert.ok(command.args.includes(`https://github.com/example/skills/tree/${'1'.repeat(40)}`));
});

test('repository subpath is used for fetch and bound in the integrity lock', (t) => {
  const f = fixture(t, { cached: false });
  const sourceFile = path.join(f.root, 'sources.json');
  const sources = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  sources[1].path = 'optional-skills/creative/sample-skill';
  fs.writeFileSync(sourceFile, JSON.stringify(sources));
  f.mock('npx', { fetch: true });

  const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix];
  const result = f.run(args);
  assert.equal(result.status, 0, result.stderr);
  const [command] = f.commands();
  assert.ok(command.args.includes(
    `https://github.com/example/skills/tree/${'1'.repeat(40)}/optional-skills/creative/sample-skill`,
  ));
  const lock = JSON.parse(fs.readFileSync(path.join(f.root, 'skills-lock.json'), 'utf8'));
  assert.equal(lock.skills['sample-skill'].path, 'optional-skills/creative/sample-skill');

  sources[1].path = 'optional-skills/other/sample-skill';
  fs.writeFileSync(sourceFile, JSON.stringify(sources));
  const mismatch = f.run(['--apply', '--offline', '--agent', 'codex', '--prefix', f.prefix]);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /outdated: sample-skill\. Their provenance does not match/);
});

test('shared repository path preview selects only requested names without acquiring', (t) => {
  const f = fixture(t, { cached: false, skills: ['first-skill', 'second-skill'] });
  const sourceFile = path.join(f.root, 'sources.json');
  const sources = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  sources[1].path = 'skills';
  fs.writeFileSync(sourceFile, JSON.stringify(sources));
  f.mock('npx', { fail: true });
  const result = f.run(['--agent', 'hermes', '--prefix', f.prefix, '--skill', 'first-skill']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Source example\/skills@[a-f0-9]{40}:skills: first-skill/);
  assert.doesNotMatch(result.stdout, /second-skill/);
  assertNoReviewedMutation(f);
});

test('shared repository path fetch narrows selectors and copies a path-bound Hermes subset', (t) => {
  const f = fixture(t, { cached: false, skills: ['first-skill', 'second-skill'] });
  const sourceFile = path.join(f.root, 'sources.json');
  const sources = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  sources[1].path = 'skills';
  fs.writeFileSync(sourceFile, JSON.stringify(sources));
  f.mock('npx', { body: `
    const args = process.argv.slice(2);
    const names = args.slice(args.indexOf('--skill') + 1, args.indexOf('--agent'));
    for (const name of names) {
      const directory = path.join(process.cwd(), '.agents/skills', name);
      fs.mkdirSync(directory, {recursive:true});
      fs.writeFileSync(path.join(directory, 'SKILL.md'), 'fixture ' + name);
    }
  ` });
  const args = ['--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'first-skill'];
  assert.equal(f.run(args).status, 0);
  assert.deepEqual(f.commands(), [{ name: 'npx', args: [
    '--yes', 'skills@1.7.2', 'add', `https://github.com/example/skills/tree/${'1'.repeat(40)}/skills`,
    '--skill', 'first-skill', '--agent', 'codex', '--yes', '--copy',
  ] }]);
  const lockFile = path.join(f.root, 'skills-lock.json');
  const lockBytes = fs.readFileSync(lockFile, 'utf8');
  const lock = JSON.parse(lockBytes);
  assert.deepEqual(Object.keys(lock.skills), ['first-skill']);
  assert.equal(lock.skills['first-skill'].path, 'skills');
  const destination = path.join(f.prefix, 'skills/first-skill');
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), false);
  assert.equal(directoryHash(destination), lock.skills['first-skill'].sha256);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/second-skill')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.agents/skills/second-skill')), false);
  assert.equal(f.run([...args, '--offline']).status, 0);
  assert.equal(f.commands().length, 1);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), lockBytes);
});

test('non-normalized GitHub source paths fail before fetch or mutation', (t) => {
  for (const invalidPath of ['', '.', '..', 'skills/', 'skills//nested', './skills',
    'skills/../other', '/skills', 'skills\\\\nested']) {
    const f = fixture(t, { cached: false });
    const sourceFile = path.join(f.root, 'sources.json');
    const sources = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
    sources[1].path = invalidPath;
    fs.writeFileSync(sourceFile, JSON.stringify(sources));
    f.mock('npx', { fail: true });
    const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0, invalidPath);
    assert.match(result.stderr, /optional normalized repository path/);
    assertNoReviewedMutation(f);
  }
});

test('successful fetch installs links; cached rerun does not fetch again', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix];
  assert.equal(f.run(args).status, 0);
  assert.equal(f.run(args).status, 0);
  assert.equal(f.commands().length, 1);
  assert.equal(fs.realpathSync(path.join(f.prefix, '.agents/skills/sample-skill')), f.skill);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
});

test('reviewed source mode 0664 under umask 0002 publishes exact 0644 copies', (t) => {
  const f = reviewedFixture(t); f.mock('npx', { fail: true });
  const result = f.runWithUmask(['--apply', '--agent', 'hermes', '--prefix', f.prefix], 0o002);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.commands(), []);
  assert.equal(fs.lstatSync(path.join(f.root, 'skills/snapshots.json')).mode & 0o777, 0o664);
  for (const name of reviewedNames) {
    const snapshot = path.join(f.root, 'skills', name);
    assertRegularFilesMode(snapshot, 0o664);
    assert.equal(
      directoryHash(path.join(f.root, '.agents/skills', name)),
      directoryHash(path.join(f.prefix, 'skills', name)),
    );
    assertRegularFilesMode(path.join(f.root, '.agents/skills', name), 0o644);
    assertRegularFilesMode(path.join(f.prefix, 'skills', name), 0o644);
  }
});

test('reviewed source binding fails closed before commands or mutation', async (t) => {
  const cases = {
    'duplicate empty self source': (sources) => sources.push({ repo: 'its-nix/kit', ref: reviewedRef, skills: [] }),
    'duplicate overlapping self source': (sources) => sources.push({ repo: 'its-nix/kit', ref: reviewedRef, skills: ['grilling'] }),
    'missing self source': (sources) => sources.splice(0),
    'incomplete reviewed inventory': (sources) => sources[0].skills.pop(),
    'different reviewed inventory': (sources) => { sources[0].skills[0] = 'different-skill'; },
    'wrong self ref': (sources) => { sources[0].ref = 'f'.repeat(40); },
    'wrong reviewed repo': (sources) => { sources[0].repo = 'attacker/kit'; },
    'malformed self skills': (sources) => { sources[0].skills = null; },
  };
  for (const [label, mutate] of Object.entries(cases)) await t.test(label, (t) => {
    const f = reviewedFixture(t); f.mock('npx', { fail: true });
    const sourceFile = path.join(f.root, 'sources.json');
    const sources = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
    mutate(sources); fs.writeFileSync(sourceFile, JSON.stringify(sources));
    const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /reviewed|source/i);
    assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
    assertNoReviewedMutation(f);
  });
});

test('legacy prefixed selectors fail without fetching or changing destinations', (t) => {
  const f = reviewedFixture(t); f.mock('npx', { fail: true });
  const result = f.run([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'lnx-grilling',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown skill: lnx-grilling/);
  assertNoReviewedMutation(f);
});

test('installing a plain name preserves an existing legacy Hermes copy', (t) => {
  const f = reviewedFixture(t);
  const legacy = path.join(f.prefix, 'skills/lnx-grilling/SKILL.md');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'User-managed legacy copy.\n');
  const result = f.run([
    '--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'grilling',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'User-managed legacy copy.\n');
  assert.deepEqual(
    fs.readFileSync(path.join(f.prefix, 'skills/grilling/SKILL.md')),
    fs.readFileSync(path.join(f.root, 'skills/grilling/SKILL.md')),
  );
});

test('a plain name cached from the previous upstream owner requires explicit migration', (t) => {
  const f = reviewedFixture(t, { cached: true });
  const lockPath = path.join(f.root, 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.skills.grilling.repo = 'mattpocock/skills';
  lock.skills.grilling.ref = '49dd158d1076134a641b33efb035946536778336';
  const bytes = JSON.stringify(lock);
  fs.writeFileSync(lockPath, bytes);
  const result = f.run([
    '--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'grilling',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Integrity\/provenance metadata mismatch for grilling/);
  assertNoReviewedMutation(f, { lockBytes: bytes });
});

test('reviewed manifest absence fails closed before preview, commands, or mutation', (t) => {
  const f = reviewedFixture(t); f.mock('npx', { fail: true });
  fs.rmSync(path.join(f.root, 'skills/snapshots.json'));
  const result = f.run(['--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reviewed snapshot manifest is required/i);
  assert.equal(result.stdout.includes('Preview only'), false);
  assertNoReviewedMutation(f);
});

test('absent reviewed manifest and source fail closed before preview, commands, or mutation', (t) => {
  const f = reviewedFixture(t);
  for (const command of ['npx', 'brew']) f.mock(command, { fail: true });
  fs.rmSync(path.join(f.root, 'skills/snapshots.json'));
  fs.writeFileSync(path.join(f.root, 'sources.json'), '[]');
  const result = f.run([
    '--apply', '--skills', '--tools', '--agent', 'codex',
  ], { HOME: f.prefix });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reviewed snapshot manifest is required/i);
  assert.equal(result.stdout.includes('Applying installation'), false);
  assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
  assertNoReviewedMutation(f);
});

test('symlinked reviewed source paths fail closed before commands or mutation', async (t) => {
  const cases = {
    'skills ancestor': (f) => {
      const skills = path.join(f.root, 'skills');
      const outside = path.join(f.base, 'external-reviewed-skills');
      fs.renameSync(skills, outside);
      fs.symlinkSync(outside, skills, 'dir');
      return [skills, path.join(outside, 'snapshots.json')];
    },
    'skill source': (f) => {
      const skill = path.join(f.root, 'skills/grilling');
      const outside = path.join(f.base, 'external-grilling');
      fs.renameSync(skill, outside);
      fs.symlinkSync(outside, skill, 'dir');
      return [skill, path.join(outside, 'SKILL.md')];
    },
  };

  for (const [label, replaceWithLink] of Object.entries(cases)) await t.test(label, (t) => {
    const f = reviewedFixture(t); f.mock('npx', { fail: true });
    const [link, externalFile] = replaceWithLink(f);
    const result = f.run([
      '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'grilling',
    ]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /reviewed snapshot|symlink/i);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.existsSync(externalFile), true);
    assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
    assertNoReviewedMutation(f);
  });
});

test('reviewed source mode 0666 is normalized instead of propagated', (t) => {
  const f = reviewedFixture(t); f.mock('npx', { fail: true });
  const name = 'grilling';
  const source = path.join(f.root, 'skills', name, 'SKILL.md');
  fs.chmodSync(source, 0o666);
  fs.chmodSync(path.join(f.root, 'skills/snapshots.json'), 0o666);
  const result = f.runWithUmask([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', name,
  ], 0o002);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.lstatSync(source).mode & 0o777, 0o666);
  assertRegularFilesMode(path.join(f.root, '.agents/skills', name), 0o644);
  assertRegularFilesMode(path.join(f.prefix, 'skills', name), 0o644);
});

test('reviewed cache mode 0666 is rejected before commands or mutation', (t) => {
  const f = reviewedFixture(t, { cached: true }); f.mock('npx', { fail: true });
  const cached = path.join(f.root, '.agents/skills/grilling/SKILL.md');
  fs.chmodSync(cached, 0o666);
  const lockFile = path.join(f.root, 'skills-lock.json');
  const lockBytes = fs.readFileSync(lockFile, 'utf8');
  const result = f.run([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'grill-me',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /mode 0644/i);
  assert.equal(fs.lstatSync(cached).mode & 0o777, 0o666);
  assertNoReviewedMutation(f, { lockBytes });
});

test('reviewed Hermes destination mode 0666 is not accepted as identical', (t) => {
  const f = reviewedFixture(t, { cached: true }); f.mock('npx', { fail: true });
  const name = 'grilling';
  const destination = path.join(f.prefix, 'skills', name);
  fs.cpSync(path.join(f.root, '.agents/skills', name), destination, { recursive: true });
  const destinationFile = path.join(destination, 'SKILL.md');
  fs.chmodSync(destinationFile, 0o666);
  const lockFile = path.join(f.root, 'skills-lock.json');
  const lockBytes = fs.readFileSync(lockFile, 'utf8');
  const result = f.run([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', name,
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace/);
  assert.deepEqual(f.commands(), []);
  assert.equal(fs.lstatSync(destinationFile).mode & 0o777, 0o666);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), lockBytes);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json.lock')), false);
});

test('reviewed snapshot validation rejects local inventory, content, mode, and type changes before mutation', async (t) => {
  const mutations = {
    content: (directory) => fs.appendFileSync(path.join(directory, 'SKILL.md'), '\ntampered\n'),
    unexpected: (directory) => fs.writeFileSync(path.join(directory, 'unexpected.txt'), 'unexpected'),
    missing: (directory) => fs.rmSync(path.join(directory, 'SKILL.md')),
    name: (directory) => {
      const file = path.join(directory, 'SKILL.md');
      const bytes = fs.readFileSync(file, 'utf8').replace('name: grilling', 'name: wrong-name');
      fs.writeFileSync(file, bytes);
      const manifestFile = path.join(path.dirname(directory), 'snapshots.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      manifest.skills['grilling'].files['SKILL.md'] = createHash('sha256').update(bytes).digest('hex');
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    },
    executable: (directory) => fs.chmodSync(path.join(directory, 'SKILL.md'), 0o755),
    symlink: (directory) => {
      fs.rmSync(path.join(directory, 'SKILL.md'));
      fs.symlinkSync('references/UPSTREAM.md', path.join(directory, 'SKILL.md'));
    },
    special: (directory) => {
      const file = path.join(directory, 'SKILL.md');
      fs.rmSync(file);
      const created = spawnSync('mkfifo', [file], { encoding: 'utf8' });
      assert.equal(created.status, 0, created.stderr);
    },
  };
  for (const [label, mutate] of Object.entries(mutations)) await t.test(label, (t) => {
    const f = reviewedFixture(t); f.mock('npx', { fail: true });
    mutate(path.join(f.root, 'skills', 'grilling'));
    const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /reviewed snapshot/i);
    assert.deepEqual(f.commands(), []);
    assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
    assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
    assert.equal(fs.existsSync(f.prefix), false);
    assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
  });
});

test('reviewed cached bytes are checked against the manifest instead of a matching TOFU lock', (t) => {
  const f = reviewedFixture(t, { cached: true }); f.mock('npx', { fail: true });
  const cached = path.join(f.root, '.agents/skills/grilling/SKILL.md');
  fs.appendFileSync(cached, '\nmalicious cached bytes\n');
  const lockFile = path.join(f.root, 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  lock.skills['grilling'].sha256 = directoryHash(path.dirname(cached));
  const lockBytes = `${JSON.stringify(lock, null, 2)}\n`;
  fs.writeFileSync(lockFile, lockBytes);
  const result = f.run([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix, '--skill', 'grill-me',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reviewed snapshot/i);
  assert.deepEqual(f.commands(), []);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), lockBytes);
  assert.equal(fs.existsSync(f.prefix), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('mixed reviewed and external selection fetches only external names and rejects staged tampering', (t) => {
  const f = reviewedFixture(t, { external: true });
  const body = `
const start=process.argv.indexOf('--skill')+1;
const end=process.argv.indexOf('--agent');
for(const skill of process.argv.slice(start,end)){
  const folder=path.join(process.cwd(),'.agents/skills',skill);
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'SKILL.md'),'---\\nname: '+skill+'\\ndescription: External.\\n---\\n');
}
const reviewed=path.join(process.cwd(),'.agents/skills/grilling/SKILL.md');
if(fs.existsSync(reviewed))fs.appendFileSync(reviewed,'tampered in staging');
`;
  f.mock('npx', { body });
  const result = f.run([
    '--apply', '--agent', 'hermes', '--prefix', f.prefix,
    '--skill', 'grilling', '--skill', 'sample-skill',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /reviewed snapshot/i);
  const commands = f.commands();
  assert.equal(commands.length, 1);
  assert.equal(commands[0].name, 'npx');
  assert.ok(commands[0].args.includes('sample-skill'));
  assert.equal(commands[0].args.includes('grilling'), false);
  assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.equal(fs.existsSync(f.prefix), false);
});

test('offline install fails clearly when a selected skill is missing', (t) => {
  const f = fixture(t, { cached: false });
  const result = f.run(['--apply', '--offline', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Offline skill files missing/);
  assert.equal(fs.existsSync(f.prefix), false);
});

test('the retired --mcp option fails before running commands or installing skills', (t) => {
  const f = fixture(t);
  for (const name of ['codex', 'brew', 'npm', 'uv', 'agent-browser']) f.mock(name);
  const home = path.join(f.base, 'home');
  fs.mkdirSync(home);
  const result = f.run(['--apply', '--offline', '--skills', '--tools', '--mcp', '--agent', 'codex'], { HOME: home });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown option: --mcp/);
  assert.deepEqual(f.commands(), []);
  assert.deepEqual(fs.readdirSync(home), []);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('tool installation invokes pinned package versions without linking skills', (t) => {
  const f = fixture(t);
  for (const name of ['brew', 'npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run(['--apply', '--tools']);
  assert.equal(result.status, 0, result.stderr);
  const commands = f.commands();
  assert.deepEqual(commands.map((c) => c.name), ['brew', 'npm', 'uv', 'agent-browser']);
  assert.ok(commands[0].args.includes('yt-dlp'));
  assert.equal(commands[0].args.includes('whisper.cpp'), false);
  assert.ok(commands[1].args.includes('@googleworkspace/cli@0.22.5'));
  assert.ok(commands[2].args.includes('auto-editor==29.3.1'));
  assert.deepEqual(commands[3].args, ['install']);
});

test('Hermes without --prefix installs under the HOME .hermes profile', (t) => {
  const f = fixture(t);
  const home = path.join(f.base, 'isolated-home');
  fs.mkdirSync(home);
  const result = f.run(['--apply', '--offline', '--agent', 'hermes'], { HOME: home });
  assert.equal(result.status, 0, result.stderr);
  const destination = path.join(home, '.hermes/skills/sample-skill');
  assert.equal(fs.lstatSync(destination).isDirectory(), true);
  assert.equal(directoryHash(destination), directoryHash(f.skill));
  assert.equal(fs.existsSync(path.join(home, 'skills/sample-skill')), false);
});

test('a symlinked trusted home anchor is canonicalized before destination checks', (t) => {
  const f = fixture(t);
  const realHome = path.join(f.base, 'real-home');
  const homeAlias = path.join(f.base, 'home-alias');
  fs.mkdirSync(realHome); fs.symlinkSync(realHome, homeAlias);
  const result = f.run(['--apply', '--offline', '--agent', 'hermes'], { HOME: homeAlias });
  assert.equal(result.status, 0, result.stderr);
  const destination = path.join(realHome, '.hermes/skills/sample-skill');
  assert.equal(directoryHash(destination), directoryHash(f.skill));
  assert.ok(result.stdout.includes(destination));
});

test('replacement of the pinned destination anchor aborts before destination writes', (t) => {
  const f = fixture(t);
  const realHome = path.join(f.base, 'real-home');
  const movedHome = path.join(f.base, 'moved-home');
  const homeAlias = path.join(f.base, 'home-alias');
  fs.mkdirSync(realHome); fs.symlinkSync(realHome, homeAlias);
  f.mock('brew', {
    body: `fs.renameSync(${JSON.stringify(realHome)},${JSON.stringify(movedHome)});fs.mkdirSync(${JSON.stringify(realHome)});\n`,
  });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run([
    '--apply', '--offline', '--skills', '--tools', '--agent', 'hermes',
  ], { HOME: homeAlias });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /anchor changed/i);
  assert.equal(fs.existsSync(path.join(realHome, '.hermes')), false);
  assert.equal(fs.existsSync(path.join(movedHome, '.hermes')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('AGY links global instructions at ~/.gemini/AGENTS.md', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--instructions', '--agent', 'agy', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  for (const target of ['.gemini/AGENTS.md', '.agents/AGENTS.md']) {
    assert.equal(fs.realpathSync(path.join(f.prefix, target)), path.join(f.root, 'AGENTS.md'));
  }
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/GEMINI.md')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.codex')), false);
});

test('AGY installs skills under ~/.gemini/config/skills', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--agent', 'agy', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const destination = path.join(f.prefix, '.gemini/config/skills/sample-skill');
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(destination), f.skill);
  assert.equal(fs.existsSync(path.join(f.prefix, '.agents/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/antigravity-cli/skills')), false);
});

test('Grok links global instructions at ~/.grok/AGENTS.md', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--instructions', '--agent', 'grok', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  for (const target of ['.grok/AGENTS.md', '.agents/AGENTS.md']) {
    assert.equal(fs.realpathSync(path.join(f.prefix, target)), path.join(f.root, 'AGENTS.md'));
  }
  assert.equal(fs.existsSync(path.join(f.prefix, '.codex')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.grok/skills')), false);
});

test('Grok installs skills through the shared agents directory and not its private skills directory', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--agent', 'grok', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const shared = path.join(f.prefix, '.agents/skills/sample-skill');
  assert.equal(fs.lstatSync(shared).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(shared), f.skill);
  assert.equal(fs.existsSync(path.join(f.prefix, '.grok/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini')), false);
});

test('--agent all installs every native agent and creates no Hermes or shadowed skill directory', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--agent', 'all', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), false);
  for (const target of ['.agents/skills/sample-skill', '.claude/skills/sample-skill', '.gemini/config/skills/sample-skill']) {
    assert.equal(fs.lstatSync(path.join(f.prefix, target)).isSymbolicLink(), true);
  }
  assert.equal(fs.existsSync(path.join(f.prefix, '.grok/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/skills')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, '.gemini/antigravity-cli')), false);
});

test('Hermes and native agent targets cannot be mixed', (t) => {
  for (const agents of [
    ['--agent', 'hermes', '--agent', 'codex'],
    ['--agent', 'all', '--agent', 'hermes'],
  ]) {
    const f = fixture(t);
    const result = f.run(['--apply', '--offline', '--prefix', f.prefix, ...agents]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Hermes.*native|native.*Hermes/i);
    assert.equal(fs.existsSync(f.prefix), false);
    assert.deepEqual(f.commands(), []);
  }
});

test('invalid skill provenance blocks combined tool installation before any command or destination change', (t) => {
  const f = fixture(t);
  for (const name of ['brew', 'npm', 'uv', 'agent-browser']) f.mock(name);
  const lockPath = path.join(f.root, 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.skills['sample-skill'].sha256 = '0'.repeat(64);
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  const result = f.run(['--apply', '--offline', '--skills', '--tools', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hash/i);
  assert.deepEqual(f.commands(), []);
  assert.equal(fs.existsSync(f.prefix), false);
});

test('Hermes subset preview is read-only and reports every exact pinned source-to-destination mapping', (t) => {
  const f = fixture(t, { cached: false, skills: ['sample-skill', 'other-skill'] });
  f.mock('npx', { fail: true });
  const result = f.run([
    '--agent', 'hermes', '--skill', 'other-skill', '--skill', 'sample-skill', '--prefix', f.prefix,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Selected 2 skills/);
  for (const name of ['other-skill', 'sample-skill']) {
    const expected = `  Copy example/skills@${'1'.repeat(40)} ` +
      `${path.join(f.root, '.agents/skills', name)} -> ${path.join(f.prefix, 'skills', name)}`;
    assert.ok(result.stdout.split('\n').includes(expected), `missing exact preview mapping: ${expected}`);
  }
  assert.equal(fs.existsSync(f.prefix), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.deepEqual(f.commands(), []);
});

test('unknown, duplicate, and malformed skill selectors fail before mutation', (t) => {
  for (const selection of [
    ['--skill', 'unknown-skill'],
    ['--skill', 'sample-skill', '--skill', 'sample-skill'],
    ['--skill', '../sample-skill'],
  ]) {
    const f = fixture(t);
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix, ...selection]);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(f.prefix), false);
  }
});

test('Hermes installs detached full-directory copies and repeat application is idempotent', (t) => {
  const f = fixture(t, { skills: ['sample-skill', 'other-skill'] });
  const args = ['--apply', '--offline', '--agent', 'hermes', '--skill', 'sample-skill', '--prefix', f.prefix];
  assert.equal(f.run(args).status, 0);
  assert.equal(f.run(args).status, 0);
  const destination = path.join(f.prefix, 'skills/sample-skill');
  assert.equal(fs.lstatSync(destination).isDirectory(), true);
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), false);
  assert.equal(directoryHash(destination), directoryHash(f.skill));
  const copiedLink = path.join(destination, 'references/detail-link.txt');
  assert.equal(fs.readlinkSync(copiedLink), 'detail.txt');
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/other-skill')), false);
  fs.writeFileSync(path.join(f.skill, 'references/detail.txt'), 'cache changed later\n');
  assert.notEqual(fs.readFileSync(path.join(destination, 'references/detail.txt'), 'utf8'), 'cache changed later\n');
  fs.rmSync(f.skill, { recursive: true, force: true });
  assert.equal(fs.readFileSync(copiedLink, 'utf8'), 'sample-skill detail\n');
});

test('Hermes rejects every conflicting destination shape without partial installs', (t) => {
  for (const shape of ['file', 'directory', 'symlink', 'dangling']) {
    const f = fixture(t, { skills: ['sample-skill', 'other-skill'] });
    const conflict = path.join(f.prefix, 'skills/other-skill');
    fs.mkdirSync(path.dirname(conflict), { recursive: true });
    if (shape === 'file') fs.writeFileSync(conflict, 'mine');
    if (shape === 'directory') { fs.mkdirSync(conflict); fs.writeFileSync(path.join(conflict, 'mine'), 'different'); }
    if (shape === 'symlink') fs.symlinkSync(f.skill, conflict);
    if (shape === 'dangling') fs.symlinkSync('/nonexistent/user-choice', conflict);
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0, `${shape} should conflict`);
    assert.match(result.stderr, /Refusing to replace/);
    assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), false);
  }
});

test('Hermes preserves an existing byte-identical copied directory', (t) => {
  const f = fixture(t);
  const destination = path.join(f.prefix, 'skills/sample-skill');
  fs.cpSync(f.skill, destination, { recursive: true, verbatimSymlinks: true });
  const before = fs.statSync(path.join(destination, 'SKILL.md')).mtimeMs;
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(path.join(destination, 'SKILL.md')).mtimeMs, before);
});

test('application rejects missing and mismatched provenance before destinations change', (t) => {
  for (const mismatch of ['missing', 'repo', 'ref', 'hash']) {
    const f = fixture(t);
    const lockPath = path.join(f.root, 'skills-lock.json');
    if (mismatch === 'missing') fs.rmSync(lockPath);
    else {
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (mismatch === 'repo') lock.skills['sample-skill'].repo = 'someone/else';
      if (mismatch === 'ref') lock.skills['sample-skill'].ref = '2'.repeat(40);
      if (mismatch === 'hash') lock.skills['sample-skill'].sha256 = '0'.repeat(64);
      fs.writeFileSync(lockPath, JSON.stringify(lock));
    }
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0, `${mismatch} lock should fail`);
    assert.match(result.stderr, /provenance|hash/i);
    assert.equal(fs.existsSync(f.prefix), false);
  }
});


test('integrity hash includes executable permission bits', (t) => {
  const f = fixture(t);
  const file = path.join(f.skill, 'references/detail.txt');
  fs.chmodSync(file, 0o755);
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hash/i);
  assert.equal(fs.existsSync(f.prefix), false);
});

test('strict lock schema rejects extra, missing, and malformed fields', (t) => {
  for (const mutate of [
    (lock) => { lock.extra = true; },
    (lock) => { delete lock.skills['sample-skill'].sha256; },
    (lock) => { lock.skills['sample-skill'].sha256 = 'not-a-hash'; },
    (lock) => { lock.skills['sample-skill'].extra = true; },
    (lock) => { lock.skills['sample-skill'].path = '../unsafe'; },
  ]) {
    const f = fixture(t);
    const file = path.join(f.root, 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    mutate(lock); fs.writeFileSync(file, JSON.stringify(lock));
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid integrity lock format/);
    assert.equal(fs.existsSync(f.prefix), false);
  }
});

test('source symlinks may not be absolute or escape their skill root', (t) => {
  for (const target of ['/etc/passwd', '../../outside.txt']) {
    const f = fixture(t);
    const link = path.join(f.skill, 'references/unsafe-link');
    fs.symlinkSync(target, link);
    const lockFile = path.join(f.root, 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    lock.skills['sample-skill'].sha256 = directoryHash(f.skill);
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /symlink/i);
    assert.equal(fs.existsSync(f.prefix), false);
  }
});

test('symlinked destination ancestors are rejected without outside writes', (t) => {
  const f = fixture(t);
  const outside = path.join(f.base, 'outside');
  fs.mkdirSync(f.prefix, { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(f.prefix, 'skills'));
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsafe destination ancestor/);
  assert.equal(fs.existsSync(path.join(outside, 'sample-skill')), false);
});

test('symlinked prefix ancestors are rejected before creating partial or outside state', (t) => {
  const f = fixture(t);
  const outside = path.join(f.base, 'outside-prefix');
  const base = path.join(f.base, 'prefix-base');
  fs.mkdirSync(outside); fs.mkdirSync(base);
  fs.symlinkSync(outside, path.join(base, 'alias'));
  const prefix = path.join(base, 'alias/profile');
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /destination prefix|symlink/i);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json.lock')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('a failed tool command stops before skill destinations are committed', (t) => {
  const f = fixture(t);
  f.mock('brew', { fail: true });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run(['--apply', '--offline', '--skills', '--tools', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /brew failed \(42\)/);
  assert.deepEqual(f.commands().map(({ name }) => name), ['brew']);
  assert.equal(fs.existsSync(f.prefix), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('cache mutation by an external tool is caught before Hermes destination commit', (t) => {
  const f = fixture(t);
  const mutation = `fs.writeFileSync(${JSON.stringify(path.join(f.skill, 'SKILL.md'))},'mutated by tool');\n`;
  f.mock('brew', { body: mutation });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run(['--apply', '--offline', '--skills', '--tools', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hash/i);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), false);
});

test('later source fetch failure leaves cache and lock unchanged', (t) => {
  const f = fixture(t, { cached: false, skills: ['first-skill', 'second-skill'] });
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
    reviewedSource(),
    { repo: 'example/first', ref: '1'.repeat(40), skills: ['first-skill'] },
    { repo: 'example/second', ref: '2'.repeat(40), skills: ['second-skill'] },
  ]));
  const body = `
const skill=process.argv[process.argv.indexOf('--skill')+1];
const folder=path.join(process.cwd(),'.agents/skills',skill);
fs.mkdirSync(folder,{recursive:true});
fs.writeFileSync(path.join(folder,'SKILL.md'),skill);
if(skill==='second-skill')process.exit(42);
`;
  f.mock('npx', { body });
  const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(f.root, '.agents/skills/first-skill')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.agents/skills/second-skill')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.equal(fs.readdirSync(f.root).some((name) => name.startsWith('.nixkit-fetch-')), false);
});

test('Hermes destination transaction aborts a staged set on a late race conflict', (t) => {
  const f = fixture(t, { skills: ['sample-skill', 'other-skill'] });
  const conflict = path.join(f.prefix, 'skills/other-skill');
  const body = `fs.mkdirSync(${JSON.stringify(conflict)},{recursive:true});fs.writeFileSync(path.join(${JSON.stringify(conflict)},'mine'),'keep');\n`;
  f.mock('brew', { body });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run(['--apply', '--offline', '--skills', '--tools', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace/);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), false);
  assert.equal(fs.readFileSync(path.join(conflict, 'mine'), 'utf8'), 'keep');
  assert.equal(fs.readdirSync(path.join(f.prefix, 'skills')).some((name) => name.startsWith('.nixkit-stage-')), false);
});

test('successful fetch removes transaction, guard, and temporary lock files', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const leftovers = fs.readdirSync(f.root).filter((name) =>
    name.startsWith('.nixkit-fetch-') || name.startsWith('skills-lock.json.tmp-') || name === 'skills-lock.json.lock');
  assert.deepEqual(leftovers, []);
});

test('lock temporary is removed after an injected EIO and the next run is clean', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const args = ['--apply', '--agent', 'hermes', '--prefix', f.prefix];
  const failed = f.run(args, { NIXKIT_TEST_ERROR: 'lock-temp-after-open' });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Injected I\/O failure/);
  assert.equal(fs.readdirSync(f.root).some((name) => name.startsWith('skills-lock.json.tmp-')), false);
  const recovered = f.run(args);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(fs.readdirSync(f.root).some((name) => name.startsWith('skills-lock.json.tmp-')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});


test('concurrent subset fetches serialize lock updates without lost entries', async (t) => {
  const f = fixture(t, { cached: false, skills: ['sample-skill', 'other-skill'] });
  const body = `
const selected=process.argv.slice(process.argv.indexOf('--skill')+1,process.argv.indexOf('--agent'));
for(const skill of selected){const folder=path.join(process.cwd(),'.agents/skills',skill);fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),skill);}
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
`;
  f.mock('npx', { body });
  const launch = (skill, prefix) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(f.root, 'install.mjs'), '--apply', '--agent', 'hermes', '--skill', skill, '--prefix', prefix], {
      cwd: f.root,
      env: { ...process.env, PATH: `${f.bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: f.log },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = ''; child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stderr }));
  });
  const results = await Promise.all([
    launch('sample-skill', path.join(f.base, 'prefix-one')),
    launch('other-skill', path.join(f.base, 'prefix-two')),
  ]);
  for (const result of results) assert.equal(result.status, 0, result.stderr);
  const lock = JSON.parse(fs.readFileSync(path.join(f.root, 'skills-lock.json'), 'utf8'));
  assert.deepEqual(Object.keys(lock.skills).sort(), ['other-skill', 'sample-skill']);
});

test('preview with an existing prefix creates no destination ancestors', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.prefix);
  const result = f.run(['--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(f.prefix), []);
});

function legacyAmbiguousHash(directory) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(directory).sort()) {
    const absolute = path.join(directory, name); const entry = fs.lstatSync(absolute);
    hash.update(`file\0${name}\0${(entry.mode & 0o111).toString(8)}\0`);
    hash.update(fs.readFileSync(absolute)); hash.update('\0');
  }
  return hash.digest('hex');
}

test('length-delimited directory hash separates a legacy ambiguous content vector', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-hash-vector-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const one = path.join(base, 'one'); const two = path.join(base, 'two');
  fs.mkdirSync(one); fs.mkdirSync(two);
  fs.writeFileSync(path.join(one, 'a'), Buffer.concat([Buffer.from('x\0file\0b\0'), Buffer.from('0\0y')]));
  fs.writeFileSync(path.join(two, 'a'), 'x'); fs.writeFileSync(path.join(two, 'b'), 'y');
  assert.equal(legacyAmbiguousHash(one), legacyAmbiguousHash(two));
  assert.notEqual(directoryHash(one), directoryHash(two));
});

test('symlinked cache ancestors are rejected without writes outside the checkout', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const outside = path.join(f.base, 'outside-cache'); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(f.root, '.agents'));
  const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /cache ancestor|symlink/i);
  assert.deepEqual(fs.readdirSync(outside), []); assert.deepEqual(f.commands(), []);
});

test('guard liveness follows the complete process-identity truth table regardless of age', () => {
  const livenessCases = [
    ['live', true],
    ['dead', false],
  ];
  const ownerIdentityCases = [
    ['owner-null', null],
    ['owner-value', 'linux-start-a'],
  ];
  const currentIdentityCases = [
    ['current-null', null],
    ['current-same', 'linux-start-a'],
    ['current-different', 'linux-start-b'],
  ];
  const ageCases = [
    ['new', Date.now()],
    ['old', Date.now() - 700_000],
  ];

  let checked = 0;
  for (const [livenessLabel, live] of livenessCases) {
    for (const [ownerLabel, processStart] of ownerIdentityCases) {
      for (const [currentLabel, currentStart] of currentIdentityCases) {
        for (const [ageLabel, createdAt] of ageCases) {
          const owner = { pid: 123, processStart, token: 'a'.repeat(32), createdAt };
          const expected = live && (processStart === null || currentStart === null || processStart === currentStart);
          const label = `${livenessLabel}, ${ownerLabel}, ${currentLabel}, ${ageLabel}`;
          assert.equal(guardIsActive(owner, {
            isProcessAlive: () => live,
            getProcessStartIdentity: () => currentStart,
          }), expected, label);
          checked++;
        }
      }
    }
  }
  assert.equal(checked, 24);
});

test('an aged legacy guard uses the age fallback', (t) => {
  const f = fixture(t); const guard = path.join(f.root, 'skills-lock.json.lock');
  fs.writeFileSync(guard, `${JSON.stringify({
    pid: process.pid, token: 'c'.repeat(32), createdAt: Date.now() - 700_000,
  })}\n`);
  fs.utimesSync(guard, new Date(Date.now() - 700_000), new Date(Date.now() - 700_000));
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(guard), false);
});

test('an aged guard with a live matching process identity cannot be stolen', async (t) => {
  if (!fs.existsSync(`/proc/${process.pid}/stat`)) return;
  const f = fixture(t); const guard = path.join(f.root, 'skills-lock.json.lock');
  const processStart = fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').trim().split(' ')[21];
  const owner = {
    pid: process.pid, processStart, token: 'b'.repeat(32), createdAt: Date.now() - 700_000,
  };
  const ownerText = `${JSON.stringify(owner)}\n`;
  fs.writeFileSync(guard, ownerText);
  fs.utimesSync(guard, new Date(Date.now() - 700_000), new Date(Date.now() - 700_000));
  const child = spawn(process.execPath, [
    path.join(f.root, 'install.mjs'), '--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix,
  ], {
    cwd: f.root,
    env: { ...process.env, PATH: `${f.bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: f.log },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let closed = false;
  child.on('close', () => { closed = true; });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(closed, false, 'competing installer stole an aged guard from its live owner');
    assert.equal(fs.readFileSync(guard, 'utf8'), ownerText);
    assert.equal(fs.existsSync(f.prefix), false);
  } finally {
    if (!closed) child.kill('SIGKILL');
    if (!closed) await new Promise((resolve) => child.once('close', resolve));
  }
});

test('cache and lock publication recover after forced interruption', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const args = ['--apply', '--agent', 'hermes', '--prefix', f.prefix];
  const interrupted = f.run(args, { NIXKIT_TEST_CRASH: 'after-lock-publish' });
  assert.notEqual(interrupted.status, 0);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), true);
  const interruptedStaging = fs.readdirSync(f.root).filter((name) => name.startsWith('.nixkit-fetch-'));
  assert.equal(interruptedStaging.length, 1);
  const recovered = f.run(args);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json.lock')), false);
  assert.equal(fs.readdirSync(f.root).some((name) => name.startsWith('.nixkit-fetch-')), false);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill/SKILL.md')), true);
});

test('pre-refresh rename recovery preserves a same-inode lock replacement with different bytes', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const args = ['--apply', '--agent', 'hermes', '--prefix', f.prefix];
  const interrupted = f.run(args, { NIXKIT_TEST_CRASH: 'after-lock-rename-before-journal-update' });
  assert.notEqual(interrupted.status, 0);
  const lock = path.join(f.root, 'skills-lock.json');
  const journalPath = path.join(f.root, '.nixkit-transaction.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  assert.match(journal.lockIdentity.sha256, /^[a-f0-9]{64}$/);
  const original = fs.readFileSync(lock);
  const replacement = Buffer.from(original);
  replacement[replacement.length - 2] = 'x'.charCodeAt(0);
  const held = path.join(f.root, 'same-inode-user-replacement');
  fs.linkSync(lock, held);
  fs.unlinkSync(lock);
  fs.writeFileSync(held, replacement);
  fs.linkSync(held, lock);
  fs.unlinkSync(held);
  const stat = fs.lstatSync(lock, { bigint: true });
  assert.equal(stat.dev.toString(), journal.lockIdentity.dev);
  assert.equal(stat.ino.toString(), journal.lockIdentity.ino);
  assert.equal(stat.size.toString(), journal.lockIdentity.size);
  const recovered = f.run(args);
  assert.notEqual(recovered.status, 0);
  assert.deepEqual(fs.readFileSync(lock), replacement);
});

test('Hermes selected-set commit recovers after forced interruption', (t) => {
  const f = fixture(t);
  const args = ['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix];
  const interrupted = f.run(args, { NIXKIT_TEST_CRASH: 'after-destination-commit' });
  assert.notEqual(interrupted.status, 0);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), true);
  const recovered = f.run(args);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(directoryHash(path.join(f.prefix, 'skills/sample-skill')), directoryHash(f.skill));
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('recovery never recursively deletes a replacement with a different identity', (t) => {
  const f = fixture(t); const destination = path.join(f.prefix, 'skills/sample-skill');
  const args = ['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix];
  assert.notEqual(f.run(args, { NIXKIT_TEST_CRASH: 'after-destination-commit' }).status, 0);
  fs.rmSync(destination, { recursive: true }); fs.mkdirSync(destination); fs.writeFileSync(path.join(destination, 'mine'), 'keep');
  const recovered = f.run(args);
  assert.notEqual(recovered.status, 0); assert.match(recovered.stderr, /Refusing to replace/);
  assert.equal(fs.readFileSync(path.join(destination, 'mine'), 'utf8'), 'keep');
});

test('uncached destination conflict leaves canonical cache and lock unchanged', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const conflict = path.join(f.prefix, 'skills/sample-skill');
  fs.mkdirSync(conflict, { recursive: true }); fs.writeFileSync(path.join(conflict, 'mine'), 'keep');
  const result = f.run(['--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Refusing to replace/);
  assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.equal(fs.readFileSync(path.join(conflict, 'mine'), 'utf8'), 'keep');
});

function localSourceFixture(t) {
  const f = fixture(t, { cached: false, locked: false, skills: ['watch'] });
  const skill = path.join(f.root, 'skills/watch');
  fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: watch\ndescription: fixture\n---\n');
  fs.writeFileSync(path.join(skill, 'scripts/watch.py'), 'print("watch")\n');
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
    reviewedSource(),
    { local: 'skills', skills: ['watch'] },
  ]));
  return { ...f, localSkill: skill };
}

test('strict source union rejects mixed, extra, absolute, and traversing records', (t) => {
  const invalid = [
    { local: 'skills', repo: 'x/y', ref: '1'.repeat(40), skills: ['watch'] },
    { local: 'skills', skills: ['watch'], extra: true },
    { local: '/tmp', skills: ['watch'] },
    { local: '../skills', skills: ['watch'] },
    { repo: 'x/y', ref: 'main', skills: ['watch'] },
    { repo: 'x/y', ref: '1'.repeat(40), path: '../skills/watch', skills: ['watch'] },
    { repo: 'x/y', ref: '1'.repeat(40), path: '/skills/watch', skills: ['watch'] },
    { repo: 'x/y', ref: '1'.repeat(40), path: 'skills\\watch', skills: ['watch'] },
    { repo: 'x/y', ref: '1'.repeat(40), path: 'skills/watch', skills: ['watch'], extra: true },
  ];
  for (const source of invalid) {
    const f = localSourceFixture(t);
    fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([source]));
    const result = f.run(['--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0, JSON.stringify(source));
    assert.equal(fs.existsSync(f.prefix), false);
  }
});

test('local preview is read-only and reports direct committed source', (t) => {
  const f = localSourceFixture(t); f.mock('npx', { fail: true });
  const before = fs.readdirSync(f.root).sort();
  const result = f.run(['--offline', '--agent', 'hermes', '--skill', 'watch', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Source local:skills: watch/);
  assert.ok(result.stdout.includes(path.join(f.root, 'skills/watch')));
  assert.deepEqual(fs.readdirSync(f.root).sort(), before);
  assert.deepEqual(f.commands(), []);
});

test('project setup exposes a committed local skill through relative links', (t) => {
  const f = localSourceFixture(t); f.mock('npx', { fail: true });
  const result = f.run(['--apply', '--offline', '--agent', 'codex', '--skill', 'watch', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const cache = path.join(f.root, '.agents/skills/watch');
  assert.equal(fs.lstatSync(cache).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(cache), '../../skills/watch');
  assert.equal(fs.realpathSync(cache), f.localSkill);
  const claude = path.join(f.root, '.claude/skills/watch');
  assert.equal(fs.readlinkSync(claude), '../../.agents/skills/watch');
  assert.equal(fs.realpathSync(claude), f.localSkill);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.deepEqual(f.commands(), []);
});

test('offline first local install needs no npx cache or integrity lock', (t) => {
  const f = localSourceFixture(t); f.mock('npx', { fail: true });
  const result = f.run(['--apply', '--offline', '--agent', 'codex', '--skill', 'watch', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const destination = path.join(f.prefix, '.agents/skills/watch');
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(destination), f.localSkill);
  const projectSkill = path.join(f.root, '.agents/skills/watch');
  assert.equal(fs.lstatSync(projectSkill).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(projectSkill), '../../skills/watch');
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.deepEqual(f.commands(), []);
});

test('local Hermes install is detached, hash verified, and idempotent', (t) => {
  const f = localSourceFixture(t); const args = ['--apply', '--offline', '--agent', 'hermes', '--skill', 'watch', '--prefix', f.prefix];
  assert.equal(f.run(args).status, 0);
  assert.equal(f.run(args).status, 0);
  const destination = path.join(f.prefix, 'skills/watch');
  assert.equal(fs.lstatSync(destination).isDirectory(), true);
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), false);
  assert.equal(directoryHash(destination), directoryHash(f.localSkill));
  fs.writeFileSync(path.join(f.localSkill, 'scripts/watch.py'), 'changed\n');
  assert.notEqual(directoryHash(destination), directoryHash(f.localSkill));
  const changed = f.run(args);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /Refusing to replace/);
});

test('same-install local mutation after preflight aborts without partial state', (t) => {
  const f = localSourceFixture(t);
  const mutation = `fs.writeFileSync(${JSON.stringify(path.join(f.localSkill, 'scripts/watch.py'))},'mutated during install\\n');\n`;
  f.mock('brew', { body: mutation });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run([
    '--apply', '--offline', '--skills', '--tools', '--agent', 'hermes',
    '--skill', 'watch', '--prefix', f.prefix,
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Local source changed during installation: watch/);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/watch')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.agents')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, 'skills-lock.json.lock')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
  const leftovers = fs.existsSync(f.prefix)
    ? fs.readdirSync(f.prefix, { recursive: true }).filter((name) => name.includes('.nixkit-')) : [];
  assert.deepEqual(leftovers, []);
});

test('local source symlink ancestors and tree symlinks are rejected', (t) => {
  for (const kind of ['ancestor', 'tree']) {
    const f = localSourceFixture(t); const outside = path.join(f.base, `outside-${kind}`); fs.mkdirSync(outside);
    if (kind === 'ancestor') {
      fs.cpSync(f.localSkill, path.join(outside, 'watch'), { recursive: true });
      fs.rmSync(path.join(f.root, 'skills'), { recursive: true }); fs.symlinkSync(outside, path.join(f.root, 'skills'));
    } else fs.symlinkSync('/etc/passwd', path.join(f.localSkill, 'unsafe'));
    const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /symlink|Unsafe local/i);
    assert.equal(fs.existsSync(f.prefix), false);
  }
});

test('schema-v2 upstream lock remains unchanged beside a first local install', (t) => {
  const f = fixture(t);
  const localSkill = path.join(f.root, 'skills/watch');
  fs.mkdirSync(localSkill, { recursive: true });
  fs.writeFileSync(path.join(localSkill, 'SKILL.md'), '---\nname: watch\ndescription: fixture\n---\n');
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
    reviewedSource(),
    { repo: 'example/skills', ref: '1'.repeat(40), skills: ['sample-skill'] },
    { local: 'skills', skills: ['watch'] },
  ]));
  const lockPath = path.join(f.root, 'skills-lock.json'); const before = fs.readFileSync(lockPath);
  const result = f.run([
    '--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix,
    '--skill', 'sample-skill', '--skill', 'watch',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(lockPath), before);
  assert.equal(JSON.parse(before).version, 2);
  assert.equal(directoryHash(path.join(f.prefix, 'skills/watch')), directoryHash(localSkill));
  assert.equal(directoryHash(path.join(f.prefix, 'skills/sample-skill')), directoryHash(f.skill));
});

const pluginEntry = {
  plugin: 'obra/superpowers', skills: ['brainstorming', 'writing-plans'],
  disabled: ['writing-plans'], ref: 'a'.repeat(40),
};

const grokRegistry = (url, commit = 'b'.repeat(40)) => JSON.stringify({ version: 1, repos: { 'superpowers-5993746a': { kind: { type: 'Git', url, commit }, plugins: { superpowers: {} } } } });

// The AGY plugin folder as a real clone has it.
function cloneOf(url, folder) {
  fs.mkdirSync(folder, { recursive: true });
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', url]]) execFileSync('git', args, { cwd: folder });
}

function pluginFixture(t) {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
    reviewedSource(),
    { repo: 'example/skills', ref: '1'.repeat(40), skills: ['sample-skill'] },
    pluginEntry,
  ]));
  // The retired pinned copy of a Superpowers skill, still in the cache and the lock.
  const cached = path.join(f.root, '.agents/skills/brainstorming');
  fs.mkdirSync(cached, { recursive: true });
  fs.writeFileSync(path.join(cached, 'SKILL.md'), '---\nname: brainstorming\ndescription: Old copy.\n---\n');
  const lockPath = path.join(f.root, 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.skills.brainstorming = { repo: 'obra/superpowers', ref: '2'.repeat(40), sha256: directoryHash(cached) };
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  const lockEntries = () => Object.keys(JSON.parse(fs.readFileSync(lockPath, 'utf8')).skills);
  const linkRetired = (relative = '.agents/skills') => {
    const link = path.join(f.prefix, relative, 'brainstorming');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(cached, link);
    return link;
  };
  const echo = (args, environment = {}) => f.run(args, { NIXKIT_PLUGIN_RUNNER: 'echo', ...environment });
  return { ...f, cached, lockEntries, linkRetired, echo };
}

// Every agent that reads ~/.agents/skills.
const sharedReaders = ['codex', 'opencode', 'pi', 'grok'].flatMap((agent) => ['--agent', agent]);

function treeSnapshot(directory) {
  const entries = [];
  function visit(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, name); const entry = fs.lstatSync(absolute);
      if (entry.isSymbolicLink()) entries.push([absolute, 'link', fs.readlinkSync(absolute)]);
      else if (entry.isDirectory()) { entries.push([absolute, 'dir']); visit(absolute); }
      else entries.push([absolute, 'file', fs.readFileSync(absolute, 'utf8')]);
    }
  }
  visit(directory);
  return entries;
}

test('--plugins dry run prints commands and config files and writes nothing', (t) => {
  const f = pluginFixture(t); f.mock('codex');
  const link = f.linkRetired();
  fs.mkdirSync(path.join(f.prefix, '.codex'));
  fs.writeFileSync(path.join(f.prefix, '.codex/config.toml'), 'model = "gpt-5"\n');
  const before = treeSnapshot(f.prefix); const lockBefore = f.lockEntries();
  const result = f.run(['--plugins', ...sharedReaders, '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Preview only/);
  assert.match(result.stdout, /^run: codex plugin marketplace add its-nix\/kit$/m);
  assert.match(result.stdout, /^run: codex plugin add superpowers@nixkit$/m);
  assert.ok(result.stdout.includes(`remove: ${link}\n`));
  assert.ok(result.stdout.includes(`write: ${path.join(f.prefix, '.codex/config.toml')}\n`));
  assert.deepEqual(treeSnapshot(f.prefix), before);
  assert.deepEqual(f.lockEntries(), lockBefore);
  assert.deepEqual(f.commands(), []);
});

test('--plugins --apply removes NixKit links to retired Superpowers copies', (t) => {
  const f = pluginFixture(t);
  const link = f.linkRetired();
  const claudeLink = f.linkRetired('.claude/skills');
  const result = f.echo(['--plugins', '--apply', ...sharedReaders, '--agent', 'claude-code', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.existsSync(claudeLink), false);
  // The lock is shared with Hermes runs, so the retired entry stays, and a stale entry is harmless.
  assert.ok(f.lockEntries().includes('brainstorming'));
  assert.ok(fs.existsSync(f.cached));
  const skills = f.run(['--apply', '--offline', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(skills.status, 0, skills.stderr);
  assert.equal(fs.realpathSync(path.join(f.prefix, '.agents/skills/sample-skill')), f.skill);
});

test('a native --plugins run leaves the lock entry a later Hermes run needs', (t) => {
  const f = pluginFixture(t);
  f.linkRetired();
  const hermesHome = path.join(f.base, 'hermes home');
  const copy = path.join(hermesHome, 'skills/brainstorming');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.cpSync(f.cached, copy, { recursive: true });
  assert.equal(f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]).status, 0);
  const hermes = f.echo(['--plugins', '--apply', '--agent', 'hermes', '--prefix', hermesHome]);
  assert.equal(hermes.status, 0, hermes.stderr);
  assert.equal(fs.existsSync(copy), false);
  assert.equal(hermes.stderr.includes(`kept ${copy}`), false, hermes.stderr);
});

test('--plugins preflight stops before any change and lists every failing agent', (t) => {
  const f = pluginFixture(t); f.mock('codex');
  const link = f.linkRetired();
  fs.mkdirSync(path.join(f.prefix, '.config/opencode'), { recursive: true });
  fs.writeFileSync(path.join(f.prefix, '.config/opencode/opencode.json'), '{ // comment\n}\n');
  const before = treeSnapshot(f.prefix);
  const result = f.run(['--plugins', '--apply', '--agent', 'codex', '--agent', 'claude-code', '--agent', 'opencode', '--prefix', f.prefix],
    { PATH: f.bin });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Nothing was changed/);
  assert.match(result.stderr, /claude-code: claude is not installed/);
  assert.match(result.stderr, /opencode: .*opencode\.json.*has comments/);
  assert.equal(result.stderr.includes('codex:'), false, result.stderr);
  assert.deepEqual(treeSnapshot(f.prefix), before);
  assert.equal(fs.readlinkSync(link), f.cached);
  assert.deepEqual(f.commands(), []);
});

test('--plugins keeps a link into another NixKit checkout and names its target', (t) => {
  const f = pluginFixture(t);
  const other = path.join(f.base, 'other checkout/.agents/skills/brainstorming');
  const link = path.join(f.prefix, '.agents/skills/brainstorming');
  fs.mkdirSync(path.dirname(link), { recursive: true }); fs.symlinkSync(other, link);
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stderr.includes(`kept ${link}: links to another NixKit checkout (${other})\n`), result.stderr);
  assert.equal(fs.readlinkSync(link), other);
});

test('--plugins keeps an existing config file mode', (t) => {
  const f = pluginFixture(t);
  const config = path.join(f.prefix, '.codex/config.toml');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, 'model = "gpt-5"\n'); fs.chmodSync(config, 0o644);
  assert.equal(f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]).status, 0);
  assert.match(fs.readFileSync(config, 'utf8'), /nixkit superpowers/);
  assert.equal(fs.statSync(config).mode & 0o777, 0o644);
});

test('--plugins --apply keeps a user\'s own brainstorming folder and warns', (t) => {
  const f = pluginFixture(t);
  const own = path.join(f.prefix, '.agents/skills/brainstorming');
  fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(path.join(own, 'SKILL.md'), 'mine');
  const elsewhere = path.join(f.prefix, '.claude/skills/brainstorming');
  fs.mkdirSync(path.dirname(elsewhere), { recursive: true }); fs.symlinkSync(f.base, elsewhere);
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--agent', 'claude-code', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /kept .*\.agents\/skills\/brainstorming: not a NixKit link/);
  assert.match(result.stderr, /kept .*\.claude\/skills\/brainstorming: not a NixKit link/);
  assert.equal(fs.readFileSync(path.join(own, 'SKILL.md'), 'utf8'), 'mine');
  assert.equal(fs.readlinkSync(elsewhere), f.base);
  assert.ok(f.lockEntries().includes('brainstorming'));
});

test('--plugins --apply writes the harness config', (t) => {
  const f = pluginFixture(t);
  fs.mkdirSync(path.join(f.prefix, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(f.prefix, '.codex/config.toml'), 'model = "gpt-5"\n');
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--agent', 'claude-code', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(f.prefix, '.codex/config.toml'), 'utf8'),
    'model = "gpt-5"\n# >>> nixkit superpowers\n[[skills.config]]\nname = "superpowers:writing-plans"\nenabled = false\n# <<< nixkit superpowers\n');
  const settings = JSON.parse(fs.readFileSync(path.join(f.prefix, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(settings.permissions.deny, ['Skill(superpowers:writing-plans)']);
  // A second run leaves the config unchanged.
  assert.equal(f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]).status, 0);
  assert.match(fs.readFileSync(path.join(f.prefix, '.codex/config.toml'), 'utf8'), /^model = "gpt-5"\n# >>> nixkit superpowers\n[^]*# <<< nixkit superpowers\n$/);
});

test('--plugins runs commands through the default runner, or echoes them with NIXKIT_PLUGIN_RUNNER=echo', (t) => {
  const f = pluginFixture(t); f.mock('codex');
  const echoed = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(echoed.status, 0, echoed.stderr);
  assert.match(echoed.stdout, /^run: codex plugin marketplace add its-nix\/kit$/m);
  assert.deepEqual(f.commands(), []);
  const ran = f.run(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(f.commands().map(({ args }) => args), [
    ['plugin', 'marketplace', 'add', 'its-nix/kit'], ['plugin', 'marketplace', 'upgrade', 'nixkit'], ['plugin', 'add', 'superpowers@nixkit'],
  ]);
  const g = pluginFixture(t); g.mock('codex', { fail: true });
  const link = g.linkRetired();
  const failed = g.run(['--plugins', '--apply', '--agent', 'codex', '--prefix', g.prefix]);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /codex failed \(42\)/);
  assert.equal(fs.existsSync(path.join(g.prefix, '.codex/config.toml')), false);
  assert.equal(fs.readlinkSync(link), g.cached);
});

const claudeRecord = (gitCommitSha) => JSON.stringify({ version: 2, plugins: { 'superpowers@nixkit': [{ scope: 'user', gitCommitSha }] } });

// A real Git checkout, because the installer asks Git which commit it holds.
function checkout(folder, url) {
  const git = (...args) => {
    const result = spawnSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  fs.mkdirSync(folder, { recursive: true });
  git('init', '-q');
  git('remote', 'add', 'origin', url);
  git('commit', '-q', '--allow-empty', '-m', 'Test');
  return git('rev-parse', 'HEAD');
}

const setPluginRef = (f, ref) => {
  const file = path.join(f.root, 'sources.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(pluginEntry.ref, ref));
};

test('--plugins moves an installed plugin to the approved commit and leaves it alone once there', (t) => {
  const url = 'https://github.com/obra/superpowers'; const ref = pluginEntry.ref;
  const cases = [
    ['claude-code', '.claude/plugins/installed_plugins.json', claudeRecord, 'claude plugin uninstall superpowers@nixkit --scope user --keep-data', []],
    ['grok', '.grok/installed-plugins/registry.json', (commit) => grokRegistry(url, commit), `grok plugin install obra/superpowers@${ref} --trust`, ['run: grok plugin enable superpowers']],
  ];
  for (const [agent, relative, record, command, still] of cases) {
    const f = pluginFixture(t);
    const run = () => {
      const result = f.run(['--plugins', '--agent', agent, '--prefix', f.prefix]);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.split('\n').filter((line) => line.startsWith('run: '));
    };
    const file = path.join(f.prefix, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.mkdirSync(path.join(f.prefix, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(f.prefix, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'superpowers@nixkit': true } }));
    fs.writeFileSync(file, record('b'.repeat(40)));
    assert.ok(run().includes(`run: ${command}`), agent);
    fs.writeFileSync(file, record(ref));
    assert.deepEqual(run(), still, agent);
  }
});

test('--plugins moves the AGY clone to the approved commit and leaves it alone once there', (t) => {
  const f = pluginFixture(t);
  const vendor = path.join(f.prefix, '.gemini/config/vendor/superpowers');
  const head = checkout(vendor, 'https://github.com/obra/superpowers');
  const run = () => f.run(['--plugins', '--agent', 'agy', '--prefix', f.prefix]);
  assert.match(run().stdout, new RegExp(`^run: git -C .+ checkout --no-overwrite-ignore --detach ${pluginEntry.ref}$`, 'm'));
  setPluginRef(f, head);
  assert.doesNotMatch(run().stdout, /^run:/m);
});

test('--plugins stops when a skill in the AGY clone was edited', (t) => {
  const f = pluginFixture(t);
  const vendor = path.join(f.prefix, '.gemini/config/vendor/superpowers');
  setPluginRef(f, checkout(vendor, 'https://github.com/obra/superpowers'));
  fs.mkdirSync(path.join(vendor, 'skills/mine'), { recursive: true });
  fs.writeFileSync(path.join(vendor, 'skills/mine/SKILL.md'), 'my edit');
  const result = f.run(['--plugins', '--agent', 'agy', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /has local changes in skills\/: .*skills\/mine\/SKILL\.md/);
});

test('--plugins leaves Codex alone when the approved commit is installed and on', (t) => {
  const f = pluginFixture(t);
  setPluginRef(f, checkout(path.join(f.prefix, '.codex/plugins/cache/nixkit/superpowers/7.1.0'), 'https://github.com/obra/superpowers'));
  const run = (enabled) => {
    f.mock('codex', { body: `process.stdout.write(JSON.stringify({installed:[{pluginId:'superpowers@nixkit',version:'7.1.0',enabled:${enabled}}]}));\n` });
    const result = f.run(['--plugins', '--agent', 'codex', '--prefix', f.prefix]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.doesNotMatch(run(true), /^run:/m);
  assert.match(run(false), /^run: codex plugin add superpowers@nixkit$/m);
});

test('--plugins puts the earlier plugin back when its replacement fails to install', (t) => {
  const remove = (folder, file, outer, key) => `if (process.argv.includes('uninstall')) {
    fs.rmSync(${JSON.stringify(folder)}, { recursive: true });
    const json = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8')); delete json.${outer}['${key}']; json.added = 1;
    fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(json));
  }
  if (process.argv.includes('install')) process.exit(42);\n`;
  for (const agent of ['grok', 'claude-code']) {
    const f = pluginFixture(t);
    const grok = agent === 'grok';
    const folder = path.join(f.prefix, grok ? '.grok/installed-plugins/superpowers-5993746a' : '.claude/plugins/cache/nixkit/superpowers/7.0.0');
    const file = path.join(f.prefix, grok ? '.grok/installed-plugins/registry.json' : '.claude/plugins/installed_plugins.json');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'README.md'), 'earlier');
    const record = grok ? grokRegistry('https://github.com/obra/superpowers')
      : JSON.stringify({ plugins: { 'superpowers@nixkit': [{ scope: 'user', gitCommitSha: 'b'.repeat(40), installPath: folder }] } });
    fs.writeFileSync(file, record);
    f.mock(grok ? 'grok' : 'claude', { body: remove(folder, file, grok ? 'repos' : 'plugins', grok ? 'superpowers-5993746a' : 'superpowers@nixkit') });
    const result = f.run(['--plugins', '--apply', '--agent', agent, '--prefix', f.prefix]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /put the earlier Superpowers back/);
    assert.equal(fs.readFileSync(path.join(folder, 'README.md'), 'utf8'), 'earlier');
    // Only NixKit's entry goes back; a change that was made meanwhile stays.
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...JSON.parse(record), added: 1 });
  }
});

// A replacement that fails after it has already written its own files and record.
function partialReplacement(t, agent, afterInstall = () => '') {
  const f = pluginFixture(t);
  const grok = agent === 'grok';
  const [outer, key, partial] = grok ? ['repos', 'superpowers-5993746a', 'superpowers-11111111'] : ['plugins', 'superpowers@nixkit', 'superpowers@nixkit'];
  const parent = path.join(f.prefix, grok ? '.grok/installed-plugins' : '.claude/plugins/cache/nixkit/superpowers');
  const folder = path.join(parent, grok ? key : '7.0.0');
  const broken = grok ? path.join(parent, partial) : folder;
  const file = path.join(f.prefix, grok ? '.grok/installed-plugins/registry.json' : '.claude/plugins/installed_plugins.json');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'README.md'), 'earlier');
  const recordAt = (commit) => JSON.parse(grok ? grokRegistry('https://github.com/obra/superpowers', commit)
    : JSON.stringify({ plugins: { [key]: [{ scope: 'user', gitCommitSha: commit, installPath: folder }] } }));
  const record = recordAt('b'.repeat(40));
  fs.writeFileSync(file, JSON.stringify(record));
  f.mock(grok ? 'grok' : 'claude', { body: `const file = ${JSON.stringify(file)};
  if (process.argv.includes('uninstall')) { fs.rmSync(${JSON.stringify(folder)}, { recursive: true }); fs.writeFileSync(file, '{}'); }
  if (process.argv.includes('install')) {
    fs.mkdirSync(${JSON.stringify(broken)}, { recursive: true });
    fs.writeFileSync(${JSON.stringify(path.join(broken, 'README.md'))}, 'half');
    fs.writeFileSync(file, JSON.stringify({ ${outer}: { '${partial}': ${JSON.stringify(recordAt(pluginEntry.ref)[outer][key])} } }));
    ${afterInstall(file)}
    process.exit(42);
  }\n` });
  const result = f.run(['--plugins', '--apply', '--agent', agent, '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  return { folder, broken, records: () => JSON.parse(fs.readFileSync(file, 'utf8'))[outer], earlier: record[outer], result };
}

test('--plugins puts the earlier plugin back when the failed replacement left a record', (t) => {
  for (const agent of ['grok', 'claude-code']) {
    const { folder, broken, records, earlier, result } = partialReplacement(t, agent);
    assert.match(result.stderr, /put the earlier Superpowers back/, agent);
    assert.equal(fs.readFileSync(path.join(folder, 'README.md'), 'utf8'), 'earlier', agent);
    assert.equal(broken !== folder && fs.existsSync(broken), false, agent);
    assert.deepEqual(records(), earlier, agent);
  }
});

test('--plugins keeps its copy of the earlier plugin and names it when it cannot put it back', (t) => {
  const { result } = partialReplacement(t, 'grok', (file) => `fs.rmSync(file); fs.mkdirSync(file); fs.writeFileSync(file + '/x', '');`);
  const store = /could not put the earlier Superpowers back.*copy is in (\S+)/.exec(result.stderr)?.[1];
  assert.ok(store, result.stderr);
  t.after(() => fs.rmSync(store, { recursive: true, force: true }));
  assert.match(result.stderr, /grok failed \(42\)/);
  assert.equal(fs.readFileSync(path.join(store, 'plugin/README.md'), 'utf8'), 'earlier');
});

test('--plugins never overwrites an ignored file when it moves the AGY clone', (t) => {
  const f = pluginFixture(t); f.mock('agy');
  const url = 'https://github.com/obra/superpowers';
  const upstream = path.join(f.prefix, 'upstream');
  const vendor = path.join(f.prefix, '.gemini/config/vendor/superpowers');
  const before = checkout(upstream, url);
  const git = (cwd, ...args) => {
    const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  fs.mkdirSync(path.dirname(vendor), { recursive: true });
  git(f.prefix, 'clone', '-q', upstream, vendor);
  git(vendor, 'remote', 'set-url', 'origin', url);
  const notes = 'skills/mine/notes.local';
  for (const [folder, text] of [[upstream, 'upstream'], [vendor, 'mine']]) {
    fs.mkdirSync(path.join(folder, 'skills/mine'), { recursive: true });
    fs.writeFileSync(path.join(folder, notes), text);
  }
  fs.appendFileSync(path.join(vendor, '.git/info/exclude'), '*.local\n');
  git(upstream, 'add', '-A'); git(upstream, 'commit', '-qm', 'Ship the file');
  setPluginRef(f, git(upstream, 'rev-parse', 'HEAD'));
  fs.writeFileSync(path.join(f.prefix, '.gitconfig'), `[url "file://${upstream}"]\n\tinsteadOf = ${url}\n`);
  const result = f.run(['--plugins', '--apply', '--agent', 'agy', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /git failed/);
  assert.equal(fs.readFileSync(path.join(vendor, notes), 'utf8'), 'mine');
  assert.equal(git(vendor, 'rev-parse', 'HEAD'), before);
});

test('--plugins never moves an installed Hermes plugin past its security scan', (t) => {
  const f = pluginFixture(t);
  const head = checkout(path.join(f.prefix, 'plugins/superpowers'), 'https://github.com/obra/superpowers');
  const run = () => f.echo(['--plugins', '--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  const other = run();
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, new RegExp(`Hermes has Superpowers at another commit.*--ref ${pluginEntry.ref}`));
  assert.doesNotMatch(other.stdout, /^run:/m);
  setPluginRef(f, head);
  const same = run();
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /^run: hermes -p default plugins enable superpowers$/m);
});

test('--plugins --apply removes a Hermes copy only when it matches the locked hash', (t) => {
  const f = pluginFixture(t);
  const copy = path.join(f.prefix, 'skills/brainstorming');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.cpSync(f.cached, copy, { recursive: true });
  const changed = path.join(f.prefix, 'skills/writing-plans');
  fs.mkdirSync(changed); fs.writeFileSync(path.join(changed, 'SKILL.md'), 'edited');
  const result = f.echo(['--plugins', '--apply', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(copy), false);
  assert.match(result.stderr, /kept .*skills\/writing-plans: not a NixKit link/);
  assert.equal(fs.readFileSync(path.join(changed, 'SKILL.md'), 'utf8'), 'edited');
  assert.match(fs.readFileSync(path.join(f.prefix, 'config.yaml'), 'utf8'), /disabled: \["superpowers:writing-plans"\]/);
});

test('a --skill selector naming a plugin skill points at --plugins', (t) => {
  const f = pluginFixture(t);
  const result = f.run(['--prefix', f.prefix, '--skill', 'sample-skill', '--skill', 'brainstorming']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, 'brainstorming comes from the Superpowers plugin; use --plugins\n');
});

test('--plugins fails without a plugin entry and with mixed Hermes and native agents', (t) => {
  const f = fixture(t);
  const missing = f.run(['--plugins', '--agent', 'codex', '--prefix', f.prefix]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /no plugin entry/);
  const g = pluginFixture(t);
  const mixed = g.echo(['--plugins', '--apply', '--agent', 'hermes', '--agent', 'codex', '--prefix', g.prefix]);
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.stderr, /Hermes and native agent targets cannot be mixed/);
  assert.equal(fs.existsSync(g.prefix), false);
});

test('--plugins keeps a shared link until every agent that reads it is selected', (t) => {
  const f = pluginFixture(t);
  const link = f.linkRetired();
  // Another agent's config may only look as if it loads the plugin, so it never counts.
  fs.mkdirSync(path.join(f.prefix, '.grok'), { recursive: true });
  fs.writeFileSync(path.join(f.prefix, '.grok/config.toml'), 'note = """\n[plugins]\nenabled = ["superpowers"]\n"""\n');
  const run = (...agents) => f.echo(['--plugins', '--apply', ...agents.flatMap((name) => ['--agent', name]), '--prefix', f.prefix]);
  const some = run('codex', 'opencode', 'pi');
  assert.equal(some.status, 0, some.stderr);
  assert.ok(some.stderr.includes(`kept ${link}: still used by grok\n`), some.stderr);
  assert.equal(fs.readlinkSync(link), f.cached);
  const all = run('codex', 'opencode', 'pi', 'grok');
  assert.equal(all.status, 0, all.stderr);
  assert.equal(fs.existsSync(link), false);
});

test('a Claude Code folder outside the home stops only a run that writes there', (t) => {
  const f = pluginFixture(t);
  const environment = { HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.base, 'elsewhere') };
  fs.mkdirSync(f.prefix, { recursive: true });
  const other = f.run(['--plugins', '--agent', 'codex'], environment);
  assert.equal(other.status, 0, other.stderr);
  const tools = f.run(['--tools'], environment);
  assert.equal(tools.status, 0, tools.stderr);
  const claude = f.run(['--plugins', '--agent', 'claude-code'], environment);
  assert.notEqual(claude.status, 0);
  assert.match(claude.stderr, /is outside your home; pass --prefix/);
});

test('--plugins prints the command that removes old copies only when this home no longer links to them', (t) => {
  const f = pluginFixture(t);
  f.linkRetired();
  const run = (...agents) => f.echo(['--plugins', '--apply', ...agents, '--prefix', f.prefix]);
  const some = run('--agent', 'codex');
  assert.equal(some.status, 0, some.stderr);
  assert.match(some.stderr, /Links in this home still use them/);
  assert.doesNotMatch(some.stderr, /rm -r/);
  const all = run(...sharedReaders);
  assert.equal(all.status, 0, all.stderr);
  assert.ok(all.stderr.includes(`rm -r '${f.cached}'`), all.stderr);
});

test('--plugins keeps old AGY links in a folder that Claude Code shares, in either order', (t) => {
  for (const agents of [['claude-code', 'agy'], ['agy', 'claude-code']]) {
    const f = pluginFixture(t);
    const link = f.linkRetired('.gemini/config/skills');
    const result = f.echo(['--plugins', '--apply', ...agents.flatMap((name) => ['--agent', name])], {
      HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.prefix, '.gemini/config'),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readlinkSync(link), f.cached);
    assert.match(result.stderr, /remove it once both AGY's command line and its app list this skill/);
  }
});

test('--plugins offers no cleanup while the usual Claude folder still links to the old copies', (t) => {
  const f = pluginFixture(t);
  f.linkRetired('.claude/skills');
  const result = f.echo(['--plugins', '--apply', '--agent', 'claude-code'], { HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.prefix, '.claude-work') });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Links in this home still use them/);
});

test('--plugins needs AGY itself, not only Git', (t) => {
  const f = pluginFixture(t);
  const node = path.join(f.base, 'node only'); fs.mkdirSync(node); fs.symlinkSync(process.execPath, path.join(node, 'node'));
  const result = f.run(['--plugins', '--apply', '--agent', 'agy', '--prefix', f.prefix], { PATH: `${node}:/usr/bin:/bin` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /agy: agy is not installed or not on PATH/);
  assert.doesNotMatch(result.stdout, /^run:/m);
});

test('--skills links into the folder that CLAUDE_CONFIG_DIR names', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.prefix, { recursive: true });
  const result = f.run(['--apply', '--offline', '--skills', '--agent', 'claude-code'], { HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.prefix, '.claude-work') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(path.join(f.prefix, '.claude-work/skills/sample-skill')), f.skill);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
});

test('a failed plugin command in a combined run restores the skills that moved', (t) => {
  const f = movedPinFixture(t);
  const sources = path.join(f.root, 'sources.json');
  fs.writeFileSync(sources, JSON.stringify([...JSON.parse(fs.readFileSync(sources, 'utf8')), pluginEntry]));
  f.mock('codex', { fail: true });
  const failed = f.run([...f.args, '--skills', '--plugins']);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /codex failed/);
  assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
  assert.equal(f.lockText(), f.oldLock);
  assert.deepEqual(f.leftovers(), []);
  f.mock('codex');
  const ran = f.run([...f.args, '--skills', '--plugins']);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(fs.readFileSync(f.document, 'utf8'), 'upstream fixture');
  assert.deepEqual(f.leftovers(), []);
});

test('--plugins removes the checkout links of Claude Code even when its home folder is shared', (t) => {
  const f = pluginFixture(t);
  const home = f.linkRetired();
  const checkout = path.join(f.root, '.claude/skills/brainstorming');
  fs.mkdirSync(path.dirname(checkout), { recursive: true });
  fs.symlinkSync('../../.agents/skills/brainstorming', checkout);
  const result = f.echo(['--plugins', '--apply', '--agent', 'claude-code'], { HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.prefix, '.agents') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(home), f.cached);
  assert.equal(fs.lstatSync(checkout, { throwIfNoEntry: false }), undefined);
});

test('a failed run restores the old skill and lock, and keeps an edit made to the new copy', (t) => {
  const f = movedPinFixture(t);
  f.mock('brew', { fail: true, body: `fs.writeFileSync(${JSON.stringify(f.document)}, 'late edit');\n` });
  const result = f.run([...f.args, '--skills', '--tools']);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
  assert.equal(f.lockText(), f.oldLock);
  const kept = /kept your edited copy of sample-skill at (\S.*)$/m.exec(result.stderr)?.[1];
  assert.ok(kept, result.stderr);
  assert.equal(fs.readFileSync(path.join(kept, 'SKILL.md'), 'utf8'), 'late edit');
  assert.equal(fs.existsSync(path.join(f.root, '.nixkit-transaction.json')), false);
});

test('an edit saved while a moved pin is published survives the rollback', (t) => {
  const f = movedPinFixture(t);
  const result = f.run(f.args, { NIXKIT_TEST_EDIT: f.skill });
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
  assert.equal(f.lockText(), f.oldLock);
  const kept = /kept your edited copy of sample-skill at (\S.*)$/m.exec(result.stderr)?.[1];
  assert.equal(fs.readFileSync(path.join(kept, 'SKILL.md'), 'utf8'), 'edited\n');
});

test('--plugins never offers to delete an old copy that was edited', (t) => {
  const f = pluginFixture(t);
  fs.writeFileSync(path.join(f.cached, 'SKILL.md'), 'my edit');
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /rm -r/);
  assert.match(result.stderr, /brainstorming is not an unchanged NixKit copy, so check it by hand/);
});

test('--instructions follows CLAUDE_CONFIG_DIR like --skills does', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.prefix, { recursive: true });
  const result = f.run(['--apply', '--instructions', '--agent', 'claude-code'], { HOME: f.prefix, CLAUDE_CONFIG_DIR: path.join(f.prefix, '.claude-work') });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.lstatSync(path.join(f.prefix, '.claude-work/CLAUDE.md')).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
});

test('--plugins needs OpenCode itself before it removes a link OpenCode reads', (t) => {
  for (const listed of [false, true]) {
    const f = pluginFixture(t);
    for (const name of ['codex', 'grok', 'npx']) f.mock(name);
    const link = f.linkRetired();
    const config = path.join(f.prefix, '.config/opencode/opencode.json');
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ plugins: listed ? ['superpowers@git+https://github.com/obra/superpowers.git'] : [] }));
    const node = path.join(f.base, 'node only'); fs.mkdirSync(node); fs.symlinkSync(process.execPath, path.join(node, 'node'));
    const result = f.run(['--plugins', '--apply', ...sharedReaders, '--prefix', f.prefix], { PATH: `${f.bin}:${node}:/usr/bin:/bin` });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /opencode: opencode is not installed or not on PATH/);
    assert.equal(fs.readlinkSync(link), f.cached);
  }
});

test('--plugins gives its commands one absolute Claude folder and no inherited Git folder', (t) => {
  const f = pluginFixture(t);
  fs.mkdirSync(f.prefix, { recursive: true });
  f.mock('claude', { body: `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({env:['CLAUDE_CONFIG_DIR','GIT_DIR','GIT_WORK_TREE'].map((key)=>process.env[key]??null)})+'\\n');\n` });
  const result = f.run(['--plugins', '--apply', '--agent', 'claude-code'], {
    HOME: f.prefix, CLAUDE_CONFIG_DIR: path.relative(f.root, path.join(f.prefix, '.claude-work')), GIT_DIR: '/elsewhere/.git', GIT_WORK_TREE: '/elsewhere',
  });
  assert.equal(result.status, 0, result.stderr);
  const environments = f.commands().filter((entry) => entry.env).map((entry) => entry.env);
  assert.equal(environments.length, 3);
  for (const environment of environments) assert.deepEqual(environment, [fs.realpathSync(path.join(f.prefix, '.claude-work')), null, null]);
});

test('--plugins stops when the agent reads its config somewhere else', (t) => {
  const f = pluginFixture(t);
  fs.mkdirSync(f.prefix, { recursive: true });
  for (const [agent, key] of [['codex', 'CODEX_HOME'], ['grok', 'GROK_HOME'], ['opencode', 'XDG_CONFIG_HOME'], ['opencode', 'OPENCODE_CONFIG_DIR']]) {
    const run = (value, ...rest) => f.run(['--plugins', '--agent', agent, ...rest], { HOME: f.prefix, [key]: value });
    const stopped = run(path.join(f.prefix, 'work'));
    assert.notEqual(stopped.status, 0, key);
    assert.ok(stopped.stderr.includes(`${agent}: ${key} points at another folder`), stopped.stderr);
    assert.equal(run(path.join(f.prefix, 'work'), '--prefix', f.prefix).status, 0, key);
  }
  const usual = f.run(['--plugins', '--agent', 'codex'], { HOME: f.prefix, CODEX_HOME: path.join(f.prefix, '.codex') });
  assert.equal(usual.status, 0, usual.stderr);
});

test('--plugins keeps old AGY links', (t) => {
  const f = pluginFixture(t);
  const link = f.linkRetired('.gemini/config/skills');
  const result = f.echo(['--plugins', '--apply', '--agent', 'agy', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(link), f.cached);
  assert.ok(result.stderr.includes(`kept ${link}: remove it once both AGY's command line and its app list this skill from vendor/superpowers\n`), result.stderr);
});

test('--plugins ignores a damaged copy lock that it does not need', (t) => {
  const f = pluginFixture(t);
  fs.writeFileSync(path.join(f.root, 'skills-lock.json'), '{"version":');
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
});

test('--plugins uses CLAUDE_CONFIG_DIR without --prefix and <prefix>/.claude with it', (t) => {
  const f = pluginFixture(t);
  const home = f.prefix;
  const configDir = path.join(home, '.claude-work');
  const link = f.linkRetired('.claude-work/skills');
  fs.mkdirSync(path.join(configDir, 'plugins'));
  fs.writeFileSync(path.join(configDir, 'plugins/installed_plugins.json'), claudeRecord('b'.repeat(40)));
  const result = f.echo(['--plugins', '--apply', '--agent', 'claude-code'], { HOME: home, CLAUDE_CONFIG_DIR: configDir });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^run: claude plugin uninstall superpowers@nixkit /m);
  assert.equal(fs.existsSync(link), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8')).permissions.deny, ['Skill(superpowers:writing-plans)']);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
  const explicit = f.echo(['--plugins', '--apply', '--agent', 'claude-code', '--prefix', home], { HOME: home, CLAUDE_CONFIG_DIR: configDir });
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(explicit.stdout, /^run: claude plugin install superpowers@nixkit --scope user$/m);
  assert.ok(fs.existsSync(path.join(home, '.claude/settings.json')));
});

test('--plugins detects an OpenCode plugin listed as an object', (t) => {
  const f = pluginFixture(t);
  const config = path.join(f.prefix, '.config/opencode/opencode.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ plugins: [{ package: `superpowers@git+https://github.com/obra/superpowers.git#${pluginEntry.ref}` }] }));
  const result = f.run(['--plugins', '--agent', 'opencode', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /^run:/m);
});

test('--plugins uses an existing opencode.jsonc and refuses two OpenCode configs', (t) => {
  const f = pluginFixture(t);
  const directory = path.join(f.prefix, '.config/opencode');
  fs.mkdirSync(directory, { recursive: true });
  const jsonc = path.join(directory, 'opencode.jsonc'); const json = path.join(directory, 'opencode.json');
  fs.writeFileSync(jsonc, '{"theme":"dark"}\n');
  const run = () => f.echo(['--plugins', '--apply', '--agent', 'opencode', '--prefix', f.prefix]);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(json), false);
  const config = JSON.parse(fs.readFileSync(jsonc, 'utf8'));
  assert.equal(config.theme, 'dark');
  assert.equal(config.permissions[0].resource, 'writing-plans');
  assert.doesNotMatch(run().stdout, /^run:/m);
  fs.writeFileSync(json, '{}\n');
  const both = run();
  assert.notEqual(both.status, 0);
  assert.match(both.stderr, /opencode: .*opencode\.json and .*opencode\.jsonc both exist/);
  fs.rmSync(json); fs.writeFileSync(jsonc, '{ // mine\n}\n');
  const commented = run();
  assert.notEqual(commented.status, 0);
  assert.match(commented.stderr, /opencode\.jsonc has comments/);
  assert.equal(fs.existsSync(json), false);
});

// A cached skill whose pin then moves in sources.json, as a merged daily update leaves it.
function movedPinFixture(t) {
  const f = fixture(t);
  const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix];
  const first = f.run([...args, '--offline']);
  assert.equal(first.status, 0, first.stderr);
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
    reviewedSource(), { repo: 'example/skills', ref: '2'.repeat(40), skills: ['sample-skill'] },
  ]));
  f.mock('npx', { fetch: true });
  const document = path.join(f.skill, 'SKILL.md');
  const lockText = () => fs.readFileSync(path.join(f.root, 'skills-lock.json'), 'utf8');
  const leftovers = () => fs.readdirSync(f.root).filter((name) => /^\.nixkit-|^skills-lock\.json\./.test(name));
  return { ...f, args, document, lockText, leftovers, oldText: fs.readFileSync(document, 'utf8'), oldLock: lockText() };
}

test('rerunning the installer applies a moved pin to the cache, the lock and existing links', (t) => {
  const f = movedPinFixture(t);
  const result = f.run(f.args);
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.stringify(f.commands()[0].args), /example\/skills\/tree\/2{40}/);
  assert.equal(fs.readFileSync(path.join(f.prefix, '.agents/skills/sample-skill/SKILL.md'), 'utf8'), 'upstream fixture');
  const entry = JSON.parse(f.lockText()).skills['sample-skill'];
  assert.equal(entry.ref, '2'.repeat(40));
  assert.equal(entry.sha256, directoryHash(f.skill));
  assert.deepEqual(f.leftovers(), []);
});

test('a moved pin never replaces a cached skill that was edited', (t) => {
  const f = movedPinFixture(t);
  fs.writeFileSync(f.document, 'my edit');
  const result = f.run(f.args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content hash mismatch for sample-skill/);
  assert.equal(fs.readFileSync(f.document, 'utf8'), 'my edit');
  assert.equal(f.lockText(), f.oldLock);
  assert.deepEqual(f.commands(), []);
});

test('a skill that now comes from another repository is not replaced by itself', (t) => {
  const f = movedPinFixture(t);
  const sources = path.join(f.root, 'sources.json');
  fs.writeFileSync(sources, fs.readFileSync(sources, 'utf8').replace('example/skills', 'other/skills'));
  const result = f.run(f.args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sample-skill now comes from other\/skills instead of example\/skills/);
  assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
  assert.equal(f.lockText(), f.oldLock);
  assert.deepEqual(f.commands(), []);
  // The message's own advice works.
  fs.renameSync(f.skill, path.join(f.base, 'aside'));
  const moved = f.run(f.args);
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(JSON.parse(f.lockText()).skills['sample-skill'].repo, 'other/skills');
});

test('a moved pin needs the network, and a failed fetch keeps the old skill', (t) => {
  const f = movedPinFixture(t);
  const offline = f.run([...f.args, '--offline']);
  assert.notEqual(offline.status, 0);
  assert.match(offline.stderr, /Offline skill files missing or outdated: sample-skill/);
  f.mock('npx', { fail: true });
  assert.notEqual(f.run(f.args).status, 0);
  assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
  assert.equal(f.lockText(), f.oldLock);
  assert.deepEqual(f.leftovers(), []);
});

for (const point of ['after-cache-retire', 'after-cache-publish', 'after-lock-publish']) {
  test(`a moved pin interrupted ${point} restores the old skill and then applies`, (t) => {
    const f = movedPinFixture(t);
    assert.notEqual(f.run(f.args, { NIXKIT_TEST_CRASH: point }).status, 0);
    assert.ok(f.leftovers().includes('.nixkit-transaction.json'));
    // The recovering run cannot fetch, so what it leaves behind is the restored state.
    f.mock('npx', { fail: true });
    assert.notEqual(f.run(f.args).status, 0);
    assert.equal(fs.readFileSync(f.document, 'utf8'), f.oldText);
    assert.equal(f.lockText(), f.oldLock);
    f.mock('npx', { fetch: true });
    const result = f.run(f.args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(f.document, 'utf8'), 'upstream fixture');
    assert.deepEqual(f.leftovers(), []);
  });
}

test('--plugins keeps shared links when a later agent fails to install', (t) => {
  const f = pluginFixture(t);
  f.mock('codex'); f.mock('opencode'); f.mock('grok', { fail: true });
  const link = f.linkRetired();
  const failed = f.run(['--plugins', '--apply', ...sharedReaders, '--prefix', f.prefix]);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /grok failed \(42\)/);
  assert.equal(fs.readlinkSync(link), f.cached);
  f.mock('grok');
  const result = f.run(['--plugins', '--apply', ...sharedReaders, '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(link), false);
});

test('--plugins removes the checkout\'s own Claude link and names the retired cache', (t) => {
  const f = pluginFixture(t);
  const link = path.join(f.root, '.claude/skills/brainstorming');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync('../../.agents/skills/brainstorming', link);
  const mine = path.join(f.root, '.claude/skills/writing-plans');
  fs.symlinkSync(f.base, mine);
  const codex = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix]);
  assert.equal(codex.status, 0, codex.stderr);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'only Claude Code reads this link');
  const claude = f.echo(['--plugins', '--apply', '--agent', 'claude-code', '--prefix', f.prefix]);
  assert.equal(claude.status, 0, claude.stderr);
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.readlinkSync(mine), f.base);
  assert.ok(claude.stderr.includes(`kept the old copies in ${path.dirname(f.cached)}: brainstorming.`), claude.stderr);
  assert.ok(fs.existsSync(f.cached));
});

test('--plugins points the hermes command at the selected profile', (t) => {
  const body = `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({home:process.env.HERMES_HOME})+'\\n');\n`;
  for (const [directory, flags] of [['hermes root', ['-p', 'default']], ['hermes root/profiles/work', []]]) {
    const f = pluginFixture(t); f.mock('hermes', { body });
    const home = path.join(f.base, directory);
    fs.mkdirSync(home, { recursive: true });
    const result = f.run(['--plugins', '--apply', '--agent', 'hermes', '--prefix', home], { HERMES_HOME: '/elsewhere' });
    assert.equal(result.status, 0, result.stderr);
    const [command, environment] = f.commands();
    // A root home would otherwise follow the active profile that `hermes profile use` saved.
    assert.deepEqual(command.args, [...flags, 'plugins', 'install', 'obra/superpowers', '--ref', pluginEntry.ref, '--enable']);
    assert.equal(environment.home, home);
  }
});

test('--plugins refuses an AGY vendor folder that is not a Superpowers clone', (t) => {
  const cases = {
    'another origin': (vendor) => {
      cloneOf('https://github.com/someone/else', vendor);
    },
    'an incomplete clone inside another checkout': (vendor, base) => {
      cloneOf('https://github.com/someone/else', base);
      fs.mkdirSync(path.join(vendor, '.git'), { recursive: true });
      fs.writeFileSync(path.join(vendor, '.git/config'), '[remote "origin"]\n\turl = https://github.com/obra/superpowers\n');
    },
    'a link to another checkout': (vendor, base) => {
      const elsewhere = path.join(base, 'elsewhere');
      fs.mkdirSync(path.join(elsewhere, '.git'), { recursive: true });
      fs.writeFileSync(path.join(elsewhere, '.git/config'), '[remote "origin"]\n\turl = https://github.com/obra/superpowers\n');
      fs.symlinkSync(elsewhere, vendor);
    },
    'a worktree file': (vendor) => { fs.mkdirSync(vendor); fs.writeFileSync(path.join(vendor, '.git'), 'gitdir: /elsewhere\n'); },
    'a folder without Git': (vendor) => { fs.mkdirSync(vendor); fs.writeFileSync(path.join(vendor, 'mine'), 'keep'); },
  };
  for (const [label, create] of Object.entries(cases)) {
    const f = pluginFixture(t);
    const vendor = path.join(f.prefix, '.gemini/config/vendor/superpowers');
    fs.mkdirSync(path.dirname(vendor), { recursive: true });
    create(vendor, f.base);
    const result = f.echo(['--plugins', '--apply', '--agent', 'agy', '--prefix', f.prefix]);
    assert.notEqual(result.status, 0, label);
    assert.ok(result.stderr.includes(`agy: ${vendor} is not a clone of https://github.com/obra/superpowers`), `${label}: ${result.stderr}`);
    assert.doesNotMatch(result.stdout, /^run:/m, label);
  }
});

test('a moved pin keeps an edit made while the new revision is fetched', (t) => {
  const f = movedPinFixture(t);
  f.mock('npx', { fetch: true, body: `fs.writeFileSync(${JSON.stringify(f.document)}, 'my edit');\n` });
  const result = f.run(f.args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content hash mismatch for sample-skill/);
  assert.equal(fs.readFileSync(f.document, 'utf8'), 'my edit');
  assert.equal(f.lockText(), f.oldLock);
});

test('a replaced copy that changes before cleanup is kept and named', (t) => {
  const f = movedPinFixture(t);
  // The tools step runs after the replacement, which is where a late save would land.
  f.mock('brew', { body: `
for (const name of fs.readdirSync(process.cwd()).filter((entry) => entry.startsWith('.nixkit-fetch-'))) {
  const file = path.join(process.cwd(), name, 'SKILL.md');
  if (fs.existsSync(file)) fs.writeFileSync(file, 'late edit');
}
` });
  for (const name of ['npm', 'uv', 'agent-browser']) f.mock(name);
  const result = f.run([...f.args, '--skills', '--tools']);
  assert.equal(result.status, 0, result.stderr);
  const kept = /kept (\S.*\.nixkit-fetch-[a-f0-9]+): /.exec(result.stderr)?.[1];
  assert.ok(kept, result.stderr);
  assert.equal(fs.readFileSync(path.join(kept, 'SKILL.md'), 'utf8'), 'late edit');
});

test('--plugins runs each native command in the home that the prefix names', (t) => {
  const f = pluginFixture(t);
  const body = `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({env:['HOME','CLAUDE_CONFIG_DIR','CODEX_HOME','GROK_HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','OPENCODE_CONFIG'].map((key)=>process.env[key]??null)})+'\\n');\n`;
  for (const name of ['claude', 'codex', 'grok']) f.mock(name, { body });
  const result = f.run(['--plugins', '--apply', '--agent', 'claude-code', '--agent', 'codex', '--agent', 'grok', '--prefix', f.prefix], {
    HOME: f.base, CLAUDE_CONFIG_DIR: path.join(f.base, 'live'), CODEX_HOME: '/live', GROK_HOME: '/live', XDG_CONFIG_HOME: '/live',
    XDG_DATA_HOME: '/live', OPENCODE_CONFIG: '/live/opencode.json',
  });
  assert.equal(result.status, 0, result.stderr);
  const environments = f.commands().filter((entry) => entry.env).map((entry) => entry.env);
  assert.equal(environments.length, 7);
  for (const environment of environments) assert.deepEqual(environment, [f.prefix, null, null, null, null, null, null]);
});

test('--plugins does not count a plugin that is turned off as installed', (t) => {
  const cases = [
    ['claude-code', '.claude/settings.json', JSON.stringify({ enabledPlugins: { 'superpowers@nixkit': false } }), 'claude plugin install superpowers@nixkit --scope user'],
    ['codex', '.codex/config.toml', '[plugins."superpowers@nixkit"]\nenabled = false # off\n', 'codex plugin add superpowers@nixkit'],
    ['grok', '.grok/installed-plugins/registry.json', grokRegistry('https://github.com/obra/superpowers', pluginEntry.ref), 'grok plugin enable superpowers'],
    ['grok', '.grok/installed-plugins/registry.json', grokRegistry('https://github.com/else/superpowers'), `grok plugin install obra/superpowers@${pluginEntry.ref} --trust`],
  ];
  for (const [agent, relative, contents, command] of cases) {
    const f = pluginFixture(t);
    const file = path.join(f.prefix, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    const result = f.run(['--plugins', '--agent', agent, '--prefix', f.prefix]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`run: ${command}\n`), `${agent}: ${result.stdout}`);
  }
});

test('a plugin problem stops a combined run before any skill is installed', (t) => {
  const f = pluginFixture(t);
  const config = path.join(f.prefix, '.config/opencode/opencode.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, '{ // mine\n}\n');
  const before = treeSnapshot(f.prefix);
  const result = f.echo(['--apply', '--offline', '--skills', '--plugins', '--agent', 'opencode', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Nothing was changed/);
  assert.deepEqual(treeSnapshot(f.prefix), before);
});

test('a failed run puts back a replaced copy that was edited meanwhile', (t) => {
  const f = movedPinFixture(t);
  f.mock('brew', { fail: true, body: `
for (const name of fs.readdirSync(process.cwd()).filter((entry) => entry.startsWith('.nixkit-fetch-'))) {
  const file = path.join(process.cwd(), name, 'SKILL.md');
  if (fs.existsSync(file)) fs.writeFileSync(file, 'late edit');
}
` });
  assert.notEqual(f.run([...f.args, '--skills', '--tools']).status, 0);
  assert.equal(fs.readFileSync(f.document, 'utf8'), 'late edit');
  assert.equal(f.lockText(), f.oldLock);
  assert.deepEqual(f.leftovers(), []);
});

test('--plugins checks the links it will remove before it changes anything', (t) => {
  const f = pluginFixture(t);
  const real = path.join(f.base, 'real skills');
  fs.mkdirSync(real);
  fs.symlinkSync(f.cached, path.join(real, 'brainstorming'));
  fs.mkdirSync(path.join(f.prefix, '.claude'), { recursive: true });
  fs.symlinkSync(real, path.join(f.prefix, '.claude/skills'));
  const result = f.echo(['--plugins', '--apply', '--agent', 'claude-code', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Nothing was changed/);
  assert.doesNotMatch(result.stdout, /^run:/m);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude/settings.json')), false);
});

test('--plugins names the skills to turn off by hand when a config has its own skills settings', (t) => {
  const f = pluginFixture(t);
  const config = path.join(f.prefix, '.grok/config.toml');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, '[skills]\nmine = true\n');
  const result = f.echo(['--plugins', '--apply', '--agent', 'grok', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(config, 'utf8'), '[skills]\nmine = true\n');
  assert.ok(result.stderr.includes(`${config} has its own skills settings. Turn these off there by hand: writing-plans, superpowers:writing-plans\n`), result.stderr);
});

test('--plugins keeps shared links when CLAUDE_CONFIG_DIR is the shared folder, in any spelling', (t) => {
  for (const [folder, reason] of [['.agents', /still used by codex, opencode, pi, grok\n/], ['.gemini/config', /once both AGY's command line and its app list this skill/]]) {
    for (const name of [folder, folder.toUpperCase()]) {
      const f = pluginFixture(t);
      const link = f.linkRetired(`${folder}/skills`);
      const configured = path.join(f.prefix, name);
      if (!fs.existsSync(configured)) continue; // This disk tells upper and lower case apart.
      const result = f.echo(['--plugins', '--apply', '--agent', 'claude-code'], { HOME: f.prefix, CLAUDE_CONFIG_DIR: configured });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, reason);
      assert.equal(fs.readlinkSync(link), f.cached);
    }
  }
});

test('--plugins does not overwrite a config edited while it runs', (t) => {
  const f = pluginFixture(t);
  const config = path.join(f.prefix, '.codex/config.toml');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, 'model = "old"\n');
  const result = f.echo(['--plugins', '--apply', '--agent', 'codex', '--prefix', f.prefix], { NIXKIT_TEST_EDIT: config });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /config\.toml changed while it was being updated/);
  assert.equal(fs.readFileSync(config, 'utf8'), 'edited\n');
});

test('a Python cache made by running a skill is removed instead of counting as an edit', (t) => {
  const f = fixture(t);
  const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix];
  assert.equal(f.run([...args, '--offline']).status, 0);
  const cache = path.join(f.skill, '__pycache__');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'tool.cpython-313.pyc'), 'bytecode');
  const result = f.run([...args, '--offline']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /Removed Python cache .*sample-skill\/__pycache__/);
  assert.equal(fs.existsSync(cache), false);
});

test('a moved pin replaces a cached skill whose only change is a Python cache', (t) => {
  const f = movedPinFixture(t);
  fs.mkdirSync(path.join(f.skill, '__pycache__'));
  fs.writeFileSync(path.join(f.skill, '__pycache__/tool.cpython-313.pyc'), 'bytecode');
  const result = f.run(f.args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(f.lockText()).skills['sample-skill'].ref, '2'.repeat(40));
});

test('a Python cache next to a real edit still stops the installer and is kept', (t) => {
  const f = movedPinFixture(t);
  fs.mkdirSync(path.join(f.skill, '__pycache__'));
  fs.writeFileSync(path.join(f.skill, '__pycache__/tool.cpython-313.pyc'), 'bytecode');
  fs.writeFileSync(f.document, 'my edit');
  const result = f.run(f.args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content hash mismatch for sample-skill/);
  assert.equal(fs.existsSync(path.join(f.skill, '__pycache__/tool.cpython-313.pyc')), true);
  assert.equal(f.lockText(), f.oldLock);
});

test('a preview leaves a Python cache in place', (t) => {
  const f = fixture(t);
  assert.equal(f.run(['--apply', '--agent', 'codex', '--prefix', f.prefix, '--offline']).status, 0);
  const cache = path.join(f.skill, '__pycache__');
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, 'tool.cpython-313.pyc'), 'bytecode');
  const result = f.run(['--agent', 'codex', '--prefix', f.prefix, '--offline']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(cache, 'tool.cpython-313.pyc')), true);
});

test('a cache folder holding anything but bytecode is never removed', (t) => {
  const cases = {
    'a note': (cache) => fs.writeFileSync(path.join(cache, 'notes.txt'), 'mine'),
    'a subfolder': (cache) => fs.mkdirSync(path.join(cache, 'more')),
    'a link': (cache) => fs.symlinkSync('../SKILL.md', path.join(cache, 'tool.cpython-313.pyc')),
  };
  for (const [label, create] of Object.entries(cases)) {
    const f = fixture(t);
    const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix, '--offline'];
    assert.equal(f.run(args).status, 0);
    const cache = path.join(f.skill, '__pycache__');
    fs.mkdirSync(cache);
    if (label !== 'a link') fs.writeFileSync(path.join(cache, 'tool.cpython-313.pyc'), 'bytecode');
    create(cache);
    const result = f.run(args);
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, /Content hash mismatch for sample-skill/, label);
    assert.ok(fs.readdirSync(cache).length >= 1, label);
  }
});

test('a moved pin removes a Python cache written while the new revision is fetched', (t) => {
  const f = movedPinFixture(t);
  const cache = path.join(f.skill, '__pycache__');
  f.mock('npx', { fetch: true, body: `fs.mkdirSync(${JSON.stringify(cache)}); fs.writeFileSync(${JSON.stringify(path.join(cache, 'tool.cpython-313.pyc'))}, 'bytecode');\n` });
  const result = f.run(f.args);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Removed Python cache .*__pycache__/);
  assert.equal(JSON.parse(f.lockText()).skills['sample-skill'].ref, '2'.repeat(40));
});
