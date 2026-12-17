import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHarnessConfig } from '../harness-config.mjs';

const plugin = {
  plugin: 'obra/superpowers',
  skills: ['brainstorming', 'writing-skills', 'using-superpowers'],
  disabled: ['writing-skills'],
  ref: 'a'.repeat(40),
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
      plugins: ['superpowers@git+https://github.com/obra/superpowers.git#' + 'a'.repeat(40)],
      permissions: [{ action: 'skill', resource: 'writing-skills', effect: 'deny' }],
    }, null, 2)}\n`,
    unrelated: `${JSON.stringify({ theme: 'dark' }, null, 2)}\n`,
  },
  hermes: {
    file: `${prefix}/config.yaml`,
    absent: block('skills:\n  disabled: ["superpowers:writing-skills"]'),
    unrelated: 'model: gpt-5\n',
  },
  grok: {
    file: `${prefix}/.grok/config.toml`,
    absent: block('[skills]\ndisabled = ["writing-skills", "superpowers:writing-skills"]'),
    unrelated: 'model = "grok-4"\n',
  },
  agy: {
    file: `${prefix}/.gemini/config/skills.json`,
    absent: `${JSON.stringify({ entries: [{ path: 'vendor/superpowers/skills', exclude: ['writing-skills'] }] }, null, 2)}\n`,
    unrelated: `${JSON.stringify({ inherits: [{ path: '~/team/skills.json' }], entries: [{ path: 'mine', exclude: [] }] }, null, 2)}\n`,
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
      assert.deepEqual(JSON.parse(text).entries, [{ path: 'mine', exclude: [] }, { path: 'vendor/superpowers/skills', exclude: ['writing-skills'] }]);
      assert.deepEqual(JSON.parse(text).inherits, [{ path: '~/team/skills.json' }]);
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

test('a managed block is rewritten, not duplicated', () => {
  const old = `model = "x"\n\n${block('[skills]\ndisabled = ["old"]')}`;
  assert.equal(render('grok', old).text, `model = "x"\n\n${cases.grok.absent}`);
  // Blank lines can be part of a YAML value, so every byte before the block stays.
  for (const current of ['note: |+\n  a\n\n\n\n', 'a: 1\n']) {
    const { text } = render('hermes', current);
    assert.equal(text, `${current}${cases.hermes.absent}`);
    assert.equal(render('hermes', text).text, text);
    assert.equal(render('hermes', text, { ...plugin, disabled: [] }).text, current);
  }
});

test('agents without config return null', () => {
  assert.equal(render('pi'), null);
});

test('opencode: rejects JSONC', () => {
  assert.throws(() => render('opencode', '{ // c\n}'), /opencode.json has comments; merge these settings by hand/);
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
  const entry = { package: 'superpowers@git+https://github.com/obra/superpowers.git#' + 'a'.repeat(40) };
  assert.deepEqual(JSON.parse(render('opencode', JSON.stringify({ plugins: [entry] })).text).plugins, [entry]);
});

test('marker text that NixKit did not write is never removed', () => {
  const start = '# >>> nixkit superpowers'; const end = '# <<< nixkit superpowers';
  for (const agent of ['codex', 'grok', 'hermes']) {
    assert.throws(() => render(agent, `${start}\nkeep = "me"\n${end}\n`), /by hand/, agent);
  }
  const sample = `${start}\n[skills]\n${end}`;
  for (const agent of ['codex', 'grok']) {
    for (const current of [
      `notes = """\n${sample}\n"""\n`,
      `quote = '"""'\nnotes = """\n${sample}\n"""\n`,
      `quote = "a \\" b"\nnotes = '''\n${sample}\n'''\n`,
      `a = "${start}"\nkeep = 1\nb = "${end}"\n`,
    ]) {
      const { text } = render(agent, current);
      assert.ok(text.startsWith(current), text);
      assert.equal(render(agent, text).text, text);
      assert.equal(render(agent, text, { ...plugin, disabled: [] }).text, current);
    }
  }
});

