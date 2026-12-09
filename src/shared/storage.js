/**
 * FormPilot AI — Storage Service v2
 * Multi-profile + custom-mapping aware data layer over chrome.storage.local.
 *
 * Schema:
 *   fp_profiles        → { [id]: { id, name, type, icon, createdAt, data: {...} } }
 *   fp_active_profile  → <id>
 *   fp_custom_mappings → [ { id, label, profileKey, createdAt } ]
 *   fp_settings        → { ... }
 *   fp_fill_history    → [ ... ]
 *   fp_onboarded       → bool
 *   fp_profile (legacy)→ flat profile (migrated on first run)
 */

export const STORAGE_KEYS = {
  PROFILES:       'fp_profiles',
  ACTIVE_PROFILE:  'fp_active_profile',
  MAPPINGS:        'fp_custom_mappings',
  LEGACY_PROFILE:  'fp_profile',
  SETTINGS:        'fp_settings',
  FILL_HISTORY:    'fp_fill_history',
  ONBOARDED:       'fp_onboarded',
  ACCOUNT:         'fp_account',   // { token, expiresAt, email, name, premium }
};

/** Profile types */
export const PROFILE_TYPES = {
  personal:     { label: 'Personal Profile',     icon: '👤' },
  professional: { label: 'Professional Profile', icon: '💼' },
  student:      { label: 'Student Profile',      icon: '🎓' },
  custom:       { label: 'Custom Profile',       icon: '✨' },
};

/** Default user profile structure (per-profile data) */
export const DEFAULT_PROFILE = {
  // Personal
  firstName:    '',
  lastName:     '',
  fullName:     '',
  email:        '',
  emailAlt:     '',
  phone:        '',
  phoneAlt:     '',
  dateOfBirth:  '',
  gender:       '',
  nationality:  '',

  // Address — primary
  address1:     '',
  address2:     '',
  city:         '',
  state:        '',
  zip:          '',
  country:      '',

  // Address — mailing (optional)
  mailingAddress1: '',
  mailingCity:     '',
  mailingState:    '',
  mailingZip:      '',
  mailingCountry:  '',

  // Professional
  jobTitle:        '',
  company:         '',
  department:      '',
  industry:        '',
  yearsExperience: '',
  linkedIn:        '',
  portfolio:       '',
  website:         '',

  // Education
  university:      '',
  degree:          '',
  fieldOfStudy:    '',
  graduationYear:  '',
  gpa:             '',

  // Online presence
  username:        '',
  twitter:         '',
  github:          '',

  // Additional / custom
  bio:             '',
  coverLetter:     '',
  skills:          '',
  languages:       '',
  references:      '',

  // Resume file reference (metadata only)
  resumeFileName:  '',
  resumeFileType:  '',
  resumeFileSize:  '',
  resumeUploaded:  '',
};

/** Default settings */
export const DEFAULT_SETTINGS = {
  autofillEnabled:     true,
  highlightFields:     true,
  showConfirmDialog:   true,
  skipReadOnly:        true,
  skipHidden:          true,
  animateFill:         true,
  badgeCount:          true,
  theme:               'dark',

  // Extension licensing (SaaS platform URL)
  platformUrl:         'http://localhost:8788',

  // AI Field Intelligence
  aiAssist:            false,
  aiConsent:           false,
  aiEndpoint:          '',
  aiModel:             '',
  aiMinConfidence:     'medium',
};

// ─── Low-level helpers ────────────────────────────────────────────────────────

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
      else resolve(result);
    });
  });
}

function storageSet(data) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(data, () => {
      if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
      else resolve();
    });
  });
}

function uid() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ─── Multi-profile management (Feature 6) ────────────────────────────────────

/**
 * Ensures at least one profile exists. On first run after this update,
 * migrates the legacy flat profile into a "Personal Profile".
 */
export async function ensureProfiles() {
  const result = await storageGet([STORAGE_KEYS.PROFILES, STORAGE_KEYS.ACTIVE_PROFILE, STORAGE_KEYS.LEGACY_PROFILE]);
  let profiles      = result[STORAGE_KEYS.PROFILES] || {};
  let activeId      = result[STORAGE_KEYS.ACTIVE_PROFILE] || null;
  const legacy      = result[STORAGE_KEYS.LEGACY_PROFILE] || null;

  if (profiles && Object.keys(profiles).length > 0) {
    if (!activeId || !profiles[activeId]) {
      activeId = Object.keys(profiles)[0];
      await storageSet({ [STORAGE_KEYS.ACTIVE_PROFILE]: activeId });
    }
    return { profiles, activeId };
  }

  // First run (or upgrade): create initial profile(s)
  const hasLegacyData = legacy && Object.values(legacy).some(v => typeof v === 'string' && v.trim() !== '');

  const personal = {
    id:        uid(),
    name:       'Personal Profile',
    type:      'personal',
    icon:      '👤',
    createdAt:  Date.now(),
    data:       hasLegacyData ? legacy : {},
  };
  profiles = { [personal.id]: personal };
  activeId = personal.id;

  await storageSet({
    [STORAGE_KEYS.PROFILES]:       profiles,
    [STORAGE_KEYS.ACTIVE_PROFILE]: activeId,
  });
  return { profiles, activeId };
}

