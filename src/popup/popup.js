/**
 * FormPilot AI — Popup Script v2
 * Profile switcher, smart fill preview with include/exclude toggles,
 * Fill Selected / Cancel, and inline custom field mapping.
 */

// ─── Helpers ──────────────────────────────────────────────────────────────────

function $(id) { return document.getElementById(id); }

function sendBg(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response || { success: false });
      }
    });
  });
}

function formatKey(key) {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg, isError = false) {
  const t = $('popup-toast');
  t.textContent = msg;
  t.style.display = 'block';
  t.style.borderColor = isError ? 'rgba(239,68,68,0.3)' : 'rgba(34,197,94,0.3)';
  t.classList.remove('hide');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => {
    t.classList.add('hide');
    setTimeout(() => { t.style.display = 'none'; }, 300);
  }, 2600);
}

// ─── State ────────────────────────────────────────────────────────────────────

let _state      = null;   // GET_STATE v2 response
let _tabId      = null;
let _tabUrl     = null;
let _scanResult = null;
let _excluded   = new Set();  // fieldIds toggled off
let _mappingTarget = null;    // label being mapped in the modal

/** All profile keys the user can map a field to */
const MAP_KEYS = [
  'fullName','firstName','lastName','email','emailAlt','phone','phoneAlt',
  'dateOfBirth','gender','nationality',
  'address1','address2','city','state','zip','country',
  'jobTitle','company','department','industry','yearsExperience',
  'linkedIn','portfolio','website','university','degree','fieldOfStudy',
  'graduationYear','gpa','username','twitter','github',
  'bio','coverLetter','skills','languages','references',
];

// ─── Boot ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  _tabId  = tab?.id;
  _tabUrl = tab?.url || '';

  attachListeners();
  await loadState();
  await runScan();
});

// ─── Load global state ────────────────────────────────────────────────────────

async function loadState() {
  const res = await sendBg({ action: 'GET_STATE' });
  if (!res.success) return;
  _state = res;
  renderCompleteness(res.completeness);
  renderProfileSwitcher(res.profiles, res.activeId);
  renderHistoryFooter();
  renderAccountBanner(res.account);
}

// ─── Account banner (SaaS) ────────────────────────────────────────────────────

function renderAccountBanner(account) {
  const free    = $('acct-banner-free');
  const expired = $('acct-banner-expired');
  const active  = $('acct-banner-active');

  free.style.display    = 'none';
  expired.style.display = 'none';
  active.style.display  = 'none';

  if (!account) return;

  if (account.signedIn && account.premium) {
    $('acct-email').textContent = account.email || 'Signed in';
    active.style.display = 'flex';
  } else if (account.signedIn && !account.premium) {
    expired.style.display = 'flex';
  } else {
    free.style.display = 'flex';
  }
}

// ─── Profile switcher (Feature 6) ────────────────────────────────────────────

function renderProfileSwitcher(profiles, activeId) {
  const sel = $('profile-select');
  sel.innerHTML = (profiles || []).map(p =>
    `<option value="${escHtml(p.id)}" ${p.id === activeId ? 'selected' : ''}>${p.icon || '✨'} ${escHtml(p.name)}</option>`
  ).join('');
}

async function onProfileChange() {
  const profileId = $('profile-select').value;
  if (!profileId) return;

  // Block scanning while switching
  setStatus('scanning', 'Switching profile…', 'Reloading your data');

  const res = await sendBg({ action: 'SET_ACTIVE_PROFILE', profileId });
  if (!res.success) {
    showToast(res.error || 'Could not switch profile', true);
    return;
  }

  // Reload state (completeness etc.) and rescan with the new profile
  await loadState();
  hideAllStates();
  await runScan();
  showToast('Profile switched');
}

// ─── Scan ─────────────────────────────────────────────────────────────────────

