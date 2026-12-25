// The bearer token of HTTP mode. There always is one: GIFOS_MCP_HTTP_TOKEN when the operator sets it, else the one this
// server makes and keeps in GIFOS_MCP_HOME/http-token, a file only its owner can read. Programs of the same user read it
// there; it is never logged.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MADE = /^[A-Za-z0-9_-]{43}$/;   // 32 random bytes, base64url

// The kept token, or '' when there is none to trust: missing, damaged, a link, another user's, or open to other users.
function kept(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return '';
    if (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077))) return '';
    const t = fs.readFileSync(file, 'utf8').trim();
    return MADE.test(t) ? t : '';
  } catch (e) { return ''; }
}

// -> { token, from }: from is the variable's name or the file's path, for the log
export function httpToken(home, env = process.env) {
  const set = String(env.GIFOS_MCP_HTTP_TOKEN || '').trim();
  if (set) return { token: set, from: 'GIFOS_MCP_HTTP_TOKEN' };
  const file = path.join(home, 'http-token');
  let token = kept(file);
  if (!token) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
    try {
      fs.rmSync(file, { force: true });
      try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }   // another server on this home made it first: use that one
    } finally { fs.rmSync(tmp, { force: true }); }
    token = kept(file);
  }
  if (!token) throw new Error('No HTTP token could be kept in ' + file + '.');
  return { token, from: file };
}

const sum = (s) => crypto.createHash('sha256').update(String(s)).digest();
export function bearerOk(header, token) {
  return crypto.timingSafeEqual(sum(header || ''), sum('Bearer ' + token));
}
