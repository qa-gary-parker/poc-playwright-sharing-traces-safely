// Records the walkthrough from results/ on stage.html, timed to the narration.
import { test, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(here, 'out');
const SPEED = process.env.SPEED ?? '1.15';
const VOICE = process.env.VOICE ?? '';
// Narration clips: NARRATE renders one line (`NARRATE [-v VOICE] -s SPEED -o out.wav "line"`), NARRATE_CHECK checks them all.
// The hash of NARRATE_KEY_FILE joins the clip cache key, so a change to that file renders every line again.
const NARRATE = process.env.NARRATE ?? '';
const NARRATE_CHECK = process.env.NARRATE_CHECK ?? '';
const keyFile = process.env.NARRATE_KEY_FILE ?? '';
const VOICE_KEY = VOICE && keyFile && fs.existsSync(keyFile) ? `${VOICE}:${crypto.createHash('sha1').update(fs.readFileSync(keyFile)).digest('hex').slice(0, 8)}` : VOICE;
// HQ=1: 2x-DPR CDP screencast instead of recordVideo, voice chain, -14 LUFS, variable pauses, room tone
const HQ = !!process.env.HQ;
const GAP = 550;
const GAP_IN = 380; // HQ: pause within a chapter
const GAP_OUT = 1000; // HQ: pause before a new chapter
// A step whose actions outlast its narration still shows its final state this long before the next step
const HOLD = 1200;
// FAST=1: no narration, one screenshot per step in out/frames, no video
const FAST = !!process.env.FAST;
// PLAN=1: render the narration, write the predicted out/narration.tsv and out/chapters.txt, no recording
const PLAN = !!process.env.PLAN;

const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf8');
const json = (...p: string[]) => JSON.parse(read('results', ...p));
type Secret = 'DEMO_PASSWORD' | 'DEMO_SESSION' | 'DEMO_API_TOKEN' | 'DEMO_API_KEY';
type Where = { file: string; entry: string; secret: Secret; count: number };
type Run = { byType: Record<string, Record<string, number>>; where: Where[] };
type Mode = 'raw' | 'patterns' | 'no-propagate' | 'env';
type Variant = 'default' | 'no-snapshots';
const COUNTS: Record<Variant, Record<Mode, Run>> = { default: json('default', 'counts.json'), 'no-snapshots': json('no-snapshots', 'counts.json') };
type Open = { trace: string; raw: { actions: number; requests: number }; scrubbed: { actions: number; requests: number } };
const OPEN: Record<Variant, Record<string, Open[]>> = { default: json('default', 'trace-open.json'), 'no-snapshots': json('no-snapshots', 'trace-open.json') };
const SCRUB_TXT = (v: Variant, m: string) => read('results', v, `tracescrub-${m}.txt`);
const SCRUB = (v: Variant, m: string) => json(v, `tracescrub-${m}.json`) as { summary: { findings: number; media: number }; findings: { file: string; location: string; rule: string }[] };
const ENV = json('env.json');
const CONFIG = read('playwright.config.ts');
const SETUP = read('tests', 'auth.setup.ts');
const WORKFLOW = read('.github', 'workflows', 'playwright.yml');
const SECRETS_FILE = read('demo-secrets.mjs');
// The job log without its step-name column and timestamps
const CI = read('results', 'ci', 'main.txt').split('\n').map((l) => l.split('\t').slice(1).join('\t').replace(/^﻿?\S+Z ?/, ''));
const ciLine = (re: RegExp) => CI.find((l) => re.test(l))!;

const S_ALL: Secret[] = ['DEMO_PASSWORD', 'DEMO_SESSION', 'DEMO_API_TOKEN', 'DEMO_API_KEY'];
const NAME: Record<Secret, string> = { DEMO_PASSWORD: 'password', DEMO_SESSION: 'cookie', DEMO_API_TOKEN: 'token', DEMO_API_KEY: 'API key' };
const TYPES: [string, string][] = [['trace', '4 trace.zip files'], ['htmlReport', 'HTML report'], ['har', 'HAR file'], ['storageState', 'storageState file']];
const SETUP_TRACE = 'test-results/auth.setup.ts-sign-in-setup/trace.zip';
const traceZips = (r: Run) => r.where.filter((w) => w.file.startsWith('test-results/') && w.file.endsWith('trace.zip'));
const n = (ws: Where[], f: (w: Where) => boolean) => ws.filter(f).reduce((a, w) => a + w.count, 0);
const raw = COUNTS.default.raw;
const traces = traceZips(raw);
const setup = traces.filter((w) => w.file === SETUP_TRACE);
const pw = (ws: Where[]) => ws.filter((w) => w.secret === 'DEMO_PASSWORD');
const isAction = (w: Where) => /^\d+-trace\.trace$/.test(w.entry);
const isNetwork = (w: Where) => /^\d+-trace\.network$/.test(w.entry);
const isResource = (w: Where) => w.entry.startsWith('resources/');
const nsRaw = COUNTS['no-snapshots'].raw;
const nsTraces = traceZips(nsRaw);
const np = COUNTS.default['no-propagate'];
const traceFiles = [...new Set(OPEN.default.patterns.map((t) => t.trace))];
const short = (t: string) => t.replace('test-results/', '').replace('/trace.zip', '').replace(/-chromium$/, '');
const allZero = (r: Run, ts = TYPES.map(([t]) => t)) => ts.every((t) => S_ALL.every((s) => (r.byType[t]?.[s] ?? 0) === 0));
// tracescrub's report for one file, without the work/ prefix
const block = (txt: string, file: string) => {
  const lines = txt.split('\n');
  const i = lines.findIndex((l) => l.endsWith('/' + file));
  const end = lines.findIndex((l, j) => j > i && l === '');
  return [file, ...lines.slice(i + 1, end).map((l) => l.trim().replace(/ \(\d+ chars\)$/, '').replace(/(\$\.snapshot\.html)(\[\d+\])+/, '$1[…]').replace(/^(resources\/\w{8})\w+/, '$1…'))].join('\n');
};
// Highlights every line of a pane's text that contains the needle
const markAll = async (S: Stage, id: string, text: string, needle: string | RegExp) => {
  for (const [i, l] of text.split('\n').entries()) if (typeof needle === 'string' ? l.includes(needle) : needle.test(l)) await S('markn', id, i);
};
const SETUP_BLOCK = block(SCRUB_TXT('default', 'patterns'), SETUP_TRACE);
const NS_SETUP_BLOCK = block(SCRUB_TXT('no-snapshots', 'patterns'), SETUP_TRACE);
const AUTH_BLOCK = block(SCRUB_TXT('default', 'patterns'), 'playwright/.auth/user.json');
const MEDIA_NOTE = SCRUB_TXT('default', 'patterns').split('\n').find((l) => l.startsWith('Note:'))!;
const harCookie = SCRUB('default', 'patterns').findings.filter((f) => f.file.endsWith('.har') && f.rule === 'cookie');
const harRequests = new Set(harCookie.map((f) => /entries\[(\d+)\]/.exec(f.location)![1])).size;
const table = (rows: [string, Record<string, number>][]) =>
  [`${''.padEnd(30)}${S_ALL.map((s) => NAME[s].padStart(10)).join('')}`, '', ...rows.map(([l, r]) => `${l.padEnd(30)}${S_ALL.map((s) => String(r[s] ?? 0).padStart(10)).join('')}`)].join('\n');
const CI_SCRUBBED = Number(/Scrubbed (\d+) secret/.exec(ciLine(/^Scrubbed \d+ secret/))![1]);
const CI_MEDIA = Number(/(\d+) image\/media/.exec(CI.filter((l) => /image\/media/.test(l))[1])![1]);
const FRAME = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(root, 'results', 'default', 'scrubbed-frame.jpeg')).toString('base64');
// The API key in scrubbed-frame.jpeg (800x450), in % of the image
const KEY_BOX = [36.5, 36.4, 18.9, 6];

