/**
 * FormPilot AI Platform — end-to-end API test
 * Boots the real server (child process, temp DB, sandbox Razorpay mode)
 * and exercises the entire commercial flow.
 *
 * Run: node test/platform.test.js
 */
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT      = join(__dirname, '..');
const PORT      = 8899;
const BASE      = `http://127.0.0.1:${PORT}`;

const ADMIN_EMAIL    = 'admin@test.local';
const ADMIN_PASSWORD = 'AdminPass123!';

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

// ─── HTTP helpers ────────────────────────────────────────────────────────────

let cookieJar = {};

async function call(method, path, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const jarKeys = Object.keys(cookieJar);
  if (jarKeys.length) headers.Cookie = jarKeys.map(k => `${k}=${cookieJar[k]}`).join('; ');

  const res = await fetch(BASE + path, {
    method,
    headers: body !== undefined ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  // capture set-cookie
  const raw = res.headers.getSetCookie?.() || [];
  for (const c of raw) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq), val = pair.slice(eq + 1);
    if (c.includes('Max-Age=0')) delete cookieJar[name];
    else cookieJar[name] = val;
  }

  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

// ─── Boot the server ─────────────────────────────────────────────────────────

const tmpDir = mkdtempSync(join(tmpdir(), 'formpilot-test-'));
const server = spawn(process.execPath, [join(ROOT, 'platform', 'server.js')], {
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PLATFORM_PORT: String(PORT),
    DB_PATH: join(tmpDir, 'test.db'),
    APP_URL: BASE,
    SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789abcdef',
    LICENSE_SECRET: 'test-license-secret-0123456789abcdef0123456789abcdef',
    ADMIN_EMAIL: ADMIN_EMAIL,
    ADMIN_PASSWORD: ADMIN_PASSWORD,
    RAZORPAY_MODE: 'test',
    SMTP_HOST: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stdoutBuf = '';
server.stdout.on('data', (d) => { stdoutBuf += d.toString(); });

async function waitForLink(kind, timeoutMs = 10_000) {
  const start = Date.now();
  const re = kind === 'verify'
    ? /verify\?token=([A-Za-z0-9_-]+)/
    : /reset-password\?token=([A-Za-z0-9_-]+)/;
  while (Date.now() - start < timeoutMs) {
    const m = stdoutBuf.match(re);
    if (m) return m[1];
    await new Promise(r => setTimeout(r, 100));
  }
  return null;
}

async function waitServer(timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}

// ─── The flow ────────────────────────────────────────────────────────────────

const results = [];
try {
  console.log('\n── boot ──');
  ok(await waitServer(), 'server boots and /api/health responds');

  // 1. Registration
  console.log('\n── registration ──');
  let r = await call('POST', '/api/auth/register', {
    fullName: 'Buyer One', email: 'buyer1@test.local',
    password: 'Password123!', confirmPassword: 'Password123!', acceptTerms: true,
  });
  ok(r.status === 201 && r.data.success, 'register succeeds', JSON.stringify(r.data));

  r = await call('POST', '/api/auth/register', {
    fullName: 'Buyer One', email: 'buyer1@test.local',
    password: 'Password123!', confirmPassword: 'Password123!', acceptTerms: true,
  });
  ok(r.status === 409, 'duplicate email rejected');

  r = await call('POST', '/api/auth/register', {
    fullName: 'B', email: 'bad-email', password: 'short', confirmPassword: 'short', acceptTerms: true,
  });
  ok(r.status === 400, 'invalid input rejected');

  // 2. Email verification
  console.log('\n── email verification ──');
  const verifyToken = await waitForLink('verify');
  ok(!!verifyToken, 'verification token issued (dev mailer)');
  r = await call('GET', `/api/auth/verify?token=${verifyToken}`);
  ok(r.status === 200 && r.data.success, 'email verified via token');

  // 3. Login + session
  console.log('\n── login / session ──');
  r = await call('POST', '/api/auth/login', { email: 'buyer1@test.local', password: 'Password123!' });
  ok(r.status === 200 && r.data.user.email === 'buyer1@test.local', 'login succeeds');

  r = await call('GET', '/api/auth/me');
  ok(r.status === 200 && r.data.user.emailVerified === true, 'session cookie works');
  ok(r.data.user.accountStatus === 'payment_pending', 'status = payment_pending after verification');

  r = await call('POST', '/api/auth/login', { email: 'buyer1@test.local', password: 'wrong' });
  ok(r.status === 401, 'wrong password rejected');

  // 4. License login BEFORE payment → must be refused
  console.log('\n── licensing (pre-payment) ──');
  r = await call('POST', '/api/license/login', { email: 'buyer1@test.local', password: 'Password123!' });
  ok(r.status === 402 && r.data.code === 'no_entitlement', 'extension login refused without entitlement');

  // 5. Purchase: order creation
  console.log('\n── payment (sandbox) ──');
  r = await call('POST', '/api/pay/create-order');
  ok(r.status === 201 && r.data.order && r.data.order.amount === 9900, 'order created for ₹99');
  const orderId = r.data.order?.id;

  r = await call('POST', '/api/pay/create-order');
  ok(r.status === 200 && r.data.order?.id === orderId, 'pending order reused (no duplicates)');

  // 6. Checkout verification with a FORGED signature → must fail
  const paymentId = 'pay_test_0001';
  r = await call('POST', '/api/pay/verify', { orderId, paymentId, signature: 'deadbeef' });
  ok(r.status === 400 && /signature/i.test(r.data.error), 'forged signature rejected');

  // 7. Correct sandbox signature → activation
  const goodSig = createHmac('sha256', 'sandbox_key_secret').update(`${orderId}|${paymentId}`).digest('hex');
  r = await call('POST', '/api/pay/verify', { orderId, paymentId, signature: goodSig });
  ok(r.status === 200 && r.data.success && r.data.entitlement?.status === 'active', 'verified payment activates entitlement');

  // 8. Duplicate prevention
  r = await call('POST', '/api/pay/create-order');
  ok(r.status === 200 && r.data.alreadyEntitled === true, 'no second order after entitlement');

  // 9. Webhook (duplicate event → idempotent)
  const webhookBody = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: 9900, currency: 'INR', status: 'captured' } } },
  });
  const whSig = createHmac('sha256', 'sandbox_webhook_secret').update(webhookBody).digest('hex');
  const whRes = await fetch(`${BASE}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': whSig },
    body: webhookBody,
  });
  const whData = await whRes.json();
  ok(whRes.status === 200 && whData.duplicate === true, 'duplicate webhook is idempotent');

  // 10. Webhook with tampered signature → 401
  const badWh = await fetch(`${BASE}/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'nope' },
    body: webhookBody,
  });
  ok(badWh.status === 401, 'tampered webhook signature rejected');

  // 11. License after payment
  console.log('\n── licensing (post-payment) ──');
  r = await call('POST', '/api/license/login', { email: 'buyer1@test.local', password: 'Password123!' });
  ok(r.status === 200 && r.data.token, 'extension login returns license token');
  const licenseToken = r.data.token;

  r = await call('POST', '/api/license/validate', { token: licenseToken });
  ok(r.status === 200 && r.data.valid === true && r.data.tier === 'premium', 'license token validates');
  const refreshed = r.data.token;

  r = await call('POST', '/api/license/validate', { token: 'garbage' });
  ok(r.status === 401, 'forged license token rejected');

  // 12. Admin
  console.log('\n── admin ──');
  cookieJar = {};  // clear buyer session
  r = await call('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  ok(r.status === 200 && r.data.user.role === 'admin', 'admin login');

  r = await call('GET', '/api/admin/stats');
  ok(r.status === 200 && r.data.stats.paidCustomers >= 1 && r.data.stats.revenuePaise === 9900, 'stats reflect purchase (₹99 revenue)');

  r = await call('GET', '/api/admin/users?search=buyer1');
  ok(r.status === 200 && r.data.users.length === 1, 'user search works');

  const buyerId = r.data.users[0]?.id;

  r = await call('POST', `/api/admin/users/${buyerId}/suspend`);
  ok(r.status === 200 && r.data.user.account_status === 'suspended', 'suspend works');

  r = await call('POST', '/api/license/validate', { token: refreshed });
  ok(r.status === 403 && r.data.reason === 'suspended', 'suspended account blocked from licensing');

  r = await call('POST', `/api/admin/users/${buyerId}/reactivate`);
  ok(r.status === 200 && r.data.user.account_status === 'active', 'reactivate restores access');

  r = await call('POST', '/api/license/validate', { token: refreshed });
  ok(r.status === 200 && r.data.valid === true, 'reactivated account validates again');

  r = await call('GET', '/api/admin/audit');
  ok(r.status === 200 && r.data.logs.some(l => l.action === 'user.suspend'), 'audit log records suspension');

  // 13. Non-admin blocked
  cookieJar = {};
  await call('POST', '/api/auth/login', { email: 'buyer1@test.local', password: 'Password123!' });
  r = await call('GET', '/api/admin/stats');
  ok(r.status === 403, 'non-admin blocked from admin API');

  // 14. Forgot/reset password
  console.log('\n── password reset ──');
  cookieJar = {};
  r = await call('POST', '/api/auth/forgot', { email: 'buyer1@test.local' });
  ok(r.status === 200, 'forgot password responds 200 (no user enumeration)');
  const resetToken = await waitForLink('reset');
  r = await call('POST', '/api/auth/reset', { token: resetToken, password: 'NewPassword456!' });
  ok(r.status === 200, 'password reset works');

  r = await call('POST', '/api/auth/reset', { token: resetToken, password: 'AnotherPass789!' });
  ok(r.status === 400, 'reset token is single-use');

  r = await call('POST', '/api/auth/login', { email: 'buyer1@test.local', password: 'NewPassword456!' });
  ok(r.status === 200, 'login with new password');

  r = await call('POST', '/api/auth/login', { email: 'buyer1@test.local', password: 'Password123!' });
  ok(r.status === 401, 'old password no longer valid');

  // 15. Logout
  r = await call('POST', '/api/auth/logout');
  r = await call('GET', '/api/auth/me');
  ok(r.status === 401, 'logout clears session');

} catch (err) {
  failed++;
  console.error('  ✗ FATAL', err);
} finally {
  server.kill();
  setTimeout(() => { try { rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} }, 300);
}

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
