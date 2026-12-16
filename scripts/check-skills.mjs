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
  catch (error) {
    const name = /^Skill (\S+) is provided by both/.exec(error.message)?.[1];
    if (!findings.includes(`skill ${name} is provided more than once`)) findings.push(`invalid sources: ${error.message}`);
  }
  for (const { step, owner, excluded = [] } of ownership) {
    for (const name of [owner].flat()) if (!active.has(name)) findings.push(`owner ${name} is not active for step ${step}`);
    for (const pattern of excluded) {
      const excludes = new RegExp(`^${pattern.replaceAll('*', '.*')}$`);
      for (const name of active.keys()) if (excludes.test(name)) findings.push(`excluded skill ${name} is active for step ${step}`);
    }
  }
  return findings;
}

const invisible = /[\u200B-\u200F\u2060-\u2064\uFEFF\u202A-\u202E\u2066-\u2069]/u;
const links = (text) => new Set((text.match(/https?:\/\/[^\s)>"'\]]+/g) ?? []).map((link) => link.replace(/[.,;:!?]+$/, '')));
const words = (text) => text.split(/\s+/).filter(Boolean).length;

export function frontmatter(text) {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text.replace(/^﻿/, ''))?.[1];
  if (block === undefined) return {};
  return { name: scalar(block, 'name'), description: scalar(block, 'description'), valid: validYaml(block.split(/\r?\n/)) };
}

const indentOf = (line) => line.length - line.trimStart().length;
const withoutComment = (text) => text.replace(/(?:^|\s)#.*$/, '').trim();
const plainText = (text) => !/^[[\]{},&*!%@`|>"'#]|^[-?:](?:\s|$)|:(?:\s|$)/.test(text);

// Quoted text with only the escapes that YAML knows.
const quotedText = /"(?:[^"\\]|\\(?:[0abtnvfre "/\\N_LP]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*"|'(?:[^']|'')*'/g;

// Whether one flow collection closes exactly once, with nothing but a comment after it.
function closedFlow(text) {
  const bare = text.replace(quotedText, 's');
  if (/["']/.test(bare.replace(/\w'\w/g, ''))) return false;
  if (/[[{,]\s*[,@`&*!%|>]/.test(bare)) return false;
  const open = [];
  for (const [index, character] of [...bare].entries()) {
    if (character === '[' || character === '{') open.push(character);
    else if (character === ']' || character === '}') {
      if (open.pop() !== (character === ']' ? '[' : '{')) return false;
      if (!open.length) return withoutComment(` ${bare.slice(index + 1)}`) === '';
    }
  }
  return false;
}

function validValue(first, rest) {
  // The first line of a text block sets its depth, and no later line may start before it.
  if (/^[|>][+-]?\d?[+-]?(?:\s+#.*)?$/.test(first)) return rest.every((line) => indentOf(line) >= indentOf(rest[0]));
  const text = [first, ...rest.map((line) => line.trim())].join(' ');
  if (/^[[{]/.test(first)) return closedFlow([first, ...rest].map(withoutComment).join(' '));
  if (/^["']/.test(first)) return /^s(?:\s+#.*)?$/.test(text.replace(quotedText, 's'));
  return plainText(withoutComment(text));
}

// Checks the YAML that skill frontmatter uses: nested mappings and lists, flow collections, text in
// every style. Anchors, tags and other rare syntax are rejected, so a pass means any parser reads it.
function validYaml(lines) {
  const used = lines.filter((line) => line.trim() && !/^\s*#/.test(line));
  if (!used.length) return true;
  if (used.some((line) => /^ *\t/.test(line))) return false;
  const indent = indentOf(used[0]);
  const item = (line) => /^\s*-(?:\s|$)/.test(line);
  const list = item(used[0]);
  const entries = [];
  for (const line of used) {
    const depth = indentOf(line);
    if (depth < indent) return false;
    // A list may sit at the same depth as the key that holds it.
    if (depth > indent || (!list && item(line) && entries.length && entries.at(-1).head.trimEnd().endsWith(':'))) {
      entries.at(-1).rest.push(line);
    } else entries.push({ head: line, rest: [] });
  }
  const keys = new Set();
  const pair = /^("[^"\\]*"|'[^']*'|[\w$./][\w$./ -]*?)\s*:(?:\s+(.*))?$/;
  return entries.every(({ head, rest }) => {
    if (item(head) !== list) return false;
    const text = head.trim();
    if (list) {
      const value = text.slice(1).trim();
      if (!value || pair.test(value)) return validYaml([value && head.replace('-', ' '), ...rest]);
      return validValue(value, rest);
    }
    const [, key, value = ''] = pair.exec(text) ?? [];
    const name = key?.replace(/^(["'])(.*)\1$/, '$2');
    if (!name || keys.has(name)) return false;
    keys.add(name);
    if (withoutComment(value)) return validValue(value, rest);
    const nested = rest.find((line) => line.trim() && !/^\s*#/.test(line));
    return !nested || item(nested) || pair.test(nested.trim()) ? validYaml(rest) : validValue(nested.trim(), rest.slice(rest.indexOf(nested) + 1));
  });
}

// Plain values that some YAML version reads as null, a boolean, a number or a date.
const notText = /^(?:null|~|true|false|yes|no|on|off|[-+]?(?:\d[\w.:+-]*|\.\d[\w.+-]*|\.inf)|\.nan)$/i;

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
  const plain = withoutComment(value);
  return plainText(plain) && !notText.test(plain) ? plain || undefined : undefined;
}

// Frontmatter problems that stop a harness from loading the skill.
export function skillErrors(name, files) {
  if (!files.has('SKILL.md')) return [];
  const meta = frontmatter(files.get('SKILL.md'));
  return [
    ...(meta.valid === false ? [`${name}/SKILL.md: frontmatter is not valid YAML`] : []),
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
