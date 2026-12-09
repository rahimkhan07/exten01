/**
 * FormPilot AI — Options Page Script v2
 * Multi-profile aware. Uses the shared storage module directly.
 */

import {
  DEFAULT_PROFILE,
  DEFAULT_SETTINGS,
  getProfile,
  saveProfile,
  getSettings,
  saveSettings,
  getMappings,
  saveMapping,
  deleteMapping,
  listProfiles,
  createProfile,
  duplicateProfile,
  deleteProfile,
  renameProfile,
  setActiveProfile,
  getFillHistory,
  clearFillHistory,
  isOnboarded,
  setOnboarded,
  getProfileCompleteness,
} from '../shared/storage.js';

// ─── DOM helpers ─────────────────────────────────────────────────────────────

function $(id) { return document.getElementById(id); }

function showToast(msg, isError = false) {
  const t = $('opt-toast');
  t.textContent = msg;
  t.style.display = 'block';
  t.style.borderColor = isError ? 'rgba(239,68,68,0.3)' : 'rgba(34,197,94,0.3)';
  t.classList.remove('hide');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => {
    t.classList.add('hide');
    setTimeout(() => { t.style.display = 'none'; }, 320);
  }, 2800);
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function prettyKey(key) {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()).trim();
}

// Keys users can map fields to
const MAP_KEYS = [
  'fullName','firstName','lastName','email','emailAlt','phone','phoneAlt',
  'dateOfBirth','gender','nationality',
  'address1','address2','city','state','zip','country',
  'jobTitle','company','department','industry','yearsExperience',
  'linkedIn','portfolio','website','university','degree','fieldOfStudy',
  'graduationYear','gpa','username','twitter','github',
  'bio','coverLetter','skills','languages','references',
];

const PROFILE_FIELDS = [
  'firstName','lastName','fullName','email','emailAlt','phone','phoneAlt',
  'dateOfBirth','gender','nationality',
  'address1','address2','city','state','zip','country',
  'mailingAddress1','mailingCity','mailingState','mailingZip','mailingCountry',
  'jobTitle','company','department','industry','yearsExperience',
  'linkedIn','portfolio','website',
  'university','degree','fieldOfStudy','graduationYear','gpa',
  'username','twitter','github',
  'bio','coverLetter','skills','languages','references',
];

// ─── Tab navigation ───────────────────────────────────────────────────────────

const TAB_TITLES = {
  personal:     'Personal Information',
  address:      'Address Details',
  professional: 'Professional Details',
  education:    'Education',
  online:       'Online Presence',
  extras:       'Extras & Long-Form Text',
  resume:       'Resume Reference',
  preview:      'Profile Preview',
  profiles:     'Profiles',
  mappings:     'Custom Field Mappings',
  account:      'Account',
  settings:     'Settings',
  history:      'Fill History',
};

let _activeProfileId = null;

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });
  $('topbar-title').textContent = TAB_TITLES[tabName] || '';
  const isProfile = !['settings','history','preview','profiles','mappings','account'].includes(tabName);
  $('btn-save').style.display = isProfile ? 'flex' : 'none';

  if (tabName === 'history')  loadHistory();
  if (tabName === 'preview')  renderPreview();
  if (tabName === 'resume')   renderResumeInfo();
  if (tabName === 'profiles') renderProfiles();
  if (tabName === 'mappings') renderMappings();
  if (tabName === 'account')  renderAccount();
}

// ─── Profile (active) load/save ──────────────────────────────────────────────

async function loadProfile() {
  const profile = await getProfile();  // active profile data
  for (const key of PROFILE_FIELDS) {
    const el = $(`f-${key}`);
    if (el && profile[key] !== undefined) el.value = profile[key];
  }
  updateCompleteness(profile);
  updateCharCounts(profile);
}

