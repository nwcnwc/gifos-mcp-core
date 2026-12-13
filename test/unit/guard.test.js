// The guard's decisions (src/guard.js plan) over the room states the bot's seat reads (room.js guard.state), and the
// guard.* page ops against a fake GifOS 0.9.26 meeting frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, normalizePolicy, newMemory, greetingText, GREETING, defaultGreeting } from '../../src/guard.js';
import { roomPageOp, ROOM_OPS } from '../../src/room.js';

// Siblings have their own names; a visitor may take any name, a sibling's too.
const B1 = 'Welcome Bot 1', B2 = 'Welcome Bot 2';
const pol = (o) => normalizePolicy(Object.assign({ link: 'https://gifos.app/meet#room=welcome', credentials: '/x/sub.gif' }, o || {}), '/');
const st = (o) => Object.assign({ supported: true, seated: true, participants: 3, me: 'me', admin_room: false, host: false,
  capture: { on: false, mine: false, can_take: false }, password_set: false, password_ok: true, locked_out: false,
  subscription: null, blur_all: { offered: false, on: false }, people: [] }, o || {});
const ops = (p) => p.actions.map((a) => a.op);

test('policy: an open room needs credentials, a room with a host needs its password; defaults keep no password', () => {
  assert.throws(() => normalizePolicy({ link: 'https://gifos.app/meet#room=x' }), /credentials/);
  assert.throws(() => normalizePolicy({ link: 'https://gifos.app/meet/x', mode: 'admin' }), /host_password/);
  const p = pol();
  assert.equal(p.password, null); assert.equal(p.blur_all, true); assert.equal(p.vote_out, undefined, 'no ban list: removing someone is a password'); assert.equal(p.greet, defaultGreeting(true)); assert.equal(p.rank, 0);
  assert.equal(pol({ password: 'abc' }).password, 'abc');
  assert.equal(pol({ greet: false }).greet, false);
  assert.ok(!/18\+/.test(GREETING) && !GREETING.includes('Clear video'), 'the base greeting is neutral');
  assert.ok(pol().greet.includes('Clear video is disabled.'), 'blur_all (default): the greeting says clear video is off');
  assert.ok(!pol({ blur_all: false }).greet.includes('Clear video'), 'no blur_all: it would not be true');
  assert.equal(pol({ greet: 'Hi {names}, chess today.' }).greet, 'Hi {names}, chess today.', 'an operator text replaces the default');
});

test('an open room nobody holds: rank 0 loads the credentials, then takes the room, then clears a password', () => {
  const p = pol(), m = newMemory();
  let r = plan(st(), p, m, 1000);
  assert.deepEqual(ops(r), ['guard.credentials']); assert.equal(r.role, 'taking');
  r = plan(st({ capture: { on: false, mine: false, can_take: true } }), p, m, 2000);
  assert.deepEqual(ops(r), ['guard.capture']);
  r = plan(st({ capture: { on: false, mine: false, can_take: true }, password_set: true }), p, m, 3000);
  assert.deepEqual(ops(r), ['guard.password'], 'no second tap inside 8 s; the password is cleared');
  assert.equal(r.actions[0].args.value, '');
});

test('rank 1 waits a minute before taking a room nobody holds', () => {
  const p = pol({ rank: 1 }), m = newMemory();
  assert.deepEqual(ops(plan(st(), p, m, 1000)), []);
  assert.deepEqual(ops(plan(st(), p, m, 30000)), []);
  assert.deepEqual(ops(plan(st(), p, m, 62000)), ['guard.credentials']);
});

test('the lead (holds the ticket) clears any password at once and keeps a set one', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const held = { capture: { on: true, mine: true }, subscription: { held: true } };
  let r = plan(st(Object.assign({ password_set: true, password_ok: false }, held)), pol(), m, 1000);
  assert.equal(r.role, 'lead'); assert.deepEqual(ops(r), ['guard.password']); assert.equal(r.actions[0].args.value, '');
  const m2 = Object.assign(newMemory(), { credLoaded: true });
  r = plan(st(Object.assign({ password_set: true, password_ok: false }, held)), pol({ password: 'keep-me-1' }), m2, 1000);
  assert.deepEqual(ops(r), ['guard.password']); assert.equal(r.actions[0].args.value, 'keep-me-1');
  r = plan(st(Object.assign({ password_set: true, password_ok: true }, held)), pol({ password: 'keep-me-1' }), m2, 9000);
  assert.deepEqual(ops(r), [], 'the right password is left alone');
});

test('a stranger holds the room: the bot waits, no actions', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const r = plan(st({ capture: { on: true, mine: false }, password_set: true }), pol(), m, 1000);
  assert.equal(r.role, 'held-by-other'); assert.deepEqual(ops(r), []); assert.ok(r.events.some((e) => e.type === 'guard.taken'));
});

test('siblings: the co-admin fixes the password only if the lead has not, and takes the ticket back when the lead is gone', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const co = (o) => st(Object.assign({ capture: { on: true, mine: true }, subscription: { held: false, moved: 'moved' }, people: [{ id: 'a', name: B1, admin: true }] }, o));
  let r = plan(co({ password_set: true }), pol({ rank: 1 }), m, 1000);
  assert.equal(r.role, 'coadmin'); assert.deepEqual(ops(r), [], 'the lead gets 6 s');
  r = plan(co({ password_set: true }), pol({ rank: 1 }), m, 8000);
  assert.deepEqual(ops(r), ['guard.password']);
  r = plan(co({ people: [] }), pol({ rank: 1 }), m, 30000);
  assert.deepEqual(ops(r), [], 'the lead seat gone 22 s: not yet');
  r = plan(co({ people: [] }), pol({ rank: 1 }), m, 8000 + 45000 + 20000 + 1000);
  assert.deepEqual(ops(r), ['guard.rejoin'], 'a fresh join takes the right back (an older page: leave and join)'); assert.ok(r.events.some((e) => e.type === 'guard.takeover'));
});

