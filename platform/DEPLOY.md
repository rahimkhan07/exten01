# FormPilot AI — Vercel Deployment Guide

> **NAK Digital** · FormPilot AI v1.0.0

---

## Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Node.js | ≥ 20 | nodejs.org |
| Vercel CLI | latest | `npm i -g vercel` |
| Turso CLI | latest | [docs.turso.tech](https://docs.turso.tech) |
| Git | any | git-scm.com |

---

## Step 1 — Create the Turso database

```bash
turso auth login
turso db create formpilot-prod
turso db show formpilot-prod   # copy the libsql:// URL
turso db tokens create formpilot-prod   # copy the auth token
```

Save these — you'll need them in Step 3.

---

## Step 2 — Create a Vercel project

```bash
# From the root of this repo
cd platform
vercel login
vercel link          # creates .vercel/project.json
# or use the Vercel dashboard → "New Project" → import this repo
```

Point the **Root Directory** to `platform/` in the Vercel project settings.

---

## Step 3 — Set environment variables

In the **Vercel dashboard → Settings → Environment Variables**, add every entry from `.env.vercel.example`.  Set them for the **Production** environment (and Preview if you want staging).

**Critical variables:**

| Variable | Where to get it |
|----------|----------------|
| `TURSO_URL` | `turso db show formpilot-prod` |
| `TURSO_AUTH_TOKEN` | `turso db tokens create formpilot-prod` |
| `SESSION_SECRET` | `node -e "require('crypto').randomBytes(48).toString('hex')"` |
| `LICENSE_SECRET` | same command again |
| `RAZORPAY_KEY_ID` | Razorpay dashboard → Settings → API Keys |
| `RAZORPAY_KEY_SECRET` | same |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay dashboard → Webhooks (create after deploy) |
| `APP_URL` | `https://your-project.vercel.app` (or custom domain) |
| `ADMIN_EMAIL` | your admin email |
| `ADMIN_PASSWORD` | strong password (≥ 12 chars) |

---

## Step 4 — Deploy

```bash
vercel --prod
```

Vercel will:
1. Install `@libsql/client` and `nodemailer` from `platform/package.json`
2. Build the serverless functions from `platform/api/**/*.js`
3. Serve `platform/public/` as static assets with clean-URL rewrites

---

## Step 5 — Run the one-time setup (creates DB schema + admin account)

```bash
curl -X POST https://your-project.vercel.app/api/admin/setup \
  -H "X-Setup-Secret: <YOUR_ADMIN_PASSWORD>"
```

Expected response: `{"success":true,"message":"DB migrated and admin ready."}`

This is safe to run multiple times (all statements are `IF NOT EXISTS`).

---

## Step 6 — Configure the Razorpay webhook

1. Go to **Razorpay dashboard → Webhooks → Add New Webhook**
2. URL: `https://your-project.vercel.app/webhooks/razorpay`
3. Secret: use the same value you set for `RAZORPAY_WEBHOOK_SECRET`
4. Events: check **payment.captured**, **payment.authorized**, **payment.failed**

---

## Step 7 — Smoke test

```bash
# Health
curl https://your-project.vercel.app/api/health

# Registration (should get 201)
curl -X POST https://your-project.vercel.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"fullName":"Test","email":"test@example.com","password":"Password123!","confirmPassword":"Password123!","acceptTerms":true}'
```

Then open the site and walk through the full purchase flow to confirm end-to-end.

---

## Local development

```bash
cp .env.local.example .env.local   # fill in ADMIN_EMAIL, ADMIN_PASSWORD
vercel dev                          # starts on http://localhost:3000
```

The local dev setup uses `file:./local.db` (a local SQLite file via Turso's embedded driver) so you don't need a Turso account for development.

After starting, run setup once:
```bash
curl -X POST http://localhost:3000/api/admin/setup \
  -H "X-Setup-Secret: LocalAdminPass123!"
```

---

## Architecture summary

```
platform/
├── api/                   ← Vercel serverless functions (one file per endpoint)
│   ├── health.js
│   ├── auth/              register, login, logout, me, verify, forgot, reset, delete
│   ├── pay/               create-order, verify, sandbox-complete
│   ├── license/           login, validate
│   ├── admin/             setup, stats, users, payments, audit
│   └── webhooks/          razorpay
├── lib/
│   ├── config.js          env vars only (no .env file read)
│   ├── db.js              Turso/libSQL async DAO layer
│   ├── security.js        scrypt, HMAC sessions, Razorpay signature verification
│   ├── http.js            json(), readBody(), limitOr429()
│   ├── mailer.js          SMTP + 7 branded templates
│   └── vercel.js          adapter: (Node req,res) ↔ Web Request/Response
├── routes/                Business logic (async, DB-call-awaiting versions)
│   ├── auth.js, payments.js, license.js, admin.js
├── public/                Static HTML site (served by Vercel CDN)
├── package.json           @libsql/client + nodemailer dependencies
├── vercel.json            Rewrites, function config, security headers
├── .env.vercel.example    Every variable with descriptions
└── .env.local.example     Local dev config template
```

### Key changes from the local Node server

| Was | Now |
|-----|-----|
| `node:sqlite` DatabaseSync | `@libsql/client` over HTTP (Turso) |
| All DB calls synchronous | All DB calls `async/await` |
| `mkdirSync` + file DB at boot | Turso managed DB, no local FS writes |
| `http.createServer(...)` | Vercel serverless functions via adapter |
| Static files read with `readFileSync` | Served by Vercel CDN from `public/` |
| `.env` file loader in config.js | Env vars from Vercel dashboard |
| `ensureAdmin()` at startup | `POST /api/admin/setup` (one-time) |
| In-memory rate limiting (shared) | Per-instance in-memory (best-effort on serverless) |

---

## Security notes

- **Razorpay secrets** live only in Vercel env vars — never in source code
- **Session tokens** are HMAC-signed, stateless, 7-day TTL — survive cold starts
- **License tokens** are separately HMAC-signed with `LICENSE_SECRET`
- **Sandbox payment flow** (`/api/pay/sandbox-complete`) is hard-disabled when `NODE_ENV=production`
- **Webhook** requires `X-Razorpay-Signature` HMAC verification before any DB write
- **Admin setup route** requires the `X-Setup-Secret` header matching `ADMIN_PASSWORD`
