// The worker pool (src/pool.js) on stand-in child processes: a fork that fails, a machine that was suspended, and a
// join whose answer lands together with a late-join list check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WorkerPool } from '../../src/pool.js';

const cfg = () => ({ home: path.join(os.tmpdir(), 'gifos-pool-unit-none'), maxMeetings: 2, timeoutMs: 1000 });
const creds = { name: 'notes-test', password: 'p' };

// A child that boots and answers like worker.js: boot -> up, ping -> pong (unless frozen), calls by method.
class FakeChild extends EventEmitter {
  constructor(answer) { super(); this.pid = 4242; this.killed = false; this.frozen = false; this.answer = answer || (() => ({})); this.sent = []; }
  send(m) {
    this.sent.push(m);
    if (m.type === 'boot') setImmediate(() => this.emit('message', { event: 'up' }));
    else if (m.type === 'ping') { if (!this.frozen) setImmediate(() => this.emit('message', { event: 'pong' })); }
    else if (m.type === 'call') this.answer(m, this);
    else if (m.type === 'close') setImmediate(() => this.emit('exit', 0, null));
  }
  kill() { this.killed = true; setImmediate(() => this.emit('exit', null, 'SIGKILL')); }
  start() { setImmediate(() => this.emit('message', { event: 'boot' })); return this; }
}

test('a fork that throws or fails to spawn ends the start: joins are refused with the wait, never left waiting', async () => {
  const p1 = new WorkerPool(cfg(), creds, { workers: 1, forkWorker: () => { throw Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' }); } });
  const r1 = await Promise.race([p1.workers[0].spawn().then(() => 'up', (e) => e.message), new Promise((r) => setTimeout(() => r('hung'), 2000))]);
  assert.match(r1, /could not start: spawn EAGAIN/);
  assert.equal(p1.workers[0].booting, null, 'booting cleared, so the next start is a fresh one');
  const failing = () => { const c = new FakeChild(); c.pid = undefined; setImmediate(() => c.emit('error', new Error('spawn ENOMEM'))); return c; };
  const p2 = new WorkerPool(cfg(), creds, { workers: 1, forkWorker: failing });
  const r2 = await Promise.race([p2.workers[0].spawn().then(() => 'up', (e) => e.message), new Promise((r) => setTimeout(() => r('hung'), 2000))]);
  assert.match(r2, /ENOMEM/);
  assert.equal(p2.workers[0].state, 'lost');
  await p1.close(); await p2.close();
});

test('a child that never says it is alive is killed after aliveMs', async (t) => {
  let child;
  const p = new WorkerPool(cfg(), creds, { workers: 1, aliveMs: 100, forkWorker: () => (child = new FakeChild()) });
  t.after(() => p.close());
  const r = await Promise.race([p.workers[0].spawn().then(() => 'up', (e) => e.message), new Promise((res) => setTimeout(() => res('hung'), 2000))]);
  assert.match(r, /never said it was alive within 100ms/);
  assert.equal(child.killed, true);
});

test('a suspended machine does not kill healthy workers: missed pings count, not wall time', async (t) => {
  let child;
  let now = Date.now();
  const realNow = Date.now;
  const p = new WorkerPool(cfg(), creds, { workers: 1, heartbeatMs: 20, stuckMs: 60, forkWorker: () => (child = new FakeChild()).start() });
  t.after(() => p.close());
  await p.workers[0].spawn();
  try {
    Date.now = () => now;
    await new Promise((r) => setTimeout(r, 50));
    now += 60 * 1000;   // the box slept a minute between two ticks
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(child.killed, false, 'a worker that answers every ping it gets is never killed');
    child.frozen = true;   // a wedged event loop answers no ping
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(child.killed, true, 'one that stops answering still is');
  } finally { Date.now = realNow; }
});

test('a join that answers in the same read as a late-join list check keeps its room', async (t) => {
  let child;
  const answer = (m, c) => {
    if (m.method === 'join' && m.args[0] === 'slow') return;   // never answers: a late join
    if (m.method === 'list') { c.list = m; return; }            // the list check is out...
    if (m.method === 'join') {                                   // ...when a fresh join lands: both answers in one turn
      c.emit('message', { id: m.id, ok: true, value: 'fresh1' });
      c.emit('message', { id: c.list.id, ok: true, value: [{ id: 'fresh1' }] });
      return;
    }
    setImmediate(() => c.emit('message', { id: m.id, ok: true, value: {} }));
  };
  const p = new WorkerPool(cfg(), creds, { workers: 1, rooms: 4, joinMs: 50, lateJoinMs: 30, infoMs: 5000, forkWorker: () => (child = new FakeChild(answer)).start() });
  t.after(() => p.close());
  const alive = setInterval(() => {}, 20);
  try {
    const w = p.workers[0];
    await w.spawn();
    await w.call('join', 'slow', '').catch(() => {});        // times out: one late join, the list check is armed
    for (let i = 0; i < 100 && !(child.list); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(child.list, 'the late-join list check went out');
    const got = await w.callWithin(5000, 'join', 'fresh', '');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(got, 'fresh1');
    assert.equal(w.rooms.has('fresh1'), true);
    assert.equal(w.stray.has('fresh1'), false, 'the fresh room was not taken for a stray and left');
    assert.equal(child.sent.some((m) => m.method === 'leave' && m.args[0] === 'fresh1'), false);
  } finally { clearInterval(alive); }
});
