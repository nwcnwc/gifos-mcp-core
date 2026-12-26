// Stage holding, the staged bot's greeting, and the hand queue (src/stagehost.js).
// stage:false keeps the guard's old decisions; those cases are at the bottom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, normalizePolicy, newMemory, greetingText, defaultGreeting, RoomGuard } from '../../src/guard.js';
import { roomPageOp } from '../../src/room.js';
import { STAGE_GREETING, firstName, noteLine, planStage, queueHands, shouldAnswer, stageView, thanksLine } from '../../src/stagehost.js';

const pol = (o) => normalizePolicy(Object.assign({ link: 'https://gifos.app/meet/welcome', credentials: '/x/sub.gif', blur_all: false }, o || {}), '/');
const held = (people, extra) => ({
  supported: true, seated: true, me: 'me', host: false, admin_room: true,
  capture: { on: true, mine: true }, subscription: { held: true }, password_set: false, password_ok: true,
  blur_all: null, people, ...extra,
});
const view = (o) => Object.assign({ ok: true, me: 'me', me_on: false, am_admin: true, seats: 5, on_stage: [], people: [] }, o || {});
const bot = (id, name) => ({ id, name, bot: true });
const human = (id, name) => ({ id, name, bot: false });
const person = (id, name, hand, extra) => Object.assign({ id, name, admin: false, bot: false, hand: hand === undefined ? null : hand }, extra || {});

test('policy: stage defaults, and stage off keeps the old greeting', () => {
  const off = pol();
  assert.equal(off.stage, false);
  assert.equal(off.greet, defaultGreeting(false));
  assert.equal(off.stage_idle_s, 45);
  assert.equal(off.stage_first_s, 120);
  assert.equal(pol({ stage_first_s: 30 }).stage_first_s, 30);
  assert.equal(off.stage_max_s, 240);
  assert.equal(off.stage_takeover_s, 6);
  assert.equal(pol({ rank: 1 }).stage_takeover_s, 12);
  assert.equal(pol({ rank: 2 }).stage_takeover_s, 18);
  assert.equal(pol({ stage_takeover_s: 3 }).stage_takeover_s, 3);
  const on = pol({ stage: true, blur_all: true, rank: 1 });
  assert.equal(on.stage, true);
  assert.equal(on.greet, STAGE_GREETING);
  assert.equal(on.greet.includes('Clear video'), false, 'the stage line does not add the blur note');
  assert.equal(on.stage_takeover_s, 12);
  assert.equal(pol({ stage: true, greet: 'Hello {names}.' }).greet, 'Hello {names}.');
  assert.equal(pol({ stage: true, greet: false }).greet, false);
  assert.equal(pol({ name: 'Mia' }).name, 'Mia');
});

