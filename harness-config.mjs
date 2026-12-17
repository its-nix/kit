// Renders each harness's own config so the plugin entry's `disabled` skills stay hidden.
// Pure: the caller reads the current file and writes the returned text. A null text means no file is needed,
// and `manual` lists skills that the user has to turn off in their own settings.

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

// Keeps the user's own formatting when the settings already say the same.
function jsonResult(file, current, value) {
  const text = JSON.stringify(value);
  if (current !== null && JSON.stringify(JSON.parse(current)) === text) return { file, text: current };
  return { file, text: `${JSON.stringify(value, null, 2)}\n` };
}

function objectAt(file, value, key) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(file, `${key} must be an object.`);
  return value;
}

function arrayAt(file, value, key) {
  if (!Array.isArray(value)) fail(file, `${key} must be an array.`);
  return value;
}

// Puts the managed block at the end of the file. Every byte before it stays: blank lines can belong to a YAML value.
function withBlock(outside, lines) {
  const block = [START, ...lines, END].join('\n');
  return `${outside}${!outside || outside.endsWith('\n') ? '' : '\n'}${block}\n`;
}

const count = (text, marker) => text.split(marker).length - 1;
// TOML comments and strings. Blanking the strings leaves only markers that are real comments.
const tomlToken = /#[^\n]*|"""(?:\\[\s\S]|[^\\])*?"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'/g;
const blankStrings = (text) => text.replace(tomlToken, (token) => (token.startsWith('#') ? token : token.replace(/[^\n]/g, 'x')));
// Everything the writer puts inside a block, per harness.
const ownedBody = {
  codex: /^(?:\[\[skills\.config\]\]\nname = "[\w:-]+"\nenabled = false(?:\n\n(?=\[)|$))+$/,
  grok: /^\[skills\]\ndisabled = \[[^\]\n]*\]$/,
  hermes: /^skills:\n {2}disabled: \[[^\]\n]*\]$/,
};

