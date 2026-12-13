// @gifos-app/agent 0.9.0 made a plain join() a core join (core: false is the browser). This package never calls the SDK's
// join(): the core driver builds a core transport itself (coreTransport + Meeting, always the core) and the browser driver
// launches its own Playwright (src/driver.js, src/booth.js). So no SDK default can turn the browser path into a core one.
// This test keeps it that way: if a source file ever starts calling the SDK's join(), it must say core: true or core: false.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } })(SRC);

test('no source file calls the agent SDK join() without naming its mode', () => {
  const bad = [];
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    const importsJoin = /import\s*\{[^}]*\bjoin\b[^}]*\}\s*from\s*['"]@gifos-app\/agent['"]/.test(s);
    const viaNamespace = /\b(?:S|sdk|agent|SDK)\.join\s*\(/.test(s);
    if (!(importsJoin || viaNamespace)) continue;
    if (!/core:\s*(true|false)/.test(s)) bad.push(path.relative(SRC, f));
  }
  assert.deepEqual(bad, []);
});

test('the core driver is the core by construction (coreTransport), the browser driver never touches the SDK transport', () => {
  const core = fs.readFileSync(path.join(SRC, 'core-driver.js'), 'utf8');
  assert.match(core, /S\.coreTransport\(/);
  const browser = fs.readFileSync(path.join(SRC, 'driver.js'), 'utf8');
  assert.doesNotMatch(browser, /coreTransport|@gifos-app\/agent'(?!\/site)/);
});
