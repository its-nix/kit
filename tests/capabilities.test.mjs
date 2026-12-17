import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillDirectory = path.join(repository, 'skills', 'capabilities');
const catalog = JSON.parse(fs.readFileSync(path.join(skillDirectory, 'catalog.json'), 'utf8'));
const sources = JSON.parse(fs.readFileSync(process.env.NIXKIT_TEST_SOURCES ?? path.join(repository, 'sources.json'), 'utf8'));
const selectedSkills = new Set(sources.flatMap((source) => source.skills));
const capabilityIds = catalog.capabilities.map(({ id }) => id);

function run(...args) {
  return spawnSync(process.execPath, [path.join(skillDirectory, 'scripts', 'capability.mjs'), ...args], { encoding: 'utf8' });
}

function nonEmptyStrings(value, label) {
  assert.ok(Array.isArray(value) && value.length > 0, `${label} must be a non-empty list`);
  for (const item of value) assert.ok(typeof item === 'string' && item.trim(), `${label} has an empty entry`);
}

test('the mission areas and their capabilities are all cataloged', () => {
  assert.deepEqual(catalog.areas.map(({ id }) => id), ['product', 'growth', 'quality']);
  const byArea = (area) => catalog.capabilities.filter((capability) => capability.area === area).map(({ id }) => id);
  assert.deepEqual(byArea('product'), [
    'saas-starter', 'auth-onboarding', 'authorization', 'payments', 'database-migrations',
    'transactional-email', 'ui-design-system', 'deployment',
  ]);
  assert.deepEqual(byArea('growth'), [
    'market-research', 'customer-discovery', 'seo', 'landing-page',
    'marketing-content', 'outreach', 'growth-experiments',
  ]);
  assert.deepEqual(byArea('quality'), [
    'cross-model-review', 'critical-flow-tests', 'synthetic-monitoring',
    'error-tracking', 'observability', 'security-audit', 'browser-acceptance',
  ]);
  assert.equal(new Set(capabilityIds).size, capabilityIds.length, 'capability ids are unique');
});

