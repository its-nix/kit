import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillsDirectory = path.join(repository, 'skills');
const manifest = JSON.parse(fs.readFileSync(path.join(skillsDirectory, 'snapshots.json'), 'utf8'));
const sources = JSON.parse(fs.readFileSync(path.join(repository, 'sources.json'), 'utf8'));
const baselinePath = path.join(repository, 'tests', 'fixtures', 'sources-origin-main.json');
const baselineBytes = fs.readFileSync(baselinePath);
const baselineSources = JSON.parse(baselineBytes);
const licensePath = path.join(repository, 'LICENSES', 'Matt-Pocock-MIT.txt');
const snapshotCommit = 'a24db53de681fd3bfe8e5ab8a13ef2cf01c6ae2e';
const expectedSkills = [
  'domain-modeling', 'grill-me', 'grill-with-docs', 'grilling',
  'nix-idea-to-mvp', 'to-spec', 'writing-for-agents',
];
const adaptedSkills = expectedSkills.filter((name) => name !== 'nix-idea-to-mvp');
const upstreamPaths = new Map([
  ['domain-modeling', 'skills/engineering/domain-modeling'],
  ['grill-me', 'skills/productivity/grill-me'],
  ['grill-with-docs', 'skills/engineering/grill-with-docs'],
  ['grilling', 'skills/productivity/grilling'],
  ['to-spec', 'skills/engineering/to-spec'],
  ['writing-for-agents', 'skills/productivity/writing-for-agents'],
]);
const capabilityProviders = [
  { repo: 'vercel/next-forge', ref: 'f189de79ceef7c1ef69f61f12e272f99b4cdb699', path: 'skills', skills: ['next-forge'] },
  { repo: 'sveltejs/ai-tools', ref: '5c3ad9bac30f332e3e539d0a36a2c7822c44def2', path: 'tools/skills', skills: ['svelte-core-bestpractices'] },
  { repo: 'stripe/ai', ref: '6a71a48307fbae89b1b8dc414c2e040a9e633606', path: 'skills', skills: ['stripe-best-practices'] },
  { repo: 'supabase/agent-skills', ref: 'c9be0e931b7930f7d02126d04774d904c381e7d7', path: 'skills', skills: ['supabase-postgres-best-practices'] },
  { repo: 'resend/resend-skills', ref: '7135798c12daeed1ac05b0f3be6377188b2f24bd', path: 'skills', skills: ['email-best-practices'] },
  { repo: 'huntabyte/shadcn-svelte', ref: '7da90a37d6d55912dac175b6eac988e6830f0136', path: 'skills', skills: ['shadcn-svelte'] },
  { repo: 'docker/skills', ref: 'ce4693b88722334625780ca8e9d54201b2d96f6d', path: 'skills', skills: ['docker-build-strategies', 'docker-compose-patterns'] },
  { repo: 'alirezarezvani/claude-skills', ref: '40b19f35dbeb989f87fae219f700cbc7af635a61', path: 'research-ops/skills', skills: ['market-research'] },
  { repo: 'microsoft/playwright-cli', ref: 'bca79d3697a752a0b7fbfaeb09bcff18b9dab0a2', path: 'skills', skills: ['playwright-cli'] },
  { repo: 'getsentry/agent-plugin', ref: 'a6b5dffbe228a87593c4678864f1c6e5a2bef085', path: 'skills', skills: ['sentry-instrument'] },
  { repo: 'ollygarden/opentelemetry-agent-skills', ref: '1d1d154e5e27ef43fb5d1027e330aa2d699c162a', path: 'skills', skills: ['otel-js'] },
  { repo: 'trailofbits/skills', ref: '149d7b21f4067765b82e67029730b42d228ef4b4', path: 'plugins/static-analysis/skills', skills: ['semgrep'] },
];

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function filesUnder(directory, relative = '') {
  const files = [];
  for (const name of fs.readdirSync(directory).sort()) {
    const absolute = path.join(directory, name);
    const child = relative ? `${relative}/${name}` : name;
    const entry = fs.lstatSync(absolute);
    assert.equal(entry.isSymbolicLink(), false, `snapshot must not contain symlink: ${child}`);
    if (entry.isDirectory()) files.push(...filesUnder(absolute, child));
    else {
      assert.equal(entry.isFile(), true, `snapshot must contain only files and directories: ${child}`);
      files.push(child);
    }
  }
  return files;
}

function payloadMap(records) {
  return Object.fromEntries(records.flatMap(({ repo, ref, skills }) =>
    skills.map((skill) => [skill, { repo, ref }])));
}

