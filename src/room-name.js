// The GifOS room-name rule (copy of the site's js/core/link.js roomName/splitKey; the site holds the rule): 1-64
// characters (code points) after Unicode NFC, trimmed, no "/" and no "&", no control characters, case kept, spaces
// and every other character allowed. The host key derives from the NFC name exactly.
export function roomName(s) {
  if (typeof s !== 'string') return '';
  s = s.normalize('NFC').trim();
  if (!s || /[\/&\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)) return '';
  let n = 0;
  for (const _ of s) n++;
  return n > 64 ? '' : s;
}
// "<name>.<verifier>": the verifier is the LAST "." plus 16-64 hex at the end, so a name may hold dots.
export function splitKey(k) {
  k = String(k || '');
  const m = /^(.+)\.([a-f0-9]{16,64})$/i.exec(k);
  return m ? { room: m[1], v: m[2].toLowerCase() } : { room: k, v: '' };
}
