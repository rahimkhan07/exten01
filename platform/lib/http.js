/**
 * FormPilot AI Platform — HTTP helpers
 * Tiny router, JSON body reading (with limits), cookie+session extraction,
 * static file serving, and JSON responses. Zero dependencies.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSessionCookie, rateLimit } from './security.js';

const __dirname = dirnameOf(import.meta.url);
function dirnameOf(u) { return fileURLToPath(new URL('.', u)); }

export const PUBLIC_DIR = join(__dirname, '..', 'public');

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
  '.webmanifest': 'application/manifest+json',
};

export function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(payload);
}

export function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end',  () => {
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
      if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end',  () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Basic security headers on every response. */
export function secureHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

export function serveStatic(res, urlPath, { requireAuth = null, user = null, statusOverride = null } = {}) {
  // Map clean URLs → .html files (SPA-style extensionless routing)
  let p = urlPath === '/' ? '/index.html' : urlPath;
  if (p.endsWith('/')) p += 'index.html';

  // If the path has no extension, try appending .html  (e.g. /login → login.html)
  if (!extname(p)) p += '.html';

  // Resolve to an absolute path, then verify it stays inside PUBLIC_DIR.
  // normalize() uses the OS separator; compare normalised forms to avoid
  // slash/backslash mismatches on Windows.
  const filePath    = normalize(join(PUBLIC_DIR, p));
  const publicNorm  = normalize(PUBLIC_DIR);
  if (!filePath.startsWith(publicNorm)) { res.writeHead(403).end(); return false; }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;

  const type   = MIME[extname(filePath)] || 'application/octet-stream';
  const isHtml = extname(filePath) === '.html';
  const status = statusOverride ?? 200;

  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(readFileSync(filePath));
  return true;
}

  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;

  const type = MIME[extname(filePath)] || 'application/octet-stream';
  const html = extname(filePath) === '.html';
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': html ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(readFileSync(filePath));
  return true;
}

/** Attach req.session (if any) and convenience senders. */
export function attachHelpers(req, res) {
  secureHeaders(res);
  req.session = parseSessionCookie(req);
  req.isAuthed = () => !!req.session;
  req.isAdmin  = () => req.session?.role === 'admin';
}

/** Apply rate limiting for API routes. Returns true when allowed. */
export function limitOr429(req, res, bucket, limit, windowMs) {
  const ip = req.socket.remoteAddress || 'unknown';
  if (!rateLimit(`${bucket}:${ip}`, limit, windowMs)) {
    json(res, 429, { error: 'Too many requests. Please slow down.' });
    return false;
  }
  return true;
}
