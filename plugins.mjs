import { opencodeSpec } from './harness-config.mjs';

const MARKETPLACE = 'nixkit';
const NIXKIT = 'its-nix/kit';

// Returns the argv lists that install (or update) the plugin for one agent.
// Reinstalling turns a disabled plugin back on in Claude Code and Codex; Grok needs `enable` instead.
// Codex's commands can always run again, so they don't depend on what is installed.
// OpenCode updates its plugins by itself every 24 hours. Its update command needs a background service, which
// may belong to another home. Pi has no plugin support.
export function pluginCommands(agent, { plugin }, { installed, prefix }) {
  const name = plugin.split('/').pop();
  const vendor = `${prefix}/.gemini/config/vendor/${name}`;
  // Hermes follows the profile saved by `hermes profile use` unless its home is a named profile.
  const hermes = /\/profiles\/[^/]+\/?$/.test(prefix) ? ['hermes'] : ['hermes', '-p', 'default'];
  const commands = {
    'claude-code': installed
      ? [['claude', 'plugin', 'marketplace', 'update', MARKETPLACE], ['claude', 'plugin', 'update', `${name}@${MARKETPLACE}`]]
      : [['claude', 'plugin', 'marketplace', 'add', NIXKIT, '--scope', 'user'], ['claude', 'plugin', 'install', `${name}@${MARKETPLACE}`, '--scope', 'user']],
    codex: [
      ['codex', 'plugin', 'marketplace', 'add', NIXKIT],
      ['codex', 'plugin', 'marketplace', 'upgrade', MARKETPLACE],
      ['codex', 'plugin', 'add', `${name}@${MARKETPLACE}`],
    ],
    opencode: installed ? [] : [['opencode', 'plugin', 'add', opencodeSpec(plugin)]],
    hermes: installed
      ? [[...hermes, 'plugins', 'update', name], [...hermes, 'plugins', 'enable', name]]
      : [[...hermes, 'plugins', 'install', plugin, '--enable']],
    grok: installed
      ? [['grok', 'plugin', 'enable', name], ['grok', 'plugin', 'update', name]]
      : [['grok', 'plugin', 'install', plugin, '--trust']],
    agy: installed
      ? [['git', '-C', vendor, 'pull', '--ff-only', `https://github.com/${plugin}`, 'HEAD']]
      : [['git', 'clone', `https://github.com/${plugin}`, vendor]],
  };
  return commands[agent] ?? [];
}
