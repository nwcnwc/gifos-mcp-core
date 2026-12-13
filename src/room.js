// Meeting features that Meeting Bot's control API (window.MeetingBot) does
// not carry yet: the agenda, running an app in the meeting, the stage,
// signing in as the host, and holding a room as its admin (guard.*). GifOS 0.9.26 has them in the meeting page itself,
// so the bot's browser reaches them in the bot's own meeting frame
// (iframe[data-gifos-meet=<session>], same origin as the page that holds
// Meeting Bot). Everything here acts as the bot's own seat, with the same
// rights any person in that seat has: a guest cannot do what only a host may.
//
// roomPageOp runs INSIDE the browser (Playwright serializes it), so it must
// not use anything from this module's scope.

export const ROOM_OPS = [
  'agenda.get', 'agenda.add', 'agenda.next',
  'app.list', 'app.run', 'app.stop', 'app.state',
  'stage.get', 'stage.set', 'stage.grant',
  'host.signin', 'host.state',
  'guard.state', 'guard.credentials', 'guard.capture', 'guard.password', 'guard.blur_all', 'guard.noblur', 'guard.retake',
];

export const OLD_SITE = 'This GifOS site does not have that yet (it needs GifOS 0.9.26 or newer).';

export async function roomPageOp({ id, op, args, oldSite, waitMs }) {
  const a = args || {};
  const frames = Array.from(document.querySelectorAll('iframe[data-gifos-meet]'));
  const f = frames.find((x) => x.getAttribute('data-gifos-meet') === String(id));
  if (!f) return { ok: false, error: 'The bot is not in that meeting any more.' };
  let w;
  try { w = f.contentWindow; if (!w || !w.document) throw new Error('no window'); }
  catch (e) { return { ok: false, error: 'The meeting page cannot be reached.' }; }
  const g = w.__gifosVideo || {};
  const has = (fn) => typeof fn === 'function';
  const status = () => { try { return has(g.statusText) ? String(g.statusText() || '').trim() : ''; } catch (e) { return ''; } };
  const why = (base) => { const s = status(); return s ? base + ' The meeting says: ' + s : base; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms) => { const end = Date.now() + ms; for (;;) { let v = false; try { v = await test(); } catch (e) { v = false; } if (v || Date.now() >= end) return !!v; await sleep(200); } };
  const admin = () => (has(g.amAdmin) ? !!g.amAdmin() : false);
  const agenda = () => { const c = has(w.__meetContent) ? w.__meetContent() : null; return c && c.agenda ? c.agenda : null; };
  const appState = () => ({
    running: has(g.appActive) ? !!g.appActive() : false,
    name: has(g.appName) && has(g.appActive) && g.appActive() ? String(g.appName() || '').trim() : '',
    started_by_bot: has(g.appIsHost) ? !!g.appIsHost() : false,
    bot_may_run_apps: has(g.canRunApp) ? !!g.canRunApp() : false,
  });
  const stageState = () => {
    const info = has(g.stageInfo) ? g.stageInfo() : null;
    return {
      bot_on_stage: has(g.onStage) ? !!g.onStage() : false,
      bot_may_step_up: has(g.canStageNow) ? !!g.canStageNow() : false,
      on_stage: info && Array.isArray(info.stagers) ? info.stagers.map((s) => ({ id: s.id, name: s.name || null, bot: !!s.me })) : [],
      seats: info && info.cap ? info.cap : null,
      bot_is_host: admin(),
    };
  };
  const apps = async () => {
    const st = w.GifOS && w.GifOS.store;
    if (!st || !has(st.allFileMeta)) return [];
    const files = (await st.allFileMeta()) || [];
    const system = { meet: 1, video: 1, broadcast: 1, appstore: 1 };
    return files.filter((x) => x && x.isApp && !system[x.appId])
      .map((x) => ({ app_id: x.appId || '', name: String(x.name || x.appId || 'App').replace(/\.gif$/i, ''), file_id: x.id }));
  };
  try {
    switch (op) {
      case 'agenda.get': {
        if (!has(w.__meetContent)) return { ok: true, v: { supported: false, note: oldSite } };
        return { ok: true, v: { supported: true, agenda: agenda() } };
      }
      case 'agenda.add': {
        const d = w.__meetContentDo;
        if (!d || !has(d.agendaAdd)) return { ok: false, error: oldSite };
        const now = agenda();
        if (now && !now.local && Array.isArray(now.items) && now.items.length && !a.append) {
          return { ok: false, error: 'This meeting already has an agenda (' + now.items.length + ' items). Pass append:true to add to it.' };
        }
        if (has(d.agendaOpen)) await d.agendaOpen();
        const added = [];
        for (const it of a.items || []) {
          const took = await d.agendaAdd(String(it.title), Math.max(0, Math.min(600, Math.round(Number(it.minutes) || 0))));
          if (!took) {
            return { ok: false, error: why((added.length ? 'Added ' + added.length + ' items, then ' : '') + 'GifOS did not take "' + it.title + '". In a private meeting only the host may change the agenda: sign the bot in with sign_in_as_host.') };
          }
          added.push(String(it.title));
        }
        return { ok: true, v: { added, agenda: agenda() } };
      }
      case 'agenda.next': {
        const d = w.__meetContentDo;
        if (!d || !has(d.agendaNext)) return { ok: false, error: oldSite };
        const before = agenda();
        if (!before || !before.n) return { ok: false, error: 'This meeting has no agenda yet. Use set_agenda first.' };
        const took = await d.agendaNext();
        if (!took) return { ok: false, error: why('GifOS did not move the agenda on. Only the person who shared it (or the host) may.') };
        return { ok: true, v: { agenda: agenda() } };
      }
      case 'app.list': return { ok: true, v: { apps: await apps(), ...appState() } };
      case 'app.state': return { ok: true, v: appState() };
      case 'app.run': {
        if (!has(g.runAppForTest)) return { ok: false, error: oldSite };
        if (has(g.canRunApp) && !g.canRunApp()) return { ok: false, error: why('The bot may not run apps in this meeting. In a private meeting, only the host and people the host allows may.') };
        const want = String(a.app || '').trim().toLowerCase();
        const list = await apps();
        const hit = list.find((x) => x.app_id.toLowerCase() === want) || list.find((x) => x.name.toLowerCase() === want)
          || list.find((x) => x.name.toLowerCase().replace(/\s+/g, '') === want.replace(/\s+/g, ''));
        if (!hit) return { ok: false, error: 'No app named "' + a.app + '" is installed for the bot. Installed: ' + list.map((x) => x.name).slice(0, 40).join(', ') + '.' };
        await g.runAppForTest(hit.file_id, hit.name);
        const up = await until(() => g.appActive(), waitMs || 15000);
        if (!up) return { ok: false, error: why(hit.name + ' did not start in the meeting.') };
        // The app's abilities sheet opens on the bot's own page too. The bot's
        // operator asked for this app, so it keeps the abilities the app
        // declares (checked by default) and closes the sheet with Confirm & Save.
        // A link's ask (#perm-go) is never accepted here.
        await until(() => { const d = w.document.querySelector('.perm-box button.done:not(#perm-go)'); if (d) d.click(); return !!d; }, 3000);
        return { ok: true, v: { started: hit.name, app_id: hit.app_id, ...appState() } };
      }
      case 'app.stop': {
        if (!has(g.stopAppForTest)) return { ok: false, error: oldSite };
        if (has(g.appActive) && !g.appActive()) return { ok: true, v: { stopped: false, note: 'No app is running.', ...appState() } };
        if (has(g.appIsHost) && !g.appIsHost()) return { ok: false, error: 'Someone else started this app; the bot can only stop an app it started.' };
        await g.stopAppForTest();
        await until(() => !g.appActive(), 5000);
        return { ok: true, v: { stopped: true, ...appState() } };
      }
      case 'stage.get': {
        if (!has(g.stageInfo)) return { ok: false, error: oldSite };
        return { ok: true, v: stageState() };
      }
      case 'stage.set': {
        if (!has(g.setStageForTest)) return { ok: false, error: oldSite };
        const on = !!a.on;
        if (on && has(g.canStageNow) && !g.canStageNow()) return { ok: false, error: why('The bot may not step on the stage here. In a private meeting, the host has to allow it (or sign the bot in as host).') };
        if (on && stageState().seats && stageState().on_stage.length >= stageState().seats && !stageState().bot_on_stage) return { ok: false, error: 'The stage is full. Someone has to step down first.' };
        await g.setStageForTest(on);
        await until(() => (has(g.onStage) ? !!g.onStage() === on : true), 5000);
        return { ok: true, v: stageState() };
      }
      case 'stage.grant': {
        if (!has(g.grantApp)) return { ok: false, error: oldSite };
        if (!admin()) return { ok: false, error: 'Only a host can allow someone on the stage. Sign the bot in with sign_in_as_host first.' };
        const pid = String(a.person_id || '');
        await g.grantApp(pid, !!a.on);
        return { ok: true, v: { person_id: pid, allowed: !!a.on, ...stageState() } };
      }
      case 'host.state': return { ok: true, v: { bot_is_host: admin(), host_room: !!(w.document.getElementById('admbtn') && w.document.getElementById('admbtn').style.display !== 'none') } };
      case 'host.signin': {
        if (admin()) return { ok: true, v: { bot_is_host: true, note: 'Already signed in as host.' } };
        const doc = w.document;
        const btn = doc.getElementById('admbtn');
        const pass = doc.getElementById('adm-pass');
        const go = doc.getElementById('adm-enable');
        if (!btn || !pass || !go) return { ok: false, error: oldSite };
        if (btn.style.display === 'none') return { ok: false, error: 'No one has taken over as host in this public majority-rules meeting (open meeting), so there is nothing to sign in to.' };
        btn.click();
        pass.value = String(a.password || '');
        go.click();
        pass.value = '';
        const ok = await until(() => admin(), waitMs || 15000);
        const modal = doc.getElementById('adm-modal');
        if (modal) modal.style.display = 'none';
        if (!ok) return { ok: false, error: 'That host password did not sign the bot in.' };
        return { ok: true, v: { bot_is_host: true } };
      }
      // ---- guard: hold a room as its admin (src/guard.js) ----
      // What the bot's seat knows about the room's admin, password and people. An open room's admin is the
      // subscriber who captured it ("Make me host"); every page shows the plain note #capnote while a capture holds,
      // and the password button is the captor's alone (disabled for everyone else).
      case 'guard.state': {
        const doc = w.document;
        const d = has(g.debugDump) ? g.debugDump() : {};
        // The page's rights face (GifOS 0.9.28.116+: GifOS.rights {install, in, retake}, permissions only); an older page
        // has the purchase object GifOS.meetSubs instead, read here for held/moved only (never which credential).
        const R = w.GifOS && w.GifOS.rights;
        const face = !!(R && has(R.install) && has(R.in));
        const M = !face && w.GifOS && w.GifOS.meetSubs;
        const mt = M && has(M.meeting) ? M.meeting() : null;
        // What the seat may do: the signed line items held now (GifOS.rights()). null: an older page.
        const rights = R && has(R) ? await R().catch(() => null) : null;
        const vis = (el) => !!(el && el.style.display !== 'none');
        const note = doc.getElementById('capnote'), cb = doc.getElementById('capbtn'), pwb = doc.getElementById('pwbtn'), ba = doc.getElementById('blurall');
        const capOn = vis(note);
        const ids = has(g.rosterIdsNow) ? g.rosterIdsNow() : [];
        // The seats this page has proven admins: their signed orders verified against the room's admin key (a captured
        // room's capture key, a host room's host key). A sibling bot is one of them; a name proves nothing (src/guard.js).
        const admins = new Set((has(g.adminsHere) ? g.adminsHere() : []).map(String));
        // Raised hands, when this page exposes them (window.__gifosVideo.handQueue: { id, name, t }).
        // Absent means the hand is down. A page without handQueue leaves the field off, so older reads stay the same.
        // Per-person bot bits are not on this API (they live on the agent people list). A sibling is an admin.
        let hands = null;
        if (has(g.handQueue)) {
          hands = new Map();
          try { for (const h of g.handQueue() || []) if (h && h.id != null) hands.set(String(h.id), typeof h.t === 'number' && h.t > 0 ? h.t : null); }
          catch (e) { hands = null; }
        }
        let holdsBy = null;
        try { const h = has(g.holdsHere) ? g.holdsHere() : null; if (h && h.known === true && h.me && h.by) holdsBy = h; } catch (e) { holdsBy = null; }
                return { ok: true, v: {
          supported: !!(note && cb && pwb && (face || (M && has(M.useFile)))),
          retake: !!(face && has(R.retake)),   // the page takes this meeting's right back itself (guard.retake)
          seated: !!(d.me && d.me.state === 3), participants: d.participants || 0, me: d.me ? d.me.peer : null,
          admin_room: has(g.hasAdmin) ? !!g.hasAdmin() : false, host: admin(),
          capture: { on: capOn, mine: capOn && !!pwb && !pwb.disabled, can_take: vis(cb) && !cb.disabled },
          password_set: has(g.roomPw) ? !!g.roomPw() : null,
          password_ok: has(g.roomPw) ? String(g.roomPw() || '') === String(a.want || '') : null,
          locked_out: (() => { const m = doc.getElementById('pw-modal'); return !!(m && m.style.display && m.style.display !== 'none' && m.dataset.mode === 'join'); })(),
          // This meeting's right: {held, moved}, whatever credential carries it (src/guard.js never asks which).
          subscription: (() => {
            if (face) { const rt = R.in(null); return rt ? { held: !!rt.held, moved: rt.moved || null } : null; }
            const pm = M && has(M.passMeeting) ? M.passMeeting() : null;
            if (!mt && !pm) return null;
            const held = !!(mt && mt.held) || !!(pm && pm.held);
            return { held, moved: held ? null : ((pm && pm.moved) || (mt && mt.moved) || null) };
          })(),
          rights,
          // WHO HOLDS (the pair law, src/guard.js): each admin's signed statement names its hold on the meeting's right.
          // The page hook holdsHere() reads them; a page without it leaves holds_known off and the old law stands.
          ...(holdsBy ? { holds_known: true, hold: { held: !!holdsBy.me.held, since: Number(holdsBy.me.since) || 0, exp: Number(holdsBy.me.exp) || 0 } } : {}),
          subs_on: face || !!(M && has(M.enabled) && M.enabled()),
          blur_all: ba ? { offered: vis(ba), on: ba.classList.contains('on') } : null,
          // The room's clear right as this seat reads it (GifOS 0.9.28.34+), for guard.noblur: mode '' (none), 'stage' or
          // 'all'; level is what this seat sends (blurLevelFor('me'): 0 is clear); order: a host's blur order is on this
          // seat. null: an older page.
          clear: (() => {
            if (!has(g.clearStateForTest) || !has(g.blurClassOf) || !has(g.outboundKind)) return null;
            try {
              const cs = g.clearStateForTest() || {};
              const me = d.me ? d.me.peer : null;
              return { mode: String(cs.mode || ''), level: g.blurClassOf('me'), out: String(g.outboundKind() || ''), blur: has(g.myBlur) ? g.myBlur() : null,
                cam_off: has(g.camOff) ? !!g.camOff() : null, order: !!(me && has(g.modOn) && g.modOn(me, 'blur')) };
            } catch (e) { return null; }
          })(),
          people: ids.map((pid) => {
            const row = { id: String(pid), name: (has(g.nameOf) ? g.nameOf(pid) : '') || '', admin: admins.has(String(pid)) };
            if (hands) row.hand = hands.has(String(pid)) ? hands.get(String(pid)) : null;
            if (holdsBy) {
              const me = d.me ? String(d.me.peer) : null, k = String(pid);
              row.holds = k === me ? !!holdsBy.me.held : (row.admin ? (k in holdsBy.by ? holdsBy.by[k] : null) : false);
              row.hold_since = row.holds === true ? Number(k === me ? holdsBy.me.since : (holdsBy.since || {})[k]) || 0 : 0;
            }
            return row;
          }),
        } };
      }
      // Load a subscription file (the GifOS credentials GIF) into the bot's browser, so its seat joins with that plan.
      case 'guard.credentials': {
        const R = w.GifOS && w.GifOS.rights, M = w.GifOS && w.GifOS.meetSubs;
        const bytes = Uint8Array.from(w.atob(String(a.gif_b64 || '')), (c) => c.charCodeAt(0));
        if (R && has(R.install)) { const st = await R.install(bytes); return { ok: true, v: { loaded: true, took: st && st.took ? st.took : null } }; }
        if (!M || !has(M.useFile)) return { ok: false, error: oldSite };
        const st = await M.useFile(bytes);
        return { ok: true, v: { loaded: true, status: st && st.status ? st.status : null } };
      }
      // Take this meeting's right back with a fresh join of it (the page's own; any credential). -> {held, moved}
      case 'guard.retake': {
        const R = w.GifOS && w.GifOS.rights;
        if (!R || !has(R.retake)) return { ok: false, error: oldSite };
        const rt = await R.retake(null);
        return { ok: true, v: rt ? { held: !!rt.held, moved: rt.moved || null } : null };
      }
      // "Make me host": the page's own button (shown to a staff-pass holder in an open room nobody holds).
      case 'guard.capture': {
        const b = w.document.getElementById('capbtn');
        if (!b) return { ok: false, error: oldSite };
        if (b.style.display === 'none' || b.disabled) return { ok: false, error: 'The page does not offer "Make me host" now (the room is held, or the subscription has no ticket for this meeting yet).' };
        b.click();
        return { ok: true, v: { tapped: true } };
      }
      // Set or clear the room password with the page's own Password dialog ('' clears).
      case 'guard.password': {
        const doc = w.document;
        const b = doc.getElementById('pwbtn'), i = doc.getElementById('pw-new'), s = doc.getElementById('pw-save');
        if (!b || !i || !s) return { ok: false, error: oldSite };
        if (b.disabled) return { ok: false, error: 'The password belongs to whoever runs this meeting (its host, or whoever took charge of it), and the bot is not it.' };
        b.click(); i.value = String(a.value || '');
        if (has(s.onclick)) s.onclick(); else s.click();
        i.value = '';
        return { ok: true, v: { set: !!a.value } };
      }
      // "Blur guests": the admin's one room-wide blur.
      case 'guard.blur_all': {
        const b = w.document.getElementById('blurall');
        if (!b || b.style.display === 'none') return { ok: false, error: 'The page does not offer Blur guests to the bot here (it is a host control in a private meeting).' };
        if (b.classList.contains('on') !== !!a.on) b.click();
        return { ok: true, v: { on: b.classList.contains('on') } };
      }
      // "No blur", picked the way a person picks it: the camera button's chooser (#cam, then #campick-none, which is the
      // page's pickCamera(0): setPersonalBlur(0, asked)). In a room whose host's right lets viewers tap to unblur, only a
      // No blur picked in the meeting AFTER that right came on counts (the page's 'repick' rule), so the guard picks it
      // again when the right arrives. The chooser opens only while the camera is off, and its pick turns the camera on;
      // the camera goes back to how it was (a bot without a camera shows its picture, which the pick clears too).
      case 'guard.noblur': {
        const doc = w.document;
        const cam = doc.getElementById('cam'), none = doc.getElementById('campick-none');
        if (!cam || !none || !has(g.camOff) || !has(g.myBlur)) return { ok: false, error: oldSite };
        const lim = Math.min(waitMs || 8000, 8000);
        const wasOff = !!g.camOff();
        if (!wasOff) {
          cam.click();   // camera on: the button turns it off (the chooser opens only for a camera that is off)
          if (!(await until(() => g.camOff(), lim))) return { ok: false, error: why('The camera did not turn off for the No blur pick.') };
          await sleep(300);
        }
        cam.click();
        const open = () => (has(g.camChooserOpenForTest) ? !!g.camChooserOpenForTest() : true);
        if (!(await until(open, Math.min(lim, 4000)))) return { ok: false, error: why('The camera chooser did not open.') };
        none.click();
        await until(() => g.myBlur() === 0, Math.min(lim, 4000));
        // The page may explain a hold in its blur dialog; a person reads it and taps OK.
        const bw = doc.getElementById('blurwhy-modal'), bok = doc.getElementById('blurwhy-ok');
        if (bw && bok && bw.style.display !== 'none' && bw.style.display !== '') bok.click();
        const on = await until(() => !g.camOff(), lim);
        if (wasOff && on) { cam.click(); await until(() => g.camOff(), lim); }
        return { ok: true, v: { picked: g.myBlur() === 0, camera: g.camOff() ? 'off' : 'on', out: has(g.outboundKind) ? String(g.outboundKind()) : null,
          level: has(g.blurClassOf) ? g.blurClassOf('me') : null } };
      }
      default: return { ok: false, error: 'Unknown room op.' };
    }
  } catch (e) {
    return { ok: false, error: why(String((e && e.message) || e)) };
  }
}

