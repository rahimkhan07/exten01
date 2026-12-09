/**
 * FormPilot AI Platform — extension licensing API
 *
 * The extension signs in with the user's account credentials and receives a
 * short-lived HMAC-signed license token. The token is the ONLY thing stored
 * extension-side; it contains no secrets and cannot be forged without the
 * platform's LICENSE_SECRET. The extension re-validates on the server before
 * each fill.
 */
import { json, readBody } from '../lib/http.js';
import { verifyPassword, signLicenseToken, verifyLicenseToken } from '../lib/security.js';
import { Users, Entitlements } from '../lib/db.js';
import { config } from '../lib/config.js';

const TOKEN_TTL_S = config.licenseTtlDays * 24 * 60 * 60;

function licensePayload(user) {
  return {
    uid:   user.id,
    email: user.email,
    tier:  'premium',
    exp:   Math.floor(Date.now() / 1000) + TOKEN_TTL_S,
  };
}

export async function handleLicense(req, res, pathname) {

  // ─── POST /api/license/login (extension sign-in) ─────────────────────
  if (req.method === 'POST' && pathname === '/api/license/login') {
    const body = await readBody(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const pw    = typeof body.password === 'string' ? body.password : '';

    const row = Users.byEmail(email);
    if (!row || !verifyPassword(pw, row.password_hash)) {
      return json(res, 401, { error: 'Invalid email or password.' });
    }
    if (row.account_status === 'suspended') {
      return json(res, 403, { error: 'This account is suspended. Contact support.', code: 'suspended' });
    }
    if (!row.email_verified) {
      return json(res, 403, { error: 'Please verify your email address first (check your inbox).', code: 'unverified' });
    }

    const ent = Entitlements.ensureRow(row.id);
    if (ent.status !== 'active') {
      return json(res, 402, {
        error: 'Lifetime Access not active on this account. Purchase for ₹99 from the dashboard.',
        code: 'no_entitlement',
        upgradeUrl: `${config.appUrl}/dashboard`,
      });
    }

    const token = signLicenseToken(licensePayload(row));
    return json(res, 200, {
      success: true,
      token,
      expiresAt: Math.floor(Date.now() / 1000) + TOKEN_TTL_S,
      user: { name: row.full_name, email: row.email },
      product: 'FormPilot AI Lifetime Access',
    });
  }

  // ─── POST /api/license/validate (server-side entitlement check) ──────
  if (req.method === 'POST' && pathname === '/api/license/validate') {
    const body     = await readBody(req);
    const token    = typeof body.token === 'string' ? body.token : '';
    const payload  = verifyLicenseToken(token);

    if (!payload) return json(res, 401, { valid: false, reason: 'invalid_token' });
    if (payload.exp < Date.now() / 1000) return json(res, 401, { valid: false, reason: 'expired' });

    const user = Users.byId(payload.uid);
    if (!user) return json(res, 401, { valid: false, reason: 'unknown_user' });
    if (user.account_status === 'suspended') {
      return json(res, 403, { valid: false, reason: 'suspended' });
    }
    if (!Entitlements.hasActive(user.id)) {
      return json(res, 402, { valid: false, reason: 'no_entitlement' });
    }

    return json(res, 200, {
      valid: true,
      tier: 'premium',
      user: { name: user.full_name, email: user.email },
      // Refresh the token on every successful validation
      token: signLicenseToken(licensePayload(user)),
      expiresAt: Math.floor(Date.now() / 1000) + TOKEN_TTL_S,
    });
  }

  return false;
}
