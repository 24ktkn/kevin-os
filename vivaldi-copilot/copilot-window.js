const KEVIN_OS_API = 'https://kevin-os-xr4m.vercel.app';
const DESKTOP_BRIDGE_URL = 'http://127.0.0.1:43127';

const PRESET_EXAMPLES = {
  general: [
    'Summarize what is on this page right now',
    'Scroll down and summarize the top posts or comments here',
    'Click the first video or main result on this page',
  ],
  elentra: [
    'Download the Lecture Slides PDF and Handout from this Elentra module (skip optional readings)',
    'Open the DSSG Case of the Week and download all case PDFs/Word docs',
    'Open the Resources / Slides tab on this Rise 360 module and download every slide deck',
  ],
  shopping: [
    'Find the lowest total CAD price (with shipping) and check coupon checkboxes for this item across Amazon.ca & Best Buy Canada',
    'Check if there are any active coupons or better open-box / RedFlagDeals CAD prices for this product',
    'Compare specs and total CAD price for walking pads under $300 CAD in stock in Canada',
  ],
  download: [
    'Download all PDFs and slide files linked on this page into my selected folder',
    'Find the downloadable syllabus/schedule PDF on this site and save it',
  ],
};

const els = {
  bridgePill: document.getElementById('bridgePill'),
  bridgeText: document.getElementById('bridgeText'),
  targetTitle: document.getElementById('targetTitle'),
  targetUrl: document.getElementById('targetUrl'),
  pickTabBtn: document.getElementById('pickTabBtn'),
  presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
  elentraGrabCard: document.getElementById('elentraGrabCard'),
  grabMatchedText: document.getElementById('grabMatchedText'),
  toggleAutoFileBtn: document.getElementById('toggleAutoFileBtn'),
  grabModuleBtn: document.getElementById('grabModuleBtn'),
  openKevinOsBtn: document.getElementById('openKevinOsBtn'),
  autoFileCard: document.getElementById('autoFileCard'),
  autoFileEnabled: document.getElementById('autoFileEnabled'),
  autoFileFields: document.getElementById('autoFileFields'),
  folderSelect: document.getElementById('folderSelect'),
  customFolderInput: document.getElementById('customFolderInput'),
  openFolderBtn: document.getElementById('openFolderBtn'),
  schoolSyncRow: document.getElementById('schoolSyncRow'),
  ingestKevinOs: document.getElementById('ingestKevinOs'),
  sessionFilterInput: document.getElementById('sessionFilterInput'),
  sessionSelect: document.getElementById('sessionSelect'),
  statusBadge: document.getElementById('statusBadge'),
  goalInput: document.getElementById('goalInput'),
  exampleChips: document.getElementById('exampleChips'),
  startBtn: document.getElementById('startBtn'),
  researchDealsBtn: document.getElementById('researchDealsBtn'),
  flightDeck: document.getElementById('flightDeck'),
  flightStep: document.getElementById('flightStep'),
  flightTimer: document.getElementById('flightTimer'),
  progressBarWrap: document.getElementById('progressBarWrap'),
  progressBarFill: document.getElementById('progressBarFill'),
  flightIntent: document.getElementById('flightIntent'),
  flightMeta: document.getElementById('flightMeta'),
  telemetryRow: document.getElementById('telemetryRow'),
  telLessons: document.getElementById('telLessons'),
  telFiles: document.getElementById('telFiles'),
  telText: document.getElementById('telText'),
  telPanopto: document.getElementById('telPanopto'),
  approvalBanner: document.getElementById('approvalBanner'),
  approvalReason: document.getElementById('approvalReason'),
  approveBtn: document.getElementById('approveBtn'),
  skipApprovalBtn: document.getElementById('skipApprovalBtn'),
  humanBanner: document.getElementById('humanBanner'),
  humanReason: document.getElementById('humanReason'),
  humanResumeBtn: document.getElementById('humanResumeBtn'),
  errorBanner: document.getElementById('errorBanner'),
  errorBody: document.getElementById('errorBody'),
  pauseBtn: document.getElementById('pauseBtn'),
  resumeBtn: document.getElementById('resumeBtn'),
  stopBtn: document.getElementById('stopBtn'),
  researchCard: document.getElementById('researchCard'),
  clearResearchBtn: document.getElementById('clearResearchBtn'),
  researchSummary: document.getElementById('researchSummary'),
  researchRetailers: document.getElementById('researchRetailers'),
  researchCoupons: document.getElementById('researchCoupons'),
  summaryCard: document.getElementById('summaryCard'),
  summaryText: document.getElementById('summaryText'),
  linksCard: document.getElementById('linksCard'),
  linksList: document.getElementById('linksList'),
  downloadsCard: document.getElementById('downloadsCard'),
  downloadsList: document.getElementById('downloadsList'),
  historyCard: document.getElementById('historyCard'),
  historyList: document.getElementById('historyList'),
  steerQueueBadge: document.getElementById('steerQueueBadge'),
  steerInput: document.getElementById('steerInput'),
  micBtn: document.getElementById('micBtn'),
  steerSendBtn: document.getElementById('steerSendBtn'),
};

