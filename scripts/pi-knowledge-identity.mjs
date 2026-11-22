#!/usr/bin/env node
// Read-only by default; --write is an explicit maintainer operation, never doctor.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function files(root, prefix) {
  return fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix + '/' + e.name;
    if (e.isSymbolicLink()) throw Error('symlink in identity tree');
    return e.isDirectory() ? files(root, rel) : [rel];
  }).sort();
}
export function snapshot(root) {
  return Object.fromEntries(['dist', 'src'].flatMap((p) => files(root, p)).map((p) => [p, hash(path.join(root, p))]));
}
export function verifyIdentity(agent = ROOT, packageDir = path.join(agent, 'npm/node_modules/pi-knowledge')) {
  try {
    const vendor = path.join(agent, 'vendor/pi-knowledge');
    const expected = json(path.join(vendor, 'identity.json'));
    const actual = snapshot(packageDir);
    const pkg = json(path.join(packageDir, 'package.json'));
    const changed = [...new Set([...Object.keys(expected.files), ...Object.keys(actual)])]
      .filter((p) => expected.files[p] !== actual[p]);
    const metadata = pkg.version === expected.version && !pkg.dependencies?.['tree-sitter-qmljs']
      && pkg.optionalDependencies?.['tree-sitter-qmljs'] === '0.3.1';
    const patches = Object.entries(expected.patches).every(([p, digest]) => hash(path.join(vendor, p)) === digest);
    const upstream = pkg.dependencies?.['tree-sitter-qmljs'] === '0.3.1';
    const ok = changed.length === 0 && metadata && patches;
    return { ok, kind: ok ? 'patched' : upstream ? 'upstream-unpatched' : 'drifted',
      detail: `${ok ? 'patched' : upstream ? 'upstream-unpatched' : 'drifted'} ${pkg.version}; ${Object.keys(actual).length} files; ${changed.length} hash differences; optionalQml=${!!metadata}; patchArchive=${patches}` };
  } catch { return { ok: false, kind: 'unavailable', detail: 'identity manifest or installed files unavailable/invalid' }; }
}
// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let agent = ROOT;
  const index = args.indexOf('--agent-dir');
  if (index >= 0) { agent = path.resolve(args[index + 1] || ''); args.splice(index, 2); }
  const vendor = path.join(agent, 'vendor/pi-knowledge');
  const target = path.join(agent, 'npm/node_modules/pi-knowledge');
  try {
    if (args.length === 1 && args[0] === '--write') {
      const baseline = json(path.join(vendor, 'baseline.json'));
      const patches = Object.fromEntries(fs.readdirSync(vendor).filter((p) => /^000[1-4].*\.patch$/.test(p))
        .sort().map((p) => [p, hash(path.join(vendor, p))]));
      if (Object.keys(patches).length !== 4) throw Error('four patches required');
      fs.writeFileSync(path.join(vendor, 'identity.json'), JSON.stringify({ version: baseline.version, patches, files: snapshot(target) }, null, 2) + '\n');
    } else if (args.length === 2 && args[0] === '--apply-from') {
      const source = path.resolve(args[1]);
      const checked = verifyIdentity(agent, source);
      if (!checked.ok) throw Error('rebuild identity mismatch');
      for (const dir of ['dist', 'src']) {
        fs.rmSync(path.join(target, dir), { recursive: true, force: true });
        fs.cpSync(path.join(source, dir), path.join(target, dir), { recursive: true });
      }
      const pkg = json(path.join(target, 'package.json'));
      delete pkg.dependencies['tree-sitter-qmljs'];
      pkg.optionalDependencies = { ...pkg.optionalDependencies, 'tree-sitter-qmljs': '0.3.1' };
      fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    } else if (!(args.length === 1 && args[0] === '--verify')) {
      throw Error('Usage: --verify | --write | --apply-from BUILD [--agent-dir DIR]');
    }
    const result = verifyIdentity(agent);
    console.log(`${result.ok ? 'PASS' : 'FAIL'} pi-knowledge identity: ${result.detail}`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
