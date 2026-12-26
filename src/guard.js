// Guard a room: the bot holds a GifOS room as its admin and keeps the room the way its owner set it.
//
// A guard is one room link plus a policy:
//   mode        'open'  an open room: the bot CAPTURES it ("Make me host") with a GifOS staff pass (no plan sold
//                       captures, 2026-11-26), so nobody else can take it or set its password (GifOS 0.9.26).
//               'admin' a room with a host: the bot signs in as its host with host_password.
//   credentials path of the subscription file (the GifOS credentials GIF people export from Settings > Subscription).
//               Read once at start; its bytes go only into the bot's own browser. Never logged or returned.
//   password    null (default): the room has no password; the bot clears any that appears.
//               '<value>': the bot sets it and puts it back if it changes.
//   blur_all    press "Blur guests" when the page offers it to the bot.
//   greet       true (default text), a text with {names}, or false. The default says "Clear video is disabled." only with blur_all.
//   Removing someone is setting a password (everyone inside keeps it, the removed person does not get it). GifOS keeps
//   no ban list, by design: a person can change browsers. So a room held with no password removes nobody; to remove
//   people, hold the room with a password.
//   rank        0, 1, ...: SIBLINGS. Copies of one guard (the same credentials file, or the same host_password) run on
//               several computers, each with its own name. A sibling is known by its KEY, never by its name: the page
//               names a seat an admin only after verifying its signed orders against the room's one admin key (an open
//               room's capture key, the same check that makes a second session of one pass admin; a room with a host,
//               the host key). So an admin seat beside this one, while this one is admin too, holds the same key. A
//               visitor who takes a sibling's name is a visitor. All siblings are the room's admin at once;
//               the one that holds the meeting's right (its ticket) is the LEAD (greets, answers chat). The page says
//               only whether this seat holds the right and, if not, where it went (moved, full, ...): never which kind
//               of credential carries it. Some credentials let every session of one room hold the right at once, some
//               only one: the guard does not ask.
//               THE PAIR LAW (a page that says who holds: each admin's signed statement names its hold, GifOS after
//               0.9.28.122): the seat that holds LEADS, whatever its rank; a seat that does not hold never takes the
//               right from a holder; when no admin seat holds, the lowest rank takes the free right first; two holds at
//               once: the older one leads. So a restart, a crash or an update in any order leaves one lead, and a
//               live lead is never taken over.
//               An older page (nobody can see who holds): holding beside a sibling, the lowest rank leads. Without the right,
//               rank 0 takes it back at once (one fresh join a minute, guard.retake: the page's own fresh join of
//               this meeting; on an older page, leaving and joining the room again); a higher rank takes it back only
//               when no sibling has been seen for a while, so two siblings never take one right from each other.
//   voice       a Kokoro voice id (e.g. "af_heart", "bm_george"): the greeting is spoken aloud in that voice as well as
//               sent to chat. Unset: chat only. The voice runs in this bot's process (GIFOS_TTS_ENGINE=none turns it off).
//   picture     path of the bot's profile picture (GIF, PNG, JPEG, WebP, up to 256 KB), shown to the room like anyone's.
//               One picture per bot process; GIFOS_BOT_PICTURE wins when set. Rooms without a password blur it.
//   handler     a file in the operator's handler folder (src/handler-file.js), a module exporting onMessage(message,
//               room): called on the lead for every chat or spoken
//               line from a person; room.sendChat(text) and room.say(text) answer. See examples/.
//               With stage on, the handler is called only for the person the staged bot promoted (src/stagehost.js).
//   stage       false (default): the guard never touches the Stage. true: the lead takes a free Stage spot and
//               greets from there; a co-admin is up, and greets, only while the lead is not (it steps down once the lead is
//               up beside it). No bot moves a human. The bot up there brings up one raised hand at a time. stage_idle_s, stage_max_s, stage_takeover_s, stage_done_words: src/stagehost.js.
//   name        optional fallback for the greeting's {bot} when the process has no bot name. GIFOS_BOT_NAME wins.
//   no_blur     false (default). true: while the bot holds the room and the room's host right lets viewers tap to
//               unblur (GifOS 0.9.28.34+, the room's clear mode), the bot picks No blur in the meeting through the
//               camera chooser (guard.noblur), and picks it again whenever the page holds its picture for a new pick
//               (a No blur counts only when picked after the right came on). Never under a host's blur order on the
//               bot, and with stage on only while the bot is on the Stage (the right may cover the Stage only).
//
// A NEW RELEASE on the site (src/site.js: version.json names another live release than the bot's page runs): the guard
// leaves, reloads its bot on the live release, joins again and takes the room back through plan() (capture or host
// sign-in, Blur guests, the No blur pick), so a floor raise or a new link grammar never strands it in a room fresh
// pages cannot reach. Siblings move one at a time (siteTurn): rank 0 first while its sibling holds the room, the
// others once a sibling is back beside them, or once its seat has been gone a minute (the new release may meet in a
// room this old page cannot reach).
//
// plan() decides; it is pure (the unit tests drive it). RoomGuard runs it every few seconds against the bot's seat
// (room.js guard.* ops) and does what it says.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { handlerFile } from './handler-file.js';
import { roomFromLink } from './links.js';
import { makeLimiter, suffix } from './log-limit.js';
import { scrub } from './voice/settings.js';
import { STAGE_GREETING, firstName, greets, noteLine, planStage, shouldAnswer, stageTiming, stageView } from './stagehost.js';

export const GREETING = 'Welcome, {names}! This is a GifOS public room: be kind. If someone is out of line, tap Vote, then "Vote out of room" on them.';
// Said only when the guard blurs everyone (blur_all): otherwise it is not true.
export const CLEAR_VIDEO_NOTE = 'Clear video is disabled.';
const TICK_MS = 3000;
const CAPTURE_EVERY_MS = 8000;

