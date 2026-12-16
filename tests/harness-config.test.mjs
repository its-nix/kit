import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHarnessConfig } from '../harness-config.mjs';

const plugin = {
  plugin: 'obra/superpowers',
  skills: ['brainstorming', 'writing-skills', 'using-superpowers'],
  disabled: ['writing-skills'],
  observed: 'a'.repeat(40),
};
const prefix = '/home/test';
const render = (agent, current = null, entry = plugin) => renderHarnessConfig(agent, current, entry, prefix);
const block = (body) => `# >>> nixkit superpowers\n${body}\n# <<< nixkit superpowers\n`;

const cases = {
  'claude-code': {
    file: `${prefix}/.claude/settings.json`,
    absent: `${JSON.stringify({ permissions: { deny: ['Skill(superpowers:writing-skills)'] } }, null, 2)}\n`,
    unrelated: `${JSON.stringify({ theme: 'dark' }, null, 2)}\n`,
  },
  codex: {
    file: `${prefix}/.codex/config.toml`,
    absent: block('[[skills.config]]\nname = "superpowers:writing-skills"\nenabled = false'),
    unrelated: 'model = "gpt-5"\n',
  },
  opencode: {
    file: `${prefix}/.config/opencode/opencode.json`,
    absent: `${JSON.stringify({
      plugins: ['superpowers@git+https://github.com/obra/superpowers.git'],
      permissions: [{ action: 'skill', resource: 'writing-skills', effect: 'deny' }],
    }, null, 2)}\n`,
    unrelated: `${JSON.stringify({ theme: 'dark' }, null, 2)}\n`,
  },
  hermes: {
    file: `${prefix}/config.yaml`,
    absent: block('skills:\n  disabled: [superpowers:writing-skills]'),
    unrelated: 'model: gpt-5\n',
  },
  grok: {
    file: `${prefix}/.grok/config.toml`,
    absent: block('[skills]\ndisabled = ["writing-skills", "superpowers:writing-skills"]'),
    unrelated: 'model = "grok-4"\n',
  },
  agy: {
    file: `${prefix}/.gemini/config/skills.json`,
    absent: `${JSON.stringify([{ path: 'vendor/superpowers/skills', exclude: ['writing-skills'] }], null, 2)}\n`,
    unrelated: `${JSON.stringify([{ path: 'mine', exclude: [] }], null, 2)}\n`,
  },
};

for (const [agent, { file, absent, unrelated }] of Object.entries(cases)) {
  test(`${agent}: writes to an absent file`, () => {
    assert.deepEqual(render(agent), { file, text: absent });
  });

  test(`${agent}: keeps unrelated content`, () => {
    const { text } = render(agent, unrelated);
    if (agent === 'claude-code' || agent === 'opencode') {
      assert.equal(JSON.parse(text).theme, 'dark');
    } else if (agent === 'agy') {
      assert.deepEqual(JSON.parse(text)[0], { path: 'mine', exclude: [] });
    } else {
      assert.ok(text.startsWith(unrelated));
    }
  });

  test(`${agent}: second run is a no-op`, () => {
    const first = render(agent, unrelated).text;
    assert.equal(render(agent, first).text, first);
  });
}

test('claude-code: replaces stale superpowers denials and keeps others', () => {
  const current = JSON.stringify({ permissions: { deny: ['Skill(superpowers:brainstorming)', 'Bash(rm:*)'] } });
  assert.deepEqual(JSON.parse(render('claude-code', current).text).permissions.deny, ['Bash(rm:*)', 'Skill(superpowers:writing-skills)']);
});

test('opencode: replaces plugin skill denials and keeps other permissions', () => {
  const keep = { action: 'skill', resource: 'mine', effect: 'deny' };
  const other = { action: 'bash', resource: 'rm', effect: 'deny' };
  const current = JSON.stringify({ permissions: [keep, other, { action: 'skill', resource: 'brainstorming', effect: 'deny' }] });
  assert.deepEqual(JSON.parse(render('opencode', current).text).permissions, [
    keep, other, { action: 'skill', resource: 'writing-skills', effect: 'deny' },
  ]);
});

test('empty disabled list still writes an empty entry', () => {
  const empty = { ...plugin, disabled: [] };
  assert.equal(render('hermes', null, empty).text, block('skills:\n  disabled: []'));
  assert.equal(render('grok', null, empty).text, block('[skills]\ndisabled = []'));
  assert.equal(render('codex', null, empty).text, '# >>> nixkit superpowers\n# <<< nixkit superpowers\n');
  assert.deepEqual(JSON.parse(render('agy', null, empty).text), [{ path: 'vendor/superpowers/skills', exclude: [] }]);
  assert.deepEqual(JSON.parse(render('claude-code', null, empty).text), { permissions: { deny: [] } });
});

