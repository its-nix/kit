#!/usr/bin/env node
// Query the NixKit capability catalog: list, search, show, and print install commands.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 22) fail(`capability.mjs needs Node 22 or newer; this is ${process.version}`);
const catalogPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const byId = new Map(catalog.capabilities.map((capability) => [capability.id, capability]));
const recipes = new Map(catalog.recipes.map((recipe) => [recipe.id, recipe]));

const usage = `Usage: capability.mjs <command>
  list [AREA]        Capabilities, optionally only one area (${catalog.areas.map(({ id }) => id).join(', ')})
  recipes            Named compositions of capabilities
  search TERM...     Capabilities whose text contains every term
  show ID            Inputs, outputs, prerequisites, providers and an example
  install ID...      Commands that install the skills and tools for capabilities or recipes
  help               This message`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function capabilityIds(ids) {
  const resolved = [];
  for (const id of ids) {
    const found = recipes.get(id)?.capabilities ?? (byId.has(id) ? [id] : fail(`Unknown capability or recipe: ${id}`));
    for (const capability of found) if (!resolved.includes(capability)) resolved.push(capability);
  }
  return resolved;
}

function list(area) {
  if (area && !catalog.areas.some(({ id }) => id === area)) fail(`Unknown area: ${area}`);
  for (const capability of catalog.capabilities) {
    if (!area || capability.area === area) console.log(`${capability.id}\t${capability.area}\t${capability.validation.status}\t${capability.title}`);
  }
}

// Field values only, so a field name such as "inputs" does not match every capability.
function text(value) {
  return value && typeof value === 'object' ? Object.values(value).map(text).join(' ') : String(value ?? '');
}

function search(terms) {
  if (terms.length === 0) fail('search needs at least one term');
  const needles = terms.map((term) => term.toLowerCase());
  const matches = catalog.capabilities.filter((capability) =>
    needles.every((needle) => text(capability).toLowerCase().includes(needle)));
  if (matches.length === 0) fail(`No capability matches: ${terms.join(' ')}`);
  for (const capability of matches) console.log(`${capability.id}\t${capability.title}`);
}

function bullets(items) {
  return items.map((item) => `- ${item}`).join('\n');
}

function show(id) {
  const capability = byId.get(id) ?? fail(`Unknown capability: ${id}`);
  const tools = capability.tools.map((tool) => `- ${tool.name}${tool.version ? ` ${tool.version}` : ''} [${tool.status}]: \`${tool.usage}\` (${tool.docs})`);
  console.log(`# ${capability.title} (\`${capability.id}\`)

${capability.summary}

## Skills
${capability.skills.length ? bullets(capability.skills.map((skill) => `\`${skill}\``)) : '- none'}

## Tools and templates
${tools.length ? tools.join('\n') : '- none'}

## Inputs
${bullets(capability.inputs)}

## Outputs
${bullets(capability.outputs)}

## Prerequisites
${bullets(capability.prerequisites)}

## Example
${capability.example}

## Validation
${capability.validation.status}: ${capability.validation.evidence}`);
}

function install(ids) {
  if (ids.length === 0) fail('install needs at least one capability or recipe');
  const selected = capabilityIds(ids).map((id) => byId.get(id));
  const skills = [...new Set(selected.flatMap((capability) => capability.skills))];
  const copied = skills.filter((skill) => !catalog.plugin_skills.includes(skill));
  const bundled = skills.filter((skill) => catalog.plugin_skills.includes(skill));
  const tools = selected.flatMap((capability) => capability.tools);
  const label = (tool) => `# ${tool.name}${tool.version ? ` ${tool.version}` : ''} [${tool.status}]${tool.note ? `: ${tool.note}` : ''}`;
  const toolLines = [...new Set(tools.map((tool) => (tool.install ? `${label(tool)}\n${tool.install}` : `#   ${tool.name}${tool.note ? ` (${tool.note})` : ''}: ${tool.usage}`)))];
  const withStatus = (status) => [...new Set(tools.filter((tool) => tool.status === status).map((tool) => tool.name))];
  console.log(`# Validation: ${selected.map((capability) => `${capability.id}=${capability.validation.status}`).join(', ')}`);
  if (withStatus('pinned').length) console.log(`# Not yet exercised, check before relying on: ${withStatus('pinned').join(', ')}`);
  if (withStatus('venture').length) console.log(`# Running in a venture repository, reuse its cited files: ${withStatus('venture').join(', ')}`);
  if (skills.length) console.log('# From the NixKit checkout. This previews; add --apply to install.');
  if (copied.length) console.log(`./install.sh --skills ${copied.map((skill) => `--skill ${skill}`).join(' ')}`);
  if (bundled.length) console.log(`# From the Superpowers plugin: ${bundled.join(', ')}; name each agent you have with --agent, such as --agent codex\n./install.sh --plugins`);
  if (toolLines.length) {
    console.log('# Tools in capability order, so a scaffold comes before what it hosts. Each line stands alone:');
    console.log('# review it and run it where it belongs (project, machine or server); do not run this block as one script.');
    console.log('# Uncommented lines install a tool; commented lines are pinned tools, scaffolds included, you run or adopt in place.');
    for (const line of toolLines) console.log(line);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'list' && rest.length <= 1) list(rest[0]);
else if (command === 'recipes' && rest.length === 0) for (const recipe of catalog.recipes) console.log(`${recipe.id}\t${recipe.capabilities.join(', ')}\t${recipe.title}`);
else if (command === 'search') search(rest);
else if (command === 'show' && rest.length === 1) show(rest[0]);
else if (command === 'install') install(rest);
else if (command === 'help' || command === '--help') console.log(usage);
else fail(usage);
