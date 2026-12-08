/**
 * FormPilot AI — Content Script
 * Injected into every page. Handles form detection, field matching,
 * autofill execution, and in-page overlay UI.
 */

// ─── Constants ────────────────────────────────────────────────────────────────

const FP_ATTR          = 'data-formpilot';
const FP_HIGHLIGHT_CLS = 'fp-highlight';
const FP_BADGE_CLS     = 'fp-field-badge';
const FP_OVERLAY_ID    = 'fp-overlay-panel';
const FP_TOAST_ID      = 'fp-toast';

// ─── State ────────────────────────────────────────────────────────────────────

let _profile  = null;
let _settings = null;
let _mappings = [];   // custom user mappings: [{ id, label, profileKey }]
let _scanResult = null;  // { matched: [], unmatched: [], total: 0 }

// ─── Message listener ─────────────────────────────────────────────────────────

// ─── Message validation ─────────────────────────────────────────────────────
// All cross-component messages must be { action: string, ... } with a known
// action name. Anything else is rejected without touching storage or tabs.

const KNOWN_ACTIONS = new Set([
  'PING','SCAN_FORMS','AUTOFILL','CLEAR_HIGHLIGHTS','SHOW_OVERLAY',
]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Validate: message must be a plain object with a known action string
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    sendResponse({ success: false, error: 'Invalid message shape' });
    return true;
  }
  if (typeof message.action !== 'string' || !KNOWN_ACTIONS.has(message.action)) {
    sendResponse({ success: false, error: `Unknown action: ${String(message.action)}` });
    return true;
  }
  // Profile (when present) must be a flat string→string map
  if (message.profile !== undefined) {
    const ok = message.profile && typeof message.profile === 'object'
      && Object.values(message.profile).every(v => v == null || typeof v === 'string');
    if (!ok) {
      sendResponse({ success: false, error: 'Invalid profile payload' });
      return true;
    }
  }
  // includeIds (when present) must be an array of short strings
  if (message.includeIds !== undefined) {
    const ok = Array.isArray(message.includeIds)
      && message.includeIds.every(id => typeof id === 'string' && id.length < 16);
    if (!ok) {
      sendResponse({ success: false, error: 'Invalid includeIds payload' });
      return true;
    }
  }

  handleMessage(message).then(sendResponse).catch(err => {
    sendResponse({ success: false, error: err.message });
  });
  return true; // async response
});

async function handleMessage(message) {
  switch (message.action) {

    case 'PING':
      return { success: true, alive: true };

    case 'SCAN_FORMS': {
      _profile  = message.profile;
      _settings = message.settings;
      _mappings = message.mappings || [];
      _scanResult = await scanForms(_profile, _settings);
      updateBadgeHighlights(_scanResult.matched, _settings);
      return { success: true, result: serializeScanResult(_scanResult) };
    }

    case 'AUTOFILL': {
      _profile  = message.profile;
      _settings = message.settings;
      _mappings = message.mappings || [];
      _scanResult = await scanForms(_profile, _settings);

      // Feature 4: fill only user-selected fields (identified by id).
      // No include list → fill everything matched.
      let toFill = _scanResult.matched;
      if (Array.isArray(message.includeIds)) {
        const include = new Set(message.includeIds);
        toFill = _scanResult.matched.filter(f => include.has(f.fieldId));
      }

      const filled = await fillFields(toFill, _profile, _settings);
      showToast(`Filled ${filled} field${filled !== 1 ? 's' : ''} successfully`);
      return { success: true, filledCount: filled, result: serializeScanResult(_scanResult) };
    }

    case 'CLEAR_HIGHLIGHTS':
      clearHighlights();
      removeOverlay();
      return { success: true };

    case 'SHOW_OVERLAY':
      _profile  = message.profile;
      _settings = message.settings;
      _mappings = message.mappings || [];
      _scanResult = await scanForms(_profile, _settings);
      showOverlayPanel(_scanResult);
      return { success: true, result: serializeScanResult(_scanResult) };

    default:
      return { success: false, error: `Unknown action: ${message.action}` };
  }
}

// ─── Form scanning ────────────────────────────────────────────────────────────

/**
 * Rule-based pass + optional AI assist.
 * AI assist is only consulted for fields whose rule-based match was
 * uncertain (medium confidence) or absent, and only when the user has
 * enabled AI assist AND granted explicit consent.
 */