test('takes an empty stage after stage_takeover_s, and not before', () => {
  const p = pol({ stage: true }), m = newMemory();
  let d = planStage(view(), m, 1000, p);
  assert.deepEqual(d.actions, []);
  assert.equal(d.note, 'waiting to take the stage');
  d = planStage(view(), m, 6999, p);
  assert.deepEqual(d.actions, []);
  d = planStage(view(), m, 7000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.set', on: true }]);
  assert.equal(d.note, 'taking a free stage spot');
});

test('a human already up: the bot takes the free spot beside them and never moves them', () => {
  const p = pol({ stage: true }), m = newMemory();
  const v = view({ on_stage: [human('sam', 'Sam')] });
  assert.deepEqual(planStage(v, m, 1000, p).actions, []);
  const d = planStage(v, m, 7000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.set', on: true }]);
  assert.equal(d.actions.some((a) => a.on === false), false);
  // The bot is up beside Sam and stays. It does not step down.
  const stay = planStage(view({ me_on: true, on_stage: [human('sam', 'Sam'), bot('me', 'Mia')] }), m, 8000, p);
  assert.deepEqual(stay.actions, []);
  assert.equal(stay.note, 'on stage');
});

test('a full stage of humans is logged once per stretch, then a free spot is taken', () => {
  const p = pol({ stage: true }), m = newMemory();
  const full = view({ seats: 2, on_stage: [human('a', 'Ann'), human('b', 'Ben')] });
  let d = planStage(full, m, 1000, p);
  assert.deepEqual(d.actions, []);
  assert.equal(d.log, 'stage full of humans');
  d = planStage(full, m, 4000, p);
  assert.equal(d.log, null, 'one line for this stretch');
  assert.deepEqual(d.actions, []);
  const gap = view({ seats: 2, on_stage: [human('a', 'Ann')] });
  d = planStage(gap, m, 5000, p);
  assert.equal(d.log, null);
  assert.deepEqual(d.actions, []);
  assert.equal(d.note, 'waiting to take the stage');
  d = planStage(gap, m, 11000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.set', on: true }]);
  // A later stretch, the humans fill it again: say so again.
  d = planStage(full, m, 12000, p);
  assert.equal(d.log, 'stage full of humans');
});

test('the wait is continuous, and the lower rank takes the spot first', () => {
  const m = newMemory();
  const p0 = pol({ stage: true, rank: 0 });
  planStage(view(), m, 0, p0);
  planStage(view({ on_stage: [bot('sib', 'Leo')], me_on: false }), m, 3000, p0);   // a bot appeared: the wait restarts
  const again = planStage(view(), m, 4000, p0);
  assert.deepEqual(again.actions, []);
  assert.deepEqual(planStage(view(), m, 9999, p0).actions, []);
  assert.deepEqual(planStage(view(), m, 10000, p0).actions, [{ op: 'stage.set', on: true }]);
  const lead = newMemory(), sib = newMemory();
  const empty = view();
  planStage(empty, lead, 0, pol({ stage: true, rank: 0 }));
  planStage(empty, sib, 0, pol({ stage: true, rank: 1 }));
  assert.deepEqual(planStage(empty, lead, 6000, pol({ stage: true, rank: 0 })).actions, [{ op: 'stage.set', on: true }]);
  assert.deepEqual(planStage(empty, sib, 6000, pol({ stage: true, rank: 1 })).actions, [], 'rank 1 waits 12 s');
  assert.deepEqual(planStage(empty, sib, 12000, pol({ stage: true, rank: 1 })).actions, [{ op: 'stage.set', on: true }]);
});

test('a sibling takes the stage when the staged bot is gone', () => {
  const p = pol({ stage: true, rank: 1 }), m = newMemory();
  const up = view({ on_stage: [bot('mia', 'Mia')] });
  assert.deepEqual(planStage(up, m, 1000, p).actions, []);
  assert.equal(planStage(up, m, 1000, p).note, 'a bot holds the stage');
  const gone = view({ on_stage: [human('sam', 'Sam')] });
  assert.deepEqual(planStage(gone, m, 2000, p).actions, []);
  assert.deepEqual(planStage(gone, m, 14000, p).actions, [{ op: 'stage.set', on: true }]);
});

test('stage.get: a human beside us is not a bot; an admin sibling is, even with a cut id', () => {
  const v = stageView(
    { me: 'me', host: true, people: [person('sam', 'Sam', null), person('sibling-id-long', 'Leo', null, { admin: true })] },
    { seats: 5, bot_on_stage: false, on_stage: [{ id: 'sam', name: 'Sam', bot: false }, { id: 'sibling-id-l', name: 'Leo', bot: false }] },
  );
  assert.equal(v.ok, true);
  assert.equal(v.on_stage[0].bot, false);
  assert.equal(v.on_stage[1].bot, true, 'the page cuts the id to 12; the admin flag still matches');
  assert.equal(v.me_on, false);
  const mine = stageView({ me: 'me', host: true, people: [] }, { seats: 5, bot_on_stage: true, on_stage: [{ id: 'me', name: 'Mia', bot: true }] });
  assert.equal(mine.me_on, true);
  assert.equal(mine.on_stage[0].bot, true);
});

test('the greeting is only from the staged bot, by first name, and names the sound mix', () => {
  const line = greetingText(STAGE_GREETING, ['Sam Smith', 'Ana Lopez'].map(firstName), 'Mia');
  assert.equal(line.startsWith('Hi Sam and Ana, welcome to GifOS!'), true, line);
  assert.match(line, /I'm Mia, a bot/);
  assert.match(line, /My row/);
  assert.match(line, /The stadium/);
  assert.match(line, /Sound mix/);
  assert.equal(line.includes('Row volume'), false);
  assert.equal(firstName('Sam Smith'), 'Sam');
  const p = pol({ stage: true });
  const m = Object.assign(newMemory(), { credLoaded: true });
  const at = (people, me_on) => held(people, { stage: { me_on } });
  plan(at([{ id: 'x', name: 'Old Person' }], true), p, m, 1000);
  plan(at([{ id: 'x', name: 'Old Person' }, { id: 's', name: 'Sam Smith' }], true), p, m, 2000);
  let r = plan(at([{ id: 'x', name: 'Old Person' }, { id: 's', name: 'Sam Smith' }], true), p, m, 12000);
  assert.deepEqual(r.greet, ['Sam Smith']);
  assert.match(greetingText(p.greet, r.greet.map(firstName), 'Mia'), /^Hi Sam, welcome to GifOS! I'm Mia, a bot/);
  // Off the stage: no greeting, including a lead who is not up.
  const off = Object.assign(newMemory(), { credLoaded: true });
  plan(at([{ id: 'x', name: 'Old' }], false), p, off, 1000);
  plan(at([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ana' }], false), p, off, 2000);
  assert.equal(plan(at([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ana' }], false), p, off, 30000).greet, null);
  // A co-admin beside the lead on the Stage does NOT greet (one greeter, never two bots welcoming the same person).
  const co = Object.assign(newMemory(), { credLoaded: true });
  const sib = [{ id: 'mia', name: 'Mia', admin: true }];
  const pass = (people, me_on) => held(people, { subscription: { held: true }, stage: { me_on, other_on: true } });
  plan(pass(sib, true), pol({ stage: true, rank: 1 }), co, 1000);
  plan(pass(sib.concat([{ id: 'a', name: 'Ana' }]), true), pol({ stage: true, rank: 1 }), co, 2000);
  r = plan(pass(sib.concat([{ id: 'a', name: 'Ana' }]), true), pol({ stage: true, rank: 1 }), co, 12000);
  assert.equal(r.role, 'coadmin');
  assert.equal(r.greet, null);
});

test('a person is greeted once: a rejoin or embed reload (new seat id, same name) is not greeted again', () => {
  const p = pol({ stage: true });
  const m = Object.assign(newMemory(), { credLoaded: true });
  const at = (people) => held(people, { stage: { me_on: true } });
  const base = [{ id: 'x', name: 'Old' }];
  plan(at(base), p, m, 1000);
  plan(at(base.concat([{ id: 'e1', name: 'Embed Eve' }])), p, m, 2000);
  assert.deepEqual(plan(at(base.concat([{ id: 'e1', name: 'Embed Eve' }])), p, m, 13000).greet, ['Embed Eve']);
  // she re-enters four times with a new seat id each time
  let t = 30000;
  for (const id of ['e2', 'e3', 'e4', 'e5']) {
    plan(at(base.concat([{ id, name: 'Embed Eve' }])), p, m, t);
    assert.equal(plan(at(base.concat([{ id, name: 'Embed Eve' }])), p, m, t + 15000).greet, null, id);
    t += 40000;
  }
  // a different person is still greeted
  plan(at(base.concat([{ id: 'n1', name: 'Nia' }])), p, m, t);
  assert.deepEqual(plan(at(base.concat([{ id: 'n1', name: 'Nia' }])), p, m, t + 15000).greet, ['Nia']);
});

test('hands are first-raised first-served, one at a time, and not when the stage is full', () => {
  const people = [person('b', 'Bob', 20), person('c', 'Cy', 10), person('a', 'Ana', 10), person('me', 'Mia', 1, { bot: true }), person('leo', 'Leo', 2, { admin: true })];
  assert.deepEqual(queueHands(people, { me: 'me', on: [] }).map((q) => q.id), ['a', 'c', 'b']);
  const p = pol({ stage: true }), m = newMemory();
  const up = view({
    me_on: true,
    on_stage: [bot('me', 'Mia')],
    people: [person('a', 'Ana', 10), person('b', 'Bob', 20)],
  });
  let d = planStage(up, m, 1000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.grant', person_id: 'a', on: true }]);
  assert.equal(m.promoted.id, 'a');
  d = planStage(up, m, 2000, p);
  assert.deepEqual(d.actions, [], 'Bob waits until Ana is done');
  const full = view({ me_on: true, seats: 2, on_stage: [bot('me', 'Mia'), human('x', 'Xi')], people: [person('a', 'Ana', 10)] });
  assert.deepEqual(planStage(full, newMemory(), 1000, p).actions, []);
});

test('done: thanks, lowered hand, idle, max, left; then the next hand', () => {
  const p = pol({ stage: true });
  const base = () => view({ me_on: true, on_stage: [bot('me', 'Mia'), human('a', 'Ana')], people: [person('a', 'Ana', null), person('b', 'Bob', 50)] });
  // Thanks, before she is up, hand stamp unchanged: she is not called straight back; Bob is.
  let m = newMemory();
  m.promoted = { id: 'a', name: 'Ana Lopez', since: 0, lastSpoke: 0, arrived: false, saidDone: false };
  m.onStage = true;
  const up = view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('a', 'Ana Lopez', 5), person('b', 'Bob', 50)] });
  assert.equal(noteLine(m, { from: 'Sam', text: 'thanks', at: 1000 }, p).answer, false);
  assert.equal(m.promoted.saidDone, false);
  assert.equal(noteLine(m, { from: 'Ana Lopez', text: 'ok, thanks!', at: 1000 }, p).answer, false);
  assert.equal(m.promoted.saidDone, true);
  let d = planStage(up, m, 1000, p);
  assert.equal(d.note, 'thanks');
  assert.equal(d.thanks, thanksLine('Ana Lopez'));
  assert.match(d.thanks, /^Thanks, Ana!/);
  assert.deepEqual(d.actions[0], { op: 'stage.grant', person_id: 'a', on: false });
  assert.deepEqual(d.actions[1], { op: 'stage.grant', person_id: 'b', on: true });
  assert.equal(m.promoted.id, 'b');
  // Still on the stage when they finish: thank them and wait until the spot is free.
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: true };
  d = planStage(base(), m, 1000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.grant', person_id: 'a', on: false }]);
  assert.equal(m.promoted, null);
  d = planStage(view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('b', 'Bob', 50)] }), m, 2000, p);
  assert.deepEqual(d.actions, [{ op: 'stage.grant', person_id: 'b', on: true }]);
  // Hand down before they arrive: dropped, and it is not the idle clock.
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 1000, lastSpoke: 1000, arrived: false, saidDone: false };
  d = planStage(view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('a', 'Ana', null)] }), m, 5000, p);
  assert.equal(d.note, 'hand');
  assert.equal(d.actions[0].on, false);
  // Still walking up, hand up, under 20 s: not done.
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 1000, lastSpoke: 1000, arrived: false, saidDone: false };
  d = planStage(view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('a', 'Ana', 3)] }), m, 1000 + 19999, p);
  assert.equal(d.thanks, null);
  assert.equal(m.promoted.id, 'a');
  d = planStage(view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('a', 'Ana', 3)] }), m, 1000 + 20000, p);
  assert.equal(d.note, 'absent');
  // Idle and max, once they are up. A lowered hand on the stage is the step-up, not goodbye.
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false };
  d = planStage(base(), m, 44999, p);
  assert.equal(d.thanks, null);
  d = planStage(base(), m, 45000, p);
  assert.equal(d.note, 'idle');
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 0, lastSpoke: 200000, arrived: true, saidDone: false };
  d = planStage(base(), m, 239999, p);
  assert.equal(d.thanks, null, 'hand down on stage is not done');
  d = planStage(base(), m, 240000, p);
  assert.equal(d.note, 'max');
  // Left the room.
  m = newMemory();
  m.promoted = { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false };
  d = planStage(view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('b', 'Bob', null)] }), m, 1000, p);
  assert.equal(d.note, 'left');
  assert.equal(d.actions[0].person_id, 'a');
  assert.equal(d.actions[0].on, false);
});

