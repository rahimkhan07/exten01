/**
 * FormPilot AI Platform — configuration
 * Vercel-compatible: reads env vars from process.env only.
 * Local development: set variables in platform/.env.local and
 * point your local dev runner (e.g. `vercel dev`) at it.
 * The manual .env loader has been removed — use `vercel dev` or
 * dotenv-cli for local runs.
 */

// ─── Product constants ────────────────────────────────────────────────────────

export const PRODUCT = {
  name:        'FormPilot AI',
  company:     'NAK Digital',
  productId:   'formpilot-ai-lifetime',
  planName:    'Lifetime Access',
  amountPaise: 9900,            // ₹99.00
  currency:    'INR',
};

const e = process.env;

export const config = {
  env:    e.NODE_ENV || 'development',
  isProd: e.NODE_ENV === 'production',
  port:   Number(e.PLATFORM_PORT || e.PORT || 8788),
  appUrl: e.APP_URL || 'http://localhost:3000',

  // Turso / libSQL (replaces node:sqlite)
  db: {
    url:       e.TURSO_URL       || 'file:./local.db',
    authToken: e.TURSO_AUTH_TOKEN || '',
  },

  sessionSecret: e.SESSION_SECRET || 'dev-session-secret-change-in-production',
  licenseSecret: e.LICENSE_SECRET || 'dev-license-secret-change-in-production',

  razorpay: {
    keyId:         e.RAZORPAY_KEY_ID         || '',
    keySecret:     e.RAZORPAY_KEY_SECRET      || '',
    webhookSecret: e.RAZORPAY_WEBHOOK_SECRET  || '',
    mode:          e.RAZORPAY_MODE            || 'test',
  },

  adminEmail:    e.ADMIN_EMAIL    || '',
  adminPassword: e.ADMIN_PASSWORD || '',

  smtp: {
    host: e.SMTP_HOST || '',
    port: Number(e.SMTP_PORT || 587),
    user: e.SMTP_USER || '',
    pass: e.SMTP_PASS || '',
    from: e.SMTP_FROM || 'FormPilot AI <no-reply@formpilot.ai>',
  },

  licenseTtlDays: Number(e.LICENSE_TTL_DAYS || 7),
};

// ─── Validation ───────────────────────────────────────────────────────────────

export function validateConfig() {
  const p = [];
  if (config.isProd) {
    if (!config.sessionSecret || config.sessionSecret.length < 32) p.push('SESSION_SECRET must be ≥32 chars');
    if (!config.licenseSecret || config.licenseSecret.length < 32) p.push('LICENSE_SECRET must be ≥32 chars');
    if (config.razorpay.mode === 'live') {
      if (!config.razorpay.keyId || !config.razorpay.keySecret) p.push('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET required');
      if (!config.razorpay.webhookSecret) p.push('RAZORPAY_WEBHOOK_SECRET required');
    } else {
      p.push('RAZORPAY_MODE must be "live" in production');
    }
    if (!config.db.url || config.db.url.startsWith('file:')) p.push('TURSO_URL required in production (must be a remote wss:// URL)');
  }
  return p;
}