test('a managed block is rewritten, not duplicated', () => {
  const old = `model = "x"\n\n${block('[skills]\ndisabled = ["old"]')}`;
  assert.equal(render('grok', old).text, `model = "x"\n\n${cases.grok.absent}`);
});

test('agents without config return null', () => {
  assert.equal(render('pi'), null);
});

test('opencode: rejects JSONC', () => {
  assert.throws(() => render('opencode', '{ // c\n}'), /opencode.json has comments; merge these settings by hand/);
});

test('grok: rejects an existing [skills] table', () => {
  assert.throws(() => render('grok', '[skills]\nx = 1\n'), /\[skills\] already exists in .*config.toml/);
});

test('hermes: rejects an existing skills key', () => {
  assert.throws(() => render('hermes', 'skills:\n  a: 1\n'), /skills: already exists in .*config.yaml/);
});

test('claude-code: rejects a non-array deny list naming the key', () => {
  assert.throws(() => render('claude-code', '{"permissions":{"deny":"x"}}'), /settings.json: permissions.deny must be an array/);
});

test('a damaged managed block is refused instead of rewritten', () => {
  const start = '# >>> nixkit superpowers'; const end = '# <<< nixkit superpowers';
  const damaged = {
    'orphan start': `${start}\nold\n\n[mcp_servers.important]\ncommand = "keep-me"\n`,
    'orphan end': `keep = 1\n${end}\n`,
    'end before start': `${end}\nkeep = 1\n${start}\n`,
    'two blocks': `${start}\n${end}\n${start}\n${end}\n`,
  };
  for (const agent of ['codex', 'grok', 'hermes']) {
    for (const [label, current] of Object.entries(damaged)) {
      assert.throws(() => render(agent, current), (error) => error.message === `${cases[agent].file}: the nixkit superpowers block is damaged; merge it by hand.`, `${agent}: ${label}`);
    }
  }
});

test('claude-code: writes settings into the given Claude config dir', () => {
  const { file } = renderHarnessConfig('claude-code', null, plugin, prefix, { claudeDir: '/home/test/.claude-work' });
  assert.equal(file, '/home/test/.claude-work/settings.json');
});

test('opencode: an object plugin entry counts as listed', () => {
  const entry = { package: 'superpowers@git+https://github.com/obra/superpowers.git' };
  assert.deepEqual(JSON.parse(render('opencode', JSON.stringify({ plugins: [entry] })).text).plugins, [entry]);
});

const refused = {
  grok: {
    'a spaced, quoted table': '[ "skills" ]\nx = 1\n',
    'a table with a comment': '[skills] # mine\nx = 1\n',
    'a dotted root key': 'skills.disabled = ["mine"]\n',
    'an inline root table': 'skills = { disabled = ["mine"] }\n',
  },
  codex: {
    'an inline root table': 'skills = { config = [] }\n',
    'a dotted root key': '"skills".config = []\n',
    'a table that may hold config': '[skills]\nconfig = []\n',
    'a config table': '[skills.config]\nx = 1\n',
  },
  hermes: {
    'a quoted key': '"skills":\n  a: 1\n',
    'a spaced key': "'skills' : {}\n",
    'a flow mapping at the root': '{model: gpt-5}\n',
    'an indented root mapping': '  model: gpt-5\n',
    'a document end marker': 'model: gpt-5\n...\n',
  },
};
for (const [agent, inputs] of Object.entries(refused)) {
  for (const [label, current] of Object.entries(inputs)) {
    test(`${agent}: refuses ${label}`, () => {
      assert.throws(() => render(agent, current), (error) => error.message.includes(cases[agent].file) && /by hand/.test(error.message));
    });
  }
}

test('keys named skills inside other tables do not block the writer', () => {
  for (const agent of ['codex', 'grok']) {
    const current = '[features]\nskills = true\n';
    assert.equal(render(agent, current).text, `${current}\n${cases[agent].absent}`);
  }
  const current = '[[skills.config]]\nname = "mine"\nenabled = false\n\n[skills.bundled]\nenabled = true\n';
  assert.equal(render('codex', current).text, `${current}\n${cases.codex.absent}`);
});