async function scanForms(profile, settings) {
  const allInputs = getAllFormInputs();
  const matched   = [];
  const uncertain = [];   // medium-confidence matches (AI may correct)
  const unmatched = [];   // no rule-based match (AI may promote)
  let fieldSeq    = 0;

  for (const el of allInputs) {
    if (settings?.skipHidden && isHidden(el))   continue;
    if (settings?.skipReadOnly && el.readOnly)  continue;
    if (el.disabled)                            continue;
    if (isSkippableType(el))                    continue;

    const fieldId = 'f' + (fieldSeq++);
    const match = matchFieldToProfile(el, profile);
    if (match) {
      match.element = el;
      match.fieldId = fieldId;
      if (match.confidence === 'medium') {
        uncertain.push(match);
      } else {
        matched.push(match);
      }
    } else {
      unmatched.push({ element: el, fieldId });
    }
  }

  // ── AI assist pass (labels only — never personal values) ──
  const aiEligible = settings?.aiAssist === true && settings?.aiConsent === true;
  if (aiEligible && (uncertain.length > 0 || unmatched.length > 0)) {
    const labels = new Set();
    for (const f of [...uncertain, ...unmatched]) {
      const l = getFieldLabel(f.element);
      if (l && l.length > 1) labels.add(l);
    }

    if (labels.size > 0) {
      let ai = null;
      try {
        ai = await sendRuntime({ action: 'AI_CLASSIFY', labels: [...labels] });
      } catch (_) { /* AI unavailable — fall through */ }

      if (ai && ai.success && ai.classifications) {
        const labelOf = (el) => getFieldLabel(el);

        // Correct uncertain matches
        const stillUncertain = [];
        for (const f of uncertain) {
          const aiKey = ai.classifications[labelOf(f.element)];
          if (aiKey && VALID_PROFILE_KEYS.has(aiKey) && profile[aiKey]) {
            matched.push({
              element:    f.element,
              fieldId:    f.fieldId,
              profileKey: aiKey,
              value:      String(profile[aiKey]).trim(),
              confidence: 'high',
              method:     'ai',
            });
          } else {
            // AI had no better idea — keep rule-based guess
            stillUncertain.push(f);
          }
        }
        matched.push(...stillUncertain);

        // Promote unmatched fields
        const stillUnmatched = [];
        for (const f of unmatched) {
          const aiKey = ai.classifications[labelOf(f.element)];
          if (aiKey && VALID_PROFILE_KEYS.has(aiKey) && profile[aiKey] && String(profile[aiKey]).trim()) {
            matched.push({
              element:    f.element,
              fieldId:    f.fieldId,
              profileKey: aiKey,
              value:      String(profile[aiKey]).trim(),
              confidence: 'medium',
              method:     'ai',
            });
          } else {
            stillUnmatched.push(f);
          }
        }
        unmatched.length = 0;
        unmatched.push(...stillUnmatched);
      } else {
        matched.push(...uncertain);
      }
    } else {
      matched.push(...uncertain);
    }
  } else {
    matched.push(...uncertain);
  }

  return { matched, unmatched, total: allInputs.length };
}