async function saveProfileForm() {
  const profile = {};
  for (const key of PROFILE_FIELDS) {
    const el = $(`f-${key}`);
    if (el) profile[key] = el.value.trim();
  }
  if (!profile.fullName && (profile.firstName || profile.lastName)) {
    profile.fullName = `${profile.firstName} ${profile.lastName}`.trim();
    const el = $('f-fullName');
    if (el) el.value = profile.fullName;
  }

  // Preserve resume metadata on the active profile
  const existing = await getProfile();
  ['resumeFileName','resumeFileType','resumeFileSize','resumeUploaded'].forEach(k => {
    if (existing[k]) profile[k] = existing[k];
  });

  await saveProfileData(profile);
  const fresh = await getProfile();
  updateCompleteness(fresh);
  showSaveBanner();
  showToast('✓ Profile saved successfully');
}

function showSaveBanner() {
  const banner = $('save-banner');
  banner.style.display = 'flex';
  clearTimeout(banner._t);
  banner._t = setTimeout(() => { banner.style.display = 'none'; }, 4000);
}

// ─── Settings ────────────────────────────────────────────────────────────────

async function loadSettings() {
  const settings = await getSettings();
  const toggles = [
    'autofillEnabled','animateFill','skipReadOnly',
    'skipHidden','highlightFields','badgeCount',
    'aiAssist','aiConsent',
  ];
  for (const key of toggles) {
    const el = $(`s-${key}`);
    if (el) el.checked = !!settings[key];
  }
  $('s-aiEndpoint').value = settings.aiEndpoint || '';
  $('s-aiModel').value    = settings.aiModel    || '';
  updateAISubVisibility();
}

async function saveSettingsForm() {
  const patch = {};
  for (const key of [
    'autofillEnabled','animateFill','skipReadOnly',
    'skipHidden','highlightFields','badgeCount','aiAssist','aiConsent',
  ]) {
    const el = $(`s-${key}`);
    if (el) patch[key] = el.checked;
  }
  patch.aiEndpoint = ($('s-aiEndpoint').value || '').trim();
  patch.aiModel    = ($('s-aiModel').value    || '').trim();

  if (patch.aiAssist && (!patch.aiConsent || !patch.aiEndpoint)) {
    patch.aiAssist = false;
    $('s-aiAssist').checked = false;
    showToast('AI assist needs consent and an endpoint — disabled for now', true);
  }

  await saveSettings(patch);
  chrome.runtime.sendMessage({ action: 'SETTINGS_UPDATED' });
  showToast('✓ Settings saved');
}

function updateAISubVisibility() {
  const on = $('s-aiAssist').checked;
  $('ai-sub-settings').style.display = on ? 'block' : 'none';
  $('ai-consent-row').style.opacity  = on ? '1' : '0.45';
}

// ─── Completeness ─────────────────────────────────────────────────────────────

function updateCompleteness(profile) {
  const pct = getProfileCompleteness(profile);
  $('sc-pct').textContent   = pct + '%';
  $('sc-fill').style.width = pct + '%';
  if (pct === 100) {
    $('sc-hint').textContent = '✓ Profile complete';
    $('sc-hint').style.color = '#22c55e';
  } else if (pct >= 60) {
    $('sc-hint').textContent = 'Good coverage — add more for accuracy';
    $('sc-hint').style.color = '';
  } else {
    $('sc-hint').textContent = 'Fill in your details to get started';
    $('sc-hint').style.color = '';
  }
}

function updateCharCounts(profile) {
  ['bio','coverLetter'].forEach(key => {
    const counter = $(`char-${key}`);
    if (counter) counter.textContent = (profile[key] || '').length;
  });
}

function attachCharCountListeners() {
  ['bio','coverLetter'].forEach(key => {
    const el      = $(`f-${key}`);
    const counter = $(`char-${key}`);
    if (el && counter) {
      el.addEventListener('input', () => { counter.textContent = el.value.length; });
    }
  });
}

// ─── Profiles management (Feature 6) ─────────────────────────────────────────