// Take Turns (GifOS 0.9.26 Tools app) runs in a sandboxed frame inside the
// meeting page, with no API of its own: it is read and pressed the way a
// person does. turnsPageOp runs inside that app frame.
export const TURNS_OPS = ['turns.state', 'turns.next', 'turns.back', 'turns.pass', 'turns.restart', 'turns.shuffle', 'turns.timer'];

export function turnsPageOp({ op, args }) {
  const $ = (s) => document.querySelector(s);
  const txt = (s) => { const e = $(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
  const txtOf = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
  const read = () => ({
    up_now: txt('#who') || null,
    up_next: txt('#upnext b') || null,
    item: txt('#item') || null,
    turn: txt('#turnno') || null,
    time_left: txt('#timeleft') || null,
    here: txt('#chip') || null,
    order: Array.from(document.querySelectorAll('#order li')).map((li) => ({ name: txtOf(li.querySelector('.nm')), current: li.classList.contains('cur') })),
    note: txt('#note') || txt('#stagenote') || null,
  });
  const press = (sel) => {
    const b = $(sel);
    if (!b || b.hidden || b.disabled) return false;
    b.click();
    return true;
  };
  if (!$('#who') && !$('#next')) return { ok: false, error: 'The app running in this meeting is not Take Turns.' };
  const sel = { 'turns.next': '#next', 'turns.back': '#back', 'turns.pass': '#pass', 'turns.restart': '#restart', 'turns.shuffle': '#shuffle' }[op];
  if (op === 'turns.state') return { ok: true, v: read() };
  if (op === 'turns.timer') {
    const secs = Math.round(Number(args && args.seconds) || 0);
    if (!press('#timers button[data-t="' + secs + '"]')) return { ok: false, error: 'Take Turns has timers of 0 (off), 60, 120, 180, 300 or 600 seconds.' };
    return { ok: true, v: read() };
  }
  if (!sel) return { ok: false, error: 'Unknown Take Turns op.' };
  if (!press(sel)) return { ok: false, error: 'That Take Turns button is not available to the bot right now. In a private meeting, the host leads Take Turns.' };
  return { ok: true, v: read() };
}