/** Promise wrapper for chrome.runtime.sendMessage (content → background) */
function sendRuntime(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

function getAllFormInputs() {
  const selector = [
    'input:not([type="submit"]):not([type="reset"]):not([type="button"])'
      + ':not([type="image"]):not([type="file"]):not([type="hidden"])'
      + ':not([type="color"]):not([type="range"]):not([type="search"])'
      + ':not([type="password"])',
    'textarea',
    'select',
  ].join(', ');

  return Array.from(document.querySelectorAll(selector))
    .filter(el => !isSensitiveField(el));
}

/**
 * SECURITY: never touch password, OTP, verification-code,
 * payment card, or banking credential fields — regardless of
 * how well their labels might match the profile.
 */
const SENSITIVE_PATTERNS = [
  /password/i, /passwd/i, /pass\b/i,
  /otp/i, /one[-\s]?time/i, /sms[-\s]?code/i, /verification[-\s]?code/i,
  /pin\b/i, /pin[-\s]?code/i,
  /card[-\s]?number/i, /cardnumber/i, /cc[-\s]?(num|number)/i, /ccnum/i,
  /cvv/i, /cvc/i, /csc/i, /security[-\s]?code/i, /card[-\s]?code/i,
  /expiry/i, /exp[-\s]?(date|month|year)/i,
  /iban/i, /swift/i, /bic\b/i, /routing[-\s]?number/i,
  /account[-\s]?number/i, /bank[-\s]?account/i,
  /secret/i, /token/i, /2fa/i, /mfa/i,
  /new[-\s]?password/i, /confirm[-\s]?password/i, /retype[-\s]?password/i,
];

function isSensitiveField(el) {
  // Explicit autocomplete tokens Chrome reserves for sensitive input
  const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
  const sensitiveAuto = [
    'current-password','new-password','one-time-code','cc-number','cc-csc',
    'cc-exp','cc-exp-month','cc-exp-year','transaction-amount',
  ];
  if (sensitiveAuto.includes(ac)) return true;

  // Heuristics across name / id / placeholder / aria-label
  const haystack = [
    el.getAttribute('name')        || '',
    el.getAttribute('id')          || '',
    el.getAttribute('placeholder') || '',
    el.getAttribute('aria-label')  || '',
    el.getAttribute('title')       || '',
  ].join(' ');

  return SENSITIVE_PATTERNS.some(re => re.test(haystack));
}

function isSkippableType(el) {
  const t = (el.getAttribute('type') || '').toLowerCase();
  return ['submit','reset','button','image','file','hidden','color','range','search','password'].includes(t);
}

function isHidden(el) {
  if (el.type === 'hidden') return true;
  const rect  = el.getBoundingClientRect();
  const style = window.getComputedStyle(el);
  return (
    style.display      === 'none' ||
    style.visibility   === 'hidden' ||
    parseFloat(style.opacity) === 0 ||
    (rect.width === 0 && rect.height === 0)
  );
}

// ─── Field matching (inline — avoids ES module import issues in MV3 CS) ───────

const FIELD_SIGNALS = {
  firstName:    ['first name','firstname','first_name','fname','given name','forename','your name'],
  lastName:     ['last name','lastname','last_name','lname','surname','family name','family_name'],
  fullName:     [
    'full name','fullname','full_name','your full name','legal name',
    'applicant name','applicant full name','candidate name','name of applicant',
    'name of candidate','name as per passport',
  ],
  email:        [
    'email','e-mail','email address','mail','your email',
    'contact email','contact email address','email id','contact e-mail',
    'correspondence email','primary email','best email to reach you',
  ],
  emailAlt:     ['alternate email','secondary email','alt email','backup email','other email'],
  phone:        [
    'phone','telephone','tel','mobile','cell','contact number','phone number','mobile number',
    'contact phone','primary phone','best number to reach you','number to reach you','mobile phone',
  ],
  phoneAlt:     ['alternate phone','secondary phone','other phone','home phone','work phone'],
  dateOfBirth:  ['date of birth','dob','birth date','birthdate','birthday','born on'],
  gender:       ['gender','sex'],
  nationality:  ['nationality','citizenship'],
  address1:     [
    'address','street address','address line 1','addr1','address1','street','line 1','house number',
    'residential address','permanent address','current address','present address',
    'home street address','where do you live',
  ],
  address2:     ['address line 2','addr2','address2','apt','suite','unit','apartment','floor','line 2'],
  city:         ['city','town','municipality','locality','suburb'],
  state:        ['state','province','region','county'],
  zip:          ['zip','postal code','postcode','zip code','post code','zipcode','pin code'],
  country:      ['country','country of residence'],
  mailingAddress1: ['mailing address 1','mailing street','mailing addr'],
  mailingCity:     ['mailing city'],
  mailingState:    ['mailing state','mailing province'],
  mailingZip:      ['mailing zip','mailing postal'],
  mailingCountry:  ['mailing country'],
  jobTitle:     [
    'job title','title','position','role','current role','current position','designation','occupation',
    'current designation','present position','current job title',
  ],
  company:      [
    'company','employer','organization','organisation','company name','business name','firm',
    'current organization','current organisation','present company','current employer',
    'name of current employer','organization name',
  ],
  department:   ['department','dept','team','division'],
  industry:     ['industry','sector','field'],
  yearsExperience: [
    'years of experience','experience','years experience','yoe','work experience',
    'professional experience','prior experience','relevant experience','employment history',
    'total experience','how many years of experience',
  ],
  linkedIn:     ['linkedin','linkedin url','linkedin profile'],
  portfolio:    ['portfolio','portfolio url','portfolio link'],
  website:      ['website','personal website','personal url','web site','homepage','your website'],
  university:   [
    'university','college','school','institution','alma mater',
    'education','highest education','educational qualification','name of institution',
  ],
  degree:       ['degree','qualification','education level','highest degree','academic degree'],
  fieldOfStudy: ['field of study','major','minor','discipline','specialization','area of study'],
  graduationYear: ['graduation year','year of graduation','grad year','graduating year'],
  gpa:          ['gpa','grade point average','cgpa'],
  username:     ['username','user name','login','handle','screen name','display name'],
  twitter:      ['twitter','twitter handle','twitter url'],
  github:       ['github','github url','github profile'],
  bio:          ['bio','biography','about you','about me','tell us about yourself','short bio','personal statement','summary'],
  coverLetter:  ['cover letter','covering letter','letter of interest','motivation letter'],
  skills:       ['skills','key skills','technical skills','competencies','expertise','core skills'],
  languages:    ['languages','language skills','languages spoken'],
  references:   ['references','reference','referees'],
};

/** Canonical profile keys the AI classifier may return (validation allowlist) */
const VALID_PROFILE_KEYS = new Set(Object.keys(FIELD_SIGNALS));

const AUTOCOMPLETE_MAP = {
  'given-name': 'firstName', 'family-name': 'lastName', 'name': 'fullName',
  'email': 'email', 'tel': 'phone', 'tel-national': 'phone',
  'street-address': 'address1', 'address-line1': 'address1', 'address-line2': 'address2',
  'address-level1': 'state', 'address-level2': 'city', 'postal-code': 'zip',
  'country': 'country', 'country-name': 'country', 'organization': 'company',
  'organization-title': 'jobTitle', 'bday': 'dateOfBirth', 'sex': 'gender',
  'url': 'website', 'username': 'username', 'nickname': 'username',
};

const TYPE_HINTS = { email: 'email', tel: 'phone', url: 'website' };

function getSignals(el) {
  const parts = [];
  const id = el.id;
  if (id) {
    try {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl) parts.push(lbl.innerText || lbl.textContent || '');
    } catch (_) {}
  }
  const parentLbl = el.closest('label');
  if (parentLbl) parts.push(parentLbl.innerText || parentLbl.textContent || '');
  if (el.parentElement) {
    const sibLbl = el.parentElement.querySelector('label');
    if (sibLbl) parts.push(sibLbl.innerText || sibLbl.textContent || '');
    const prev = el.parentElement.previousElementSibling;
    if (prev) parts.push(prev.innerText || prev.textContent || '');
  }
  parts.push(
    el.getAttribute('name')        || '',
    el.getAttribute('id')          || '',
    el.getAttribute('placeholder') || '',
    el.getAttribute('aria-label')  || '',
    el.getAttribute('title')       || '',
    el.getAttribute('data-label')  || '',
  );
  return parts.map(s => s.toLowerCase().trim()).filter(Boolean);
}

