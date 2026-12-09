/**
 * FormPilot AI Platform — HTTP helpers (Vercel-compatible)
 *
 * serveStatic is included for the local `node platform/server.js` dev server.
 * On Vercel, static files are served by the CDN directly from public/ and
 * this function is never called by serverless functions.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rateLimit, parseSessionCookie } from './security.js';

const __dirname = dirname(import.meta.url);
function dirname(u) { return fileURLToPath(new URL('.', u)); }

export const PUBLIC_DIR = join(__dirname, '..', 'public');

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

// ─── Static file serving (local dev server only) ──────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
  '.xml':  'application/xml',
  '.txt':  'text/plain; charset=utf-8',
};

export function secureHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

export function attachHelpers(req, res) {
  secureHeaders(res);
  req.session  = parseSessionCookie(req);
  req.isAuthed = () => !!req.session;
  req.isAdmin  = () => req.session?.role === 'admin';
}

export function serveStatic(res, urlPath, { statusOverride = null } = {}) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  if (p.endsWith('/')) p += 'index.html';
  if (!extname(p)) p += '.html';
  const filePath   = normalize(join(PUBLIC_DIR, p));
  const publicNorm = normalize(PUBLIC_DIR);
  if (!filePath.startsWith(publicNorm)) { res.writeHead(403).end(); return true; }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
  const type = MIME[extname(filePath)] || 'application/octet-stream';
  res.writeHead(statusOverride ?? 200, {
    'Content-Type':  type,
    'Cache-Control': extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(readFileSync(filePath));
  return true;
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
