import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skillsDirectory = path.join(repository, 'skills');
const manifest = JSON.parse(fs.readFileSync(path.join(skillsDirectory, 'snapshots.json'), 'utf8'));
const sources = JSON.parse(fs.readFileSync(path.join(repository, 'sources.json'), 'utf8'));
const baselinePath = path.join(repository, 'tests', 'fixtures', 'sources-origin-main.json');
const baselineBytes = fs.readFileSync(baselinePath);
const baselineSources = JSON.parse(baselineBytes);
const licensePath = path.join(repository, 'LICENSES', 'Matt-Pocock-MIT.txt');
const expectedSkills = [
  'lnx-domain-modeling',
  'lnx-grill-me',
  'lnx-grill-with-docs',
  'lnx-grilling',
  'lnx-to-spec',
  'lnx-writing-for-agents',
  'nix-idea-to-mvp',
];
const adaptedSkills = expectedSkills.filter((name) => name.startsWith('lnx-'));
const upstreamPaths = new Map([
  ['lnx-domain-modeling', 'skills/engineering/domain-modeling'],
  ['lnx-grill-me', 'skills/productivity/grill-me'],
  ['lnx-grill-with-docs', 'skills/engineering/grill-with-docs'],
  ['lnx-grilling', 'skills/productivity/grilling'],
  ['lnx-to-spec', 'skills/engineering/to-spec'],
  ['lnx-writing-for-agents', 'skills/productivity/writing-for-agents'],
]);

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

test('exactly seven reviewed skill snapshots and every support file are tracked', () => {
  assert.equal(manifest.version, 1);
  assert.deepEqual(Object.keys(manifest.skills).sort(), expectedSkills);
  const directories = fs.readdirSync(skillsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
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

test('all origin/main source records and skill payload mappings remain unchanged', () => {
  assert.equal(sha256(baselineBytes), '8c465cac697c5dc90a37e3a75242bac2f178c8768d7181883a3b9d673670b656');
  const preExisting = sources.filter((source) => source.repo !== 'its-nix/kit');
  assert.deepEqual(preExisting, baselineSources);
  assert.deepEqual(payloadMap(preExisting), payloadMap(baselineSources));
  assert.equal(Object.keys(payloadMap(baselineSources)).length, 41);

  const matt = preExisting.find((source) => source.repo === 'mattpocock/skills');
  assert.deepEqual(matt, {
    repo: 'mattpocock/skills',
    ref: '49dd158d1076134a641b33efb035946536778336',
    skills: [
      'setup-matt-pocock-skills', 'grill-with-docs', 'grilling', 'domain-modeling',
      'to-spec', 'to-tickets', 'codebase-design', 'research', 'handoff',
    ],
  });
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

test('adapted skill dependencies use only LNX names', () => {
  const grillMe = fs.readFileSync(path.join(skillsDirectory, 'lnx-grill-me', 'SKILL.md'), 'utf8');
  assert.match(grillMe, /skill_view\(name='lnx-grilling'\)/);

  const withDocs = fs.readFileSync(path.join(skillsDirectory, 'lnx-grill-with-docs', 'SKILL.md'), 'utf8');
  assert.match(withDocs, /`lnx-grilling`/);
  assert.match(withDocs, /`lnx-domain-modeling`/);

  const workflow = fs.readFileSync(path.join(skillsDirectory, 'nix-idea-to-mvp', 'SKILL.md'), 'utf8');
  for (const dependency of adaptedSkills) assert.match(workflow, new RegExp(`\\b${dependency}\\b`));
  assert.doesNotMatch(workflow, /load `(?:grill-me|grilling|grill-with-docs|domain-modeling|to-spec|writing-for-agents)`/i);
});
