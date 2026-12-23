// Invite details: the room password is listed for the guest to type and is
// never inside a link. The host password is never an input. Nothing here
// sends anything or writes a calendar file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatInvite, plainLink, urlsOf, PASSWORD_LINK_NOTE, meetingInvite, broadcastInvite, parseWhen } from '../../src/invite.js';

const ADMIN = 'HarborNorth77';
const ROOM = 'guest-ticket-9';

function urlsContain(text, secret) {
  return urlsOf(text).some((u) => u.includes(secret));
}

test('an invite lists the room password beside a plain link', () => {
  const link = 'https://gifos.app/run.html#room=demoroom123&password=' + ROOM + '&pw=' + ROOM;
  const invite = formatInvite({ topic: 'Demo', link, roomPassword: ROOM, startTime: '17:00' });
  assert.equal(urlsContain(invite.email, ROOM), false);
  assert.equal(urlsContain(JSON.stringify(invite.calendar), ROOM), false);
  assert.match(invite.email, new RegExp(ROOM));
  assert.match(invite.calendar.description, new RegExp(ROOM));
  assert.equal(invite.calendar.url.includes(ROOM), false);
  assert.equal(invite.link.includes('password='), false);
  assert.match(invite.email, /type this yourself/);
  assert.match(invite.email, /Paid one-click links/);
  assert.equal(invite.email.includes(ADMIN), false);
  assert.equal(JSON.stringify(invite).includes(ADMIN), false);
  assert.equal(PASSWORD_LINK_NOTE.includes('http'), false);
});

test('a link that carries the password in a parameter is refused; a room, host or path that holds it by chance is not', () => {
  assert.throws(() => plainLink('https://gifos.app/run.html#room=abc&x=' + ROOM, ROOM), /must not contain the room password/);
  assert.throws(() => plainLink('https://gifos.app/run.html?x=' + encodeURIComponent(ROOM) + '#room=abc', ROOM), /must not contain the room password/);
  assert.equal(plainLink('https://gifos.app/meet#room=test', 'test'), 'https://gifos.app/meet#room=test', 'room test, password test');
  for (const pw of ['meet', 'room', 'app', '1', 'gifos']) assert.equal(plainLink('https://gifos.app/meet#room=r1b2&v=0a1b', pw), 'https://gifos.app/meet#room=r1b2&v=0a1b', pw);
  assert.equal(plainLink('https://gifos.app/meet#room=abc&p=' + ROOM, ROOM), 'https://gifos.app/meet#room=abc', 'a password key is taken out');
});

test('a local time is read in its time zone; an ISO time with an offset is as written', () => {
  assert.equal(new Date(parseWhen('2026-10-20T17:00', 'America/Los_Angeles')).toISOString(), '2026-10-21T00:00:00.000Z');
  assert.equal(new Date(parseWhen('2026-03-08T03:30', 'America/New_York')).toISOString(), '2026-03-08T07:30:00.000Z');
  assert.equal(new Date(parseWhen('2026-10-20T17:00:00-04:00', 'Asia/Tokyo')).toISOString(), '2026-10-20T21:00:00.000Z');
  assert.equal(parseWhen('', 'UTC'), null);
  assert.throws(() => parseWhen('next tuesday', 'UTC'), /Not a time/);
  assert.throws(() => parseWhen('2026-10-20T17:00', 'Mars/Olympus'), /Unknown time zone/);
});

test('a meeting invite has every detail an invite needs, as fields and as text', () => {
  const link = 'https://gifos.app/run.html#room=demoroom123&v=3783bb03122c41d92d295bab';
  const inv = meetingInvite({ title: 'Budget review', link, start: '2026-10-20T17:00', end: '2026-10-20T18:30', timezone: 'America/Los_Angeles', description: 'Q4 numbers.', roomPassword: ROOM, hostName: 'Ada' });
  assert.equal(inv.kind, 'meeting');
  assert.equal(inv.title, 'Budget review');
  assert.deepEqual(inv.start, { iso: '2026-10-21T00:00:00.000Z', timezone: 'America/Los_Angeles', local: '2026-10-20 17:00' });
  assert.equal(inv.end.local, '2026-10-20 18:30');
  assert.equal(inv.join_url, link);
  assert.equal(inv.description, 'Q4 numbers.');
  assert.equal(inv.admit.how, 'password');
  assert.equal(inv.admit.room_password, ROOM);
  assert.match(inv.roles.host, /Ada/);
  assert.match(inv.roles.notes, /Sending captions/);
  for (const piece of ['Budget review', '2026-10-20 17:00', 'America/Los_Angeles', 'Q4 numbers.', link, ROOM]) assert.ok(inv.text.includes(piece), piece);
  assert.equal(urlsContain(inv.text, ROOM), false);
  assert.equal(inv.calendar.location, link);
  assert.equal(JSON.stringify(inv).includes('BEGIN:VCALENDAR'), false, 'no calendar file is made');
  const open = meetingInvite({ title: 'Stand-up', link: 'https://gifos.app/run.html#room=abc', start: '2026-10-20T09:00Z' });
  assert.equal(open.admit.how, 'link');
  assert.equal(open.end.iso, '2026-10-20T10:00:00.000Z', 'an hour by default');
  assert.equal(open.timezone, 'UTC');
  assert.equal(meetingInvite({ title: 'Later', link: 'https://gifos.app/run.html#room=abc' }).start, null);
  assert.equal(meetingInvite({ link: 'https://gifos.app/run.html#room=abc', townHall: true }).kind, 'meeting', 'GifOS 0.9.26 has no town hall');
  assert.throws(() => meetingInvite({ link: 'https://gifos.app/run.html#room=abc', start: '2026-10-20T10:00Z', end: '2026-10-20T09:00Z' }), /end must be after start/);
});

test('a broadcast invite says how to watch, when it starts, and the room password when there is one', () => {
  const link = 'https://gifos.app/cast#room=svc&v=3783bb03122c41d92d295bab&at=1792540800';
  const inv = broadcastInvite({ title: 'Sunday service', link, start: '2026-10-25T10:00', timezone: 'America/Chicago', description: 'Live from the hall.' });
  assert.equal(inv.kind, 'broadcast');
  assert.equal(inv.watch_url, link);
  assert.equal('visit_url' in inv, false, 'GifOS 0.9.26 has no Visit link');
  assert.equal(inv.start.local, '2026-10-25 10:00');
  assert.match(inv.roles.early, /countdown/);
  assert.match(inv.roles.after, /The stage is clear/);
  assert.match(inv.text, /Watch: /);
  assert.doesNotMatch(inv.text, /Visit/);
  assert.match(inv.text, /No account or password needed/);
  const pw = broadcastInvite({ link, roomPassword: 'pew-42' });
  assert.equal(pw.admit.how, 'password');
  assert.match(pw.text, /Room password .*pew-42/);
  assert.equal(pw.watch_url.includes('pew-42'), false);
});
