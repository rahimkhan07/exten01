/**
 * FormPilot AI — Field Matcher
 * Maps DOM form fields to profile keys using label text, name, id,
 * placeholder, autocomplete, aria-label, and type heuristics.
 */

/**
 * Master mapping: profile key → array of signal strings to match against.
 * Signals are lowercased and matched as substrings.
 */
export const FIELD_SIGNALS = {
  // ── Personal ──────────────────────────────────────────────────────────────
  firstName: [
    'first name','firstname','first_name','fname','given name',
    'given_name','forename','your name','prénom',
  ],
  lastName: [
    'last name','lastname','last_name','lname','surname','family name',
    'family_name','nom',
  ],
  fullName: [
    'full name','fullname','full_name','your full name','name',
    'complete name','legal name',
    // job-application synonyms
    'applicant name','applicant full name','candidate name','name of applicant',
    'name of candidate','your name (as per id)','name as per passport',
  ],
  email: [
    'email','e-mail','email address','mail','your email',
    'electronic mail','courriel',
    // application synonyms
    'contact email','contact email address','email id','contact e-mail',
    'correspondence email','primary email','best email to reach you',
  ],
  emailAlt: [
    'alternate email','secondary email','alt email','backup email',
    'other email',
  ],
  phone: [
    'phone','telephone','tel','mobile','cell','contact number',
    'phone number','mobile number','your phone','téléphone',
    'best number to reach you','number to reach you','contact phone',
  ],
  phoneAlt: [
    'alternate phone','secondary phone','other phone','home phone',
    'work phone','alt phone',
  ],
  dateOfBirth: [
    'date of birth','dob','birth date','birthdate','birthday',
    'born on','date_of_birth','birth_date',
  ],
  gender: [
    'gender','sex','your gender',
  ],
  nationality: [
    'nationality','citizenship','national origin',
  ],

  // ── Address — primary ─────────────────────────────────────────────────────
  address1: [
    'address','street address','address line 1','addr1','address1',
    'street','mailing address','home address','address_line_1',
    'street_address','house number','line 1',
    // application synonyms
    'residential address','permanent address','current address',
    'present address','where do you live','home street address',
  ],
  address2: [
    'address line 2','addr2','address2','apt','suite','unit',
    'apartment','floor','address_line_2','line 2',
  ],
  city: [
    'city','town','municipality','locality','suburb','city name',
    'your city','ville',
  ],
  state: [
    'state','province','region','county','territory',
    'state/province','province/state',
  ],
  zip: [
    'zip','postal code','postcode','zip code','post code',
    'zipcode','pin code','zip/postal','postal','code postal',
  ],
  country: [
    'country','country of residence',
  ],

  // ── Address — mailing ─────────────────────────────────────────────────────
  mailingAddress1: [
    'mailing address 1','mailing street','mailing addr',
    'mailing address line 1',
  ],
  mailingCity: [
    'mailing city',
  ],
  mailingState: [
    'mailing state','mailing province',
  ],
  mailingZip: [
    'mailing zip','mailing postal',
  ],
  mailingCountry: [
    'mailing country',
  ],

  // ── Professional ──────────────────────────────────────────────────────────
  jobTitle: [
    'job title','title','position','role','current role','current position',
    'designation','your title','job_title','occupation','your position',
    'current designation','present position','current job title',
  ],
  company: [
    'company','employer','organization','organisation','company name',
    'employer name','business name','current company','firm','business',
    // application synonyms
    'current organization','current organisation','present company',
    'current employer','name of current employer','working at',
    'organization name','company you work for',
  ],
  department: [
    'department','dept','team','division','business unit',
  ],
  industry: [
    'industry','sector','field','industry type',
  ],
  yearsExperience: [
    'years of experience','experience','years experience','yoe',
    'work experience','total experience','years_experience',
    // application synonyms
    'professional experience','prior experience','relevant experience',
    'employment history','how many years of experience',
  ],
  linkedIn: [
    'linkedin','linkedin url','linkedin profile','linkedin.com',
  ],
  portfolio: [
    'portfolio','portfolio url','portfolio link','work portfolio',
  ],
  website: [
    'website','personal website','personal url','web site','homepage',
    'your website','site','url','personal site',
  ],

  // ── Education ─────────────────────────────────────────────────────────────
  university: [
    'university','college','school','institution','educational institution',
    'alma mater','school name','university name',
    // application synonyms
    'education','highest education','educational qualification',
    'name of institution','where did you study',
  ],
  degree: [
    'degree','qualification','education level','highest degree',
    'academic degree','degree type',
  ],
  fieldOfStudy: [
    'field of study','major','minor','discipline','specialization',
    'area of study','subject','course',
  ],
  graduationYear: [
    'graduation year','year of graduation','grad year','graduating year',
    'graduation date','expected graduation',
  ],
  gpa: [
    'gpa','grade point average','cgpa','grades',
  ],

  // ── Online presence ───────────────────────────────────────────────────────
  username: [
    'username','user name','login','login name','handle',
    'screen name','display name',
  ],
  twitter: [
    'twitter','twitter handle','twitter url','@twitter','x.com',
  ],
  github: [
    'github','github url','github profile','github.com','git hub',
  ],

  // ── Free text ─────────────────────────────────────────────────────────────
  bio: [
    'bio','biography','about you','about me','tell us about yourself',
    'short bio','personal statement','summary',
  ],
  coverLetter: [
    'cover letter','covering letter','letter of interest',
    'motivation letter','motivational letter','letter of motivation',
  ],
  skills: [
    'skills','key skills','technical skills','core skills',
    'competencies','expertise','skill set','abilities',
  ],
  languages: [
    'languages','language skills','languages spoken','spoken languages',
  ],
  references: [
    'references','reference','referees',
  ],
};