const GREET_EVERY_MS = 12000;   // an open room's chat is in slow mode: one line per 10 s
// A newcomer is greeted once it has sat this long and is not an admin: a sibling sits down as a guest and is an admin
// one guard tick (3 s) after it loads its credentials, plus one page beat (4 s) for its signed orders to reach the lead,
// plus the lead's next tick (3 s). So a sibling is not greeted, whatever its name.
const GREET_SETTLE_MS = 10000;
const GREETED_TTL_MS = 6 * 3600 * 1000;   // the same name is not greeted again for this long
const RANK_DELAY_MS = 60000;    // with nobody holding the room, rank N waits N x this before taking it
const SIBLING_GONE_MS = 45000;  // the lead's seat gone this long (+20 s per rank): take the ticket back
// THE PAIR LAW (a page that says who holds: guard.state holds_known). A seat that does not hold takes the meeting's
// right only when NO admin seat is seen holding it for this long, counted from its first look at the held room or from
// the last holder it saw (+ HOLDER_RANK_MS per rank, so the lowest rank present takes a free right first and the next
// one sees its signed statement before its own turn). A holder's statement rides the room's member list and is signed
// again at once when its hold changes, so it is read within a few seconds; a holder that crashed is gone when the
// mesh says its seat is gone. A take made in error costs no lead: the older hold keeps it (holdBefore).
const HOLDER_GONE_MS = 15000;
const HOLDER_RANK_MS = 20000;
const RETAKE_EVERY_MS = 60000;  // a pass's moved ticket: one fresh join of the room per this long (a join takes ~15 s)
const NOBLUR_EVERY_MS = 60000;   // one No blur pick a minute at most (a pick turns the camera on and back off)
const NOBLUR_TRIES = 3;          // picks that did not clear this seat's picture before the guard says so and waits
const NOBLUR_BACKOFF_MS = 600000;
const SITE_SIBLING_GONE_MS = 60000;   // a site move: a sibling's seat gone this long moved on (or died): go too
// A site move: rank N > 0 waits at most this (+60 s per rank above 1) for its sibling. A sibling's seat id is its key,
// so a quick reload can look like no move at all from the old room (seen locally: the old room kept showing it); a
// reload takes ~25 s and siblings notice the move up to one check (60 s) apart.
const SITE_WAIT_MAX_MS = 120000;
const SESSION_GONE_RE = /not in that meeting any more|No such meeting/;   // room.js / driver.js / Meet Bot: the session frame is gone

// The default welcome: neutral; it adds the clear-video note only when the guard blurs everyone.
export function defaultGreeting(blurAll) {
  return blurAll ? GREETING.replace('be kind.', 'be kind. ' + CLEAR_VIDEO_NOTE) : GREETING;
}

export function normalizePolicy(p, base) {
  if (!p || typeof p !== 'object') throw new Error('A guard needs a policy object.');
  if (!p.link || typeof p.link !== 'string') throw new Error('A guard needs the room link.');
  const mode = p.mode === 'admin' ? 'admin' : 'open';
  const rel = (f) => (f ? path.resolve(base || process.cwd(), String(f)) : '');
  const rank = Math.max(0, Math.trunc(Number(p.rank) || 0));
  const stage = stageTiming(p, rank);
  const greetCustom = typeof p.greet === 'string' && p.greet.includes('{names}');
  const out = {
    link: p.link, mode, topic: String(p.topic || ''),
    credentials: rel(p.credentials), host_password: p.host_password ? String(p.host_password) : '',
    join_password: p.join_password ? String(p.join_password) : (typeof p.password === 'string' ? p.password : ''),
    password: typeof p.password === 'string' && p.password !== '' ? p.password : null,
    blur_all: p.blur_all !== false,
    greet: p.greet === false ? false : (greetCustom ? p.greet : (stage.stage ? STAGE_GREETING : defaultGreeting(p.blur_all !== false))),
    rank,
    handler: p.handler ? String(p.handler) : '',
    chat_answers: p.chat_answers !== false,
    voice: typeof p.voice === 'string' && /^[a-z]{2}_[a-z0-9]+$/i.test(p.voice.trim()) ? p.voice.trim() : '',
    picture: rel(p.picture),
    name: typeof p.name === 'string' ? p.name.trim().slice(0, 40) : '',
    no_blur: p.no_blur === true,
    ...stage,
  };
  if (mode === 'open' && !out.credentials) throw new Error('A public majority-rules meeting (open meeting) (mode open) is held by capture: set credentials to a GifOS staff pass.');
  if (mode === 'admin' && !out.host_password) throw new Error('A private meeting (mode admin) needs host_password.');
  return out;
}

export function newMemory() {
  const never = -Infinity;   // no throttle has run yet, whatever the clock reads
  return { credLoaded: false, capOffSince: 0, lastCapture: never, lastRetake: never, siblingSeenAt: 0, firstLookAt: 0, holderSeenAt: 0, pair: null, pwWrongSince: 0, lastPwFix: never,
    role: 'starting', seen: null, queue: [], lastGreet: never, blurGap: false, signinAt: never,
    stageMove: '', stageMoveSince: 0, greeterSeenAt: 0, watchEnded: 0, finishing: false, stageFullNoted: false, promoted: null, onStage: false, served: null,
    noBlurAt: never, noBlurTries: 0, noBlurGap: false };
}