// Every number the narration says, checked against the data before recording
const SPOKEN: [string, number, number][] = [
  ['password copies in the 4 traces', raw.byType.trace.DEMO_PASSWORD, 7],
  ['password copies in the setup trace', n(pw(setup), () => true), 7],
  ['password copies in the other 3 traces', n(pw(traces), (w) => w.file !== SETUP_TRACE), 0],
  ['cookie copies in the 4 traces', raw.byType.trace.DEMO_SESSION, 27],
  ['API key copies in the 4 traces', raw.byType.trace.DEMO_API_KEY, 8],
  ['secrets', S_ALL.length, 4],
  ['tests', (read('results', 'default', 'test.txt').match(/✓/g) ?? []).length, 4],
  ['account tests', (read('tests', 'account.spec.ts').match(/^test\(/gm) ?? []).length, 3],
  ['traces', traceFiles.length, 4],
  ['password in the action log of the setup trace', n(pw(setup), isAction), 4],
  ['password-input findings in the setup trace (DOM snapshots)', SETUP_BLOCK.split('\n').filter((l) => l.includes('password-input')).length, 2],
  ['password in test.trace', n(pw(setup), (w) => w.entry === 'test.trace'), 2],
  ['Fill steps that hold it in test.trace', new Set(SETUP_BLOCK.split('\n').filter((l) => l.startsWith('test.trace')).map((l) => /line (\d+)/.exec(l)![1])).size, 1],
  ['password in resources/', n(pw(setup), isResource), 1],
  ['cookie in the network logs', n(traces, (w) => w.secret === 'DEMO_SESSION' && isNetwork(w)), 26],
  ['cookie in the setup network log', n(setup, (w) => w.secret === 'DEMO_SESSION' && isNetwork(w)), 8],
  ['traces with the API key once in a DOM snapshot and once in a response', traceFiles.filter((f) => n(traces, (w) => w.file === f && w.secret === 'DEMO_API_KEY' && isAction(w)) === 1 && n(traces, (w) => w.file === f && w.secret === 'DEMO_API_KEY' && isResource(w)) === 1).length, 4],
  ['cookie in the action logs, setup trace only', n(setup, (w) => w.secret === 'DEMO_SESSION' && isAction(w)) * Number(n(traces, (w) => w.secret === 'DEMO_SESSION' && isAction(w) && w.file !== SETUP_TRACE) === 0), 1],
  ['token in the action logs, setup trace only', n(setup, (w) => w.secret === 'DEMO_API_TOKEN' && isAction(w)) * Number(n(traces, (w) => w.secret === 'DEMO_API_TOKEN' && isAction(w) && w.file !== SETUP_TRACE) === 0), 1],
  ['traces with the token in the network log', new Set(traces.filter((w) => w.secret === 'DEMO_API_TOKEN' && isNetwork(w)).map((w) => w.file)).size, 4],
  ['API key in DOM snapshots', n(traces, (w) => w.secret === 'DEMO_API_KEY' && isAction(w)), 4],
  ['API key in response bodies', n(traces, (w) => w.secret === 'DEMO_API_KEY' && isResource(w)), 4],
  ['password copies in the report', raw.byType.htmlReport.DEMO_PASSWORD, 8],
  ['password in the report index.html', n(pw(raw.where), (w) => w.file === 'playwright-report/index.html' && w.entry.startsWith('index.html')), 1],
  ['HAR cookie copies', raw.byType.har.DEMO_SESSION, 6],
  ['HAR requests', harRequests, 3],
  ['HAR token', raw.byType.har.DEMO_API_TOKEN, 1],
  ['HAR API key', raw.byType.har.DEMO_API_KEY, 1],
  ['storageState cookie', raw.byType.storageState.DEMO_SESSION, 1],
  ['storageState token', raw.byType.storageState.DEMO_API_TOKEN, 1],
  ['setup trace actions', OPEN.default.patterns.find((t) => t.trace === SETUP_TRACE)!.raw.actions, 19],
  ['setup trace requests', OPEN.default.patterns.find((t) => t.trace === SETUP_TRACE)!.raw.requests, 6],
  ['no-snapshots: password in traces', nsRaw.byType.trace.DEMO_PASSWORD, 4],
  ['no-snapshots: cookie in traces', nsRaw.byType.trace.DEMO_SESSION, 1],
  ['no-snapshots: token in traces', nsRaw.byType.trace.DEMO_API_TOKEN, 1],
  ['no-snapshots: API key in traces', nsRaw.byType.trace.DEMO_API_KEY, 0],
  ['no-snapshots: traces with 0 requests', OPEN['no-snapshots'].patterns.filter((t) => t.raw.requests === 0).length, 4],
  ['no-snapshots: password in the action log', n(pw(nsTraces), isAction), 2],
  ['no-snapshots: password in test.trace', n(pw(nsTraces), (w) => w.entry === 'test.trace'), 2],
  ['no-snapshots: cookie and token, setup action log only', n(nsTraces, (w) => w.file === SETUP_TRACE && isAction(w) && (w.secret === 'DEMO_SESSION' || w.secret === 'DEMO_API_TOKEN')), 2],
  ['no options: text copies left, every artifact', Number(allZero(COUNTS.default.patterns)), 1],
  ['artifact types', TYPES.length, 4],
  ['no-propagate: password left in traces', np.byType.trace.DEMO_PASSWORD, 1],
  ['no-propagate: API key left in traces', np.byType.trace.DEMO_API_KEY, 4],
  ['no-propagate: password left in the report', np.byType.htmlReport.DEMO_PASSWORD, 1],
  ['no-propagate: API key left in the report', np.byType.htmlReport.DEMO_API_KEY, 4],
  ['--env: text copies left', Number(allZero(COUNTS.default.env)), 1],
  ['--env names', /--env (\S+)/.exec(WORKFLOW)![1].split(',').length, 4],
  ['scrubbed traces that open with the same action count', OPEN.default.patterns.filter((t) => t.scrubbed.actions === t.raw.actions).length, 4],
  ['CI: findings scrubbed', CI_SCRUBBED, 49],
  ['CI: media not scanned', CI_MEDIA, 15],
];
for (const [what, got, said] of SPOKEN) if (got !== said) throw new Error(`narration says ${said} for ${what}, data has ${got}`);
const checks: [string, boolean][] = [
  ['Playwright 1.65.1, tracescrub 0.1.1', ENV.playwright === '1.65.1' && ENV.tracescrub === '0.1.1'],
  ['every trace has a network log by default', OPEN.default.patterns.every((t) => t.raw.requests > 0)],
  ['the default trace is on', /: 'on';/.test(CONFIG)],
  ['the reporter is html', CONFIG.includes("['html'")],
  ['the setup test types the password and saves storageState', SETUP.includes("getByLabel('Password').fill(") && SETUP.includes('storageState({ path:')],
  ['the Fill step title and value', SETUP_BLOCK.includes('test.trace line') && /test\.trace line \d+ \$\.title/.test(SETUP_BLOCK) && /test\.trace line \d+ \$\.params\.value/.test(SETUP_BLOCK)],
  ['the action log has the fill log line', /\d-trace\.trace line \d+ \$\.message/.test(SETUP_BLOCK)],
  ['the storageState() result is in the setup action log', SETUP_BLOCK.includes('$.result.cookies[0].value') && NS_SETUP_BLOCK.includes('$.result.cookies[0].value')],
  ['the scrub with --no-propagate leaves only the action logs', np.where.every((w) => isAction(w))],
  ['the workflow scrubs, checks, then uploads, never .auth', WORKFLOW.indexOf('tracescrub scrub') < WORKFLOW.indexOf('tracescrub check') && WORKFLOW.indexOf('tracescrub check') < WORKFLOW.indexOf('upload-artifact') && !WORKFLOW.includes('.auth') && WORKFLOW.includes('!cancelled()')],
  ['CI: check found nothing, the upload ran', CI.some((l) => /^No secrets found/.test(l)) && CI.some((l) => /successfully uploaded/.test(l))],
  ['tracescrub says images are not scanned', /image\/media entries were not scanned/.test(MEDIA_NOTE)],
];
for (const [what, ok] of checks) if (!ok) throw new Error(`narration says: ${what}`);

function speech(text: string) {
  if (FAST) return { wav: '', seconds: 0.3 };
  const dir = path.join(outDir, 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, crypto.createHash('sha1').update(VOICE_KEY + SPEED + text).digest('hex').slice(0, 12) + '.wav');
  if (!fs.existsSync(wav)) {
    if (!NARRATE) throw new Error(`no clip for "${text}" and no NARRATE command`);
    execFileSync(NARRATE, [...(VOICE ? ['-v', VOICE] : []), '-s', SPEED, '-o', wav, text]);
  }
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }));
  return { wav, seconds };
}