function treeEntries(name) {
  const prefix = `skills/${name}`;
  const output = execFileSync(
    'git', ['ls-tree', '-rz', '--full-tree', snapshotCommit, '--', prefix],
    { cwd: repository, encoding: 'utf8' },
  );
  return output.split('\0').filter(Boolean).map((line) => {
    const match = /^(\d+) (\w+) ([a-f0-9]+)\t(.+)$/.exec(line);
    assert.ok(match, `unexpected git ls-tree record: ${line}`);
    return { mode: match[1], type: match[2], object: match[3], file: match[4] };
  });
}

function indexEntries(name) {
  const prefix = `skills/${name}`;
  const output = execFileSync(
    'git', ['ls-files', '--stage', '-z', '--', prefix],
    { cwd: repository, encoding: 'utf8' },
  );
  return output.split('\0').filter(Boolean).map((line) => {
    const match = /^(\d+) ([a-f0-9]+) (\d)\t(.+)$/.exec(line);
    assert.ok(match, `unexpected git ls-files record: ${line}`);
    return { mode: match[1], object: match[2], stage: match[3], file: match[4] };
  });
}

test('exactly seven reviewed skill snapshots and every support file are tracked', () => {
  assert.equal(manifest.version, 1);
  assert.deepEqual(Object.keys(manifest.skills).sort(), expectedSkills);
  const directories = fs.readdirSync(skillsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => expectedSkills.includes(name))
    .sort();
  assert.deepEqual(directories, expectedSkills);

  for (const name of expectedSkills) {
    const directory = path.join(skillsDirectory, name);
    const trackedFiles = Object.keys(manifest.skills[name].files).sort();
    assert.deepEqual(filesUnder(directory), trackedFiles, `${name} support-file inventory differs`);
    assert.ok(trackedFiles.includes('SKILL.md'), `${name} is missing SKILL.md`);

    const skillDocument = fs.readFileSync(path.join(directory, 'SKILL.md'), 'utf8');
    assert.match(skillDocument, new RegExp(`^---\\n(?:.|\\n)*?^name: ${name.replaceAll('-', '\\-')}\\s*$`, 'm'));
    for (const [relative, expectedHash] of Object.entries(manifest.skills[name].files)) {
      assert.match(expectedHash, /^[a-f0-9]{64}$/);
      assert.equal(
        sha256(fs.readFileSync(path.join(directory, relative))),
        expectedHash,
        `${name}/${relative} differs from the reviewed snapshot`,
      );
    }
  }
});

test('reviewed files and modes equal the immutable snapshot commit tree', () => {
  const manifestPath = 'skills/snapshots.json';
  const currentManifestBytes = fs.readFileSync(path.join(repository, manifestPath));
  const committedManifestBytes = execFileSync(
    'git', ['show', `${snapshotCommit}:${manifestPath}`], { cwd: repository },
  );
  assert.deepEqual(committedManifestBytes, currentManifestBytes, 'snapshot manifest differs from commit 1');

  const manifestTreeEntry = execFileSync(
    'git', ['ls-tree', snapshotCommit, '--', manifestPath], { cwd: repository, encoding: 'utf8' },
  ).trim();
  assert.match(manifestTreeEntry, /^100644 blob [a-f0-9]+\tskills\/snapshots\.json$/);

  const manifestIndexEntry = execFileSync(
    'git', ['ls-files', '--stage', '--', manifestPath], { cwd: repository, encoding: 'utf8' },
  ).trim();
  assert.match(manifestIndexEntry, /^100644 [a-f0-9]+ 0\tskills\/snapshots\.json$/);

  for (const name of expectedSkills) {
    const prefix = `skills/${name}/`;
    const expectedPaths = Object.keys(manifest.skills[name].files)
      .map((relative) => `${prefix}${relative}`)
      .sort();
    const committed = treeEntries(name);
    const tracked = indexEntries(name);

    assert.deepEqual(committed.map(({ file }) => file).sort(), expectedPaths, `${name} commit tree differs`);
    assert.deepEqual(tracked.map(({ file }) => file).sort(), expectedPaths, `${name} tracked files differ`);

    const trackedByPath = new Map(tracked.map((entry) => [entry.file, entry]));
    for (const entry of committed) {
      assert.equal(entry.mode, '100644', `${entry.file} immutable mode must be a regular non-executable file`);
      assert.equal(entry.type, 'blob', `${entry.file} immutable entry must be a blob`);

      const indexEntry = trackedByPath.get(entry.file);
      assert.equal(indexEntry.mode, '100644', `${entry.file} current tracked mode must be 100644`);
      assert.equal(indexEntry.stage, '0', `${entry.file} must be an ordinary tracked file`);
      assert.equal(indexEntry.object, entry.object, `${entry.file} index blob differs from snapshot commit`);

      const relative = entry.file.slice(prefix.length);
      const currentBytes = fs.readFileSync(path.join(repository, entry.file));
      const committedBytes = execFileSync('git', ['cat-file', 'blob', entry.object], { cwd: repository });
      assert.deepEqual(committedBytes, currentBytes, `${entry.file} bytes differ from snapshot commit`);
      assert.equal(sha256(committedBytes), manifest.skills[name].files[relative]);
    }
  }
});