async function runScan() {
  if (!_tabId) {
    setStatus('error', 'Cannot access this page', 'Restricted page (chrome://, etc.)');
    return;
  }
  if (_tabUrl.startsWith('chrome://') || _tabUrl.startsWith('chrome-extension://')) {
    setStatus('empty', 'Restricted page', 'FormPilot cannot run here');
    showEmptyState();
    return;
  }
  if (!_state || _state.completeness === 0) {
    setStatus('empty', 'Profile empty', 'Set up your profile to begin');
    showNoProfileState();
    return;
  }

  setStatus('scanning', 'Scanning page…', 'Detecting form fields');

  const res = await sendBg({ action: 'TRIGGER_SCAN', tabId: _tabId });

  if (!res.success) {
    setStatus('error', 'Could not reach page', res.error || 'Reload the page and try again');
    return;
  }

  _scanResult = res.result;
  _excluded   = new Set();
  renderScanResult(_scanResult);
}

// ─── Render helpers ───────────────────────────────────────────────────────────

function renderCompleteness(pct) {
  $('completeness-pct').textContent = pct + '%';
  $('progress-fill').style.width    = pct + '%';

  if (pct === 100) {
    $('completeness-hint').textContent = '✓ Profile complete — maximum accuracy';
    $('completeness-hint').style.color = '#22c55e';
  } else if (pct >= 60) {
    $('completeness-hint').textContent = 'Good coverage — add more for better results';
    $('completeness-hint').style.color = '';
  } else {
    $('completeness-hint').textContent = 'Complete your profile for better autofill results';
    $('completeness-hint').style.color = '';
  }
}

function renderHistoryFooter() {
  chrome.storage.local.get('fp_fill_history', (data) => {
    const history = data['fp_fill_history'] || [];
    if (history.length === 0) return;
    const last = history[0];
    $('history-label').textContent = `Last: ${last.filledCount} fields on ${last.domain || 'a site'}`;
  });
}

