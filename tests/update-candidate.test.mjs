import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The daily job changes only sources.json and the Superpowers commit in both marketplace files. Its pull requests must pass the catalog tests unedited.
test('the catalog tests accept a daily update that moves every pin and adds a plugin skill', (t) => {
  const sources = JSON.parse(fs.readFileSync(path.join(repository, 'sources.json'), 'utf8'));
  for (const source of sources) {
    if (source.repo && source.repo !== 'its-nix/kit') source.ref = 'e'.repeat(40);
    if (source.plugin) {
      source.ref = 'e'.repeat(40);
      source.skills.push('new-upstream-skill');
      source.disabled.push('new-upstream-skill');
    }
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nixkit-candidate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const candidate = path.join(directory, 'sources.json');
  fs.writeFileSync(candidate, JSON.stringify(sources));
  // NODE_TEST_CONTEXT would make the child report to this runner instead of exiting with its own status.
  const result = spawnSync(process.execPath, ['--test', 'tests/sources.test.mjs', 'tests/plugin-source.test.mjs', 'tests/capabilities.test.mjs'], {
    cwd: repository, encoding: 'utf8',
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, NIXKIT_TEST_SOURCES: candidate },
  });
  assert.equal(result.status, 0, result.stdout);
});
