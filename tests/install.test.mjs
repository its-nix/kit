import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function fixture(t, { cached = true } = {}) {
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
    { repo: 'example/skills', ref: '1'.repeat(40), skills: ['sample-skill'] },
  ]));
  const skill = path.join(root, '.agents/skills/sample-skill');
  if (cached) {
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: sample-skill\ndescription: Test fixture.\n---\n');
  }
  function mock(name, { fail = false, fetch = false, exists = false } = {}) {
    const program = `#!${process.execPath}\n` +
      `const fs = require('node:fs'); const path = require('node:path');\n` +
      `fs.appendFileSync(process.env.HARNESS_TEST_LOG, JSON.stringify({name:${JSON.stringify(name)},args:process.argv.slice(2)})+'\\n');\n` +
      (name === 'claude' ? `if(process.argv[3]==='get')process.exit(${exists ? 0 : 1});\n` : '') +
      (fetch ? `const folder=path.join(process.cwd(),'.agents/skills/sample-skill');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),'upstream fixture');\n` : '') +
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
  return { root, prefix, skill, log, mock, run, commands };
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
  assert.ok(commands[0].args.includes('whisper.cpp'));
  assert.ok(commands[1].args.includes('@googleworkspace/cli@0.22.5'));
  assert.ok(commands[2].args.includes('auto-editor==29.3.1'));
  assert.deepEqual(commands[3].args, ['install']);
});
