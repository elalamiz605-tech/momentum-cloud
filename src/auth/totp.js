// TOTP (RFC 6238) with HMAC-SHA1, 6 digits, 30-second steps: works with Google Authenticator,
// Authy, 1Password, Aegis… No dependency: base32 and HMAC come from node:crypto.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(randomBytes(20));

export function totpAt(secret, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h[off] & 0x7f) << 24 | h[off + 1] << 16 | h[off + 2] << 8 | h[off + 3]) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

export const counterNow = (at = Date.now(), step = 30) => Math.floor(at / 1000 / step);

/** Checks a code against the current step and its neighbours (clock drift). Returns the matching counter, or 0. */
export function verifyTotp(secret, code, { at = Date.now(), window = 1, notBefore = 0 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return 0;
  const now = counterNow(at);
  for (let i = -window; i <= window; i++) {
    const counter = now + i;
    if (counter <= notBefore) continue; // already used (or older): no replay
    const expected = totpAt(secret, counter);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return counter;
  }
  return 0;
}

export const otpauthURL = (secret, account, issuer = 'Momentum') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