// state: the guard.state op's answer (people[].admin: the page verified that seat's admin key).
// Returns { role, actions: [{ op, args, why }], greet: [names] | null, events: [{ type, data }] }.
export function plan(state, policy, mem, now) {
  const out = { role: mem.role, actions: [], greet: null, events: [] };
  const act = (op, args, why) => out.actions.push({ op, args: args || {}, why });
  const setRole = (r, why) => { if (r !== mem.role) out.events.push({ type: 'guard.role', data: { from: mem.role, to: r, why } }); mem.role = r; out.role = r; };
  if (!state || !state.supported) { setRole('unsupported', 'this GifOS site has no room capture yet (it needs 0.9.26 or newer)'); return out; }
  if (!state.seated) { setRole(state.locked_out ? 'locked-out' : 'waiting', state.locked_out ? 'the door asks for a password' : 'not seated yet'); return out; }
  // A sibling: another seat the page proves an admin while this seat is admin too. The room has one admin key, so it
  // holds this bot's key. Its name plays no part.
  const amAdmin = !!(state.host || (state.capture && state.capture.mine));
  const sibling = amAdmin && (state.people || []).some((p) => p.id !== state.me && p.admin === true);
  if (sibling) mem.siblingSeenAt = now;
  const sub = state.subscription || {};   // {held, moved}: this meeting's right, whatever credential carries it
  // Take the right back with a fresh join of this meeting: the page's guard.retake, or (an older page) leave and join.
  const retake = (why) => {
    if (now - mem.lastRetake < RETAKE_EVERY_MS) return false;
    mem.lastRetake = now;
    out.events.push({ type: 'guard.retake', data: { why } });
    act(state.retake ? 'guard.retake' : 'guard.rejoin', {}, why);
    return true;
  };
  // gone: this seat's right went elsewhere (another meeting or seat, no place free, kept off this meeting...); a revoked
  // right never comes back, so it is never asked for again
  const gone = !sub.held && !!sub.moved && sub.moved !== 'revoked';
  const MOVED = 'this meeting\'s right went to another meeting or seat; a fresh join of the room takes it back';
  const wantPw = policy.password || '';
  // The password: wrong means set when it should be none, or (state.password_ok false) not the value it should be.
  const pwWrong = wantPw ? state.password_ok === false : !!state.password_set;
  const fixPassword = (why) => {
    if (!pwWrong) { mem.pwWrongSince = 0; return; }
    if (!mem.pwWrongSince) mem.pwWrongSince = now;
    if (now - mem.lastPwFix < 3000) return;
    mem.lastPwFix = now;
    act('guard.password', { value: wantPw }, why);
  };

  if (policy.mode === 'admin') {
    if (!mem.credLoaded && policy.credentials) { act('guard.credentials', {}, 'the room carries the subscription\'s plan'); mem.credLoaded = true; }
    if (!state.host) {
      setRole('signing-in', 'not the host yet');
      if (now - mem.signinAt > 20000) { mem.signinAt = now; act('host.signin', { password: policy.host_password }, 'sign in as the room\'s host'); }
      return out;
    }
    const lead = !sibling || (policy.credentials ? !!sub.held : policy.rank === 0);
    setRole(lead ? 'lead' : 'coadmin', lead ? 'host of the room' : 'host of the room beside its sibling');
    fixPassword('the room password is not what the policy says');
    leadDuties(state, policy, mem, now, lead, act, out);
    noBlurDuty(state, policy, mem, now, act, out);
    return out;
  }

  // ---- an open room, held by capture ----
  const cap = state.capture || {};
  if (!cap.on) {
    if (!mem.capOffSince) mem.capOffSince = now;
    setRole('taking', 'nobody holds the room');
    if (!mem.credLoaded) {
      if (now - mem.capOffSince >= policy.rank * RANK_DELAY_MS) { mem.credLoaded = true; act('guard.credentials', {}, 'load the subscription to take the room'); }
    } else if (cap.can_take && now - mem.lastCapture > CAPTURE_EVERY_MS) { mem.lastCapture = now; act('guard.capture', {}, 'take charge of the meeting ("Make me host")'); }
    else if (gone) retake(MOVED);
    fixPassword('a public majority-rules meeting nobody holds had its password changed; anyone inside may set it');
    return out;
  }
  mem.capOffSince = 0;
  if (!mem.credLoaded) { mem.credLoaded = true; act('guard.credentials', {}, 'the room is held: load the subscription (a sibling\'s key lets the bot hold it too)'); return out; }
  if (!cap.mine) {
    if (mem.role !== 'held-by-other') out.events.push({ type: 'guard.taken', data: { note: 'Someone else holds this room until their subscription ticket ends; the bot takes it back then.' } });
    setRole('held-by-other', 'another subscriber holds the room');
    return out;
  }
  // The first look at a room held by the shared key: a holder is presumed alive until the gone window has passed since then
  // (a restarted guard has not seen its sibling yet, and must not call it gone). siblingSeenAt stays "really seen" for the status.
  if (!mem.firstLookAt) mem.firstLookAt = now;
  // THE PAIR LAW: the page says, from each admin's signed statement, whether that seat holds the meeting's right.
  const sibs = (state.people || []).filter((p) => p.id !== state.me && p.admin === true);
  if (state.holds_known === true && sibs.every((p) => typeof p.holds === 'boolean')) {
    const holders = sibs.filter((p) => p.holds === true);
    if (holders.length) mem.holderSeenAt = now;
    mem.pair = { known: true, holders: holders.length + (sub.held ? 1 : 0) };
    const mine = { id: state.me, hold_since: state.hold && state.hold.since };
    const older = sub.held ? holders.find((p) => holdBefore(p, mine)) : null;
    const lead = !!sub.held && !older;
    if (lead) {
      setRole('lead', 'leads, holds the meeting\'s right');
      fixPassword('the room password is not what the policy says');
    } else {
      setRole('coadmin', sub.held ? 'holds the meeting\'s right beside a sibling whose hold is older: that one leads'
        : holders.length ? 'a sibling holds the meeting\'s right and leads' : 'no host seat is seen holding the meeting\'s right');
      if (pwWrong && !mem.pwWrongSince) mem.pwWrongSince = now;
      else if (pwWrong && now - mem.pwWrongSince > 6000) fixPassword('the lead has not fixed the password');
      else if (!pwWrong) mem.pwWrongSince = 0;
      // Nobody holds (the lead's seat is gone, or no sibling ever took it): take the free right, the lowest rank first.
      if (!sub.held && !holders.length && sub.moved !== 'revoked'
        && now - Math.max(mem.holderSeenAt || 0, mem.firstLookAt) > HOLDER_GONE_MS + policy.rank * HOLDER_RANK_MS) {
        if (retake('no host seat holds the meeting\'s right: take it')) out.events.push({ type: 'guard.takeover', data: { why: 'no host seat holds the meeting\'s right' } });
      }
    }
    leadDuties(state, policy, mem, now, lead, act, out);
    noBlurDuty(state, policy, mem, now, act, out);
    return out;
  }
  mem.pair = { known: false };
  if (sub.held && sibling && policy.rank > 0) {
    // This seat holds the right and so does (or may) a sibling of lower rank: that one leads.
    setRole('coadmin', 'holds the meeting\'s right; a sibling of lower rank leads');
    if (pwWrong && !mem.pwWrongSince) mem.pwWrongSince = now;
    else if (pwWrong && now - mem.pwWrongSince > 6000) fixPassword('the lead has not fixed the password');
    else if (!pwWrong) mem.pwWrongSince = 0;
    leadDuties(state, policy, mem, now, false, act, out);
  } else if (sub.held) {
    setRole('lead', 'leads, holds the meeting\'s right');
    fixPassword('the room password is not what the policy says');
    leadDuties(state, policy, mem, now, true, act, out);
  } else {
    setRole('coadmin', 'holds the meeting by the shared key; the meeting\'s right is ' + (sub.moved || 'with a sibling or not here yet'));
    if (pwWrong && now - mem.pwWrongSince > 6000) fixPassword('the lead has not fixed the password');
    else if (pwWrong && !mem.pwWrongSince) mem.pwWrongSince = now;
    const leadGone = !sibling && now - Math.max(mem.siblingSeenAt || 0, mem.firstLookAt) > SIBLING_GONE_MS + policy.rank * 20000;
    if (gone && policy.rank === 0) retake(MOVED);
    else if (leadGone && (gone || !sub.held)) {
      if (retake('the lead\'s seat is gone: take the meeting\'s right back')) out.events.push({ type: 'guard.takeover', data: { why: 'the lead\'s seat is gone' } });
    }
    leadDuties(state, policy, mem, now, false, act, out);
  }
  noBlurDuty(state, policy, mem, now, act, out);
  return out;
}

