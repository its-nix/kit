import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginCommands } from '../plugins.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plugin = { plugin: 'obra/superpowers', skills: [], disabled: [], observed: '' };
const prefix = '/tmp/prefix';
const vendor = `${prefix}/.gemini/config/vendor/superpowers`;

// Flags were confirmed against each CLI's --help: claude plugin {marketplace add,install,update} --scope,
// codex plugin {add,marketplace add,marketplace upgrade}, opencode plugin add, hermes plugins
// {install --enable,update}, grok plugin {install --trust,enable,update}. Codex's commands and Grok's enable
// can run again without an error; Grok's install cannot.
const expected = {
  'claude-code': [
    [
      ['claude', 'plugin', 'marketplace', 'add', 'its-nix/kit', '--scope', 'user'],
      ['claude', 'plugin', 'install', 'superpowers@nixkit', '--scope', 'user'],
    ],
    [
      ['claude', 'plugin', 'marketplace', 'update', 'nixkit'],
      ['claude', 'plugin', 'update', 'superpowers@nixkit'],
    ],
  ],
  codex: [
    [
      ['codex', 'plugin', 'marketplace', 'add', 'its-nix/kit'],
      ['codex', 'plugin', 'marketplace', 'upgrade', 'nixkit'],
      ['codex', 'plugin', 'add', 'superpowers@nixkit'],
    ],
    [
      ['codex', 'plugin', 'marketplace', 'add', 'its-nix/kit'],
      ['codex', 'plugin', 'marketplace', 'upgrade', 'nixkit'],
      ['codex', 'plugin', 'add', 'superpowers@nixkit'],
    ],
  ],
  opencode: [[['opencode', 'plugin', 'add', 'superpowers@git+https://github.com/obra/superpowers.git']], []],
  hermes: [
    [['hermes', '-p', 'default', 'plugins', 'install', 'obra/superpowers', '--enable']],
    [['hermes', '-p', 'default', 'plugins', 'update', 'superpowers'], ['hermes', '-p', 'default', 'plugins', 'enable', 'superpowers']],
  ],
  grok: [
    [['grok', 'plugin', 'install', 'obra/superpowers', '--trust']],
    [['grok', 'plugin', 'enable', 'superpowers'], ['grok', 'plugin', 'update', 'superpowers']],
  ],
  agy: [
    [['git', 'clone', 'https://github.com/obra/superpowers', vendor]],
    [['git', '-C', vendor, 'pull', '--ff-only', 'https://github.com/obra/superpowers', 'HEAD']],
  ],
  pi: [[], []],
};

for (const [agent, [fresh, installed]] of Object.entries(expected)) {
  test(`${agent} plugin commands`, () => {
    assert.deepEqual(pluginCommands(agent, plugin, { installed: false, prefix }), fresh);
    assert.deepEqual(pluginCommands(agent, plugin, { installed: true, prefix }), installed);
  });
}

test('an unknown agent gets no commands', () => {
  assert.deepEqual(pluginCommands('nobody', plugin, { installed: false, prefix }), []);
});

test('marketplaces list superpowers without a pinned version or sha', () => {
  for (const file of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    const marketplace = JSON.parse(fs.readFileSync(path.join(repository, file), 'utf8'));
    const entry = marketplace.plugins.find(({ name }) => name === 'superpowers');
    assert.ok(entry, `${file} lists superpowers`);
    for (const key of ['version', 'sha']) {
      assert.equal(key in entry, false, `${file} entry has no ${key}`);
      assert.equal(key in entry.source, false, `${file} source has no ${key}`);
    }
  }
});
