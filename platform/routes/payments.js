/**
 * FormPilot AI Platform — payments (Razorpay, one-time ₹99)
 *
 * Flow (all trust decisions server-side):
 *   1. POST /api/pay/create-order  → server creates order via Razorpay REST
 *   2. Razorpay Checkout (client, key_id only — not a secret)
 *   3. POST /api/pay/verify        → server verifies HMAC signature, then
 *                                     re-fetches the payment from Razorpay
 *   4. POST /webhooks/razorpay     → independent confirmation (idempotent)
 *
 * Either path (3 or 4) can activate the entitlement; both are idempotent.
 * Frontend "payment success" alone NEVER grants access.
 */
import { json, readBody, readRawBody } from '../lib/http.js';
import {
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from '../lib/security.js';
import { createHmac } from 'node:crypto';
import { Payments, Entitlements, Users, now } from '../lib/db.js';
import { emails, sendMail } from '../lib/mailer.js';
import { PRODUCT, config } from '../lib/config.js';

/** Deterministic sandbox signature (mirrors verifyRazorpayCheckoutSignature). */
function createHmacSignature(orderId, paymentId) {
  const secret = config.razorpay.keySecret
    || (config.razorpay.mode === 'test' ? 'sandbox_key_secret' : '');
  return createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

// ─── Razorpay REST (no SDK — key_id:key_secret basic auth) ───────────────────

async function razorpayCreateOrder() {
  const auth = Buffer.from(`${config.razorpay.keyId}:${config.razorpay.keySecret}`).toString('base64');
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
    body: JSON.stringify({
      amount:   PRODUCT.amountPaise,
      currency: PRODUCT.currency,
      receipt:  `fp_${Date.now()}`,
      notes:    { product: PRODUCT.productId, plan: PRODUCT.planName },
    }),
  });
  if (!res.ok) throw new Error(`Razorpay order creation failed (${res.status})`);
  return res.json(); // { id: 'order_...', amount, currency, status }
}

async function razorpayFetchPayment(paymentId) {
  const auth = Buffer.from(`${config.razorpay.keyId}:${config.razorpay.keySecret}`).toString('base64');
  const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!res.ok) throw new Error(`Razorpay payment fetch failed (${res.status})`);
  return res.json(); // { id, status, amount, order_id, currency }
}