let currentPreset = 'general';
let availableFolders = [];
let allSessions = [];
let bridgeOnline = false;
let recognition = null;
let isListening = false;
let latestTabUrl = '';
let latestTabTitle = '';
let lastAutoMatchedUrl = '';
let userManuallyPickedSession = false;
let forceShowAutoFile = false;

function isSchoolTabUrl(url = '') {
  return /elentra\.schulich\.uwo\.ca|panopto\.com|rise\.articulate|\/object\/|owl\.uwo\.ca/i.test(String(url || ''));
}

function normalizeTitleTokens(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/\(\s*\d+\s*(?:min|mins|minutes?)\s*\)/gi, ' ')
    .replace(/\b(elentra|schulich|western|uwo|articulate|rise|module|online|lecture|overview|slides|panopto)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function findBestSessionMatch(url = '', title = '') {
  if (!Array.isArray(allSessions) || allSessions.length === 0) return null;
  const evMatch = String(url || '').match(/events\?[^#]*\bid=(\d+)/i);
  if (evMatch) {
    const idNeedle = `id=${evMatch[1]}`;
    const exact = allSessions.find((s) => String(s.elentra_url || '').includes(idNeedle));
    if (exact) return exact;
  }
  const qTokens = Array.from(new Set(normalizeTitleTokens(title)));
  if (qTokens.length === 0) return null;

  let best = null;
  let bestScore = 0;
  for (const s of allSessions) {
    const sTokens = Array.from(new Set(normalizeTitleTokens(s.title || '')));
    if (sTokens.length === 0) continue;
    let hits = 0;
    for (const t of sTokens) {
      if (qTokens.includes(t)) hits += 1;
    }
    const recall = hits / sTokens.length;
    const precision = hits / Math.max(1, qTokens.length);
    const score = recall * 0.72 + precision * 0.28;
    if (hits >= 2 && score > bestScore) {
      bestScore = score;
      best = s;
    } else if (sTokens.length === 1 && hits === 1 && recall === 1 && score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return bestScore >= 0.45 ? best : null;
}

function selectFolderForCategory(cat = 'lecture', sess = null) {
  if (!availableFolders.length) return;
  const titleStr = String(sess?.title || '');
  const hasTimedMins = /\(\s*\d{1,3}\s*(?:minutes?|mins?)\s*\)/i.test(titleStr);
  const isAnatomy =
    cat === 'anatomy' ||
    /\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(titleStr) ||
    (Array.isArray(sess?.tags) && sess.tags.some((t) => /^anatomy$/i.test(String(t || ''))));
  // Timed Anatomy Online Modules default to Lecture Slides (and auto-route Mini-Text PDF Notes to Anatomy!)
  // Scheduled in-class Anatomy labs/sessions (no bracketed minutes) default to Anatomy.
  const targetCat = isAnatomy && !hasTimedMins ? 'anatomy' : cat === 'module' ? 'lecture' : cat;
  const folder = availableFolders.find((f) => f.semester === 'winter-2027' && f.category === targetCat)
    || availableFolders.find((f) => f.semester === 'winter-2027' && f.category === 'lecture');
  if (folder && els.folderSelect.value !== folder.path) {
    els.folderSelect.value = folder.path;
  }
}

function updateGrabCardVisibility() {
  const onSchool = isSchoolTabUrl(latestTabUrl);
  const showGrab = currentPreset === 'elentra' || onSchool;
  els.elentraGrabCard.classList.toggle('hidden', !showGrab);

  const showAutoFile = currentPreset === 'elentra' || currentPreset === 'download' || forceShowAutoFile;
  els.autoFileCard.classList.toggle('hidden', !showAutoFile);
  els.schoolSyncRow.classList.toggle('hidden', !(currentPreset === 'elentra' || onSchool || forceShowAutoFile));

  const sessId = els.sessionSelect.value || '';
  const sessMatch = allSessions.find((s) => s.id === sessId);
  if (sessMatch) {
    const wk = sessMatch.week_number ? `Wk ${sessMatch.week_number}` : 'Hub';
    els.grabMatchedText.textContent = `✓ Card: [${wk}] ${sessMatch.title}`;
    els.grabMatchedText.title = sessMatch.title;
  } else {
    els.grabMatchedText.textContent = 'Auto-match card on Grab (or pick manually)';
    els.grabMatchedText.title = '';
  }
}

function maybeAutoMatchSession() {
  if (latestTabUrl && latestTabUrl !== lastAutoMatchedUrl) {
    lastAutoMatchedUrl = latestTabUrl;
    userManuallyPickedSession = false;
  }
  if (!userManuallyPickedSession && allSessions.length > 0 && (isSchoolTabUrl(latestTabUrl) || currentPreset === 'elentra')) {
    const matched = findBestSessionMatch(latestTabUrl, latestTabTitle);
    if (matched) {
      const prevSession = els.sessionSelect.value;
      const prevFolder = els.folderSelect.value;
      if (!Array.from(els.sessionSelect.options).some((o) => o.value === matched.id)) {
        renderSessionOptions('');
      }
      els.sessionSelect.value = matched.id;
      selectFolderForCategory(matched.category || 'lecture', matched);
      if (prevSession !== els.sessionSelect.value || prevFolder !== els.folderSelect.value) {
        pushAutoFileConfig();
      }
    }
  }
  updateGrabCardVisibility();
}

function rpc(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => resolve(resp || {}));
  });
}

function getSelectedAutoFileConfig() {
  const val = els.folderSelect.value;
  let targetFolderPath = val;
  let targetFolderLabel = val;
  let folderCategory = 'lecture';
  let semesterTerm = 'winter-2027';

  if (val === '__custom__') {
    targetFolderPath = els.customFolderInput.value.trim();
    targetFolderLabel = targetFolderPath || 'Custom folder';
    folderCategory = 'lecture';
  } else {
    const match = availableFolders.find((f) => f.path === val);
    if (match) {
      targetFolderPath = match.path;
      targetFolderLabel = match.label;
      folderCategory = match.category || 'lecture';
      semesterTerm = match.semester || 'winter-2027';
    }
  }

  const sessId = els.sessionSelect.value || '';
  const sessMatch = allSessions.find((s) => s.id === sessId);
  const onSchool = isSchoolTabUrl(latestTabUrl);

  return {
    enabled: Boolean(els.autoFileEnabled.checked && (currentPreset === 'elentra' || currentPreset === 'download' || onSchool)),
    targetFolderPath,
    targetFolderLabel,
    folderCategory: sessMatch?.category || folderCategory,
    semesterTerm,
    sessionId: sessId,
    sessionTitle: sessMatch?.title || '',
    ingestToKevinOs: Boolean(els.ingestKevinOs.checked && (currentPreset === 'elentra' || onSchool)),
  };
}

function pushAutoFileConfig() {
  void rpc({ type: 'COPILOT_UPDATE_AUTOFILE', config: getSelectedAutoFileConfig() });
}

function renderExampleChips() {
  const list = PRESET_EXAMPLES[currentPreset] || PRESET_EXAMPLES.general;
  els.exampleChips.innerHTML = '';
  for (const text of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = text.length > 52 ? `${text.slice(0, 50)}…` : text;
    btn.title = text;
    btn.addEventListener('click', () => {
      els.goalInput.value = text;
      els.goalInput.focus();
    });
    els.exampleChips.appendChild(btn);
  }
}

function setPreset(preset) {
  currentPreset = preset;
  els.presetBtns.forEach((b) => b.classList.toggle('active', b.dataset.preset === preset));
  els.researchDealsBtn.classList.toggle('hidden', preset !== 'shopping');
  if (preset !== 'elentra') forceShowAutoFile = false;

  if (preset === 'general') {
    els.goalInput.placeholder =
      'Ask anything or tell Co-Pilot what to do on this tab (e.g. "Click the 2nd YouTube video", "Scroll Reddit & summarize top comments", "What is this page saying?")...';
  } else if (preset === 'shopping') {
    els.goalInput.placeholder =
      'Enter what you want to buy or compare (e.g. "Walking pad with incline under $300 CAD" or "Sony WH-1000XM5 Canada deals + coupons")...';
  } else if (preset === 'download') {
    els.goalInput.placeholder =
      'Tell Co-Pilot which files to find and download into your chosen folder...';
  } else {
    els.goalInput.placeholder =
      'For Elentra/Rise/Panopto modules, click the green ⚡ 1-Click Grab button above (0 AI quota!) — or type a custom AI instruction here.';
  }

  renderExampleChips();
  updateGrabCardVisibility();
  pushAutoFileConfig();
}

async function checkDesktopBridge() {
  try {
    const res = await fetch(`${DESKTOP_BRIDGE_URL}/health`, { cache: 'no-store' });
    const data = await res.json();
    if (res.ok && data?.ok) {
      bridgeOnline = true;
      els.bridgePill.className = 'pill pill-live';
      els.bridgeText.textContent = 'Desktop Bridge Live';
      await loadBridgeFolders();
      return;
    }
  } catch {
    // offline
  }
  bridgeOnline = false;
  els.bridgePill.className = 'pill pill-warn';
  els.bridgeText.textContent = 'Desktop Bridge Offline';
  els.folderSelect.innerHTML = `
    <option value="">Downloads (start Kevin-OS Desktop for auto-filing)</option>
    <option value="__custom__">Custom Windows folder path...</option>
  `;
}

async function loadBridgeFolders() {
  try {
    const res = await fetch(`${DESKTOP_BRIDGE_URL}/folders`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data?.folders)) return;
    availableFolders = data.folders;
    const prev = els.folderSelect.value;
    els.folderSelect.innerHTML = '';

    for (const f of availableFolders) {
      const opt = document.createElement('option');
      opt.value = f.path;
      opt.textContent = f.label;
      els.folderSelect.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = '✏️ Custom Windows folder path...';
    els.folderSelect.appendChild(customOpt);

    if (prev && Array.from(els.folderSelect.options).some((o) => o.value === prev)) {
      els.folderSelect.value = prev;
    } else if (availableFolders.length > 0) {
      els.folderSelect.value = availableFolders[0].path;
    }
    pushAutoFileConfig();
  } catch {
    // ignore
  }
}

async function loadSchoolSessions() {
  try {
    const res = await fetch(`${KEVIN_OS_API}/api/school/sessions?semester=winter-2027`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data?.sessions)) return;
    allSessions = data.sessions.filter((s) => s.title);
    renderSessionOptions('');
    maybeAutoMatchSession();
  } catch {
    // ignore
  }
}

function renderSessionOptions(filterText) {
  const q = String(filterText || '').trim().toLowerCase();
  const prev = els.sessionSelect.value;
  els.sessionSelect.innerHTML = '<option value="">(Auto-match lecture card by file name)</option>';
  const filtered = allSessions
    .filter((s) => {
      if (!q) return true;
      const hay = `w${s.week_number || 0} ${s.block_name || ''} ${s.title || ''} ${s.category || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .slice(0, 80);

  for (const s of filtered) {
    const opt = document.createElement('option');
    opt.value = s.id;
    const wk = s.week_number ? `Wk ${s.week_number}` : 'Hub';
    opt.textContent = `[${wk}] ${s.title.slice(0, 68)}`;
    els.sessionSelect.appendChild(opt);
  }
  if (prev && Array.from(els.sessionSelect.options).some((o) => o.value === prev)) {
    els.sessionSelect.value = prev;
  }
}

function formatElapsedClock(sec = 0) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `⏱ ${m}:${rem}`;
}

function formatShortClock(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function renderState(st) {
  if (!st) return;

  els.targetTitle.textContent = st.targetTabTitle || 'No Vivaldi tab locked yet';
  els.targetUrl.textContent = st.targetTabUrl || 'Click "Pick Tab" to lock onto your active Vivaldi tab';

  latestTabUrl = st.targetTabUrl || '';
  latestTabTitle = st.targetTabTitle || '';
  if (st.autoFileConfig?.sessionId && !userManuallyPickedSession && els.sessionSelect.value !== st.autoFileConfig.sessionId) {
    if (Array.from(els.sessionSelect.options).some((o) => o.value === st.autoFileConfig.sessionId)) {
      els.sessionSelect.value = st.autoFileConfig.sessionId;
    }
  }
  maybeAutoMatchSession();

  const status = st.status || 'idle';
  els.statusBadge.textContent = status.replace('_', ' ').toUpperCase();
  els.statusBadge.className = `status-badge status-${status}`;

  const activeRun = ['running', 'paused', 'confirm', 'need_human', 'error'].includes(status);
  els.flightDeck.classList.toggle('hidden', !activeRun);
  els.startBtn.disabled = status === 'running';
  els.grabModuleBtn.disabled = status === 'running';

  if (activeRun) {
    const gp = st.grabProgress;
    if (gp && st.lastEngine === 'zero_quota_grabber') {
      els.flightStep.textContent = `Phase ${gp.phase}/${gp.totalPhases} · ${gp.phaseLabel} · ${gp.percent}%`;
      els.progressBarWrap.classList.remove('hidden');
      els.progressBarFill.style.width = `${Math.max(2, Math.min(100, gp.percent || 0))}%`;

      const m = gp.metrics || {};
      els.telemetryRow.classList.remove('hidden');
      els.telLessons.textContent = `📄 Lessons ${m.lessonsDone || 0}/${m.lessonsTotal || 1}`;
      els.telLessons.classList.toggle('tel-active', (m.lessonsDone || 0) > 0);
      els.telFiles.textContent = `📎 Files ${m.filesSaved || 0}/${m.filesFound || 0}`;
      els.telFiles.classList.toggle('tel-active', (m.filesSaved || 0) > 0);
      els.telText.textContent = m.textSaved
        ? `📝 Text ${(m.textChars / 1000).toFixed(1)}k ✓`
        : m.textChars > 0
        ? `📝 Text ${(m.textChars / 1000).toFixed(1)}k`
        : '📝 Text —';
      els.telText.classList.toggle('tel-active', Boolean(m.textSaved));
      els.telPanopto.textContent = `🎬 Panopto ${m.panoptoSaved || 0}/${m.panoptoFound || 0}`;
      els.telPanopto.classList.toggle('tel-active', (m.panoptoSaved || 0) > 0);
    } else {
      els.flightStep.textContent = `Step ${st.stepCount || 0} · ${status.replace('_', ' ')}`;
      els.progressBarWrap.classList.add('hidden');
      els.telemetryRow.classList.add('hidden');
    }

    els.flightTimer.textContent = formatElapsedClock(st.elapsedSec || 0);
    els.flightIntent.textContent = st.lastIntent || 'Working...';
    const engineLabel =
      st.lastEngine === 'zero_quota_grabber'
        ? '⚡ Zero-Quota Vivaldi Grabber'
        : st.lastEngine === 'native_computer_use'
        ? 'Gemini Computer Use'
        : 'Gemini Vision SoM';
    els.flightMeta.textContent = [st.lastThought, st.lastModel ? `${engineLabel} (${st.lastModel})` : '']
      .filter(Boolean)
      .join(' · ');

    els.pauseBtn.classList.toggle('hidden', status !== 'running');
    els.resumeBtn.classList.toggle('hidden', status === 'running' || status === 'confirm');

    const isConfirm = status === 'confirm' && st.pendingDecision;
    els.approvalBanner.classList.toggle('hidden', !isConfirm);
    if (isConfirm) {
      els.approvalReason.textContent =
        st.pendingDecision.approvalReason || st.pendingDecision.intent || 'Please confirm this action.';
    }

    const isHuman = status === 'need_human';
    els.humanBanner.classList.toggle('hidden', !isHuman);
    if (isHuman) {
      els.humanReason.textContent =
        st.needHumanReason || 'Complete the login, Duo 2FA, or CAPTCHA directly in Vivaldi, then click Resume.';
    }

    const isErr = status === 'error' && st.errorMessage;
    els.errorBanner.classList.toggle('hidden', !isErr);
    if (isErr) els.errorBody.textContent = st.errorMessage;
  }

  // Steering queue indicator
  const qCount = Array.isArray(st.steeringQueue) ? st.steeringQueue.length : st.steeringQueueCount || 0;
  if (qCount > 0) {
    els.steerQueueBadge.classList.remove('hidden');
    els.steerQueueBadge.textContent = `⚡ ${qCount} live steering correction${qCount > 1 ? 's' : ''} queued for the very next step`;
  } else {
    els.steerQueueBadge.classList.add('hidden');
  }

  // Final Summary
  if (st.summary) {
    els.summaryCard.classList.remove('hidden');
    els.summaryText.textContent = st.summary;
  } else {
    els.summaryCard.classList.add('hidden');
  }

  // Extracted Links / Comparison Table
  const links = Array.isArray(st.extractedLinks) ? st.extractedLinks : [];
  els.linksCard.classList.toggle('hidden', links.length === 0);
  if (links.length > 0) {
    els.linksList.innerHTML = '';
    for (const lnk of links) {
      const row = document.createElement('div');
      row.className = 'item-row';
      const main = document.createElement('div');
      main.className = 'item-main';
      main.innerHTML = `
        <div class="item-title"></div>
        <div class="item-sub"></div>
      `;
      main.querySelector('.item-title').textContent = lnk.label || lnk.url || 'Link';
      const subParts = [];
      if (lnk.price) subParts.push(lnk.price);
      if (lnk.coupon) subParts.push(`Coupon: ${lnk.coupon}`);
      if (lnk.notes) subParts.push(lnk.notes);
      main.querySelector('.item-sub').textContent = subParts.join(' · ') || lnk.url || '';

      row.appendChild(main);
      if (lnk.url && /^https?:\/\//i.test(lnk.url)) {
        const openBtn = document.createElement('button');
        openBtn.className = 'btn btn-ghost btn-sm';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', () => {
          void rpc({ type: 'COPILOT_OPEN_URL', url: lnk.url, newTab: true });
        });
        row.appendChild(openBtn);
      }
      els.linksList.appendChild(row);
    }
  }

  // Auto-Filed Downloads
  const dls = Array.isArray(st.filedDownloads) ? st.filedDownloads : [];
  els.downloadsCard.classList.toggle('hidden', dls.length === 0);
  if (dls.length > 0) {
    els.downloadsList.innerHTML = '';
    for (const dl of dls.slice(0, 12)) {
      const row = document.createElement('div');
      row.className = 'item-row';
      const main = document.createElement('div');
      main.className = 'item-main';

      const titleEl = document.createElement('div');
      titleEl.className = 'item-title';
      titleEl.textContent = dl.sizeLabel ? `${dl.fileName} (${dl.sizeLabel})` : dl.fileName;

      const subEl = document.createElement('div');
      subEl.className = 'item-sub';
      subEl.textContent = `→ ${dl.folderLabel || dl.destPath}${dl.error ? ` (${dl.error})` : ''}`;

      const badges = document.createElement('div');
      if (dl.status === 'filed') {
        const b1 = document.createElement('span');
        b1.className = 'badge-inline badge-green';
        b1.textContent = '✓ OneDrive Saved';
        badges.appendChild(b1);
      }
      if (dl.ingested) {
        const b2 = document.createElement('span');
        b2.className = 'badge-inline badge-cyan';
        b2.textContent = `☁️ Drive + Vault${dl.slideCount ? ` (${dl.slideCount} slides)` : ''}`;
        badges.appendChild(b2);
      } else if (dl.syncStage) {
        const bSync = document.createElement('span');
        bSync.className = 'badge-inline badge-amber';
        bSync.textContent = `⏳ ${dl.syncStage}`;
        badges.appendChild(bSync);
      }

      main.appendChild(titleEl);
      main.appendChild(subEl);
      main.appendChild(badges);
      row.appendChild(main);

      if (bridgeOnline && dl.destPath) {
        const openBtn = document.createElement('button');
        openBtn.className = 'btn btn-ghost btn-sm';
        openBtn.textContent = '📂';
        openBtn.title = 'Open containing folder';
        openBtn.addEventListener('click', () => {
          const folder = dl.destPath.replace(/[\\/][^\\/]+$/, '');
          void fetch(`${DESKTOP_BRIDGE_URL}/open-folder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folderPath: folder }),
          });
        });
        row.appendChild(openBtn);
      }

      els.downloadsList.appendChild(row);
    }
  }

  // Timeline
  const hist = Array.isArray(st.history) ? st.history : [];
  els.historyCard.classList.toggle('hidden', hist.length === 0);
  if (hist.length > 0) {
    els.historyList.innerHTML = '';
    for (const h of [...hist].reverse().slice(0, 18)) {
      const item = document.createElement('div');
      item.className = `step-row${h.intent === 'User live correction' ? ' steer-row' : ''}`;
      const head = document.createElement('div');
      head.className = 'step-head';
      const tsPrefix = h.ts ? `${formatShortClock(h.ts)} · ` : '';
      head.textContent = h.intent === 'User live correction' ? `${tsPrefix}⚡ Live Steering` : `${tsPrefix}${h.intent}`;
      const sub = document.createElement('div');
      sub.className = 'step-sub';
      sub.textContent = `${h.actionSummary || ''}${h.result && h.result !== 'OK' ? ` — ${h.result}` : ''}`;
      item.appendChild(head);
      item.appendChild(sub);
      els.historyList.appendChild(item);
    }
  }
}

