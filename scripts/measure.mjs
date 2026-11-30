// Runs the suite once per trace config, counts the planted secrets in the artifacts, scrubs them three ways,
// counts again, and checks that each scrubbed trace still opens. Writes results/.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { count } from './count.mjs';
import { secrets } from '../demo-secrets.mjs';

const repo = process.cwd();
const run = (cmd, args, opts = {}) => {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts, env: { ...process.env, CI: '', FORCE_COLOR: '0', ...opts.env } });
  return { exitCode: res.status, out: res.stdout + res.stderr };
};
const clean = (text) => text.replaceAll(repo, '.').replaceAll(os.homedir(), '~');
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const artifacts = ['test-results', 'playwright-report', 'playwright'];

const scrubs = {
  patterns: [],
  'no-propagate': ['--no-propagate'],
  env: ['--env', Object.keys(secrets).join(',')],
};

for (const v of ['default', 'no-snapshots']) rmSync(join('results', v), { recursive: true, force: true });
rmSync('work', { recursive: true, force: true });
const summary = {};

for (const variant of ['default', 'no-snapshots']) {
  const out = join('results', variant);
  const work = join('work', variant);
  mkdirSync(out, { recursive: true });
  for (const a of artifacts) rmSync(a, { recursive: true, force: true });

  const test = run('npx', ['playwright', 'test'], { env: { TRACE_VARIANT: variant } });
  writeFileSync(join(out, 'test.txt'), clean(test.out));
  if (test.exitCode !== 0) throw new Error(`${variant}: the suite failed, see ${out}/test.txt`);
  for (const a of artifacts) cpSync(a, join(work, 'raw', a), { recursive: true });

  const counts = { raw: count(join(work, 'raw'), secrets) };
  const opens = {};
  for (const [name, flags] of Object.entries(scrubs)) {
    const dest = join(repo, work, `scrub-${name}`);
    const res = run('npx', ['tracescrub', 'scrub', ...artifacts, '--out', dest, '--json-out', join(dest, '..', `${name}.json`), ...flags], { cwd: join(work, 'raw'), env: secrets });
    writeFileSync(join(out, `tracescrub-${name}.txt`), clean(res.out));
    writeFileSync(join(out, `tracescrub-${name}.json`), clean(readFileSync(join(work, `${name}.json`), 'utf8')));
    counts[name] = { exitCode: res.exitCode, ...count(dest, secrets) };
    if (name === 'patterns') {
      // tracescrub does not scan images: keep the last frame of the scrubbed API key test as evidence
      const zip = join(dest, 'test-results/account-shows-the-API-key-chromium/trace.zip');
      const frames = run('unzip', ['-Z1', zip]).out.split('\n').filter((e) => e.startsWith('screencast/')).sort();
      if (frames.length) writeFileSync(join(out, 'scrubbed-frame.jpeg'), spawnSync('unzip', ['-p', zip, frames.at(-1)]).stdout);
    }

    opens[name] = walk(dest).filter((p) => p.endsWith('trace.zip')).map((zip) => {
      const actions = (file) => {
        const open = run('npx', ['playwright', 'trace', 'open', file]);
        run('npx', ['playwright', 'trace', 'close']);
        return {
          exitCode: open.exitCode,
          actions: Number(open.out.match(/Actions:\s+(\d+)/)?.[1]),
          requests: Number(open.out.match(/Network:\s+(\d+) requests/)?.[1]),
        };
      };
      const rel = zip.slice(dest.length + 1);
      return { trace: rel, scrubbed: actions(zip), raw: actions(join(repo, work, 'raw', rel)) };
    });
  }
  writeFileSync(join(out, 'counts.json'), JSON.stringify(counts, null, 2) + '\n');
  writeFileSync(join(out, 'trace-open.json'), JSON.stringify(opens, null, 2) + '\n');
  summary[variant] = { counts, opens };
  console.log(`${variant}: done`);
}
for (const a of artifacts) rmSync(a, { recursive: true, force: true });

const pkg = (name) => JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
writeFileSync('results/env.json', JSON.stringify({
  date: new Date().toISOString(),
  node: process.version,
  playwright: pkg('@playwright/test'),
  tracescrub: pkg('pw-tracescrub'),
  os: `${os.type()} ${os.release()} ${os.arch()}`,
}, null, 2) + '\n');

// Markdown summary: one row per artifact type, "raw -> after scrub" per secret
const names = Object.keys(secrets);
const lines = [];
for (const [variant, { counts, opens }] of Object.entries(summary)) {
  lines.push(`## trace config: ${variant}`, '');
  lines.push(`| Artifact | Files | Images | ${names.join(' | ')} |`, `|---|---|---|${names.map(() => '---').join('|')}|`);
  for (const [type, raw] of Object.entries(counts.raw.byType)) {
    const cells = names.map((n) => `${raw[n]} -> ${Object.keys(scrubs).map((s) => counts[s].byType[type]?.[n] ?? 0).join(' / ')}`);
    lines.push(`| ${type} | ${raw.files} | ${raw.images} | ${cells.join(' | ')} |`);
  }
  lines.push('', `Cells: raw -> after ${Object.keys(scrubs).join(' / ')}.`);
  for (const [s, list] of Object.entries(opens)) {
    const ok = list.filter((t) => t.scrubbed.exitCode === 0 && t.scrubbed.actions === t.raw.actions).length;
    lines.push(`- scrub ${s}: exit ${counts[s].exitCode}; ${ok} of ${list.length} scrubbed traces open with the same action count as the raw trace.`);
  }
  lines.push('');
}
writeFileSync('results/summary.md', lines.join('\n'));
console.log(lines.join('\n'));
