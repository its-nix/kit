// Renders each harness's own config so the plugin entry's `disabled` skills stay hidden.
// Pure: the caller reads the current file and writes the returned text.

const START = '# >>> nixkit superpowers';
const END = '# <<< nixkit superpowers';

const fail = (file, message) => { throw new Error(`${file}: ${message}`); };

function parseJson(file, current, empty) {
  if (current === null) return empty;
  let value;
  try {
    value = JSON.parse(current);
  } catch {
    fail(file, `${file.split('/').pop()} has comments; merge these settings by hand (it is not strict JSON).`);
  }
  return value;
}

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

function objectAt(file, value, key) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(file, `${key} must be an object.`);
  return value;
}

function arrayAt(file, value, key) {
  if (!Array.isArray(value)) fail(file, `${key} must be an array.`);
  return value;
}

// Replaces the managed block, which is always the last thing in the file.
function withBlock(file, current, lines) {
  const block = [START, ...lines, END].join('\n');
  const outside = stripBlock(file, current);
  return outside ? `${outside}\n\n${block}\n` : `${block}\n`;
}

const count = (text, marker) => text.split(marker).length - 1;

// Returns the file without its managed block. Only zero markers or one start
// followed by one end is safe to rewrite; anything else may hide user content.
function stripBlock(file, current) {
  const text = current ?? '';
  const starts = count(text, START);
  const ends = count(text, END);
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (starts !== ends || starts > 1 || end < start) fail(file, 'the nixkit superpowers block is damaged; merge it by hand.');
  const outside = starts === 0 ? text : text.slice(0, start) + text.slice(end + END.length);
  return outside.replace(/\n+$/, '');
}

// OpenCode plugin entries are a package string or an object naming the package.
export const opencodePluginName = (entry) => (typeof entry === 'string' ? entry : entry?.package ?? entry?.name);

const quoted = (names) => names.map((name) => JSON.stringify(name)).join(', ');

// claudeDir is Claude Code's config directory; the caller resolves it (default <prefix>/.claude).
export function renderHarnessConfig(agent, current, plugin, prefix, { claudeDir = `${prefix}/.claude` } = {}) {
  const short = plugin.plugin.split('/').pop();
  const qualified = plugin.disabled.map((name) => `${short}:${name}`);
  const isPluginSkill = (name) => plugin.skills.includes(name);

  const renderers = {
    'claude-code': () => {
      const file = `${claudeDir}/settings.json`;
      const settings = objectAt(file, parseJson(file, current, {}), 'settings');
      const permissions = objectAt(file, settings.permissions ?? {}, 'permissions');
      const deny = arrayAt(file, permissions.deny ?? [], 'permissions.deny');
      permissions.deny = [
        ...deny.filter((entry) => !(typeof entry === 'string' && entry.startsWith(`Skill(${short}:`))),
        ...qualified.map((name) => `Skill(${name})`),
      ];
      settings.permissions = permissions;
      return { file, text: jsonText(settings) };
    },
    codex: () => {
      const file = `${prefix}/.codex/config.toml`;
      return { file, text: withBlock(file, current, qualified.flatMap((name, index) => [
        ...(index ? [''] : []),
        '[[skills.config]]',
        `name = "${name}"`,
        'enabled = false',
      ])) };
    },
    opencode: () => {
      const file = `${prefix}/.config/opencode/opencode.json`;
      const config = objectAt(file, parseJson(file, current, {}), 'config');
      const spec = `${short}@git+https://github.com/${plugin.plugin}.git`;
      const plugins = arrayAt(file, config.plugins ?? [], 'plugins');
      const permissions = arrayAt(file, config.permissions ?? [], 'permissions');
      const listed = plugins.some((entry) => String(opencodePluginName(entry) ?? '').startsWith(`${short}@`));
      config.plugins = listed ? plugins : [...plugins, spec];
      config.permissions = [
        ...permissions.filter((entry) => !(entry?.action === 'skill' && isPluginSkill(entry.resource))),
        ...plugin.disabled.map((name) => ({ action: 'skill', resource: name, effect: 'deny' })),
      ];
      return { file, text: jsonText(config) };
    },
    hermes: () => {
      const file = `${prefix}/config.yaml`;
      if (/^skills:/m.test(stripBlock(file, current))) fail(file, `skills: already exists in ${file}; add the disabled list there by hand.`);
      return { file, text: withBlock(file, current, ['skills:', `  disabled: [${qualified.join(', ')}]`]) };
    },
    grok: () => {
      const file = `${prefix}/.grok/config.toml`;
      if (/^\s*\[skills\]/m.test(stripBlock(file, current))) fail(file, `[skills] already exists in ${file}; add the disabled list there by hand.`);
      // Grok's docs don't say which form plugin skills match, so list both.
      const names = plugin.disabled.flatMap((name) => [name, `${short}:${name}`]);
      return { file, text: withBlock(file, current, ['[skills]', `disabled = [${quoted(names)}]`]) };
    },
    agy: () => {
      const file = `${prefix}/.gemini/config/skills.json`;
      const entries = arrayAt(file, parseJson(file, current, []), 'skills');
      const entry = { path: `vendor/${short}/skills`, exclude: plugin.disabled };
      const index = entries.findIndex((item) => item?.path === entry.path);
      if (index === -1) entries.push(entry);
      else entries[index] = entry;
      return { file, text: jsonText(entries) };
    },
  };
  return renderers[agent]?.() ?? null;
}
