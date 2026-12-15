import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { identity } from './provenance.mjs';
import { passing } from './verdict.mjs';

const reviewers = ['gpt-6.2-sol', 'gpt-6.3-astra'];
const allowedTools = ['exec', 'wait'];
const disabledFeatures = ['apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2', 'memories', 'browser_use', 'computer_use',
  'image_generation', 'in_app_browser'];
// The reviewer's commands can read the folder it starts in and the system's basic files, nothing else: not the
// login, not the home folder. Passing `--sandbox` would switch this profile off.
const profile = 'nixkit-review';
const settings = login => ['approval_policy="never"', 'project_doc_max_bytes=0', 'web_search="disabled"', 'model_reasoning_effort="high"',
  `default_permissions="${profile}"`, `permissions.${profile}.filesystem={":minimal"="read",":workspace_roots"={"."="read"},${JSON.stringify(login)}="deny"}`];
const rerouted = /rerout/i;
const unavailable = /usage limit|rate limit|not logged in|log in again|sign in again/i;

export function codexModel(builders) {
  const built = builders.map(identity);
  return reviewers.find(model => !built.includes(model));
}

// Accept a review only when the session file Codex wrote shows one complete, read-only turn by the expected
// model on the exact prompt, and `printed`, the last reply on stdout, agrees with it.
export function codexAssessment(rows, { builders, model, thread, prompt, printed, login }) {
  const need = (condition, problem) => {
    if (!condition) throw new Error('Codex review evidence: ' + problem);
  };
  const positions = test => rows.flatMap((row, i) => test(row, row.payload ?? {}) ? [i] : []);
  const events = type => positions((row, data) => row.type === 'event_msg' && data.type === type);
  const says = (role, matches) => positions((row, data) => row.type === 'response_item' && data.type === 'message'
    && data.role === role && matches(data));
  const text = item => item.content.map(part => part.text ?? '').join('');
  const meta = rows.find(row => row.type === 'session_meta')?.payload;
  need(meta?.id === thread && meta.model_provider === 'openai', 'wrong session or provider');

  const order = [events('task_started'), positions(row => row.type === 'turn_context'), says('user', item => text(item) === prompt),
    says('assistant', item => item.phase === 'final_answer'), events('task_complete')];
  need(order.every(found => found.length === 1) && order.flat().every((at, i, all) => !i || all[i - 1] < at)
    && !events('turn_aborted').length, 'expected one complete turn that answers the exact prompt');
  const [started, context, , answer, completed] = order.flat().map(at => rows[at].payload);
  need(context.turn_id && context.turn_id === started.turn_id && context.turn_id === completed.turn_id, 'records from different turns');
  need(context.model === model && builders.length && !builders.map(identity).includes(identity(model)), 'conflicting or ineligible reviewer model');
  need(!positions((row, data) => rerouted.test(data.type)).length, 'the model was rerouted');

  const { network, file_system: files } = context.permission_profile ?? {};
  need(context.approval_policy === 'never' && context.sandbox_policy?.type === 'read-only'
    && context.active_permission_profile?.id === profile && network === 'restricted'
    && files?.type === 'restricted' && files.entries.every(entry => ['read', 'deny'].includes(entry.access))
    && files.entries.some(entry => entry.access === 'deny' && entry.path?.path === login), 'the review was not confined to reading the snapshot');
  need(!positions((row, data) => row.type === 'response_item' && /_call$/.test(data.type) && !allowedTools.includes(data.name)).length,
    'the reviewer used an ineligible tool');
  const report = text(answer);
  need(completed.last_agent_message === report && printed === report, 'conflicting final reports');
  passing(report);
  return { model: identity(model), report };
}

// Returns undefined when Codex is unavailable, so the caller can try another reviewer. A normal Codex home
// gives the reviewer the user's connected apps, skills and instructions, which an untrusted patch must not
// reach. The temporary home holds only a link to the login, which Codex itself renews safely through the link,
// and the session file that proves the review.
export function reviewWithCodex(builders, options) {
  const model = codexModel(builders);
  const auth = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json');
  if (!model || !existsSync(auth)) return;
  const temp = mkdtempSync(join(tmpdir(), 'nixkit-codex-'));
  try {
    const home = join(temp, 'home');
    const codexHome = join(temp, 'codex');
    for (const dir of [home, codexHome]) mkdirSync(dir, { mode: 0o700 });
    const login = realpathSync(auth);
    symlinkSync(login, join(codexHome, 'auth.json'));
    const args = ['exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--model', model,
      ...settings(login).flatMap(value => ['-c', value]), ...disabledFeatures.flatMap(feature => ['--disable', feature]), '-'];
    const run = spawnSync('codex', args, { ...options, env: { ...options.env, HOME: home, CODEX_HOME: codexHome } });
    if (run.error?.code === 'ENOENT') return;
    const events = (run.stdout || '').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    const sessions = join(codexHome, 'sessions');
    const files = existsSync(sessions) ? readdirSync(sessions, { recursive: true }).filter(file => file.endsWith('.jsonl')) : [];
    const rows = files.flatMap(file => readFileSync(join(sessions, file), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)));
    // Codex prints a reroute but does not save it in the session file.
    if (events.some(event => event.item?.type === 'error' && rerouted.test(event.item.message)))
      throw new Error('Codex review evidence: the model was rerouted');
    // Codex does not print everything it saves, so either source can show that the review had started.
    const started = events.some(event => /^item\./.test(event.type) && event.item?.type !== 'error')
      || rows.some(({ type, payload }) => type === 'response_item' && (payload.role === 'assistant' || /^reasoning$|_call$/.test(payload.type)));
    const last = events.at(-1);
    const reason = last?.type === 'turn.failed' ? last.error?.message : undefined;
    if (!started && unavailable.test(reason ?? '')) return;
    if (run.status !== 0 || last?.type !== 'turn.completed')
      throw new Error('Codex review failed to complete: ' + (reason ?? run.error?.code ?? 'exit ' + run.status));
    const thread = events.find(event => event.type === 'thread.started')?.thread_id;
    if (!thread || files.length !== 1 || !files[0].endsWith('-' + thread + '.jsonl'))
      throw new Error('Codex review evidence: expected exactly one session file');
    const printed = events.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message').at(-1)?.item.text;
    return codexAssessment(rows, { builders, model, thread, prompt: options.input, printed, login });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