test('every capability documents inputs, outputs, prerequisites, an example and validation', () => {
  const statuses = Object.keys(catalog.validation_statuses);
  for (const capability of catalog.capabilities) {
    const label = capability.id;
    assert.match(capability.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    for (const field of ['title', 'summary', 'example']) assert.ok(capability[field]?.trim(), `${label} needs ${field}`);
    for (const field of ['inputs', 'outputs', 'prerequisites']) nonEmptyStrings(capability[field], `${label}.${field}`);
    assert.ok(statuses.includes(capability.validation.status), `${label} has an unknown validation status`);
    assert.ok(capability.validation.evidence.trim(), `${label} needs validation evidence`);
    assert.ok(capability.skills.length + capability.tools.length > 0, `${label} needs a provider`);
    if (capability.validation.status === 'verified' && capability.tools.length) {
      assert.ok(capability.tools.some((tool) => tool.status === 'verified'), `${label} is verified, so one of its tools must be`);
    }
  }
});

test('capabilities name only selected skills and pinned, documented tools', () => {
  for (const capability of catalog.capabilities) {
    for (const skill of capability.skills) {
      assert.ok(selectedSkills.has(skill), `${capability.id} names ${skill}, which sources.json does not select`);
    }
    for (const tool of capability.tools) {
      assert.ok(tool.name && tool.usage, `${capability.id} tool needs a name and usage`);
      assert.match(tool.docs, /^https:\/\//, `${capability.id} ${tool.name} needs HTTPS docs`);
      if (tool.version) assert.match(tool.version, /^\d+\.\d+\.\d+$/, `${capability.id} ${tool.name} version`);
      assert.ok(Object.hasOwn(catalog.validation_statuses, tool.status), `${capability.id} ${tool.name} needs a validation status`);
      if (Object.hasOwn(tool, 'note')) assert.ok(typeof tool.note === 'string' && tool.note.trim(), `${capability.id} ${tool.name} note`);
      for (const command of [tool.usage, tool.install ?? '']) assert.doesNotMatch(command, /@latest\b/, `${capability.id} ${tool.name} pins its version`);
      for (const step of (tool.install ?? '').split(' && ').filter((part) => part.startsWith('npm install'))) {
        assert.match(step, / --save-exact /, `${capability.id} ${tool.name}: npm installs record the exact version`);
      }
      assert.doesNotMatch(tool.install ?? '', /\bbrew install\b/, `${capability.id} ${tool.name}: Homebrew installs the current formula, not the pinned version`);
    }
    assert.doesNotMatch(capability.example, /@latest\b/, `${capability.id} example pins versions`);
  }
});

test('a tool named in several capabilities has one pinned version', () => {
  const versions = new Map();
  for (const tool of catalog.capabilities.flatMap(({ tools }) => tools)) {
    if (!tool.version) continue;
    assert.equal(versions.get(tool.name) ?? tool.version, tool.version, `${tool.name} is pinned twice`);
    versions.set(tool.name, tool.version);
  }
});

test('recipes compose existing capabilities', () => {
  for (const recipe of catalog.recipes) {
    assert.ok(!capabilityIds.includes(recipe.id), `${recipe.id} must not shadow a capability`);
    nonEmptyStrings(recipe.capabilities, recipe.id);
    for (const id of recipe.capabilities) assert.ok(capabilityIds.includes(id), `${recipe.id} names unknown ${id}`);
  }
});

test('the query script lists, searches, shows and prints install commands', () => {
  const listed = run('list', 'quality');
  assert.equal(listed.status, 0);
  assert.equal(listed.stdout.trim().split('\n').length, catalog.capabilities.filter(({ area }) => area === 'quality').length);

  assert.match(run('search', 'restic').stdout, /^database-migrations\t/m);

  const shown = run('show', 'payments');
  assert.equal(shown.status, 0);
  for (const heading of ['## Inputs', '## Outputs', '## Prerequisites', '## Example', '## Validation']) {
    assert.ok(shown.stdout.includes(heading), heading);
  }

  const installed = run('install', 'validate-demand', 'market-research');
  assert.equal(installed.status, 0);
  const recipeSkills = catalog.recipes.find(({ id }) => id === 'validate-demand').capabilities
    .flatMap((id) => catalog.capabilities.find((capability) => capability.id === id).skills);
  const installLine = installed.stdout.split('\n').find((line) => line.startsWith('./install.sh'));
  const printedSkills = installLine.split(' --skill ').slice(1);
  assert.deepEqual(new Set(printedSkills), new Set(recipeSkills), 'one install line covers every skill once');
  assert.equal(printedSkills.length, new Set(recipeSkills).size);
  assert.match(installed.stdout, /^# Validation: market-research=pinned, customer-discovery=pinned,/m);
  const pinnedTools = [...new Set(catalog.recipes.find(({ id }) => id === 'validate-demand').capabilities
    .flatMap((id) => catalog.capabilities.find((capability) => capability.id === id).tools)
    .filter(({ status }) => status === 'pinned').map(({ name }) => name))];
  assert.ok(installed.stdout.includes(`\n# Not yet exercised, check before relying on: ${pinnedTools.join(', ')}\n`));
  for (const tool of catalog.capabilities.find(({ id }) => id === 'payments').tools) {
    assert.ok(run('show', 'payments').stdout.includes(`\n- ${tool.name} ${tool.version} [${tool.status}]: `), tool.name);
  }

  const launch = run('install', 'launch-saas').stdout;
  assert.ok(launch.includes('\nnpm install --save-exact @polar-sh/better-auth@3.0.1 @polar-sh/sdk@1.6.0 zod@4.6.7\n'), 'tools with an installer print it');
  assert.ok(launch.includes('#   Semgrep: docker run --rm'), 'run-in-place tools are listed too');
  const scaffold = catalog.capabilities.find(({ id }) => id === 'saas-starter').tools.find(({ name }) => name === 'sv').usage;
  assert.ok(launch.split('\n').includes(`#   sv: ${scaffold}`), 'the verified combined scaffold is printed as one run-in-place line');
  assert.ok(launch.includes('\n# restic 0.18.1 [verified]: Linux server, as root\n('), 'each install line is labelled with its tool and constraints');
  assert.match(launch, /^# Running in a venture repository, reuse its cited files: shadcn \(React\), GitHub Actions$/m);
  assert.ok(launch.indexOf(scaffold) < launch.indexOf('npm install --save-exact better-auth@'),
    'the scaffold is printed before the pins for the add-ons it hosts');

  assert.match(run('search', 'webhook').stdout, /^payments\t/m);
  assert.equal(run('search', 'prerequisites').status, 2, 'field names are not searched');

  const help = run('help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: capability\.mjs/);

  const unknown = run('show', 'nope');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown capability: nope/);

  const nothing = run('search', 'no-such-capability-term');
  assert.equal(nothing.status, 2);
  assert.match(nothing.stderr, /No capability matches/);
  assert.equal(run('list', 'growth', 'extra').status, 2);
  assert.equal(run('recipes', 'extra').status, 2);
  assert.match(run('list', 'quality').stdout, /^browser-acceptance\tquality\tverified\t/m);
});

test('the catalog lists exactly the capability skills that the plugin provides', () => {
  const provided = new Set(sources.find((source) => source.plugin).skills);
  const used = new Set(catalog.capabilities.flatMap(({ skills }) => skills).filter((skill) => provided.has(skill)));
  assert.deepEqual(catalog.plugin_skills, [...used].sort());
});

test('the NixKit installer accepts every printed install command', (t) => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-capabilities-'));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const pluginSkills = new Set(sources.find((source) => source.plugin).skills);
  for (const id of [...catalog.recipes.map((recipe) => recipe.id), ...capabilityIds]) {
    const capabilities = catalog.recipes.find((recipe) => recipe.id === id)?.capabilities ?? [id];
    const needed = capabilities.flatMap((name) => catalog.capabilities.find((capability) => capability.id === name).skills);
    const lines = run('install', id).stdout.split('\n').filter((candidate) => candidate.startsWith('./install.sh'));
    let previews = '';
    if (lines.includes('./install.sh --plugins')) assert.match(run('install', id).stdout, /name each agent you have with --agent/);
    for (const line of lines) {
      assert.doesNotMatch(line, /--apply/, 'the printed line previews by default');
      const args = line.split(' ').slice(1);
      const preview = spawnSync(process.execPath, [path.join(repository, 'install.mjs'), ...args, '--agent', 'codex', '--prefix', prefix],
        { cwd: repository, encoding: 'utf8' });
      assert.equal(preview.status, 0, `${id}: ${preview.stderr}`);
      assert.equal(preview.stderr, '', `${id}: no requested skill is skipped`);
      previews += preview.stdout;
    }
    for (const skill of needed) {
      const delivered = pluginSkills.has(skill) ? 'Superpowers plugin for: codex' : `/skills/${skill}\n`;
      assert.ok(previews.includes(delivered), `${id}: the printed commands install ${skill}`);
    }
  }
  assert.deepEqual(fs.readdirSync(prefix), [], 'preview writes nothing');
});