function matchFieldToProfile(el, profile) {
  if (!profile) return null;

  // 0. Custom user mappings (Feature 5) — highest priority by design:
  // the user explicitly taught FormPilot what this label means.
  if (_mappings && _mappings.length > 0) {
    const fieldLabel = (getFieldLabel(el) || '').toLowerCase().trim();
    if (fieldLabel) {
      for (const m of _mappings) {
        const mapLabel = (m.label || '').toLowerCase().trim();
        if (
          mapLabel &&
          (fieldLabel === mapLabel || fieldLabel.includes(mapLabel) || mapLabel.includes(fieldLabel)) &&
          profile[m.profileKey] && String(profile[m.profileKey]).trim()
        ) {
          return {
            profileKey: m.profileKey,
            value:      String(profile[m.profileKey]).trim(),
            confidence: 'high',
            method:     'custom',
          };
        }
      }
    }
  }

  // Autocomplete
  const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
  if (ac && AUTOCOMPLETE_MAP[ac]) {
    const key = AUTOCOMPLETE_MAP[ac];
    const val = profile[key];
    if (val && String(val).trim()) {
      return { profileKey: key, value: String(val).trim(), confidence: 'high', method: 'autocomplete' };
    }
  }

  // Type hint
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (TYPE_HINTS[type]) {
    const key = TYPE_HINTS[type];
    const val = profile[key];
    if (val && String(val).trim()) {
      return { profileKey: key, value: String(val).trim(), confidence: 'high', method: 'type' };
    }
  }

  // Signal matching
  const signals = getSignals(el);
  if (!signals.length) return null;

  let bestKey = null, bestScore = 0;
  for (const [profileKey, keywords] of Object.entries(FIELD_SIGNALS)) {
    let score = 0;
    for (const signal of signals) {
      for (const kw of keywords) {
        if (signal === kw)                                 score += 10;
        else if (signal.includes(kw) || kw.includes(signal)) score += 5;
      }
    }
    if (score > bestScore) { bestScore = score; bestKey = profileKey; }
  }

  if (bestScore >= 5 && bestKey) {
    const val = profile[bestKey];
    if (val && String(val).trim()) {
      return {
        profileKey: bestKey,
        value:      String(val).trim(),
        confidence: bestScore >= 10 ? 'high' : 'medium',
        method:     'signal',
      };
    }
  }

  return null;
}