test('a block with another line or order than NixKit writes stops the installer', () => {
  for (const [agent, body] of [
    ['grok', 'enabled = false\n[skills]\ndisabled = ["a"]'], ['codex', 'enabled = false\n[[skills.config]]\nname = "a:b"'],
    ['hermes', 'skills:\ndisabled = []'], ['grok', '[[skills.config]]\nname = "a:b"\nenabled = false'],
  ]) assert.throws(() => render(agent, block(body)), /by hand/, body);
});

test('a setting added right under the block stops the installer, because it belongs to the block', () => {
  for (const [agent, added] of [['codex', 'mine = true\n'], ['grok', '# note\nmine = true\n'], ['hermes', '  mine: true\n']]) {
    assert.throws(() => render(agent, render(agent, null).text + added), /by hand/, agent);
  }
});

test('a table that the harness added after the block is kept', () => {
  for (const agent of ['codex', 'grok']) {
    const text = `${render(agent, 'model = "x"\n').text}\n[added]\nx = 1\n`;
    const next = render(agent, text).text;
    assert.ok(next.startsWith('model = "x"\n') && next.includes('[added]\nx = 1\n'), next);
    assert.equal(render(agent, next).text, next);
  }
});

test('opencode: writes to the config file the caller found', () => {
  const opencodeFile = `${prefix}/.config/opencode/opencode.jsonc`;
  assert.equal(renderHarnessConfig('opencode', '{}', plugin, prefix, { opencodeFile }).file, opencodeFile);
  assert.throws(() => renderHarnessConfig('opencode', '{ // c\n}', plugin, prefix, { opencodeFile }), /opencode\.jsonc has comments/);
});

test('opencode: refuses another package under the same plugin name', () => {
  for (const entry of ['superpowers@1.2.3', 'superpowers', { package: 'superpowers@git+https://github.com/else/superpowers.git' }]) {
    assert.throws(() => render('opencode', JSON.stringify({ plugins: [entry] })), /another superpowers plugin/);
  }
});

test('opencode: one entry moves to the approved commit and keeps its place and options', () => {
  const repo = 'superpowers@git+https://github.com/obra/superpowers.git'; const spec = `${repo}#${'a'.repeat(40)}`;
  const plugins = (list) => JSON.parse(render('opencode', JSON.stringify({ plugins: list })).text).plugins;
  assert.deepEqual(plugins([repo, 'other']), [spec, 'other']);
  assert.deepEqual(plugins([spec, 'other', spec]), [spec, 'other']);
  // `opencode plugin add` appends the new commit next to the old one.
  assert.deepEqual(plugins([{ package: `${repo}#v7.1.0`, options: { a: 1 } }, 'other', spec]), [{ package: spec, options: { a: 1 } }, 'other']);
});

// Settings of the user's own that a NixKit block would clash with, or that cannot be read safely here.
const own = {
  grok: {
    'a table': '[skills]\nx = 1\n',
    'a spaced, quoted table': '[ "skills" ]\nx = 1\n',
    'a table with a comment': '[skills] # mine\nx = 1\n',
    'a subtable': '[skills.other]\nx = 1\n',
    'a dotted root key': 'skills.disabled = ["mine"]\n',
    'an inline root table': 'skills = { disabled = ["mine"] }\n',
    'an inline root table after a header inside a string': 'notes = """\n[example]\n"""\nskills = { disabled = [] }\n',
    'an escaped key': '["sk\\u0069lls"]\nx = 1\n',
    'a list that only looks complete': '[skills]\ndisabled = ["writing-skills,superpowers:writing-skills"]\n',
  },
  codex: {
    'an inline root table': 'skills = { config = [] }\n',
    'an inline root table after a header inside a string': "notes = '''\n[example]\n'''\nskills = { config = [] }\n",
    'a dotted root key': '"skills".config = []\n',
    'a table that may hold config': '[skills]\nconfig = []\n',
    'a config table': '[skills.config]\nx = 1\n',
    'a list of skill settings': '[[skills.config]]\nname = "superpowers:writing-skills"\nenabled = true\n',
    'an escaped key': '"sk\\u0069lls" = { x = 1 }\n',
  },
  hermes: {
    'a key': 'skills:\n  a: 1\n',
    'a quoted key': '"skills":\n  a: 1\n',
    'a spaced key': "'skills' : {}\n",
    'an escaped key': '"sk\\u0069lls":\n  a: 1\n',
    'an explicit key': '? skills\n: {}\n',
    'a tagged key': '!!str skills: {}\n',
    'an anchored key': '&a skills: {}\n',
    'a flow mapping': '{model: gpt-5}\n',
    'a flow mapping on the marker line': '--- {model: gpt-5}\n',
    'an indented root mapping': '  model: gpt-5\n',
    'a document end marker': 'model: gpt-5\n...\n',
    'a second document': 'a: 1\n---\nb: 2\n',
    'a directive': '%YAML 1.2\n---\na: 1\n',
    'a list': '- a\n',
    'text without a last newline': 'note: |+\n  Draft',
    'an alias key': 'skill_key: &key skills\n*key : {disabled: [mine]}\n',
    'a merged mapping': 'model: gpt-5\n<<: {skills: {disabled: [mine]}}\n',
    'plain text': 'text\n',
    'a line break only YAML sees': 'model: test\u0085skills: {disabled: [mine]}\n',
  },
};
for (const [agent, inputs] of Object.entries(own)) {
  for (const [label, current] of Object.entries(inputs)) {
    test(`${agent}: leaves ${label} alone and names what to add by hand`, () => {
      const names = agent === 'grok' ? ['writing-skills', 'superpowers:writing-skills'] : ['superpowers:writing-skills'];
      assert.deepEqual(render(agent, current), { file: cases[agent].file, text: current, manual: names });
      // With nothing turned off there is nothing to add.
      assert.deepEqual(render(agent, current, { ...plugin, disabled: [] }), { file: cases[agent].file, text: current });
    });
  }
}

