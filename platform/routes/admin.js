/**
 * FormPilot AI Platform — admin API
 * All routes require an authenticated admin session. Every sensitive action
 * is written to admin_audit_logs.
 */
import { json, readBody } from '../lib/http.js';
import { db, Users, Payments, Entitlements, Audit, platformStats } from '../lib/db.js';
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

  // ─── GET /api/admin/stats ────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/admin/stats') {
    return json(res, 200, { stats: platformStats() });
  }

  // ─── GET /api/admin/users?search=&status= ───────────────────────────
  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const url = new URL(req.url, 'http://x');
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    let rows = db.prepare(`
      SELECT u.id, u.full_name, u.email, u.account_status, u.email_verified, u.created_at,
             e.status AS entitlement_status, e.activated_at,
             p.payment_id, p.created_at AS purchase_date
      FROM users u
      LEFT JOIN entitlements e ON e.user_id = u.id
      LEFT JOIN payments p ON p.user_id = u.id AND p.verification_status = 'verified'
      ORDER BY u.created_at DESC LIMIT 500
    `).all();

    if (search) {
      rows = rows.filter(r =>
        r.email.toLowerCase().includes(search) || r.full_name.toLowerCase().includes(search));
    }
    return json(res, 200, { users: rows });
  }

  // ─── GET /api/admin/users/:id ────────────────────────────────────────
  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (req.method === 'GET' && userMatch) {
    const id = Number(userMatch[1]);
    const user = Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });
    const payments = Payments.list(500).filter(p => p.user_id === id);
    const entitlement = Entitlements.byUser(id);
    return json(res, 200, { user, payments, entitlement });
  }

  // ─── POST /api/admin/users/:id/suspend ───────────────────────────────
  const suspendMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/(suspend|reactivate)$/);
  if (req.method === 'POST' && suspendMatch) {
    const id = Number(suspendMatch[1]);
    const action = suspendMatch[2];
    const user = Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });
    if (user.role === 'admin') return json(res, 400, { error: 'Cannot suspend an admin account.' });

    if (action === 'suspend') {
      Users.setStatus(id, 'suspended');
      Entitlements.setStatus(id, 'suspended');
      sendMail(user.email, emails.suspended(user.full_name)).catch(() => {});
    } else {
      // Reactivation restores access only if a verified payment exists
      const paid = Payments.list(500).some(p => p.user_id === id && p.verification_status === 'verified');
      Users.setStatus(id, paid ? 'active' : 'payment_pending');
      Entitlements.setStatus(id, paid ? 'active' : 'inactive');
    }

    Audit.add(adminId, action === 'suspend' ? 'user.suspend' : 'user.reactivate', id, {
      email: user.email, entitlementRestored: action === 'reactivate',
    });
    return json(res, 200, { success: true, user: Users.byId(id) });
  }

  // ─── POST /api/admin/users/:id/refund ────────────────────────────────
  const refundMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/refund$/);
  if (req.method === 'POST' && refundMatch) {
    const id = Number(refundMatch[1]);
    const user = Users.byId(id);
    if (!user) return json(res, 404, { error: 'User not found.' });

    const payment = Payments.list(500).find(
      p => p.user_id === id && p.verification_status === 'verified'
    );
    if (!payment) return json(res, 400, { error: 'No verified payment to refund.' });

    // Gateway refund (live mode) — via Razorpay REST
    let gatewayRefundId = null;
    if (config.razorpay.mode === 'live' && payment.payment_id) {
      const auth = Buffer.from(`${config.razorpay.keyId}:${config.razorpay.keySecret}`).toString('base64');
      const r = await fetch(`https://api.razorpay.com/v1/payments/${payment.payment_id}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
        body: JSON.stringify({ amount: payment.amount, speed: 'normal' }),
      }).catch(() => null);
      if (!r || !r.ok) {
        return json(res, 502, { error: 'Gateway refund failed. Try again or process in the Razorpay dashboard.' });
      }
      gatewayRefundId = (await r.json()).id;
    } else {
      gatewayRefundId = `rfnd_sbx_${Date.now().toString(36)}`;
    }

    db.prepare("UPDATE payments SET payment_status = 'refunded' WHERE id = ?").run(payment.id);
    Entitlements.setStatus(id, 'refunded');
    Users.setStatus(id, 'payment_pending');

    sendMail(user.email, emails.refundConfirmation(user.full_name, payment.amount, payment.order_id)).catch(() => {});
    Audit.add(adminId, 'payment.refund', id, { paymentId: payment.payment_id, gatewayRefundId, amount: payment.amount });
    return json(res, 200, { success: true, refundId: gatewayRefundId });
  }

  // ─── GET /api/admin/payments ─────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/admin/payments') {
    return json(res, 200, { payments: Payments.list(200) });
  }

  // ─── GET /api/admin/audit ────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    return json(res, 200, { logs: Audit.list(200) });
  }

  return false;
}
