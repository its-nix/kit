import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { skillNamePattern, validateSources } from '../install.mjs';
import { frontmatter, scanSkillChange, skillErrors } from './check-skills.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// The its-nix/kit refs pin reviewed snapshots that skills/snapshots.json checks
// against an immutable commit, so moving them would break that validation.
const reviewedSnapshotRepo = 'its-nix/kit';
// The push gate ships a copy of this file, which no pin in sources.json tracks.
const reviewTemplate = 'skills/requesting-code-review/code-reviewer.md';
const lineWidth = 100;

function git(cwd, args, input) {
  const result = spawnSync('git', args, { cwd, input, maxBuffer: 1 << 30 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

function remoteHead(url) {
  const head = git(undefined, ['ls-remote', url, 'HEAD']).toString().split('\t')[0];
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error(`No HEAD commit found at ${url}`);
  return head;
}

// Fetches only the given commits into a throwaway repository and passes it to use().
function withCommits(url, commits, use) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-update-'));
  try {
    git(directory, ['init', '-q']);
    git(directory, ['remote', 'add', 'origin', url]);
    git(directory, ['fetch', '-q', '--depth', '1', 'origin', ...commits]);
    return use(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// Reads blobs as UTF-8 text by object ID in one git process.
function readBlobs(directory, specs) {
  const texts = new Map();
  if (!specs.length) return texts;
  const output = git(directory, ['cat-file', '--batch'], `${specs.join('\n')}\n`);
  let offset = 0;
  for (const spec of specs) {
    const end = output.indexOf(10, offset);
    const [, type, size] = output.subarray(offset, end).toString().split(' ');
    offset = end + 1;
    if (size === undefined) { texts.set(spec, null); continue; }
    texts.set(spec, type === 'blob' ? output.subarray(offset, offset + Number(size)).toString('utf8') : null);
    offset += Number(size) + 1;
  }
  return texts;
}

// Lists the blobs below base as { mode, oid, path }; the object ID and mode identify a file exactly.
function listFiles(directory, commit, base) {
  const args = ['ls-tree', '-r', '-z', commit];
  if (base) args.push('--', base);
  return git(directory, args).toString().split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    return { mode, type, oid, path: line.slice(tab + 1) };
  }).filter((file) => file.type === 'blob');
}

// A skill folder as relative path -> { mode, oid }.
function skillTree(files, folder) {
  const prefix = folder ? `${folder}/` : '';
  return new Map(files.filter((file) => file.path.startsWith(prefix))
    .map((file) => [file.path.slice(prefix.length), { mode: file.mode, oid: file.oid }]));
}

function skillTexts(directory, tree) {
  const texts = readBlobs(directory, [...tree.values()].map(({ oid }) => oid));
  return new Map([...tree].map(([file, { oid }]) => [file, texts.get(oid)]));
}

// Mirrors how the skills installer used by install.mjs selects a skill: the folder
// below the entry path whose SKILL.md frontmatter name matches, the shallowest first.
function copySkillFolders(directory, files) {
  const documents = files
    .filter((file) => file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md'))
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  const texts = readBlobs(directory, documents.map((file) => file.oid));
  const folders = new Map();
  const unnamed = [];
  const add = (name, folder) => { if (!folders.has(name)) folders.set(name, folder); };
  for (const file of documents) {
    const folder = path.posix.dirname(file.path).replace(/^\.$/, '');
    const name = frontmatter(texts.get(file.oid) ?? '').name?.toLowerCase();
    if (name) add(name, folder); else unnamed.push(folder);
  }
  // A skill whose name cannot be read goes by its folder, so the report says it is broken, not missing.
  for (const folder of unnamed) add(path.posix.basename(folder), folder);
  return folders;
}

// Superpowers ships each skill as skills/<name>/SKILL.md.
function pluginSkillFolders(files) {
  const folders = new Map();
  for (const { path: file } of files) {
    const name = /^skills\/([^/]+)\/SKILL\.md$/.exec(file)?.[1];
    if (name) folders.set(name, `skills/${name}`);
  }
  return folders;
}

// Compares one skill's trees across two commits, reports it, and returns { changed, flagged }.
function compareSkill(directory, name, label, before, after, report) {
  if (before && isDeepStrictEqual(before, after)) return { changed: false, flagged: false };
  report.push(`${name} changed in ${label}`);
  const findings = scanSkillChange(name, before && skillTexts(directory, before), skillTexts(directory, after));
  for (const [file, { mode }] of after) {
    if (mode === '100755' && before?.get(file)?.mode !== '100755') findings.push(`${name}/${file}: is executable now`);
  }
  report.push(...findings);
  return { changed: true, flagged: findings.length > 0 };
}

function updateCopy(entry, resolveUrl, report) {
  const head = remoteHead(resolveUrl(entry.repo));
  if (head === entry.ref) return false;
  return withCommits(resolveUrl(entry.repo), [entry.ref, head], (directory) => {
    const base = entry.path ?? '';
    const beforeFiles = listFiles(directory, entry.ref, base);
    const afterFiles = listFiles(directory, head, base);
    const beforeFolders = copySkillFolders(directory, beforeFiles);
    const afterFolders = copySkillFolders(directory, afterFiles);
    let changed = false;
    let flagged = false;
    let missing = false;
    for (const name of entry.skills) {
      const folder = afterFolders.get(name.toLowerCase());
      if (folder === undefined) {
        report.push(`${name} no longer exists in ${entry.repo}`);
        missing = flagged = true;
        continue;
      }
      const old = beforeFolders.get(name.toLowerCase());
      const result = compareSkill(directory, name, entry.repo,
        old === undefined ? null : skillTree(beforeFiles, old), skillTree(afterFiles, folder), report);
      changed ||= result.changed;
      flagged ||= result.flagged;
    }
    if (changed && missing) report.push(`${entry.repo} keeps ref ${entry.ref} because a listed skill is missing`);
    else if (changed) {
      report.push(`${entry.repo} moves from ${entry.ref} to ${head}`, compareLink(entry.repo, entry.ref, head));
      entry.ref = head;
    }
    return flagged;
  });
}

const compareLink = (repo, from, to) => `https://github.com/${repo}/compare/${from}...${to}`;

// Paths outside the skill folders that were added, removed or changed; the plugin also ships hooks and code.
function changedOutsideSkills(directory, from, to, folders) {
  const outside = (commit) => new Map(listFiles(directory, commit).filter((file) => !folders.some((folder) => file.path.startsWith(`${folder}/`)))
    .map((file) => [file.path, `${file.mode} ${file.oid}`]));
  const before = outside(from);
  const after = outside(to);
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).sort();
}

function updatePlugin(plugin, copied, resolveUrl, report) {
  const url = resolveUrl(plugin.plugin);
  const head = remoteHead(url);
  if (head === plugin.ref) return false;
  return withCommits(url, [plugin.ref, head], (directory) => {
    const beforeFiles = listFiles(directory, plugin.ref, 'skills');
    const afterFiles = listFiles(directory, head, 'skills');
    const beforeFolders = pluginSkillFolders(beforeFiles);
    const afterFolders = pluginSkillFolders(afterFiles);
    let flagged = false;
    const short = plugin.plugin.split('/').pop();
    const template = (files) => files.find((file) => file.path === reviewTemplate)?.oid;
    if (template(beforeFiles) !== template(afterFiles)) {
      report.push('update the copy in skills/pre-push-review/code-reviewer.md: the upstream review template changed');
      flagged = true;
    }
    for (const file of changedOutsideSkills(directory, plugin.ref, head, [...beforeFolders.values(), ...afterFolders.values()])) {
      report.push(`${short}: ${file} changed outside the skill folders`);
      flagged = true;
    }
    for (const name of plugin.skills) {
      const folder = afterFolders.get(name);
      if (folder === undefined) {
        report.push(`${name} no longer exists in ${plugin.plugin}`);
        flagged = true;
        continue;
      }
      const old = beforeFolders.get(name);
      flagged = compareSkill(directory, name, plugin.plugin,
        old === undefined ? null : skillTree(beforeFiles, old), skillTree(afterFiles, folder), report).flagged || flagged;
    }
    const added = [...afterFolders.keys()].filter((name) => !plugin.skills.includes(name)).sort();
    const blocked = added.filter((name) => !skillNamePattern.test(name) || copied.has(name));
    if (blocked.length || plugin.skills.some((name) => !afterFolders.has(name))) {
      for (const name of added.filter((name) => !blocked.includes(name))) report.push(`new upstream skill ${name} is not listed yet`);
      for (const name of blocked) {
        report.push(copied.has(name) ? `new upstream skill ${name} collides with a copied skill` : `new upstream skill folder ${name} has an invalid name`);
      }
      report.push(`the ${plugin.plugin} entry stays as it is until a person edits it`);
      return true;
    }
    for (const name of added) {
      flagged = true;
      plugin.skills.push(name);
      plugin.disabled.push(name);
      report.push(`new upstream skill ${name} is turned off; before merging, name it in AGENTS.md as not to be used`);
      compareSkill(directory, name, plugin.plugin, null, skillTree(afterFiles, afterFolders.get(name)), report);
    }
    report.push(`${plugin.plugin} moves from ${plugin.ref} to ${head}`, compareLink(plugin.plugin, plugin.ref, head));
    plugin.ref = head;
    return flagged;
  });
}

// One upstream that cannot be read keeps its pin and is reported, so the others still move.
function attempt(entry, repo, update, report) {
  const before = structuredClone(entry);
  try { return update(); }
  catch (error) {
    Object.assign(entry, before);
    report.push(`${repo} could not be checked: ${error.message.split('\n')[0]}`);
    return true;
  }
}

export async function updateSources(sources, { resolveUrl }) {
  const updated = structuredClone(sources);
  const { copies, plugin } = validateSources(updated);
  const report = [];
  let flagged = false;
  for (const entry of copies) {
    if (!Object.hasOwn(entry, 'repo') || entry.repo === reviewedSnapshotRepo) continue;
    flagged = attempt(entry, entry.repo, () => updateCopy(entry, resolveUrl, report), report) || flagged;
  }
  const copied = new Set(copies.flatMap((entry) => entry.skills));
  if (plugin) flagged = attempt(plugin, plugin.plugin, () => updatePlugin(plugin, copied, resolveUrl, report), report) || flagged;
  return { sources: updated, report, flagged };
}

// Checks every pin that differs from the base catalog at the exact commit it names. Errors block a
// merge; the report holds the same findings that the daily update gives a reviewer.
export async function checkPins(sources, base, { resolveUrl }) {
  validateSources(structuredClone(sources));
  // The base may follow an older format. An entry without a `ref` there counts as new, so it is checked in full.
  const pins = (catalog) => catalog.filter((entry) => entry.ref && entry.repo !== reviewedSnapshotRepo)
    .map((entry) => (entry.plugin ? { repo: entry.plugin, ref: entry.ref, skills: entry.skills, plugin: true } : entry));
  const basePins = pins(base);
  const report = [];
  const errors = [];
  for (const entry of pins(sources)) {
    const old = basePins.find(({ repo, path: folder }) => repo === entry.repo && folder === entry.path);
    const known = new Set(old?.skills);
    const sameList = known.size === entry.skills.length && entry.skills.every((name) => known.has(name));
    if (old?.ref === entry.ref && sameList) continue;
    withCommits(resolveUrl(entry.repo), [entry.ref], (directory) => {
      // Upstream can rewrite its history. That must not stop a move to a commit it does have.
      let comparable = Boolean(old);
      if (old && old.ref !== entry.ref) {
        try { git(directory, ['fetch', '-q', '--depth', '1', 'origin', old.ref]); } catch {
          comparable = false;
          report.push(`${old.ref} could not be fetched from ${entry.repo}, so every skill is reported as new`);
        }
      }
      const root = entry.plugin ? 'skills' : entry.path ?? '';
      const read = (commit) => {
        const files = listFiles(directory, commit, root);
        return { files, folders: entry.plugin ? pluginSkillFolders(files) : copySkillFolders(directory, files) };
      };
      const before = comparable ? read(old.ref) : null;
      const after = read(entry.ref);
      for (const name of entry.skills) {
        const folder = after.folders.get(name);
        if (folder === undefined) { errors.push(`${name} does not exist in ${entry.repo} at ${entry.ref}`); continue; }
        const tree = skillTree(after.files, folder);
        errors.push(...skillErrors(name, skillTexts(directory, tree)));
        const oldFolder = before?.folders.get(name);
        compareSkill(directory, name, entry.repo, oldFolder === undefined ? null : skillTree(before.files, oldFolder), tree, report);
      }
      if (!entry.plugin) return;
      for (const name of after.folders.keys()) {
        if (!entry.skills.includes(name)) errors.push(`${name} is in ${entry.repo} at ${entry.ref} but not in sources.json`);
      }
    });
  }
  return { report, errors };
}

function renderValue(value, indent, key) {
  if (!Array.isArray(value)) return JSON.stringify(value);
  const items = value.map((item) => JSON.stringify(item));
  const inline = `[${items.join(', ')}]`;
  if (`${indent}"${key}": ${inline},`.length <= lineWidth) return inline;
  const inner = `${indent}  `;
  const lines = [];
  let line = '';
  items.forEach((item, index) => {
    const piece = index < items.length - 1 ? `${item},` : item;
    if (line && `${inner}${line} ${piece}`.length > lineWidth) { lines.push(line); line = piece; }
    else line = line ? `${line} ${piece}` : piece;
  });
  lines.push(line);
  return `[\n${lines.map((text) => `${inner}${text}`).join('\n')}\n${indent}]`;
}

// Rewrites only the values that changed so the hand-wrapped layout of sources.json survives.
export function renderSources(text, sources) {
  const original = JSON.parse(text);
  const objects = [...text.matchAll(/\{[^{}]*\}/g)];
  if (objects.length !== original.length || original.length !== sources.length) throw new Error('sources.json entries cannot change in number.');
  let output = text;
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const before = original[index];
    const after = sources[index];
    if (isDeepStrictEqual(before, after)) continue;
    if (!isDeepStrictEqual(Object.keys(before), Object.keys(after))) throw new Error('sources.json entries cannot change their keys.');
    let body = objects[index][0];
    for (const key of Object.keys(after)) {
      if (isDeepStrictEqual(before[key], after[key])) continue;
      body = body.replace(new RegExp(`^( *)"${key}": (\\[[^\\]]*\\]|"[^"]*")`, 'm'),
        (_, indent) => `${indent}"${key}": ${renderValue(after[key], indent, key)}`);
    }
    output = output.slice(0, objects[index].index) + body + output.slice(objects[index].index + objects[index][0].length);
  }
  if (!isDeepStrictEqual(JSON.parse(output), sources)) throw new Error('Rendering sources.json lost a change.');
  return output;
}

// Both marketplaces name the one commit that the plugin is installed at.
const marketplaces = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json'];
export function pinMarketplace(text, ref) {
  const pin = /("sha": )"[a-f0-9]{40}"/g;
  if (text.match(pin)?.length !== 1) throw new Error('A marketplace file must name exactly one commit.');
  return text.replace(pin, `$1"${ref}"`);
}

async function main() {
  const sourcesPath = path.join(root, 'sources.json');
  const text = fs.readFileSync(sourcesPath, 'utf8');
  const resolveUrl = (repo) => `https://github.com/${repo}.git`;
  const [mode, revision] = process.argv.slice(2);
  if (mode === '--check' && revision) {
    const base = JSON.parse(git(root, ['show', `${revision}:sources.json`]).toString());
    const { report, errors } = await checkPins(JSON.parse(text), base, { resolveUrl });
    for (const line of report) console.log(line);
    for (const line of errors) console.error(`Error: ${line}`);
    if (errors.length) process.exitCode = 1;
    else console.log('Changed skill pins passed.');
    return;
  }
  if (mode) throw new Error('Usage: update-skills.mjs [--check BASE_REVISION]');
  const { sources, report, flagged } = await updateSources(JSON.parse(text), { resolveUrl });
  const rendered = renderSources(text, sources);
  if (rendered !== text) fs.writeFileSync(sourcesPath, rendered);
  const { ref } = sources.find((source) => source.plugin);
  for (const file of marketplaces.map((name) => path.join(root, name))) fs.writeFileSync(file, pinMarketplace(fs.readFileSync(file, 'utf8'), ref));
  const reportPath = path.join(process.env.RUNNER_TEMP || root, 'update-report.md');
  const body = [...(report.length ? report : ['No listed skill changed upstream.']), `flagged: ${flagged}`].join('\n');
  fs.writeFileSync(reportPath, `${body}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `flagged=${flagged}\n`);
  console.log(body);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
}
