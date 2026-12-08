# FormPilot AI — Privacy Documentation

**Fill Smarter. Save Time.** — without giving anything away.

FormPilot AI is a local-first product. Privacy is a design constraint, not a policy afterthought. This document explains exactly what data exists, where it lives, what leaves your device (and when), and how to delete everything.

---

## Where your data lives

| Data | Location | Ever leaves the device? |
|------|----------|------------------------|
| All profile data (name, email, phone, address, work, education) | `chrome.storage.local`, on your machine | **Never** (unless you export it yourself) |
| Resume reference (file name, type, size, date — **not** file contents) | `chrome.storage.local` | Never |
| Custom field mappings | `chrome.storage.local` | Never |
| Autofill history (domain, time, counts, profile name, status — **not** values) | `chrome.storage.local` | Never |
| Settings (including AI consent flags) | `chrome.storage.local` | Never |
| Anonymous field labels (e.g. `"Applicant Name"`) | Sent to **your** backend only, if you enable AI assist AND consent | Only labels — see below |

There is no FormPilot server, no analytics, no telemetry, no account. The extension contains **zero network calls** except:

1. Requests **you** make when loading web pages (Chrome itself).
2. One optional, consent-gated `POST` to a backend **you** configure (below).

---

## What FormPilot never touches

Enforced in code, not just promised:

- **Passwords** — password-type inputs are excluded from scanning and filling
- **OTP / verification / SMS codes** — fields matching `otp`, `one-time`, `sms-code`, `verification-code`, `2fa`, `mfa` are skipped
- **Payment cards** — `card number`, `cc-num`, `cvv`, `cvc`, `csc`, `security code`, `expiry` are skipped
- **Banking credentials** — `iban`, `swift`, `routing number`, `account number` are skipped
- **PINs** — skipped
- **Reserved autocomplete tokens** — `current-password`, `new-password`, `one-time-code`, `cc-number`, `cc-csc`, `cc-exp*`, `transaction-amount` are skipped
- **Form submission** — FormPilot fills fields and stops. The submit button is always yours.

These checks run before any matching logic, so a cleverly-named field like "Email OTP" is skipped regardless of how well "Email" matches your profile.

## Restricted pages

The content script is declared for `http://` and `https://` pages only. It cannot inject into `chrome://` pages, the Web Store, or other extension pages. The popup also refuses to scan restricted pages.

---

## AI field intelligence (optional, consent-gated)

When a form field's label matches nothing in the rule-based engine, FormPilot *can* ask an AI backend to classify that label. This feature requires **all three** of:

1. **AI Assist enabled** in Settings (off by default)
2. **An endpoint URL** you configured (yours — e.g. the bundled `backend/server.js`)
3. **The explicit consent checkbox** ticked

All three are re-verified inside the background service worker on every request. The UI cannot bypass the check, and the check cannot be tricked by the page.

**What is sent:** the field's visible label text only — for example `"Applicant Name"` or `"Current Organization"`. Labels contain no personal data. Your profile values are **never** serialized into the request.

**Where API keys live:** on your backend, in `backend/.env` (git-ignored). The extension contains no keys, and no key ever transits through the extension. The bundled backend is the only component that talks to OpenAI or Gemini.

**Response validation:** the backend and the extension both validate every returned key against the canonical profile-key allowlist, so a compromised backend cannot poison arbitrary storage.

---

## Data transparency

Every piece of stored data is inspectable and deletable:

- **Preview tab** — see every saved value, delete any field individually
- **Profiles tab** — delete entire profiles (one must remain)
- **Settings → Danger zone** — clear all profile data, or clear fill history
- **History** — the log shows domain, timestamp, field counts, profile name, and status. It is tested (automated test `storage.test.js`) to contain no email addresses, no values, and no field-value payload of any kind.

## Message-level integrity

All messages between the popup, background worker, and content script are validated: known action names only, integer tab IDs, bounded string arrays, flat string profile payloads. A compromised or malformed message is rejected before touching storage or tabs.

## Deleting everything

To remove all FormPilot data from your machine:

1. Settings → Danger zone → **Clear All Profile Data** (and **Clear Fill History**)
2. Remove the extension from `chrome://extensions` (removes the storage area)
3. If you ran the AI backend: delete `backend/.env`

---

## Permission rationale

| Permission | Why |
|---|---|
| `storage` | saving your profiles, settings, mappings, history locally |
| `activeTab` + `tabs` | scanning and filling the form on the tab you're viewing |
| `scripting` | re-injecting the content script when it isn't already present on the active tab |
| `contextMenus` | the right-click "Fill This Page" shortcuts |
| host permissions (`http/https`) | the content script must be declared for the sites where you fill forms |

No `webRequest`, no `downloads` (export uses a standard save dialog you control), no `history`, no `cookies`, no `identity`.

---

## Summary

FormPilot AI stores your information locally, fills what you approve, skips everything sensitive, and never submits for you. The only optional network feature is consent-gated and transmits anonymous labels only.
