// REV-275: a random secret that never starts with "-", so a command line (mc alias set) cannot read it as a flag.
// Plain Node, no dependencies: it runs before `npm install`.
import crypto from 'node:crypto';

export function randomToken(bytes, draw = crypto.randomBytes) {
  let token;
  do {
    token = draw(bytes).toString('base64url');
  } while (token.startsWith('-'));
  return token;
}