// Two seats hold the right at once (a credential that lets every session hold, or a take made in error): the older
// hold leads, so the incumbent keeps the lead; an equal or unknown age falls to the seat id. Both seats read the same
// signed numbers, so exactly one of them wins.
function holdBefore(a, b) {
  const sa = Number(a.hold_since) > 0 ? Number(a.hold_since) : Infinity, sb = Number(b.hold_since) > 0 ? Number(b.hold_since) : Infinity;
  return sa !== sb ? sa < sb : String(a.id) < String(b.id);
}

// THE SITE MOVED to release `to` and this bot's page runs another: may this seat reload now? Pure, like plan().
// One sibling at a time, so the room always has one: rank 0 goes first while a sibling holds the room; a higher rank
// waits until a sibling is back beside it (a new admin seat, or one that left and came back), or until no sibling has
// been seen for SITE_SIBLING_GONE_MS (it moved to a room this page cannot reach, or it is down), or SITE_WAIT_MAX_MS.
// Any rank waits while a sibling seen moments ago is away (it is moving now): two seats never leave at once.
// Returns { go, why }.
export function siteTurn(state, policy, mem, now, to) {
  const seated = !!(state && state.supported && state.seated);
  const amAdmin = seated && !!(state.host || (state.capture && state.capture.mine));
  const sibs = amAdmin ? (state.people || []).filter((p) => p.id !== state.me && p.admin === true).map((p) => p.id) : [];
  if (sibs.length) mem.siblingSeenAt = now;
  if (!mem.site || mem.site.to !== to) mem.site = { to, at: now, seen: new Map(sibs.map((id) => [id, 0])) };
  const s = mem.site;
  if (!amAdmin) return { go: true, why: 'this seat holds nothing' };
  const here = new Set(sibs);
  if (here.size) {
    for (const id of here) if (!s.seen.has(id)) return { go: true, why: 'a sibling is back beside this seat on a new seat' };
    for (const [id, away] of s.seen) if (here.has(id) && away) return { go: true, why: 'a sibling left and came back' };
    for (const [id] of s.seen) if (!here.has(id)) s.seen.set(id, s.seen.get(id) || now);
    if (policy.rank === 0) return { go: true, why: 'rank 0 moves first while its sibling holds the room' };
  } else {
    for (const [id] of s.seen) s.seen.set(id, s.seen.get(id) || now);
    const since = now - (mem.siblingSeenAt || 0);
    if (!mem.siblingSeenAt || since >= SITE_SIBLING_GONE_MS) return { go: true, why: mem.siblingSeenAt ? 'no sibling beside this seat for ' + Math.round(since / 1000) + ' s' : 'no sibling beside this seat' };
  }
  if (now - s.at >= SITE_WAIT_MAX_MS + Math.max(0, policy.rank - 1) * 60000) return { go: true, why: 'waited ' + Math.round((now - s.at) / 1000) + ' s for a sibling to move first' };
  return { go: false, why: here.size ? 'a sibling of lower rank moves first' : 'a sibling seen moments ago is away (moving now)' };
}