test('chat from anyone but the promoted person is not answered; a done line is not either', () => {
  const p = pol({ stage: true });
  const m = newMemory();
  m.onStage = true;
  m.promoted = { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false };
  assert.equal(shouldAnswer(m, { from: 'Sam', text: 'What is GifOS?' }), false);
  assert.equal(noteLine(m, { from: 'Sam', text: 'What is GifOS?', at: 5 }, p).answer, false);
  assert.equal(m.promoted.lastSpoke, 0, 'Sam does not refresh the idle clock');
  assert.equal(noteLine(m, { from: 'Ana', text: 'What is GifOS?', at: 5 }, p).answer, true);
  assert.equal(m.promoted.lastSpoke, 5);
  assert.equal(shouldAnswer({ onStage: false, promoted: m.promoted }, { from: 'Ana', text: 'hi' }), false);
  assert.equal(shouldAnswer({ onStage: true, promoted: null }, { from: 'Ana', text: 'hi' }), false);
  assert.equal(noteLine(m, { from: 'Ana', text: "that's all", at: 9 }, p).answer, false);
  assert.equal(m.promoted.saidDone, true);
});

test('done words match the phrase, not a longer word', () => {
  const m = () => ({ onStage: true, promoted: { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false } });
  const p = pol({ stage: true });
  for (const w of ['thanks', 'thank you', 'bye', 'goodbye', "that's all", 'thats all']) {
    const mem = m();
    assert.equal(noteLine(mem, { from: 'Ana', text: 'Ok ' + w + '!', at: 1 }, p).answer, false, w);
    assert.equal(mem.promoted.saidDone, true, w);
  }
  const stay = m();
  assert.equal(noteLine(stay, { from: 'Ana', text: 'a thankless remark', at: 1 }, p).answer, true);
  assert.equal(stay.promoted.saidDone, false);
});

