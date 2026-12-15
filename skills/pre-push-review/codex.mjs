import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { identity } from './provenance.mjs';
import { passing } from './verdict.mjs';

const reviewers = ['gpt-6.2-sol', 'gpt-6.3-astra'];
const allowedTools = ['exec', 'wait'];
const disabledFeatures = ['apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2', 'memories', 'browser_use', 'computer_use',
  'image_generation', 'in_app_browser'];
const unavailable = /usage limit|rate limit|not logged in|log in again|sign in again/i;

export function codexModel(builders) {
  const built = builders.map(identity);
  return reviewers.find(model => !built.includes(model));
}

// Accept a review only from the session file Codex wrote, never from what the process printed.
export function codexAssessment(rows, { builders, model, thread, prompt }) {
  const need = (condition, problem) => {
    if (!condition) throw new Error('Codex review evidence: ' + problem);
  };
  const payloads = type => rows.filter(row => row.type === type).map(row => row.payload ?? {});
  const text = item => item.content.map(part => part.text ?? '').join('');
  const [meta] = payloads('session_meta');
  need(meta?.id === thread && meta.model_provider === 'openai', 'wrong session or provider');
  const turns = payloads('turn_context');
  need(turns.length === 1 && turns[0].model === model && builders.length && !builders.map(identity).includes(identity(model)),
    'conflicting or ineligible reviewer model');
  need(turns[0].sandbox_policy?.type === 'read-only' && turns[0].approval_policy === 'never', 'the review was not read-only');
  const events = payloads('event_msg');
  need(!events.some(event => /rerout/i.test(event.type)), 'the model was rerouted');
  const items = payloads('response_item');
  const messages = items.filter(item => item.type === 'message');
  need(messages.some(item => item.role === 'user' && text(item) === prompt), 'the reviewer did not receive the exact prompt');
  need(!items.some(item => /_call$/.test(item.type) && !allowedTools.includes(item.name)), 'the reviewer used an ineligible tool');
  const finals = messages.filter(item => item.role === 'assistant' && item.phase === 'final_answer').map(text);
  const completed = events.filter(event => event.type === 'task_complete');
  need(finals.length === 1 && completed.length === 1 && completed[0].last_agent_message === finals[0],
    'missing or conflicting final report');
  passing(finals[0]);
  return { model: identity(model), report: finals[0] };
}

// Codex may replace the linked login file when it renews the login. Keep the renewal, or the user is signed out.
function keepRenewedLogin(link, auth) {
  if (!lstatSync(link, { throwIfNoEntry: false })?.isFile()) return;
  const target = realpathSync(auth);
  const temp = target + '.' + randomUUID();
  writeFileSync(temp, readFileSync(link), { flag: 'wx', mode: 0o600 });
  renameSync(temp, target);
}

// Returns undefined when Codex is unavailable, so the caller can try another reviewer. A normal Codex home
// gives the reviewer the user's connected apps, skills and instructions, which an untrusted patch must not
// reach. The temporary home holds only a link to the login, and the session file that proves the review.
export function reviewWithCodex(builders, options) {
  const model = codexModel(builders);
  const auth = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json');
  if (!model || !existsSync(auth)) return;
  const temp = mkdtempSync(join(tmpdir(), 'nixkit-codex-'));
  try {
    const home = join(temp, 'home');
    const codexHome = join(temp, 'codex');
    const link = join(codexHome, 'auth.json');
    for (const dir of [home, codexHome]) mkdirSync(dir, { mode: 0o700 });
    symlinkSync(realpathSync(auth), link);
    const args = ['exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      '--sandbox', 'read-only', '--model', model,
      ...['approval_policy="never"', 'project_doc_max_bytes=0', 'web_search="disabled"', 'model_reasoning_effort="high"'].flatMap(value => ['-c', value]),
      ...disabledFeatures.flatMap(feature => ['--disable', feature]), '-'];
    let run;
    try {
      run = spawnSync('codex', args, { ...options, env: { ...options.env, HOME: home, CODEX_HOME: codexHome } });
    } finally {
      keepRenewedLogin(link, auth);
    }
    if (run.error?.code === 'ENOENT') return;
    const events = (run.stdout || '').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    const last = events.at(-1);
    const started = events.some(event => /^item\./.test(event.type) && event.item?.type !== 'error');
    const reason = last?.type === 'turn.failed' ? last.error?.message : undefined;
    if (!started && unavailable.test(reason ?? '')) return;
    if (run.status !== 0 || last?.type !== 'turn.completed')
      throw new Error('Codex review failed to complete: ' + (reason ?? run.error?.code ?? 'exit ' + run.status));
    const thread = events.find(event => event.type === 'thread.started')?.thread_id;
    const sessions = join(codexHome, 'sessions');
    const files = existsSync(sessions) ? readdirSync(sessions, { recursive: true }).filter(file => file.endsWith('.jsonl')) : [];
    if (!thread || files.length !== 1 || !files[0].endsWith('-' + thread + '.jsonl'))
      throw new Error('Codex review evidence: expected exactly one session file');
    const rows = readFileSync(join(sessions, files[0]), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    return codexAssessment(rows, { builders, model, thread, prompt: options.input });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
