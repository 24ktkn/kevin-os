const KEVIN_OS_API = 'https://kevin-os-xr4m.vercel.app';
const DESKTOP_BRIDGE_URL = 'http://127.0.0.1:43127';

const PRESET_EXAMPLES = {
  kevin_os: [
    'What is on my calendar, tasks, and Anki due count today?',
    'What has my sleep average and HRV been this week?',
    'Summarize my latest emails from Schulich',
    'What do my Cardiology notes say about cardiac electrical physiology?',
  ],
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
  injectMemoryBtn: document.getElementById('injectMemoryBtn'),
  saveHighlightBtn: document.getElementById('saveHighlightBtn'),
  openMemoryWorldBtn: document.getElementById('openMemoryWorldBtn'),
  saveHighlightCard: document.getElementById('saveHighlightCard'),
  closeSaveHighlightBtn: document.getElementById('closeSaveHighlightBtn'),
  hlTitleInput: document.getElementById('hlTitleInput'),
  hlContentInput: document.getElementById('hlContentInput'),
  hlTopicSelect: document.getElementById('hlTopicSelect'),
  confirmSaveHighlightBtn: document.getElementById('confirmSaveHighlightBtn'),
  memoryToastBar: document.getElementById('memoryToastBar'),
  presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
  kevinOsPanel: document.getElementById('kevinOsPanel'),
  osModeFullBtn: document.getElementById('osModeFullBtn'),
  osModeVaultBtn: document.getElementById('osModeVaultBtn'),
  osLiveVoiceBtn: document.getElementById('osLiveVoiceBtn'),
  osSpeakToggleBtn: document.getElementById('osSpeakToggleBtn'),
  osIncludeTabContext: document.getElementById('osIncludeTabContext'),
  osVoiceStrip: document.getElementById('osVoiceStrip'),
  osVoiceStatus: document.getElementById('osVoiceStatus'),
  osStopSpeakBtn: document.getElementById('osStopSpeakBtn'),
  osChatFeed: document.getElementById('osChatFeed'),
  elentraGrabCard: document.getElementById('elentraGrabCard'),
  grabModeTabBtn: document.getElementById('grabModeTabBtn'),
  grabModeWeekBtn: document.getElementById('grabModeWeekBtn'),
  grabTabPanel: document.getElementById('grabTabPanel'),
  grabWeekPanel: document.getElementById('grabWeekPanel'),
  grabMatchedText: document.getElementById('grabMatchedText'),
  toggleAutoFileBtn: document.getElementById('toggleAutoFileBtn'),
  grabModuleBtn: document.getElementById('grabModuleBtn'),
  openKevinOsBtn: document.getElementById('openKevinOsBtn'),
  batchWeekSelect: document.getElementById('batchWeekSelect'),
  refreshWeeksBtn: document.getElementById('refreshWeeksBtn'),
  batchFilterSelect: document.getElementById('batchFilterSelect'),
  batchToggleAllBtn: document.getElementById('batchToggleAllBtn'),
  batchSessionChecklist: document.getElementById('batchSessionChecklist'),
  grabWeekBtn: document.getElementById('grabWeekBtn'),
  openKevinOsWeekBtn: document.getElementById('openKevinOsWeekBtn'),
  batchQueueCard: document.getElementById('batchQueueCard'),
  batchQueueCount: document.getElementById('batchQueueCount'),
  batchQueueList: document.getElementById('batchQueueList'),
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
let osAssistantMode = 'os'; // 'os' | 'vault'
let osChatHistory = [];
let osAsking = false;
let osLiveVoice = false;
let osSpeakReplies = true;
let osVoiceRec = null;
let osSpeaking = false;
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
let grabSubMode = 'tab'; // 'tab' | 'week'
let userPickedGrabMode = false;
let batchCheckedIds = new Set();
let lastRenderedStatus = 'idle';

function isDirectSchoolModuleUrl(url = '') {
  return /elentra\.schulich\.uwo\.ca|panopto\.com|rise\.articulate|\/object\/|owl\.uwo\.ca/i.test(String(url || ''));
}

function isSchoolTabUrl(url = '') {
  return isDirectSchoolModuleUrl(url) || /kevin-os-xr4m\.vercel\.app/i.test(String(url || ''));
}

const CAT_ICON = {
  module: '💻',
  lecture: '🎓',
  anatomy: '🦴',
  dssg: '👥',
  isgl: '🔬',
  clinical_skills: '🩺',
  practice: '📝',
  reading: '📖',
  assignment: '📋',
};

function setGrabSubMode(mode, byUser = false) {
  grabSubMode = mode === 'week' ? 'week' : 'tab';
  if (byUser) userPickedGrabMode = true;
  els.grabModeTabBtn.classList.toggle('active', grabSubMode === 'tab');
  els.grabModeWeekBtn.classList.toggle('active', grabSubMode === 'week');
  els.grabTabPanel.classList.toggle('hidden', grabSubMode !== 'tab');
  els.grabWeekPanel.classList.toggle('hidden', grabSubMode !== 'week');
}

function getWeeksSummaryList() {
  const byWk = new Map();
  for (const s of allSessions) {
    const wk = Number(s.week_number || 0);
    if (wk <= 0 || !s.elentra_url) continue;
    let entry = byWk.get(wk);
    if (!entry) {
      entry = {
        weekNumber: wk,
        block: s.block_short_code || s.block_name || 'Cardio',
        range: s.week_range_label || '',
        weekMonday: s.week_monday || '',
        sessions: [],
      };
      byWk.set(wk, entry);
    }
    entry.sessions.push(s);
  }
  return Array.from(byWk.values()).sort((a, b) => a.weekNumber - b.weekNumber);
}

function pickDefaultWeekNumber(weeks) {
  if (!weeks.length) return '';
  const todayIso = new Date().toISOString().slice(0, 10);
  // Find active week containing today, or nearest upcoming week (defaults to Week 1 before term starts!)
  for (const w of weeks) {
    if (w.weekMonday && todayIso >= w.weekMonday) {
      const endDate = new Date(`${w.weekMonday}T00:00:00Z`);
      endDate.setUTCDate(endDate.getUTCDate() + 6);
      if (todayIso <= endDate.toISOString().slice(0, 10)) {
        return String(w.weekNumber);
      }
    }
  }
  const upcoming = weeks.find((w) => w.weekMonday && w.weekMonday >= todayIso);
  return String((upcoming || weeks[0]).weekNumber);
}

function populateBatchWeeksDropdown() {
  const weeks = getWeeksSummaryList();
  const prev = els.batchWeekSelect.value;
  els.batchWeekSelect.innerHTML = '';
  if (weeks.length === 0) {
    els.batchWeekSelect.innerHTML = '<option value="">No Winter 2027 weeks loaded</option>';
    renderBatchChecklist(true);
    return;
  }
  for (const w of weeks) {
    const missingCount = w.sessions.filter((s) => (s.material_count || 0) < 2).length;
    const opt = document.createElement('option');
    opt.value = String(w.weekNumber);
    opt.textContent = `Wk ${w.weekNumber} · ${w.block}${w.range ? ` (${w.range})` : ''} · ${missingCount}/${w.sessions.length} need files`;
    els.batchWeekSelect.appendChild(opt);
  }
  if (prev && weeks.some((w) => String(w.weekNumber) === prev)) {
    els.batchWeekSelect.value = prev;
  } else {
    els.batchWeekSelect.value = pickDefaultWeekNumber(weeks);
  }
  renderBatchChecklist(true);
}

function getSelectedWeekSessions() {
  const wkNum = parseInt(els.batchWeekSelect.value || '0', 10);
  if (!wkNum) return [];
  return allSessions.filter((s) => Number(s.week_number || 0) === wkNum && Boolean(s.elentra_url));
}

function sessionMatchesBatchScope(s, scope) {
  const cnt = Number(s.material_count || 0);
  if (scope === 'empty_only') return cnt === 0;
  if (scope === 'incomplete_files') return cnt < 2;
  if (scope === 'modules_only') {
    return (
      s.category === 'module' ||
      s.category === 'anatomy' ||
      /\(\s*\d{1,3}\s*(?:minutes?|mins?)\s*\)/i.test(s.title || '')
    );
  }
  return true;
}

function updateGrabWeekButtonLabel() {
  const wkNum = els.batchWeekSelect.value || '?';
  const count = batchCheckedIds.size;
  els.grabWeekBtn.textContent =
    count > 0 ? `🚀 Grab Week ${wkNum} (${count} Selected · 0 Quota)` : `🚀 Select sessions above to grab`;
  els.grabWeekBtn.disabled = count === 0 || lastRenderedStatus === 'running';
}

function renderBatchChecklist(resetChecksFromScope = false) {
  const weekSessions = getSelectedWeekSessions();
  const scope = els.batchFilterSelect.value || 'incomplete_files';

  if (resetChecksFromScope) {
    batchCheckedIds = new Set(
      weekSessions.filter((s) => sessionMatchesBatchScope(s, scope)).map((s) => s.id)
    );
  }

  els.batchSessionChecklist.innerHTML = '';
  if (weekSessions.length === 0) {
    els.batchSessionChecklist.innerHTML =
      '<div style="font-size:11px;color:#94a3b8;padding:4px">No sessions with Elentra links found in this week.</div>';
    updateGrabWeekButtonLabel();
    return;
  }

  for (const s of weekSessions) {
    const label = document.createElement('label');
    label.className = 'batch-check-row';
    label.title = s.title;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = batchCheckedIds.has(s.id);
    cb.addEventListener('change', () => {
      if (cb.checked) batchCheckedIds.add(s.id);
      else batchCheckedIds.delete(s.id);
      updateGrabWeekButtonLabel();
    });

    const icon = document.createElement('span');
    icon.textContent = CAT_ICON[s.category] || '📄';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'batch-check-title';
    titleSpan.textContent = s.title;

    const cnt = Number(s.material_count || 0);
    const pill = document.createElement('span');
    pill.className = `mat-pill ${cnt === 0 ? 'mat-pill-zero' : cnt === 1 ? 'mat-pill-low' : 'mat-pill-ok'}`;
    pill.textContent = `${cnt}f`;
    pill.title = `${cnt} file(s) currently attached in Kevin-OS`;

    label.appendChild(cb);
    label.appendChild(icon);
    label.appendChild(titleSpan);
    label.appendChild(pill);
    els.batchSessionChecklist.appendChild(label);
  }

  updateGrabWeekButtonLabel();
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
    // Automatically pick the most helpful sub-mode when switching tabs (unless user toggled manually!)
    if (!userPickedGrabMode) {
      if (isDirectSchoolModuleUrl(latestTabUrl)) setGrabSubMode('tab', false);
      else if (/kevin-os-xr4m\.vercel\.app/i.test(latestTabUrl)) setGrabSubMode('week', false);
    }
  }
  if (!userManuallyPickedSession && allSessions.length > 0 && (isDirectSchoolModuleUrl(latestTabUrl) || currentPreset === 'elentra')) {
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
  if (els.kevinOsPanel) {
    els.kevinOsPanel.classList.toggle('hidden', preset !== 'kevin_os');
  }
  if (preset !== 'elentra') forceShowAutoFile = false;

  if (preset === 'kevin_os') {
    els.startBtn.textContent = osAssistantMode === 'vault' ? '🔒 Ask Study Vault' : '🧠 Ask Kevin-OS';
    els.goalInput.placeholder =
      osAssistantMode === 'vault'
        ? 'Ask strictly from your Winter 2027 Schulich slides & Master Google Docs (or tap 🎙️ Live Voice)...'
        : 'Ask anything about your calendar, mail, health stats, workouts, Anki, or Study Vault (or tap 🎙️ Live Voice)...';
  } else if (preset === 'general') {
    els.startBtn.textContent = '▶ Send / Act Live';
    els.goalInput.placeholder =
      'Ask anything or tell Co-Pilot what to do on this tab (e.g. "Click the 2nd YouTube video", "Scroll Reddit & summarize top comments", "What is this page saying?")...';
  } else if (preset === 'shopping') {
    els.startBtn.textContent = '▶ Send / Act Live';
    els.goalInput.placeholder =
      'Enter what you want to buy or compare (e.g. "Walking pad with incline under $300 CAD" or "Sony WH-1000XM5 Canada deals + coupons")...';
  } else if (preset === 'download') {
    els.startBtn.textContent = '▶ Send / Act Live';
    els.goalInput.placeholder =
      'Tell Co-Pilot which files to find and download into your chosen folder...';
  } else {
    els.startBtn.textContent = '▶ Send / Act Live';
    els.goalInput.placeholder =
      'For Elentra/Rise/Panopto modules, click the green ⚡ 1-Click Grab button above (0 AI quota!) — or type a custom AI instruction here.';
  }

  if (preset === 'elentra' && !userPickedGrabMode && !isDirectSchoolModuleUrl(latestTabUrl)) {
    setGrabSubMode('week', false);
  }
  renderExampleChips();
  updateGrabCardVisibility();
  pushAutoFileConfig();
}

function cleanSpeechText(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_`>~•⚡🔒📚🔴✅⚠️🧠]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stopOsSpeaking() {
  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  osSpeaking = false;
  if (els.osStopSpeakBtn) els.osStopSpeakBtn.classList.add('hidden');
}

function stopOsListening() {
  if (osVoiceRec) {
    try {
      osVoiceRec.onend = null;
      osVoiceRec.stop();
    } catch {
      // ignore
    }
    osVoiceRec = null;
  }
}

function updateOsVoiceUi(statusText) {
  if (!els.osVoiceStrip || !els.osVoiceStatus) return;
  const show = osLiveVoice || osSpeaking || Boolean(statusText);
  els.osVoiceStrip.classList.toggle('hidden', !show);
  if (statusText) els.osVoiceStatus.textContent = statusText;
  if (els.osLiveVoiceBtn) {
    els.osLiveVoiceBtn.classList.toggle('mic-listening', osLiveVoice);
    els.osLiveVoiceBtn.textContent = osLiveVoice ? '🔴 Live Voice On' : '🎙️ Live Voice';
  }
  if (els.osStopSpeakBtn) {
    els.osStopSpeakBtn.classList.toggle('hidden', !osSpeaking);
  }
}

function startOsVoiceListen() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    osLiveVoice = false;
    updateOsVoiceUi('Speech mic unavailable in this window.');
    return;
  }
  stopOsSpeaking();
  stopOsListening();
  const rec = new SpeechRec();
  rec.lang = 'en-CA';
  rec.interimResults = true;
  rec.continuous = false;
  osVoiceRec = rec;
  let finalText = '';

  rec.onstart = () => updateOsVoiceUi('🎙️ Listening... speak naturally');
  rec.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
      const t = ev.results[i]?.[0]?.transcript || '';
      if (ev.results[i]?.isFinal) finalText += `${t} `;
      else interim += t;
    }
    const preview = `${finalText}${interim}`.trim();
    if (preview) updateOsVoiceUi(`🎙️ "${preview}"`);
  };
  rec.onerror = (ev) => {
    osVoiceRec = null;
    if (ev?.error === 'not-allowed') {
      osLiveVoice = false;
      updateOsVoiceUi('Mic permission blocked in Vivaldi.');
    } else if (ev?.error === 'no-speech' && osLiveVoice && !osAsking) {
      setTimeout(() => {
        if (osLiveVoice && !osAsking) startOsVoiceListen();
      }, 350);
    }
  };
  rec.onend = () => {
    osVoiceRec = null;
    const spoken = finalText.trim();
    if (spoken) {
      void askKevinOsFromPanel(spoken, true);
    } else if (osLiveVoice && !osAsking) {
      setTimeout(() => {
        if (osLiveVoice && !osAsking) startOsVoiceListen();
      }, 400);
    }
  };
  try {
    rec.start();
  } catch {
    osVoiceRec = null;
  }
}

function speakOsReply(text) {
  if (!osSpeakReplies || !('speechSynthesis' in window)) {
    if (osLiveVoice && !osAsking) setTimeout(() => startOsVoiceListen(), 300);
    return;
  }
  const clean = cleanSpeechText(text);
  if (!clean) return;
  try {
    window.speechSynthesis.cancel();
    const spoken = clean.length > 900 ? `${clean.slice(0, 880)}... Full reply shown in panel.` : clean;
    const u = new SpeechSynthesisUtterance(spoken);
    u.lang = 'en-CA';
    u.rate = 1.06;
    const voices = window.speechSynthesis.getVoices() || [];
    const pref =
      voices.find((v) => /natural|neural|google us english|samantha|aria/i.test(v.name) && /^en/i.test(v.lang)) ||
      voices.find((v) => /^en-(CA|US)/i.test(v.lang));
    if (pref) u.voice = pref;
    u.onstart = () => {
      osSpeaking = true;
      updateOsVoiceUi('🔊 Speaking answer aloud...');
    };
    u.onend = () => {
      osSpeaking = false;
      updateOsVoiceUi(osLiveVoice ? '🎙️ Ready...' : '');
      if (osLiveVoice && !osAsking) setTimeout(() => startOsVoiceListen(), 300);
    };
    u.onerror = () => {
      osSpeaking = false;
      updateOsVoiceUi('');
    };
    window.speechSynthesis.speak(u);
  } catch {
    osSpeaking = false;
  }
}

function renderOsChatFeed() {
  if (!els.osChatFeed) return;
  els.osChatFeed.innerHTML = '';
  for (const m of osChatHistory.slice(-14)) {
    const bubble = document.createElement('div');
    bubble.className = `os-msg ${m.role === 'user' ? 'os-msg-user' : 'os-msg-ai'}`;
    bubble.textContent = m.text;
    els.osChatFeed.appendChild(bubble);
  }
  els.osChatFeed.scrollTop = els.osChatFeed.scrollHeight;
}

async function askKevinOsFromPanel(questionText, fromVoice = false) {
  const q = String(questionText || '').trim();
  if (!q || osAsking) return;
  osAsking = true;
  stopOsSpeaking();
  els.startBtn.disabled = true;
  if (osLiveVoice || fromVoice) updateOsVoiceUi('🧠 Querying Kevin-OS...');

  osChatHistory.push({ role: 'user', text: q });
  renderOsChatFeed();

  const tabCtx =
    els.osIncludeTabContext?.checked && latestTabUrl
      ? `\n\n[Active Vivaldi tab context: "${latestTabTitle}" (${latestTabUrl})]`
      : '';
  const voiceHint =
    fromVoice || osLiveVoice
      ? '\n\n(Voice conversation active: keep the reply crisp, spoken-friendly, and direct.)'
      : '';

  try {
    const res = await fetch(`${KEVIN_OS_API}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: `${q}${tabCtx}${voiceHint}`,
        mode: osAssistantMode,
        pathname: '/vivaldi-copilot',
        clientSource: 'vivaldi_copilot',
        history: osChatHistory.slice(-8, -1).map((m) => ({ role: m.role, text: m.text })),
      }),
    });
    const data = await res.json();
    const reply = data?.success ? String(data.reply || '').trim() : `⚠️ ${data?.error || 'Could not reach Kevin-OS.'}`;
    osChatHistory.push({ role: 'assistant', text: reply });
    renderOsChatFeed();
    if (data?.success && (osLiveVoice || (fromVoice && osSpeakReplies))) {
      speakOsReply(reply);
    } else {
      updateOsVoiceUi('');
    }
  } catch (err) {
    osChatHistory.push({
      role: 'assistant',
      text: `⚠️ Network error: ${err instanceof Error ? err.message : String(err)}`,
    });
    renderOsChatFeed();
    updateOsVoiceUi('');
  } finally {
    osAsking = false;
    els.startBtn.disabled = false;
  }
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
    populateBatchWeeksDropdown();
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
  const prevStatus = lastRenderedStatus;
  lastRenderedStatus = status;
  if (prevStatus === 'running' && status === 'done' && (st.lastEngine === 'zero_quota_week_batch' || st.lastEngine === 'zero_quota_grabber')) {
    void loadSchoolSessions();
  }

  els.statusBadge.textContent = status.replace('_', ' ').toUpperCase();
  els.statusBadge.className = `status-badge status-${status}`;

  const activeRun = ['running', 'paused', 'confirm', 'need_human', 'error'].includes(status);
  els.flightDeck.classList.toggle('hidden', !activeRun);
  els.startBtn.disabled = status === 'running';
  els.grabModuleBtn.disabled = status === 'running';
  updateGrabWeekButtonLabel();

  if (activeRun) {
    const gp = st.grabProgress;
    if (gp && (st.lastEngine === 'zero_quota_grabber' || st.lastEngine === 'zero_quota_week_batch')) {
      els.flightStep.textContent =
        st.lastEngine === 'zero_quota_week_batch'
          ? `${gp.phaseLabel} · ${gp.percent}%`
          : `Phase ${gp.phase}/${gp.totalPhases} · ${gp.phaseLabel} · ${gp.percent}%`;
      els.progressBarWrap.classList.remove('hidden');
      els.progressBarFill.style.width = `${Math.max(2, Math.min(100, gp.percent || 0))}%`;

      const m = gp.metrics || {};
      els.telemetryRow.classList.remove('hidden');
      if (m.isBatch) {
        els.telLessons.textContent = `📅 Sessions ${m.lessonsDone || 0}/${m.lessonsTotal || 1}`;
        els.telLessons.classList.toggle('tel-active', (m.lessonsDone || 0) > 0);
        els.telFiles.textContent = `📎 Files ${m.filesSaved || 0}`;
        els.telFiles.classList.toggle('tel-active', (m.filesSaved || 0) > 0);
        els.telText.textContent = `📝 Texts ${m.textChars || 0}`;
        els.telText.classList.toggle('tel-active', (m.textChars || 0) > 0);
        els.telPanopto.textContent = `🎬 Panopto ${m.panoptoSaved || 0}`;
        els.telPanopto.classList.toggle('tel-active', (m.panoptoSaved || 0) > 0);
      } else {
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
      }
    } else {
      els.flightStep.textContent = `Step ${st.stepCount || 0} · ${status.replace('_', ' ')}`;
      els.progressBarWrap.classList.add('hidden');
      els.telemetryRow.classList.add('hidden');
    }

    els.flightTimer.textContent = formatElapsedClock(st.elapsedSec || 0);
    els.flightIntent.textContent = st.lastIntent || 'Working...';
    const engineLabel =
      st.lastEngine === 'zero_quota_week_batch'
        ? '🚀 Proactive Weekly Batch Grabber'
        : st.lastEngine === 'zero_quota_grabber'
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

  // Live Weekly Batch Queue Checklist
  const bq = Array.isArray(st.batchQueue) ? st.batchQueue : [];
  els.batchQueueCard.classList.toggle('hidden', bq.length === 0);
  if (bq.length > 0) {
    const doneCnt = bq.filter((x) => x.status === 'done' || x.status === 'empty' || x.status === 'skipped').length;
    els.batchQueueCount.textContent = `${doneCnt}/${bq.length}`;
    els.batchQueueList.innerHTML = '';
    const iconByStatus = {
      queued: '⏳',
      running: '🔄',
      done: '✅',
      empty: '⚪',
      auth: '🔐',
      error: '⚠️',
      skipped: '⏭️',
    };
    for (const item of bq) {
      const row = document.createElement('div');
      row.className = `bq-row bq-${item.status || 'queued'}`;
      const ic = document.createElement('span');
      ic.textContent = iconByStatus[item.status] || '⏳';
      const main = document.createElement('div');
      main.className = 'bq-main';
      const t = document.createElement('div');
      t.className = 'bq-title';
      t.textContent = item.title;
      const d = document.createElement('div');
      d.className = 'bq-detail';
      d.textContent = item.detail || '';
      main.appendChild(t);
      main.appendChild(d);
      row.appendChild(ic);
      row.appendChild(main);
      els.batchQueueList.appendChild(row);
    }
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
    for (const dl of dls.slice(0, 50)) {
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

els.openKevinOsWeekBtn.addEventListener('click', () => {
  void rpc({ type: 'COPILOT_OPEN_URL', url: `${KEVIN_OS_API}/school`, newTab: true });
});

els.grabModeTabBtn.addEventListener('click', () => setGrabSubMode('tab', true));
els.grabModeWeekBtn.addEventListener('click', () => setGrabSubMode('week', true));

els.batchWeekSelect.addEventListener('change', () => renderBatchChecklist(true));
els.batchFilterSelect.addEventListener('change', () => renderBatchChecklist(true));
els.refreshWeeksBtn.addEventListener('click', () => void loadSchoolSessions());

els.batchToggleAllBtn.addEventListener('click', () => {
  const weekSessions = getSelectedWeekSessions();
  if (batchCheckedIds.size >= weekSessions.length) {
    batchCheckedIds = new Set();
  } else {
    batchCheckedIds = new Set(weekSessions.map((s) => s.id));
  }
  renderBatchChecklist(false);
});

els.grabWeekBtn.addEventListener('click', () => {
  const weekSessions = getSelectedWeekSessions().filter((s) => batchCheckedIds.has(s.id));
  if (weekSessions.length === 0) return;
  const wkNum = els.batchWeekSelect.value || '1';
  const blk = weekSessions[0]?.block_short_code || 'Week';
  const weekLabel = `Wk ${wkNum} · ${blk}`;
  void rpc({
    type: 'COPILOT_GRAB_WEEK',
    sessions: weekSessions.map((s) => ({
      id: s.id,
      title: s.title,
      category: s.category,
      elentra_url: s.elentra_url,
    })),
    weekLabel,
    semesterTerm: 'winter-2027',
  }).then((r) => renderState(r?.state));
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
  if (currentPreset === 'kevin_os') {
    els.goalInput.value = '';
    void askKevinOsFromPanel(goal, false);
    return;
  }
  void rpc({
    type: 'COPILOT_START',
    goal,
    preset: currentPreset,
    autoFileConfig: getSelectedAutoFileConfig(),
  }).then((r) => renderState(r?.state));
}

if (els.osModeFullBtn && els.osModeVaultBtn) {
  els.osModeFullBtn.addEventListener('click', () => {
    osAssistantMode = 'os';
    els.osModeFullBtn.classList.add('active');
    els.osModeVaultBtn.classList.remove('active');
    setPreset('kevin_os');
  });
  els.osModeVaultBtn.addEventListener('click', () => {
    osAssistantMode = 'vault';
    els.osModeVaultBtn.classList.add('active');
    els.osModeFullBtn.classList.remove('active');
    setPreset('kevin_os');
  });
}

if (els.osLiveVoiceBtn) {
  els.osLiveVoiceBtn.addEventListener('click', () => {
    if (osLiveVoice) {
      osLiveVoice = false;
      stopOsListening();
      stopOsSpeaking();
      updateOsVoiceUi('');
      return;
    }
    osLiveVoice = true;
    osSpeakReplies = true;
    if (els.osSpeakToggleBtn) els.osSpeakToggleBtn.textContent = '🔊';
    startOsVoiceListen();
  });
}

if (els.osSpeakToggleBtn) {
  els.osSpeakToggleBtn.addEventListener('click', () => {
    osSpeakReplies = !osSpeakReplies;
    els.osSpeakToggleBtn.textContent = osSpeakReplies ? '🔊' : '🔇';
    if (!osSpeakReplies) stopOsSpeaking();
  });
}

if (els.osStopSpeakBtn) {
  els.osStopSpeakBtn.addEventListener('click', () => {
    stopOsSpeaking();
    if (osLiveVoice) startOsVoiceListen();
  });
}

function showMemoryToast(msg, isError = false) {
  if (!els.memoryToastBar) return;
  els.memoryToastBar.textContent = msg;
  els.memoryToastBar.classList.toggle('memory-toast-err', Boolean(isError));
  els.memoryToastBar.classList.remove('hidden');
  setTimeout(() => {
    if (els.memoryToastBar && els.memoryToastBar.textContent === msg) {
      els.memoryToastBar.classList.add('hidden');
    }
  }, 4200);
}

if (els.injectMemoryBtn) {
  els.injectMemoryBtn.addEventListener('click', async () => {
    els.injectMemoryBtn.disabled = true;
    const orig = els.injectMemoryBtn.textContent;
    els.injectMemoryBtn.textContent = '⏳ Loading...';
    try {
      const res = await fetch(`${KEVIN_OS_API}/api/memory?format=brief`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.brief) {
        throw new Error(data?.error || 'Could not load Core Memory Brief.');
      }
      // Copy to clipboard as instant fallback too
      try {
        await navigator.clipboard.writeText(data.brief);
      } catch {
        // clipboard may require focus; injection still runs below
      }
      const inj = await rpc({ type: 'COPILOT_INJECT_MEMORY_BRIEF', text: data.brief });
      if (inj?.injected) {
        showMemoryToast(`✅ Injected ${data.count} core memories into this tab (also copied to clipboard)!`);
      } else {
        showMemoryToast(`📋 Copied ${data.count} core memories (~${data.wordCount} words) — press Ctrl+V to paste!`);
      }
    } catch (err) {
      showMemoryToast(`⚠️ ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      els.injectMemoryBtn.disabled = false;
      els.injectMemoryBtn.textContent = orig;
    }
  });
}

if (els.saveHighlightBtn) {
  els.saveHighlightBtn.addEventListener('click', async () => {
    const selRes = await rpc({ type: 'COPILOT_GET_TAB_SELECTION' });
    const text = String(selRes?.selection || '').trim();
    const pageTitle = String(selRes?.title || latestTabTitle || '').trim();
    const pageUrl = String(selRes?.url || latestTabUrl || '').trim();

    if (els.hlTitleInput) {
      els.hlTitleInput.value = text
        ? text.split(/[.!?\n]/)[0].trim().slice(0, 72)
        : pageTitle.slice(0, 72);
    }
    if (els.hlContentInput) {
      els.hlContentInput.value = text
        ? `${text}${pageUrl ? `\n(Source: ${pageTitle || pageUrl})` : ''}`
        : '';
    }
    if (els.saveHighlightCard) {
      els.saveHighlightCard.classList.remove('hidden');
      (text ? els.hlTitleInput : els.hlContentInput)?.focus();
    }
    if (!text) {
      showMemoryToast('Tip: highlight any text on the page first — or type a memory below!');
    }
  });
}

if (els.closeSaveHighlightBtn) {
  els.closeSaveHighlightBtn.addEventListener('click', () => {
    els.saveHighlightCard?.classList.add('hidden');
  });
}

if (els.confirmSaveHighlightBtn) {
  els.confirmSaveHighlightBtn.addEventListener('click', async () => {
    const content = (els.hlContentInput?.value || '').trim();
    if (!content) {
      els.hlContentInput?.focus();
      return;
    }
    els.confirmSaveHighlightBtn.disabled = true;
    els.confirmSaveHighlightBtn.textContent = 'Saving...';
    try {
      const res = await fetch(`${KEVIN_OS_API}/api/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: (els.hlTitleInput?.value || '').trim() || undefined,
          content,
          topic: els.hlTopicSelect?.value || 'facts_inventory',
          sourceAi: 'vivaldi_copilot',
          importance: 2,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Could not save memory.');
      }
      els.saveHighlightCard?.classList.add('hidden');
      showMemoryToast(`🌍 Planted "${data.memory?.title || 'memory'}" onto your Memory World!`);
    } catch (err) {
      showMemoryToast(`⚠️ ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      els.confirmSaveHighlightBtn.disabled = false;
      els.confirmSaveHighlightBtn.textContent = 'Plant Tile';
    }
  });
}

if (els.openMemoryWorldBtn) {
  els.openMemoryWorldBtn.addEventListener('click', () => {
    void rpc({ type: 'COPILOT_OPEN_URL', url: `${KEVIN_OS_API}/memory`, newTab: true });
  });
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
