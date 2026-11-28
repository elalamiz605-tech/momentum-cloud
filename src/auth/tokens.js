// Session tokens: 32 random bytes, sent to the client once, stored hashed.
import { randomBytes, createHash } from 'node:crypto';

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