/** HTML input types that map to specific profile fields */
const TYPE_HINTS = {
  email: 'email',
  tel:   'phone',
  url:   'website',
  date:  'dateOfBirth',
};

/** autocomplete attribute values → profile keys */
const AUTOCOMPLETE_MAP = {
  'given-name':              'firstName',
  'family-name':             'lastName',
  'name':                    'fullName',
  'email':                   'email',
  'tel':                     'phone',
  'tel-national':            'phone',
  'street-address':          'address1',
  'address-line1':           'address1',
  'address-line2':           'address2',
  'address-level1':          'state',
  'address-level2':          'city',
  'postal-code':             'zip',
  'country':                 'country',
  'country-name':            'country',
  'organization':            'company',
  'organization-title':      'jobTitle',
  'bday':                    'dateOfBirth',
  'bday-day':                'dateOfBirth',
  'bday-month':              'dateOfBirth',
  'bday-year':               'dateOfBirth',
  'sex':                     'gender',
  'url':                     'website',
  'username':                'username',
  'nickname':                'username',
};

/**
 * Extract all text signals from a DOM element:
 * label, name, id, placeholder, aria-label, autocomplete, title.
 */
export function extractFieldSignals(element) {
  const signals = [];

  // Associated <label> text
  const id = element.id;
  if (id) {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (label) signals.push(label.innerText || label.textContent || '');
  }
  // Closest ancestor label
  const parentLabel = element.closest('label');
  if (parentLabel) {
    signals.push(parentLabel.innerText || parentLabel.textContent || '');
  }
  // Nearby label siblings (common pattern: <label> then <input>)
  if (element.parentElement) {
    const sibling = element.parentElement.querySelector('label');
    if (sibling) signals.push(sibling.innerText || sibling.textContent || '');
    // Also check parent's previous sibling
    const prev = element.parentElement.previousElementSibling;
    if (prev && (prev.tagName === 'LABEL' || prev.tagName === 'DIV' || prev.tagName === 'SPAN')) {
      signals.push(prev.innerText || prev.textContent || '');
    }
  }

  // name / id / placeholder / aria / title
  signals.push(element.getAttribute('name')        || '');
  signals.push(element.getAttribute('id')          || '');
  signals.push(element.getAttribute('placeholder') || '');
  signals.push(element.getAttribute('aria-label')  || '');
  signals.push(element.getAttribute('title')       || '');
  signals.push(element.getAttribute('data-label')  || '');

  return signals
    .map(s => s.toLowerCase().trim())
    .filter(s => s.length > 0);
}

