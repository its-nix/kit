import { opencodeSpec } from './harness-config.mjs';

const MARKETPLACE = 'nixkit';
const NIXKIT = 'its-nix/kit';

// Returns the argv lists that bring one agent to the approved commit, `ref`. `commit` is what it has now:
// null when the plugin is not installed, and '' when it is turned off or its commit is unknown.
// Claude Code and Codex read the commit from NixKit's marketplace, which holds the same one.
// Codex's commands install and move alike. Pi has no plugin support.
export function pluginCommands(agent, { plugin, ref }, { commit, prefix }) {
  const name = plugin.split('/').pop();
  const url = `https://github.com/${plugin}`;
  const vendor = `${prefix}/.gemini/config/vendor/${name}`;
  // Hermes follows the profile saved by `hermes profile use` unless its home is a named profile.
  const hermes = /\/profiles\/[^/]+\/?$/.test(prefix) ? ['hermes'] : ['hermes', '-p', 'default'];
  const hermesInstall = [...hermes, 'plugins', 'install', plugin, '--ref', ref];
  const claudeRefresh = ['claude', 'plugin', 'marketplace', 'update', MARKETPLACE];
  const claudeInstall = ['claude', 'plugin', 'install', `${name}@${MARKETPLACE}`, '--scope', 'user'];
  const grokInstall = ['grok', 'plugin', 'install', `${plugin}@${ref}`, '--trust'];
  // Git overwrites ignored files by default; they can be the user's.
  const checkout = ['git', '-C', vendor, 'checkout', '--no-overwrite-ignore', '--detach', ref];
  const codex = [
    ['codex', 'plugin', 'marketplace', 'add', NIXKIT],
    ['codex', 'plugin', 'marketplace', 'upgrade', MARKETPLACE],
    ['codex', 'plugin', 'add', `${name}@${MARKETPLACE}`],
  ];
  const commands = {
    'claude-code': {
      // `add` does not refresh a marketplace that is already there.
      install: [['claude', 'plugin', 'marketplace', 'add', NIXKIT, '--scope', 'user'], claudeRefresh, claudeInstall],
      // `claude plugin update` skips a new commit that has the same version number.
      move: [
        claudeRefresh,
        ['claude', 'plugin', 'uninstall', `${name}@${MARKETPLACE}`, '--scope', 'user', '--keep-data'],
        claudeInstall,
      ],
    },
    codex: { install: codex, move: codex },
    opencode: { install: [['opencode', 'plugin', 'add', opencodeSpec({ plugin, ref })]], move: [['opencode', 'plugin', 'add', opencodeSpec({ plugin, ref })]] },
    hermes: { install: [[...hermesInstall, '--enable']], keep: [[...hermes, 'plugins', 'enable', name]] },
    grok: {
      install: [grokInstall],
      move: [['grok', 'plugin', 'uninstall', name, '--confirm', '--keep-data'], grokInstall],
      keep: [['grok', 'plugin', 'enable', name]],
    },
    agy: { install: [['git', 'clone', url, vendor], checkout], move: [['git', '-C', vendor, 'fetch', url, ref], checkout] },
  };
  const step = { [null]: 'install', [ref]: 'keep' }[commit] ?? 'move';
  if (agent === 'hermes' && step === 'move') {
    throw new Error(`Hermes has Superpowers at another commit, and moves it only with --force, which skips its security scan. Nothing was changed. If you accept that after reading the changes, run: ${[...hermesInstall, '--force', '--enable'].join(' ')}`);
  }
  return commands[agent]?.[step] ?? [];
}
