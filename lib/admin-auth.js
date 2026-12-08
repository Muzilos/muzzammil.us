import { json } from './stripe.js';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const encoder = new TextEncoder();
export const now = () => Math.floor(Date.now() / 1000);
export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
}
export async function hash(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), n => n.toString(16).padStart(2, '0')).join('');
}
export function newTotpSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => alphabet[n & 31]).join('');
}
export async function totp(secret, step, digits = 6) {
  let bits = 0, value = 0;
  const bytes = [];
  for (const character of secret) {
    const n = alphabet.indexOf(character);
    if (n < 0) throw new Error('Invalid secret');
    value = (value << 5) | n; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = digest.at(-1) & 15;
  return String((new DataView(digest.buffer).getUint32(offset) & 0x7fffffff) % (10 ** digits)).padStart(digits, '0');
}
export async function matchingStep(secret, code, lastStep, time = now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(time / 30);
  for (const candidate of [step, step - 1, step + 1]) {
    if (candidate > lastStep && await totp(secret, candidate) === code) return candidate;
  }
  return null;
}
async function encryptionKey(env) {
  if (!/^[a-f0-9]{64}$/.test(env.ADMIN_ENCRYPTION_KEY || '')) throw new Error('Admin encryption is not configured');
  const bytes = Uint8Array.from(env.ADMIN_ENCRYPTION_KEY.match(/../g), hex => parseInt(hex, 16));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptSecret(env, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(env), encoder.encode(secret)));
  return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...encrypted))}`;
}
export async function decryptSecret(env, value) {
  const [iv, encrypted] = value.split('.').map(part => Uint8Array.from(atob(part), char => char.charCodeAt(0)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await encryptionKey(env), encrypted));
}
export function adminJson(body, status = 200) {
  const response = json(body, status);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}
export function sameOrigin(request) {
  return request.headers.get('Origin') === new URL(request.url).origin;
}
export function cookie(token, expires = 3600) {
  return `__Host-artwork_admin=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${expires}`;
}
export async function sessionFor(request, env) {
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-artwork_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  return env.ARTWORKS_DB.prepare('SELECT hash FROM admin_sessions WHERE hash = ? AND expires > ?').bind(await hash(token), now()).first();
}

export async function completeAuthentication(env, identity, step, { setup = false } = {}) {
  const session = randomToken();
  const clock = now();
  const where = setup
    ? 'AND enabled = 0 AND setup_hash = ? AND setup_expires >= ?'
    : 'AND enabled = 1';
  const guard = setup ? [identity.setup_hash, clock] : [];
  const statements = [
    env.ARTWORKS_DB.prepare(`UPDATE admin_identity SET last_step = ?, enabled = 1, setup_hash = NULL, setup_expires = NULL
      WHERE id = 1 AND last_step < ? AND secret = ? ${where}`).bind(step, step, identity.secret, ...guard),
    // A rejected or concurrently consumed OTP cannot create a session.
    env.ARTWORKS_DB.prepare('INSERT INTO admin_sessions(hash, expires) SELECT ?, ? WHERE changes() = 1').bind(await hash(session), clock + 3600)
  ];
  const results = await env.ARTWORKS_DB.batch(statements);
  if (!results[0].meta.changes) return adminJson({ code: 'authentication_changed', error: 'That code was already used or setup changed. Enter a fresh authenticator code.' }, 401);
  const response = adminJson({ authenticated: true });
  response.headers.set('Set-Cookie', cookie(session));
  return response;
}
export async function rateLimit(request, env, scope = 'login') {
  const clock = now();
  const duration = 900;
  const ip = await hash(request.headers.get('CF-Connecting-IP') || 'local');
  const ipKey = `otp:${scope}:ip:${ip}`;
  const accountKey = `otp:${scope}:account`;
  // Windows start with the first attempt instead of a clock boundary. Each
  // admission is atomic and capped; blocked IPs cannot drain the account quota.
  const results = await env.ARTWORKS_DB.batch([
    env.ARTWORKS_DB.prepare('DELETE FROM admin_attempts WHERE expires <= ?').bind(clock),
    env.ARTWORKS_DB.prepare('DELETE FROM admin_sessions WHERE expires <= ?').bind(clock),
    env.ARTWORKS_DB.prepare(`INSERT INTO admin_attempts(key,count,expires) VALUES(?,1,?)
      ON CONFLICT(key) DO UPDATE SET count = count + 1 WHERE count < 5 RETURNING expires`).bind(ipKey, clock + duration),
    env.ARTWORKS_DB.prepare(`INSERT INTO admin_attempts(key,count,expires) SELECT ?,1,? WHERE changes() = 1
      ON CONFLICT(key) DO UPDATE SET count = count + 1 WHERE count < 10 RETURNING expires`).bind(accountKey, clock + duration)
  ]);
  if (results[2].results.length && results[3].results.length) return { allowed: true };
  const limit = await env.ARTWORKS_DB.prepare(`SELECT max(expires) AS expires FROM admin_attempts
    WHERE (key = ? AND count >= 5) OR (key = ? AND count >= 10)`).bind(ipKey, accountKey).first();
  return { allowed: false, retryAfter: Math.max(1, (limit?.expires || clock + duration) - clock) };
}