export async function listProfiles() {
  const { profiles, activeId } = await ensureProfiles();
  const list = Object.values(profiles).sort((a, b) => a.createdAt - b.createdAt);
  return { profiles: list, activeId };
}

export async function getActiveProfileMeta() {
  const { profiles, activeId } = await ensureProfiles();
  return profiles[activeId] || null;
}

/** Returns the active profile's merged data. */
export async function getProfile() {
  const meta = await getActiveProfileMeta();
  return Object.assign({}, DEFAULT_PROFILE, (meta && meta.data) || {});
}

/** Merge-patches the ACTIVE profile's data. */
export async function saveProfile(profileData) {
  const { profiles, activeId } = await ensureProfiles();
  const current = profiles[activeId];
  const merged  = Object.assign({}, current.data, profileData);
  current.data   = merged;
  await storageSet({ [STORAGE_KEYS.PROFILES]: profiles });
  return merged;
}

export async function createProfile(name, type = 'custom', seedData = {}) {
  const { profiles } = await ensureProfiles();
  const meta = PROFILE_TYPES[type] || PROFILE_TYPES.custom;
  const profile = {
    id:        uid(),
    name:      name || meta.label,
    type,
    icon:      meta.icon,
    createdAt: Date.now(),
    data:       seedData,
  };
  profiles[profile.id] = profile;
  await storageSet({ [STORAGE_KEYS.PROFILES]: profiles });
  return profile;
}

export async function duplicateProfile(sourceId, newName) {
  const { profiles } = await ensureProfiles();
  const src = profiles[sourceId];
  if (!src) throw new Error('Profile not found.');
  return await createProfile(
    newName || `${src.name} (copy)`,
    src.type,
    Object.assign({}, src.data)
  );
}

export async function renameProfile(id, newName) {
  const { profiles } = await ensureProfiles();
  if (!profiles[id]) throw new Error('Profile not found.');
  profiles[id].name = newName;
  await storageSet({ [STORAGE_KEYS.PROFILES]: profiles });
  return profiles[id];
}

export async function deleteProfile(id) {
  const { profiles, activeId } = await ensureProfiles();
  if (!profiles[id]) return { success: false, error: 'Profile not found.' };
  const ids = Object.keys(profiles);
  if (ids.length <= 1) {
    return { success: false, error: 'You must keep at least one profile.' };
  }
  delete profiles[id];
  const patch = { [STORAGE_KEYS.PROFILES]: profiles };
  if (activeId === id) {
    const nextId = Object.keys(profiles)[0];
    patch[STORAGE_KEYS.ACTIVE_PROFILE] = nextId;
  }
  await storageSet(patch);
  return { success: true };
}

export async function setActiveProfile(id) {
  const { profiles } = await ensureProfiles();
  if (!profiles[id]) return { success: false, error: 'Profile not found.' };
  await storageSet({ [STORAGE_KEYS.ACTIVE_PROFILE]: id });
  return { success: true };
}

/** Replace an entire profile's data (import). */
export async function replaceProfileData(id, data) {
  const { profiles } = await ensureProfiles();
  if (!profiles[id]) throw new Error('Profile not found.');
  const allowed = new Set(Object.keys(DEFAULT_PROFILE));
  const cleaned = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (allowed.has(k) && typeof v === 'string') cleaned[k] = v;
  }
  profiles[id].data = cleaned;
  await storageSet({ [STORAGE_KEYS.PROFILES]: profiles });
  return cleaned;
}

// ─── Custom field mappings (Feature 5) �───────────────────────────────────────

/**
 * Mappings: [{ id, label, profileKey, createdAt }]
 * `label` is the website field's visible label (lowercased at match time).
 */
export async function getMappings() {
  const result = await storageGet(STORAGE_KEYS.MAPPINGS);
  return result[STORAGE_KEYS.MAPPINGS] || [];
}