test('the lead greets newcomers once they have sat 10 s (not the people already there, not its sibling), batched', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const held = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  plan(held([{ id: 'x', name: 'Old' }]), pol(), m, 1000);
  // The sibling sits down as a guest and proves its key a few seconds later; it is never greeted.
  let r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada' }, { id: 'b', name: 'Bob' }, { id: 's', name: B2 }]), pol(), m, 20000);
  assert.equal(r.greet, null, 'newcomers settle 10 s first');
  r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada' }, { id: 'b', name: 'Bob' }, { id: 's', name: B2, admin: true }]), pol(), m, 26000);
  assert.equal(r.greet, null);
  r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada' }, { id: 'b', name: 'Bob' }, { id: 's', name: B2, admin: true }]), pol(), m, 30000);
  assert.deepEqual(r.greet, ['Ada', 'Bob'], 'the sibling (an admin by now) is not greeted');
  r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada' }, { id: 'c', name: 'Cy' }]), pol(), m, 35000);
  assert.equal(r.greet, null, 'Cy has not sat 10 s');
  r = plan(held([{ id: 'x', name: 'Old' }, { id: 'a', name: 'Ada' }, { id: 'c', name: 'Cy' }]), pol(), m, 40000);
  assert.equal(r.greet, null, 'slow mode: next greeting after 12 s');
  r = plan(held([{ id: 'c', name: 'Cy' }]), pol(), m, 45000);
  assert.deepEqual(r.greet, ['Cy']); assert.deepEqual(ops(r), []);
  // A visitor who takes the lead's own name is a visitor: greeted like anyone.
  r = plan(held([{ id: 'c', name: 'Cy' }, { id: 'v', name: B1 }]), pol(), m, 50000);
  r = plan(held([{ id: 'c', name: 'Cy' }, { id: 'v', name: B1 }]), pol(), m, 60000);
  assert.deepEqual(r.greet, [B1]);
  assert.equal(greetingText('Hi {names}!', ['Ada', 'Bob', 'Cy']), 'Hi Ada, Bob and Cy!');
  assert.equal(greetingText('Hi {names}!', ['see https://evil.example now']), 'Hi see  now!');
});

test('a staff pass: every sibling holds a ticket; the lowest rank present leads, the other is co-admin until its seat goes', () => {
  const pass = (people, o) => st(Object.assign({ capture: { on: true, mine: true }, subscription: { held: true }, people }, o));
  const mB = Object.assign(newMemory(), { credLoaded: true });
  const mA = Object.assign(newMemory(), { credLoaded: true });
  // B (rank 1) alone leads and greets.
  let r = plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), mB, 1000);
  assert.equal(r.role, 'lead');
  // A (rank 0) sits beside it: A leads, B is co-admin and does not greet.
  r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'a', name: B1, admin: true }, { id: 'n', name: 'Ned' }]), pol({ rank: 1 }), mB, 20000);
  assert.equal(r.role, 'coadmin'); assert.equal(r.greet, null); assert.deepEqual(ops(r), []);
  r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'b', name: B2, admin: true }]), pol({ rank: 0 }), mA, 20000);
  assert.equal(r.role, 'lead');
  // The co-admin fixes a password only when the lead has not, after 6 s.
  const there = [{ id: 'x', name: 'Old' }, { id: 'n', name: 'Ned' }, { id: 'a', name: B1, admin: true }];
  r = plan(pass(there, { password_set: true }), pol({ rank: 1 }), mB, 21000);
  assert.deepEqual(ops(r), []);
  r = plan(pass(there, { password_set: true }), pol({ rank: 1 }), mB, 28000);
  assert.deepEqual(ops(r), ['guard.password']);
  // A's seat goes: B leads at once, with no credentials reload, and does not greet people it already saw (Ned).
  r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), mB, 60000);
  assert.equal(r.role, 'lead'); assert.deepEqual(ops(r), []); assert.equal(r.greet, null);
  r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), mB, 70000);
  assert.deepEqual(r.greet, ['Zoe']);
  // The bot's own seat never counts as its sibling.
  r = plan(pass([{ id: 'me', name: B2, admin: true }]), pol({ rank: 1 }), Object.assign(newMemory(), { credLoaded: true }), 1000);
  assert.equal(r.role, 'lead');
});

// Seen live 2026-11-23 (both welcome bots after a restart): the meeting's right (a staff pass) moved to another meeting
// on both siblings; nobody led or greeted, and reloading the file every 30 s never took it back. A moved right comes
// back only with a fresh join of the room. The guard never asks which credential carries the right (the rights wall):
// rank 0 takes it back at once; a higher rank only once no sibling has been seen for a while, so two siblings never
// take one right from each other (a credential that lets only one session hold it would ping-pong).
test('a right that moved: rank 0 takes it back with a fresh join; a higher rank waits for the lead to be gone', () => {
  const lost = (people, cap, o) => st(Object.assign({ capture: cap || { on: true, mine: true }, subscription: { held: false, moved: 'moved' }, people }, o));
  const sib = [{ id: 'b', name: B2, admin: true }];
  const m0 = Object.assign(newMemory(), { credLoaded: true });
  let r = plan(lost(sib), pol({ rank: 0 }), m0, 1000);
  assert.equal(r.role, 'coadmin', 'no right here: not the lead yet');
  assert.deepEqual(ops(r), ['guard.rejoin'], 'an older page: leave and join the room again');
  assert.ok(r.events.some((e) => e.type === 'guard.retake'));
  r = plan(lost(sib), pol({ rank: 0 }), m0, 30000);
  assert.deepEqual(ops(r), [], 'one fresh join a minute');
  r = plan(lost(sib, null, { retake: true }), pol({ rank: 0 }), m0, 62000);
  assert.deepEqual(ops(r), ['guard.retake'], 'a page with guard.retake: the page joins this meeting again itself');
  const m1 = Object.assign(newMemory(), { credLoaded: true });
  r = plan(lost(sib, null, { retake: true }), pol({ rank: 1 }), m1, 1000);
  assert.deepEqual(ops(r), [], 'rank 1 beside a sibling: never takes the right from it');
  r = plan(lost([], null, { retake: true }), pol({ rank: 1 }), m1, 1000 + 45000 + 20000 + 1000);
  assert.deepEqual(ops(r), ['guard.retake'], 'the lead is gone: rank 1 takes the right back');
  assert.ok(r.events.some((e) => e.type === 'guard.takeover'));
  // The capture ran out too (nobody renewed it): still a fresh join, never a reload of the file.
  const m = Object.assign(newMemory(), { credLoaded: true });
  r = plan(lost([], { on: false, mine: false, can_take: false }, { retake: true }), pol({ rank: 1 }), m, 1000);
  assert.equal(r.role, 'taking'); assert.deepEqual(ops(r), ['guard.retake']);
  // Back with the right: rank 0 leads beside its sibling; rank 1 holding beside rank 0 is co-admin.
  assert.equal(plan(st({ capture: { on: true, mine: true }, subscription: { held: true }, people: sib }), pol({ rank: 0 }), m, 90000).role, 'lead');
  assert.equal(plan(st({ capture: { on: true, mine: true }, subscription: { held: true }, people: sib }), pol({ rank: 1 }), Object.assign(newMemory(), { credLoaded: true }), 90000).role, 'coadmin');
  // Any other word for where it went (kept, inactive...) is taken back the same way, one fresh join a minute.
  assert.deepEqual(ops(plan(st({ capture: { on: false, mine: false, can_take: false }, subscription: { held: false, moved: 'kept' }, people: [], retake: true }), pol({ rank: 0 }), Object.assign(newMemory(), { credLoaded: true }), 1000)), ['guard.retake']);
  // A revoked right is never asked for again.
  const mr = Object.assign(newMemory(), { credLoaded: true });
  assert.deepEqual(ops(plan(st({ capture: { on: true, mine: true }, subscription: { held: false, moved: 'revoked' }, people: [] }), pol({ rank: 0 }), mr, 1000)), []);
});