// ─── Filling ──────────────────────────────────────────────────────────────────

async function fillFields(matchedFields, profile, settings) {
  let count = 0;
  const delay = settings?.animateFill ? 60 : 0;

  for (const { element, value, profileKey } of matchedFields) {
    if (!value) continue;

    try {
      await setFieldValue(element, value, settings?.animateFill);
      markFilled(element, profileKey);
      count++;
      if (delay) await sleep(delay);
    } catch (err) {
      console.warn('[FormPilot] Failed to fill field:', element, err);
    }
  }

  return count;
}

async function setFieldValue(el, value, animate) {
  const tag  = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') || 'text').toLowerCase();

  el.focus();

  if (tag === 'select') {
    setSelectValue(el, value);
  } else if (type === 'checkbox') {
    el.checked = (value.toLowerCase() === 'true' || value === '1');
  } else if (type === 'radio') {
    // find radio in group matching value
    const radios = document.querySelectorAll(`input[type="radio"][name="${el.name}"]`);
    for (const r of radios) {
      if (r.value.toLowerCase() === value.toLowerCase()) {
        r.checked = true;
        triggerEvents(r);
        break;
      }
    }
    return;
  } else {
    // text / email / tel / textarea / url / number / date
    if (animate) {
      await typeWithAnimation(el, value);
    } else {
      nativeSet(el, value);
    }
  }

  triggerEvents(el);
}

function setSelectValue(el, value) {
  const lower = value.toLowerCase();
  for (const opt of el.options) {
    if (
      opt.value.toLowerCase()       === lower ||
      opt.text.toLowerCase()        === lower ||
      opt.text.toLowerCase().includes(lower)
    ) {
      el.value = opt.value;
      return;
    }
  }
}

async function typeWithAnimation(el, value) {
  nativeSet(el, '');
  triggerEvents(el);
  let current = '';
  for (const char of value) {
    current += char;
    nativeSet(el, current);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await sleep(18);
  }
}

function nativeSet(el, value) {
  // Use the native prototype setter so React / Vue / Angular synthetic event
  // systems detect the change correctly.
  try {
    const proto = el.tagName.toLowerCase() === 'textarea'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
      return;
    }
  } catch (_) {}
  // Fallback for edge cases (custom elements, etc.)
  el.value = value;
}