async function renderProfiles() {
  const { profiles, activeId } = await listProfiles();
  _activeProfileId = activeId;

  const container = $('profile-list');
  container.innerHTML = profiles.map(p => `
    <div class="profile-item ${p.id === activeId ? 'active' : ''}" data-profile-id="${escHtml(p.id)}">
      <div class="profile-icon">${p.icon || '✨'}</div>
      <div class="profile-meta">
        <div class="profile-name">
          ${escHtml(p.name)}
          <span class="profile-type-tag">${escHtml(p.type)}</span>
          ${p.id === activeId ? '<span class="profile-active-tag">● Active</span>' : ''}
        </div>
        <div class="profile-sub">Created ${new Date(p.createdAt).toLocaleDateString()}</div>
      </div>
      <div class="profile-actions">
        ${p.id !== activeId ? `<button class="btn-ghost btn-use" data-use-id="${escHtml(p.id)}">Use</button>` : ''}
        <button class="btn-ghost" data-rename-id="${escHtml(p.id)}" data-rename-name="${escHtml(p.name)}">Rename</button>
        <button class="btn-ghost" data-dupe-id="${escHtml(p.id)}">Duplicate</button>
        ${profiles.length > 1 ? `<button class="btn-ghost btn-danger-ghost" data-del-id="${escHtml(p.id)}">Delete</button>` : ''}
      </div>
    </div>
  `).join('');

  // Handlers
  container.querySelectorAll('[data-use-id]').forEach(b => {
    b.addEventListener('click', async () => {
      await setActiveProfile(b.dataset.useId);
      await loadProfile();           // refresh edit forms to new active data
      renderProfiles();
      renderResumeInfo();
      showToast('Profile activated');
    });
  });
  container.querySelectorAll('[data-rename-id]').forEach(b => {
    b.addEventListener('click', async () => {
      const name = prompt('Rename profile:', b.dataset.renameName);
      if (!name) return;
      await renameProfile(b.dataset.renameId, name);
      renderProfiles();
      showToast('Profile renamed');
    });
  });
  container.querySelectorAll('[data-dupe-id]').forEach(b => {
    b.addEventListener('click', async () => {
      await duplicateProfile(b.dataset.dupeId);
      renderProfiles();
      showToast('Profile duplicated');
    });
  });
  container.querySelectorAll('[data-del-id]').forEach(b => {
    b.addEventListener('click', async () => {
      const confirmed = confirm('Delete this profile? Its data cannot be recovered.');
      if (!confirmed) return;
      const result = await deleteProfile(b.dataset.delId);
      if (!result.success) { showToast(result.error, true); return; }
      await loadProfile();
      renderProfiles();
      renderResumeInfo();
      showToast('Profile deleted');
    });
  });
}

async function onCreateProfile() {
  const name = ($('new-profile-name').value || '').trim();
  const type = $('new-profile-type').value;
  if (!name) { showToast('Enter a profile name', true); return; }
  const profile = await createProfile(name, type, {});
  $('new-profile-name').value = '';
  renderProfiles();
  showToast(`✓ "${profile.name}" created`);
}

// ─── Mappings management (Feature 5) ──────────────────────────────────────────

function populateMappingKeySelect() {
  const sel = $('new-mapping-key');
  if (!sel.options.length) {
    sel.innerHTML = MAP_KEYS.map(k =>
      `<option value="${k}">${prettyKey(k)}</option>`
    ).join('');
  }
}