// Returns the file without its managed block. Only zero markers, or one whole block that
// NixKit wrote, is safe to rewrite; anything else may hide user content.
function stripBlock(file, text, agent) {
  const toml = agent !== 'hermes';
  const shown = toml ? blankStrings(text) : text;
  if (count(shown, START) + count(shown, END) === 0) return text;
  const lines = text.split('\n');
  const start = shown.split('\n').indexOf(START);
  const end = shown.split('\n').indexOf(END);
  // A setting right under the block is part of its table, so moving the block would change what it means.
  const next = lines.slice(end + 1).find((line) => line.trim() && !/^\s*#/.test(line)) ?? '';
  const continues = next && (toml ? !/^\s*\[/.test(next) : /^[\s-]/.test(next));
  if (continues || count(shown, START) !== 1 || count(shown, END) !== 1 || start === -1 || end < start
      || !ownedBody[agent].test(lines.slice(start + 1, end).join('\n'))) fail(file, 'the nixkit superpowers block is damaged; merge it by hand.');
  return [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n');
}

// Finds a line that may define `skills` in TOML. There is no TOML parser here, so this looks at every
// line, also inside strings and other tables: a false match only leaves the setting to the user.
function tomlSkillsConflict(text) {
  // An escaped key can spell any name.
  return /^\s*\[{0,2}\s*(?:(?:skills|"skills"|'skills')\s*[.\]=]|"[^"\n]*\\)/m.test(text);
}

// Finds a top-level YAML `skills` key, a merge that may hold one, or a layout that a block mapping cannot be appended to.
function yamlSkillsConflict(text) {
  const lines = text.split('\n').filter((line) => line.trim() && !/^\s*#/.test(line));
  if (/^---\s*(?:#.*)?$/.test(lines[0] ?? '')) lines.shift();
  // YAML also breaks lines at these characters, which the line checks below miss.
  if ((text && !text.endsWith('\n')) || /[\x85\u2028\u2029]|\r(?!\n)/.test(text)) return true;
  if (!lines.length) return false;
  return /^(?:skills|"skills"|'skills'|<<)\s*:/m.test(text) || /^(?:\.\.\.|"[^"]*\\|[?!&*])/m.test(text) || /^---/m.test(lines.join('\n'))
    || !/^(?:"[^"]*"|'[^']*'|[\w$./-][^:#]*)\s*:(?:\s|$)/.test(lines[0]) || /^-\s/.test(lines[0]);
}

// Writes the managed block only when there is a skill to turn off. If the user's own skills settings
// may clash with it, the file keeps only their text, and `manual` names what they have to turn off.
function managedBlock(file, current, { agent, conflicts, names, lines }) {
  const outside = stripBlock(file, current ?? '', agent);
  const unmanaged = current === null ? null : outside;
  if (!names.length) return { file, text: unmanaged };
  if (conflicts(outside)) return { file, text: unmanaged, manual: names };
  return { file, text: withBlock(outside, lines) };
}

// OpenCode plugin entries are a package string or an object naming the package.
const opencodePluginName = (entry) => (typeof entry === 'string' ? entry : entry?.package ?? entry?.name);

export const opencodeSpec = ({ plugin, ref }) => `${plugin.split('/').pop()}@git+https://github.com/${plugin}.git#${ref}`;
export const isOpencodePlugin = (entry, plugin) => opencodePluginName(entry) === opencodeSpec(plugin);

const quoted = (names) => names.map((name) => JSON.stringify(name)).join(', ');

// claudeDir is Claude Code's config directory and opencodeFile is OpenCode's config file; the caller resolves both.
export function renderHarnessConfig(agent, current, plugin, prefix, {
  claudeDir = `${prefix}/.claude`, opencodeFile = `${prefix}/.config/opencode/opencode.json`,
} = {}) {
  const short = plugin.plugin.split('/').pop();
  const qualified = plugin.disabled.map((name) => `${short}:${name}`);
  const isPluginSkill = (name) => plugin.skills.includes(name);

  const renderers = {
    'claude-code': () => {
      const file = `${claudeDir}/settings.json`;
      const settings = objectAt(file, parseJson(file, current, {}), 'settings');
      const permissions = objectAt(file, settings.permissions ?? {}, 'permissions');
      const deny = arrayAt(file, permissions.deny ?? [], 'permissions.deny');
      const wanted = [
        ...deny.filter((entry) => !(typeof entry === 'string' && entry.startsWith(`Skill(${short}:`))),
        ...qualified.map((name) => `Skill(${name})`),
      ];
      if (!wanted.length && !deny.length) return { file, text: current };
      settings.permissions = { ...permissions, deny: wanted };
      return jsonResult(file, current, settings);
    },
    codex: () => managedBlock(`${prefix}/.codex/config.toml`, current, {
      agent,
      conflicts: tomlSkillsConflict,
      names: qualified,
      lines: qualified.flatMap((name, index) => [
        ...(index ? [''] : []),
        '[[skills.config]]',
        `name = "${name}"`,
        'enabled = false',
      ]),
    }),
    opencode: () => {
      const file = opencodeFile;
      const config = objectAt(file, parseJson(file, current, {}), 'config');
      const plugins = arrayAt(file, config.plugins ?? [], 'plugins');
      const permissions = arrayAt(file, config.permissions ?? [], 'permissions');
      const listed = plugins.filter((entry) => String(opencodePluginName(entry) ?? '').split('@')[0] === short);
      const spec = opencodeSpec(plugin);
      if (!listed.every((entry) => opencodePluginName(entry).split('#')[0] === spec.split('#')[0])) fail(file, `plugins lists another ${short} plugin; replace it with ${spec} by hand.`);
      // `opencode plugin add` leaves the old commit listed, so keep one entry, in its place and with its options.
      const move = (entry) => (typeof entry === 'string' ? spec : { ...entry, [entry.package ? 'package' : 'name']: spec });
      config.plugins = listed.length
        ? plugins.flatMap((entry, index) => (!listed.includes(entry) ? [entry] : index === plugins.indexOf(listed[0]) ? [move(entry)] : []))
        : [...plugins, spec];
      const wanted = [
        ...permissions.filter((entry) => !(entry?.action === 'skill' && isPluginSkill(entry.resource))),
        ...plugin.disabled.map((name) => ({ action: 'skill', resource: name, effect: 'deny' })),
      ];
      if (wanted.length || permissions.length) config.permissions = wanted;
      return jsonResult(file, current, config);
    },
    hermes: () => managedBlock(`${prefix}/config.yaml`, current, {
      agent,
      conflicts: yamlSkillsConflict,
      names: qualified,
      lines: ['skills:', `  disabled: [${quoted(qualified)}]`],
    }),
    grok: () => {
      // Grok's docs don't say which form plugin skills match, so list both.
      const names = plugin.disabled.flatMap((name) => [name, `${short}:${name}`]);
      return managedBlock(`${prefix}/.grok/config.toml`, current, {
        agent,
        conflicts: tomlSkillsConflict,
        names,
        lines: ['[skills]', `disabled = [${quoted(names)}]`],
      });
    },
    agy: () => {
      const file = `${prefix}/.gemini/config/skills.json`;
      const parsed = parseJson(file, current, {});
      // An earlier NixKit wrote the entries as a bare list, and AGY rejects that whole file.
      const config = Array.isArray(parsed) ? { entries: parsed } : objectAt(file, parsed, 'skills.json');
      const entries = arrayAt(file, config.entries ?? [], 'entries');
      const entry = { path: `vendor/${short}/skills`, exclude: plugin.disabled };
      const index = entries.findIndex((item) => item?.path === entry.path);
      if (index === -1) entries.push(entry);
      else entries[index] = entry;
      return jsonResult(file, current, { ...config, entries });
    },
  };
  return renderers[agent]?.() ?? null;
}
