import test from 'node:test';
import assert from 'node:assert/strict';
import { captionLang } from '../../src/driver.js';
test('captionLang: auto default, bare codes widen, bad input refused', () => {
  assert.equal(captionLang(), 'auto');
  assert.equal(captionLang('AUTO'), 'auto');
  assert.equal(captionLang('ru'), 'ru-RU');
  assert.equal(captionLang('es'), 'es-ES');
  assert.equal(captionLang('pt-br'), 'pt-BR');
  assert.equal(captionLang('nl'), 'nl');
  assert.throws(() => captionLang('ru;drop'));
});

test('the launch-time page settings are written once on the desk page, never again in a meeting frame or a desk reload', async () => {
  const vm = await import('node:vm');
  const { storageInitScript } = await import('../../src/driver.js');
  const local = new Map(), session = new Map();
  const store = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
  const run = (href, id) => vm.runInNewContext(storageInitScript({ gifos_cc_lang: 'auto', gifos_avatar: '"old"' }, id),
    { location: { href }, localStorage: store(local), sessionStorage: store(session) });
  run('http://127.0.0.1:19510/run.html', 'launch1');
  assert.equal(local.get('gifos_cc_lang'), 'auto');
  // a join asks for Russian and set_bot_profile clears the picture; then the meeting's session frame starts
  local.set('gifos_cc_lang', 'ru-RU'); local.delete('gifos_avatar');
  run('about:srcdoc', 'launch1');
  assert.equal(local.get('gifos_cc_lang'), 'ru-RU', 'the meeting frame kept the join\'s language');
  assert.equal(local.has('gifos_avatar'), false, 'and the cleared picture');
  run('http://127.0.0.1:19510/run.html', 'launch1');
  assert.equal(local.get('gifos_cc_lang'), 'ru-RU', 'a desk reload in the same launch changes nothing');
  run('http://127.0.0.1:19510/run.html', 'launch2');
  assert.equal(local.get('gifos_cc_lang'), 'auto', 'a new launch starts from its own settings');
});
