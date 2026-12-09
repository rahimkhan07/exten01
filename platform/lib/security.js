/**
 * FormPilot AI Platform — security primitives
 * scrypt password hashing, HMAC-signed sessions & license tokens,
 * cookie handling, rate limiting, input validation.
 */
import { randomBytes, scryptSync, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { config } from './config.js';

// ─── Passwords (scrypt) ───────────────────────────────────────────────────────

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected  = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

// ─── HMAC signatures (sessions, license tokens) ───────────────────────────────

function hmac(payload) {
  return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
}

export function signPayload(obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${body}.${hmac(body)}`;
}

export function verifyPayload(token) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = hmac(body);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch (_) {
    return null;
  }
}

// License tokens are signed with the (separate) license secret.
function hmacLicense(payload) {
  return createHmac('sha256', config.licenseSecret || config.sessionSecret).update(payload).digest('base64url');
}

export function signLicenseToken(obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${body}.${hmacLicense(body)}`;
}

export function verifyLicenseToken(token) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = hmacLicense(body);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch (_) {
    return null;
  }
}

// ─── Session cookies ─────────────────────────────────────────────────────────

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function createSessionCookie(userId, role) {
  const payload = { uid: userId, role, exp: Date.now() + SESSION_TTL_MS };
  return `fp_session=${signPayload(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${config.isProd ? '; Secure' : ''}`;
}

export function clearSessionCookie() {
  return 'fp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

export function parseSessionCookie(req) {
  const raw = req.headers.cookie || '';
  const match = raw.match(/(?:^|;\s*)fp_session=([^;]+)/);
  if (!match) return null;
  const payload = verifyPayload(match[1]);
  if (!payload || payload.exp < Date.now()) return null;
  return payload; // { uid, role, exp }
}

// ─── Generic token helpers ───────────────────────────────────────────────────

export function randomToken() {
  return randomBytes(32).toString('base64url');
}

export function sha256(str) {
  return createHash('sha256').update(str).digest('hex');
}

// ─── Rate limiting (in-memory, per-IP) ───────────────────────────────────────

const buckets = new Map(); // ip -> { count, resetAt }

export function rateLimit(key, limit = 30, windowMs = 60_000) {
  const nowMs = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt < nowMs) {
    b = { count: 0, resetAt: nowMs + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b.count <= limit;
}

// periodic cleanup so the map never grows unbounded
setInterval(() => {
  const nowMs = Date.now();
  for (const [k, v] of buckets) if (v.resetAt < nowMs) buckets.delete(k);
}, 5 * 60_000).unref?.();

// ─── Input validation ─────────────────────────────────────────────────────────

export function validEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function validPassword(pw) {
  return typeof pw === 'string' && pw.length >= 8 && pw.length <= 128;
}

export function validName(name) {
  return typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 100;
}

// ─── Razorpay signature verification ─────────────────────────────────────────

/**
 * Verify a Razorpay checkout callback signature:
 *   HMAC-SHA256(order_id + '|' + payment_id, key_secret) === signature
 * In test mode without real keys, a fixed sandbox secret is used so the
 * full purchase flow can be exercised end-to-end deterministically.
 * In production the real key secret is REQUIRED (missing → reject).
 */
export function verifyRazorpayCheckoutSignature(orderId, paymentId, signature) {
  const secret = config.razorpay.keySecret
    || (config.razorpay.mode === 'test' ? 'sandbox_key_secret' : '');
  if (!secret) return false;
  const expected = createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(String(signature || '')), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Verify a Razorpay webhook signature: X-Razorpay-Signature over the raw body.
 * Sandbox fallback secret in test mode only (same rules as above).
 */
export function verifyRazorpayWebhookSignature(rawBody, signature) {
  const secret = config.razorpay.webhookSecret
    || (config.razorpay.mode === 'test' ? 'sandbox_webhook_secret' : '');
  if (!secret) return false;
  const expected = createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(String(signature || '')), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
