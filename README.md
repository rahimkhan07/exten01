# FormPilot AI

**Fill Smarter. Save Time.**

A premium, local-first Chrome extension that detects forms on any website, intelligently matches fields against your saved profiles, and fills exactly what you approve — never more, and never the submit button.

---

## Screens

| # | Screen | Where |
|---|--------|-------|
| 1 | Welcome & onboarding | options page, first run only |
| 2 | Popup dashboard | toolbar icon |
| 3 | Profile manager | options page (6 sections + resume) |
| 4 | Smart autofill preview | popup (interactive table with toggles) |
| 5 | Field mapping interface | popup **Map** modal + options **Mappings** tab |
| 6 | Multi-profile selector | popup ("Filling as…") + options **Profiles** tab |
| 7 | Autofill history | options **History** tab |
| 8 | Settings & privacy | options **Settings** tab (incl. AI consent) |

Every screen shares the same design system: deep navy background, electric-blue accents, rounded cards, and a single interaction vocabulary.

## Features

- **Smart autofill engine** — detects forms via labels, placeholders, `name`/`id`, `aria-label`, `autocomplete`; fills text, email, tel, date, URL, textarea, select, checkbox, radio; skips hidden, disabled, read-only, **password, OTP, and payment fields**; uses native prototype setters + synthetic events so React/Vue/Angular forms register values.
- **Multi-profile support** — Personal / Professional / Student / Custom; switch from the popup before filling.
- **Smart form preview** — every matched field with detected label, target profile field, value, confidence (high/medium, `map`, `ai`), and an include/exclude toggle. **Fill Selected** or **Cancel**. The form is never submitted automatically.
- **Custom field mappings** — teach unknown fields once (e.g. *"Your professional designation"* → Job Title); applied everywhere at highest priority; manage in the Mappings tab.
- **AI field intelligence (optional)** — when rule-based matching is uncertain, a consent-gated request to **your own backend** classifies anonymous labels only. Never your values. See [AI backend](#ai-backend-optional) below.
- **Autofill history** — domain, timestamp, field counts, profile used, success/partial/failed status. Values are never recorded (enforced by automated test).
- **Local-first storage** — everything in `chrome.storage.local`; import/export as JSON.

## Install & run

1. Open `chrome://extensions`, enable **Developer mode**
2. **Load unpacked** → select this folder (`c:\node\exten01`, the one containing `manifest.json`)
3. Pin FormPilot AI from the puzzle menu
4. The options page opens on first install — create your profile
5. Visit any form (or the local test suite below), click the icon, review the preview, **Fill Selected**

## Local testing environment

The content script only runs on `http/https`, so serve the test forms over localhost:

```
python -m http.server 8080      # from c:\node\exten01
# open http://localhost:8080/test/
```

The suite covers: basic registration (with password fields that **must be skipped**), contact form (placeholder-only labels), student registration (education + an OTP field that **must be skipped**), dropdowns/checkboxes/radios, a dynamically generated form (use **Rescan** after fields inject), and duplicate/ambiguous field names. Full coverage notes are on the index page.

### Automated tests

```
npm test
```

- `test/matcher.test.js` — 37 assertions: synonym matching ("Applicant Name" → Full Name, "Current Organization" → Company, …), negatives, and custom-mapping priority (exact / substring / case-insensitive / override)
- `test/storage.test.js` — 44 assertions against a mocked `chrome.storage.local`: multi-profile CRUD, v1→v2 migration, mappings CRUD, history v2, and the **privacy invariant** (no personal values ever appear in history)

Manual verification in Chrome via Load unpacked is also expected — see each form's notes for what to check.

## AI backend (optional)

The extension ships with a zero-dependency Node backend that keeps AI provider keys off the client entirely:

```
cd backend
copy .env.example .env       # add OPENAI_API_KEY or GEMINI_API_KEY
node server.js               # http://localhost:8787
```

Then in FormPilot settings: enable **AI Assist**, set the endpoint to `http://localhost:8787/classify`, and tick the explicit consent box. Without a key the server starts and `/classify` answers `503` with instructions — nothing breaks, the extension simply stays rule-based.

**Contract:** `POST /classify` `{ "labels": ["Applicant Name", …] }` → `{ "classifications": { "Applicant Name": "fullName", … } }`. Both sides validate keys against a canonical allowlist.

## Architecture

```
exten01/
├── manifest.json              # MV3; http/https-only injection
├── package.json               # type:module; npm test / backend / serve-tests
├── PRIVACY.md                 # full privacy documentation
├── src/
│   ├── background/background.js   # service worker (module): message router,
│   │                              # badge, context menu, AI classify, injection
│   ├── content/                   # classic script (per MV3): detection, matching,
│   │                              # filling, overlay, sensitive-field guard
│   │   ├── content.js
│   │   └── content.css
│   ├── popup/                     # 360px dashboard: profile switcher, preview
│   │                              # table with toggles, Map modal, Fill/Cancel
│   ├── options/                   # full-page app: 6 profile sections, resume,
│   │                              # preview, profiles, mappings, settings,
│   │                              # history, onboarding (ES module)
│   └── shared/
│       ├── storage.js             # multi-profile + mappings + history data layer
│       └── fieldMatcher.js        # signal tables + matchCustomMapping (tested)
├── backend/                        # optional AI classification backend
│   ├── server.js                  # http server, no deps, CORS, payload limits
│   ├── lib/env.js                 # .env loader, provider resolution
│   ├── routes/classify.js          # OpenAI / Gemini calls — keys live only here
│   └── .env.example
├── icons/                          # generated (make_icons.py)
└── test/
    ├── index.html                  # test hub
    ├── testform.html               # job application + synonym form
    ├── forms/                      # 6 additional scenario forms
    ├── matcher.test.js
    └── storage.test.js
```

### Key architecture decisions

- **No build step.** Plain ES modules and one classic content script. MV3 content scripts can't import modules, so the matcher logic is duplicated inline in `content.js` and canonically in `shared/fieldMatcher.js` — the shared version is what the automated tests exercise, and the two are kept in sync deliberately.
- **Storage v2 with migration.** `fp_profiles` + `fp_active_profile` power multi-profile; the v1 flat profile migrates into a "Personal Profile" automatically on first run (covered by test).
- **Fill engine in the content script, intelligence in the worker.** The content script owns DOM truth; the worker owns storage, cross-component messaging, and AI. Messages are validated on both ends.
- **Consent enforced twice.** AI assist needs UI opt-in *and* re-verification in the worker on every request. The page cannot trigger a network call; only a user-initiated scan of uncertain fields can.
- **Selectivity by field ID.** Each scanned field gets a stable ID; the popup's include/exclude toggles filter by ID, so duplicate fields can be controlled independently.

## Permissions

`storage`, `activeTab`, `tabs`, `scripting`, `contextMenus`; hosts limited to `http/https`. Rationale in [PRIVACY.md](PRIVACY.md).

## Privacy

Local-first by construction: no server, no telemetry, no keys in the extension, sensitive-field hard-skips, history without values, full deletion paths. Details: [PRIVACY.md](PRIVACY.md).

## Development notes

- Icons: `python make_icons.py` (stdlib only)
- Backend health check: `curl http://localhost:8787/health`
- Compatibility is verified against the local test suite; FormPilot is designed to degrade gracefully (unmatched fields are shown, never guessed) on sites it hasn't been tested against.
