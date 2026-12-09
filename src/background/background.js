/**
 * FormPilot AI — Background Service Worker
 * Handles cross-component messaging, badge management,
 * tab lifecycle events, and context menu.
 */

import {
  getProfile,
  getSettings,
  getMappings,
  getActiveProfileMeta,
  getAccount,
  saveAccount,
  clearAccount,
  tokenFresh,
  listProfiles,
  setActiveProfile,
  saveMapping,
  deleteMapping,
  createProfile,
  deleteProfile,
  renameProfile,
  appendFillHistory,
  isOnboarded,
  setOnboarded,
  getProfileCompleteness,
} from '../shared/storage.js';
import { FIELD_SIGNALS } from '../shared/fieldMatcher.js';

// ─── Installation / update ────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') {
    await setOnboarded(false);
    // Open options page on first install
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
  }
  setupContextMenu();
  updateAllBadges();
});

chrome.runtime.onStartup.addListener(() => {
  updateAllBadges();
});

// ─── Context menu ─────────────────────────────────────────────────────────────

function setupContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id:       'fp-autofill',
      title:    'FormPilot AI — Fill This Page',
      contexts: ['page', 'editable'],
    });
    chrome.contextMenus.create({
      id:       'fp-scan',
      title:    'FormPilot AI — Scan Forms',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id:       'fp-open-profile',
      title:    'FormPilot AI — Edit Profile',
      contexts: ['page'],
    });
  });
}

if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!tab?.id) return;
    if (info.menuItemId === 'fp-autofill') {
      await triggerAutofill(tab.id);
    } else if (info.menuItemId === 'fp-scan') {
      await triggerScan(tab.id);
    } else if (info.menuItemId === 'fp-open-profile') {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
    }
  });
}

// ─── Message router ───────────────────────────────────────────────────────────

// ─── Message validation ───────────────────────────────────────────────────────
// Every message must be a plain object with a known action string.
// Popup-internal IDs (tabId) must be numeric; profile IDs alphanumeric.

const KNOWN_ACTIONS = new Set([
  'TRIGGER_AUTOFILL','TRIGGER_SCAN','SHOW_OVERLAY','CLEAR_HIGHLIGHTS',
  'PROFILE_UPDATED','SETTINGS_UPDATED','RECORD_FILL','GET_STATE',
  'CHECK_CONTENT_ALIVE','AI_CLASSIFY',
  'LIST_MAPPINGS','SAVE_MAPPING','DELETE_MAPPING',
  'LIST_PROFILES','SET_ACTIVE_PROFILE','CREATE_PROFILE','DELETE_PROFILE','RENAME_PROFILE',
  'EXT_STATUS','EXT_LOGIN','EXT_LOGOUT',
]);

function validateMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return 'Invalid message shape';
  if (typeof message.action !== 'string' || !KNOWN_ACTIONS.has(message.action)) {
    return `Unknown action: ${String(message.action)}`;
  }
  if (message.tabId !== undefined && !Number.isInteger(message.tabId)) {
    return 'tabId must be an integer';
  }
  if (message.includeIds !== undefined &&
      !(Array.isArray(message.includeIds) && message.includeIds.every(i => typeof i === 'string' && i.length < 16))) {
    return 'includeIds must be an array of short strings';
  }
  if (message.label !== undefined && (typeof message.label !== 'string' || message.label.length > 200)) {
    return 'label must be a string of at most 200 chars';
  }
  if (message.profileKey !== undefined && (typeof message.profileKey !== 'string' || !/^[a-zA-Z]+$/.test(message.profileKey))) {
    return 'profileKey must be alphabetic';
  }
  if (message.action === 'EXT_LOGIN') {
    if (typeof message.email !== 'string' || message.email.length > 254) return 'email must be a string ≤254 chars';
    if (typeof message.password !== 'string' || message.password.length > 128) return 'password must be a string ≤128 chars';
  }
  return null; // valid
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const err = validateMessage(message);
  if (err) {
    sendResponse({ success: false, error: err });
    return true;
  }
  handleMessage(message, sender).then(sendResponse).catch(err => {
    console.error('[FormPilot BG] Error:', err);
    sendResponse({ success: false, error: err.message });
  });
  return true;
});

