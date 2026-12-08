/**
 * FormPilot AI — Secure Classification Backend
 *
 * Purpose: the ONLY place an AI API key ever lives. The Chrome extension
 * POSTs anonymous field *labels* here; this server forwards them to
 * OpenAI or Gemini and returns canonical profile keys.
 *
 * Contract (matches the extension's AI_CLASSIFY handler):
 *   POST /classify
 *   { "model"?: string, "labels": string[] }
 *   → 200 { "classifications": { "<label>": "<profileKey>" | null } }
 *
 * Privacy: labels contain no personal data. This server logs nothing
 * beyond request size/time, never stores labels, and rejects oversized
 * payloads.
 *
 * Run:  cp .env.example .env   (add your key)
 *       node server.js
 */

import http from 'node:http';
import { loadEnv, config } from './lib/env.js';
import { classifyLabels } from './routes/classify.js';

// ─── Startup ─────────────────────────────────────────────────────────────────

loadEnv();                      // reads backend/.env — never committed
const PORT   = Number(process.env.PORT || 8787);
const ORIGIN = process.env.ALLOWED_ORIGIN || '*';   // set to chrome-extension://<id> in prod

if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
  console.warn(
    '\n[FormPilot Backend] No OPENAI_API_KEY or GEMINI_API_KEY found in backend/.env.\n' +
    'The server will start, but /classify will answer 503 until a key is configured.\n'
  );
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const VALID_PROFILE_KEYS = new Set([
  'firstName','lastName','fullName','email','emailAlt','phone','phoneAlt',
  'dateOfBirth','gender','nationality','address1','address2','city','state',
  'zip','country','mailingAddress1','mailingCity','mailingState','mailingZip',
  'mailingCountry','jobTitle','company','department','industry',
  'yearsExperience','linkedIn','portfolio','website','university','degree',
  'fieldOfStudy','graduationYear','gpa','username','twitter','github',
  'bio','coverLetter','skills','languages','references',
]);

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end',  () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type':  'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': ORIGIN,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

// ─── Server ──────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const started = Date.now();

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  // Health
  if (req.method === 'GET' && req.url === '/health') {
    return json(res, 200, {
      ok: true,
      provider: config.provider,
      model:    config.model,
      uptime:   Math.round(process.uptime()),
    });
  }

  // Classification
  if (req.method === 'POST' && req.url === '/classify') {
    try {
      const raw  = await readBody(req);
      const body = JSON.parse(raw);

      const labels = body?.labels;
      if (!Array.isArray(labels) || labels.length === 0 || labels.length > 50) {
        return json(res, 400, { error: 'labels must be an array of 1..50 strings' });
      }
      if (!labels.every(l => typeof l === 'string' && l.length > 0 && l.length <= 200)) {
        return json(res, 400, { error: 'each label must be 1..200 chars' });
      }

      const rawClassifications = await classifyLabels(labels, body.model);

      // Validate every returned key against the canonical allowlist —
      // the extension double-checks this too, but defence in depth.
      const classifications = {};
      for (const label of labels) {
        const key = rawClassifications[label];
        classifications[label] = key && VALID_PROFILE_KEYS.has(key) ? key : null;
      }

      return json(res, 200, { classifications });
    } catch (err) {
      console.error(`[classify] ${err.message} (${Date.now() - started}ms)`);
      const status = err.message === 'Payload too large' ? 413
        : err.message.includes('No AI provider') ? 503 : 500;
      return json(res, status, { error: err.message });
    }
  }

  return json(res, 404, { error: 'Not found. Use POST /classify or GET /health.' });
});

server.listen(PORT, () => {
  console.log(`\n[FormPilot Backend] listening on http://localhost:${PORT}`);
  console.log(`  provider: ${config.provider}`);
  console.log(`  model:    ${config.model}`);
  console.log('  endpoint: POST /classify  { labels: string[] }\n');
});
