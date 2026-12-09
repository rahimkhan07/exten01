/**
 * GET /api/health
 */
import { config, PRODUCT } from '../lib/config.js';

export const runtime = 'nodejs';

export default async function handler(request) {
  return new Response(JSON.stringify({
    ok:           true,
    product:      PRODUCT.name,
    env:          config.env,
    razorpayMode: config.razorpay.mode,
    time:         new Date().toISOString(),
  }), {
    status:  200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