// THE RE-PICK (policy no_blur). A host's own No blur counts only when picked in the meeting after the room's clear right
// came on (the page's 'repick' rule, the same for a person), so a bot that holds the room picks it again through the
// camera chooser when its picture is held. level > 0 while the right is on and no host order holds the bot: not
// picked since the right came on (or picked before it). A pick that does not clear is retried a few times, then said.
function noBlurDuty(state, policy, mem, now, act, out) {
  if (!policy.no_blur) return;
  const c = state.clear;
  if (!c) {
    if (!mem.noBlurGap) { mem.noBlurGap = true; out.events.push({ type: 'guard.gap', data: { what: 'no_blur', note: 'This GifOS page does not say whether the room lets viewers tap to unblur (it needs 0.9.28.34 or newer).' } }); }
    return;
  }
  const stageOk = c.mode !== 'stage' || !policy.stage || !!(state.stage && state.stage.me_on);
  const need = !!c.mode && !c.order && stageOk && !(c.level === 0);
  if (!need) { mem.noBlurTries = 0; return; }
  if (now - mem.noBlurAt < NOBLUR_EVERY_MS) return;
  if (mem.noBlurTries >= NOBLUR_TRIES) {
    if (!mem.noBlurGap) { mem.noBlurGap = true; out.events.push({ type: 'guard.gap', data: { what: 'no_blur', note: 'No blur was picked ' + NOBLUR_TRIES + ' times and this seat\'s picture is still held; trying again in 10 minutes.', clear: c } }); }
    if (now - mem.noBlurAt < NOBLUR_BACKOFF_MS) return;
    mem.noBlurTries = 0;
  }
  mem.noBlurAt = now; mem.noBlurTries++;
  act('guard.noblur', {}, 'the room\'s host right lets viewers tap to unblur: pick No blur in the meeting (only a pick after the right came on counts)');
}

function leadDuties(state, policy, mem, now, lead, act, out) {
  if (policy.blur_all && state.blur_all) {
    if (state.blur_all.offered && !state.blur_all.on) act('guard.blur_all', { on: true }, 'the policy blurs every guest');
    else if (!state.blur_all.offered && !mem.blurGap) { mem.blurGap = true; out.events.push({ type: 'guard.gap', data: { what: 'blur_all', note: 'This GifOS page offers Blur guests only to the host of a private meeting; with no password the room shows no clear video anyway.' } }); }
  }
  const people = state.people || [];
  // Stage off: the lead greets, and a co-admin does not (it does not greet them later either).
  // Stage on: the lead while it is on the Stage, else the bot that is up alone (greets(): one greeter at a time).
  const mayGreet = policy.stage ? greets(lead, state.stage) : lead;
  // Who was here when this bot first looked: not newcomers. A guard that first looks as a co-admin under the pair law cannot
  // know whom the lead has greeted: they wait in its queue as of this look, and are owed a greeting only if the lead is
  // last seen within its own greeting bound of it (the window below); a lead that stays greets them itself.
  if (!mem.seen) {
    mem.seen = new Set(people.map((p) => p.id)); mem.greeting = mayGreet;
    if (!lead && mem.pair && mem.pair.known) for (const p of people) if (p.id !== state.me && p.admin !== true && p.name) mem.queue.push({ id: p.id, name: p.name, at: now });
    return;
  }
  // A person present whom no lead has greeted is owed a greeting. Every admin seat of the bot queues arrivals, the lead or not:
  // one that sat down while this guard was not leading yet is greeted when it leads.
  for (const p of people) {
    if (p.id === state.me) continue;
    if (!mem.seen.has(p.id) && p.name) { mem.seen.add(p.id); mem.queue.push({ id: p.id, name: p.name, at: now }); }
  }
  // Greet only who is still here and not an admin (a sibling, or the room's host). Someone missing from the roster for a tick
  // is forgotten as seen too, so they are a newcomer again when they show (their name still keeps them from a second greeting).
  const guests = new Set(people.filter((p) => p.admin !== true).map((p) => p.id));
  const here = new Set(people.map((p) => p.id));
  mem.queue = mem.queue.filter((q) => { if (!q.id || guests.has(q.id)) return true; if (!here.has(q.id)) mem.seen.delete(q.id); return false; });
  // Taking over the lead: a lead that was there greets within a settle plus a greeting round, so who has waited longer was greeted by it.
  // Under the pair law the old lead was last SEEN holding at mem.holderSeenAt, and nobody greeted from then until now (the
  // takeover takes a while): the window is counted from there, so who sat down shortly before the old lead went is not lost.
  if (lead && !mem.wasLead) mem.leadFrom = mem.pair && mem.pair.known && mem.holderSeenAt ? Math.min(now, mem.holderSeenAt) : now;
  mem.wasLead = lead;
  // Stage on, another bot was up until now: that one greeted, whoever led, so the window is counted from its last sight.
  const otherUp = !!(policy.stage && state.stage && state.stage.other_on);
  if (!mayGreet && otherUp) mem.greeterSeenAt = now;
  // Each bot greets who sat down on its watch: a co-admin whose lead came up beside it still greets the people who were
  // there before that, and steps down after them (planStage waits for mem.finishing).
  if (mayGreet || !otherUp || !state.stage.me_on) mem.watchEnded = 0; else if (mem.greeting && !mem.watchEnded) mem.watchEnded = now;
  if (mayGreet && !mem.greeting) {
    const from = mem.greeterSeenAt || mem.leadFrom || now;
    // The other one is still up: it finishes its own people. It is gone: who it may not have reached is greeted here.
    mem.queue = mem.queue.filter((q) => (otherUp ? q.at >= from : from - q.at < GREET_SETTLE_MS + GREET_EVERY_MS));
  }
  const mine = mem.watchEnded ? (q) => q.at < mem.watchEnded : () => true;
  mem.finishing = !mayGreet && !!mem.watchEnded && !!policy.greet && mem.queue.some(mine);
  mem.greeting = mayGreet || mem.finishing;
  if (!mem.greeting) return;
  if (mayGreet) { mem.leadFrom = 0; mem.greeterSeenAt = 0; }
  // One greeting per PERSON: a rejoin or an embed reload is a new seat id with the same name, and is not greeted again.
  if (!mem.greeted) mem.greeted = new Map();
  mem.queue = mem.queue.filter((q) => { const t = mem.greeted.get(nameKey(q.name)); return t === undefined || now - t >= GREETED_TTL_MS; });
  const due = mem.queue.filter((q) => mine(q) && now - q.at >= GREET_SETTLE_MS);
  if (policy.greet && due.length && now - mem.lastGreet >= GREET_EVERY_MS) {
    mem.lastGreet = now;
    mem.queue = mem.queue.filter((q) => !due.includes(q));
    out.greet = due.map((q) => q.name);
    for (const q of due) mem.greeted.set(nameKey(q.name), now);
  }
}
const nameKey = (n) => String(n || '').trim().toLowerCase();

