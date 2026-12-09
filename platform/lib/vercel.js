/**
 * FormPilot AI Platform — Vercel adapter
 *
 * Vercel edge/serverless functions receive the standard Web API
 * Request object and must return a Response. Our existing route
 * handlers write to Node-style (req, res) objects.
 *
 * This module provides two helpers:
 *
 *   wrapRoute(handler)
 *     Adapts a route handler written for the Node (req,res) pattern
 *     into a Vercel-compatible async function(request) => Response.
 *
 *   vercelReq(request)  — builds the pseudo Node req
 *   vercelRes()         — builds the pseudo Node res that captures
 *                         status/headers/body for a Response
 *
 * Security headers, session parsing, and rate-limiting all still
 * work because they operate on the pseudo-req/res objects.
 */
import { parseSessionCookie } from './security.js';

/** Build a pseudo Node.js IncomingMessage from a Web Request. */
export async function vercelReq(request) {
  const url     = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });

  // Read body once; convert to Buffer for compatibility with readBody / readRawBody
  let bodyBuffer = Buffer.alloc(0);
  if (!['GET', 'HEAD'].includes(request.method)) {
    bodyBuffer = Buffer.from(await request.arrayBuffer());
  }

  // Provide a readable-stream-like interface for readBody / readRawBody
  let consumed = false;
  const pseudoReq = {
    method:   request.method,
    url:      url.pathname + url.search,
    headers,
    socket:   { remoteAddress: request.headers.get('x-forwarded-for') || '127.0.0.1' },
    _body:    bodyBuffer,
    // Stream interface
    on(event, fn) {
      if (consumed) return this;
      if (event === 'data') {
        // Emit body as one chunk on next tick if there is data
        if (bodyBuffer.length > 0) Promise.resolve().then(() => fn(bodyBuffer));
      }
      if (event === 'end') {
        consumed = true;
        Promise.resolve().then(() => fn());
      }
      if (event === 'error') { /* noop */ }
      return this;
    },
    destroy() {},
  };

  pseudoReq.session  = parseSessionCookie(pseudoReq);
  pseudoReq.isAuthed = () => !!pseudoReq.session;
  pseudoReq.isAdmin  = () => pseudoReq.session?.role === 'admin';

  return pseudoReq;
}

/** Build a pseudo Node.js ServerResponse that captures the reply. */
export function vercelRes() {
  let statusCode  = 200;
  const headers   = new Headers();
  let body        = null;

  const res = {
    statusCode,
    headersSent: false,

    setHeader(name, value) {
      headers.set(name, value);
      return this;
    },
    getHeader(name) { return headers.get(name); },

    writeHead(status, hdrs = {}) {
      statusCode = status;
      res.statusCode = status;
      if (hdrs) Object.entries(hdrs).forEach(([k, v]) => headers.set(k, v));
      res.headersSent = true;
      return this;
    },

    end(data) {
      body = data ?? null;
      res.headersSent = true;
    },

    // Build the final Web API Response
    toResponse() {
      const r = new Response(body ?? null, { status: statusCode, headers });
      return r;
    },
  };

  return res;
}

/**
 * Wrap a platform route handler for Vercel.
 *
 * Usage in api/auth/register.js:
 *   import { handleAuth } from '../../platform/routes/auth.js';
 *   import { wrapRoute } from '../../platform/lib/vercel.js';
 *   export default wrapRoute((req, res) =>
 *     handleAuth(req, res, '/api/auth/register'));
 *
 * Or use the multi-dispatch helper for a catch-all route.
 */
export function wrapRoute(handler) {
  return async function(request) {
    try {
      const req = await vercelReq(request);
      const res = vercelRes();
      await handler(req, res);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: 'No response from handler' }));
        res.getHeader('Content-Type') || res.setHeader('Content-Type', 'application/json');
      }
      return res.toResponse();
    } catch (err) {
      console.error('[vercel:wrapRoute]', err);
      return new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  };
}

/** CORS + security headers applied to every API response. */
export function apiHeaders(allowedOrigin = '*') {
  return {
    'Access-Control-Allow-Origin':  allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Cookie',
    'Access-Control-Allow-Credentials': 'true',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}