test('the plan never reads which credential carries the right (no via/pass/tier/paid in src/guard.js)', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../../src/guard.js', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(src, /\bsub\.(?:via|pass|tier|paid)\b|via\s*===?\s*['"]/);
});

test('siblings with different names: one key, one lead and one co-admin (pass and subscription)', () => {
  // Pass: both hold a ticket. Each sees the other as an admin seat (the page verified the shared key).
  const pass = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  const m0 = Object.assign(newMemory(), { credLoaded: true }), m1 = Object.assign(newMemory(), { credLoaded: true });
  assert.equal(plan(pass([{ id: 'w2', name: B2, admin: true }]), pol({ rank: 0 }), m0, 1000).role, 'lead');
  assert.equal(plan(pass([{ id: 'w1', name: B1, admin: true }]), pol({ rank: 1 }), m1, 1000).role, 'coadmin');
  // Subscription: one ticket. The holder leads; the other is co-admin and does not take the ticket while the lead sits.
  const sub = (held, people) => st({ capture: { on: true, mine: true }, subscription: { held, moved: held ? null : 'moved' }, people });
  const s0 = Object.assign(newMemory(), { credLoaded: true }), s1 = Object.assign(newMemory(), { credLoaded: true });
  assert.equal(plan(sub(true, [{ id: 'w2', name: B2, admin: true }]), pol({ rank: 0 }), s0, 1000).role, 'lead');
  for (const t of [1000, 60000, 120000]) {
    const r = plan(sub(false, [{ id: 'w1', name: B1, admin: true }]), pol({ rank: 1 }), s1, t);
    assert.equal(r.role, 'coadmin'); assert.deepEqual(ops(r), [], 'the lead sits: no takeover at ' + t);
  }
  // A room with a host: the other host seat holds the same host key; rank 0 leads.
  const hp = normalizePolicy({ link: 'https://gifos.app/meet/r/abc', mode: 'admin', host_password: 'host-pw' }, '/');
  assert.equal(plan(st({ host: true, people: [{ id: 'w2', name: B2, admin: true }] }), hp, newMemory(), 1000).role, 'lead');
  assert.equal(plan(st({ host: true, people: [{ id: 'w1', name: B1, admin: true }] }), { ...hp, rank: 1 }, newMemory(), 1000).role, 'coadmin');
});

test('security: a visitor with a sibling\'s NAME but not its key is not a sibling', () => {
  // Pass: rank 1 beside a visitor named like the lead still leads (the visitor is no admin), and greets it.
  const pass = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  const m = Object.assign(newMemory(), { credLoaded: true });
  let r = plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), m, 1000);
  for (const name of [B1, B2]) {
    r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'v', name }]), pol({ rank: 1 }), m, 2000);
    assert.equal(r.role, 'lead', 'a visitor named ' + name + ' does not make the bot step down');
  }
  r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'v', name: B1 }]), pol({ rank: 1 }), m, 13000);
  assert.deepEqual(r.greet, [B1], 'and is greeted as a visitor');
  // Subscription: a co-admin whose lead left takes the ticket back though a visitor sits there with the lead's name.
  const sub = (people) => st({ capture: { on: true, mine: true }, subscription: { held: false, moved: 'moved' }, people });
  const c = Object.assign(newMemory(), { credLoaded: true });
  plan(sub([{ id: 'w1', name: B1, admin: true }]), pol({ rank: 1 }), c, 1000);
  r = plan(sub([{ id: 'v', name: B1 }]), pol({ rank: 1 }), c, 1000 + 45000 + 20000 + 1000);
  assert.deepEqual(ops(r), ['guard.rejoin'], 'a fresh join takes the right back (an older page: leave and join)'); assert.ok(r.events.some((e) => e.type === 'guard.takeover'));
  // A host room: a visitor named like the host bot is no host.
  const hp = normalizePolicy({ link: 'https://gifos.app/meet/r/abc', mode: 'admin', host_password: 'host-pw', rank: 1 }, '/');
  assert.equal(plan(st({ host: true, people: [{ id: 'v', name: B1 }] }), hp, newMemory(), 1000).role, 'lead');
  // Before this bot is an admin, an admin seat is someone else's key (a stranger's capture): no sibling.
  const o = Object.assign(newMemory(), { credLoaded: true });
  r = plan(st({ capture: { on: true, mine: false }, people: [{ id: 'cap', name: B1, admin: true }] }), pol({ rank: 1 }), o, 1000);
  assert.equal(r.role, 'held-by-other'); assert.equal(o.siblingSeenAt, 0);
});

test('a lead that steps down and back up does not greet a sibling that came and went, nor anyone who left', () => {
  const pass = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  const m = Object.assign(newMemory(), { credLoaded: true });
  plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), m, 1000);                                   // lead alone
  plan(pass([{ id: 'x', name: 'Old' }, { id: 'w1', name: B1 }, { id: 'g', name: 'Gus' }]), pol({ rank: 1 }), m, 2000);   // sibling sits as a guest; Gus too
  let r = plan(pass([{ id: 'x', name: 'Old' }, { id: 'w1', name: B1, admin: true }, { id: 'g', name: 'Gus' }]), pol({ rank: 1 }), m, 5000);
  assert.equal(r.role, 'coadmin');
  r = plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), m, 30000);   // the sibling's seat goes (and Gus left)
  assert.equal(r.role, 'lead'); assert.equal(r.greet, null);
  r = plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), m, 45000);
  assert.equal(r.greet, null, 'nobody new is here');
  // Someone who leaves before the settle is not greeted.
  plan(pass([{ id: 'x', name: 'Old' }, { id: 'h', name: 'Hal' }]), pol({ rank: 1 }), m, 50000);
  r = plan(pass([{ id: 'x', name: 'Old' }]), pol({ rank: 1 }), m, 61000);
  assert.equal(r.greet, null);
});

