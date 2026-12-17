import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginCommands } from '../plugins.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ref = 'a'.repeat(40);
const plugin = { plugin: 'obra/superpowers', skills: [], disabled: [], ref };
const prefix = '/tmp/prefix';
const vendor = `${prefix}/.gemini/config/vendor/superpowers`;
const codex = [
  ['codex', 'plugin', 'marketplace', 'add', 'its-nix/kit'],
  ['codex', 'plugin', 'marketplace', 'upgrade', 'nixkit'],
  ['codex', 'plugin', 'add', 'superpowers@nixkit'],
];
const grokInstall = ['grok', 'plugin', 'install', `obra/superpowers@${ref}`, '--trust'];
const claudeInstall = ['claude', 'plugin', 'install', 'superpowers@nixkit', '--scope', 'user'];
const opencodeAdd = ['opencode', 'plugin', 'add', `superpowers@git+https://github.com/obra/superpowers.git#${ref}`];
const pinned = ['git', '-C', vendor, 'checkout', '--no-overwrite-ignore', '--detach', ref];

// Per agent: not installed, at another commit, and at the approved commit. Each was run against the real
// CLI in a throwaway home, except Hermes, whose security scan blocks the plugin. `claude plugin update`
// skips a new commit with the same version number, and Grok refuses to install over an existing copy.
const expected = {
  'claude-code': [
    // `add` leaves a marketplace that is already there at its old commit.
    [
      ['claude', 'plugin', 'marketplace', 'add', 'its-nix/kit', '--scope', 'user'],
      ['claude', 'plugin', 'marketplace', 'update', 'nixkit'],
      claudeInstall,
    ],
    [
      ['claude', 'plugin', 'marketplace', 'update', 'nixkit'],
      ['claude', 'plugin', 'uninstall', 'superpowers@nixkit', '--scope', 'user', '--keep-data'],
      claudeInstall,
    ],
    [],
  ],
  codex: [codex, codex, []],
  opencode: [[opencodeAdd], [opencodeAdd], []],
  hermes: [
    [['hermes', '-p', 'default', 'plugins', 'install', 'obra/superpowers', '--ref', ref, '--enable']],
    null,
    [['hermes', '-p', 'default', 'plugins', 'enable', 'superpowers']],
  ],
  grok: [
    [grokInstall],
    [['grok', 'plugin', 'uninstall', 'superpowers', '--confirm', '--keep-data'], grokInstall],
    [['grok', 'plugin', 'enable', 'superpowers']],
  ],
  agy: [
    [['git', 'clone', 'https://github.com/obra/superpowers', vendor], pinned],
    [['git', '-C', vendor, 'fetch', 'https://github.com/obra/superpowers', ref], pinned],
    [],
  ],
  pi: [[], [], []],
};

for (const [agent, [fresh, other, current]] of Object.entries(expected)) {
  test(`${agent} plugin commands`, () => {
    assert.deepEqual(pluginCommands(agent, plugin, { commit: null, prefix }), fresh);
    if (other) for (const commit of ['', 'b'.repeat(40)]) assert.deepEqual(pluginCommands(agent, plugin, { commit, prefix }), other);
    else assert.throws(() => pluginCommands(agent, plugin, { commit: '', prefix }), /skips its security scan/);
    assert.deepEqual(pluginCommands(agent, plugin, { commit: ref, prefix }), current);
  });
}

test('an unknown agent gets no commands', () => {
  assert.deepEqual(pluginCommands('nobody', plugin, { commit: null, prefix }), []);
});

test('both marketplaces hold Superpowers at the approved commit', () => {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(repository, file), 'utf8'));
  const approved = read('sources.json').find((source) => source.plugin).ref;
  for (const file of ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    assert.equal(read(file).plugins.find(({ name }) => name === 'superpowers')?.source.sha, approved, file);
  }
});
