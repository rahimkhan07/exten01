/**
 * FormPilot AI Platform — database layer (Turso / libSQL over HTTP)
 *
 * Replaces the original node:sqlite / DatabaseSync with @libsql/client,
 * which works in Vercel serverless functions (and locally with the same
 * env vars pointing at a local or remote Turso database).
 *
 * Environment variables:
 *   TURSO_URL          wss://your-db.turso.io  (or file:./local.db for local dev)
 *   TURSO_AUTH_TOKEN   your-turso-auth-token   (empty string is fine for local file)
 *
 * All DAO methods that were synchronous are now async (they return Promises).
 * Route handlers that call them already use async/await so the change is
 * additive — just add `await` at every call site in the routes.
 */
import { createClient } from '@libsql/client';
import { config } from './config.js';

// ─── Client ──────────────────────────────────────────────────────────────────

export const db = createClient({
  url:       config.db.url,
  authToken: config.db.authToken || undefined,
});

export const now = () => Date.now();

// ─── Schema bootstrap ─────────────────────────────────────────────────────────
// Called once from the /api/setup route (Vercel deploy step).
// Safe to call multiple times (IF NOT EXISTS everywhere).

export async function runMigrations() {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS users (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name       TEXT    NOT NULL,
      email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
      password_hash   TEXT    NOT NULL,
      email_verified  INTEGER NOT NULL DEFAULT 0,
      role            TEXT    NOT NULL DEFAULT 'user',
      account_status  TEXT    NOT NULL DEFAULT 'registered',
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_users_status  ON users(account_status)`,
    `CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at)`,
    `CREATE TABLE IF NOT EXISTS payments (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id             INTEGER NOT NULL REFERENCES users(id),
      order_id            TEXT    NOT NULL UNIQUE,
      payment_id          TEXT,
      amount              INTEGER NOT NULL,
      currency            TEXT    NOT NULL DEFAULT 'INR',
      payment_status      TEXT    NOT NULL DEFAULT 'created',
      verification_status TEXT    NOT NULL DEFAULT 'pending',
      source              TEXT    NOT NULL DEFAULT 'checkout',
      created_at          INTEGER NOT NULL,
      verified_at         INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS idx_payments_user   ON payments(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(payment_status)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_pid ON payments(payment_id) WHERE payment_id IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS entitlements (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL UNIQUE REFERENCES users(id),
      product_id   TEXT    NOT NULL,
      access_type  TEXT    NOT NULL DEFAULT 'lifetime',
      status       TEXT    NOT NULL DEFAULT 'inactive',
      activated_at INTEGER,
      expires_at   INTEGER,
      created_at   INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ent_status ON entitlements(status)`,
    `CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id       INTEGER NOT NULL REFERENCES users(id),
      action         TEXT    NOT NULL,
      target_user_id INTEGER,
      details        TEXT,
      created_at     INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at)`,
    `CREATE TABLE IF NOT EXISTS auth_tokens (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      kind       TEXT    NOT NULL,
      token_hash TEXT    NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      used_at    INTEGER,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, kind)`,
  ];
  for (const sql of stmts) {
    await db.execute(sql);
  }
}

// ─── Thin helpers ─────────────────────────────────────────────────────────────
// db.execute({sql, args}) returns { rows: [...], lastInsertRowid, rowsAffected }
// Rows are array-like; we convert to plain objects with named keys.

function toObj(row, columns) {
  if (!row) return null;
  if (Array.isArray(columns)) {
    const o = {};
    columns.forEach((c, i) => { o[c] = row[i]; });
    return o;
  }
  // libSQL client returns objects when using named args
  return row;
}

async function one(sql, args = []) {
  const r = await db.execute({ sql, args });
  return r.rows[0] ?? null;
}

async function all(sql, args = []) {
  const r = await db.execute({ sql, args });
  return r.rows;
}

async function run(sql, args = []) {
  const r = await db.execute({ sql, args });
  return { lastInsertRowid: Number(r.lastInsertRowid ?? 0), rowsAffected: r.rowsAffected };
}

// ─── Users ────────────────────────────────────────────────────────────────────

export const Users = {
  byEmail: (email) => one(
    'SELECT * FROM users WHERE email = ? COLLATE NOCASE', [email]
  ),
  byId: (id) => one(
    'SELECT id, full_name, email, email_verified, role, account_status, created_at, updated_at FROM users WHERE id = ?', [id]
  ),
  create: async ({ fullName, email, passwordHash, status }) => {
    const t = now();
    const r = await run(
      'INSERT INTO users (full_name, email, password_hash, email_verified, role, account_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [fullName, email, passwordHash, 0, 'user', status, t, t]
    );
    return r.lastInsertRowid;
  },
  setPassword: (id, hash) =>
    run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hash, now(), id]),
  markVerified: (id) =>
    run(
      "UPDATE users SET email_verified = 1, account_status = CASE WHEN account_status = 'verification_pending' THEN 'payment_pending' ELSE account_status END, updated_at = ? WHERE id = ?",
      [now(), id]
    ),
  setStatus: (id, status) =>
    run('UPDATE users SET account_status = ?, updated_at = ? WHERE id = ?', [status, now(), id]),
  count: async () => {
    const r = await one('SELECT COUNT(*) AS c FROM users');
    return Number(r?.c ?? 0);
  },
};

// ─── Payments ─────────────────────────────────────────────────────────────────

export const Payments = {
  create: (userId, orderId, amount) => {
    const t = now();
    return run(
      'INSERT INTO payments (user_id, order_id, amount, currency, payment_status, verification_status, source, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [userId, orderId, amount, 'INR', 'created', 'pending', 'checkout', t]
    );
  },
  byOrder: (orderId) => one('SELECT * FROM payments WHERE order_id = ?', [orderId]),
  byPaymentId: (paymentId) => one('SELECT * FROM payments WHERE payment_id = ?', [paymentId]),
  byId: (id) => one('SELECT * FROM payments WHERE id = ?', [id]),
  markVerified: (id, paymentId, status, source) =>
    run(
      "UPDATE payments SET payment_id = ?, payment_status = ?, verification_status = 'verified', source = ?, verified_at = ? WHERE id = ?",
      [paymentId, status, source, now(), id]
    ),
  markFailed: (id, paymentId, source) =>
    run(
      "UPDATE payments SET payment_id = COALESCE(?, payment_id), payment_status = 'failed', verification_status = 'rejected', source = ? WHERE id = ?",
      [paymentId, source, id]
    ),
  list: (limit = 100) =>
    all(
      'SELECT p.*, u.email, u.full_name FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT ?',
      [limit]
    ),
};

// ─── Entitlements ─────────────────────────────────────────────────────────────

export const Entitlements = {
  byUser: (userId) => one('SELECT * FROM entitlements WHERE user_id = ?', [userId]),

  ensureRow: async (userId) => {
    const t = now();
    await run(
      'INSERT OR IGNORE INTO entitlements (user_id, product_id, access_type, status, created_at) VALUES (?,?,?,?,?)',
      [userId, 'formpilot-ai-lifetime', 'lifetime', 'inactive', t]
    );
    return Entitlements.byUser(userId);
  },

  activate: async (userId) => {
    await Entitlements.ensureRow(userId);
    await run(
      "UPDATE entitlements SET status = ?, activated_at = ?, expires_at = NULL WHERE user_id = ?",
      ['active', now(), userId]
    );
    return Entitlements.byUser(userId);
  },

  setStatus: async (userId, status) => {
    await Entitlements.ensureRow(userId);
    return run('UPDATE entitlements SET status = ? WHERE user_id = ?', [status, userId]);
  },

  hasActive: async (userId) => {
    const e = await Entitlements.byUser(userId);
    return !!e && e.status === 'active';
  },
};

// ─── Audit ────────────────────────────────────────────────────────────────────

export const Audit = {
  add: (adminId, action, targetUserId, details) =>
    run(
      'INSERT INTO admin_audit_logs (admin_id, action, target_user_id, details, created_at) VALUES (?,?,?,?,?)',
      [adminId, action, targetUserId, details ? JSON.stringify(details) : null, now()]
    ),
  list: (limit = 200) =>
    all(
      `SELECT a.*, admin.email AS admin_email, target.email AS target_email
       FROM admin_audit_logs a
       JOIN users admin  ON admin.id  = a.admin_id
       LEFT JOIN users target ON target.id = a.target_user_id
       ORDER BY a.created_at DESC LIMIT ?`,
      [limit]
    ),
};

// ─── Auth tokens ─────────────────────────────────────────────────────────────

export const AuthTokens = {
  issue: async (userId, kind, ttlMs) => {
    await run('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ?', [userId, kind]);
    const t = now();
    const r = await run(
      'INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)',
      [userId, kind, '', t + ttlMs, t]
    );
    return r.lastInsertRowid;
  },
  setHash: (id, hash) =>
    run('UPDATE auth_tokens SET token_hash = ? WHERE id = ?', [hash, id]),
  consume: async (kind, hash) => {
    const row = await one(
      'SELECT * FROM auth_tokens WHERE kind = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?',
      [kind, hash, now()]
    );
    if (!row) return null;
    await run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', [now(), row.id]);
    return row;
  },
};

// ─── Stats ────────────────────────────────────────────────────────────────────

export async function platformStats() {
  const q = async (sql) => { const r = await one(sql); return Number(Object.values(r ?? {})[0] ?? 0); };
  const [totalUsers, paidCustomers, revenuePaise, successfulPayments,
         failedPayments, pendingTransactions, activeAccounts, suspendedAccounts] =
    await Promise.all([
      q('SELECT COUNT(*) FROM users'),
      q("SELECT COUNT(*) FROM entitlements WHERE status = 'active'"),
      q("SELECT COALESCE(SUM(amount),0) FROM payments WHERE payment_status IN ('captured','authorized') AND verification_status = 'verified'"),
      q("SELECT COUNT(*) FROM payments WHERE verification_status = 'verified'"),
      q("SELECT COUNT(*) FROM payments WHERE payment_status = 'failed'"),
      q("SELECT COUNT(*) FROM payments WHERE verification_status = 'pending'"),
      q("SELECT COUNT(*) FROM users WHERE account_status = 'active'"),
      q("SELECT COUNT(*) FROM users WHERE account_status = 'suspended'"),
    ]);
  return { totalUsers, paidCustomers, revenuePaise, successfulPayments,
           failedPayments, pendingTransactions, activeAccounts, suspendedAccounts };
}
