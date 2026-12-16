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
// Every line the writer has ever put inside a block, for TOML and YAML.
const ownedLine = /^(?:|\[\[skills\.config\]\]|name = "[\w:-]+"|enabled = false|\[skills\]|skills:|disabled = \[[^\]]*\]| {2}disabled: \[[^\]]*\])$/;

// Returns the file without its managed block. Only zero markers, or one whole block that
// NixKit wrote, is safe to rewrite; anything else may hide user content.
function stripBlock(file, current) {
  const text = current ?? '';
  if (count(text, START) + count(text, END) === 0) return text.replace(/\n+$/, '');
  const lines = text.split('\n');
  const start = lines.indexOf(START);
  const end = lines.indexOf(END);
  const before = lines.slice(0, start).join('\n');
  const insideString = ['"""', "'''"].some((quote) => count(before, quote) % 2 === 1);
  if (count(text, START) !== 1 || count(text, END) !== 1 || start === -1 || end < start || insideString
      || !lines.slice(start + 1, end).every((line) => ownedLine.test(line))) fail(file, 'the nixkit superpowers block is damaged; merge it by hand.');
  return [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n').replace(/\n+$/, '');
}

const tableLine = /^\s*\[\[?[^[\],]+\]\]?\s*(?:#.*)?$/;

// Finds a TOML `skills` key that a second definition would conflict with. There is no TOML parser
// here, so an unusual but valid spelling is refused instead of guessed at.
function tomlSkillsConflict(text, allowedHeader = null) {
  const lines = text.split('\n');
  const firstTable = lines.findIndex((line) => tableLine.test(line));
  const root = firstTable === -1 ? lines : lines.slice(0, firstTable);
  // An escaped key can spell any name.
  return lines.some((line) => /^\s*\[{0,2}\s*"[^"]*\\/.test(line))
    || root.some((line) => /^\s*(?:skills|"skills"|'skills')\s*[.=]/.test(line))
    || lines.some((line) => /^\s*\[\[?\s*(?:skills|"skills"|'skills')\s*[.\]]/.test(line) && !allowedHeader?.test(line));
}

// Finds a top-level YAML `skills` key, or a layout that a block mapping cannot be appended to.
function yamlSkillsConflict(text) {
  const lines = text.split('\n').filter((line) => line.trim() && !/^\s*#/.test(line));
  if (/^---\s*(?:#.*)?$/.test(lines[0] ?? '')) lines.shift();
  if (!lines.length) return false;
  return /^(?:skills|"skills"|'skills')\s*:/m.test(text) || /^(?:\.\.\.|"[^"]*\\|[?!&])/m.test(text) || /^---/m.test(lines.join('\n'))
    || !/^(?:"[^"]*"|'[^']*'|[\w$./-][^:#]*)\s*:(?:\s|$)/.test(lines[0]) || /^-\s/.test(lines[0]);
}

// The user's own disabled list: the text inside its brackets, or its YAML list items.
function disabledList(text, yaml) {
  const lines = text.split('\n').map((line) => line.replace(/(^|\s)#.*$/, ''));
  if (!yaml) {
    const dotted = lines.findIndex((line) => /^\s*skills\.disabled\s*=/.test(line));
    const firstTable = lines.findIndex((line) => tableLine.test(line));
    if (dotted !== -1 && (firstTable === -1 || dotted < firstTable)) return /^[^[]*\[([^\]]*)\]/.exec(lines.slice(dotted).join('\n'))?.[1];
    const header = lines.findIndex((line) => /^\s*\[\s*(?:skills|"skills"|'skills')\s*\]\s*$/.test(line));
    if (header === -1) return undefined;
    const rest = lines.slice(header + 1);
    const next = rest.findIndex((line) => tableLine.test(line));
    const section = (next === -1 ? rest : rest.slice(0, next)).join('\n');
    return /"""|'''/.test(section) ? undefined : /^\s*disabled\s*=\s*\[([^\]]*)\]/m.exec(section)?.[1];
  }
  const header = lines.findIndex((line) => /^(?:skills|"skills"|'skills')\s*:\s*$/.test(line));
  if (header === -1) return undefined;
  const rest = lines.slice(header + 1);
  const next = rest.findIndex((line) => /^\S/.test(line));
  const section = next === -1 ? rest : rest.slice(0, next);
  // Only a direct child of skills counts, not a disabled list nested deeper.
  const indent = /^ */.exec(section.find((line) => line.trim()) ?? '')[0];
  const body = section.join('\n');
  return new RegExp(`^${indent}disabled:\\s*\\[([^\\]]*)\\]`, 'm').exec(body)?.[1]
    ?? new RegExp(`^${indent}disabled:\\s*\\n((?:\\s+-\\s.*(?:\\n|$))+)`, 'm').exec(body)?.[1];
}

// True when the user's own list already names every skill, so no block is needed.
function alreadyDisabled(text, names, yaml) {
  const listed = (disabledList(text, yaml) ?? '').split(/[,\n]/).map((item) => item.replace(/^\s*-\s+|["'\s]/g, ''));
  return names.every((name) => listed.includes(name));
}

// Writes the managed block, unless the user's own skills settings would conflict with it.
function managedBlock(file, current, { conflicts, names, lines, key, yaml = false }) {
  const outside = stripBlock(file, current);
  if (!conflicts(outside)) return { file, text: withBlock(file, current, lines) };
  const unmanaged = outside === (current ?? '').replace(/\n+$/, '');
  if (unmanaged && alreadyDisabled(outside, names, yaml)) return { file, text: current };
  return fail(file, `${key} already exists in ${file}, or its layout is unusual; add the disabled list there by hand.`);
}

// OpenCode plugin entries are a package string or an object naming the package.
const opencodePluginName = (entry) => (typeof entry === 'string' ? entry : entry?.package ?? entry?.name);

const opencodeSpec = (repo) => `${repo.split('/').pop()}@git+https://github.com/${repo}.git`;
// The plugin from its own repository, at any ref. The same name from elsewhere is another package.
export const isOpencodePlugin = (entry, repo) => String(opencodePluginName(entry) ?? '').split('#')[0] === opencodeSpec(repo);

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
      permissions.deny = [
        ...deny.filter((entry) => !(typeof entry === 'string' && entry.startsWith(`Skill(${short}:`))),
        ...qualified.map((name) => `Skill(${name})`),
      ];
      settings.permissions = permissions;
      return { file, text: jsonText(settings) };
    },
    codex: () => managedBlock(`${prefix}/.codex/config.toml`, current, {
      // [[skills.config]] entries add up, and other [skills.*] tables are independent of them.
      conflicts: (text) => tomlSkillsConflict(text, /^\s*(?:\[\[skills\.config\]\]|\[skills\.(?!config\b)[\w-]+\])/),
      names: qualified,
      key: 'a skills key',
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
      if (!listed.every((entry) => isOpencodePlugin(entry, plugin.plugin))) fail(file, `plugins lists another ${short} plugin; remove it by hand.`);
      config.plugins = listed.length ? plugins : [...plugins, opencodeSpec(plugin.plugin)];
      config.permissions = [
        ...permissions.filter((entry) => !(entry?.action === 'skill' && isPluginSkill(entry.resource))),
        ...plugin.disabled.map((name) => ({ action: 'skill', resource: name, effect: 'deny' })),
      ];
      return { file, text: jsonText(config) };
    },
    hermes: () => managedBlock(`${prefix}/config.yaml`, current, {
      conflicts: yamlSkillsConflict,
      yaml: true,
      names: qualified,
      key: 'skills:',
      lines: ['skills:', `  disabled: [${qualified.join(', ')}]`],
    }),
    grok: () => {
      // Grok's docs don't say which form plugin skills match, so list both.
      const names = plugin.disabled.flatMap((name) => [name, `${short}:${name}`]);
      return managedBlock(`${prefix}/.grok/config.toml`, current, {
        conflicts: (text) => tomlSkillsConflict(text),
        names,
        key: '[skills]',
        lines: ['[skills]', `disabled = [${quoted(names)}]`],
      });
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
