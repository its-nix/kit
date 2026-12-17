import { spawnSync } from 'node:child_process';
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

// Every character that shows nothing or changes the reading direction, except the emoji style selectors.
const invisible = /[[\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]--[\uFE00-\uFE0F]]/v;
// Reads up to the next space. Punctuation after a link counts as part of it: only a needless finding, never a missed one.
const links = (text) => new Set(text.match(/https?:\/\/[^\s<>"`]+/gi) ?? []);
const words = (text) => text.split(/\s+/).filter(Boolean).length;

// Reads the frontmatter with Ruby's bundled YAML parser, which macOS and GitHub's runners ship. A key that
// appears twice is an error, because some harnesses refuse it. Dates and numbers are not text.
const readYaml = `
def check(node)
  if node.is_a?(Psych::Nodes::Mapping)
    keys = node.children.each_slice(2).map { |key, _| key.respond_to?(:value) ? key.value : nil }.compact
    raise ArgumentError, 'duplicate key' if keys.uniq.length != keys.length
  end
  (node.children || []).each { |child| check(child) }
end
begin
  text = STDIN.read.force_encoding('UTF-8')
  check(Psych.parse_stream(text))
  value = Psych.safe_load(text, permitted_classes: [Date, Time, Symbol], aliases: true)
  raise ArgumentError, 'not a mapping' unless value.is_a?(Hash)
  puts JSON.generate(%w[name description].map { |key| [key, value[key]] }.select { |_, text| text.is_a?(String) && !text.strip.empty? }.to_h.merge(valid: true))
rescue Psych::Exception, ArgumentError
  puts JSON.generate(valid: false)
end
`;

export function frontmatter(text) {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text.replace(/^\uFEFF/, ''))?.[1];
  if (block === undefined) return {};
  const result = spawnSync('ruby', ['-rpsych', '-rjson', '-rdate', '-e', readYaml], { input: block, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Reading skill frontmatter needs Ruby: ${result.error?.message ?? result.stderr}`);
  return JSON.parse(result.stdout);
}

// Frontmatter problems that stop a harness from loading the skill.
export function skillErrors(name, files) {
  if (!files.has('SKILL.md')) return [];
  const meta = frontmatter(files.get('SKILL.md'));
  if (meta.valid === false) return [`${name}/SKILL.md: frontmatter is not valid YAML`];
  return [
    ...(meta.name === name ? [] : [`${name}/SKILL.md: frontmatter name ${meta.name ?? '(missing)'} does not match the folder name`]),
    ...(meta.description ? [] : [`${name}/SKILL.md: frontmatter has no valid description`]),
  ];
}

export function scanSkillChange(name, before, after) {
  const findings = after.has('SKILL.md') ? skillErrors(name, after) : [`${name}/SKILL.md: missing`];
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
