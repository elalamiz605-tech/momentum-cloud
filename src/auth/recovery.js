// Recovery codes: 16 characters from an unambiguous alphabet (no 0/O, 1/I), shown once,
// stored as a SHA-256 hash. Used to reset a forgotten password without an e-mail service.
import { randomInt, createHash } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRecoveryCode() {
  let s = '';
  for (let i = 0; i < 16; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s.match(/.{4}/g).join('-');
}

/** Accepts the code with or without dashes/spaces, in any case. */
export const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashRecoveryCode = (code) => createHash('sha256').update(normalizeCode(code)).digest('hex');
