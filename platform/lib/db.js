/**
 * FormPilot AI Platform — SQLite data layer (node:sqlite, zero deps)
 *
 * Schema per the platform specification:
 *   users, payments, entitlements, admin_audit_logs,
 *   auth_tokens (email verification + password reset)
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// ─── Schema ──────────────────────────────────────────────────────────────────

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name       TEXT    NOT NULL,
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT    NOT NULL,
  email_verified  INTEGER NOT NULL DEFAULT 0,
  role            TEXT    NOT NULL DEFAULT 'user',        -- 'user' | 'admin'
  account_status  TEXT    NOT NULL DEFAULT 'registered',  -- registered|verification_pending|payment_pending|payment_successful|active|suspended
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(account_status);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);

CREATE TABLE IF NOT EXISTS payments (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             INTEGER NOT NULL REFERENCES users(id),
  order_id            TEXT    NOT NULL UNIQUE,
  payment_id          TEXT,
  amount              INTEGER NOT NULL,              -- paise
  currency            TEXT    NOT NULL DEFAULT 'INR',
  payment_status      TEXT    NOT NULL DEFAULT 'created',  -- created|authorized|captured|failed|refunded
  verification_status TEXT    NOT NULL DEFAULT 'pending',  -- pending|verified|rejected
  source              TEXT    NOT NULL DEFAULT 'checkout', -- checkout|webhook
  created_at          INTEGER NOT NULL,
  verified_at         INTEGER
);
CREATE INDEX IF NOT EXISTS idx_payments_user   ON payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(payment_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_payment_id ON payments(payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS entitlements (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL UNIQUE REFERENCES users(id),
  product_id  TEXT    NOT NULL,
  access_type TEXT    NOT NULL DEFAULT 'lifetime',
  status      TEXT    NOT NULL DEFAULT 'inactive',   -- inactive|active|suspended|refunded
  activated_at INTEGER,
  expires_at  INTEGER,                                -- NULL = lifetime
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entitlements_status ON entitlements(status);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id       INTEGER NOT NULL REFERENCES users(id),
  action         TEXT    NOT NULL,
  target_user_id INTEGER,
  details        TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  kind       TEXT    NOT NULL,             -- 'email_verify' | 'password_reset'
  token_hash TEXT    NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, kind);
`);

export const now = () => Date.now();

// ─── Users ────────────────────────────────────────────────────────────────────

export const Users = {
  byEmail: (email) =>
    db.prepare('SELECT * FROM users WHERE email = ?').get(email),
  byId: (id) =>
    db.prepare('SELECT id, full_name, email, email_verified, role, account_status, created_at, updated_at FROM users WHERE id = ?').get(id),
  create: ({ fullName, email, passwordHash, status }) => {
    const t = now();
    const r = db.prepare(
      'INSERT INTO users (full_name, email, password_hash, email_verified, role, account_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)'
    ).run(fullName, email, passwordHash, 0, 'user', status, t, t);
    return Number(r.lastInsertRowid);
  },
  setPassword: (id, hash) =>
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now(), id),
  markVerified: (id) =>
    db.prepare('UPDATE users SET email_verified = 1, account_status = CASE WHEN account_status = \'verification_pending\' THEN \'payment_pending\' ELSE account_status END, updated_at = ? WHERE id = ?').run(now(), id),
  setStatus: (id, status) =>
    db.prepare('UPDATE users SET account_status = ?, updated_at = ? WHERE id = ?').run(status, now(), id),
  count: () =>
    Number(db.prepare('SELECT COUNT(*) c FROM users').get().c),
};

// ─── Payments ────────────────────────────────────────────────────────────────

export const Payments = {
  create: (userId, orderId, amount) => {
    const t = now();
    db.prepare(
      'INSERT INTO payments (user_id, order_id, amount, currency, payment_status, verification_status, source, created_at) VALUES (?,?,?,?,?,?,?,?)'
    ).run(userId, orderId, amount, 'INR', 'created', 'pending', 'checkout', t);
  },
  byOrder: (orderId) =>
    db.prepare('SELECT * FROM payments WHERE order_id = ?').get(orderId),
  byPaymentId: (paymentId) =>
    db.prepare('SELECT * FROM payments WHERE payment_id = ?').get(paymentId),
  byId: (id) =>
    db.prepare('SELECT * FROM payments WHERE id = ?').get(id),
  markVerified: (id, paymentId, status, source) =>
    db.prepare(
      'UPDATE payments SET payment_id = ?, payment_status = ?, verification_status = \'verified\', source = ?, verified_at = ? WHERE id = ?'
    ).run(paymentId, status, source, now(), id),
  markFailed: (id, paymentId, source) =>
    db.prepare(
      'UPDATE payments SET payment_id = COALESCE(?, payment_id), payment_status = \'failed\', verification_status = \'rejected\', source = ? WHERE id = ?'
    ).run(paymentId, source, id),
  list: (limit = 100) =>
    db.prepare(`SELECT p.*, u.email, u.full_name FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT ?`).all(limit),
};

// ─── Entitlements ────────────────────────────────────────────────────────────

export const Entitlements = {
  byUser: (userId) =>
    db.prepare('SELECT * FROM entitlements WHERE user_id = ?').get(userId),
  ensureRow: (userId) => {
    const t = now();
    db.prepare(
      'INSERT OR IGNORE INTO entitlements (user_id, product_id, access_type, status, created_at) VALUES (?,?,?,?,?)'
    ).run(userId, 'formpilot-ai-lifetime', 'lifetime', 'inactive', t);
    return Entitlements.byUser(userId);
  },
  activate: (userId) => {
    Entitlements.ensureRow(userId);
    db.prepare(
      'UPDATE entitlements SET status = ?, activated_at = ?, expires_at = NULL WHERE user_id = ?'
    ).run('active', now(), userId);
    return Entitlements.byUser(userId);
  },
  setStatus: (userId, status) => {
    Entitlements.ensureRow(userId);
    db.prepare('UPDATE entitlements SET status = ? WHERE user_id = ?').run(status, userId);
  },
  hasActive: (userId) => {
    const e = Entitlements.byUser(userId);
    return !!e && e.status === 'active';
  },
};

// ─── Audit ────────────────────────────────────────────────────────────────────

export const Audit = {
  add: (adminId, action, targetUserId, details) => {
    db.prepare(
      'INSERT INTO admin_audit_logs (admin_id, action, target_user_id, details, created_at) VALUES (?,?,?,?,?)'
    ).run(adminId, action, targetUserId, details ? JSON.stringify(details) : null, now());
  },
  list: (limit = 200) =>
    db.prepare(`
      SELECT a.*, admin.email AS admin_email, target.email AS target_email
      FROM admin_audit_logs a
      JOIN users admin  ON admin.id  = a.admin_id
      LEFT JOIN users target ON target.id = a.target_user_id
      ORDER BY a.created_at DESC LIMIT ?
    `).all(limit),
};

// ─── Auth tokens (email verify / password reset) ──────────────────────────────

export const AuthTokens = {
  issue: (userId, kind, ttlMs) => {
    db.prepare('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ?').run(userId, kind);
    const t = now();
    const r = db.prepare(
      'INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)'
    ).run(userId, kind, '', t + ttlMs, t);
    return Number(r.lastInsertRowid);
  },
  // token_hash is set after hashing in security.js (two-step to keep hashing there)
  setHash: (id, hash) =>
    db.prepare('UPDATE auth_tokens SET token_hash = ? WHERE id = ?').run(hash, id),
  consume: (kind, hash) => {
    const row = db.prepare(
      'SELECT * FROM auth_tokens WHERE kind = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?'
    ).get(kind, hash, now());
    if (!row) return null;
    db.prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ?').run(now(), row.id);
    return row;
  },
};

// ─── Stats (admin overview) ───────────────────────────────────────────────────

export function platformStats() {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  return {
    totalUsers:     Number(one('SELECT COUNT(*) c FROM users').c),
    paidCustomers:  Number(one("SELECT COUNT(*) c FROM entitlements WHERE status = 'active'").c),
    revenuePaise:   Number(one("SELECT COALESCE(SUM(amount),0) c FROM payments WHERE payment_status IN ('captured','authorized') AND verification_status = 'verified'").c) || 0,
    successfulPayments: Number(one("SELECT COUNT(*) c FROM payments WHERE verification_status = 'verified'").c),
    failedPayments: Number(one("SELECT COUNT(*) c FROM payments WHERE payment_status = 'failed'").c),
    pendingTransactions: Number(one("SELECT COUNT(*) c FROM payments WHERE verification_status = 'pending'").c),
    activeAccounts: Number(one("SELECT COUNT(*) c FROM users WHERE account_status = 'active'").c),
    suspendedAccounts: Number(one("SELECT COUNT(*) c FROM users WHERE account_status = 'suspended'").c),
  };
}