/** Sandbox order (development only, never in production). */
function sandboxOrder() {
  if (config.isProd) throw new Error('Sandbox orders are disabled in production');
  return {
    id: `order_sbx_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    amount: PRODUCT.amountPaise,
    currency: PRODUCT.currency,
    status: 'created',
    sandbox: true,
  };
}

// ─── Entitlement activation (single choke point, idempotent) ────────────────

function activateIfEligible(originalPayment) {
  if (!originalPayment) return { already: true };
  const p = Payments.byId(originalPayment.id);
  if (p.payment_status !== 'captured' && p.payment_status !== 'authorized') {
    return { already: false, error: 'not-captured' };
  }

  // `originalPayment` is the row as it was BEFORE this call's markVerified,
  // so "already" correctly reflects repeat events.
  const wasVerified = originalPayment.verification_status === 'verified';

  // Entitlements.activate is an idempotent UPDATE — safe under duplicate
  // webhooks and concurrent checkout+webhook arrival.
  const entitlement = Entitlements.activate(p.user_id);
  Users.setStatus(p.user_id, 'active');

  if (!wasVerified) {
    const user = Users.byId(p.user_id);
    sendMail(user.email, emails.paymentConfirmation(user.full_name, p.amount, p.order_id)).catch(() => {});
    sendMail(user.email, emails.activated(user.full_name, `${config.appUrl}/dashboard`)).catch(() => {});
  }

  return { already: wasVerified, entitlement };
}

// ─── Routes ──────────────────────────────────────────────────────────────────

export async function handlePayments(req, res, pathname) {

  // POST /api/pay/create-order  (auth required, one open order at a time)
  if (req.method === 'POST' && pathname === '/api/pay/create-order') {
    if (!req.session) return json(res, 401, { error: 'Sign in to purchase.' });
    const user = Users.byId(req.session.uid);
    if (!user) return json(res, 401, { error: 'Session invalid.' });
    if (!user.email_verified) return json(res, 403, { error: 'Verify your email address before purchasing.' });
    if (user.account_status === 'suspended') return json(res, 403, { error: 'Account suspended.' });

    // Already entitled → no second charge
    if (Entitlements.hasActive(user.id)) {
      return json(res, 200, { success: true, alreadyEntitled: true });
    }

    // One pending order at a time
    const existing = Payments.list(500).find(
      p => p.user_id === user.id && p.verification_status === 'pending'
    );
    if (existing) {
      return json(res, 200, {
        success: true,
        order: { id: existing.order_id, amount: existing.amount, currency: existing.currency },
      });
    }

    let order;
    try {
      order = (config.razorpay.mode === 'live' && config.razorpay.keyId)
        ? await razorpayCreateOrder()
        : sandboxOrder();
    } catch (err) {
      return json(res, 502, { error: 'Payment gateway unavailable. Please try again.', detail: err.message });
    }

    // Verify the amount the gateway echoes (defence against tampering)
    if (order.amount !== PRODUCT.amountPaise || order.currency !== PRODUCT.currency) {
      return json(res, 502, { error: 'Order amount mismatch — aborting.' });
    }

    Payments.create(user.id, order.id, order.amount);
    return json(res, 201, {
      success: true,
      order: { id: order.id, amount: order.amount, currency: order.currency, sandbox: !!order.sandbox },
      checkoutKeyId: config.razorpay.keyId || null,
    });
  }

  // POST /api/pay/verify  (checkout callback verification)
  if (req.method === 'POST' && pathname === '/api/pay/verify') {
    if (!req.session) return json(res, 401, { error: 'Sign in first.' });
    const body = await readBody(req);
    const { orderId, paymentId, signature } = body;
    if (typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') {
      return json(res, 400, { error: 'Missing payment reference fields.' });
    }

    const payment = Payments.byOrder(orderId);
    if (!payment)                     return json(res, 404, { error: 'Unknown order.' });
    if (payment.user_id !== req.session.uid) return json(res, 403, { error: 'Order does not belong to this account.' });

    // 1. HMAC signature check — reject without poisoning the order
    //    (a client glitch may retry with the correct signature)
    if (!verifyRazorpayCheckoutSignature(orderId, paymentId, signature)) {
      return json(res, 400, { error: 'Payment signature verification failed.' });
    }

    // 2. Server-side truth: re-fetch from Razorpay (never trust the client)
    let gatewayStatus = 'captured';
    if (config.razorpay.mode === 'live' && config.razorpay.keyId) {
      try {
        const remote = await razorpayFetchPayment(paymentId);
        if (remote.order_id !== orderId ||
            remote.amount !== payment.amount ||
            remote.currency !== payment.currency) {
          Payments.markFailed(payment.id, paymentId, 'checkout');
          return json(res, 400, { error: 'Payment does not match order.' });
        }
        gatewayStatus = remote.status;
      } catch (err) {
        return json(res, 502, { error: 'Could not verify payment with gateway.', detail: err.message });
      }
    } else if (!orderId.startsWith('order_sbx_')) {
      // Non-sandbox order in sandbox mode = something is wrong
      Payments.markFailed(payment.id, paymentId, 'checkout');
      return json(res, 400, { error: 'Invalid order.' });
    }

    if (gatewayStatus !== 'captured' && gatewayStatus !== 'authorized') {
      Payments.markFailed(payment.id, paymentId, 'checkout');
      return json(res, 402, { error: `Payment not captured (status: ${gatewayStatus}).` });
    }

    Payments.markVerified(payment.id, paymentId, gatewayStatus, 'checkout');
    const result = activateIfEligible(payment);
    return json(res, 200, {
      success: true,
      activated: !result.already,
      entitlement: result.entitlement,
    });
  }

  // POST /webhooks/razorpay  (independent, idempotent confirmation)
  if (req.method === 'POST' && pathname === '/webhooks/razorpay') {
    const raw = await readRawBody(req);
    const signature = req.headers['x-razorpay-signature'];

    if (!verifyRazorpayWebhookSignature(raw, signature)) {
      return json(res, 401, { error: 'Invalid webhook signature.' });
    }

    let event;
    try { event = JSON.parse(raw.toString('utf8')); }
    catch (_) { return json(res, 400, { error: 'Invalid webhook payload.' }); }

    if (event.event === 'payment.captured' || event.event === 'payment.authorized') {
      const payload = event.payload?.payment?.entity || {};
      const paymentId = payload.id;
      const orderId  = payload.order_id;

      const payment = Payments.byOrder(orderId);
      if (!payment) return json(res, 200, { received: true, ignored: 'unknown-order' });

      // Idempotency: already verified → acknowledge without re-activating
      if (payment.verification_status === 'verified') {
        return json(res, 200, { received: true, duplicate: true });
      }

      // Amount + currency verification from the webhook payload itself
      if (payload.amount !== payment.amount || payload.currency !== payment.currency) {
        Payments.markFailed(payment.id, paymentId, 'webhook');
        return json(res, 200, { received: true, ignored: 'amount-mismatch' });
      }

      Payments.markVerified(payment.id, paymentId, payload.status, 'webhook');
      const result = activateIfEligible(payment);
      return json(res, 200, { received: true, activated: !result.already });
    }

    if (event.event === 'payment.failed') {
      const payload = event.payload?.payment?.entity || {};
      const payment = Payments.byOrder(payload.order_id);
      if (payment) Payments.markFailed(payment.id, payload.id, 'webhook');
      return json(res, 200, { received: true });
    }

    return json(res, 200, { received: true });
  }

  // POST /api/pay/sandbox-complete — DEVELOPMENT ONLY
  // Simulates the Razorpay checkout callback with a server-computed
  // sandbox signature so the full flow can be exercised without real keys.
  // Hard-gated: refuses to run in production or live mode.
  if (req.method === 'POST' && pathname === '/api/pay/sandbox-complete') {
    if (config.isProd || config.razorpay.mode === 'live') {
      return json(res, 404, { error: 'Not found' });
    }
    if (!req.session) return json(res, 401, { error: 'Sign in first.' });
    const body = await readBody(req);
    const orderId = typeof body.orderId === 'string' ? body.orderId : '';
    const payment = Payments.byOrder(orderId);
    if (!payment) return json(res, 404, { error: 'Unknown order.' });
    if (payment.user_id !== req.session.uid) return json(res, 403, { error: 'Not your order.' });
    if (payment.verification_status === 'verified') {
      return json(res, 200, { success: true, already: true });
    }

    const paymentId = `pay_sbx_${Date.now().toString(36)}`;
    const signature = createHmacSignature(orderId, paymentId);
    if (!verifyRazorpayCheckoutSignature(orderId, paymentId, signature)) {
      return json(res, 500, { error: 'Sandbox signature failure' });
    }
    Payments.markVerified(payment.id, paymentId, 'captured', 'checkout');
    const result = activateIfEligible(payment);
    return json(res, 200, { success: true, activated: !result.already, entitlement: result.entitlement });
  }

  return false;
}