async function renderMappings() {
  const mappings = await getMappings();
  const container = $('mapping-list');

  if (!mappings.length) {
    container.innerHTML = `<div class="mapping-empty">
      No custom mappings yet. Map an unknown field from the popup (Map button) or add one above.
    </div>`;
    return;
  }

  container.innerHTML = mappings.map(m => `
    <div class="mapping-item" data-mapping-id="${escHtml(m.id)}">
      <span class="mapping-label" title="${escHtml(m.label)}">${escHtml(m.label)}</span>
      <span class="mapping-arrow">→</span>
      <select class="mapping-key-select" data-mapping-id="${escHtml(m.id)}">
        ${MAP_KEYS.map(k => `<option value="${k}" ${k === m.profileKey ? 'selected' : ''}>${prettyKey(k)}</option>`).join('')}
      </select>
      <div class="mapping-actions">
        <button class="btn-ghost" data-save-id="${escHtml(m.id)}">Save</button>
        <button class="btn-ghost btn-danger-ghost" data-remove-id="${escHtml(m.id)}">Remove</button>
      </div>
    </div>
  `).join('');

  // Live edit: key select
  container.querySelectorAll('.mapping-key-select').forEach(sel => {
    sel.addEventListener('change', () => {
      const item = sel.closest('.mapping-item');
      item.dataset.pendingKey = sel.value;
      item.style.borderColor = 'rgba(245,158,11,0.4)';
    });
  });

  // Save (key change)
  container.querySelectorAll('[data-save-id]').forEach(b => {
    b.addEventListener('click', async () => {
      const item = b.closest('.mapping-item');
      const id   = b.dataset.saveId;
      const mapping = mappings.find(m => m.id === id);
      const newKey = item.dataset.pendingKey || mapping.profileKey;
      await saveMapping(mapping.label, newKey, id);
      renderMappings();
      showToast('Mapping updated');
    });
  });

  // Remove
  container.querySelectorAll('[data-remove-id]').forEach(b => {
    b.addEventListener('click', async () => {
      if (!confirm(`Remove the mapping for "${mappings.find(m => m.id === b.dataset.removeId)?.label}"?`)) return;
      await deleteMapping(b.dataset.removeId);
      renderMappings();
      showToast('Mapping removed');
    });
  });
}

