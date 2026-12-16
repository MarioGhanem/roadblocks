#!/usr/bin/env node
// Keeps the map fresh. GitHub starts this file; for about 50 minutes it runs the collector every two minutes
// and publishes each result on the "data" branch (one commit, replaced every time, so the repository does not grow).
// Just before it stops it starts the next run, so the checks continue without waiting for GitHub's timetable.
// Nothing to install: Node 20+, git and the gh tool are already on GitHub's runners.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MINUTES = Number(process.env.RUN_MINUTES || 50);          // how long one run lasts
const EVERY = Number(process.env.CYCLE_SECONDS || 120) * 1000;  // time between two checks
const BRANCH = process.env.DATA_BRANCH || 'data';
const DATA = path.resolve(process.env.RB_DATA_DIR || path.join(process.env.RUNNER_TEMP || ROOT, 'rb-data'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const git = (args, opt = {}) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opt }).trim();
const quiet = (fn) => { try { return fn(); } catch (e) { return null; } };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** Is an older run of this same workflow still going? 'yes' → this one is not needed; 'no'; or 'unknown' when GitHub would not say. */
function olderRun() {
  const me = Number(process.env.GITHUB_RUN_ID || 0), wf = workflowFile();
  if (!me || !wf || !process.env.GH_TOKEN) return 'unknown';
  const out = quiet(() => execFileSync('gh', ['run', 'list', '--workflow', wf, '--status', 'in_progress', '--json', 'databaseId', '--limit', '20'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const list = out === null ? null : quiet(() => JSON.parse(out));
  if (!Array.isArray(list)) return 'unknown';
  return list.some(r => Number(r.databaseId) < me) ? 'yes' : 'no';
}
const workflowFile = () => path.basename(String(process.env.GITHUB_WORKFLOW_REF || '').split('@')[0]) || '';

/** Put roadblocks.json (and the diagnostics) on the data branch as a single commit that replaces the previous one. */
function publish() {
  const files = ['roadblocks.json', 'debug.json'].filter(f => existsSync(path.join(DATA, f)));
  if (!files.includes('roadblocks.json')) return false;
  const tree = git(['mktree'], { input: files.map(f => `100644 blob ${git(['hash-object', '-w', path.join(DATA, f)])}\t${f}\n`).join('') });
  const who = { GIT_AUTHOR_NAME: 'roadblocks-bot', GIT_AUTHOR_EMAIL: 'roadblocks-bot@users.noreply.github.com', GIT_COMMITTER_NAME: 'roadblocks-bot', GIT_COMMITTER_EMAIL: 'roadblocks-bot@users.noreply.github.com' };
  const commit = git(['commit-tree', tree, '-m', 'Roadblocks ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'], { env: { ...process.env, ...who } });
  for (let i = 0; i < 2; i++) { try { git(['push', '--force', '--quiet', 'origin', `${commit}:refs/heads/${BRANCH}`]); return true; } catch (e) { if (i) log('publish failed:', String(e.stderr || e.message).trim().split('\n').pop()); } }
  return false;
}

async function main() {
  // an older run is still at work (it hands over when it ends): wait briefly, then leave it to it
  let older = olderRun();
  for (let i = 0; i < 2 && older === 'yes'; i++) { await sleep(40e3); older = olderRun(); }
  if (older === 'yes') { log('Another run is already collecting. Nothing to do.'); return; }
  // if GitHub will not say whether another run is active, stay short and let the timetable do the restarting: never risk piling up runs
  const chain = older === 'no' && !process.env.RUN_ONCE;
  const minutes = chain ? MINUTES : Math.min(MINUTES, 13);

  mkdirSync(DATA, { recursive: true });
  // start from the last published result, so what is known carries over from run to run
  if (quiet(() => git(['fetch', '--quiet', '--depth=1', 'origin', BRANCH])) !== null) {
    const last = quiet(() => git(['show', 'FETCH_HEAD:roadblocks.json'], { maxBuffer: 64e6 }));
    if (last) writeFileSync(path.join(DATA, 'roadblocks.json'), last + '\n');
  }
  if (!existsSync(path.join(DATA, 'roadblocks.json')) && existsSync(path.join(ROOT, 'roadblocks.json'))) writeFileSync(path.join(DATA, 'roadblocks.json'), readFileSync(path.join(ROOT, 'roadblocks.json')));

  const end = Date.now() + minutes * 60e3;
  let cycles = 0, published = 0;
  while (Date.now() < end) {
    const started = Date.now();
    quiet(() => git(['pull', '--quiet', '--ff-only', 'origin', process.env.GITHUB_REF_NAME || 'main']));   // newly uploaded rules or sources take effect at once
    const r = spawnSync(process.execPath, [path.join(ROOT, 'collect.mjs')], { cwd: ROOT, env: { ...process.env, RB_DATA_DIR: DATA, FORCE_WRITE: '1' }, encoding: 'utf8', timeout: 100e3 });
    cycles++;
    const summary = String(r.stdout || '').split('\n').find(l => l.startsWith('sources ok')) || String(r.stderr || '').trim().split('\n').pop() || 'no output';
    if (cycles === 1 || r.status !== 0) console.log(String(r.stdout || '') + String(r.stderr || ''));
    const done = r.status === 0 && publish();
    if (done) published++;
    log(`check ${cycles}: ${summary}${done ? ' → published' : ' → NOT published'}`);
    if (process.env.RUN_ONCE) break;
    await sleep(Math.max(5e3, EVERY - (Date.now() - started)));
  }
  log(`${cycles} checks, ${published} published.`);
  if (!published) process.exitCode = 1;

  // hand over to the next run
  const wf = workflowFile();
  if (chain && wf) {
    const ok = quiet(() => execFileSync('gh', ['workflow', 'run', wf, '--ref', process.env.GITHUB_REF_NAME || 'main'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    log(ok !== null ? 'Next run started.' : 'Could not start the next run; the timetable will start it.');
  }
}
main().catch(e => { console.error(e); process.exit(1); });
