// Counts every planted secret in a folder of Playwright artifacts, without tracescrub.
// Zips are unpacked with `unzip`; the HTML report's index.html carries a base64 zip that is unpacked too.
// A value counts in its plain form and in its base64 form.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import os from 'node:os';

const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const unzipEntries = (zip) => execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter((e) => e && !e.endsWith('/'));
const unzipEntry = (zip, entry) => execFileSync('unzip', ['-p', zip, entry], { maxBuffer: 1 << 28 });
const isImage = (name) => /\.(jpe?g|png|webp)$/i.test(name);

export function artifactType(rel) {
  if (rel.endsWith('.har')) return 'har';
  if (rel.includes('.auth/')) return 'storageState';
  if (rel.startsWith('playwright-report/')) return 'htmlReport';
  if (rel.endsWith('trace.zip')) return 'trace';
  return 'other';
}

function blobs(path) {
  if (path.endsWith('.zip')) {
    return unzipEntries(path).map((entry) => ({ entry, image: isImage(entry), data: isImage(entry) ? null : unzipEntry(path, entry) }));
  }
  const data = readFileSync(path);
  if (path.endsWith('index.html')) {
    const embedded = data.toString('utf8').match(/data:application\/zip;base64,([A-Za-z0-9+/=]+)/);
    if (embedded) {
      const tmp = mkdtempSync(join(os.tmpdir(), 'count-'));
      const zip = join(tmp, 'report.zip');
      writeFileSync(zip, Buffer.from(embedded[1], 'base64'));
      const inner = blobs(zip).map((b) => ({ ...b, entry: `index.html#${b.entry}` }));
      rmSync(tmp, { recursive: true, force: true });
      const html = data.toString('utf8').replace(embedded[0], '');
      return [{ entry: 'index.html', image: false, data: Buffer.from(html) }, ...inner];
    }
  }
  return [{ entry: '', image: isImage(path), data: isImage(path) ? null : data }];
}

const occurrences = (haystack, needle) => haystack.split(needle).length - 1;

export function count(root, secrets) {
  const byType = {};
  const where = [];
  for (const path of walk(root)) {
    const rel = relative(root, path);
    const type = artifactType(rel);
    byType[type] ??= { files: 0, images: 0, ...Object.fromEntries(Object.keys(secrets).map((k) => [k, 0])) };
    byType[type].files++;
    for (const b of blobs(path)) {
      if (b.image) { byType[type].images++; continue; }
      const text = b.data.toString('latin1');
      for (const [name, value] of Object.entries(secrets)) {
        const n = occurrences(text, value) + occurrences(text, Buffer.from(value).toString('base64'));
        if (!n) continue;
        byType[type][name] += n;
        where.push({ file: rel, entry: b.entry, secret: name, count: n });
      }
    }
  }
  return { byType, where };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { secrets } = await import('../demo-secrets.mjs');
  console.log(JSON.stringify(count(process.argv[2] ?? '.', secrets).byType, null, 2));
}