type Stage = (fn: string, ...args: unknown[]) => Promise<void>;
type Step = { ch?: string; cap: string; say: string; act?: (S: Stage, page: Page) => Promise<unknown> };

const rowsFor = (r: Run): [string, Record<string, number>][] => TYPES.map(([t, l]) => [l, r.byType[t]]);
const showTable = async (S: Stage, id: string, title: string, rows: [string, Record<string, number>][], color = 'fail') => {
  await S('clear');
  await S('term', id, title, color, 'big');
  await S('code', id, table(rows));
};
const showSetupBlock = async (S: Stage) => {
  await S('clear');
  await S('term', 'z', 'npx tracescrub check · the sign-in test\'s trace.zip', 'fail', 'fit');
  await S('code', 'z', SETUP_BLOCK);
};
const WF_SHOWN = WORKFLOW.slice(WORKFLOW.indexOf('      - run: npx playwright test')).replace(/^ {6}/gm, '').trimEnd();
const LABEL: Record<string, string> = {
  'auth.setup.ts-sign-in-setup': 'sign-in',
  'account-shows-the-plan': 'plan',
  'account-shows-the-API-key': 'API key',
  'account-loads-the-account-page-with-a-HAR-recording': 'HAR',
};
const openRows = (v: Variant) => OPEN[v].patterns.map((t) => `${short(t.trace).padEnd(54)}${String(t.raw.actions).padStart(4)} actions${String(t.raw.requests).padStart(4)} requests`).join('\n');

