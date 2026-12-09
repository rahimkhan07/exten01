/**
 * FormPilot AI Platform — HTTP helpers (Vercel-compatible)
 *
 * Static file serving has been removed — Vercel serves /public directly.
 * Everything here works with the pseudo-Node req/res objects produced by
 * platform/lib/vercel.js as well as a real Node http.IncomingMessage.
 */
import { rateLimit } from './security.js';

// ─── JSON response ─────────────────────────────────────────────────────────

export function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type':          'application/json',
    'Content-Length':        Buffer.byteLength(payload),
    'Cache-Control':         'no-store',
    'X-Content-Type-Options':'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

// ─── Body reading ──────────────────────────────────────────────────────────

export function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy?.(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

export function readRawBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy?.(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ─── Rate limiting ─────────────────────────────────────────────────────────

export function limitOr429(req, res, bucket, limit, windowMs) {
  const ip = req.socket?.remoteAddress
    || req.headers?.['x-forwarded-for']?.split(',')[0].trim()
    || 'unknown';
  if (!rateLimit(`${bucket}:${ip}`, limit, windowMs)) {
    json(res, 429, { error: 'Too many requests. Please slow down.' });
    return false;
  }
  return true;
}

// ─── Vercel-compatible static response helpers ─────────────────────────────

/** Shorthand for a plain-text OPTIONS pre-flight (Vercel edge). */
export function corsOk(origin = '*') {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin':      origin,
      'Access-Control-Allow-Methods':     'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':     'Content-Type, Cookie',
      'Access-Control-Allow-Credentials': 'true',
    },
  });
}