test('stage off: the lead still greets, planStage does nothing, and the handler hears everyone', async () => {
  const p = pol();
  assert.equal(p.stage, false);
  const m = Object.assign(newMemory(), { credLoaded: true });
  plan(held([{ id: 'x', name: 'Old' }]), p, m, 1000);
  plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada Lovelace' }]), p, m, 2000);
  const r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada Lovelace' }]), p, m, 12000);
  assert.equal(r.role, 'lead');
  assert.deepEqual(r.greet, ['Ada Lovelace']);
  assert.equal(greetingText(p.greet, r.greet), greetingText(defaultGreeting(false), ['Ada Lovelace']));
  const mem = newMemory();
  mem.onStage = true;
  assert.deepEqual(planStage(view({ me_on: false }), mem, 99999, p).actions, []);
  assert.equal(mem.onStage, true, 'stage off does not touch stage memory');
  const seen = await hear({}, { role: 'lead' }, [
    { speaker: 'Sam', text: 'hi' },
    { speaker: 'Ana', text: 'hello' },
  ]);
  assert.deepEqual(seen, ['Sam', 'Ana']);
});

test('the handler wrapper answers only the promoted person when stage is on', async () => {
  const seen = await hear({ stage: true }, {
    onStage: true,
    promoted: { id: 'a', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false },
  }, [
    { speaker: 'Sam', text: 'What is GifOS?' },
    { speaker: 'Ana', text: 'What is GifOS?' },
    { speaker: 'Ana', text: 'thanks' },
  ]);
  assert.deepEqual(seen, ['Ana']);
});