async function handleMessage(message, sender) {
  switch (message.action) {

    // ── Popup requests autofill on current tab (with selected fields)
    case 'TRIGGER_AUTOFILL': {
      const tabId = message.tabId;
      return await triggerAutofill(tabId, message.includeIds);
    }

    // ── Popup requests a form scan
    case 'TRIGGER_SCAN': {
      const tabId = message.tabId;
      return await triggerScan(tabId);
    }

    // ── Popup requests overlay shown
    case 'SHOW_OVERLAY': {
      const tabId = message.tabId;
      return await triggerOverlay(tabId);
    }

    // ── Popup requests highlights cleared
    case 'CLEAR_HIGHLIGHTS': {
      const tabId = message.tabId;
      return await sendToContent(tabId, { action: 'CLEAR_HIGHLIGHTS' });
    }

    // ── Profile / settings updated — refresh badge
    case 'PROFILE_UPDATED':
    case 'SETTINGS_UPDATED': {
      await updateBadgeForTab(message.tabId || sender?.tab?.id);
      return { success: true };
    }

    // ── Fill history entry recorded from content script
    case 'RECORD_FILL': {
      await appendFillHistory({
        url:         message.url,
        domain:      message.domain,
        filledCount: message.filledCount,
      });
      await updateBadgeForTab(sender?.tab?.id);
      return { success: true };
    }

    // ── Get combined state (active profile + settings + completeness
    //    + all profiles + custom mappings + account) — GET_STATE v2
    case 'GET_STATE': {
      const [profile, settings, mappings, profiles, account] = await Promise.all([
        getProfile(), getSettings(), getMappings(), listProfiles(), getAccount(),
      ]);
      const completeness = getProfileCompleteness(profile);
      const onboarded    = await isOnboarded();
      return {
        success: true,
        profile,
        settings,
        completeness,
        onboarded,
        mappings,
        profiles:   profiles.profiles,   // [{ id, name, type, icon }]
        activeId:   profiles.activeId,
        account:    account.signedIn
          ? { signedIn: true, premium: account.premium, email: account.email, name: account.name, needsRelogin: account.lastReject ? true : undefined }
          : { signedIn: false, premium: false },
      };
    }

    // ── Custom mappings CRUD (Feature 5)
    case 'LIST_MAPPINGS': {
      const mappings = await getMappings();
      return { success: true, mappings };
    }

    case 'SAVE_MAPPING': {
      try {
        const mappings = await saveMapping(message.label, message.profileKey, message.mappingId || null);
        return { success: true, mappings };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'DELETE_MAPPING': {
      const mappings = await deleteMapping(message.mappingId);
      return { success: true, mappings };
    }

    // ── Multi-profile management (Feature 6)
    case 'LIST_PROFILES': {
      const profiles = await listProfiles();
      return { success: true, ...profiles };
    }

    case 'SET_ACTIVE_PROFILE': {
      const result = await setActiveProfile(message.profileId);
      return result;
    }

    case 'CREATE_PROFILE': {
      try {
        const profile = await createProfile(message.name, message.type || 'custom', {});
        const profiles = await listProfiles();
        return { success: true, profile, profiles: profiles.profiles };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'DELETE_PROFILE': {
      const result = await deleteProfile(message.profileId);
      if (result.success) {
        const profiles = await listProfiles();
        result.profiles = profiles.profiles;
        result.activeId = profiles.activeId;
      }
      return result;
    }

    case 'RENAME_PROFILE': {
      try {
        const profile = await renameProfile(message.profileId, message.name);
        const profiles = await listProfiles();
        return { success: true, profile, profiles: profiles.profiles };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    // ── Ping content script alive check
    case 'CHECK_CONTENT_ALIVE': {
      const result = await pingContent(message.tabId);
      return { success: true, alive: result };
    }

    // ── AI field classification fallback (Feature 3)
    // Content script asks to classify ambiguous field LABELS.
    // Only anonymous label text is ever sent; personal values never leave
    // the browser. Requires both aiAssist and explicit aiConsent.
    case 'AI_CLASSIFY': {
      const result = await classifyWithAI(message.labels);
      return result;
    }

    // ── Extension account / licensing (SaaS integration) ────────
    case 'EXT_STATUS': {
      const acct = await getAccount();
      const settings = await getSettings();
      return {
        success: true,
        account: { ...acct, token: undefined },   // never expose the token to the UI
        platformUrl: settings.platformUrl,
      };
    }

    case 'EXT_LOGIN': {
      const settings = await getSettings();
      const url = (settings.platformUrl || '').replace(/\/$/, '');
      const email = typeof message.email === 'string' ? message.email.trim() : '';
      const password = typeof message.password === 'string' ? message.password : '';
      if (!email || !password) return { success: false, error: 'Email and password required.' };

      try {
        const res = await fetch(`${url}/api/license/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          return { success: false, error: data.error || 'Sign-in failed.', code: data.code };
        }
        await saveAccount({
          token:      data.token,
          expiresAt:  data.expiresAt,
          email:      data.user.email,
          name:       data.user.name,
          premium:    true,
          signedInAt: Date.now(),
        });
        return { success: true, user: data.user, product: data.product };
      } catch (err) {
        return { success: false, error: 'Could not reach the FormPilot platform. Check your connection and the platform URL in settings.' };
      }
    }

    case 'EXT_LOGOUT': {
      await clearAccount();
      return { success: true };
    }

    default:
      return { success: false, error: `Unknown action: ${message.action}` };
  }
}

// ─── AI Field Intelligence (Feature 3) ──────────────────────────────────────

const AI_TIMEOUT_MS = 8000;

/**
 * Consent-gated AI classification.
 *
 * Contract with the secure backend:
 *   POST {aiEndpoint}
 *   Body:    { "model": "<aiModel>", "labels": ["Applicant Name", ...] }
 *   Headers: Content-Type: application/json  (backend owns its own auth)
 *   Response: { "classifications": { "<label>": "<profileKey>" | null, ... } }
 *
 * profileKey must be one of the canonical keys; anything else is discarded.
 */
async function classifyWithAI(labels) {
  const settings = await getSettings();

  if (!settings.aiAssist) {
    return { success: false, enabled: false, reason: 'AI assist is disabled.' };
  }
  if (!settings.aiConsent) {
    return { success: false, enabled: false, reason: 'AI consent not granted.' };
  }
  if (!settings.aiEndpoint) {
    return { success: false, enabled: false, reason: 'No AI endpoint configured.' };
  }

  // Normalise + dedupe labels
  const unique = [...new Set(
    (labels || [])
      .map(l => String(l || '').trim())
      .filter(l => l.length > 0 && l.length <= 200)
  )];
  if (unique.length === 0) {
    return { success: true, enabled: true, classifications: {} };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

    const res = await fetch(settings.aiEndpoint, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task:  'classify-form-labels',
        model: settings.aiModel || undefined,
        // ONLY anonymous label text — never profile values
        labels: unique,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { success: false, enabled: true, reason: `Endpoint returned HTTP ${res.status}.` };
    }

    const data = await res.json();
    const raw  = data?.classifications || data?.results || {};
    const validKeys = new Set(Object.keys(FIELD_SIGNALS));

    // Validate: keep only labels we sent and keys we know
    const classifications = {};
    for (const label of unique) {
      const key = raw[label];
      if (key && validKeys.has(key)) {
        classifications[label] = key;
      } else {
        classifications[label] = null;
      }
    }

    return { success: true, enabled: true, classifications };
  } catch (err) {
    return {
      success: false,
      enabled: true,
      reason: err.name === 'AbortError' ? 'AI request timed out.' : (err.message || 'AI request failed.'),
    };
  }
}

// ─── Core triggers ────────────────────────────────────────────────────────────

async function triggerAutofill(tabId, includeIds) {
  const [profile, settings, mappings, activeMeta, acct] = await Promise.all([
    getProfile(), getSettings(), getMappings(), getActiveProfileMeta(), getAccount(),
  ]);

  if (!settings.autofillEnabled) {
    return { success: false, error: 'Autofill is disabled in settings.' };
  }

  // ── Licensing gate ──────────────────────────────────────────
  // Free tier: preview + up to 3 fields per fill. Premium: unlimited.
  const FREE_FILL_LIMIT = 3;
  let upgradeNeeded = false;

  // Inject content script if not already present
  await ensureContentScript(tabId);

  if (!acct.premium) {
    upgradeNeeded = true;
    // Discover what would be filled, then cap the selection to 3 fields
    const scan = await sendToContent(tabId, {
      action: 'SCAN_FORMS', profile, settings, mappings,
    });
    const allIds = (scan?.result?.matched || []).map(f => f.fieldId);
    if (Array.isArray(includeIds) && includeIds.length > 0) {
      includeIds = includeIds.slice(0, FREE_FILL_LIMIT);
    } else {
      includeIds = allIds.slice(0, FREE_FILL_LIMIT);
    }
  }

  const result = await sendToContent(tabId, {
    action: 'AUTOFILL',
    profile,
    settings,
    mappings,
    includeIds: Array.isArray(includeIds) ? includeIds : undefined,
  });

  if (upgradeNeeded) {
    result.upgrade = {
      needed: true,
      limit: FREE_FILL_LIMIT,
      message: `Free preview: filled ${result.filledCount} of 3 allowed fields. Activate Lifetime Access (₹99) for unlimited fills.`,
    };
  }

  // ── Record history (Feature 7): domain, time, field count,
  //    selected profile, and status. NEVER the filled values.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  let status, filledCount = 0, matchedCount = 0;

  if (result?.success) {
    filledCount = result.filledCount || 0;
    matchedCount = result.result?.matchedCount || 0;
    status = filledCount > 0
      ? (matchedCount > 0 && filledCount < matchedCount ? 'partial' : 'success')
      : 'failed';
  } else {
    status = 'error';
  }

  await appendFillHistory({
    url:         tab?.url || '',
    domain:      tab?.url ? safeHostname(tab.url) : '',
    title:       tab?.title || '',
    filledCount,
    matchedCount,
    profileName: activeMeta?.name || 'Unknown profile',
    status,            // 'success' | 'partial' | 'failed' | 'error'
  });

  if (filledCount > 0) setBadgeCount(tabId, filledCount);

  return result;
}

function safeHostname(url) {
  try { return new URL(url).hostname; } catch (_) { return ''; }
}

async function triggerScan(tabId) {
  const [profile, settings, mappings] = await Promise.all([getProfile(), getSettings(), getMappings()]);
  await ensureContentScript(tabId);
  return await sendToContent(tabId, { action: 'SCAN_FORMS', profile, settings, mappings });
}

async function triggerOverlay(tabId) {
  const [profile, settings, mappings] = await Promise.all([getProfile(), getSettings(), getMappings()]);
  await ensureContentScript(tabId);
  return await sendToContent(tabId, { action: 'SHOW_OVERLAY', profile, settings, mappings });
}

// ─── Content script injection ─────────────────────────────────────────────────

async function ensureContentScript(tabId) {
  // Try pinging first; if it responds, it's already there
  const alive = await pingContent(tabId);
  if (alive) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files:  ['src/content/content.js'],
    });
    await chrome.scripting.insertCSS({
      target: { tabId },
      files:  ['src/content/content.css'],
    });
    // Small wait for script initialisation
    await sleep(80);
  } catch (err) {
    console.warn('[FormPilot BG] Could not inject content script:', err.message);
  }
}

async function pingContent(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { action: 'PING' });
    return response?.alive === true;
  } catch (_) {
    return false;
  }
}

// ─── Badge helpers ────────────────────────────────────────────────────────────

function setBadgeCount(tabId, count) {
  const text = count > 0 ? String(count) : '';
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#3b82f6' });
  chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
}

async function updateBadgeForTab(tabId) {
  if (!tabId) return;
  const settings = await getSettings();
  if (!settings.badgeCount) {
    chrome.action.setBadgeText({ tabId, text: '' });
    return;
  }
  // Run a silent scan; badge reflects matched field count
  try {
    const result = await triggerScan(tabId);
    if (result?.result?.matchedCount != null) {
      setBadgeCount(tabId, result.result.matchedCount);
    }
  } catch (_) {
    // Page may not support content scripts (chrome:// etc.)
  }
}

async function updateAllBadges() {
  const tabs = await chrome.tabs.query({ active: true }).catch(() => []);
  for (const tab of tabs) {
    if (tab.id) updateBadgeForTab(tab.id).catch(() => {});
  }
}

// ─── Tab lifecycle ────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  updateBadgeForTab(tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    updateBadgeForTab(tabId).catch(() => {});
  }
});

// ─── License revalidation (server-side truth, never local-only) ───────────────

const REVALIDATE_AFTER_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Re-validates the license token with the platform. The server's answer is
 * the only source of truth for premium status — a stale local flag is never
 * trusted past its revalidation window.
 */
async function ensureValidLicense() {
  const acct = await getAccount();
  if (!acct.signedIn) return { premium: false, reason: 'signed_out' };

  // Token expired by its own claim → drop to free and require re-login
  if (!tokenFresh(acct.expiresAt)) {
    await saveAccount({ ...acct, premium: false, stale: true });
    return { premium: false, reason: 'expired', needsRelogin: true };
  }

  // Recently validated → keep cached state
  if (acct.validatedAt && Date.now() - acct.validatedAt < REVALIDATE_AFTER_MS) {
    return { premium: acct.premium, cached: true };
  }

  const settings = await getSettings();
  const url = (settings.platformUrl || '').replace(/\/$/, '');
  try {
    const res = await fetch(`${url}/api/license/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: acct.token }),
    });
    const data = await res.json().catch(() => ({}));

    if (res.ok && data.valid) {
      await saveAccount({
        token:      data.token,        // refreshed token
        expiresAt:  data.expiresAt,
        email:      data.user.email,
        name:       data.user.name,
        premium:    true,
        validatedAt: Date.now(),
        signedInAt: acct.signedInAt,
      });
      return { premium: true };
    }

    // 401 expired / 403 suspended / 402 no entitlement — all drop to free
    await saveAccount({
      token: null, expiresAt: 0, premium: false,
      email: acct.email, name: acct.name,
      lastReject: data.reason || 'rejected',
    });
    return { premium: false, reason: data.reason || 'rejected', needsRelogin: true };
  } catch (_) {
    // Platform unreachable: keep the existing state until next window —
    // a paying user should not be cut off by a transient outage, but the
    // token's own expiry still bounds grace.
    return { premium: acct.premium, offline: true };
  }
}

// Validate on service worker startup…
ensureValidLicense().catch(() => {});
// …and every 6 hours while the browser keeps the worker alive.
setInterval(() => { ensureValidLicense().catch(() => {}); }, REVALIDATE_AFTER_MS);

// ─── Util ─────────────────────────────────────────────────────────────────────

function sendToContent(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response || { success: false, error: 'No response from content script' });
      }
    });
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