export function greetingText(template, names, bot) {
  const clean = names.map((n) => String(n || '').replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || 'friend');
  const shown = clean.slice(0, 6), more = clean.length - shown.length;
  const who = shown.length === 1 ? shown[0] : shown.slice(0, -1).join(', ') + (more > 0 ? ', ' + shown[shown.length - 1] + ' and ' + more + ' more' : ' and ' + shown[shown.length - 1]);
  let text = String(template || GREETING).replace('{names}', who);
  if (bot != null && text.includes('{bot}')) text = text.replaceAll('{bot}', firstName(bot) || 'GifOS');
  return text;
}

// ---- the loop over one room ----
export class RoomGuard {
  constructor(ctx, policy, { log, logLimiter } = {}) {
    this.ctx = ctx; this.policy = policy; this.log = log || (() => {});
    if (typeof ctx.holdSecret === 'function') for (const s of [policy.host_password, policy.password, policy.join_password]) ctx.holdSecret(s || '');   // masked everywhere
    this.logLim = logLimiter || makeLimiter();   // a visitor or chat flood must not flood the journal (src/log-limit.js)
    this.mem = newMemory(); this.meetingId = null; this.timer = null; this.busy = false; this.last = null; this.handler = null;
    this.credB64 = policy.credentials ? fs.readFileSync(policy.credentials).toString('base64') : '';
    this.joinFails = 0; this.nextJoin = 0; this.unhook = null;
    if (ctx.credentials && typeof ctx.credentials.guardRoom === 'function') ctx.credentials.guardRoom(roomFromLink(policy.link));
    // A new live release on the site: this guard picks when its bot reloads (siteTurn), not the watch.
    if (ctx.site && typeof ctx.site.claim === 'function') ctx.site.claim();
    this.siteMove = null;   // { from, to, at, why }: this guard left for a new release and is not back in the room yet
  }
  botName() { const n = typeof this.ctx.ourNames === 'function' ? this.ctx.ourNames() : [this.ctx.botName]; return String((n && n[0]) || this.ctx.botName || this.policy.name || ''); }
  async start() {
    if (this.policy.handler) {
      const mod = await import(pathToFileURL(handlerFile(this.policy.handler, this.ctx.cfg.handlerDir)).href);
      this.handler = typeof mod.onMessage === 'function' ? mod.onMessage : (mod.default && mod.default.onMessage) || null;
      if (!this.handler) throw new Error('The guard handler module exports no onMessage.');
    }
    this.hookLines();
    this.timer = setInterval(() => this.tick().catch((e) => this.note('guard.error', { text: String((e && e.message) || e).slice(0, 200) })), TICK_MS);
    await this.tick().catch(() => {});
    return this;
  }
  stop() { clearInterval(this.timer); this.timer = null; if (this.unhook) this.unhook(); }
  note(type, data) {
    try { this.ctx.emit({ type, meeting_id: this.meetingId || undefined, data }); } catch (e) {}
    const r = this.logLim.take(type);   // the kind is the event type: chosen here in code, never by the room
    if (r.ok) this.log(scrub(type + ' ' + JSON.stringify(data), [this.policy.host_password, this.policy.password, this.policy.join_password].concat(typeof this.ctx.secrets === 'function' ? this.ctx.secrets() : [])) + suffix(r));
  }
  live() { const m = this.meetingId && this.ctx.meetings.get(this.meetingId); return m && m.state === 'live' && m.session_id ? m : null; }
  async ensureJoined() {
    if (this.live()) return this.live();
    if (Date.now() < this.nextJoin) return null;
    // Never join on a page the site has moved past: it would sit in a room fresh pages cannot reach.
    const site = this.ctx.site;
    if (site && site.stale()) {
      const from = site.pageVersion(), to = site.latest();
      await site.refresh('a guard joins the room again').catch((e) => this.note('guard.site_reload', { ok: false, error: String((e && e.message) || e).slice(0, 200) }));
      if (!this.siteMove) this.siteMove = { from, to, at: Date.now(), why: 'joining' };
    }
    try {
      // A join that fails (a locked door asks for a password, a full room, a time-out) is tried again after a backoff, on
      // whichever bot driver this process runs; a core seat is no different from a browser one here.
      const { meeting } = await this.ctx.joinByLink(this.policy.link, this.policy.join_password, this.policy.topic || 'guard');
      this.meetingId = meeting.meeting_id; this.joinFails = 0;
      // A new seat starts over, but keeps the clock of its last fresh join for a moved pass (one a minute, never a storm).
      this.mem = Object.assign(newMemory(), { role: 'waiting', lastRetake: this.mem.lastRetake, greeted: this.mem.greeted });
      this.note('guard.joined', { link: this.policy.link.replace(/[?#&]pw=[^&]*/, '') });
      // A handler needs the room's lines. With GIFOS_ALWAYS_TRANSCRIBE=0 the join starts no poll, so the handler and
      // the Stage's "thanks" never heard anyone (seen live 2026-11-24). Poll the lines the page already keeps (chat and
      // others' shared captions); this does not turn on the bot's own Whisper.
      if (this.handler && this.ctx.captions && !meeting.transcribing && typeof this.ctx.captions.start === 'function') {
        await Promise.resolve(this.ctx.captions.start(this.live() || meeting)).catch(() => {});
      }
      return this.live();
    } catch (e) {
      this.joinFails++; this.nextJoin = Date.now() + Math.min(120000, 5000 * 2 ** this.joinFails);
      this.note('guard.join_failed', { text: String((e && e.message) || e).slice(0, 200) });
      return null;
    }
  }
  async tick() {
    if (this.busy) return; this.busy = true;
    try {
      const m = await this.ensureJoined(); if (!m) return;
      const want = this.policy.password || '';
      let st;
      try { st = await this.ctx.bot.room(m.session_id, 'guard.state', { want }); }
      catch (e) {
        // The meeting session is gone (a site deploy moves open pages to the new version and drops Meeting Bot's
        // session frames; seen live: both welcome bots sat out for minutes). Mark the seat gone and join again at the
        // next tick, instead of asking a dead session every tick.
        if (!SESSION_GONE_RE.test(String((e && e.message) || e))) throw e;
        this.note('guard.rejoin', { why: 'the meeting session is gone (the site was updated, or the page dropped it)' });
        if (typeof this.ctx.holdSeat === 'function') this.ctx.holdSeat(m.meeting_id, { state: 'scheduled', session_id: null, transcribing: false, reseat: false });
        this.meetingId = null; this.mem = Object.assign(newMemory(), { role: 'waiting' });
        return;
      }
      // Stage on: who is up, read before plan(), so the seat on the Stage is the one allowed to greet.
      let stageNow = null;
      if (this.policy.stage && st && st.supported && st.seated) {
        let snap = null;
        try { snap = await this.ctx.bot.room(m.session_id, 'stage.get', {}); }
        catch (e) { this.note('guard.stage_failed', { text: String((e && e.message) || e).slice(0, 200) }); }
        if (snap) { stageNow = stageView(st, snap, this.botName()); this.mem.names = stageNow.people.map((q) => q.name); this.mem.stageIds = stageNow.on_stage.filter((q) => !q.bot).map((q) => q.id); st.stage = { me_on: stageNow.me_on, other_on: stageNow.other_on }; }
        else st.stage = { me_on: false, other_on: false };
      }
      // A new live release on the site: reload now if it is this seat's turn (siteTurn), else keep the room meanwhile.
      const site = this.ctx.site;
      if (site && site.stale()) {
        const to = site.latest();
        const turn = siteTurn(st, this.policy, this.mem, Date.now(), to);
        if (turn.go) { await this.siteReload(m, to, turn.why); return; }
        if (!this.siteWaitNoted || this.siteWaitNoted !== to + turn.why) { this.siteWaitNoted = to + turn.why; this.note('guard.site_wait', { to, why: turn.why }); }
      }
      const p = plan(st, this.policy, this.mem, Date.now());
      if (this.siteMove && (p.role === 'lead' || p.role === 'coadmin')) {
        this.note('guard.site_back', { from: this.siteMove.from, to: this.siteMove.to, role: p.role, ms: Date.now() - this.siteMove.at, page: site ? site.pageVersion() : null });
        this.siteMove = null;
      }
      this.last = { at: new Date().toISOString(), role: p.role, participants: st && st.participants, capture: st && st.capture, password_set: st && st.password_set,
        password_ok: st && st.password_ok, subscription: st && st.subscription, blur_all: st && st.blur_all, clear: (st && st.clear) || null,
        // For a sibling's updater (gifos-meet-mcp scripts/self-update.sh): restart only while a sibling holds the room.
        seated: !!(st && st.seated), pair: this.mem.pair || null, sibling_seen_at: this.mem.siblingSeenAt ? new Date(this.mem.siblingSeenAt).toISOString() : null };
      for (const e of p.events) this.note(e.type, e.data);
      for (const a of p.actions) {
        if (a.op === 'guard.rejoin') { await this.rejoin(m, a.why); return; }
        const args = a.op === 'guard.credentials' ? { gif_b64: this.credB64 } : a.args;
        try { const v = await this.ctx.bot.room(m.session_id, a.op, args); this.note('guard.action', { op: a.op, why: a.why, ok: true, v: a.op === 'guard.credentials' ? { loaded: !!(v && v.loaded) } : v }); }
        catch (e) { this.note('guard.action', { op: a.op, why: a.why, ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
      }
      if (p.greet && p.greet.length) {
        const names = this.policy.stage ? p.greet.map((n) => firstName(n)) : p.greet;
        const text = greetingText(this.policy.greet, names, this.policy.stage ? this.botName() : undefined);
        await this.greet(text).then(() => this.note('guard.greeted', { n: p.greet.length, spoken: !!this.policy.voice }), (e) => { this.mem.queue.unshift(...p.greet.map((name) => ({ id: '', name, at: 0 }))); this.note('guard.greet_failed', { text: String(e.message || e).slice(0, 120) }); });
      }
      if (stageNow && stageNow.ok) await this.applyStage(m, planStage(stageNow, this.mem, Date.now(), this.policy));
    } finally { this.busy = false; }
  }
  // What planStage decided: take a free spot, grant one person up or down, thank them, log a full Stage once.
  async applyStage(m, d) {
    if (!d) return;
    if (d.log) this.note('guard.stage', { note: d.log });
    for (const a of d.actions) {
      const args = a.op === 'stage.set' ? { on: !!a.on } : { person_id: a.person_id, on: !!a.on };
      try { const v = await this.ctx.bot.room(m.session_id, a.op, args); this.note('guard.action', { op: a.op, why: d.note, ok: true, v }); }
      catch (e) { this.note('guard.action', { op: a.op, why: d.note, ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
    }
    if (!d.thanks) return;
    try { await this.greet(d.thanks); this.note('guard.stage_thanks', { spoken: !!this.policy.voice }); }
    catch (e) { this.note('guard.stage_thanks', { ok: false, text: String((e && e.message) || e).slice(0, 160) }); }
  }
  // The site moved to release `to`: leave the room, close the bot's page (src/site.js refresh), and join again at the
  // next tick on a fresh page of the live release; plan() takes the room back from 'waiting' like any new seat.
  async siteReload(m, to, why) {
    const site = this.ctx.site;
    const from = site.pageVersion();
    this.note('guard.site_reload', { from, to, why });
    this.siteMove = { from, to, at: Date.now(), why };
    try { await this.ctx.depart(m, 'guard'); }
    catch (e) { this.note('guard.action', { op: 'guard.site_reload', why: 'leave', ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
    await site.refresh(why).catch((e) => this.note('guard.action', { op: 'guard.site_reload', why: 'reload', ok: false, error: String((e && e.message) || e).slice(0, 200) }));
    this.meetingId = null; this.nextJoin = 0;
    this.mem = Object.assign(newMemory(), { role: 'waiting', lastRetake: this.mem.lastRetake, greeted: this.mem.greeted });
  }
  // Leave the room and join it again at the next tick: a page start, the one way a GifOS page takes back a pass that
  // moved to another meeting. The new seat loads the credentials and proves its key again (plan() from 'waiting').
  async rejoin(m, why) {
    try { await this.ctx.depart(m, 'guard'); }
    catch (e) { this.note('guard.action', { op: 'guard.rejoin', why, ok: false, error: String((e && e.message) || e).slice(0, 200) }); return; }
    this.note('guard.action', { op: 'guard.rejoin', why, ok: true });
    this.meetingId = null; this.nextJoin = 0;
    this.mem.role = 'waiting';
  }
  // Chat first (the line people can read), then the same words aloud when the policy has a voice. A voice that
  // fails (no Kokoro on this box) is noted and never fails the greeting: the chat line already went.
  async greet(text) {
    await this.sendChat(text);
    if (!this.policy.voice) return;
    try {
      const said = await this.ctx.bot.interject(this.live().session_id, text.replace(/https?:\/\/\S+/g, '').slice(0, 400), { voice: this.policy.voice });
      if (!said || said.applied === false) throw new Error((said && said.gap) || 'Meeting Bot cannot speak yet');
    }
    catch (e) { this.note('guard.voice_failed', { text: String((e && e.message) || e).slice(0, 160) }); }
  }
  async sendChat(text) {
    const m = this.live(); if (!m) throw new Error('The bot is not in the room.');
    await this.ctx.bot.say(m.session_id, text);
    this.ctx.transcript.append({ meeting_id: m.meeting_id, speaker: this.botName(), text, kind: 'chat' });
  }
  async say(text) {
    const m = this.live(); if (!m) throw new Error('The bot is not in the room.');
    await this.ctx.bot.interject(m.session_id, text);
  }
  // Every chat or spoken line from a person in this room reaches the handler, on the lead only (one answer per line).
  // Stage on: the bot on the Stage answers the person it promoted; every other chat line goes to the lead (msg.open). The join greeting is the other
  // thing this bot says. a line with a seat id is matched by id; one without is matched by name only
  // while the name is unique in the room (shouldAnswer).
  hookLines() {
    if (!this.handler || !this.ctx.transcript || typeof this.ctx.transcript.onLine !== 'function') return;
    const ours = () => new Set(typeof this.ctx.ourNames === 'function' ? this.ctx.ourNames() : [this.botName()]);
    const fn = (row) => {
      if (!row || row.meeting_id !== this.meetingId || ours().has(row.speaker) || (row.kind !== 'chat' && row.kind !== 'speech')) return;
      const msg = { text: row.text, from: row.speaker, fromId: row.speaker_id || '', kind: row.kind, at: row.ts };
      if (this.policy.stage) {
        if (shouldAnswer(this.mem, msg)) {
          if (!noteLine(this.mem, msg, this.policy).answer) return;
        } else if (this.mem.role === 'lead' && this.policy.chat_answers !== false && !this.onStageLine(msg)) {
          // Anyone's chat (a seated guest, an embed viewer) goes to the LEAD alone, so one bot answers each line; the
          // handler decides whether it reads as a question and enforces the per-person limits. A person on the Stage
          // is answered by the bot that promoted them (above).
          msg.open = true;
        } else return;
      } else if (this.mem.role !== 'lead') return;
      const room = { meeting_id: this.meetingId, link: this.policy.link, sendChat: (t) => this.sendChat(String(t).slice(0, 2000)), say: (t) => this.say(String(t).slice(0, 2000)) };
      Promise.resolve().then(() => this.handler(msg, room))
        .catch((e) => this.note('guard.handler_error', { text: String((e && e.message) || e).slice(0, 200) }));
    };
    const off = this.ctx.transcript.onLine(fn);
    this.unhook = typeof off === 'function' ? off : null;
  }
  onStageLine(msg) {
    const ids = this.mem.stageIds || [];
    return !!msg.fromId && ids.some((i) => String(i) === String(msg.fromId) || String(i).startsWith(String(msg.fromId)) || String(msg.fromId).startsWith(String(i)));
  }
  status() {
    const site = this.ctx.site;
    const page = site ? { page: site.pageVersion() || null, live: site.latest() || null, moving: this.siteMove ? { to: this.siteMove.to, since: new Date(this.siteMove.at).toISOString() } : null } : {};
    return { meeting_id: this.meetingId, link: this.policy.link, mode: this.policy.mode, rank: this.policy.rank, password: this.policy.password ? 'held' : 'none', ...(this.last || { role: this.mem.role }), site: page };
  }
}

// GIFOS_GUARD_CONFIG: { "guards": [ policy, ... ] } (paths relative to the file). Started when the server starts.
export async function startGuardsFromConfig(ctx, file, opts = {}) {
  const conf = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(conf.guards) ? conf.guards : [conf];
  const out = [];
  for (const p of list) {
    const pol = normalizePolicy(p, path.dirname(path.resolve(file)));
    // The bot's picture is read when its browser starts, which is after this: the first guard with one sets it.
    if (pol.picture && opts.cfg && !opts.cfg.botPicture) opts.cfg.botPicture = pol.picture;
    out.push(await new RoomGuard(ctx, pol, opts).start());
  }
  return out;
}
