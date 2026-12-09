/**
 * FormPilot AI Platform — local development server
 *
 * Uses the same route handlers as the Vercel deployment but runs as a
 * persistent Node http server. The DB layer uses Turso/libSQL with
 * TURSO_URL=file:./local.db (set in platform/.env or platform/.env.local).
 *
 * Run:    node platform/server.js
 * Health: GET /api/health
 */

// ─── Load platform/.env (dev convenience; no external dependency) ─────────────
import { readFileSync, existsSync } from 'node:fs';
import { dirname as _dirname, join as _join } from 'node:path';
import { fileURLToPath as _ftu } from 'node:url';
{
  const root = _dirname(_ftu(import.meta.url));
  for (const f of ['.env', '.env.local']) {
    const p = _join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      let val = t.slice(eq + 1).trim();
      if (!val.startsWith('"') && !val.startsWith("'")) {
        const h = val.indexOf(' #');
        if (h !== -1) val = val.slice(0, h).trim();
      }
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}
import http from 'node:http';
import { config, validateConfig, PRODUCT } from './lib/config.js';
import { attachHelpers, serveStatic, json } from './lib/http.js';
import { db, runMigrations, Users, Entitlements } from './lib/db.js';
import { hashPassword } from './lib/security.js';
import { handleAuth } from './routes/auth.js';
import { handlePayments } from './routes/payments.js';
import { handleLicense } from './routes/license.js';
import { handleAdmin } from './routes/admin.js';

// ─── Boot ─────────────────────────────────────────────────────────────────────

const problems = validateConfig();
if (problems.length) {
  console.error('\n[FormPilot Platform] Configuration warnings:');
  for (const p of problems) console.error('  ✗ ' + p);
  if (config.isProd) { process.exit(1); }
  console.warn('  (continuing in development mode)\n');
}

async function bootstrap() {
  // 1. Migrate schema
  await runMigrations();
  console.log('[FormPilot Platform] DB migrations complete.');

  // 2. Admin account
  if (config.adminEmail && config.adminPassword) {
    const existing = await Users.byEmail(config.adminEmail);
    if (existing) {
      if (existing.role !== 'admin') {
        await db.execute({
          sql: "UPDATE users SET role='admin', updated_at=? WHERE id=?",
          args: [Date.now(), existing.id],
        });
        console.log(`[FormPilot Platform] Promoted ${config.adminEmail} to admin.`);
      }
    } else {
      const t = Date.now();
      const r = await db.execute({
        sql: 'INSERT INTO users (full_name,email,password_hash,email_verified,role,account_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
        args: ['Administrator', config.adminEmail, hashPassword(config.adminPassword), 1, 'admin', 'active', t, t],
      });
      await Entitlements.ensureRow(Number(r.lastInsertRowid));
      console.log(`[FormPilot Platform] Admin account ready: ${config.adminEmail}`);
    }
  }
}

// ─── Router ───────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  attachHelpers(req, res);
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);

  try {
    // Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      return json(res, 200, {
        ok:           true,
        product:      PRODUCT.name,
        env:          config.env,
        razorpayMode: config.razorpay.mode,
        db:           config.db.url,
        time:         new Date().toISOString(),
      });
    }

    // API routes — each handler returns false when it doesn't handle the route
    if (await handleLicense(req, res, pathname)  !== false) return;
    if (await handlePayments(req, res, pathname) !== false) return;
    if (await handleAdmin(req, res, pathname)    !== false) return;
    if (await handleAuth(req, res, pathname)     !== false) return;

    // Static site (local only — Vercel CDN handles this in production)
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(res, pathname)) return;
      if (serveStatic(res, '/404.html', { statusOverride: 404 })) return;
      return json(res, 404, { error: 'Not found' });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error(`[${pathname}]`, err);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

bootstrap().then(() => {
  server.listen(config.port, () => {
    console.log(`
  ██████╗  ███████╗██████╗   ██████╗ ██╗  ██╗██╗██╗         █████╗ ██╗
  ██╔══██╗ ██╔════╝██╔══██╗ ██╔═══██╗╚██╗██╔╝██║██║        ██╔══██╗██║
  ██████╔╝ █████╗  ██████╔╝ ██║   ██║ ╚███╔╝ ██║██║        ███████║██║
  ██╔══██╗ ██╔══╝  ██╔══██╗ ██║   ██║  ██╔╝  ██║██║        ██╔══██║██║
  ██║  ██║ ███████╗██║  ██║  ╚██████╔╝██╗  ██╗ ██║███████╗██║  ██║██║
  ╚═╝  ╚═╝ ╚══════╝╚═╝  ╚═╝   ╚═════╝ ╚═╝  ╚═╝ ╚═╝╚══════╝╚═╝  ╚═╝╚═╝

  FormPilot AI — SaaS Platform  |  ${PRODUCT.company}
  ─────────────────────────────────────────────────────
  Local:        http://localhost:${config.port}
  Razorpay:     ${config.razorpay.mode}${config.razorpay.keyId ? '' : ' (no keys — sandbox)'}
  Database:     ${config.db.url}
  Admin:        ${config.adminEmail || '(not configured)'}
  ─────────────────────────────────────────────────────
`);
  });
}).catch(err => {
  console.error('[FormPilot Platform] Bootstrap failed:', err);
  process.exit(1);
});
