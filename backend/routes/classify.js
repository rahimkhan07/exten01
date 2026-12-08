/**
 * Classification route: anonymous labels → canonical profile keys.
 *
 * Provider calls are made ONLY from this file, with the API key read
 * from the environment. The key never appears in any extension file,
 * response, or log line.
 */

import { config } from '../lib/env.js';

const VALID_PROFILE_KEYS = [
  'firstName','lastName','fullName','email','emailAlt','phone','phoneAlt',
  'dateOfBirth','gender','nationality','address1','address2','city','state',
  'zip','country','mailingAddress1','mailingCity','mailingState','mailingZip',
  'mailingCountry','jobTitle','company','department','industry',
  'yearsExperience','linkedIn','portfolio','website','university','degree',
  'fieldOfStudy','graduationYear','gpa','username','twitter','github',
  'bio','coverLetter','skills','languages','references',
];

function buildPrompt(labels) {
  return (
    'You classify form field labels. For each input label, reply with the single ' +
    'best-matching profile key from this allowlist, or null if none fits:\n\n' +
    VALID_PROFILE_KEYS.join(', ') +
    '\n\nRules:\n' +
    '- Reply with ONLY a JSON object mapping each input label to its key or null.\n' +
    '- No explanations, no markdown fences.\n\n' +
    'Labels:\n' + labels.map(l => JSON.stringify(l)).join('\n')
  );
}

/**
 * @param {string[]} labels
 * @param {string}   modelOverride
 * @returns {Promise<Record<string, string|null>>}
 */
export async function classifyLabels(labels, modelOverride) {
  const provider = config.provider;
  const model    = modelOverride || config.model;

  if (provider === 'none') {
    throw new Error('No AI provider configured. Add OPENAI_API_KEY or GEMINI_API_KEY to backend/.env');
  }

  const prompt = buildPrompt(labels);

  let text;
  if (provider === 'openai') {
    text = await callOpenAI(process.env.OPENAI_API_KEY, model, prompt);
  } else {
    text = await callGemini(process.env.GEMINI_API_KEY, model, prompt);
  }

  return parseModelJson(text, labels);
}

// ─── OpenAI ─────────────────────────────────────────────────────────────────

async function callOpenAI(apiKey, model, prompt) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      max_tokens: 800,
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI API error ${res.status}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

// ─── Gemini ──────────────────────────────────────────────────────────────────

async function callGemini(apiKey, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 800 },
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini API error ${res.status}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

// ─── Parsing ─────────────────────────────────────────────────────────────────

function parseModelJson(text, labels) {
  // Models occasionally wrap output in code fences
  const cleaned = text.replace(/```json|```/g, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_) {
    // attempt to extract the first {...} block
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return Object.fromEntries(labels.map(l => [l, null]));
    parsed = JSON.parse(match[0]);
  }

  const out = {};
  for (const label of labels) {
    const key = parsed[label];
    out[label] = typeof key === 'string' ? key : null;
  }
  return out;
}