const steps: Step[] = [
  {
    ch: 'The problem',
    cap: 'One sign-in test · 7 copies of the password in its trace',
    say: 'A Playwright trace is a copy of every secret your test touched. In this suite, one sign in test left the password in its trace seven times.',
    act: (S) => S('card', '<h1><span class="r">7</span> copies of the password</h1><h2>in the trace of one sign-in test</h2><h2 id="h2"></h2>'),
  },
  {
    cap: '4 traces: the session cookie 27 times · the HTML report: all of it again',
    say: 'The session cookie was in the traces twenty-seven times. And the H T M L report carried all of it again.',
    act: (S) => S('append', '#h2', '<span class="m">the session cookie:</span> <span class="r">27</span> <span class="m">· the HTML report: all of it again</span>'),
  },
  {
    cap: 'tracescrub: every text copy removed · every trace still opens',
    say: 'I scrubbed them with trace scrub, a tool I maintain. It removed every text copy, and every trace still opened.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>After <span class="g">tracescrub scrub</span></h1><div class="cols" id="cols"><div class="col"><b class="g">0 text copies</b><span>of all 4 secrets · the traces still open</span></div></div>');
    },
  },
  {
    cap: 'The screenshots are not scanned · a scrubbed frame still shows the API key',
    say: 'But it did not touch the screenshots. A frame from a trace after the scrub still shows the API key.',
    act: async (S) => {
      await S('clear');
      await S('shot', FRAME, 'results/default/scrubbed-frame.jpeg · after the scrub', 'wide full');
      await S('ring', KEY_BOX, 'fail');
    },
  },
  {
    cap: 'In this video',
    say: 'In this video: what each artifact holds, and how to open a trace. Then two ways to share one safely, record less, or scrub. Then the gap, a GitHub Actions job that scrubs before it uploads, and what I would do.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>In this video</h1><ul><li><b>1</b>what a trace, a report, a HAR and storageState hold</li><li><b>2</b>how to open a trace</li><li><b>3</b>record less, or scrub with tracescrub</li><li><b>4</b>the gap: screenshots</li><li><b>5</b>a GitHub Actions job, and what I would do</li></ul>');
    },
  },

  {
    ch: 'The suite',
    cap: 'A sign-in page and an account page · Playwright starts the server',
    say: 'Here is the setup. A sign in page, and an account page, served by a small Node server that Playwright starts with web server.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'playwright.config.ts', 'blue', 'dense');
      await S('code', 'c', CONFIG.slice(CONFIG.indexOf('export default')));
      await S('mark', 'c', 'webServer');
      await S('mark', 'c', "command: 'node app/server.mjs'");
    },
  },
  {
    cap: '4 fake secrets: a password, a session cookie, a bearer token, an API key',
    say: 'The app has four fake secrets. The password typed into the form. A session cookie. A bearer token, in the login response, local storage, and the authorization header. And an API key that the account page shows.',
    act: async (S) => {
      await S('clear');
      await S('term', 'k', 'demo-secrets.mjs · fake values', 'warn', 'big');
      await S('code', 'k', SECRETS_FILE.trim());
      for (const s of S_ALL) await S('mark', 'k', s);
    },
  },
  {
    cap: '1 setup test signs in and saves storageState · 3 account tests reuse it',
    say: 'Four tests. A setup test types the password, signs in, and saves the storage state to a file. Three account tests load that file, and start signed in. One of them also records a H A R file.',
    act: async (S) => {
      await S('clear');
      await S('term', 's', 'tests/auth.setup.ts', 'blue', 'big');
      await S('code', 's', SETUP.trim());
      await S('mark', 's', "getByLabel('Password')");
      await S('mark', 's', 'storageState({ path:');
    },
  },
  {
    cap: `trace: 'on' · HTML reporter · Playwright ${ENV.playwright} · Chromium`,
    say: 'Every test records a trace, with trace set to on, and the run writes the H T M L report. This is Playwright one sixty-five point one, on Chromium.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'playwright.config.ts', 'blue', 'dense');
      await S('code', 'c', CONFIG.slice(CONFIG.indexOf('const trace')));
      await S('mark', 'c', ": 'on';");
      await S('mark', 'c', "['html'");
      await S('mark', 'c', "browserName: 'chromium'");
    },
  },
  {
    cap: 'The counter: unzip and a string search, plain and base64 · not tracescrub',
    say: 'To count the secrets, a small script unzips every artifact, and searches for each value, as plain text and as base sixty-four. It does not use trace scrub, so the counts before and after the scrub come from the same independent check.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>scripts/count.mjs</h1><ul><li><b>1</b>unzip every trace and the report<span>unzip -Z1, unzip -p</span></li><li><b>2</b>search for each secret<span>plain text and base64</span></li><li><b>3</b>no tracescrub<span>the same check before and after the scrub</span></li></ul>');
    },
  },

  {
    ch: 'What a trace holds',
    cap: 'Copies of each secret, from results/default/counts.json',
    say: 'Here is what the four traces held. The password, seven times. The session cookie, twenty-seven. The API key, eight. And the bearer token, in every trace.',
    act: async (S) => {
      await S('clear');
      await S('chart', 'Copies in the 4 trace.zip files', "trace: 'on' · every copy, plain or base64");
      for (const s of S_ALL) await S('bar', NAME[s], raw.byType.trace[s], 30, 'fail', 'copies');
    },
  },
  {
    cap: 'All 7 password copies: the trace of the sign-in test',
    say: 'One Playwright test signs in. Its trace held the password seven times. A trace is a zip. Here are the files inside it that held the password.',
    act: async (S) => {
      await S('clear');
      await S('term', 'e', `${SETUP_TRACE} · password copies per zip entry`, 'fail', 'big');
      await S('code', 'e', pw(setup).map((w) => `${w.entry.replace(/^(resources\/\w{8})\w+/, '$1…')}`.padEnd(32) + `${w.count}`).join('\n') + `\n\ntotal${' '.repeat(27)}${n(pw(setup), () => true)}`);
    },
  },
  {
    cap: 'The action log: the fill parameters, the fill log line, 2 DOM snapshots',
    say: 'The action log holds four. The fill parameters, the fill log line, and the input value, in two DOM snapshots.',
    act: async (S) => {
      await showSetupBlock(S);
      await markAll(S, 'z', SETUP_BLOCK, /^1-trace\.trace .*password-(fill|input)/);
    },
  },
  {
    cap: 'test.trace, the steps: 1 Fill step · its title and its value',
    say: 'The test steps file holds two more. One fill step. Its title is fill, then the password in quotes. And its value is the password again.',
    act: async (S) => {
      await markAll(S, 'z', SETUP_BLOCK, /^test\.trace /);
    },
  },
  {
    cap: 'resources/: the login request body · 4 + 2 + 1 = 7',
    say: 'The last copy is the login request body, in the resources folder. Four, two, and one. That makes seven.',
    act: (S) => markAll(S, 'z', SETUP_BLOCK, '$.password'),
  },
  {
    cap: 'The cookie: 8 in this network log · 26 across the 4 traces',
    say: 'The session cookie is in the network log, in the cookies and headers of each request and response. Eight here, and twenty-six across the four traces.',
    act: (S) => markAll(S, 'z', SETUP_BLOCK, /^1-trace\.network .*cookie/),
  },
  {
    cap: "The storageState() result: the cookie and the token, in the sign-in trace",
    say: 'The last cookie copy is in the sign in trace, with a token copy. The test calls storage state to save the session, and the trace logs what that call returned.',
    act: async (S) => {
      await markAll(S, 'z', SETUP_BLOCK, '$.result.');
    },
  },
  {
    cap: 'The API key: 1 DOM snapshot + 1 /api/me response per trace · 8',
    say: 'The API key is here twice. In the page text of a DOM snapshot, and in the account A P I response. Every trace has both. That is eight.',
    act: async (S) => {
      await markAll(S, 'z', SETUP_BLOCK, /sensitive-key {2}pk_|\$\.apiKey/);
    },
  },
  {
    cap: 'screencast/: screenshots of the page · the account page shows the key',
    say: 'And the trace holds screenshots of the page as it ran. The account page shows the API key, so the screenshots show it too.',
    act: async (S) => {
      await S('clear');
      await S('shot', FRAME, 'a screencast frame · account page', 'wide full');
      await S('ring', KEY_BOX, 'fail');
    },
  },

  {
    ch: 'Report, HAR, storageState',
    cap: 'The HTML report: the same 4 traces + the Fill step title in index.html',
    say: 'The H T M L report holds the same four traces, under its data folder. Plus the fill step title once more, in the index page. That is eight password copies.',
    act: (S) => showTable(S, 't', "copies per artifact · trace: 'on'", rowsFor(raw)),
  },
  {
    cap: 'Upload the report as a CI artifact, and every copy goes with it',
    say: 'Upload the report as a C I artifact, and every one of those copies goes with it.',
    act: (S) => S('mark', 't', 'HTML report'),
  },
  {
    cap: 'The HAR file: the cookie in all 3 requests, twice · the token · the API key',
    say: 'The H A R file has the cookie six times. In all three requests, as a header, and in the cookie list. Plus the token, and the API key in a response.',
    act: (S) => S('mark', 't', 'HAR file'),
  },
  {
    cap: 'The storageState file: the cookie and the token, in plain JSON',
    say: 'The storage state file has the cookie and the token, in plain JSON. Each account test loads it, and starts signed in. Anyone with the file can do the same.',
    act: async (S) => {
      await S('mark', 't', 'storageState file');
      await S('clear');
      await S('term', 'a', 'npx tracescrub check · playwright/.auth/user.json', 'fail', 'big');
      await S('code', 'a', AUTH_BLOCK);
      await markAll(S, 'a', AUTH_BLOCK, '$.');
    },
  },

  {
    ch: 'Open a trace',
    cap: 'npx playwright show-report · npx playwright show-trace',
    say: 'To open a trace, show report opens the H T M L report, and each test links its trace. Show trace opens one trace, in the trace viewer.',
    act: async (S) => {
      await S('clear');
      await S('term', 'o', 'your terminal', 'pass', 'big');
      await S('type', 'o', 'npx playwright show-report');
      await S('type', 'o', 'npx playwright show-trace test-results/<test>/trace.zip');
    },
  },
  {
    cap: 'Since 1.59: npx playwright trace open · trace actions · trace close',
    say: 'Since one fifty-nine, Playwright can also read a trace from the terminal. Coding agents use this, so it is one more reader of your traces.',
    act: async (S) => {
      await S('type', 'o', 'npx playwright trace open test-results/<test>/trace.zip');
      await S('type', 'o', 'npx playwright trace actions');
      await S('type', 'o', 'npx playwright trace close');
    },
  },
  {
    cap: 'trace open: the title, the action count, the requests, the errors',
    say: 'Trace open prints a summary. The title, the action count, the requests, and the errors. The sign in trace has nineteen actions, and six requests.',
    act: async (S) => {
      await S('clear');
      await S('term', 'p', "npx playwright trace open · trace: 'on' · results/default/trace-open.json", 'blue');
      await S('code', 'p', openRows('default'));
      await S('mark', 'p', 'auth.setup.ts');
    },
  },

  {
    ch: 'Option 1: record less',
    cap: "trace: { mode: 'on', snapshots: false, screenshots: false }",
    say: 'Option one is to record less. The trace option takes an object. This one keeps the action log, and turns off the DOM snapshots and the screenshots.',
    act: async (S) => {
      await S('clear');
      await S('term', 'c', 'playwright.config.ts · TRACE_VARIANT=no-snapshots', 'blue', 'big');
      await S('code', 'c', "use: {\n  trace: { mode: 'on', snapshots: false, screenshots: false },\n},");
      await S('mark', 'c', 'snapshots: false');
    },
  },
  {
    cap: 'Copies left in the traces: password 4 · cookie 1 · token 1 · API key 0',
    say: 'The counts drop. No API key at all, and the cookie and the token, once each. But the password is still there, four times.',
    act: (S) => showTable(S, 't', 'copies per artifact · snapshots and screenshots off', [
      ["4 traces · trace: 'on'", raw.byType.trace],
      ['4 traces · snapshots off', nsRaw.byType.trace],
      ["HTML report · trace: 'on'", raw.byType.htmlReport],
      ['HTML report · snapshots off', nsRaw.byType.htmlReport],
    ], 'warn').then(() => S('mark', 't', '4 traces · snapshots off')),
  },
  {
    cap: 'No network log: trace open reports 0 requests in all 4 traces',
    say: 'There is no network log either. The docs say the DOM snapshot option also records network activity. With it off, trace open reports zero requests, in all four traces.',
    act: async (S) => {
      await S('clear');
      await S('term', 'p', 'npx playwright trace open · snapshots off · results/no-snapshots/trace-open.json', 'warn');
      await S('code', 'p', openRows('no-snapshots'));
    },
  },
  {
    cap: 'Password: the fill parameters, the log line, 1 Fill step\'s title and value',
    say: 'The four password copies are the fill parameters, the fill log line, and that one fill step, its title, and its value.',
    act: async (S) => {
      await S('clear');
      await S('term', 'z', 'npx tracescrub check · sign-in trace · snapshots off', 'warn');
      await S('code', 'z', NS_SETUP_BLOCK);
      await markAll(S, 'z', NS_SETUP_BLOCK, 'password-fill');
    },
  },
  {
    cap: "The cookie and the token: the storageState() result, in the sign-in trace",
    say: 'The cookie and the token are the storage state result, logged in the sign in trace.',
    act: async (S) => {
      await S('mark', 'z', '$.result.cookies');
      await S('mark', 'z', '$.result.origins');
    },
  },
  {
    cap: 'Recording less cuts the copies, not all of them',
    say: 'So recording less cuts the copies, but does not remove them. And it takes away the DOM and network views you wanted the trace for.',
    act: async (S) => {
      await S('clear');
      await S('card', `<h1>Record less</h1><h2><span class="r">${nsRaw.byType.trace.DEMO_PASSWORD}</span> password copies left in the traces</h2><p>no DOM snapshots · no screenshots · no network log</p>`);
    },
  },

  {
    ch: 'Option 2: scrub',
    cap: 'npx tracescrub check · exit 1 if it finds a secret',
    say: 'Option two is to scrub. Trace scrub check shows each secret it finds, with a masked preview, and exits one if it finds any.',
    act: async (S) => {
      await S('clear');
      await S('term', 'x', 'your terminal', 'pass', 'big');
      await S('type', 'x', 'npm i -D pw-tracescrub');
      await S('type', 'x', 'npx tracescrub check test-results playwright-report');
    },
  },
  {
    cap: 'tracescrub scrub: [REDACTED:<rule>] in place of each secret',
    say: 'Scrub writes copies, with a redacted marker in place of each secret. Or it rewrites the files, with the in place option.',
    act: (S) => S('type', 'x', 'npx tracescrub scrub test-results playwright-report playwright/.auth --out scrubbed'),
  },
  {
    cap: 'No options: 0 text copies left, in all 4 artifact types',
    say: 'With no options at all, the scrub removed every text copy of all four secrets, in all four artifact types. My counter found none left.',
    act: (S) => showTable(S, 't', 'copies left after tracescrub scrub · no options', rowsFor(COUNTS.default.patterns), 'pass'),
  },
  {
    cap: 'First: find a secret by its structure',
    say: 'It finds a secret by its structure first. A fill into a password field, an authorization header, a set cookie header, a JSON key named API key.',
    act: async (S) => {
      await showSetupBlock(S);
      await S('mark', 'z', 'password-fill');
      await S('mark', 'z', 'authorization');
      await S('mark', 'z', 'response.headers');
      await S('mark', 'z', '$.apiKey');
    },
  },
  {
    cap: 'Then propagation: the same value, removed everywhere else',
    say: 'Then it removes the same value everywhere else. That second step is called propagation.',
    act: (S) => S('mark', 'z', '$.message'),
  },
  {
    cap: '--no-propagate: 1 password and 4 API keys left in the traces',
    say: 'Turn propagation off, and you see why it matters. The fill log line kept the password, and the DOM snapshots kept the API key, as page text. One password, and four keys, left in the traces.',
    act: (S) => showTable(S, 't', 'copies left after tracescrub scrub --no-propagate', rowsFor(np), 'warn').then(() => S('mark', 't', '4 trace.zip files')),
  },
  {
    cap: '--env with the 4 variable names: the same 0',
    say: 'Passing the four variable names with the E N V option removed the same copies. Here, every secret also had a structure that trace scrub knows.',
    act: async (S) => {
      await S('clear');
      await S('term', 'x', 'your terminal', 'pass');
      await S('type', 'x', 'npx tracescrub scrub … --env DEMO_PASSWORD,DEMO_SESSION,DEMO_API_TOKEN,DEMO_API_KEY');
      await S('code', 'x', `\n${allZero(COUNTS.default.env) ? 0 : 'some'} text copies left · ${TYPES.length} artifact types`);
    },
  },
  {
    cap: 'No known structure, in a place it does not parse: only --env finds it',
    say: 'A secret with no such structure, in a place it has no rule for, is only found by its value. So pass the E N V option anyway.',
  },
  {
    cap: 'All 4 scrubbed traces open · the same action count as the raw traces',
    say: 'And the scrubbed traces still load. All four opened with trace open, with the same action count as the raw traces.',
    act: async (S) => {
      await S('clear');
      await S('chart', 'Actions per trace: raw · scrubbed', 'npx playwright trace open · results/default/trace-open.json');
      for (const t of OPEN.default.patterns) await S('bar', `${LABEL[short(t.trace)]} · raw ${t.raw.actions}`, t.scrubbed.actions, 20, t.scrubbed.actions === t.raw.actions ? 'pass' : 'fail', 'scrubbed');
    },
  },

  {
    ch: 'The gap: screenshots',
    cap: 'tracescrub does not scan images, and says so',
    say: 'Now the gap. Trace scrub does not scan images, and it says so in its output.',
    act: async (S) => {
      await S('clear');
      await S('term', 'n', 'npx tracescrub scrub · the last lines', 'warn');
      await S('code', 'n', SCRUB_TXT('default', 'patterns').trim().split('\n').slice(-3).join('\n').replace(/\.\/work\/default\/scrub-patterns/, 'scrubbed'));
      await S('mark', 'n', 'not scanned');
    },
  },
  {
    cap: 'After the scrub: the last frame of the API key test still shows the key',
    say: 'After the scrub, the last frame of the API key test still shows the key. In the trace, and in the report.',
    act: async (S) => {
      await S('clear');
      await S('shot', FRAME, 'results/default/scrubbed-frame.jpeg · after tracescrub scrub', 'wide full');
      await S('ring', KEY_BOX, 'fail');
    },
  },
  {
    cap: 'No images, fonts, audio or video: the screenshot and video options too',
    say: 'Its read me says it does not scan images, fonts, audio, or video. So the same goes for the screenshot and video options.',
  },

  {
    ch: 'In GitHub Actions',
    cap: 'Run the tests · scrub the report in place · check · then upload',
    say: 'Here is the workflow in the repository. It runs the tests, scrubs the report in place, checks it, and only then uploads it.',
    act: async (S) => {
      await S('clear');
      await S('term', 'w', '.github/workflows/playwright.yml', 'blue');
      await S('code', 'w', WF_SHOWN);
      await S('mark', 'w', 'tracescrub scrub');
      await S('mark', 'w', 'tracescrub check');
      await S('mark', 'w', 'upload-artifact');
    },
  },
  {
    cap: 'if: ${{ !cancelled() }}: it runs when tests fail',
    say: 'The not cancelled condition runs both steps when tests fail, the scrub and the upload. That is when you need the report.',
    act: async (S) => {
      await markAll(S, 'w', WF_SHOWN, 'cancelled');
    },
  },
  {
    cap: 'check after scrub: the job fails if anything is left',
    say: 'Check after scrub fails the job if anything is left, so an unscrubbed report is never uploaded.',
    act: (S) => S('mark', 'w', 'tracescrub check'),
  },
  {
    cap: 'It uploads playwright-report/ only, never playwright/.auth/',
    say: 'And it uploads the report folder only. Never the auth folder, with the storage state.',
    act: (S) => S('mark', 'w', 'path: playwright-report/'),
  },
  {
    cap: `The run on main: ${CI_SCRUBBED} scrubbed · check: no secrets found · upload ran`,
    say: 'In the run on main, the scrub removed forty-nine findings from the report. Check found none, and the upload ran.',
    act: async (S) => {
      await S('clear');
      await S('term', 'l', 'results/ci/main.txt · job log', 'pass');
      const i = CI.findIndex((l) => /^Scrubbed \d+ secret/.test(l));
      await S('code', 'l', [...CI.slice(i, i + 4), CI.find((l) => /successfully uploaded/.test(l))!.replace(/ Final size.*/, '')].join('\n'));
      await S('mark', 'l', 'Scrubbed');
      await S('mark', 'l', 'No secrets found');
      await S('mark', 'l', 'successfully uploaded');
    },
  },
  {
    cap: `check passed with ${CI_MEDIA} image/media entries not scanned`,
    say: 'But check passed, with fifteen images not scanned. A clean check does not mean clean screenshots.',
    act: async (S) => {
      const last = CI.filter((l) => /image\/media/.test(l))[1];
      await S('mark', 'l', last);
    },
  },

  {
    ch: 'Limits',
    cap: 'One small app · 4 secrets I planted and knew',
    say: 'Now the limits. One small app, with four secrets that I planted, and knew. A real suite has secrets you did not plan for, and a count is only as good as the list of values you search for.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>Limits</h1><ul id="lim"><li><b>-</b>one small app, 4 planted secrets<span>a count is only as good as the values you search for</span></li></ul>');
    },
  },
  {
    cap: 'Text inside images is never found',
    say: 'Text inside images is never found. The API key on the account page survives in the screenshots, whatever you scrub.',
    act: (S) => S('append', '#lim', '<li><b>-</b>text inside images is never found<span>the API key survives in the screenshots</span></li>'),
  },
  {
    cap: "retain-on-failure: not tested",
    say: 'And I did not test retain on failure.',
    act: (S) => S('append', '#lim', "<li><b>-</b>retain-on-failure not tested<span>trace: 'on' and snapshots off only</span></li>"),
  },

  {
    ch: 'Try it',
    cap: 'Clone it, install, and run measure',
    say: 'To try it, clone the repository, install, and run measure. It runs the suite with both trace settings, scrubs three ways, counts again, and writes the results folder.',
    act: async (S) => {
      await S('clear');
      await S('term', 'a', 'your terminal', 'pass', 'big');
      await S('type', 'a', 'git clone https://github.com/qa-gary-parker/poc-playwright-sharing-traces-safely');
      await S('type', 'a', 'npm ci && npx playwright install chromium');
      await S('type', 'a', 'npm run measure');
    },
  },
  {
    cap: 'Every number here comes from results/',
    say: 'Every number in this video comes from those files. Here is the password in the sign in trace. Seven raw, and none after the scrub.',
    act: async (S) => {
      await S('clear');
      await S('term', 'j', 'results/default/counts.json · the sign-in trace, password', 'blue');
      const after = n(pw(COUNTS.default.patterns.where), (w) => w.file === SETUP_TRACE);
      await S('code', 'j', JSON.stringify({ file: SETUP_TRACE, secret: 'DEMO_PASSWORD', raw: n(pw(setup), () => true), afterScrub: after, byEntry: Object.fromEntries(pw(setup).map((w) => [w.entry, w.count])) }, null, 2));
      await S('mark', 'j', '"raw"');
      await S('mark', 'j', '"afterScrub"');
    },
  },

  {
    ch: 'What I would do',
    cap: '1. Scrub before every upload, then run check',
    say: 'What would I do? One. Scrub before every upload, and run check after the scrub, so the job fails if a secret is left.',
    act: async (S) => {
      await S('clear');
      await S('card', '<h1>What I would do</h1><ul id="todo"><li><b>1</b>scrub before every upload<span>then tracescrub check, so a leftover fails the job</span></li></ul>');
    },
  },
  {
    cap: '2. Pass your test secret names with --env',
    say: 'Two. Pass the names of your test secrets with the E N V option, even when the patterns find them.',
    act: (S) => S('append', '#todo', '<li><b>2</b>pass your secret names with --env<span>even when the patterns find them</span></li>'),
  },
  {
    cap: '3. Never upload storageState files',
    say: 'Three. Never upload storage state files. They are a signed in session.',
    act: (S) => S('append', '#todo', '<li><b>3</b>never upload storageState files<span>they are a signed-in session</span></li>'),
  },
  {
    cap: '4. Keep secrets off the pages your tests screenshot',
    say: 'Four. Keep secrets off the pages your tests screenshot. Use test accounts whose keys are not shown, or mask them in the app\'s test mode.',
    act: (S) => S('append', '#todo', '<li><b>4</b>keep secrets off screenshotted pages<span>hide or mask keys in test mode</span></li>'),
  },
  {
    cap: '5. Test accounts with their own credentials, no real data, rotated',
    say: 'Five. Give test accounts their own credentials, with no access to real data, and rotate them. Then a leaked trace leaks a test account.',
    act: (S) => S('append', '#todo', '<li><b>5</b>own credentials for test accounts<span>no real data · rotate them</span></li>'),
  },
];

