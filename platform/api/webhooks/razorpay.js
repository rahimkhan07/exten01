/**
 * POST /webhooks/razorpay
 * Vercel: raw body needed for HMAC verification.
 * This function reads the raw body before passing it to handlePayments.
 */
import { vercelRes } from '../../lib/vercel.js';
import { parseSessionCookie } from '../../lib/security.js';
import { handlePayments } from '../../routes/payments.js';

export const runtime = 'nodejs';

export default async function handler(request) {
  try {
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });

    // We need raw body for HMAC — read it once here
    const bodyBuffer = Buffer.from(await request.arrayBuffer());

    // Build a stream-compatible pseudo-req that emits bodyBuffer
    let consumed = false;
    const req = {
      method:  request.method,
      url:     new URL(request.url).pathname,
      headers,
      socket:  { remoteAddress: request.headers.get('x-forwarded-for') || '127.0.0.1' },
      session: null,
      on(event, fn) {
        if (consumed) return this;
        if (event === 'data') Promise.resolve().then(() => fn(bodyBuffer));
        if (event === 'end') { consumed = true; Promise.resolve().then(() => fn()); }
        return this;
      },
      destroy() {},
    };
    req.session = parseSessionCookie(req);

    const res = vercelRes();
    await handlePayments(req, res, '/webhooks/razorpay');
    return res.toResponse();
  } catch (err) {
    console.error('[webhook]', err);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