test('a tick with stage on takes a free spot beside a human; stage off never reads the stage', async () => {
  const ops = [];
  const ctx = tickCtx((op, args) => {
    ops.push({ op, args });
    if (op === 'guard.state') return {
      supported: true, seated: true, host: true, me: 'me', people: [person('sam', 'Sam', null)], blur_all: null,
    };
    if (op === 'stage.get') return { seats: 5, bot_on_stage: false, on_stage: [{ id: 'sam', name: 'Sam', bot: false }] };
    return {};
  });
  const g = new RoomGuard(ctx, pol({ stage: true, mode: 'admin', host_password: 'x', greet: false, stage_takeover_s: 0, credentials: '' }));
  await g.tick();
  assert.ok(ops.some((o) => o.op === 'stage.get'));
  const set = ops.find((o) => o.op === 'stage.set');
  assert.deepEqual(set && set.args, { on: true });
  assert.equal(ops.some((o) => o.op === 'stage.grant'), false, 'Sam stays; nobody is granted off');
  const quiet = [];
  const g2 = new RoomGuard(tickCtx((op) => {
    quiet.push(op);
    if (op === 'stage.get') throw new Error('stage off must not read the stage');
    return { supported: true, seated: true, host: true, me: 'me', people: [], blur_all: null };
  }), pol({ mode: 'admin', host_password: 'x', greet: false, credentials: '' }));
  await g2.tick();
  assert.equal(quiet.includes('stage.get'), false);
});

test('guard.state copies handQueue when the page has it, and omits hand when it does not', async () => {
  const withHands = frame();
  withHands.w.__gifosVideo.handQueue = () => [{ id: 'p1', name: 'Ada', t: 1234 }];
  let r = await run(withHands, 'guard.state', { want: '' });
  assert.equal(r.v.people.find((p) => p.id === 'p1').hand, 1234);
  assert.equal(r.v.people.find((p) => p.id === 'p2').hand, null);
  const bare = frame();
  r = await run(bare, 'guard.state', { want: '' });
  assert.equal('hand' in r.v.people[0], false);
});

function tickCtx(room) {
  const rows = new Map();
  return {
    botName: 'Mia', emit: () => {}, holdSecret: () => {},
    meetings: { get: (id) => rows.get(id) || null },
    holdSeat: (id, f) => { rows.set(id, Object.assign({}, rows.get(id), f)); return rows.get(id); },
    joinByLink: async () => { const meeting = { meeting_id: 'm1', room: 'r', state: 'live', session_id: 'mt_1' }; rows.set('m1', meeting); return { meeting }; },
    bot: { room: async (sid, op, args) => room(op, args) },
  };
}

