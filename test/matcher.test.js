/**
 * FormPilot AI — matcher verification
 * Simulates the content script's signal-scoring logic against the
 * requirement's example labels plus the new synonym test form.
 * Run: node test/matcher.test.js
 */
import { FIELD_SIGNALS } from '../src/shared/fieldMatcher.js';

/** Replicates content.js matchFieldToProfile signal-scoring branch */
function scoreLabel(label) {
  const signal = label.toLowerCase().trim();
  let bestKey = null, bestScore = 0;
  for (const [key, keywords] of Object.entries(FIELD_SIGNALS)) {
    let score = 0;
    for (const kw of keywords) {
      if (signal === kw)              score += 10;
      else if (signal.includes(kw) || kw.includes(signal)) score += 5;
    }
    if (score > bestScore) { bestScore = score; bestKey = key; }
  }
  return bestScore >= 5 ? { key: bestKey, score: bestScore } : null;
}

const CASES = [
  // Requirement's stated examples
  ['Applicant Name',                    'fullName'],
  ['Contact Email',                     'email'],
  ['Residential Address',               'address1'],
  ['Professional Experience',           'yearsExperience'],
  ['Current Organization',              'company'],
  // Existing coverage
  ['First Name',                        'firstName'],
  ['Last Name',                        'lastName'],
  ['Email Address',                    'email'],
  ['Phone Number',                      'phone'],
  ['Date of Birth',                    'dateOfBirth'],
  ['Street Address',                   'address1'],
  ['City',                             'city'],
  ['ZIP / Postal Code',                'zip'],
  ['Country',                          'country'],
  ['Job Title',                        'jobTitle'],
  ['Company',                          'company'],
  ['LinkedIn URL',                     'linkedIn'],
  ['Cover Letter',                     'coverLetter'],
  // New synonym form
  ['Best Number to Reach You',         'phone'],
  ['Current Designation',              'jobTitle'],
  ['Education',                        'university'],
  ['Key Skills',                       'skills'],
  ['City of Residence',               'city'],
  ['Postal Code',                      'zip'],
  ['State',                            'state'],
  ['LinkedIn Profile',                 'linkedIn'],
];

// Fields that must NOT match anything
const NEGATIVES = ['Favorite Color', 'T-Shirt Size', 'Referral Source', 'Primary Vocation'];

let pass = 0, fail = 0;
for (const [label, expected] of CASES) {
  const m = scoreLabel(label);
  if (m && m.key === expected) { pass++; }
  else {
    fail++;
    console.log(`✗ FAIL  "${label}" → expected ${expected}, got ${m ? m.key + ` (score ${m.score})` : 'NO MATCH'}`);
  }
}
for (const label of NEGATIVES) {
  const m = scoreLabel(label);
  if (!m) { pass++; }
  else { fail++; console.log(`✗ FAIL  "${label}" should not match, got ${m.key}`); }
}


// ─── Custom mapping priority (Feature 5) ────────────────────────────────────
// A mapping must (a) match unmatched labels, (b) override heuristic matches.
import { matchCustomMapping } from '../src/shared/fieldMatcher.js';

const MAPPING_CASES = [
  // [label, mappings, expectedKey]
  ['Your professional designation', [{ id: 'm1', label: 'your professional designation', profileKey: 'jobTitle' }], 'jobTitle'],
  ['Primary Vocation',              [{ id: 'm2', label: 'primary vocation', profileKey: 'jobTitle' }], 'jobTitle'],
  // Substring both directions
  ['Please enter your preferred salutation', [{ id: 'm3', label: 'preferred salutation', profileKey: 'fullName' }], 'fullName'],
  // Case-insensitive
  ['How Should We Address You',     [{ id: 'm4', label: 'how should we address you', profileKey: 'fullName' }], 'fullName'],
  // No mapping matches → null (falls through to heuristics)
  ['City',                           [{ id: 'm5', label: 't-shirt size', profileKey: 'bio' }], null],
  // Empty mappings → null
  ['Anything',                       [], null],
];

let mPass = 0, mFail = 0;
for (const [label, mappings, expected] of MAPPING_CASES) {
  const got = matchCustomMapping(label, mappings);
  if (got === expected) { mPass++; }
  else { mFail++; console.log(`✗ FAIL  mapping "${label}" → expected ${expected}, got ${got}`); }
}

// Mapping must be able to OVERRIDE a heuristic: label "City" would normally
// match city; user mapped it to state instead → mapping wins.
{
  const got = matchCustomMapping('City', [{ id: 'm6', label: 'city', profileKey: 'state' }]);
  if (got === 'state') { mPass++; }
  else { mFail++; console.log(`✗ FAIL  mapping override: expected state, got ${got}`); }
}

console.log(`\nmapping: ${mPass}/${mPass + mFail} passed`);

console.log(`\nmatching: ${pass}/${pass + fail} passed | mapping: ${mPass}/${mPass + mFail} passed`);
process.exit(fail || mFail ? 1 : 0);