test('Blur guests: pressed when offered, a gap event once when not', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const held = (ba) => st({ capture: { on: true, mine: true }, subscription: { held: true }, blur_all: ba });
  let r = plan(held({ offered: true, on: false }), pol(), m, 1000);
  assert.deepEqual(ops(r), ['guard.blur_all']);
  const m2 = Object.assign(newMemory(), { credLoaded: true });
  r = plan(held({ offered: false, on: false }), pol(), m2, 1000);
  assert.ok(r.events.some((e) => e.type === 'guard.gap'));
  r = plan(held({ offered: false, on: false }), pol(), m2, 5000);
  assert.ok(!r.events.some((e) => e.type === 'guard.gap'));
});

test('a room with a host: sign in, then hold its password', () => {
  const p = normalizePolicy({ link: 'https://gifos.app/meet/r/abc', mode: 'admin', host_password: 'host-pw' }, '/');
  const m = newMemory();
  let r = plan(st({ host: false }), p, m, 1000);
  assert.deepEqual(ops(r), ['host.signin']);
  r = plan(st({ host: true, password_set: true }), p, m, 5000);
  assert.equal(r.role, 'lead'); assert.deepEqual(ops(r), ['guard.password']);
});

test('an older site: unsupported, nothing done', () => {
  const r = plan(st({ supported: false }), pol(), newMemory(), 1000);
  assert.equal(r.role, 'unsupported'); assert.deepEqual(ops(r), []);
});

// ---- the page ops on a fake meeting frame ----
function el(id, extra = {}) { return { id, style: { display: '' }, value: '', disabled: false, textContent: '', classList: { s: new Set(), contains(c) { return this.s.has(c); } }, clicks: 0, click() { this.clicks++; if (this.onclick) this.onclick(); }, dataset: {}, ...extra }; }
function frame({ capOn = false, mine = false, pw = '' } = {}) {
  const s = { pw, used: null, votes: [] };
  const ids = { capnote: el('capnote', { style: { display: capOn ? '' : 'none' } }), capbtn: el('capbtn', { style: { display: capOn ? 'none' : '' } }),
    pwbtn: el('pwbtn', { disabled: capOn && !mine }), 'pw-new': el('pw-new'), 'pw-save': el('pw-save'), blurall: el('blurall', { style: { display: 'none' } }), 'pw-modal': el('pw-modal', { style: { display: 'none' } }) };
  ids['pw-save'].onclick = () => { s.pw = ids['pw-new'].value; };
  const w = {
    document: { getElementById: (id) => ids[id] || null }, localStorage: { setItem() {} }, atob: (b) => Buffer.from(b, 'base64').toString('binary'),
    GifOS: { meetSubs: { useFile: async (u8) => { s.used = u8.length; return { status: 'ACTIVE' }; }, meeting: () => ({ held: true, tier: 'unlimited', paid: true }), enabled: () => true } },
    __gifosVideo: { debugDump: () => ({ me: { peer: 'me', state: 3 }, participants: 2 }), hasAdmin: () => false, amAdmin: () => false, roomPw: () => s.pw,
      rosterIdsNow: () => ['p1', 'p2', 'p3'], nameOf: (pid) => (pid === 'p1' ? 'Ada' : 'Bot 2'), adminsHere: () => ['me', 'p2'], kickedForTest: () => true, voteOffForTest: (n) => { s.votes.push(n); return 'voted p1'; } },
  };
  const f = { getAttribute: () => 's1', contentWindow: w };
  return { s, ids, doc: { querySelectorAll: () => [f] } };
}
async function run(fr, op, args) {
  const saved = globalThis.document; globalThis.document = fr.doc;
  try { return await roomPageOp({ id: 's1', op, args, oldSite: 'old', waitMs: 50 }); } finally { globalThis.document = saved; }
}

test('page ops: the guard ops are listed', () => {
  for (const op of ['guard.state', 'guard.credentials', 'guard.capture', 'guard.password', 'guard.blur_all']) assert.ok(ROOM_OPS.includes(op), op);
});

test('page ops: state reads capture, password, people; credentials, capture and password act through the page', async () => {
  const fr = frame({ capOn: true, mine: true, pw: 'x' });
  let r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.v.capture, { on: true, mine: true, can_take: false });
  assert.equal(r.v.password_set, true); assert.equal(r.v.password_ok, false);
  assert.deepEqual(r.v.people, [{ id: 'p1', name: 'Ada', admin: false }, { id: 'p2', name: 'Bot 2', admin: true }, { id: 'p3', name: 'Bot 2', admin: false }],
    'admin: the page proved that seat\'s key; a second seat with the same name is not');
  r = await run(fr, 'guard.password', { value: '' });
  assert.equal(r.ok, true); assert.equal(fr.s.pw, '');
  r = await run(fr, 'guard.credentials', { gif_b64: Buffer.from('GIF89a-bytes').toString('base64') });
  assert.equal(r.ok, true); assert.equal(fr.s.used, 12);
  r = await run(fr, 'guard.blur_all', { on: true });
  assert.equal(r.ok, false, 'not offered to an open-room admin');
  // A pass ticket (the staff pass) reads as held, via the pass.
  const pf = frame({ capOn: true, mine: true });
  const ms = pf.doc.querySelectorAll()[0].contentWindow.GifOS.meetSubs;
  ms.meeting = () => ({ held: false, moved: null, tier: null, paid: false }); ms.passMeeting = () => ({ held: true, moved: null });
  r = await run(pf, 'guard.state', { want: '' });
  assert.deepEqual(r.v.subscription, { held: true, moved: null }, 'held or not, never which credential');
  ms.passMeeting = () => ({ held: false, moved: 'moved' });
  r = await run(pf, 'guard.state', { want: '' });
  assert.deepEqual(r.v.subscription, { held: false, moved: 'moved' }, 'a lost right says where it went, never which credential');
  const other = frame({ capOn: true, mine: false });
  r = await run(other, 'guard.password', { value: '' });
  assert.equal(r.ok, false); assert.match(r.error, /host, or whoever took charge/);
  const open = frame();
  r = await run(open, 'guard.capture', {});
  assert.equal(r.ok, true); assert.equal(open.ids.capbtn.clicks, 1);
});

