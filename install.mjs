#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const defaultAgents = ['codex', 'opencode', 'pi', 'claude-code'];
const supportedAgents = [...defaultAgents, 'hermes'];
const binary = { codex: 'codex', opencode: 'opencode', pi: 'pi', 'claude-code': 'claude' };
const lockPath = path.join(root, 'skills-lock.json');
const options = {
  apply: false, skills: false, tools: false, mcp: false,
  instructions: false, offline: false, prefix: os.homedir(), prefixExplicit: false,
  agents: [], selectedSkills: [],
};
const fail = (message) => { throw new Error(message); };

function help() {
  console.log(`Usage: ./install.sh [options]

Without --apply, print the plan without changing files or running installers.
When no action is specified, --skills is selected.

  --skills          Fetch pinned upstream skills and install them for selected agents
  --skill NAME      Install one exact skill; repeat to select a subset (default: all)
  --tools           Install the selected CLIs using Homebrew, npm, and uv
  --mcp             Register Supermemory and Exa with installed agent CLIs
  --instructions    Also link AGENTS.md into supported agents' user instructions
  --agent NAME      codex, opencode, pi, claude-code, hermes, or all; repeat as needed
  --prefix DIR      Destination home (default: your home; Hermes: ~/.hermes)
  --offline         Use provenance-validated cached skill files; do not invoke npx
  --apply           Execute the plan
  --help            Show this help

Examples:
  ./install.sh
  ./install.sh --apply --skills --agent hermes --skill writing-plans
  ./install.sh --apply --skills --agent codex --agent opencode
  ./install.sh --apply --tools
  ./install.sh --apply --mcp --agent codex

--prefix changes skill/instruction destinations only. MCP registration uses the current
user's native agent configuration, so it cannot be combined with --prefix.
Existing conflicting files and links are never replaced.`);
}