async function onAddMapping() {
  const label = ($('new-mapping-label').value || '').trim();
  const key   = $('new-mapping-key').value;
  if (!label) { showToast('Enter the website field label', true); return; }
  try {
    await saveMapping(label, key);
    $('new-mapping-label').value = '';
    renderMappings();
    showToast(`✓ Mapped "${label}" → ${prettyKey(key)}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

// ─── Resume ──────────────────────────────────────────────────────────────────

async function saveResumeRef(file) {
  if (!file) return;
  const meta = {
    resumeFileName: file.name,
    resumeFileType: file.type || (file.name.split('.').pop() || '').toUpperCase(),
    resumeFileSize: formatBytes(file.size),
    resumeUploaded: new Date().toISOString(),
  };
  await saveProfileData(meta);
  renderResumeInfo(meta);
  showToast('✓ Resume reference saved');
}

async function removeResumeRef() {
  const existing = await getProfile();
  const patch = {};
  ['resumeFileName','resumeFileType','resumeFileSize','resumeUploaded'].forEach(k => {
    if (existing[k]) patch[k] = '';
  });
  await saveProfileData(patch);
  renderResumeInfo();
  showToast('Resume reference removed');
}

async function saveProfileData(patch) {
  await saveProfile(patch);
}

function renderResumeInfo(meta) {
  const info = $('resume-info');
  const fill = (p) => {
    $('resume-name').textContent = p.resumeFileName || '';
    $('resume-meta').textContent  = [
      p.resumeFileType, p.resumeFileSize,
      p.resumeUploaded ? 'added ' + new Date(p.resumeUploaded).toLocaleDateString() : ''
    ].filter(Boolean).join(' · ');
    info.style.display = 'flex';
    $('resume-drop').style.display = 'none';
  };
  const empty = () => {
    info.style.display = 'none';
    $('resume-drop').style.display = 'flex';
  };
  if (meta) { fill(meta); return; }
  getProfile().then(p => p.resumeFileName ? fill(p) : empty());
}

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function attachResumeHandlers() {
  const drop    = $('resume-drop');
  const fileInp = $('resume-file');
  drop.addEventListener('click', () => fileInp.click());
  $('btn-browse').addEventListener('click', (e) => { e.stopPropagation(); fileInp.click(); });
  fileInp.addEventListener('change', () => saveResumeRef(fileInp.files[0]));
  ['dragenter','dragover'].forEach(evt => {
    drop.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  });
  ['dragleave','drop'].forEach(evt => {
    drop.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.remove('dragover'); });
  });
  drop.addEventListener('drop', (e) => saveResumeRef(e.dataTransfer.files[0]));
  $('btn-remove-resume').addEventListener('click', removeResumeRef);
}

// ─── Preview ─────────────────────────────────────────────────────────────────

const PREVIEW_SECTIONS = [
  { title: 'Personal',      icon: '👤', keys: ['firstName','lastName','fullName','email','emailAlt','phone','phoneAlt','dateOfBirth','gender','nationality'] },
  { title: 'Address',       icon: '📍', keys: ['address1','address2','city','state','zip','country','mailingAddress1','mailingCity','mailingState','mailingZip','mailingCountry'] },
  { title: 'Professional',  icon: '💼', keys: ['jobTitle','company','department','industry','yearsExperience','linkedIn','portfolio','website'] },
  { title: 'Education',     icon: '🎓', keys: ['university','degree','fieldOfStudy','graduationYear','gpa'] },
  { title: 'Online',        icon: '🌐', keys: ['username','twitter','github'] },
  { title: 'Extras',        icon: '✨', keys: ['bio','coverLetter','skills','languages','references'] },
];

async function renderPreview() {
  const profile = await getProfile();
  const container = $('preview-container');

  let anyFilled = false;
  let html = '';

  for (const section of PREVIEW_SECTIONS) {
    const filled = section.keys.filter(k => profile[k] && String(profile[k]).trim() !== '');
    const rows = filled.map(k => `
      <div class="preview-row">
        <span class="preview-key">${escHtml(prettyKey(k))}</span>
        <span class="preview-val" title="${escHtml(profile[k])}">${escHtml(truncStr(profile[k], 70))}</span>
        <button class="preview-del" data-del-key="${k}" title="Delete this field">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
            <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    `).join('');
    if (filled.length) anyFilled = true;
    html += `
      <div class="preview-card">
        <div class="preview-card-header">
          <span class="card-icon">${section.icon}</span>
          <span>${section.title}</span>
          <span class="card-count">${filled.length} filled</span>
        </div>
        ${rows || `<div class="preview-row" style="color:var(--text-muted)">Nothing saved in this section yet.</div>`}
      </div>
    `;
  }

  if (profile.resumeFileName) {
    anyFilled = true;
    html += `
      <div class="preview-card">
        <div class="preview-card-header">
          <span class="card-icon">📄</span>
          <span>Resume Reference</span>
        </div>
        <div class="preview-row">
          <span class="preview-key">File</span>
          <span class="preview-val">${escHtml(profile.resumeFileName)}</span>
          <button class="preview-del" data-del-key="resume" title="Remove resume reference">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
              <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  if (!anyFilled) {
    html = `<div class="preview-card"><div class="preview-empty-card">
      Your profile is empty. Fill in any section, then come back to preview it here.
    </div></div>`;
  }

  container.innerHTML = html;

  container.querySelectorAll('[data-del-key]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.delKey;
      if (!confirm(`Delete "${key === 'resume' ? 'resume reference' : prettyKey(key)}" from your profile?`)) return;
      if (key === 'resume') {
        await removeResumeRef();
      } else {
        await saveProfileData({ [key]: '' });
        const input = $(`f-${key}`);
        if (input) input.value = '';
      }
      const fresh = await getProfile();
      updateCompleteness(fresh);
      renderPreview();
      showToast('Field deleted');
    });
  });
}

function truncStr(str, len) {
  const s = String(str || '');
  return s.length > len ? s.slice(0, len) + '…' : s;
}

// ─── Import / Export (active profile) ────────────────────────────────────────

