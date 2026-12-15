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
function withBlock(current, lines) {
  const block = [START, ...lines, END].join('\n');
  const outside = stripBlock(current);
  return outside ? `${outside}\n\n${block}\n` : `${block}\n`;
}

function stripBlock(current) {
  const text = current ?? '';
  const start = text.indexOf(START);
  const end = text.indexOf(END, start);
  const outside = start === -1 || end === -1 ? text : text.slice(0, start) + text.slice(end + END.length);
  return outside.replace(/\n+$/, '');
}

const quoted = (names) => names.map((name) => JSON.stringify(name)).join(', ');

export function renderHarnessConfig(agent, current, plugin, prefix) {
  const short = plugin.plugin.split('/').pop();
  const qualified = plugin.disabled.map((name) => `${short}:${name}`);
  const isPluginSkill = (name) => plugin.skills.includes(name);

  const renderers = {
    'claude-code': () => {
      const file = `${prefix}/.claude/settings.json`;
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
    codex: () => ({
      file: `${prefix}/.codex/config.toml`,
      text: withBlock(current, qualified.flatMap((name, index) => [
        ...(index ? [''] : []),
        '[[skills.config]]',
        `name = "${name}"`,
        'enabled = false',
      ])),
    }),
    opencode: () => {
      const file = `${prefix}/.config/opencode/opencode.json`;
      const config = objectAt(file, parseJson(file, current, {}), 'config');
      const spec = `${short}@git+https://github.com/${plugin.plugin}.git`;
      const plugins = arrayAt(file, config.plugins ?? [], 'plugins');
      const permissions = arrayAt(file, config.permissions ?? [], 'permissions');
      config.plugins = plugins.includes(spec) ? plugins : [...plugins, spec];
      config.permissions = [
        ...permissions.filter((entry) => !(entry?.action === 'skill' && isPluginSkill(entry.resource))),
        ...plugin.disabled.map((name) => ({ action: 'skill', resource: name, effect: 'deny' })),
      ];
      return { file, text: jsonText(config) };
    },
    hermes: () => {
      const file = `${prefix}/config.yaml`;
      if (/^skills:/m.test(stripBlock(current))) fail(file, `skills: already exists in ${file}; add the disabled list there by hand.`);
      return { file, text: withBlock(current, ['skills:', `  disabled: [${qualified.join(', ')}]`]) };
    },
    grok: () => {
      const file = `${prefix}/.grok/config.toml`;
      if (/^\s*\[skills\]/m.test(stripBlock(current))) fail(file, `[skills] already exists in ${file}; add the disabled list there by hand.`);
      // Grok's docs don't say which form plugin skills match, so list both.
      const names = plugin.disabled.flatMap((name) => [name, `${short}:${name}`]);
      return { file, text: withBlock(current, ['[skills]', `disabled = [${quoted(names)}]`]) };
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
