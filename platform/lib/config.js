/**
 * FormPilot AI Platform — configuration
 * All secrets come from the environment (platform/.env), never from code.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── .env loader (no dependencies) ──────────────────────────────────────────
const envPath = join(__dirname, '..', '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    // strip unquoted inline comments: KEY=value  # comment
    if (!val.startsWith('"') && !val.startsWith("'")) {
      const hash = val.indexOf(' #');
      if (hash !== -1) val = val.slice(0, hash).trim();
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

// ─── Product constants ────────────────────────────────────────────────────────

export const PRODUCT = {
  name:      'FormPilot AI',
  company:   'NAK Digital',
  productId: 'formpilot-ai-lifetime',
  planName:  'Lifetime Access',
  amountPaise: 9900,            // ₹99.00
  currency:  'INR',
};

const requiredInProd = () => process.env.NODE_ENV === 'production';

export const config = {
  env:        process.env.NODE_ENV || 'development',
  isProd:     requiredInProd(),
  port:       Number(process.env.PLATFORM_PORT || process.env.PORT || 8788),
  appUrl:     process.env.APP_URL || 'http://localhost:8788',

  dbPath:     process.env.DB_PATH || join(__dirname, '..', 'data', 'formpilot.db'),

  // Secrets
  sessionSecret: process.env.SESSION_SECRET || '',
  licenseSecret: process.env.LICENSE_SECRET || '',

  // Razorpay
  razorpay: {
    keyId:      process.env.RAZORPAY_KEY_ID || '',
    keySecret:  process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    // 'live' | 'test' — with keys absent we operate in sandbox (order creation
    // is simulated and ONLY allowed when mode is 'test').
    mode:       process.env.RAZORPAY_MODE || 'test',
  },

  // Admin bootstrap
  adminEmail:    process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',

  // SMTP (optional — falls back to console in dev)
  smtp: {
    host:     process.env.SMTP_HOST || '',
    port:     Number(process.env.SMTP_PORT || 587),
    user:     process.env.SMTP_USER || '',
    pass:     process.env.SMTP_PASS || '',
    from:     process.env.SMTP_FROM || 'FormPilot AI <no-reply@formpilot.ai>',
  },

  // Extension licensing
  licenseTtlDays: Number(process.env.LICENSE_TTL_DAYS || 7),
};

// ─── Validation at boot ───────────────────────────────────────────────────────

export function validateConfig() {
  const problems = [];
  if (config.isProd) {
    if (!config.sessionSecret || config.sessionSecret.length < 32) {
      problems.push('SESSION_SECRET must be set (≥32 chars) in production');
    }
    if (!config.licenseSecret || config.licenseSecret.length < 32) {
      problems.push('LICENSE_SECRET must be set (≥32 chars) in production');
    }
    if (config.razorpay.mode === 'live') {
      if (!config.razorpay.keyId || !config.razorpay.keySecret) {
        problems.push('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET required for live mode');
      }
      if (!config.razorpay.webhookSecret) {
        problems.push('RAZORPAY_WEBHOOK_SECRET required for live mode');
      }
    } else {
      // Refuse to run "sandbox" in production — no simulated payments in prod
      problems.push('RAZORPAY_MODE must be "live" in production (test/sandbox payments are development-only)');
    }
    if (!config.adminEmail || !config.adminPassword) {
      problems.push('ADMIN_EMAIL / ADMIN_PASSWORD required to bootstrap the admin account');
    }
  }
  return problems;
}