test('catalog expansion preserves pins and the selected debugging and TDD providers', () => {
  assert.equal(sha256(baselineBytes), '8c465cac697c5dc90a37e3a75242bac2f178c8768d7181883a3b9d673670b656');
  const addedRepositories = new Set([
    'addyosmani/web-quality-skills', 'Baghlani/rtl-design', 'coreyhaines31/marketingskills',
    'Doist/todoist-cli', 'magnus919/agent-skills', 'NousResearch/hermes-agent', 'its-nix/os',
    'warpdotdev/common-skills', 'mengto/skills', 'benjitaylor/skills', 'Leonxlnx/cook',
    'pasha1442/ASD-SDE-80-Karpathy', ...capabilityProviders.map(({ repo }) => repo),
  ]);
  const unchanged = sources.filter((source) => source.repo && source.repo !== 'its-nix/kit'
    && !['obra/superpowers', 'mattpocock/skills'].includes(source.repo) && !addedRepositories.has(source.repo));
  const baselineUnchanged = baselineSources.filter((source) => !['obra/superpowers', 'mattpocock/skills'].includes(source.repo));
  assert.deepEqual(unchanged, baselineUnchanged);
  assert.equal(Object.keys(payloadMap(baselineSources)).length, 41);

  const baselineSuperpowers = baselineSources.find((source) => source.repo === 'obra/superpowers');
  const superpowers = sources.find((source) => source.repo === 'obra/superpowers');
  assert.deepEqual(superpowers, {
    ...baselineSuperpowers,
    skills: [
      ...baselineSuperpowers.skills.filter((name) => !['systematic-debugging', 'test-driven-development'].includes(name)),
      'writing-skills',
    ],
  });

  const hermesDevelopment = sources.find((source) => source.repo === 'NousResearch/hermes-agent'
    && source.ref === '5141460529ad320140f9916be0b88ab1f0af563e');
  assert.deepEqual(hermesDevelopment.skills, ['systematic-debugging', 'test-driven-development']);

  const matt = sources.find((source) => source.repo === 'mattpocock/skills');
  assert.deepEqual(matt, {
    repo: 'mattpocock/skills',
    ref: '49dd158d1076134a641b33efb035946536778336',
    skills: [
      'setup-matt-pocock-skills', 'to-tickets', 'codebase-design', 'research', 'handoff',
      'prototype', 'improve-codebase-architecture',
      'triage', 'retro', 'teach', 'to-questionnaire', 'wait-what',
    ],
  });
});

test('web, product, and operations selections bind to exact providers and commits', () => {
  const selected = new Set(sources.flatMap((source) => source.skills));
  for (const name of [
    'performance', 'rtl-design', 'analytics', 'customer-research', 'todoist-cli',
    'technical-project-management', 'web-accessibility', 'social-media-content-calendar',
    'systematic-debugging', 'test-driven-development',
  ]) assert.equal(selected.has(name), true, name);
  assert.equal(selected.has('accessibility'), false, 'use only the selected web-accessibility provider');

  const repositories = new Set([
    'addyosmani/web-quality-skills', 'Baghlani/rtl-design', 'coreyhaines31/marketingskills',
    'Doist/todoist-cli', 'magnus919/agent-skills', 'NousResearch/hermes-agent',
  ]);
  const additions = sources.filter((source) => repositories.has(source.repo));
  assert.deepEqual(additions, [
    {
      repo: 'addyosmani/web-quality-skills',
      ref: 'afa8da942115f2961fdbfa80807ea0b232ff6c00',
      skills: ['performance', 'core-web-vitals', 'best-practices', 'seo'],
    },
    {
      repo: 'Baghlani/rtl-design',
      ref: 'b7c52294e2b72cab64264c56b6cb9bb53724658b',
      skills: ['rtl-design'],
    },
    {
      repo: 'coreyhaines31/marketingskills',
      ref: 'e85f3cbc2e4a79bf33b2a12e9bdd9087d414735b',
      skills: [
        'analytics', 'customer-research', 'copywriting', 'content-strategy',
        'cro', 'onboarding', 'pricing', 'launch', 'product-marketing',
        'competitor-profiling', 'prospecting', 'cold-email', 'ab-testing',
      ],
    },
    {
      repo: 'Doist/todoist-cli',
      ref: '340d7b21b89d329d8cae4a6325450911998bdf70',
      skills: ['todoist-cli'],
    },
    {
      repo: 'magnus919/agent-skills',
      ref: '7f446e60055b335dd26831371a027fa6b59da3e2',
      skills: ['technical-project-management', 'web-accessibility'],
    },
    {
      repo: 'NousResearch/hermes-agent',
      ref: '5141460529ad320140f9916be0b88ab1f0af563e',
      skills: ['systematic-debugging', 'test-driven-development'],
    },
    {
      repo: 'NousResearch/hermes-agent',
      ref: '0319e113c9602b86ffda350e931cb4b035e1d5d8',
      path: 'optional-skills/creative/social-media-content-calendar',
      skills: ['social-media-content-calendar'],
    },
  ]);
});