const END_SECONDS = 10;
const END_SAY = 'The app, the tests, the counter, every result, and the write-up are linked in the description.';

test('record the walkthrough', async ({ browser }, testInfo) => {
  const says = [...steps.map((s) => s.say), END_SAY];
  let lines = says.map(speech);
  if (NARRATE_CHECK && !FAST) {
    const tsv = path.join(outDir, 'narration-pre.tsv');
    fs.writeFileSync(tsv, says.map((s) => `0\t${s}`).join('\n') + '\n');
    execFileSync(NARRATE_CHECK, [tsv, path.join(outDir, 'audio'), VOICE, SPEED, '4'], { stdio: 'inherit' });
    lines = says.map(speech);
  }
  if (PLAN) {
    // The same timing as an HQ recording whose actions fit inside the narration
    let t = 0.4;
    const tsv: string[] = [];
    const chapters: string[] = [];
    for (const [i, step] of steps.entries()) {
      if (step.ch) chapters.push(`${chapters.length ? `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, '0')}` : '0:00'} ${step.ch}`);
      tsv.push(`${t.toFixed(2)}\t${step.say}`);
      t += lines[i].seconds + (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) / 1000;
    }
    tsv.push(`${t.toFixed(2)}\t${END_SAY}`);
    fs.writeFileSync(path.join(outDir, 'narration.tsv'), tsv.join('\n') + '\n');
    fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
    console.log(`predicted ${(t + END_SECONDS).toFixed(1)} s\n${chapters.join('\n')}`);
    return;
  }
  const viewport = testInfo.project.use.viewport!;
  const context = await browser.newContext(HQ
    ? { viewport, deviceScaleFactor: 2 }
    : { viewport, recordVideo: { dir: testInfo.outputDir, size: viewport } });
  const page: Page = await context.newPage();
  const frames: { t: number; file: string }[] = [];
  const frameDir = path.join(outDir, 'hq-frames');
  let cdp: Awaited<ReturnType<typeof context.newCDPSession>> | undefined;
  if (HQ && !FAST) {
    fs.rmSync(frameDir, { recursive: true, force: true });
    fs.mkdirSync(frameDir, { recursive: true });
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = path.join(frameDir, `${String(frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ t: metadata.timestamp! * 1000, file });
      cdp!.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
  }
  await page.goto('file://' + path.join(here, 'stage.html'));
  await page.evaluate(() => document.fonts.ready);
  const S: Stage = (fn, ...args) => page.evaluate(([f, a]) => (window as any).S[f as string](...(a as unknown[])), [fn, args] as const);

  if (cdp) await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
  const start = Date.now();
  const at = () => (Date.now() - start) / 1000;
  const cues: { at: number; wav: string; say: string }[] = [];
  const chapters: string[] = [];
  let chapter = 0;
  if (FAST) {
    fs.rmSync(path.join(outDir, 'frames'), { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'frames'), { recursive: true });
  }
  await page.waitForTimeout(400);
  for (const [i, step] of steps.entries()) {
    if (step.ch) {
      await S('chapter', ++chapter, step.ch);
      const t = Math.floor(at());
      chapters.push(`${chapter === 1 ? '0:00' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`} ${step.ch}`);
    }
    const began = Date.now();
    cues.push({ at: at(), wav: lines[i].wav, say: step.say });
    await S('caption', step.cap);
    await S('fresh');
    await step.act?.(S, page);
    const gap = HQ ? (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) : GAP;
    await page.waitForTimeout(Math.max(HOLD, lines[i].seconds * 1000 + gap - (Date.now() - began)));
    if (FAST) {
      await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(outDir, 'frames', `${String(i + 1).padStart(2, '0')}.png`) });
    }
  }
  await S('end', [
    ['write-up', 'garyparker.dev/blog/\nsharing-playwright-traces-safely'],
    ['source', 'github.com/qa-gary-parker/\npoc-playwright-sharing-traces-safely'],
  ], `${raw.byType.trace.DEMO_PASSWORD} password copies in one sign-in trace · after tracescrub: 0 text copies · the API key still in the screenshots`);
  cues.push({ at: at(), wav: lines[steps.length].wav, say: END_SAY });
  if (FAST) {
    await page.screenshot({ path: path.join(outDir, 'frames', 'end.png') });
    await context.close();
    return;
  }
  await page.waitForTimeout(END_SECONDS * 1000);
  const length = at();

  const webm = path.join(outDir, 'walkthrough.webm');
  let videoIn: string[];
  if (HQ) {
    await cdp!.send('Page.stopScreencast');
    await context.close();
    // Frames arrive only when the page changes: hold each until the next one.
    const list = frames.map((f, i) => {
      const end = i + 1 < frames.length ? frames[i + 1].t : start + length * 1000;
      return `file '${f.file}'\nduration ${(Math.max(1, end - Math.max(f.t, start)) / 1000).toFixed(4)}`;
    });
    const concat = path.join(frameDir, 'list.txt');
    fs.writeFileSync(concat, list.join('\n') + `\nfile '${frames[frames.length - 1].file}'\n`);
    const firstAt = Math.max(0, (frames[0].t - start) / 1000);
    videoIn = ['-f', 'concat', '-safe', '0', '-i', concat];
    if (firstAt > 0.01) videoIn = ['-itsoffset', firstAt.toFixed(3), ...videoIn];
  } else {
    const video = page.video()!;
    await context.close();
    await video.saveAs(webm);
    videoIn = ['-i', webm];
  }
  fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'narration.tsv'), cues.map((c) => `${c.at.toFixed(2)}\t${c.say}`).join('\n') + '\n');

  const inputs = cues.flatMap((c) => ['-i', c.wav]);
  const delays = cues.map((c, i) => `[${i + 1}:a]adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`).join(';');
  const mix = cues.map((_, i) => `[a${i}]`).join('');
  // HQ voice chain: rumble cut, less boxiness, presence, de-ess, gentle compression, faint room tone, -14 LUFS (YouTube)
  const voice = HQ
    ? 'highpass=f=80,equalizer=f=300:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1.2:g=2.5,deesser=i=0.4,acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2'
    : 'anull';
  const room = HQ ? `;anoisesrc=colour=brown:amplitude=0.0035:sample_rate=48000:duration=${length.toFixed(3)},lowpass=f=3000[room]` : '';
  const voiceMix = `${mix}amix=inputs=${cues.length}:normalize=0:duration=longest,apad,${voice}`;
  const audio = HQ
    ? `${delays}${room};${voiceMix}[v];[v][room]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1:LRA=11[aout]`
    : `${delays};${voiceMix},loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;
  const video = HQ ? ['-vf', 'fps=30', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-tune', 'stillimage'] : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium'];
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...videoIn, ...inputs,
    '-filter_complex', audio,
    '-map', '0:v', '-map', '[aout]', ...video, '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', length.toFixed(3), '-movflags', '+faststart', path.join(outDir, 'walkthrough.mp4')]);
  if (HQ) {
    const LIMIT = 'alimiter=limit=0.5:attack=3:release=60:level=false';
    // Second loudness pass: measure the mix, then apply linear gain to exactly -14 LUFS / -1 dBTP.
    const mp4 = path.join(outDir, 'walkthrough.mp4');
    const tmp = path.join(outDir, 'walkthrough.pre-loudnorm.mp4');
    fs.renameSync(mp4, tmp);
    const err = spawnSync('ffmpeg', ['-hide_banner', '-i', tmp, '-af', `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', tmp, '-c:v', 'copy', '-af',
      `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`,
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', mp4]);
    fs.rmSync(tmp);
  }
  console.log(`walkthrough.mp4 ${length.toFixed(1)} s, ${cues.length} lines, ${lines.reduce((a, l) => a + l.seconds, 0).toFixed(1)} s of speech`);
  console.log(chapters.join('\n'));
});
