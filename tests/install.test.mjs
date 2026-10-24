import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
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

function fixture(t, { cached = true, skills = ['sample-skill'], locked = cached } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harness-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'checkout with spaces');
  const prefix = path.join(base, 'link destinations');
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'commands.jsonl');
  fs.mkdirSync(root); fs.mkdirSync(bin);
  fs.copyFileSync(path.join(repository, 'install.mjs'), path.join(root, 'install.mjs'));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Shared fixture instructions.\n');
  fs.writeFileSync(path.join(root, 'sources.json'), JSON.stringify([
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
  function mock(name, { fail = false, fetch = false, exists = false, body = '' } = {}) {
    const program = `#!${process.execPath}\n` +
      `const fs = require('node:fs'); const path = require('node:path');\n` +
      `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({name:${JSON.stringify(name)},args:process.argv.slice(2)})+'\\n');\n` +
      (name === 'claude' ? `if(process.argv[3]==='get')process.exit(${exists ? 0 : 1});\n` : '') +
      (fetch ? `const folder=path.join(process.cwd(),'.agents/skills/sample-skill');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),'upstream fixture');\n` : '') +
      body +
      `process.exit(${fail ? 42 : 0});\n`;
    fs.writeFileSync(path.join(bin, name), program, { mode: 0o755 });
  }
  function run(args = [], environment = {}) {
    return spawnSync(process.execPath, [path.join(root, 'install.mjs'), ...args], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HARNESS_TEST_LOG: log, ...environment },
    });
  }
  const commands = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { base, root, prefix, skill, bin, log, mock, run, commands };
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

test('offline install is repeatable and uses the four native discovery/instruction paths', (t) => {
  const f = fixture(t);
  const args = ['--apply', '--offline', '--instructions', '--prefix', f.prefix];
  for (let iteration = 0; iteration < 2; iteration++) assert.equal(f.run(args).status, 0);
  for (const directory of ['.agents/skills', '.claude/skills']) {
    const target = path.join(f.prefix, directory, 'sample-skill');
    assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
    assert.equal(fs.realpathSync(target), f.skill);
  }
  for (const target of ['.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.pi/agent/AGENTS.md', '.claude/CLAUDE.md']) {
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

test('successful fetch installs links; cached rerun does not fetch again', (t) => {
  const f = fixture(t, { cached: false }); f.mock('npx', { fetch: true });
  const args = ['--apply', '--agent', 'codex', '--prefix', f.prefix];
  assert.equal(f.run(args).status, 0);
  assert.equal(f.run(args).status, 0);
  assert.equal(f.commands().length, 1);
  assert.equal(fs.realpathSync(path.join(f.prefix, '.agents/skills/sample-skill')), f.skill);
  assert.equal(fs.existsSync(path.join(f.prefix, '.claude')), false);
});

test('offline install fails clearly when a selected skill is missing', (t) => {
  const f = fixture(t, { cached: false });
  const result = f.run(['--apply', '--offline', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Offline skill files missing/);
  assert.equal(fs.existsSync(f.prefix), false);
});

test('MCP registration uses native commands for all four agents and does not fetch skills', (t) => {
  const f = fixture(t);
  for (const name of ['codex', 'opencode', 'pi', 'claude']) f.mock(name);
  const result = f.run(['--apply', '--mcp']);
  assert.equal(result.status, 0, result.stderr);
  const allCommands = f.commands();
  const commands = allCommands.filter((command) => command.args[1] === 'add');
  assert.equal(commands.length, 8);
  assert.equal(allCommands.filter((command) => command.args[1] === 'get').length, 2);
  for (const name of ['codex', 'opencode', 'pi']) {
    assert.deepEqual(commands.find((c) => c.name === name).args,
      ['mcp', 'add', 'harness-supermemory', '--url', 'https://mcp.supermemory.ai/mcp']);
  }
  assert.deepEqual(commands.find((c) => c.name === 'claude').args,
    ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'harness-supermemory', 'https://mcp.supermemory.ai/mcp']);
  for (const command of commands) assert.ok(command.args.some((arg) => ['harness-supermemory', 'harness-exa'].includes(arg)));
});

test('existing Claude MCP entries are preserved on repeat setup', (t) => {
  const f = fixture(t); f.mock('claude', { exists: true });
  const result = f.run(['--apply', '--mcp', '--agent', 'claude-code']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already exists; preserving/);
  assert.deepEqual(f.commands().map((command) => command.args[1]), ['get', 'get']);
});

test('native MCP command failure is not reported as successful setup', (t) => {
  const f = fixture(t); f.mock('codex', { fail: true });
  const result = f.run(['--apply', '--mcp', '--agent', 'codex']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /failed/);
  assert.equal(f.commands().length, 1);
});

test('custom link prefixes cannot accidentally redirect MCP account configuration', (t) => {
  const f = fixture(t); f.mock('codex');
  const result = f.run(['--apply', '--mcp', '--agent', 'codex', '--prefix', f.prefix]);
  assert.notEqual(result.status, 0);
  assert.deepEqual(f.commands(), []);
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

test('--agent all remains the original four agents and creates no Hermes destination', (t) => {
  const f = fixture(t);
  const result = f.run(['--apply', '--offline', '--agent', 'all', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(f.prefix, 'skills/sample-skill')), false);
  assert.equal(fs.lstatSync(path.join(f.prefix, '.agents/skills/sample-skill')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(f.prefix, '.claude/skills/sample-skill')).isSymbolicLink(), true);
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

test('invalid skill provenance blocks combined MCP setup before any command or destination change', (t) => {
  const f = fixture(t);
  f.mock('codex');
  const home = path.join(f.base, 'isolated-home');
  const lockPath = path.join(f.root, 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.skills['sample-skill'].sha256 = '0'.repeat(64);
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  const result = f.run(['--apply', '--offline', '--skills', '--mcp', '--agent', 'codex'], { HOME: home });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hash/i);
  assert.deepEqual(f.commands(), []);
  assert.equal(fs.existsSync(home), false);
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

test('failed MCP registration occurs before skill destination commit', (t) => {
  const f = fixture(t); f.mock('codex', { fail: true });
  const home = path.join(f.base, 'home');
  fs.mkdirSync(home);
  const result = f.run(['--apply', '--offline', '--skills', '--mcp', '--agent', 'codex'], { HOME: home });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(home, '.agents/skills/sample-skill')), false);
});

test('later source fetch failure leaves cache and lock unchanged', (t) => {
  const f = fixture(t, { cached: false, skills: ['first-skill', 'second-skill'] });
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([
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
  fs.writeFileSync(path.join(f.root, 'sources.json'), JSON.stringify([{ local: 'skills', skills: ['watch'] }]));
  return { ...f, localSkill: skill };
}

test('strict source union rejects mixed, extra, absolute, and traversing local records', (t) => {
  const invalid = [
    { local: 'skills', repo: 'x/y', ref: '1'.repeat(40), skills: ['watch'] },
    { local: 'skills', skills: ['watch'], extra: true },
    { local: '/tmp', skills: ['watch'] },
    { local: '../skills', skills: ['watch'] },
    { repo: 'x/y', ref: 'main', skills: ['watch'] },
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

test('offline first local install needs no npx cache or integrity lock', (t) => {
  const f = localSourceFixture(t); f.mock('npx', { fail: true });
  const result = f.run(['--apply', '--offline', '--agent', 'codex', '--skill', 'watch', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  const destination = path.join(f.prefix, '.agents/skills/watch');
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(destination), f.localSkill);
  assert.equal(fs.existsSync(path.join(f.root, '.agents/skills/watch')), false);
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
    { repo: 'example/skills', ref: '1'.repeat(40), skills: ['sample-skill'] },
    { local: 'skills', skills: ['watch'] },
  ]));
  const lockPath = path.join(f.root, 'skills-lock.json'); const before = fs.readFileSync(lockPath);
  const result = f.run(['--apply', '--offline', '--agent', 'hermes', '--prefix', f.prefix]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(lockPath), before);
  assert.equal(JSON.parse(before).version, 2);
  assert.equal(directoryHash(path.join(f.prefix, 'skills/watch')), directoryHash(localSkill));
  assert.equal(directoryHash(path.join(f.prefix, 'skills/sample-skill')), directoryHash(f.skill));
});
