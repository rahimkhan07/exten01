/**
 * FormPilot AI — Storage service tests (mocked chrome.storage.local)
 * Run: node test/storage.test.js
 *
 * Covers: multi-profile CRUD, active-profile switching, migration from
 * legacy flat profile, custom mapping CRUD, history v2, import/export.
 */
import assert from 'node:assert/strict';

// ─── Mock chrome.storage.local ───────────────────────────────────────────────

const backing = new Map();

globalThis.chrome = {
  runtime: { lastError: null },
  storage: {
    local: {
      get(keys, cb) {
        const out = {};
        if (keys == null) {
          for (const [k, v] of backing) out[k] = v;
        } else if (typeof keys === 'string') {
          if (backing.has(keys)) out[keys] = backing.get(keys);
        } else if (Array.isArray(keys)) {
          for (const k of keys) if (backing.has(k)) out[k] = backing.get(k);
        } else if (typeof keys === 'object') {
          for (const k of Object.keys(keys)) {
            out[k] = backing.has(k) ? backing.get(k) : keys[k];
          }
        }
        setTimeout(() => cb(out), 0);
      },
      set(obj, cb) {
        for (const [k, v] of Object.entries(obj)) backing.set(k, v);
        setTimeout(() => cb(), 0);
      },
    },
  },
};

// Import AFTER the mock exists
const storage = await import('../src/shared/storage.js');

const {
  ensureProfiles, listProfiles, getProfile, saveProfile,
  createProfile, deleteProfile, renameProfile, setActiveProfile,
  duplicateProfile, getMappings, saveMapping, deleteMapping,
  appendFillHistory, getFillHistory, clearFillHistory,
  getProfileCompleteness,
} = storage;

let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; }
  else { failed++; console.error(`✗ FAIL  ${name}`); }
}

// ─── 1. First run: default profile created ──────────────────────────────────

{
  const { profiles, activeId } = await ensureProfiles();
  ok(profiles && Object.keys(profiles).length === 1, 'first run creates exactly one profile');
  ok(!!activeId && profiles[activeId], 'activeId points to a real profile');
  ok(profiles[activeId].name === 'Personal Profile', 'default profile is Personal');
  ok(typeof getProfile === 'function', 'getProfile exported');
}

// ─── 2. Legacy migration ────────────────────────────────────────────────────