test('six adapted snapshots retain provenance and each package the full Matt Pocock MIT license', () => {
  const licenseBytes = fs.readFileSync(licensePath);
  const expectedLicenseHash = '0e7ac423bf2c6e223b7c5b156f8cf72da49d748e56a1641402c31f22ad07dbb5';
  assert.equal(sha256(licenseBytes), expectedLicenseHash);
  const license = licenseBytes.toString('utf8');
  assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Matt Pocock/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);

  for (const name of adaptedSkills) {
    const packagedLicense = fs.readFileSync(
      path.join(skillsDirectory, name, 'references', 'LICENSE-MIT.txt'),
    );
    assert.deepEqual(packagedLicense, licenseBytes, `${name} must package the byte-identical full MIT license`);
    assert.equal(sha256(packagedLicense), expectedLicenseHash);

    const provenance = fs.readFileSync(path.join(skillsDirectory, name, 'references', 'UPSTREAM.md'), 'utf8');
    assert.match(provenance, /Repository: https:\/\/github\.com\/mattpocock\/skills/);
    assert.match(provenance, new RegExp('Skill path: `' + upstreamPaths.get(name) + '`'));
    assert.match(provenance, /Pinned commit: `5beb35b040e3de97e54fa9e386d7e42d15c295c2`/);
    assert.match(provenance, /License: MIT/);
    assert.match(provenance, new RegExp('Local adaptation: published as `' + name + '`'));
    assert.match(provenance, /\[`LICENSE-MIT\.txt`\]\(LICENSE-MIT\.txt\)/);
    assert.doesNotMatch(provenance, /\.\.\/.*LICENSE/);
  }
});

test('canonical skills have one source and portable dependency routing', () => {
  const names = sources.flatMap((source) => source.skills);
  assert.equal(names.some((name) => name.startsWith('lnx-')), false);
  for (const name of adaptedSkills) {
    const owners = sources.filter((source) => source.skills.includes(name));
    assert.equal(owners.length, 1, `${name} must have one catalog owner`);
    assert.equal(owners[0].repo, 'its-nix/kit');
    assert.equal(fs.existsSync(path.join(skillsDirectory, `lnx-${name}`)), false);
  }

  for (const [name, dependencies] of [
    ['grill-me', ['grilling']],
    ['grill-with-docs', ['grilling', 'domain-modeling']],
  ]) {
    const document = fs.readFileSync(path.join(skillsDirectory, name, 'SKILL.md'), 'utf8');
    assert.doesNotMatch(document, /lnx-|skill_view/);
    assert.match(document, /^disable-model-invocation: true$/m);
    for (const dependency of dependencies) {
      assert.ok(document.includes('`' + dependency + '`'));
      assert.ok(expectedSkills.includes(dependency));
    }
  }

  const workflow = fs.readFileSync(path.join(skillsDirectory, 'nix-idea-to-mvp', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(workflow, /lnx-/);
  for (const dependency of adaptedSkills) assert.ok(workflow.includes(dependency));
});

test('the plugin exposes only the twelve canonical bundled skill names', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(repository, '.codex-plugin/plugin.json'), 'utf8'));
  const root = path.resolve(repository, plugin.skills);
  const bundled = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'SKILL.md')))
    .map((entry) => entry.name).sort();
  assert.deepEqual(bundled, [...expectedSkills, 'capabilities', 'orchestration', 'pre-push-review', 'self-review', 'watch'].sort());
  for (const name of bundled) {
    const document = fs.readFileSync(path.join(root, name, 'SKILL.md'), 'utf8');
    assert.match(document, new RegExp(`^name: ${name}$`, 'm'));
    assert.doesNotMatch(document, /lnx-|skill_view/);
  }
});