async function hear(extra, mem, rows) {
  const policy = pol(Object.assign({ mode: 'admin', host_password: 'x', greet: false, credentials: '' }, extra));
  const seen = [];
  let fn = null;
  const ctx = { botName: 'Mia', ourNames: () => ['Mia'], emit: () => {}, holdSecret: () => {}, transcript: { onLine(f) { fn = f; return () => {}; } } };
  const g = new RoomGuard(ctx, policy);
  g.meetingId = 'm1';
  g.handler = (msg) => { seen.push(msg.from); };
  Object.assign(g.mem, mem);
  g.hookLines();
  for (const row of rows) fn({ meeting_id: 'm1', speaker: row.speaker, text: row.text, kind: 'chat', ts: 1 });
  await new Promise((r) => setImmediate(r));
  return seen;
}

function el(id, extra = {}) {
  return { id, style: { display: '' }, value: '', disabled: false, classList: { contains: () => false }, dataset: {}, ...extra };
}
function frame() {
  const ids = { capnote: el('capnote'), capbtn: el('capbtn'), pwbtn: el('pwbtn'), blurall: el('blurall', { style: { display: 'none' } }), 'pw-modal': el('pw-modal', { style: { display: 'none' } }) };
  const w = {
    document: { getElementById: (id) => ids[id] || null },
    atob: (b) => Buffer.from(b, 'base64').toString('binary'),
    GifOS: { meetSubs: { useFile: async () => ({ status: 'ACTIVE' }), meeting: () => null, enabled: () => true } },
    __gifosVideo: {
      debugDump: () => ({ me: { peer: 'me', state: 3 }, participants: 2 }),
      hasAdmin: () => true, amAdmin: () => true, roomPw: () => '',
      rosterIdsNow: () => ['p1', 'p2'], nameOf: (pid) => (pid === 'p1' ? 'Ada' : 'Bea'), adminsHere: () => [],
    },
  };
  return { w, doc: { querySelectorAll: () => [{ getAttribute: () => 's1', contentWindow: w }] } };
}
async function run(fr, op, args) {
  const saved = globalThis.document;
  globalThis.document = fr.doc;
  try { return await roomPageOp({ id: 's1', op, args, oldSite: 'old', waitMs: 50 }); }
  finally { globalThis.document = saved; }
}

test('promoted is matched by seat id: a second person with the same name is not answered', () => {
  const p = pol({ stage: true });
  const m = newMemory();
  m.onStage = true;
  m.names = ['Ana', 'Ana', 'Sam'];
  m.promoted = { id: 'aaaaaaaaaaaa1', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false };
  assert.equal(shouldAnswer(m, { from: 'Ana', fromId: 'bbbbbbbbbbbb2', text: 'What is GifOS?' }), false);
  assert.equal(noteLine(m, { from: 'Ana', fromId: 'bbbbbbbbbbbb2', text: 'What is GifOS?', at: 7 }, p).answer, false);
  assert.equal(m.promoted.lastSpoke, 0, 'the other Ana does not refresh the idle clock');
  assert.equal(shouldAnswer(m, { from: 'Ana', fromId: 'aaaaaaaaaaaa1', text: 'What is GifOS?' }), true);
  assert.equal(shouldAnswer(m, { from: 'Ana', fromId: 'aaaaaaaaaaaa', text: 'hi' }), true, 'a 12-char id prefix matches');
  assert.equal(noteLine(m, { from: 'Ana', fromId: 'bbbbbbbbbbbb2', text: 'thanks', at: 8 }, p).answer, false);
  assert.equal(m.promoted.saidDone, false, 'the other Ana saying thanks does not end the session');
});

test('a line with no id is matched by name only while the name is unique', () => {
  const m = newMemory();
  m.onStage = true;
  m.promoted = { id: 'a1', name: 'Ana', since: 0, lastSpoke: 0, arrived: true, saidDone: false };
  m.names = ['Ana', 'Sam'];
  assert.equal(shouldAnswer(m, { from: 'Ana', text: 'hi' }), true);
  m.names = ['Ana', 'Ana', 'Sam'];
  assert.equal(shouldAnswer(m, { from: 'Ana', text: 'hi' }), false);
  assert.equal(shouldAnswer(m, { from: 'Ana', fromId: '', text: 'hi' }), false);
});

