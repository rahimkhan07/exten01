/**
 * FormPilot AI Platform — authentication routes
 * register / verify-email / login / logout / me / forgot / reset
 */
import { json, readBody } from '../lib/http.js';
import { limitOr429 } from '../lib/http.js';
import {
  hashPassword, verifyPassword, validEmail, validPassword, validName,
  createSessionCookie, clearSessionCookie, randomToken, sha256,
} from '../lib/security.js';
import { Users, AuthTokens, Entitlements, now, db } from '../lib/db.js';
import { emails, sendMail } from '../lib/mailer.js';
import { config } from '../lib/config.js';

const VERIFY_TTL   = 24 * 60 * 60 * 1000;
const RESET_TTL    = 60 * 60 * 1000;

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, fullName: u.full_name, email: u.email,
    emailVerified: !!u.email_verified, role: u.role,
    accountStatus: u.account_status,
    createdAt: u.created_at,
  };
}

async function issueTokenEmail(user, kind, ttlMs, emailBuilder) {
  const tokenId = AuthTokens.issue(user.id, kind, ttlMs);
  const token   = randomToken();
  AuthTokens.setHash(tokenId, sha256(token));
  const url = kind === 'email_verify'
    ? `${config.appUrl}/verify?token=${token}`
    : `${config.appUrl}/reset-password?token=${token}`;
  const mail = emailBuilder(user.full_name, url);
  await sendMail(user.email, mail);
}

export async function handleAuth(req, res, pathname) {
  // ─── POST /api/auth/register ─────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    if (!limitOr429(req, res, 'register', 5, 60_000)) return;
    const body = await readBody(req);

    const name  = validName(body.fullName) ? body.fullName.trim() : null;
    const email = validEmail(body.email) ? body.email.trim().toLowerCase() : null;
    const pw    = validPassword(body.password) ? body.password : null;

    if (!name)    return json(res, 400, { error: 'Please enter your full name (2+ characters).' });
    if (!email)   return json(res, 400, { error: 'Please enter a valid email address.' });
    if (!pw)      return json(res, 400, { error: 'Password must be at least 8 characters.' });
    if (body.password !== body.confirmPassword) return json(res, 400, { error: 'Passwords do not match.' });
    if (body.acceptTerms !== true) return json(res, 400, { error: 'You must accept the Terms and Privacy Policy.' });

    if (Users.byEmail(email)) {
      return json(res, 409, { error: 'An account with this email already exists. Try logging in.' });
    }

    const id = Users.create({
      fullName: name, email,
      passwordHash: hashPassword(pw),
      status: 'verification_pending',
    });
    const user = Users.byId(id);

    await issueTokenEmail(user, 'email_verify', VERIFY_TTL, emails.verifyEmail);
    sendMail(email, emails.welcome(name)).catch(() => {});

    return json(res, 201, {
      success: true,
      message: 'Account created. Check your inbox to verify your email.',
      user: publicUser(user),
    });
  }

  // ─── GET /api/auth/verify?token=… ────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/auth/verify') {
    if (!limitOr429(req, res, 'verify', 10, 60_000)) return;
    const url = new URL(req.url, 'http://x');
    const token = url.searchParams.get('token') || '';
    const row = AuthTokens.consume('email_verify', sha256(token));
    if (!row) return json(res, 400, { error: 'Invalid or expired verification link.' });

    Users.markVerified(row.user_id);
    return json(res, 200, { success: true, message: 'Email verified. You can now sign in and purchase.' });
  }

  // ─── POST /api/auth/login ────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    if (!limitOr429(req, res, 'login', 10, 60_000)) return;
    const body = await readBody(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const pw    = typeof body.password === 'string' ? body.password : '';

    const row = Users.byEmail(email);
    if (!row || !verifyPassword(pw, row.password_hash)) {
      return json(res, 401, { error: 'Invalid email or password.' });
    }
    if (row.account_status === 'suspended') {
      return json(res, 403, { error: 'This account is suspended. Contact support.' });
    }

    const ent = Entitlements.ensureRow(row.id);
    // Reconcile display status
    let status = row.account_status;
    if (row.email_verified && ent.status === 'active' && status !== 'active') {
      Users.setStatus(row.id, 'active'); status = 'active';
    }

    const headers = { 'Set-Cookie': createSessionCookie(row.id, row.role) };
    return json(res, 200, {
      success: true,
      user: { ...publicUser(Users.byId(row.id)), accountStatus: status },
      entitlement: ent,
    }, headers);
  }

  // ─── POST /api/auth/logout ───────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    return json(res, 200, { success: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  // ─── GET /api/auth/me (session-gated) ─────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    if (!req.session) return json(res, 401, { error: 'Not signed in.' });
    const user = Users.byId(req.session.uid);
    if (!user) return json(res, 401, { error: 'Session invalid.' }, { 'Set-Cookie': clearSessionCookie() });
    if (user.account_status === 'suspended') {
      return json(res, 403, { error: 'Account suspended.' }, { 'Set-Cookie': clearSessionCookie() });
    }
    const ent = Entitlements.ensureRow(user.id);
    return json(res, 200, { user: publicUser(user), entitlement: ent });
  }

  // ─── POST /api/auth/forgot ────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/forgot') {
    if (!limitOr429(req, res, 'forgot', 5, 60_000)) return;
    const body = await readBody(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const row = validEmail(email) ? Users.byEmail(email) : null;

    // Always respond 200 — never reveal whether the account exists
    if (row) {
      await issueTokenEmail(row, 'password_reset', RESET_TTL, emails.passwordReset);
    }
    return json(res, 200, { success: true, message: 'If that email is registered, a reset link has been sent.' });
  }

  // ─── POST /api/auth/reset ─────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/reset') {
    if (!limitOr429(req, res, 'reset', 5, 60_000)) return;
    const body = await readBody(req);
    const token = typeof body.token === 'string' ? body.token : '';
    const pw    = validPassword(body.password) ? body.password : null;
    if (!pw) return json(res, 400, { error: 'Password must be at least 8 characters.' });

    const row = AuthTokens.consume('password_reset', sha256(token));
    if (!row) return json(res, 400, { error: 'Invalid or expired reset link.' });

    Users.setPassword(row.user_id, hashPassword(pw));
    return json(res, 200, { success: true, message: 'Password updated. Sign in with your new password.' });
  }

  // ─── POST /api/auth/delete (account deletion with record retention) ──
  if (req.method === 'POST' && pathname === '/api/auth/delete') {
    if (!req.session) return json(res, 401, { error: 'Sign in first.' });
    const id = req.session.uid;
    const user = Users.byId(id);
    if (!user) return json(res, 404, { error: 'Account not found.' });

    // Payment/transaction records are retained (legal requirement), but the
    // account itself is anonymised and revoked immediately.
    const { randomBytes } = await import('node:crypto');
    db.prepare(
      "UPDATE users SET full_name = 'Deleted User', email = ?, password_hash = ?, email_verified = 0, account_status = 'deleted', updated_at = ? WHERE id = ?"
    ).run(`deleted+${id}@invalid.local`, randomBytes(32).toString('hex'), now(), id);
    Entitlements.setStatus(id, 'refunded');
    db.prepare("DELETE FROM auth_tokens WHERE user_id = ?").run(id);

    return json(res, 200, { success: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  return false; // not handled
}