test('first-party knowledge source selects only two reviewed packages at one immutable path', () => {
  const knowledgeSources = sources.filter((source) => source.repo === 'its-nix/os');
  assert.deepEqual(knowledgeSources, [{
    repo: 'its-nix/os',
    ref: '1182c51c33ccb8a6c3b095bf551864fc5cb061c6',
    path: 'skills',
    skills: ['nix-knowledge', 'nix-document-design'],
  }]);
  for (const name of knowledgeSources[0].skills) {
    assert.equal(sources.filter((source) => source.skills.includes(name)).length, 1);
    assert.equal(fs.existsSync(path.join(skillsDirectory, name)), false, 'do not create a second source canon');
  }
  assert.deepEqual(sources.filter((source) => Object.hasOwn(source, 'local')), [
    { local: 'skills', skills: ['watch', 'self-review', 'pre-push-review', 'orchestration', 'capabilities'] },
  ]);
});

test('specification and verification selections keep their pinned package paths', () => {
  assert.deepEqual(sources.filter((source) =>
    ['warpdotdev/common-skills', 'mengto/skills'].includes(source.repo)), [
    {
      repo: 'warpdotdev/common-skills',
      ref: '8792394ff1b655e0af451b8fabb68ef0cfcbd208',
      path: '.agents/skills',
      skills: ['write-product-spec', 'write-tech-spec'],
    },
    {
      repo: 'mengto/skills',
      ref: '5ea1661a0e05d82b054553daaa6baf6d0233c33c',
      path: 'agent-skills/codex',
      skills: ['iterate-until-verified'],
    },
  ]);
  assert.equal(sources.some((source) => source.repo === 'google/elephant-goldfish-model'), false,
    'EGM requires its full plugin; skills-only fetching would omit its runtime resources');
});

test('visual build skills use their complete pinned upstream trees', () => {
  assert.deepEqual(sources.filter((source) =>
    ['benjitaylor/skills', 'Leonxlnx/cook'].includes(source.repo)), [
    {
      repo: 'benjitaylor/skills',
      ref: '299140fafd08df55a9c234e610c3f64af3f45531',
      path: 'stageshow',
      skills: ['stageshow'],
    },
    {
      repo: 'Leonxlnx/cook',
      ref: 'b23cac6fd9439dfddcab61b14808e7bf72549b46',
      skills: ['cook'],
    },
  ]);
});

test('STE explanation skill uses the reviewed upstream package', () => {
  assert.deepEqual(sources.filter((source) => source.repo === 'pasha1442/ASD-SDE-80-Karpathy'), [{
    repo: 'pasha1442/ASD-SDE-80-Karpathy',
    ref: '0d8a1ab7da54ea5fc65e6b67379d589d36a0a7f9',
    path: 'skills',
    skills: ['ste-explain'],
  }]);
  assert.equal(sources.filter((source) => source.skills.includes('ste-explain')).length, 1);
});

test('one self source pins commit 1 and the catalog selects 100 globally unique names', () => {
  const localSources = sources.filter((source) => source.repo === 'its-nix/kit');
  assert.equal(localSources.length, 1);
  assert.equal(localSources[0].ref, snapshotCommit);
  assert.deepEqual([...localSources[0].skills].sort(), expectedSkills);

  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
  assert.notEqual(localSources[0].ref, head, 'self source must pin snapshot commit 1, not commit 2/HEAD');

  const selected = sources.flatMap((source) => source.skills);
  assert.equal(selected.length, 100);
  assert.equal(new Set(selected).size, 100, 'all 100 selected skill names must be globally unique');
});

test('capability providers bind each product and quality skill to one exact vendor commit and path', () => {
  const repositories = new Set(capabilityProviders.map(({ repo }) => repo));
  assert.deepEqual(sources.filter((source) => repositories.has(source.repo)), capabilityProviders);
  for (const name of capabilityProviders.flatMap(({ skills }) => skills)) {
    assert.equal(sources.filter((source) => source.skills.includes(name)).length, 1, `${name} has one owner`);
  }
  assert.equal(sources.some((source) => source.skills.includes('shadcn')), false,
    'the React shadcn skill runs npx shadcn@latest when loaded; the catalog pins the CLI instead');
});