test('first-line grace: a promoted person gets stage_first_s from the step-up to say something, then stage_idle_s between lines', () => {
  const p = pol({ stage: true });
  const m = newMemory();
  m.onStage = true;
  const walking = view({ me_on: true, on_stage: [bot('me', 'Mia')], people: [person('a', 'Ana', 3)] });
  const up = view({ me_on: true, on_stage: [bot('me', 'Mia'), human('a', 'Ana')], people: [person('a', 'Ana', null)] });
  let d = planStage(walking, m, 0, p);
  assert.deepEqual(d.actions, [{ op: 'stage.grant', person_id: 'a', on: true }]);
  assert.equal(m.promoted.spoke, false);
  planStage(up, m, 10000, p);
  assert.equal(m.promoted.arrivedAt, 10000, 'the grace starts at the step-up');
  d = planStage(up, m, 10000 + 119999, p);
  assert.equal(d.thanks, null, 'no idle before the first line inside the grace (old rule ended it at 45 s)');
  assert.equal(m.promoted.id, 'a');
  assert.equal(noteLine(m, { from: 'Ana', fromId: 'a', text: 'What is GifOS?', at: 125000 }, p).answer, true);
  assert.equal(m.promoted.spoke, true);
  d = planStage(up, m, 125000 + 44999, p);
  assert.equal(d.thanks, null);
  d = planStage(up, m, 125000 + 45000, p);
  assert.equal(d.note, 'idle', 'after the first line the usual idle clock runs');
  const q = newMemory();
  q.onStage = true;
  planStage(walking, q, 0, p);
  planStage(up, q, 5000, p);
  d = planStage(up, q, 5000 + 120000, p);
  assert.equal(d.note, 'idle', 'silent for the whole grace: back to the row');
});

// Two siblings in one room, each with its own memory, ticking as the guard does (3 s, half a tick apart). `hold` is the
// seat that holds the meeting's right, so it leads. A seat reads the room, plans, and its stage.set lands at once.
function pairRoom({ seats = 5, humans = [], refuse = null } = {}) {
  const w = { now: 0, hold: null, people: [], up: humans.map((h) => h.id), greeted: [], moves: [], bots: {} };
  w.join = (id, rank) => { w.bots[id] = { id, rank, p: pol({ stage: true, rank }), m: Object.assign(newMemory(), { credLoaded: true, role: 'waiting' }) }; };
  w.leave = (id) => { delete w.bots[id]; w.up = w.up.filter((x) => x !== id); if (w.hold === id) w.hold = null; };
  const tick = (b) => {
    const bots = Object.values(w.bots).map((x) => ({ id: x.id, name: x.id, admin: true, holds: w.hold === x.id, hold_since: 1 }));
    const all = bots.concat(humans, w.people);
    const st = held(all, { me: b.id, subscription: { held: w.hold === b.id }, holds_known: true, hold: { since: 1 }, retake: true });
    const v = stageView(st, { seats, bot_on_stage: w.up.includes(b.id), on_stage: w.up.map((id) => ({ id, name: id, bot: id === b.id })) }, b.id);
    st.stage = { me_on: v.me_on, other_on: v.other_on };
    const r = plan(st, b.p, b.m, w.now);
    for (const a of r.actions) if (a.op === 'guard.retake' && !w.hold) w.hold = b.id;
    for (const n of r.greet || []) w.greeted.push({ by: b.id, name: n, at: w.now });
    for (const a of planStage(v, b.m, w.now, b.p).actions) {
      if (a.op !== 'stage.set' || (a.on && (w.up.length >= seats || refuse === b.id))) continue;
      w.moves.push(b.id + (a.on ? ' up' : ' down'));
      w.up = w.up.filter((x) => x !== b.id).concat(a.on ? [b.id] : []);
    }
  };
  w.run = (s) => {
    for (const end = w.now + s * 1000; w.now < end; w.now += 1500) {
      const b = Object.values(w.bots).sort((x, y) => x.rank - y.rank)[(w.now / 1500) % 2];
      if (b) tick(b);
    }
  };
  w.guest = (name) => w.people.push({ id: 'g-' + name, name, admin: false });
  w.by = (name) => w.greeted.filter((g) => g.name === name).map((g) => g.by);
  return w;
}