function parse(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') { help(); return false; }
    if (['--apply', '--skills', '--tools', '--mcp', '--instructions', '--offline'].includes(arg)) {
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
  if (!options.skills && !options.tools && !options.mcp) options.skills = true;
  options.agents = [...new Set(options.agents.length ? options.agents : defaultAgents)];
  const hasHermes = options.agents.includes('hermes');
  const hasNative = options.agents.some((agent) => agent !== 'hermes');
  if (hasHermes && hasNative) fail('Hermes and native agent targets cannot be mixed; run separate commands because --prefix has different home semantics.');
  if (hasHermes && !options.prefixExplicit) options.prefix = path.join(os.homedir(), '.hermes');
  if (options.mcp && options.prefix !== os.homedir()) fail('--mcp cannot be combined with a different --prefix');
  return true;
}

function available(command) {
  if (!command) return false;
  return (process.env.PATH ?? '').split(path.delimiter).some((directory) => {
    try { fs.accessSync(path.join(directory, command), fs.constants.X_OK); return true; }
    catch { return false; }
  });
}

function run(command, args, cwd = root) {
  console.log(`  ${command} ${args.map((value) => JSON.stringify(value)).join(' ')}`);
  if (!options.apply) return;
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: false });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} failed (${result.signal ?? result.status}); fix the reported error and rerun`);
}

function lstat(destination) {
  try { return fs.lstatSync(destination); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function checkLink(source, destination) {
  const entry = lstat(destination);
  if (!entry) return;
  if (entry.isSymbolicLink() && path.resolve(path.dirname(destination), fs.readlinkSync(destination)) === source) return;
  fail(`Refusing to replace ${destination}. Keep it, or move it aside yourself before installing this link.`);
}

function link(source, destination) {
  checkLink(source, destination);
  if (lstat(destination)) return;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.symlinkSync(source, destination);
}

// Canonical content hash: sorted relative paths, entry types, file bytes, and link targets.
function directoryHash(directory) {
  const hash = createHash('sha256');
  function visit(current, relative = '') {
    for (const name of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, name);
      const child = relative ? `${relative}/${name}` : name;
      const entry = fs.lstatSync(absolute);
      if (entry.isDirectory()) { hash.update(`directory\0${child}\0`); visit(absolute, child); }
      else if (entry.isFile()) { hash.update(`file\0${child}\0`); hash.update(fs.readFileSync(absolute)); hash.update('\0'); }
      else if (entry.isSymbolicLink()) hash.update(`symlink\0${child}\0${fs.readlinkSync(absolute)}\0`);
      else fail(`Unsupported entry in cached skill: ${absolute}`);
    }
  }
  visit(directory);
  return hash.digest('hex');
}

function checkHermesCopy(source, destination) {
  const entry = lstat(destination);
  if (!entry) return;
  if (entry.isDirectory() && !entry.isSymbolicLink() && lstat(source)?.isDirectory()
      && directoryHash(source) === directoryHash(destination)) return;
  fail(`Refusing to replace ${destination}. Hermes skill destinations must be absent or byte-identical copied directories.`);
}

function copyHermesSkill(source, destination) {
  checkHermesCopy(source, destination);
  if (lstat(destination)) return;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
  });
}

function instructionPath(agent) {
  const locations = {
    codex: '.codex/AGENTS.md', opencode: '.config/opencode/AGENTS.md',
    pi: '.pi/agent/AGENTS.md', 'claude-code': '.claude/CLAUDE.md',
  };
  return locations[agent] ? path.join(options.prefix, locations[agent]) : null;
}

function readLock() {
  if (!lstat(lockPath)) return null;
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (lock.version !== 1 || !lock.skills || typeof lock.skills !== 'object') fail('Invalid provenance lock format.');
    return lock;
  } catch (error) {
    if (error.message === 'Invalid provenance lock format.') throw error;
    fail(`Invalid provenance lock: ${error.message}`);
  }
}

function validateProvenance(names, sourceBySkill, skillsRoot, lock) {
  if (!lock) fail(`Missing provenance lock ${lockPath}. Remove untrusted cached skills and fetch them online.`);
  for (const name of names) {
    const source = sourceBySkill.get(name);
    const entry = lock.skills[name];
    if (!entry) fail(`Missing provenance lock entry for ${name}.`);
    if (entry.repo !== source.repo || entry.ref !== source.ref) fail(`Provenance mismatch for ${name}: expected ${source.repo}@${source.ref}.`);
    const directory = path.join(skillsRoot, name);
    if (!lstat(path.join(directory, 'SKILL.md'))?.isFile()) fail(`Cached skill files missing: ${name}`);
    const actual = directoryHash(directory);
    if (entry.sha256 !== actual) fail(`Content hash mismatch for ${name}: cached skill does not match its provenance lock.`);
  }
}

function writeLock(lock) {
  const temporary = `${lockPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(lock, null, 2)}\n`, { flag: 'wx' });
  fs.renameSync(temporary, lockPath);
}

function main() {
  if (!parse(process.argv.slice(2))) return;
  if (Number(process.versions.node.split('.')[0]) < 24) fail('Node.js 24 or newer is required.');
  const sources = JSON.parse(fs.readFileSync(path.join(root, 'sources.json'), 'utf8'));
  const allNames = sources.flatMap((source) => source.skills);
  if (allNames.length !== new Set(allNames).size) fail('Duplicate skill name in sources.json');
  for (const source of sources) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(source.repo) || !/^[a-f0-9]{40}$/.test(source.ref)) fail('Each source needs a GitHub repository and a full commit SHA.');
    if (!source.skills.every((name) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))) fail('Invalid skill name in sources.json');
  }
  for (const name of options.selectedSkills) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) fail(`Malformed skill selector: ${name}`);
  }
  if (options.selectedSkills.length !== new Set(options.selectedSkills).size) fail('Duplicate --skill selector.');
  const unknown = options.selectedSkills.filter((name) => !allNames.includes(name));
  if (unknown.length) fail(`Unknown skill: ${unknown.join(', ')}`);
  const names = options.selectedSkills.length ? options.selectedSkills : allNames;
  const selectedSet = new Set(names);
  const selectedSources = sources.map((source) => ({ ...source, skills: source.skills.filter((name) => selectedSet.has(name)) }))
    .filter((source) => source.skills.length);
  const sourceBySkill = new Map(sources.flatMap((source) => source.skills.map((name) => [name, source])));

  const skillsRoot = path.join(root, '.agents/skills');
  const skillExists = (name) => lstat(path.join(skillsRoot, name, 'SKILL.md'))?.isFile() ?? false;
  const nativeAgents = options.agents.filter((agent) => agent !== 'hermes');
  const nativeDestinations = [...new Set(nativeAgents.map((agent) => path.join(options.prefix,
    agent === 'claude-code' ? '.claude/skills' : '.agents/skills')))];
  const hermesDestination = options.agents.includes('hermes') ? path.join(options.prefix, 'skills') : null;
  const links = [];
  const copies = [];
  const skillMappings = [];
  if (options.skills) {
    for (const directory of nativeDestinations) for (const name of names) {
      const source = path.join(skillsRoot, name);
      const destination = path.join(directory, name);
      if (source !== destination) {
        links.push([source, destination]);
        skillMappings.push(['Link', name, source, destination]);
      }
    }
    if (hermesDestination) for (const name of names) {
      const source = path.join(skillsRoot, name);
      const destination = path.join(hermesDestination, name);
      copies.push([source, destination]);
      skillMappings.push(['Copy', name, source, destination]);
    }
  }
  if (options.instructions) for (const agent of nativeAgents) {
    const destination = instructionPath(agent);
    if (destination) links.push([path.join(root, 'AGENTS.md'), destination]);
  }

  // Every destination is checked before fetching, creating directories, or changing the lock.
  for (const pair of links) checkLink(...pair);
  for (const pair of copies) checkHermesCopy(...pair);

  let mcpAgents = [];
  if (options.mcp) {
    mcpAgents = options.agents.filter((agent) => available(binary[agent]));
    const absent = options.agents.filter((agent) => !available(binary[agent]));
    if (absent.length) console.log(`MCP registration skipped for absent or unsupported CLIs: ${absent.join(', ')}`);
    if (!mcpAgents.length) fail('No selected agent CLI is installed for MCP registration.');
  }
  if (options.apply && options.tools && !available('brew')) fail('--tools requires Homebrew on macOS or Linux. See README.md for manual alternatives.');
  if (options.apply && options.skills && !options.offline
      && names.some((name) => !skillExists(name)) && !available('npx')) {
    fail('Fetching missing skills requires npx. Install npm, or populate and validate the cache before using --offline.');
  }

  console.log(options.apply ? 'Applying installation.' : 'Preview only. Add --apply to execute.');
  if (options.skills) {
    console.log(`Selected ${names.length} skill${names.length === 1 ? '' : 's'}.`);
    for (const source of selectedSources) console.log(`  Source ${source.repo}@${source.ref}: ${source.skills.join(', ')}`);
    const destinations = [...nativeDestinations, ...(hermesDestination ? [hermesDestination] : [])];
    console.log(`${hermesDestination && nativeDestinations.length === 0 ? 'Copy' : 'Install'} into: ${destinations.join(', ')}`);
    for (const [action, name, sourcePath, destination] of skillMappings) {
      const source = sourceBySkill.get(name);
      console.log(`  ${action} ${source.repo}@${source.ref} ${sourcePath} -> ${destination}`);
    }
  }
  if (options.apply && options.skills) {
    const existing = names.filter(skillExists);
    let lock = readLock();
    if (existing.length) validateProvenance(existing, sourceBySkill, skillsRoot, lock);
    const missing = names.filter((name) => !skillExists(name));
    if (options.offline && missing.length) fail(`Offline skill files missing: ${missing.join(', ')}`);
    const fetched = [];
    if (!options.offline) for (const source of selectedSources) {
      const sourceMissing = source.skills.filter((name) => !skillExists(name));
      if (sourceMissing.length) {
        run('npx', ['--yes', 'skills@1.7.2', 'add',
          `https://github.com/${source.repo}/tree/${source.ref}`, '--skill', ...sourceMissing,
          '--agent', 'codex', '--yes', '--copy']);
        const stillMissing = sourceMissing.filter((name) => !skillExists(name));
        if (stillMissing.length) fail(`Upstream installer did not supply: ${stillMissing.join(', ')}`);
        fetched.push(...sourceMissing);
      }
    }
    if (fetched.length) {
      lock ??= { version: 1, skills: {} };
      for (const name of fetched) {
        const source = sourceBySkill.get(name);
        lock.skills[name] = { repo: source.repo, ref: source.ref, sha256: directoryHash(path.join(skillsRoot, name)) };
      }
      writeLock(lock);
    }
    validateProvenance(names, sourceBySkill, skillsRoot, lock);
  }
  if (options.tools) {
    run('brew', ['install', 'git', 'gh', 'ripgrep', 'fd', 'jq', 'uv', 'ffmpeg', 'yt-dlp', 'whisper.cpp']);
    run('npm', ['install', '--global', 'agent-browser@0.39.1', 'ctx7@0.8.1', '@tobilu/qmd@2.8.3', '@googleworkspace/cli@0.22.5']);
    run('uv', ['tool', 'install', '--python', '3.12', 'auto-editor==29.3.1']);
    run('agent-browser', ['install']);
  }
  if (options.instructions) console.log(`Link shared instructions for: ${nativeAgents.join(', ') || 'no supported instruction target'}`);
  if (options.apply) {
    for (const pair of links) link(...pair);
    for (const pair of copies) copyHermesSkill(...pair);
  }

  if (options.mcp) {
    for (const agent of mcpAgents) for (const [name, url] of [
      ['harness-supermemory', 'https://mcp.supermemory.ai/mcp'],
      ['harness-exa', 'https://mcp.exa.ai/mcp'],
    ]) {
      if (options.apply && agent === 'claude-code') {
        const existing = spawnSync('claude', ['mcp', 'get', name], {
          cwd: os.homedir(), stdio: 'ignore', timeout: 15000,
        });
        if (existing.error) fail(`Could not check Claude MCP entry ${name}: ${existing.error.message}`);
        if (existing.status === 0) {
          console.log(`  Claude MCP entry ${name} already exists; preserving it.`);
          continue;
        }
      }
      const args = agent === 'claude-code'
        ? ['mcp', 'add', '--transport', 'http', '--scope', 'user', name, url]
        : ['mcp', 'add', name, '--url', url];
      run(binary[agent], args, os.homedir());
    }
    console.log('Complete any requested OAuth flow in the native client. No credentials are stored in this repository.');
  }
  if (options.apply) console.log('Selected actions completed. Restart active agents to discover added skills.');
}

try { main(); }
catch (error) { console.error(`Error: ${error.message}`); process.exitCode = 1; }