test('a block written earlier is removed when the user adds their own skills settings', () => {
  const current = `[skills]\nx = 1\n\n${cases.grok.absent}`;
  assert.deepEqual(render('grok', current), {
    file: cases.grok.file, text: '[skills]\nx = 1\n\n', manual: ['writing-skills', 'superpowers:writing-skills'],
  });
});

test('a triple quote in a comment never makes NixKit refuse its own block', () => {
  for (const agent of ['codex', 'grok']) {
    for (const current of ['# Use """ for long text.\nmodel = "x"\n', 'model = "x" # or """\n']) {
      const whole = render(agent, current).text;
      assert.notEqual(whole, current);
      assert.equal(render(agent, whole).text, whole);
    }
  }
});

test('nothing turned off leaves every config as it is, apart from what loads the plugin', () => {
  const empty = { ...plugin, disabled: [] };
  for (const agent of ['claude-code', 'codex', 'hermes', 'grok']) {
    const { file, unrelated } = cases[agent];
    assert.deepEqual(render(agent, null, empty), { file, text: null });
    assert.deepEqual(render(agent, unrelated, empty), { file, text: unrelated });
    // A name that leaves the list is turned on again.
    assert.deepEqual(JSON.stringify(render(agent, render(agent, unrelated).text, empty).text).includes('writing-skills'), false);
  }
  assert.equal(render('grok', render('grok', cases.grok.unrelated).text, empty).text, cases.grok.unrelated);
  assert.deepEqual(JSON.parse(render('agy', null, empty).text), { entries: [{ path: 'vendor/superpowers/skills', exclude: [] }] });
  assert.deepEqual(JSON.parse(render('opencode', null, empty).text), { plugins: ['superpowers@git+https://github.com/obra/superpowers.git#' + 'a'.repeat(40)] });
});

test('a JSON config that already says the right thing keeps its own formatting', () => {
  const current = '{"permissions":{"deny":["Skill(superpowers:writing-skills)"]},\n\n"theme":"dark"}';
  assert.equal(render('claude-code', current).text, current);
});

test('agy: repairs the bare list that NixKit wrote before, which AGY rejects', () => {
  const current = JSON.stringify([{ path: 'mine' }, { path: 'vendor/superpowers/skills', exclude: [] }]);
  assert.deepEqual(JSON.parse(render('agy', current).text), {
    entries: [{ path: 'mine' }, { path: 'vendor/superpowers/skills', exclude: ['writing-skills'] }],
  });
});

test('hermes: adds its block after comments and a plain document marker', () => {
  const current = '# mine\n--- # start\nmodel: gpt-5\n';
  assert.equal(render('hermes', current).text, `${current}${cases.hermes.absent}`);
});