async function runShoppingResearch() {
  const query = els.goalInput.value.trim();
  if (!query) {
    els.goalInput.focus();
    return;
  }
  els.researchDealsBtn.disabled = true;
  els.researchDealsBtn.textContent = '⏳ Researching...';
  try {
    const res = await fetch(`${KEVIN_OS_API}/api/ai/computer-use`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'shopping_research', query }),
    });
    const data = await res.json();
    if (!res.ok || !data?.success || !data?.research) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    const r = data.research;
    els.researchCard.classList.remove('hidden');
    els.researchSummary.textContent = r.summary || '';
    els.researchRetailers.innerHTML = '';

    for (const store of r.retailers || []) {
      const row = document.createElement('div');
      row.className = 'item-row';
      const main = document.createElement('div');
      main.className = 'item-main';
      const t = document.createElement('div');
      t.className = 'item-title';
      t.textContent = store.name;
      const s = document.createElement('div');
      s.className = 'item-sub';
      s.textContent = store.whyCheck || store.searchUrl;
      main.appendChild(t);
      main.appendChild(s);
      row.appendChild(main);

      if (store.searchUrl && /^https?:\/\//i.test(store.searchUrl)) {
        const huntBtn = document.createElement('button');
        huntBtn.className = 'btn btn-cyan btn-sm';
        huntBtn.textContent = 'Open & Hunt';
        huntBtn.addEventListener('click', async () => {
          await rpc({ type: 'COPILOT_OPEN_URL', url: store.searchUrl, newTab: false });
          const huntGoal = `On ${store.name}, find the best in-stock CAD price, shipping cost, seller rating, and any clickable coupon/promo for: ${query}. Do NOT checkout — summarize the top 2-3 options with links & total CAD prices.`;
          els.goalInput.value = huntGoal;
          const resp = await rpc({
            type: 'COPILOT_START',
            goal: huntGoal,
            preset: 'shopping',
            autoFileConfig: getSelectedAutoFileConfig(),
          });
          if (resp?.state) renderState(resp.state);
        });
        row.appendChild(huntBtn);
      }
      els.researchRetailers.appendChild(row);
    }

    els.researchCoupons.innerHTML = '';
    for (const c of r.couponIdeas || []) {
      const badge = document.createElement('span');
      badge.className = 'badge-inline badge-amber';
      badge.textContent = `🎟️ ${c.code} (${c.where})`;
      badge.title = c.note || '';
      els.researchCoupons.appendChild(badge);
    }
  } catch (err) {
    els.researchCard.classList.remove('hidden');
    els.researchSummary.textContent = `Research failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    els.researchDealsBtn.disabled = false;
    els.researchDealsBtn.textContent = '🔍 Research Deals';
  }
}

function sendSteering() {
  const note = els.steerInput.value.trim();
  if (!note) return;
  els.steerInput.value = '';
  void rpc({ type: 'COPILOT_STEER', note, resumeIfPaused: true }).then((resp) => {
    if (resp?.state) renderState(resp.state);
  });
}

function toggleVoiceSteering() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    els.steerInput.placeholder = 'Voice mic unavailable in this window — type your correction here...';
    return;
  }
  if (isListening && recognition) {
    recognition.stop();
    return;
  }
  recognition = new SpeechRec();
  recognition.lang = 'en-CA';
  recognition.interimResults = true;
  recognition.continuous = false;

  recognition.onstart = () => {
    isListening = true;
    els.micBtn.classList.add('mic-listening');
    els.micBtn.textContent = '🔴';
  };
  recognition.onresult = (event) => {
    let transcript = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      transcript += event.results[i][0].transcript;
    }
    els.steerInput.value = transcript.trim();
    if (event.results[event.results.length - 1]?.isFinal && transcript.trim()) {
      sendSteering();
    }
  };
  recognition.onerror = () => {
    isListening = false;
    els.micBtn.classList.remove('mic-listening');
    els.micBtn.textContent = '🎙️';
  };
  recognition.onend = () => {
    isListening = false;
    els.micBtn.classList.remove('mic-listening');
    els.micBtn.textContent = '🎙️';
  };
  recognition.start();
}

// Wire up UI events
els.bridgePill.addEventListener('click', () => void checkDesktopBridge());
els.pickTabBtn.addEventListener('click', () => {
  void rpc({ type: 'COPILOT_PICK_ACTIVE_TAB' }).then((r) => renderState(r?.state));
});

els.presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => setPreset(btn.dataset.preset));
});

els.autoFileEnabled.addEventListener('change', () => {
  els.autoFileFields.classList.toggle('hidden', !els.autoFileEnabled.checked);
  pushAutoFileConfig();
});

els.folderSelect.addEventListener('change', () => {
  els.customFolderInput.classList.toggle('hidden', els.folderSelect.value !== '__custom__');
  pushAutoFileConfig();
});
els.customFolderInput.addEventListener('input', () => pushAutoFileConfig());
els.ingestKevinOs.addEventListener('change', () => pushAutoFileConfig());
els.sessionFilterInput.addEventListener('input', (e) => renderSessionOptions(e.target.value));
els.sessionSelect.addEventListener('change', () => {
  userManuallyPickedSession = Boolean(els.sessionSelect.value);
  const sessMatch = allSessions.find((s) => s.id === els.sessionSelect.value);
  if (sessMatch?.category) selectFolderForCategory(sessMatch.category, sessMatch);
  updateGrabCardVisibility();
  pushAutoFileConfig();
});

els.toggleAutoFileBtn.addEventListener('click', () => {
  forceShowAutoFile = !forceShowAutoFile;
  updateGrabCardVisibility();
  if (forceShowAutoFile) els.sessionFilterInput.focus();
});

els.grabModuleBtn.addEventListener('click', () => {
  void rpc({
    type: 'COPILOT_GRAB_ELENTRA',
    autoFileConfig: getSelectedAutoFileConfig(),
  }).then((r) => renderState(r?.state));
});

els.openKevinOsBtn.addEventListener('click', () => {
  void rpc({ type: 'COPILOT_OPEN_URL', url: `${KEVIN_OS_API}/school`, newTab: true });
});

els.openFolderBtn.addEventListener('click', () => {
  const cfg = getSelectedAutoFileConfig();
  if (!cfg.targetFolderPath || !bridgeOnline) return;
  void fetch(`${DESKTOP_BRIDGE_URL}/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath: cfg.targetFolderPath }),
  });
});