{
  // Simulate a legacy flat profile from v1
  backing.set('fp_profile', { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' });
  backing.delete('fp_profiles');
  backing.delete('fp_active_profile');

  const { profiles, activeId } = await ensureProfiles();
  const first = Object.values(profiles)[0];
  ok(first.data.firstName === 'Ada', 'legacy data migrated into profile');
  ok(first.data.email === 'ada@example.com', 'legacy email migrated');

  const active = await getProfile();
  ok(active.firstName === 'Ada', 'getProfile returns migrated active data');
}

// ─── 3. Multi-profile CRUD ───────────────────────────────────────────────────

{
  const prof = await createProfile('Professional Profile', 'professional');
  ok(!!prof.id, 'createProfile returns an id');

  const { profiles, activeId } = await listProfiles();
  ok(profiles.length === 2, 'two profiles exist after create');
  ok(profiles.some(p => p.name === 'Professional Profile'), 'new profile listed');
  ok(activeId !== prof.id, 'active unchanged after create');

  await setActiveProfile(prof.id);
  const { activeId: nowActive } = await listProfiles();
  ok(nowActive === prof.id, 'setActiveProfile switches');

  const r = await saveProfile({ jobTitle: 'Engineer', company: 'Analytical Engines' });
  ok(r.jobTitle === 'Engineer', 'saveProfile patches active profile');
  const activeData = await getProfile();
  ok(activeData.jobTitle === 'Engineer' && activeData.company === 'Analytical Engines', 'patched data reads back');
  ok(activeData.firstName === '', 'other profile data not leaked into new profile');

  const renamed = await renameProfile(prof.id, 'Work Profile');
  ok(renamed.name === 'Work Profile', 'renameProfile works');

  const dupe = await duplicateProfile(prof.id, 'Work Copy');
  ok(dupe.data.jobTitle === 'Engineer', 'duplicateProfile seeds data');

  const { profiles: three } = await listProfiles();
  ok(three.length === 3, 'three profiles after duplicate');

  const del = await deleteProfile(dupe.id);
  ok(del.success, 'deleteProfile succeeds');
  const { profiles: two } = await listProfiles();
  ok(two.length === 2, 'two profiles after delete');
}

// ─── 4. Deleting the active profile falls back ──────────────────────────────

{
  const { activeId } = await listProfiles();
  const res = await deleteProfile(activeId);
  ok(res.success, 'active profile can be deleted when others remain');
  const { activeId: next, profiles } = await listProfiles();
  ok(profiles.some(p => p.id === next), 'active falls back to a surviving profile');
}

// ─── 5. Cannot delete the last profile ───────────────────────────────────────

{
  const { profiles } = await listProfiles();
  for (const p of profiles.slice(1)) await deleteProfile(p.id);
  const last = (await listProfiles()).profiles[0];
  const res = await deleteProfile(last.id);
  ok(!res.success, 'last profile cannot be deleted');
  ok((await listProfiles()).profiles.length === 1, 'exactly one profile remains');
}

// ─── 6. Mappings CRUD ────────────────────────────────────────────────────────

{
  let maps = await getMappings();
  ok(Array.isArray(maps) && maps.length === 0, 'mappings start empty');

  await saveMapping('Your professional designation', 'jobTitle');
  maps = await getMappings();
  ok(maps.length === 1, 'mapping saved');
  ok(maps[0].profileKey === 'jobTitle', 'mapping key correct');
  ok(maps[0].id, 'mapping has an id');

  // Upsert by label — no duplicates
  await saveMapping('Your professional designation', 'company');
  maps = await getMappings();
  ok(maps.length === 1, 'same-label mapping upserts, not duplicates');
  ok(maps[0].profileKey === 'company', 'mapping key updated');

  // Invalid key rejected
  let threw = false;
  try { await saveMapping('x', 'notARealKey'); } catch (_) { threw = true; }
  ok(threw, 'unknown profileKey rejected');

  // Delete
  await deleteMapping(maps[0].id);
  ok((await getMappings()).length === 0, 'mapping deleted');
}

// ─── 7. History v2: no personal values stored ────────────────────────────────

{
  await appendFillHistory({
    domain: 'example.com', url: 'https://example.com/apply',
    filledCount: 7, matchedCount: 8, profileName: 'Work Profile', status: 'partial',
  });
  await appendFillHistory({
    domain: 'jobs.test', url: 'https://jobs.test',
    filledCount: 0, matchedCount: 5, profileName: 'Personal Profile', status: 'failed',
  });

  const history = await getFillHistory();
  ok(history.length === 2, 'history has 2 entries');
  ok(history[0].domain === 'jobs.test', 'newest first');
  ok(history[1].profileName === 'Work Profile', 'profile name recorded');
  ok(history[1].status === 'partial', 'status recorded');

  // The critical privacy invariant: no field VALUES in any history entry
  const historyRaw = JSON.stringify(history);
  ok(!historyRaw.includes('Analytical Engines'), 'company value never appears in history');
  ok(!historyRaw.includes('ada@example.com'), 'email value never appears in history');
  ok(!historyRaw.includes('@'), 'no email-shaped value in history at all');
  ok(history.every(h => !h.values && !h.fields), 'history entries contain no field-value payload');

  await clearFillHistory();
  ok((await getFillHistory()).length === 0, 'history cleared');
}

// ─── 8. Completeness ─────────────────────────────────────────────────────────

{
  const empty = getProfileCompleteness({});
  ok(empty === 0, 'empty profile = 0%');
  const partial = getProfileCompleteness({ firstName: 'A', lastName: 'B', email: 'a@b.c', phone: '1' });
  ok(partial > 0 && partial < 100, 'partial profile between 0 and 100');
  const full = getProfileCompleteness({
    firstName:'A',lastName:'B',email:'a@b.c',phone:'1',
    address1:'x',city:'x',state:'x',zip:'x',country:'x',jobTitle:'x',company:'x',
  });
  ok(full === 100, 'all core fields = 100%');
}

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