export async function saveMapping(label, profileKey, mappingId = null) {
  const mappings = await getMappings();
  const clean = String(label || '').trim();
  if (!clean) throw new Error('Label cannot be empty.');
  if (!Object.keys(DEFAULT_PROFILE).includes(profileKey)) {
    throw new Error(`Unknown profile key: ${profileKey}`);
  }

  if (mappingId) {
    const m = mappings.find(x => x.id === mappingId);
    if (!m) throw new Error('Mapping not found.');
    m.label      = clean;
    m.profileKey = profileKey;
  } else {
    // Update existing mapping for the same label instead of duplicating
    const existing = mappings.find(x => x.label.toLowerCase() === clean.toLowerCase());
    if (existing) {
      existing.profileKey = profileKey;
    } else {
      mappings.push({ id: 'm_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36), label: clean, profileKey, createdAt: Date.now() });
    }
  }
  await storageSet({ [STORAGE_KEYS.MAPPINGS]: mappings });
  return mappings;
}

export async function deleteMapping(mappingId) {
  const mappings = await getMappings();
  const next = mappings.filter(m => m.id !== mappingId);
  await storageSet({ [STORAGE_KEYS.MAPPINGS]: next });
  return next;
}

// ─── Settings ────────────────────────────────────────────────────────────────

export async function getSettings() {
  const result = await storageGet(STORAGE_KEYS.SETTINGS);
  return Object.assign({}, DEFAULT_SETTINGS, result[STORAGE_KEYS.SETTINGS] || {});
}

export async function saveSettings(settingsData) {
  const existing = await getSettings();
  const merged   = Object.assign({}, existing, settingsData);
  await storageSet({ [STORAGE_KEYS.SETTINGS]: merged });
  return merged;
}

// ─── Fill history ────────────────────────────────────────────────────────────

export async function getFillHistory() {
  const result = await storageGet(STORAGE_KEYS.FILL_HISTORY);
  return result[STORAGE_KEYS.FILL_HISTORY] || [];
}

export async function appendFillHistory(entry) {
  const history = await getFillHistory();
  history.unshift({ ...entry, timestamp: Date.now() });
  const trimmed = history.slice(0, 100);
  await storageSet({ [STORAGE_KEYS.FILL_HISTORY]: trimmed });
}

export async function clearFillHistory() {
  await storageSet({ [STORAGE_KEYS.FILL_HISTORY]: [] });
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

export async function isOnboarded() {
  const result = await storageGet(STORAGE_KEYS.ONBOARDED);
  return !!result[STORAGE_KEYS.ONBOARDED];
}

export async function setOnboarded(value = true) {
  await storageSet({ [STORAGE_KEYS.ONBOARDED]: value });
}

// ─── Import / Export (active profile) ─────────────────────────────────────────

export async function exportProfile() {
  const [meta, profile] = await Promise.all([getActiveProfileMeta(), getProfile()]);
  return JSON.stringify({
    app:        'FormPilot AI',
    version:    2,
    exportedAt: new Date().toISOString(),
    profile: {
      name: meta?.name,
      type: meta?.type,
      data: profile,
    },
  }, null, 2);
}

export async function importProfile(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (_) {
    throw new Error('Not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.profile) {
    throw new Error('Not a FormPilot AI profile file (missing "profile" key).');
  }
  // v2 files nest data under .profile.data; v1 files were flat
  const incoming = parsed.profile.data || parsed.profile;
  const { activeId } = await ensureProfiles();
  return await replaceProfileData(activeId, incoming);
}

// ─── Account / license (SaaS integration) ─────────────────────────────────────

/**
 * Returns the extension's account state:
 *   { signedIn, premium, email, name, expiresAt, token }
 */
export async function getAccount() {
  const result = await storageGet(STORAGE_KEYS.ACCOUNT);
  const acct = result[STORAGE_KEYS.ACCOUNT];
  if (!acct || !acct.token) {
    return { signedIn: false, premium: false };
  }
  return {
    signedIn:   true,
    premium:    !!acct.premium,
    email:      acct.email || '',
    name:       acct.name || '',
    expiresAt:  acct.expiresAt || 0,
    token:      acct.token,
  };
}

export async function saveAccount(data) {
  await storageSet({ [STORAGE_KEYS.ACCOUNT]: data });
}

export async function clearAccount() {
  await storageSet({ [STORAGE_KEYS.ACCOUNT]: null });
}

/** Is a stored token still time-valid (not expired by its own expiry)? */
export function tokenFresh(expiresAt) {
  return !!expiresAt && Date.now() < expiresAt * 1000;
}

// ─── Profile completeness ─────────────────────────────────────────────────────

export function getProfileCompleteness(profile) {
  const coreFields = [
    'firstName','lastName','email','phone',
    'address1','city','state','zip','country',
    'jobTitle','company',
  ];
  const filled = coreFields.filter(k => profile[k] && profile[k].trim() !== '');
  return Math.round((filled.length / coreFields.length) * 100);
}