function launchGoalFromInput() {
  const goal = els.goalInput.value.trim();
  if (!goal) {
    els.goalInput.focus();
    return;
  }
  void rpc({
    type: 'COPILOT_START',
    goal,
    preset: currentPreset,
    autoFileConfig: getSelectedAutoFileConfig(),
  }).then((r) => renderState(r?.state));
}

els.startBtn.addEventListener('click', launchGoalFromInput);
els.goalInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (!els.startBtn.disabled) launchGoalFromInput();
  }
});

els.researchDealsBtn.addEventListener('click', () => void runShoppingResearch());
els.clearResearchBtn.addEventListener('click', () => els.researchCard.classList.add('hidden'));

els.pauseBtn.addEventListener('click', () => void rpc({ type: 'COPILOT_PAUSE' }).then((r) => renderState(r?.state)));
els.resumeBtn.addEventListener('click', () => void rpc({ type: 'COPILOT_RESUME' }).then((r) => renderState(r?.state)));
els.humanResumeBtn.addEventListener('click', () => void rpc({ type: 'COPILOT_RESUME' }).then((r) => renderState(r?.state)));
els.stopBtn.addEventListener('click', () => void rpc({ type: 'COPILOT_STOP' }).then((r) => renderState(r?.state)));
els.approveBtn.addEventListener('click', () => void rpc({ type: 'COPILOT_APPROVE' }).then((r) => renderState(r?.state)));
els.skipApprovalBtn.addEventListener('click', () =>
  void rpc({ type: 'COPILOT_SKIP_APPROVAL' }).then((r) => renderState(r?.state))
);

els.steerSendBtn.addEventListener('click', sendSteering);
els.steerInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    sendSteering();
  }
});
els.micBtn.addEventListener('click', toggleVoiceSteering);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'COPILOT_STATE' && msg.state) {
    renderState(msg.state);
  } else if (msg?.type === 'COPILOT_TICK' && typeof msg.elapsedSec === 'number') {
    els.flightTimer.textContent = formatElapsedClock(msg.elapsedSec);
  }
});

// Initialize
setPreset('general');
void checkDesktopBridge();
void loadSchoolSessions();
void rpc({ type: 'COPILOT_GET_STATE' }).then((r) => renderState(r?.state));
