/**
 * FormPilot AI Platform — admin API (Vercel, all DB calls async)
 */
import { json, readBody } from '../lib/http.js';
import { db, Users, Payments, Entitlements, Audit, platformStats, runMigrations } from '../lib/db.js';
import { hashPassword } from '../lib/security.js';
import { emails, sendMail } from '../lib/mailer.js';
import { config } from '../lib/config.js';

function requireAdmin(req, res) {
  if (!req.session || req.session.role !== 'admin') {
    json(res, 403, { error: 'Admin access required.' });
    return false;
  }
  return true;
}

export async function handleAdmin(req, res, pathname) {
  if (!pathname.startsWith('/api/admin')) return false;
  if (!requireAdmin(req, res)) return true;
  const adminId = req.session.uid;

  // GET /api/admin/stats
  if (req.method === 'GET' && pathname === '/api/admin/stats') {
    return json(res, 200, { stats: await platformStats() });
  }

  // GET /api/admin/users?search=
  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const url    = new URL(req.url, 'http://x');
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    let rows = await db.execute({
      sql: `SELECT u.id, u.full_name, u.email, u.account_status, u.email_verified, u.created_at,
             e.status AS entitlement_status, e.activated_at,
             p.payment_id, p.created_at AS purchase_date
            FROM users u
            LEFT JOIN entitlements e ON e.user_id = u.id
            LEFT JOIN payments p     ON p.user_id = u.id AND p.verification_status = 'verified'
            ORDER BY u.created_at DESC LIMIT 500`,
      args: [],
    }).then(r => r.rows);
    if (search) {
      rows = rows.filter(r =>
        String(r.email || '').toLowerCase().includes(search) ||
        String(r.full_name || '').toLowerCase().includes(search));
    }
    return json(res, 200, { users: rows });
  }

  // GET /api/admin/users/:id
  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (req.method === 'GET' && userMatch) {
    const id = Number(userMatch[1]);
    const user = await Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });
    const payments    = (await Payments.list(500)).filter(p => p.user_id === id);
    const entitlement = await Entitlements.byUser(id);
    return json(res, 200, { user, payments, entitlement });
  }

  // POST /api/admin/users/:id/suspend  |  reactivate
  const suspendMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/(suspend|reactivate)$/);
  if (req.method === 'POST' && suspendMatch) {
    const id     = Number(suspendMatch[1]);
    const action = suspendMatch[2];
    const user   = await Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });
    if (user.role === 'admin') return json(res, 400, { error: 'Cannot suspend an admin account.' });

    if (action === 'suspend') {
      await Users.setStatus(id, 'suspended');
      await Entitlements.setStatus(id, 'suspended');
      sendMail(user.email, emails.suspended(user.full_name)).catch(() => {});
    } else {
      const all  = await Payments.list(500);
      const paid = all.some(p => p.user_id === id && p.verification_status === 'verified');
      await Users.setStatus(id, paid ? 'active' : 'payment_pending');
      await Entitlements.setStatus(id, paid ? 'active' : 'inactive');
    }

    await Audit.add(adminId, action === 'suspend' ? 'user.suspend' : 'user.reactivate', id,
      { email: user.email });
    return json(res, 200, { success: true, user: await Users.byId(id) });
  }

  // POST /api/admin/users/:id/refund
  const refundMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/refund$/);
  if (req.method === 'POST' && refundMatch) {
    const id   = Number(refundMatch[1]);
    const user = await Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });

    const all     = await Payments.list(500);
    const payment = all.find(p => p.user_id === id && p.verification_status === 'verified');
    if (!payment) return json(res, 400, { error: 'No verified payment to refund.' });

    let gatewayRefundId = `rfnd_sbx_${Date.now().toString(36)}`;
    if (config.razorpay.mode === 'live' && payment.payment_id) {
      const auth = Buffer.from(`${config.razorpay.keyId}:${config.razorpay.keySecret}`).toString('base64');
      const r = await fetch(`https://api.razorpay.com/v1/payments/${payment.payment_id}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
        body: JSON.stringify({ amount: payment.amount, speed: 'normal' }),
      }).catch(() => null);
      if (!r || !r.ok) return json(res, 502, { error: 'Gateway refund failed.' });
      gatewayRefundId = (await r.json()).id;
    }

    await db.execute({ sql: "UPDATE payments SET payment_status = 'refunded' WHERE id = ?", args: [payment.id] });
    await Entitlements.setStatus(id, 'refunded');
    await Users.setStatus(id, 'payment_pending');

    sendMail(user.email, emails.refundConfirmation(user.full_name, payment.amount, payment.order_id)).catch(() => {});
    await Audit.add(adminId, 'payment.refund', id,
      { paymentId: payment.payment_id, gatewayRefundId, amount: payment.amount });
    return json(res, 200, { success: true, refundId: gatewayRefundId });
  }

  // GET /api/admin/payments
  if (req.method === 'GET' && pathname === '/api/admin/payments') {
    return json(res, 200, { payments: await Payments.list(200) });
  }

  // GET /api/admin/audit
  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    return json(res, 200, { logs: await Audit.list(200) });
  }

  // POST /api/admin/setup  — one-time DB migration + admin bootstrap
  // Protected by ADMIN_SETUP_SECRET header so it cannot be run anonymously.
  if (req.method === 'POST' && pathname === '/api/admin/setup') {
    const secret = req.headers['x-setup-secret'] || '';
    if (!secret || secret !== config.adminPassword) {
      return json(res, 403, { error: 'Invalid setup secret.' });
    }
    await runMigrations();

    if (config.adminEmail && config.adminPassword) {
      const existing = await Users.byEmail(config.adminEmail);
      if (existing) {
        if (existing.role !== 'admin') {
          await db.execute({ sql: "UPDATE users SET role='admin', updated_at=? WHERE id=?",
            args: [Date.now(), existing.id] });
        }
      } else {
        const t = Date.now();
        const r = await db.execute({
          sql: 'INSERT INTO users (full_name,email,password_hash,email_verified,role,account_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
          args: ['Administrator', config.adminEmail, hashPassword(config.adminPassword), 1, 'admin', 'active', t, t],
        });
        await Entitlements.ensureRow(Number(r.lastInsertRowid));
      }
    }
    return json(res, 200, { success: true, message: 'DB migrated and admin ready.' });
  }

  return false;
}