/**
 * Score an element against all profile keys.
 * Returns { profileKey, score } for the best match, or null if nothing qualifies.
 */
export function matchField(element) {
  // 1. Autocomplete attribute — highest confidence
  const ac = (element.getAttribute('autocomplete') || '').toLowerCase().trim();
  if (ac && AUTOCOMPLETE_MAP[ac]) {
    return { profileKey: AUTOCOMPLETE_MAP[ac], confidence: 'high', method: 'autocomplete' };
  }

  // 2. Type hint (email / tel / url inputs)
  const type = (element.getAttribute('type') || 'text').toLowerCase();
  if (TYPE_HINTS[type]) {
    // only use as tie-breaker; still validate with signals
    const hintKey = TYPE_HINTS[type];
    const signals  = extractFieldSignals(element);
    if (signals.length > 0) {
      return { profileKey: hintKey, confidence: 'high', method: 'type+label' };
    }
  }

  // 3. Signal matching
  const signals = extractFieldSignals(element);
  if (signals.length === 0) return null;

  let bestKey   = null;
  let bestScore = 0;

  for (const [profileKey, keywords] of Object.entries(FIELD_SIGNALS)) {
    let score = 0;
    for (const signal of signals) {
      for (const kw of keywords) {
        if (signal === kw) {
          score += 10; // exact match
        } else if (signal.includes(kw) || kw.includes(signal)) {
          score += 5;  // substring match
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestKey   = profileKey;
    }
  }

  if (bestScore >= 5 && bestKey) {
    return {
      profileKey:  bestKey,
      confidence:  bestScore >= 10 ? 'high' : 'medium',
      method:      'signal',
    };
  }

  return null;
}

/**
 * Determine whether a field should be skipped.
 */
export function shouldSkipField(element) {
  if (element.disabled)  return true;
  if (element.readOnly)  return true;

  const type = (element.getAttribute('type') || '').toLowerCase();
  const skipTypes = ['submit','reset','button','image','file','hidden','color','range','search'];
  if (skipTypes.includes(type)) return true;

  // Visually hidden
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return true;
  }

  return false;
}

/**
 * Given a profile and a matched profile key, return the value to fill.
 */
export function resolveValue(profileKey, profile) {
  const raw = profile[profileKey];
  if (!raw || (typeof raw === 'string' && raw.trim() === '')) return null;
  return String(raw).trim();
}

/**
 * Custom mapping match (Feature 5, shared).
 * Runs at PRIORITY 0 — explicit user intent beats every heuristic.
 *
 * @param {string} fieldLabel  the field's visible label (raw case)
 * @param {Array}  mappings    [{ id, label, profileKey, createdAt }]
 * @returns {string|null}      the mapped profileKey, or null
 */
export function matchCustomMapping(fieldLabel, mappings) {
  if (!fieldLabel || !Array.isArray(mappings) || mappings.length === 0) return null;
  const label = String(fieldLabel).toLowerCase().trim();
  if (!label) return null;

  for (const m of mappings) {
    const mapLabel = String(m.label || '').toLowerCase().trim();
    if (!mapLabel || !m.profileKey) continue;
    if (
      label === mapLabel ||
      label.includes(mapLabel) ||
      mapLabel.includes(label)
    ) {
      return m.profileKey;
    }
  }
  return null;
}