test('page ops on a page with the rights face (0.9.28.116+): no purchase object; install, in and retake', async () => {
  const fr = frame({ capOn: true, mine: true });
  const w = fr.doc.querySelectorAll()[0].contentWindow;
  const calls = { install: 0, retake: 0 };
  let right = { held: false, moved: 'moved' };
  const face = Object.assign(async () => ({ signed: true, roomLimit: 20 }), {
    install: async (u8) => { calls.install = u8.length; return { took: { plan: false, passes: 1 } }; },
    in: () => Object.freeze(Object.assign({ can: () => true }, right)),
    retake: async () => { calls.retake++; right = { held: true, moved: null }; return Object.freeze(Object.assign({ can: () => true }, right)); },
  });
  delete w.GifOS.meetSubs; w.GifOS.rights = face;
  let r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.v.supported, true, 'supported with no GifOS.meetSubs');
  assert.equal(r.v.retake, true);
  assert.deepEqual(r.v.subscription, { held: false, moved: 'moved' });
  r = await run(fr, 'guard.credentials', { gif_b64: Buffer.from('GIF89a-bytes').toString('base64') });
  assert.equal(r.ok, true); assert.equal(calls.install, 12); assert.deepEqual(r.v.took, { plan: false, passes: 1 });
  assert.ok(ROOM_OPS.includes('guard.retake'));
  r = await run(fr, 'guard.retake', {});
  assert.equal(r.ok, true); assert.deepEqual(r.v, { held: true, moved: null }); assert.equal(calls.retake, 1);
  r = await run(fr, 'guard.state', { want: '' });
  assert.deepEqual(r.v.subscription, { held: true, moved: null });
  // An older page (GifOS.meetSubs): supported, no retake op (the guard leaves and joins instead).
  const old = frame({ capOn: true, mine: true });
  r = await run(old, 'guard.state', { want: '' });
  assert.equal(r.v.supported, true); assert.equal(r.v.retake, false);
  r = await run(old, 'guard.retake', {});
  assert.equal(r.ok, false);
});

test('guard.state reports rights from GifOS.rights()', async () => {
  const fr = frame();
  let r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.ok, true);
  assert.equal(r.v.rights, null, 'a page with no GifOS.rights() reports null');
  const held = { signed: true, meetings: 3, label: 'x', agentHost: 0 };
  fr.doc.querySelectorAll()[0].contentWindow.GifOS.rights = async () => held;
  r = await run(fr, 'guard.state', { want: '' });
  assert.deepEqual(r.v.rights, held);
});

test('policy: voice (a Kokoro id) and picture (a path) are optional and checked', () => {
  assert.equal(pol().voice, ''); assert.equal(pol().picture, '');
  assert.equal(pol({ voice: 'bm_george', picture: 'a.png' }).voice, 'bm_george');
  assert.equal(pol({ picture: 'a.png' }).picture, '/a.png');
  assert.equal(pol({ voice: 'not a voice; rm' }).voice, '', 'only a Kokoro-shaped id is kept');
});

// ---- no_blur: the host's own No blur pick after the room's clear right came on (GifOS 0.9.28.34 'repick') ----
test('no_blur: off by default; on, a captor whose picture is held picks No blur, at most once a minute', () => {
  assert.equal(pol().no_blur, false); assert.equal(pol({ no_blur: true }).no_blur, true);
  const held = (clear, o) => st(Object.assign({ capture: { on: true, mine: true }, subscription: { held: true }, clear }, o || {}));
  const m = Object.assign(newMemory(), { credLoaded: true });
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 1, order: false }), pol(), m, 1000)), [], 'policy off: nothing');
  const p = pol({ no_blur: true });
  assert.deepEqual(ops(plan(held({ mode: '', level: 2, order: false }), p, m, 1000)), [], 'no clear right: nothing to pick');
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 0, order: false }), p, m, 1000)), [], 'already clear');
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 1, order: true }), p, m, 1000)), [], 'a host order holds it: a pick cannot clear it');
  let r = plan(held({ mode: 'stage', level: 1, order: false }), p, m, 2000);
  assert.deepEqual(ops(r), ['guard.noblur']);
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 1, order: false }), p, m, 30000)), [], 'not again inside a minute');
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 1, order: false }), p, m, 63000)), ['guard.noblur'], 'still held a minute later: again');
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 0, order: false }), p, m, 64000)), [], 'clear now');
  // the right moves (a new capture): the page holds the picture again, and the guard picks again
  assert.deepEqual(ops(plan(held({ mode: 'stage', level: 1, order: false }), p, m, 130000)), ['guard.noblur']);
});

test('no_blur: a co-admin sibling picks too; with stage on only while on the Stage; a stranger-held room never', () => {
  const p = pol({ no_blur: true, stage: true, rank: 1 });
  const co = (clear, onStage) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people: [{ id: 'sib', name: 'B', admin: true }], clear, stage: { me_on: onStage } });
  const m = Object.assign(newMemory(), { credLoaded: true });
  assert.ok(!ops(plan(co({ mode: 'stage', level: 2, order: false }, false), p, m, 1000)).includes('guard.noblur'), 'off the Stage: the right does not cover it yet');
  assert.ok(ops(plan(co({ mode: 'stage', level: 2, order: false }, true), p, m, 2000)).includes('guard.noblur'));
  assert.ok(ops(plan(co({ mode: 'all', level: 2, order: false }, false), p, Object.assign(newMemory(), { credLoaded: true }), 1000)).includes('guard.noblur'), 'mode all covers every picture');
  const other = st({ capture: { on: true, mine: false }, clear: { mode: 'stage', level: 2, order: false } });
  assert.deepEqual(ops(plan(other, pol({ no_blur: true }), Object.assign(newMemory(), { credLoaded: true }), 1000)), []);
});

test('no_blur: picks that do not clear stop after three and are said once; an older page is said once', () => {
  const p = pol({ no_blur: true });
  const held = (clear) => st({ capture: { on: true, mine: true }, subscription: { held: true }, clear });
  const m = Object.assign(newMemory(), { credLoaded: true });
  const c = { mode: 'all', level: 1, order: false };
  let n = 0, gaps = 0;
  for (let t = 1000; t < 400000; t += 3000) { const r = plan(held(c), p, m, t); n += ops(r).filter((x) => x === 'guard.noblur').length; gaps += r.events.filter((e) => e.type === 'guard.gap' && e.data.what === 'no_blur').length; }
  assert.equal(n, 3); assert.equal(gaps, 1);
  const r2 = plan(held(c), p, m, 1000 + 2 * 60000 + 600001);
  assert.deepEqual(ops(r2), ['guard.noblur'], 'tries again after the back-off');
  const m3 = Object.assign(newMemory(), { credLoaded: true });
  let r = plan(held(undefined), p, m3, 1000);
  assert.ok(r.events.some((e) => e.type === 'guard.gap' && e.data.what === 'no_blur'));
  r = plan(held(undefined), p, m3, 5000);
  assert.ok(!r.events.some((e) => e.type === 'guard.gap'));
});