test('marker text that NixKit did not write is never removed', () => {
  const start = '# >>> nixkit superpowers'; const end = '# <<< nixkit superpowers';
  const foreign = {
    'inside a multiline string': `notes = """\n${start}\n[skills]\ndisabled = []\n${end}\n"""\n`,
    'around user content': `${start}\nkeep = "me"\n${end}\n`,
    'within a longer line': `a = "${start}"\nkeep = 1\nb = "${end}"\n`,
  };
  for (const agent of ['codex', 'grok', 'hermes']) {
    for (const [label, current] of Object.entries(foreign)) {
      assert.throws(() => render(agent, current), /by hand/, `${agent}: ${label}`);
    }
  }
});

test('opencode: writes to the config file the caller found', () => {
  const opencodeFile = `${prefix}/.config/opencode/opencode.jsonc`;
  assert.equal(renderHarnessConfig('opencode', '{}', plugin, prefix, { opencodeFile }).file, opencodeFile);
  assert.throws(() => renderHarnessConfig('opencode', '{ // c\n}', plugin, prefix, { opencodeFile }), /opencode\.jsonc has comments/);
});

test('a hand-merged disabled list that already names every skill needs no block', () => {
  const merged = {
    hermes: ['skills:\n  disabled: [mine, "superpowers:writing-skills"]\n', 'skills:\n  disabled:\n    - superpowers:writing-skills\n    - mine\n'],
    grok: ['[skills]\ndisabled = [\n  "writing-skills",\n  "superpowers:writing-skills",\n]\n'],
  };
  for (const [agent, inputs] of Object.entries(merged)) {
    for (const current of inputs) assert.equal(render(agent, current).text, current);
  }
  // With nothing turned off there is nothing to write into the user's own table.
  const own = 'skills:\n  external_dirs: []\n';
  assert.equal(render('hermes', own, { ...plugin, disabled: [] }).text, own);
  assert.throws(() => render('hermes', 'skills:\n  # disabled: [superpowers:writing-skills]\n  a: 1\n'), /by hand/);
});

test('a disabled list outside the skills table does not count', () => {
  const grok = 'disabled = ["writing-skills", "superpowers:writing-skills"]\n';
  for (const current of [
    `[other]\n${grok}\n[skills]\ndisabled = []\n`,
    `[skills]\nx = 1\n\n[skills.other]\n${grok}`,
    `[skills]\n# ${grok}`,
    '[skills]\ndisabled = [\n  # "writing-skills", "superpowers:writing-skills"\n]\n',
  ]) assert.throws(() => render('grok', current), /by hand/, current);
  for (const current of [
    'plugins:\n  disabled: [superpowers:writing-skills]\nskills:\n  disabled: []\n',
    'skills:\n  other:\n    disabled: [superpowers:writing-skills]\n',
  ]) assert.throws(() => render('hermes', current), /by hand/, current);
  assert.equal(render('grok', `skills.${grok}`).text, `skills.${grok}`);
});

test('escaped or tagged keys are refused because they may spell skills', () => {
  for (const current of ['["sk\\u0069lls"]\nx = 1\n', '"sk\\u0069lls" = { x = 1 }\n']) {
    for (const agent of ['grok', 'codex']) assert.throws(() => render(agent, current), /by hand/, current);
  }
  for (const current of ['"sk\\u0069lls":\n  a: 1\n', '? skills\n: {}\n', '!!str skills: {}\n', '&a skills: {}\n']) {
    assert.throws(() => render('hermes', current), /by hand/, current);
  }
});

test('opencode: refuses another package under the same plugin name', () => {
  for (const entry of ['superpowers@1.2.3', 'superpowers', { package: 'superpowers@git+https://github.com/else/superpowers.git' }]) {
    assert.throws(() => render('opencode', JSON.stringify({ plugins: [entry] })), /another superpowers plugin/);
  }
  const pinned = 'superpowers@git+https://github.com/obra/superpowers.git#v7.1.0';
  assert.deepEqual(JSON.parse(render('opencode', JSON.stringify({ plugins: ['mine', pinned] })).text).plugins, ['mine', pinned]);
});

test('hermes: refuses documents that do not start with a plain mapping', () => {
  for (const current of ['--- {model: gpt-5}\n', '---\n{model: gpt-5}\n', 'a: 1\n---\nb: 2\n', '- a\n', '%YAML 1.2\n---\na: 1\n', 'text\n']) {
    assert.throws(() => render('hermes', current), /by hand/, current);
  }
  const current = '# mine\n--- # start\nmodel: gpt-5\n';
  assert.equal(render('hermes', current).text, `${current}\n${cases.hermes.absent}`);
});