for (const [first, second] of [['Leo', 'Mia'], ['Mia', 'Leo']]) {
  const rank = { Mia: 0, Leo: 1 };
  test('both bots move at once, ' + first + ' takes the Stage and ' + second + ' then leads: the lead comes on, the other steps down, everybody is greeted', () => {
    const w = pairRoom();
    w.join(first, rank[first]); w.run(15);
    assert.deepEqual(w.up, [first]);
    w.join(second, rank[second]); w.guest('Ann'); w.hold = second; w.run(60);
    assert.deepEqual(w.up, [second]);
    assert.deepEqual(w.moves, [first + ' up', second + ' up', first + ' down'], 'one is always up, and nobody moves twice');
    w.guest('Ben'); w.run(30);
    assert.deepEqual(w.by('Ann'), [first], 'who sat down on its watch is greeted by the one that was up, once');
    assert.deepEqual(w.by('Ben'), [second]);
  });

  test('the lead ' + second + ' dies while the co-admin ' + first + ' is on the Stage: ' + first + ' greets all along', () => {
    const w = pairRoom({ refuse: second });
    w.join(first, rank[first]); w.run(15);
    w.join(second, rank[second]); w.hold = second; w.run(30);
    w.guest('Ann'); w.run(30);
    assert.deepEqual(w.up, [first], 'a lead that cannot come on leaves the co-admin up');
    assert.deepEqual(w.by('Ann'), [first]);
    w.guest('Ben'); w.leave(second); w.run(90);
    assert.equal(w.hold, first);
    w.guest('Cat'); w.run(30);
    assert.deepEqual([w.by('Ann'), w.by('Ben'), w.by('Cat')], [[first], [first], [first]]);
    assert.deepEqual(w.moves, [first + ' up']);
  });
}

test('a Stage full of people: the lead cannot come on, the co-admin up there greets; a spot frees and they change over', () => {
  const w = pairRoom({ seats: 2, humans: [person('sam', 'Sam')] });
  w.join('Leo', 1); w.run(15); w.join('Mia', 0); w.hold = 'Mia'; w.run(30);
  w.guest('Ann'); w.run(30);
  assert.deepEqual(w.by('Ann'), ['Leo']);
  assert.deepEqual(w.up, ['sam', 'Leo'], 'Sam is never moved');
  w.up = ['Leo']; w.run(60);
  assert.deepEqual(w.up, ['Mia']);
});

test('a lead that is only passing moves nobody', () => {
  const w = pairRoom();
  w.join('Leo', 1); w.run(15); w.join('Mia', 0);
  for (let i = 0; i < 5; i++) { w.hold = 'Mia'; w.run(3); w.hold = 'Leo'; w.run(12); }
  assert.deepEqual(w.moves, ['Leo up']);
});

test('a co-admin finishes with the person it brought up before it steps down, and calls no further hand', () => {
  const p = pol({ stage: true, rank: 1 }), m = Object.assign(newMemory(), { role: 'coadmin' });
  const ana = person('ana', 'Ana', 5);
  planStage(view({ me_on: true, on_stage: [bot('me', 'Leo')], people: [ana] }), m, 0, p);
  assert.equal(m.promoted.id, 'ana');
  const both = [bot('me', 'Leo'), bot('mia', 'Mia'), human('ana', 'Ana')];
  assert.deepEqual(planStage(view({ me_on: true, on_stage: both, people: [person('ana', 'Ana', null)] }), m, 20000, p).actions, []);
  m.promoted.saidDone = true;
  const after = view({ me_on: true, on_stage: both.slice(0, 2), people: [person('ana', 'Ana', null), person('ben', 'Ben', 9)] });
  assert.deepEqual(planStage(after, m, 23000, p).actions, [{ op: 'stage.grant', person_id: 'ana', on: false }]);
  assert.deepEqual(planStage(after, m, 26000, p).actions, []);
  assert.deepEqual(planStage(after, m, 38000, p).actions, [{ op: 'stage.set', on: false }]);
});

test('a change-over greets every arrival once, whenever they sat down', () => {
  const by = {};
  for (let at = 0; at <= 60; at += 1.5) {
    const w = pairRoom();
    w.join('Leo', 1); w.run(15); w.join('Mia', 0); w.hold = 'Mia';
    w.run(at); w.guest('Ann'); w.run(75);
    const n = w.by('Ann').length;
    assert.ok(n >= 1, 'nobody greeted Ann, who sat down ' + at + ' s after the lead came');
    by[n] = (by[n] || 0) + 1;
    assert.deepEqual(w.up, ['Mia']);
  }
  assert.ok(!by[3] && (by[2] || 0) <= 2, 'twice only in the tick the lead comes on: ' + JSON.stringify(by));
});

test('the lead goes while its co-admin is still stepping down: the co-admin goes on and nobody is lost', () => {
  for (let at = 0; at <= 45; at += 1.5) {
    const w = pairRoom();
    w.join('Leo', 1); w.run(15); w.join('Mia', 0); w.hold = 'Mia'; w.run(at);
    w.guest('Ann'); w.run(4.5); w.leave('Mia'); w.run(120);
    assert.deepEqual(w.up, ['Leo']);
    assert.ok(w.by('Ann').length >= 1, 'lost at ' + at);
  }
});