// A fake meeting frame with the camera button and its chooser, as GifOS 0.9.28.34 has them.
function camFrame({ camOff = true, gum = true } = {}) {
  const fr = frame({ capOn: true, mine: true });
  const w = fr.doc.querySelectorAll()[0].contentWindow;
  const s = { camOff, blur: 2, asked: false, chooser: false, picks: [] };
  const V = w.__gifosVideo;
  V.camOff = () => s.camOff; V.myBlur = () => s.blur; V.camChooserOpenForTest = () => s.chooser;
  V.outboundKind = () => (s.camOff ? (s.asked ? 'avatar' : 'blurred') : (s.asked ? 'raw' : 'blurred'));
  V.blurClassOf = () => (s.asked ? 0 : 1);
  V.clearStateForTest = () => ({ mode: 'stage', tapped: false, offer: true });
  V.modOn = () => false;
  fr.ids.cam = el('cam', { onclick: () => { if (!s.camOff) { s.camOff = true; s.chooser = false; } else s.chooser = !s.chooser; } });
  fr.ids['campick-none'] = el('campick-none', { onclick: () => { s.chooser = false; s.blur = 0; s.asked = true; s.picks.push(0); if (gum) s.camOff = false; } });
  return { fr, s };
}

test('page ops: guard.state reads the clear right; guard.noblur picks No blur through the chooser and puts the camera back', async () => {
  const { fr, s } = camFrame({ camOff: true });
  let r = await run(fr, 'guard.state', { want: '' });
  assert.deepEqual(r.v.clear, { mode: 'stage', level: 1, out: 'blurred', blur: 2, cam_off: true, order: false });
  assert.ok(ROOM_OPS.includes('guard.noblur'));
  r = await run(fr, 'guard.noblur', {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.picks, [0], 'one pick, No blur');
  assert.equal(fr.ids.cam.clicks, 2, 'open the chooser, then turn the camera back off');
  assert.deepEqual(r.v, { picked: true, camera: 'off', out: 'avatar', level: 0 });
  // a camera that is on: off first (the chooser opens only then), then the pick turns it back on
  const on = camFrame({ camOff: false });
  r = await run(on.fr, 'guard.noblur', {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(on.fr.ids.cam.clicks, 2); assert.deepEqual(r.v, { picked: true, camera: 'on', out: 'raw', level: 0 });
  // an older page without the chooser
  const old = frame({ capOn: true, mine: true });
  r = await run(old, 'guard.noblur', {});
  assert.equal(r.ok, false); assert.equal(r.error, 'old');
  r = await run(old, 'guard.state', { want: '' });
  assert.equal(r.v.clear, null);
});

// ---- sibling pair: rank 0 leads when it is here; a restarted guard has not looked yet (MIACORE siblings rig) ----
const heldKey = (sub, people) => st({ retake: true, capture: { on: true, mine: true, can_take: false }, subscription: sub, people: people || [] });
const SIB = [{ id: 'sib', name: 'Welcome Bot 2', admin: true }];
const retakes = (r) => r.actions.filter((a) => a.op === 'guard.retake');

test('pair: a rank 0 guard that does not hold the right retakes only when it is reported gone (F1 withdrawn: dual lead in 8 of 8 rig runs)', () => {
  const a = pol({ rank: 0 }), ma = Object.assign(newMemory(), { credLoaded: true });
  assert.equal(retakes(plan(heldKey({ held: false, moved: null }, SIB), a, ma, 1000)).length, 0, 'a present sibling alone is not a reason: its admin flag is not reliable');
  const ra = plan(heldKey({ held: false, moved: 'moved to another meeting or seat' }, SIB), a, ma, 2000);
  assert.equal(retakes(ra).length, 1); assert.match(retakes(ra)[0].why, /another meeting or seat/, 'the gone text when the right is reported moved');
});

test('restart: rank 1 has not seen a sibling: no takeover before the gone window from its first look; then it takes over', () => {
  const b = pol({ rank: 1 }), m = Object.assign(newMemory(), { credLoaded: true }), s = heldKey({ held: false, moved: null }, []);
  assert.equal(retakes(plan(s, b, m, 100000)).length, 0, 'first tick: not gone');
  assert.equal(retakes(plan(s, b, m, 100000 + 45000 + 20000 - 1000)).length, 0, 'inside SIBLING_GONE_MS + rank delay');
  assert.equal(m.siblingSeenAt, 0, 'status stays null: no sibling was really seen');
  const r = plan(s, b, m, 100000 + 45000 + 20000 + 3000);
  assert.equal(retakes(r).length, 1); assert.ok(r.events.some((e) => e.type === 'guard.takeover'));
});

test('restart: rank 0 retakes once when the right is reported moved, and the limiter keeps it to one a minute', () => {
  const a = pol({ rank: 0 }), m = Object.assign(newMemory(), { credLoaded: true }), gone = heldKey({ held: false, moved: 'moved to another meeting or seat' }, SIB);
  assert.equal(retakes(plan(gone, a, m, 4000)).length, 1);
  for (let t = 7000; t < 60000; t += 3000) assert.equal(retakes(plan(gone, a, m, t)).length, 0);
  assert.equal(retakes(plan(gone, a, m, 4000 + 60001)).length, 1, 'the next one a minute later');
});

// LOST WELCOME: a person present in the room who no lead has greeted is owed a greeting. Being missing for one tick, or
// arriving while this guard was not leading yet, must not turn "not greeted" into "seen".
test('a queued newcomer missing from the roster for one tick is still greeted when they show again', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const held = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  const old = { id: 'x', name: 'Old' };
  plan(held([old]), pol(), m, 1000);
  plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd', name: 'Dee' }]), pol(), m, 20000);
  plan(held([old, { id: 'a', name: 'Ada' }]), pol(), m, 23000);   // Dee is not on the roster this tick (a blip)
  let r = plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd', name: 'Dee' }]), pol(), m, 26000);
  assert.equal(r.greet, null);
  r = plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd', name: 'Dee' }]), pol(), m, 31000);
  assert.deepEqual(r.greet, ['Ada'], 'Dee came back 5 s ago');
  r = plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd', name: 'Dee' }]), pol(), m, 43000);
  assert.deepEqual(r.greet, ['Dee'], 'Dee has sat 10 s since she came back, and slow mode allows a line');
  r = plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd2', name: 'dee' }]), pol(), m, 60000);
  r = plan(held([old, { id: 'a', name: 'Ada' }, { id: 'd2', name: 'dee' }]), pol(), m, 80000);
  assert.equal(r.greet, null, 'a re-seat with the same name is not greeted again');
});

test('a newcomer who sat down while this guard was not the lead is greeted when it leads, once; older arrivals are the old lead\'s', () => {
  const m = Object.assign(newMemory(), { credLoaded: true });
  const pass = (people) => st({ capture: { on: true, mine: true }, subscription: { held: true }, people });
  const sib = { id: 's', name: B1, admin: true }, old = { id: 'x', name: 'Old' };
  let r = plan(pass([old, sib]), pol({ rank: 1 }), m, 1000);
  assert.equal(r.role, 'coadmin');
  plan(pass([old, sib, { id: 'n', name: 'Ned' }]), pol({ rank: 1 }), m, 10000);        // greeted by the lead long ago
  plan(pass([old, sib, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), m, 50000);   // sat down 5 s before the lead went
  r = plan(pass([old, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), m, 55000);
  assert.equal(r.role, 'lead');
  assert.equal(r.greet, null, 'Zoe has not sat 10 s');
  r = plan(pass([old, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), m, 61000);
  assert.deepEqual(r.greet, ['Zoe']);
  r = plan(pass([old, { id: 'n', name: 'Ned' }, { id: 'z', name: 'Zoe' }]), pol({ rank: 1 }), m, 90000);
  assert.equal(r.greet, null);
});

// THE PAIR LAW (GUARDPAIR, 2026-12-13). A page that says who holds (holds_known; people[].holds from each admin's signed
// statement): the lead is the admin seat that holds the meeting's right; rank only orders who takes a FREE right.
// Seen live 2026-12-13: the holder (rank 1) yielded to a rank 0 sibling that never held: two co-admins, nobody greeted.
const pairSt = (hold, people, sub) => st({ retake: true, holds_known: true, capture: { on: true, mine: true, can_take: false },
  subscription: sub || { held: !!hold, moved: null }, hold: hold ? { held: true, since: hold, exp: 9e9 } : { held: false, since: 0, exp: 0 }, people: people || [] });
const sibP = (holds, since, id) => ({ id: id || 'sib', name: 'Welcome Bot 2', admin: true, holds, hold_since: since || 0 });
const mem0 = () => Object.assign(newMemory(), { credLoaded: true });

test('pair law: the holder leads whatever its rank; a sibling that does not hold never makes it yield (the live leaderless pair)', () => {
  const b = pol({ rank: 1 }), m = mem0();
  for (let t = 1000; t < 400000; t += 3000) {
    const r = plan(pairSt(500, [sibP(false)]), b, m, t);
    assert.equal(r.role, 'lead', 'rank 1 holds, its rank 0 sibling does not: rank 1 leads at ' + t);
    assert.equal(retakes(r).length, 0);
  }
});

test('pair law: a guard that does not hold stays co-admin beside a holder and never takes the right, rank 0 included (no steal), even when its own right reads moved', () => {
  for (const rank of [0, 1]) for (const moved of [null, 'moved to another meeting or seat']) {
    const a = pol({ rank }), m = mem0();
    for (let t = 1000; t < 400000; t += 3000) {
      const r = plan(pairSt(0, [sibP(true, 500)], { held: false, moved }), a, m, t);
      assert.equal(r.role, 'coadmin'); assert.equal(retakes(r).length, 0, 'rank ' + rank + ' takes nothing from a live holder at ' + t);
    }
  }
});

test('pair law: nobody holds: rank 0 takes the free right after the holder-gone window, rank 1 one rank step later; one take a minute', () => {
  const s = pairSt(0, [sibP(false)]);
  const a = pol({ rank: 0 }), ma = mem0(), b = pol({ rank: 1 }), mb = mem0();
  assert.equal(retakes(plan(s, a, ma, 100000)).length, 0, 'first look: a holder is presumed');
  assert.equal(retakes(plan(s, a, ma, 100000 + 15000)).length, 0, 'inside the window');
  const ra = plan(s, a, ma, 100000 + 15000 + 3000);
  assert.equal(retakes(ra).length, 1, 'rank 0 takes'); assert.ok(ra.events.some((e) => e.type === 'guard.takeover'));
  assert.equal(retakes(plan(s, a, ma, 100000 + 15000 + 6000)).length, 0, 'limiter');
  assert.equal(retakes(plan(s, b, mb, 100000)).length, 0);
  assert.equal(retakes(plan(s, b, mb, 100000 + 15000 + 3000)).length, 0, 'rank 1 still waits for rank 0');
  assert.equal(retakes(plan(s, b, mb, 100000 + 15000 + 20000 + 3000)).length, 1, 'rank 1 takes when rank 0 did not');
});

test('pair law: the lead crashes (its seat leaves the admin list): the co-admin takes over after the window counted from the last holder seen', () => {
  const b = pol({ rank: 1 }), m = mem0();
  for (let t = 1000; t <= 200000; t += 3000) assert.equal(retakes(plan(pairSt(0, [sibP(true, 500)]), b, m, t)).length, 0);
  const last = 199000 + 0;   // the last tick above
  assert.equal(retakes(plan(pairSt(0, []), b, m, last + 3000)).length, 0, 'just gone');
  const r = plan(pairSt(0, []), b, m, last + 15000 + 20000 + 4000);
  assert.equal(retakes(r).length, 1, 'takes the right'); assert.equal(r.role, 'coadmin', 'leads only once it holds');
  assert.equal(plan(pairSt(last + 40000, []), b, m, last + 45000).role, 'lead');
});

test('pair law: two seats hold at once: exactly one leads, the older hold (the incumbent); the same signed numbers decide on both sides; an equal age falls to the seat id', () => {
  const lead = (me, mySince, sib) => plan(Object.assign(pairSt(mySince, [sib]), { me }), pol({ rank: me === 'k_a' ? 0 : 1 }), mem0(), 5000).role;
  assert.equal(lead('k_a', 900, sibP(true, 500, 'k_b')), 'coadmin', 'rank 0 with the newer hold does not lead');
  assert.equal(lead('k_b', 500, sibP(true, 900, 'k_a')), 'lead', 'the incumbent keeps the lead');
  assert.equal(lead('k_a', 700, sibP(true, 700, 'k_b')), 'lead'); assert.equal(lead('k_b', 700, sibP(true, 700, 'k_a')), 'coadmin');
});

test('pair law: a restarted guard beside a live lead changes nothing in any order (restart of rank 0, of rank 1, of the holder)', () => {
  // restarted non-holder, either rank: co-admin for good
  for (const rank of [0, 1]) { const m = newMemory(); let r; for (let t = 0; t < 300000; t += 3000) r = plan(pairSt(0, [sibP(true, 100)]), pol({ rank }), m, t); assert.equal(r.role, 'coadmin'); assert.equal(m.lastRetake, -Infinity); }
  // the holder restarted and came back not holding while its sibling took the free right meanwhile: it stays co-admin
  const m = mem0(); assert.equal(plan(pairSt(0, [sibP(true, 300000)]), pol({ rank: 0 }), m, 310000).role, 'coadmin');
});

test('pair law: a sibling whose statement does not say (an older page) or a page without holds_known keeps the old law', () => {
  const b = pol({ rank: 1 });
  assert.equal(plan(pairSt(500, [sibP(null)]), b, mem0(), 1000).role, 'coadmin', 'unknown hold: the old yield');
  const old = pairSt(500, [sibP(false)]); delete old.holds_known;
  assert.equal(plan(old, b, mem0(), 1000).role, 'coadmin');
});

test('pair law: a revoked right is never asked for again', () => {
  const m = mem0(); let n = 0;
  for (let t = 0; t < 300000; t += 3000) n += retakes(plan(pairSt(0, [], { held: false, moved: 'revoked' }), pol({ rank: 0 }), m, t)).length;
  assert.equal(n, 0);
});

test('page ops: guard.state reads who holds from the page hook holdsHere (signed statements); a page without it says nothing', async () => {
  const fr = frame({ capOn: true, mine: true });
  let r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.v.holds_known, undefined, 'an older page: the old law'); assert.equal('holds' in r.v.people[0], false);
  fr.doc.querySelectorAll()[0].contentWindow.__gifosVideo.holdsHere = () => ({ known: true, me: { held: false, since: 0, exp: 0 }, by: { p2: true }, since: { p2: 1234 } });
  r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.v.holds_known, true); assert.deepEqual(r.v.hold, { held: false, since: 0, exp: 0 });
  assert.deepEqual(r.v.people.map((p) => [p.id, p.holds, p.hold_since]), [['p1', false, 0], ['p2', true, 1234], ['p3', false, 0]]);
  fr.doc.querySelectorAll()[0].contentWindow.__gifosVideo.holdsHere = () => ({ known: true, me: { held: true, since: 77, exp: 99 }, by: {}, since: {} });
  r = await run(fr, 'guard.state', { want: '' });
  assert.equal(r.v.people[1].holds, null, 'a proven admin whose statement does not say: unknown, the old law');
  assert.deepEqual(r.v.hold, { held: true, since: 77, exp: 99 });
});

// A LEAD HANDOFF UNDER THE PAIR LAW: the old lead greets an arrival within a settle plus one greeting round of its
// sitting down, so the new lead owes a greeting to everyone who sat down later than that before the old lead was LAST
// SEEN holding (not before now: the takeover itself takes a while, and nobody greeted meanwhile). Seen in the rig
// 2026-12-13: a newcomer 15-25 s before the lead's crash, takeover 33 s later, never greeted.
test('pair law: the new lead greets who sat down shortly before the old lead went, however long the takeover took; older arrivals were the old lead\'s', () => {
  const b = pol({ rank: 1 }), m = mem0();
  const old = { id: 'x', name: 'Old' }, ned = { id: 'n', name: 'Ned' }, zoe = { id: 'z', name: 'Zoe' }, holder = sibP(true, 500);
  plan(pairSt(0, [old, holder]), b, m, 1000);
  plan(pairSt(0, [old, holder, ned]), b, m, 10000);            // Ned: 50 s before the lead went: greeted by it
  plan(pairSt(0, [old, holder, ned, zoe]), b, m, 45000);       // Zoe: 15 s before the lead went
  plan(pairSt(0, [old, holder, ned, zoe]), b, m, 60000);       // the lead last seen holding
  let r = plan(pairSt(0, [old, ned, zoe]), b, m, 63000);        // its seat is gone
  for (let t = 66000; t <= 99000; t += 3000) r = plan(pairSt(0, [old, ned, zoe]), b, m, t);
  assert.ok(m.lastRetake > 60000, 'it took the free right on the way');
  r = plan(pairSt(100000, [old, ned, zoe]), b, m, 102000);     // holds now: 42 s after the old lead was last seen
  assert.equal(r.role, 'lead');
  assert.deepEqual(r.greet, ['Zoe'], 'Zoe is owed a greeting; Ned and Old were the old lead\'s');
  assert.equal(plan(pairSt(100000, [old, ned, zoe]), b, m, 130000).greet, null, 'once');
});

// Seen in the rig 2026-12-13 (2 of 2): a newcomer sat down, the co-admin sibling started 12 s later (its first look: the
// newcomer already there), the lead crashed before greeting. A guard that first looks as a co-admin cannot know who the
// lead has greeted, so the people it finds wait in its queue like arrivals of that moment: owed a greeting only if the
// lead goes within the lead's own greeting bound of that look.
test('pair law: who was already there at a co-admin\'s first look is greeted by it only when the lead went right after that look; never when it leads later', () => {
  const run = (leadSeenUntil) => {
    const b = pol({ rank: 0 }), m = mem0(), old = { id: 'x', name: 'Old' }, n0 = { id: 'n', name: 'Ned' }, holder = sibP(true, 500);
    for (let t = 100000; t <= leadSeenUntil; t += 3000) plan(pairSt(0, [old, n0, holder]), b, m, t);
    let r = null, t = leadSeenUntil + 3000;
    for (; t < leadSeenUntil + 21000; t += 3000) r = plan(pairSt(0, [old, n0]), b, m, t);
    assert.ok(m.lastRetake > 0, 'took the free right');
    const out = [];
    for (let k = 0; k < 12; k++, t += 3000) { r = plan(pairSt(t, [old, n0]), b, m, t); assert.equal(r.role, 'lead'); if (r.greet) out.push(...r.greet); }
    return out.sort();
  };
  assert.deepEqual(run(100000 + 15000), ['Ned', 'Old'], 'the lead went 15 s after this guard\'s first look: it may not have greeted them');
  assert.deepEqual(run(100000 + 60000), [], 'the lead stayed a minute: they were its to greet');
});