async function exportProfileFile() {
  const { profiles, activeId } = await listProfiles();
  const meta = profiles.find(p => p.id === activeId);
  const data  = await getProfile();
  const payload = JSON.stringify({
    app: 'FormPilot AI',
    version: 2,
    exportedAt: new Date().toISOString(),
    profile: { name: meta?.name, type: meta?.type, data },
  }, null, 2);

  const blob = new Blob([payload], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `formpilot-${(meta?.name || 'profile').toLowerCase().replace(/\s+/g, '-')}-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('✓ Profile exported');
}

function importProfileFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || typeof parsed !== 'object' || !parsed.profile) {
        throw new Error('Missing "profile" key.');
      }
      const incoming = parsed.profile.data || parsed.profile;
      const allowed = new Set(Object.keys(DEFAULT_PROFILE));
      const cleaned = {};
      for (const [k, v] of Object.entries(incoming)) {
        if (allowed.has(k) && typeof v === 'string') cleaned[k] = v;
      }
      const count = Object.values(cleaned).filter(v => v.trim() !== '').length;
      if (!confirm(`Import into the ACTIVE profile?\n\n${count} filled fields will replace its current data.`)) return;

      const { activeId } = await listProfiles();
      const { replaceProfileData } = await import('../shared/storage.js');
      await replaceProfileData(activeId, cleaned);
      await loadProfile();
      renderResumeInfo();
      updateCompleteness(await getProfile());
      showToast('✓ Profile imported');
    } catch (err) {
      showToast('Import failed: ' + err.message, true);
    }
  };
  reader.readAsText(file);
}

function attachImportExport() {
  $('btn-export').addEventListener('click', exportProfileFile);
  $('btn-import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', () => importProfileFile($('import-file').files[0]));
}

// ─── Fill history ────────────────────────────────────────────────────────────

async function loadHistory() {
  const history = await getFillHistory();
  const list    = $('history-list');
  const empty   = $('history-empty');

  Array.from(list.children).forEach(c => {
    if (c.id !== 'history-empty') c.remove();
  });

  // Summary
  const summary = $('history-summary');
  if (!history.length) {
    summary.innerHTML = `<span>No fills yet</span>`;
    empty.style.display = 'flex';
    $('btn-clear-history-top').style.display = 'none';
    return;
  }
  empty.style.display = 'none';
  $('btn-clear-history-top').style.display = 'inline-flex';

  const total   = history.length;
  const success = history.filter(h => h.status === 'success').length;
  const partial = history.filter(h => h.status === 'partial').length;
  const failed  = history.filter(h => h.status === 'failed' || h.status === 'error').length;
  const fields  = history.reduce((sum, h) => sum + (h.filledCount || 0), 0);

  summary.innerHTML = `
    <span><strong>${total}</strong> fill${total !== 1 ? 's' : ''}</span>
    <span><strong style="color:#22c55e">${success}</strong> successful</span>
    ${partial ? `<span><strong style="color:#f59e0b">${partial}</strong> partial</span>` : ''}
    <span><strong style="color:#ef4444">${failed}</strong> failed</span>
    <span><strong>${fields}</strong> fields filled in total</span>
  `;

  for (const entry of history) {
    const item = document.createElement('div');
    item.className = 'history-item';
    const domain  = entry.domain || 'Unknown site';
    const timeStr = entry.timestamp
      ? new Date(entry.timestamp).toLocaleString(undefined, {
          year: 'numeric', month: 'short', day: 'numeric',
          hour: '2-digit', minute: '2-digit',
        })
      : '';
    const status = entry.status || (entry.filledCount > 0 ? 'success' : 'failed');
    const statusLabel = { success: 'Success', partial: 'Partial', failed: 'Failed', error: 'Error' }[status] || status;
    const filled  = entry.filledCount  || 0;
    const matched = entry.matchedCount || filled;

    item.innerHTML = `
      <div class="hist-icon">🌐</div>
      <div class="hist-info">
        <div class="hist-domain">${escHtml(domain)}</div>
        <div class="hist-time">${escHtml(timeStr)}</div>
      </div>
      <span class="hist-profile" title="Profile used">${escHtml(entry.profileName || 'Unknown profile')}</span>
      <span class="hist-counts">${filled}/${matched || filled} fields filled</span>
      <span class="hist-status hist-status-${status}">${statusLabel}</span>
    `;
    list.appendChild(item);
  }
}

// ─── Danger zone ──────────────────────────────────────────────────────────────

function attachDangerZone() {
  $('btn-clear-data')?.addEventListener('click', async () => {
    if (!confirm('This will permanently delete the ACTIVE profile\'s data.\n\nThis cannot be undone. Continue?')) return;
    const { activeId } = await listProfiles();
    const { replaceProfileData } = await import('../shared/storage.js');
    await replaceProfileData(activeId, {});
    await loadProfile();
    showToast('Active profile data cleared');
    updateCompleteness({});
  });

  $('btn-clear-history')?.addEventListener('click', async () => {
    if (!confirm('Clear all fill history? This cannot be undone.')) return;
    await clearFillHistory();
    showToast('History cleared');
    if ($('tab-history').classList.contains('active')) await loadHistory();
  });

  $('btn-clear-history-top')?.addEventListener('click', async () => {
    if (!confirm('Clear all fill history? This cannot be undone.')) return;
    await clearFillHistory();
    await loadHistory();
    showToast('History cleared');
  });
}

// ─── Account / licensing (SaaS) ────────────────────────────────────────────────

function sendBgAccount(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (r) => {
      if (chrome.runtime.lastError) resolve({ success: false, error: chrome.runtime.lastError.message });
      else resolve(r || { success: false });
    });
  });
}

async function renderAccount() {
  const status = await sendBgAccount({ action: 'EXT_STATUS' });
  const platformUrl = status.platformUrl || '';

  $('platform-url').value = platformUrl;
  $('lnk-platform').href = platformUrl + '/register';

  if (status.account && status.account.signedIn) {
    $('account-login').style.display = 'none';
    $('account-status').style.display = 'block';
    $('st-acct-name').textContent  = status.account.name || '—';
    $('st-acct-email').textContent = status.account.email || '—';
    $('st-acct-tier').textContent  = status.account.premium ? '✓ Lifetime Access' : 'Limited (free)';
    $('st-acct-tier').className    = 'v ' + (status.account.premium ? 'ok' : '');
    $('st-acct-note').textContent = status.account.premium
      ? 'FormPilot AI is active on this browser. Your license is re-verified with the platform automatically every few hours.'
      : 'Signed in, but no active entitlement. Complete your ₹99 purchase from the dashboard, then sign in again.';
  } else {
    $('account-login').style.display = 'block';
    $('account-status').style.display = 'none';
  }
}

async function onAccountLogin() {
  const btn = $('btn-acct-login');
  btn.disabled = true; btn.textContent = 'Signing in…';
  $('acct-login-msg').innerHTML = '';

  const res = await sendBgAccount({
    action: 'EXT_LOGIN',
    email:    $('acct-email').value.trim(),
    password: $('acct-password').value,
  });

  if (res.success) {
    $('acct-login-msg').innerHTML =
      `<div class="success-box" style="background:rgba(34,197,94,0.09);border:1px solid rgba(34,197,94,0.3);color:#86efac;border-radius:10px;padding:11px 14px;font-size:13px">✓ Activated — Lifetime Access unlocked for ${escHtml(res.user.email)}</div>`;
    $('acct-password').value = '';
    setTimeout(renderAccount, 800);
  } else {
    let hint = '';
    if (res.code === 'no_entitlement') {
      const url = $('platform-url').value.replace(/\/$/, '');
      hint = ` <a href="${escHtml(url)}/dashboard" target="_blank" style="color:#60a5fa">Open your dashboard →</a>`;
    } else if (res.code === 'unverified') {
      hint = ' Check your inbox for the verification link.';
    }
    $('acct-login-msg').innerHTML =
      `<div class="error-box" style="background:rgba(239,68,68,0.09);border:1px solid rgba(239,68,68,0.3);color:#fca5a5;border-radius:10px;padding:11px 14px;font-size:13px">${escHtml(res.error || 'Sign-in failed.')}${hint}</div>`;
  }
  btn.disabled = false; btn.textContent = 'Sign In & Activate';
}

async function onAccountLogout() {
  if (!confirm('Sign out of your FormPilot AI account on this browser?')) return;
  await sendBgAccount({ action: 'EXT_LOGOUT' });
  renderAccount();
  showToast('Signed out');
}

async function onPlatformSave() {
  const url = $('platform-url').value.trim().replace(/\/$/, '');
  await storageSetDirect({ fp_settings: { ...await getSettingsDirect(), platformUrl: url } });
  showToast('Platform URL saved');
}

// Direct storage helpers (settings live under one key)
async function getSettingsDirect() {
  return new Promise(resolve => {
    chrome.storage.local.get('fp_settings', r => resolve(r.fp_settings || {}));
  });
}
async function storageSetDirect(obj) {
  return new Promise(resolve => chrome.storage.local.set(obj, resolve));
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const { activeId } = await listProfiles();  // ensures migration ran
  _activeProfileId = activeId;

  await Promise.all([loadProfile(), loadSettings()]);
  attachCharCountListeners();
  attachDangerZone();
  attachResumeHandlers();
  attachImportExport();
  populateMappingKeySelect();

  // Onboarding: show welcome overlay on first run only
  const onboarded = await isOnboarded();
  const profile   = await getProfile();
  const hasData   = getProfileCompleteness(profile) > 0;
  if (!onboarded && hasData) {
    // Upgrading user with existing data — silently mark as onboarded
    await setOnboarded(true);
  }
  if (!onboarded && !hasData) {
    $('onboarding').style.display = 'flex';
  }
  $('btn-onboarding-start').addEventListener('click', async () => {
    await setOnboarded(true);
    $('onboarding').style.display = 'none';
    switchTab('personal');
    $('f-firstName')?.focus();
  });
  $('btn-onboarding-skip').addEventListener('click', async () => {
    await setOnboarded(true);
    $('onboarding').style.display = 'none';
  });

  $('s-aiAssist').addEventListener('change', updateAISubVisibility);

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-save').addEventListener('click', saveProfileForm);
  $('btn-save-settings').addEventListener('click', saveSettingsForm);
  $('btn-create-profile').addEventListener('click', onCreateProfile);
  $('btn-add-mapping').addEventListener('click', onAddMapping);
  $('btn-acct-login').addEventListener('click', onAccountLogin);
  $('btn-acct-logout').addEventListener('click', onAccountLogout);
  $('btn-save-platform').addEventListener('click', onPlatformSave);
  $('acct-password').addEventListener('keydown', e => { if (e.key === 'Enter') onAccountLogin(); });

  // Enter key on new-profile / new-mapping inputs
  $('new-profile-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') onCreateProfile();
  });
  $('new-mapping-label').addEventListener('keydown', e => {
    if (e.key === 'Enter') onAddMapping();
  });

  // Auto-save profile on field change
  const profileInputs = document.querySelectorAll(
    '.tab-pane:not(#tab-settings):not(#tab-history):not(#tab-preview):not(#tab-profiles):not(#tab-mappings) .field-input'
  );
  profileInputs.forEach(input => {
    if (input.id.startsWith('s-') || input.id.startsWith('new-')) return;
    input.addEventListener('change', () => {
      clearTimeout(input._saveTimer);
      input._saveTimer = setTimeout(saveProfileForm, 900);
    });
  });

  const bootHash = location.hash.replace('#', '');
  switchTab(bootHash && $(`tab-${bootHash}`) ? bootHash : 'personal');
});
