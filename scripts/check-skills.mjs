import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSources } from '../install.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function activeNames(sources) {
  const entries = sources.filter((source) => source && typeof source === 'object');
  const plugin = entries.find((source) => Object.hasOwn(source, 'plugin'));
  const copies = entries.filter((source) => source !== plugin);
  const counts = new Map();
  for (const source of copies) for (const name of source.skills ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  const disabled = new Set(plugin?.disabled ?? []);
  for (const name of plugin?.skills ?? []) if (!disabled.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

export function checkCuration(sources, ownership) {
  const findings = [];
  const active = activeNames(sources);
  for (const [name, count] of active) if (count > 1) findings.push(`skill ${name} is provided more than once`);
  try { validateSources(sources); }
  catch (error) { if (!/provided by both/.test(error.message)) findings.push(`invalid sources: ${error.message}`); }
  for (const { step, owner, excluded = [] } of ownership) {
    for (const name of [owner].flat()) if (!active.has(name)) findings.push(`owner ${name} is not active for step ${step}`);
    for (const name of excluded) if (active.has(name)) findings.push(`excluded skill ${name} is active for step ${step}`);
  }
  return findings;
}

const invisible = /[\u200B-\u200F\u2060-\u2064\uFEFF\u202A-\u202E\u2066-\u2069]/u;
const links = (text) => new Set((text.match(/https?:\/\/[^\s)>"'\]]+/g) ?? []).map((link) => link.replace(/[.,;:!?]+$/, '')));
const words = (text) => text.split(/\s+/).filter(Boolean).length;

export function frontmatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^﻿/, ''))?.[1];
  if (block === undefined) return {};
  return { name: scalar(block, 'name'), description: scalar(block, 'description') };
}

// Reads one top-level text value, or undefined when YAML would reject it or read something else.
// Covers the scalar styles that skills use, so that the checks need no YAML dependency.
function scalar(block, key) {
  const match = new RegExp(`^${key}:(?:[ \\t]+(.*))?((?:\\r?\\n(?:[ \\t].*)?)*)`, 'm').exec(block);
  if (!match) return undefined;
  const first = (match[1] ?? '').trim();
  const rest = match[2].split('\n').map((line) => line.trim()).filter(Boolean);
  if (/^[|>][+-]?\d?[+-]?$/.test(first)) return rest.join(' ') || undefined;
  const value = [first, ...rest].join(' ').trim();
  if (value.startsWith('"')) return /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(value)?.[1] || undefined;
  if (value.startsWith("'")) return /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(value)?.[1].replaceAll("''", "'") || undefined;
  const plain = value.replace(/(?:^|\s)#.*$/, '');
  return /^[[\]{},&*!%@`|>]|^[-?:](?:\s|$)|:(?:\s|$)/.test(plain) ? undefined : plain || undefined;
}

// Frontmatter problems that stop a harness from loading the skill.
export function skillErrors(name, files) {
  if (!files.has('SKILL.md')) return [];
  const meta = frontmatter(files.get('SKILL.md'));
  return [
    ...(meta.name === name ? [] : [`${name}/SKILL.md: frontmatter name ${meta.name ?? '(missing)'} does not match the folder name`]),
    ...(meta.description ? [] : [`${name}/SKILL.md: frontmatter has no valid description`]),
  ];
}

export function scanSkillChange(name, before, after) {
  const findings = skillErrors(name, after);
  for (const [file, text] of after) {
    const previous = before?.get(file);
    if (invisible.test(text)) findings.push(`${name}/${file}: contains an invisible or bidirectional control character`);
    const known = links(previous ?? '');
    for (const link of links(text)) if (!known.has(link)) findings.push(`${name}/${file}: new link ${link}`);
    if (!file.endsWith('.md')) {
      if (previous === undefined) findings.push(`${name}/${file}: new non-Markdown file`);
      else if (previous !== text) findings.push(`${name}/${file}: script changed`);
    }
  }
  const skill = after.get('SKILL.md');
  if (skill !== undefined) {
    const old = before?.get('SKILL.md');
    if (old !== undefined && words(skill) > words(old) * 1.5) findings.push(`${name}/SKILL.md: grew from ${words(old)} to ${words(skill)} words`);
  }
  return findings;
}

function main() {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const findings = checkCuration(read('sources.json'), read('ownership.json'));
  for (const finding of findings) console.error(finding);
  if (findings.length) process.exitCode = 1;
  else console.log('Skill curation checks passed.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main();
