/**
 * FormPilot AI Platform — server entry
 * Zero-dependency Node server: public site + auth + payments + licensing + admin.
 *
 * Run:    node platform/server.js
 * Health: GET /api/health
 */
import http from 'node:http';
import { config, validateConfig, PRODUCT } from './lib/config.js';
import { attachHelpers, serveStatic, json } from './lib/http.js';
import { db, Users, Entitlements } from './lib/db.js';
import { hashPassword } from './lib/security.js';
import { handleAuth } from './routes/auth.js';
import { handlePayments } from './routes/payments.js';
import { handleLicense } from './routes/license.js';
import { handleAdmin } from './routes/admin.js';

// ─── Boot validation ──────────────────────────────────────────────────────────

const problems = validateConfig();
if (problems.length) {
  console.error('\n[FormPilot Platform] Configuration problems:');
  for (const p of problems) console.error('  ✗ ' + p);
  if (config.isProd) {
    console.error('\nRefusing to start in production with an unsafe configuration.\n');
    process.exit(1);
  }
  console.warn('  (continuing in development mode)\n');
}

// ─── Admin bootstrap ──────────────────────────────────────────────────────────

function ensureAdmin() {
  if (!config.adminEmail || !config.adminPassword) {
    if (config.isProd) console.error('[FormPilot Platform] No admin credentials configured!');
    return;
  }
  const existing = Users.byEmail(config.adminEmail);
  if (existing) {
    if (existing.role !== 'admin') {
      db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").run(Date.now(), existing.id);
      console.log(`[FormPilot Platform] Promoted ${config.adminEmail} to admin`);
    }
    return;
  }
  const t = Date.now();
  const r = db.prepare(
    'INSERT INTO users (full_name, email, password_hash, email_verified, role, account_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run('Administrator', config.adminEmail, hashPassword(config.adminPassword), 1, 'admin', 'active', t, t);
  Entitlements.ensureRow(Number(r.lastInsertRowid));
  console.log(`[FormPilot Platform] Admin account ready: ${config.adminEmail}`);
}

ensureAdmin();

// ─── Router ───────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  attachHelpers(req, res);
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);

  try {
    // Health
    if (req.method === 'GET' && pathname === '/api/health') {
      return json(res, 200, {
        ok: true, product: PRODUCT.name,
        env: config.env,
        razorpayMode: config.razorpay.mode,
        time: new Date().toISOString(),
      });
    }

    // API routes (order matters; each returns false if unhandled)
    let handled = await handleLicense(req, res, pathname);
    if (handled !== false) return;
    handled = await handlePayments(req, res, pathname);
    if (handled !== false) return;
    handled = await handleAdmin(req, res, pathname);
    if (handled !== false) return;
    handled = await handleAuth(req, res, pathname);
    if (handled !== false) return;

    // Static site (public pages, SEO files)
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(res, pathname)) return;
      // SPA-ish fallback → 404 page
      if (serveStatic(res, '/404.html')) {
        res.statusCode = 404;
        return;
      }
      return json(res, 404, { error: 'Not found' });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error(`[${pathname}]`, err);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
  }
});

server.listen(config.port, () => {
  console.log(`
  ██████╗ ███████╗██████╗  ██████╗ ██╗  ██╗██╗██████╗     █████╗
  ██╔══██╗██╔════╝██╔══██╗██╔═══██╗╚██╗██╔╝██║██╔══██╗   ██╔══██╗
  ██████╔╝█████╗  ██████╔╝██║   ██║ ╚███╔╝ ██║██████╔╝   ███████║
  ██╔══██╗██╔══╝  ██╔══██╗██║   ██║  ██╔╝  ██║██╔══██╗   ██╔══██║
  ██████╔╝███████╗██║  ██║╚██████╔╝██╗  ██╗ ██║██████╔╝██╗██║  ██║
  ╚═════╝ ╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝ ╚═╝╚═════╝ ╚═╝╚═╝  ╚═╝

  FormPilot AI — SaaS Platform | ${PRODUCT.company}
  http://localhost:${config.port}
  Razorpay mode: ${config.razorpay.mode}${config.razorpay.keyId ? '' : ' (no keys — sandbox orders)'}
  Admin: ${config.adminEmail || 'not configured'}
  `);
});
