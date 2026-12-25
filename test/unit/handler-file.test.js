// Guard handlers load from one folder the operator chose (src/handler-file.js): config file and guard_room tool alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { handlerFile } from '../../src/handler-file.js';
import { loadConfig } from '../../src/config.js';
import { RoomGuard, normalizePolicy, startGuardsFromConfig } from '../../src/guard.js';
import { tmpHome } from './fixtures/tmp-home.js';

const HANDLER = 'export async function onMessage() {}\n';
function folders() {
  const top = fs.realpathSync(tmpHome('gifos-handlers-'));
  const dir = path.join(top, 'handlers'), out = path.join(top, 'other');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true }); fs.mkdirSync(out);
  // a module outside the folder that says so when it runs
  const mark = path.join(top, 'ran');
  const code = 'import fs from "node:fs"; fs.writeFileSync(' + JSON.stringify(mark) + ', "x");\n' + HANDLER;
  fs.writeFileSync(path.join(dir, 'h.mjs'), HANDLER);
  fs.writeFileSync(path.join(dir, 'sub', 'deep.mjs'), code);
  fs.writeFileSync(path.join(out, 'x.mjs'), code);
  fs.symlinkSync(path.join(out, 'x.mjs'), path.join(dir, 'link.mjs'));
  fs.symlinkSync(out, path.join(dir, 'linkdir'));
  fs.symlinkSync(path.join(dir, 'h.mjs'), path.join(dir, 'alias.mjs'));
  fs.symlinkSync(dir, path.join(top, 'handlers-link'));
  return { top, dir, out, mark };
}

test('a handler is a file directly in the handler folder, by name or by full path, links resolved', () => {
  const f = folders(), h = path.join(f.dir, 'h.mjs');
  assert.equal(handlerFile('h.mjs', f.dir), h);
  assert.equal(handlerFile('./h.mjs', f.dir), h);
  assert.equal(handlerFile(h, f.dir), h);
  assert.equal(handlerFile('alias.mjs', f.dir), h, 'a link that stays in the folder loads the file it names');
  assert.equal(handlerFile(h, path.join(f.top, 'handlers-link')), h, 'the folder itself may be a link');
});

test('anything else is refused, with one answer', () => {
  const f = folders();
  const say = (n) => { try { handlerFile(n, f.dir); } catch (e) { return e.message; } return 'loaded'; };
  const no = say('nothing-there.mjs');
  assert.match(no, /not a file in the handler folder/);
  for (const n of ['../other/x.mjs', path.join(f.out, 'x.mjs'), 'link.mjs', 'linkdir/x.mjs', 'sub/deep.mjs', '../handlers/../other/x.mjs', '.', '..', 'sub', '/etc/passwd', pathToFileURL(path.join(f.out, 'x.mjs')).href, 'data:text/javascript,0', path.join(f.dir + '-x', 'h.mjs')]) assert.equal(say(n), no, n);
  assert.throws(() => handlerFile('h.mjs', path.join(f.top, 'no-folder')), /There is no handler folder/);
});

test('GIFOS_HANDLER_DIR names the folder; the default is handlers in the server home', () => {
  assert.equal(loadConfig({ GIFOS_MCP_HOME: '/srv/bot' }).handlerDir, path.resolve('/srv/bot/handlers'));
  assert.equal(loadConfig({ GIFOS_MCP_HOME: '/srv/bot', GIFOS_HANDLER_DIR: '/srv/kit' }).handlerDir, path.resolve('/srv/kit'));
});

test('a guard from a tool call and one from a config file load from that folder only; a refused module never runs', async () => {
  const f = folders();
  const ctx = {
    cfg: { handlerDir: f.dir }, emit() {}, botName: 'Bot', ourNames: () => ['Bot'], transcript: { onLine: () => () => {} },
    meetings: { get: () => null }, holdSeat() {}, joinByLink: async () => { throw new Error('no meeting in this test'); }, bot: {},
  };
  const pol = { link: 'https://gifos.app/meet#room=r', mode: 'admin', host_password: 'x', greet: false };
  const tool = (handler) => new RoomGuard(ctx, normalizePolicy({ ...pol, handler }));
  for (const h of [path.join(f.out, 'x.mjs'), 'link.mjs', '../other/x.mjs']) await assert.rejects(tool(h).start(), /not a file in the handler folder/);
  const conf = path.join(f.out, 'guard.json');
  fs.writeFileSync(conf, JSON.stringify({ guards: [{ ...pol, handler: './x.mjs' }] }));
  await assert.rejects(startGuardsFromConfig(ctx, conf), /not a file in the handler folder/);
  assert.equal(fs.existsSync(f.mark), false, 'the module ran');
  const g = await tool('h.mjs').start(); g.stop();
  assert.equal(typeof g.handler, 'function');
  fs.writeFileSync(conf, JSON.stringify({ guards: [{ ...pol, handler: 'h.mjs' }] }));
  const [c] = await startGuardsFromConfig(ctx, conf); c.stop();
  assert.equal(typeof c.handler, 'function');
});