function triggerEvents(el) {
  ['input', 'change', 'blur', 'keyup'].forEach(type => {
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Highlight / badges ───────────────────────────────────────────────────────

function markFilled(el, profileKey) {
  el.setAttribute(FP_ATTR, profileKey);
  el.classList.add(FP_HIGHLIGHT_CLS, 'fp-filled');
}

function updateBadgeHighlights(matchedFields, settings) {
  if (!settings?.highlightFields) return;
  for (const { element, profileKey } of matchedFields) {
    element.setAttribute(FP_ATTR, profileKey);
    element.classList.add(FP_HIGHLIGHT_CLS);
  }
}

function clearHighlights() {
  document.querySelectorAll(`[${FP_ATTR}]`).forEach(el => {
    el.removeAttribute(FP_ATTR);
    el.classList.remove(FP_HIGHLIGHT_CLS, 'fp-filled');
  });
  document.querySelectorAll(`.${FP_BADGE_CLS}`).forEach(b => b.remove());
}

// ─── Overlay panel ────────────────────────────────────────────────────────────

function showOverlayPanel(scanResult) {
  removeOverlay();

  const panel = document.createElement('div');
  panel.id = FP_OVERLAY_ID;

  const { matched, unmatched } = scanResult;

  panel.innerHTML = `
    <div class="fp-overlay-header">
      <div class="fp-overlay-logo">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
          <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"
                stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>FormPilot AI</span>
      </div>
      <button class="fp-overlay-close" id="fp-close-btn">✕</button>
    </div>
    <div class="fp-overlay-body">
      <div class="fp-stat-row">
        <div class="fp-stat fp-stat-matched">
          <span class="fp-stat-num">${matched.length}</span>
          <span class="fp-stat-label">Ready to fill</span>
        </div>
        <div class="fp-stat fp-stat-unmatched">
          <span class="fp-stat-num">${unmatched.length}</span>
          <span class="fp-stat-label">Unmatched</span>
        </div>
      </div>
      ${matched.length > 0 ? `
        <div class="fp-section-title">Matched Fields</div>
        <ul class="fp-field-list">
          ${matched.map(f => `
            <li class="fp-field-item fp-field-match">
              <span class="fp-dot fp-dot-green"></span>
              <span class="fp-field-key">${formatKey(f.profileKey)}</span>
              <span class="fp-field-val">${truncate(f.value, 28)}</span>
            </li>
          `).join('')}
        </ul>
      ` : ''}
      ${unmatched.length > 0 ? `
        <div class="fp-section-title" style="margin-top:10px">Unmatched Fields</div>
        <ul class="fp-field-list">
          ${unmatched.slice(0,8).map(f => `
            <li class="fp-field-item fp-field-no-match">
              <span class="fp-dot fp-dot-grey"></span>
              <span class="fp-field-key">${getFieldLabel(f.element)}</span>
            </li>
          `).join('')}
        </ul>
      ` : ''}
      ${matched.length === 0 && unmatched.length === 0 ? `
        <p class="fp-empty">No form fields detected on this page.</p>
      ` : ''}
    </div>
    <div class="fp-overlay-footer">
      <button class="fp-btn-fill" id="fp-fill-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style="margin-right:6px">
          <path d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"
                stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        Fill ${matched.length} Fields
      </button>
    </div>
  `;

  document.body.appendChild(panel);

  document.getElementById('fp-close-btn').addEventListener('click', removeOverlay);
  document.getElementById('fp-fill-btn').addEventListener('click', async () => {
    const filled = await fillFields(scanResult.matched, _profile, _settings);
    showToast(`Filled ${filled} fields`);
    removeOverlay();
  });

  // drag
  makeDraggable(panel);
}

function removeOverlay() {
  const p = document.getElementById(FP_OVERLAY_ID);
  if (p) p.remove();
}

function makeDraggable(el) {
  const header = el.querySelector('.fp-overlay-header');
  if (!header) return;
  let ox = 0, oy = 0, mx = 0, my = 0;
  header.style.cursor = 'move';
  header.addEventListener('mousedown', e => {
    e.preventDefault();
    ox = el.offsetLeft - e.clientX;
    oy = el.offsetTop  - e.clientY;
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
  });
  function onMove(e) {
    el.style.left = Math.max(0, e.clientX + ox) + 'px';
    el.style.top  = Math.max(0, e.clientY + oy) + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup',   onUp);
  }
}

// ─── Toast ────────────────────────────────────────────────────────────────────

function showToast(message) {
  const existing = document.getElementById(FP_TOAST_ID);
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id    = FP_TOAST_ID;
  toast.innerHTML = `
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" style="flex-shrink:0">
      <path d="M20 6L9 17l-5-5" stroke="#22c55e" stroke-width="2.5"
            stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span>${message}</span>
  `;
  document.body.appendChild(toast);
  setTimeout(() => { toast.classList.add('fp-toast-hide'); }, 2800);
  setTimeout(() => { toast.remove(); }, 3200);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function serializeScanResult(result) {
  return {
    matchedCount:   result.matched.length,
    unmatchedCount: result.unmatched.length,
    total:          result.total,
    matched: result.matched.map(f => ({
      fieldId:     f.fieldId,
      profileKey:  f.profileKey,
      value:       f.value,
      confidence:  f.confidence,
      method:      f.method,
      label:       getFieldLabel(f.element),
    })),
    unmatched: result.unmatched.map(f => ({
      fieldId: f.fieldId,
      label:   getFieldLabel(f.element),
    })),
  };
}

function getFieldLabel(el) {
  const id  = el.id;
  if (id) {
    try {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl) return lbl.innerText.trim();
    } catch (_) {}
  }
  return (
    el.getAttribute('placeholder') ||
    el.getAttribute('aria-label')  ||
    el.getAttribute('name')        ||
    el.getAttribute('id')          ||
    el.tagName.toLowerCase()
  );
}

function formatKey(key) {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

function truncate(str, len) {
  return str && str.length > len ? str.slice(0, len) + '…' : (str || '');
}