function setStatus(type, title, sub) {
  const icon = $('status-icon');
  const card = icon.closest('.page-status');

  $('status-title').textContent = title;
  $('status-sub').textContent   = sub;

  icon.className = 'status-icon';
  card.className = 'page-status';

  const icons = {
    scanning: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" class="spin">
      <circle cx="12" cy="12" r="9" stroke="#3b82f6" stroke-width="2" stroke-dasharray="4 4"/>
    </svg>`,
    success: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none">
      <path d="M20 6L9 17l-5-5" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,
    empty: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none">
      <rect x="3" y="5" width="18" height="14" rx="2" stroke="#475569" stroke-width="2"/>
      <path d="M8 10h8M8 14h5" stroke="#475569" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
    error: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="#ef4444" stroke-width="2"/>
      <path d="M12 8v4M12 16h.01" stroke="#ef4444" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  };

  icon.innerHTML = icons[type] || icons.empty;
  icon.classList.add('status-' + (type === 'success' ? 'success' : type === 'error' ? 'error' : type === 'scanning' ? 'scanning' : 'empty'));
  if (type === 'success') card.classList.add('has-match');
  if (type === 'error')   card.classList.add('has-error');
}

// ─── Smart preview render (Feature 4) ────────────────────────────────────────

function renderScanResult(result) {
  hideAllStates();

  if (!result || (result.matchedCount === 0 && result.unmatchedCount === 0)) {
    setStatus('empty', 'No forms found', 'Navigate to a page with a form');
    showEmptyState();
    return;
  }

  const matched   = result.matched   || [];
  const unmatched = result.unmatched || [];

  setStatus(
    matched.length > 0 ? 'success' : 'empty',
    matched.length > 0
      ? `${matched.length} field${matched.length !== 1 ? 's' : ''} ready to fill`
      : 'No matching fields',
    unmatched.length > 0 ? `${unmatched.length} unmatched` : 'All fields matched'
  );

  if (matched.length > 0) {
    $('status-badge').style.display = 'flex';
    $('badge-count').textContent   = matched.length;
  }

  // ── Preview table with toggles ──
  if (matched.length > 0) {
    renderPreviewRows(matched);
    $('preview-section').style.display = 'block';
    $('fill-actions').style.display = 'flex';
    $('no-submit-note').style.display = 'flex';
    updateFillButton(matched);
  } else {
    $('fill-actions').style.display = 'none';
    $('no-submit-note').style.display = 'none';
  }

  // ── Unmatched list with Map buttons ──
  if (unmatched.length > 0) {
    $('unmatched-count-badge').textContent = unmatched.length;
    const list = $('unmatched-list');
    list.innerHTML = unmatched.map(f => `
      <li class="field-item">
        <span class="field-dot dot-grey"></span>
        <span class="field-name">${escHtml(f.label || 'Unknown field')}</span>
        <button class="map-btn" data-map-label="${escHtml(f.label || '')}">Map</button>
      </li>
    `).join('');

    list.querySelectorAll('.map-btn').forEach(btn => {
      btn.addEventListener('click', () => openMapModal(btn.dataset.mapLabel));
    });
    $('unmatched-section').style.display = 'block';
  }
}

function renderPreviewRows(matched) {
  const list = $('preview-list');
  list.innerHTML = matched.map(f => `
    <li class="preview-row ${_excluded.has(f.fieldId) ? 'excluded' : ''}" data-field-id="${escHtml(f.fieldId)}">
      <span class="pr-field" title="${escHtml(f.label)}">${escHtml(f.label)}</span>
      <span class="pr-key" title="${escHtml(formatKey(f.profileKey))}">${escHtml(formatKey(f.profileKey))}</span>
      <span class="pr-val" title="${escHtml(f.value)}">${escHtml(f.value && f.value.length > 14 ? f.value.slice(0, 14) + '…' : f.value)}</span>
      <span class="pr-conf pr-conf-${f.method === 'custom' ? 'custom' : f.method === 'ai' ? 'ai' : f.confidence}">${f.method === 'custom' ? 'map' : f.method === 'ai' ? 'ai' : f.confidence}</span>
      <input type="checkbox" class="pr-toggle" data-toggle-id="${escHtml(f.fieldId)}" ${_excluded.has(f.fieldId) ? '' : 'checked'} />
    </li>
  `).join('');

  // Toggle handlers
  list.querySelectorAll('.pr-toggle').forEach(t => {
    t.addEventListener('change', () => {
      const id = t.dataset.toggleId;
      if (t.checked) _excluded.delete(id);
      else           _excluded.add(id);
      t.closest('.preview-row').classList.toggle('excluded', !t.checked);
      updateFillButton(matched);
    });
  });
}

function getSelectedIds(matched) {
  return matched.filter(f => !_excluded.has(f.fieldId)).map(f => f.fieldId);
}

function updateFillButton(matched) {
  const selected = getSelectedIds(matched);
  const btn      = $('btn-autofill');
  btn.disabled   = selected.length === 0;
  $('btn-autofill-label').textContent =
    selected.length === matched.length && selected.length > 0
      ? `Fill ${selected.length} Field${selected.length !== 1 ? 's' : ''}`
      : `Fill Selected (${selected.length})`;
  const countEl = $('btn-field-count');
  countEl.style.display = selected.length > 0 ? 'flex' : 'none';
  countEl.textContent   = selected.length;
}

function showEmptyState() {
  $('empty-state').style.display = 'flex';
}

function showNoProfileState() {
  $('no-profile-state').style.display = 'flex';
}

function hideAllStates() {
  $('empty-state').style.display      = 'none';
  $('no-profile-state').style.display = 'none';
  $('preview-section').style.display  = 'none';
  $('unmatched-section').style.display = 'none';
  $('fill-actions').style.display     = 'none';
  $('no-submit-note').style.display   = 'none';
  $('status-badge').style.display     = 'none';
}

// ─── Inline mapping modal (Feature 5) ────────────────────────────────────────

function openMapModal(label) {
  _mappingTarget = label;
  $('map-field-label').textContent = label;

  const sel = $('map-key-select');
  if (!sel.options.length) {
    sel.innerHTML = MAP_KEYS.map(k =>
      `<option value="${k}">${formatKey(k)}</option>`
    ).join('');
  }
  // Preselect a smart guess based on keywords in the label
  const guess = guessKeyFromLabel(label);
  if (guess) sel.value = guess;

  $('map-modal').style.display = 'flex';
}

function guessKeyFromLabel(label) {
  const l = (label || '').toLowerCase();
  if (l.includes('name'))  return 'fullName';
  if (l.includes('mail'))  return 'email';
  if (l.includes('phone') || l.includes('number')) return 'phone';
  if (l.includes('address')) return 'address1';
  if (l.includes('title') || l.includes('designation')) return 'jobTitle';
  if (l.includes('company') || l.includes('org')) return 'company';
  return null;
}

async function saveMappingFromModal() {
  const key = $('map-key-select').value;
  if (!_mappingTarget || !key) return;

  const res = await sendBg({
    action: 'SAVE_MAPPING',
    label:      _mappingTarget,
    profileKey: key,
  });

  $('map-modal').style.display = 'none';

  if (res.success) {
    showToast(`Mapped "${_mappingTarget}" → ${formatKey(key)}`);
    hideAllStates();
    await runScan();  // rescan — the field should now match
  } else {
    showToast(res.error || 'Could not save mapping', true);
  }
}

// ─── Button listeners ─────────────────────────────────────────────────────────

function attachListeners() {
  // Profile switcher
  $('profile-select').addEventListener('change', onProfileChange);

  // Fill Selected (Feature 4)
  $('btn-autofill').addEventListener('click', async () => {
    if (!_tabId || !_scanResult) return;
    const includeIds = getSelectedIds(_scanResult.matched);

    $('btn-autofill').disabled = true;
    $('btn-autofill-label').textContent = 'Filling…';

    const res = await sendBg({
      action: 'TRIGGER_AUTOFILL',
      tabId:      _tabId,
      includeIds,
    });

    if (res.success) {
      const count = res.filledCount || 0;
      showToast(`✓ Filled ${count} field${count !== 1 ? 's' : ''}`);
      $('btn-autofill-label').textContent = `✓ ${count} Filled`;
      if (res.result) renderScanResult(res.result);
      renderHistoryFooter();

      // Free-tier cap message
      if (res.upgrade?.needed) {
        showToast(res.upgrade.message, true);
      }
    } else {
      showToast(res.error || 'Failed to fill', true);
      $('btn-autofill').disabled = false;
      $('btn-autofill-label').textContent = 'Fill Selected';
    }
  });

  // Cancel (Feature 4): clear highlights and close
  $('btn-cancel').addEventListener('click', async () => {
    if (_tabId) await sendBg({ action: 'CLEAR_HIGHLIGHTS', tabId: _tabId });
    window.close();
  });

  // Select all / none
  $('btn-select-all').addEventListener('click', () => {
    if (!_scanResult) return;
    _excluded.clear();
    renderPreviewRows(_scanResult.matched);
    updateFillButton(_scanResult.matched);
  });
  $('btn-select-none').addEventListener('click', () => {
    if (!_scanResult) return;
    _scanResult.matched.forEach(f => _excluded.add(f.fieldId));
    renderPreviewRows(_scanResult.matched);
    updateFillButton(_scanResult.matched);
  });

  // Rescan
  $('btn-scan').addEventListener('click', async () => {
    hideAllStates();
    await runScan();
  });

  // Overlay
  $('btn-overlay').addEventListener('click', async () => {
    if (!_tabId) return;
    await sendBg({ action: 'SHOW_OVERLAY', tabId: _tabId });
    window.close();
  });

  // Clear
  $('btn-clear').addEventListener('click', async () => {
    if (!_tabId) return;
    await sendBg({ action: 'CLEAR_HIGHLIGHTS', tabId: _tabId });
    hideAllStates();
    _scanResult = null;
    setStatus('empty', 'Cleared', 'Click Rescan to detect fields again');
    showToast('Highlights cleared');
  });

  // Settings / options links
  $('btn-settings').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
    window.close();
  });
  $('btn-open-options').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
    window.close();
  });
  $('btn-setup-profile')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
    window.close();
  });

  // Account banner buttons
  $('btn-activate').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#account') });
    window.close();
  });
  $('btn-relogin').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#account') });
    window.close();
  });

  // Mapping modal
  $('btn-map-cancel').addEventListener('click', () => {
    $('map-modal').style.display = 'none';
  });
  $('btn-map-save').addEventListener('click', saveMappingFromModal);
  $('map-modal').addEventListener('click', (e) => {
    if (e.target === $('map-modal')) $('map-modal').style.display = 'none';
  });
}
