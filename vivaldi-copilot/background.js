import { runWeeklyBatchGrab, runZeroQuotaElentraGrab } from './elentra-grabber.js';

const KEVIN_OS_API = 'https://kevin-os-xr4m.vercel.app';
const DESKTOP_BRIDGE_URL = 'http://127.0.0.1:43127';
const MAX_STEPS_PER_RUN = 18;

let copilotWindowId = null;
let debuggerAttachedTabId = null;
let loopRunning = false;
let grabRunning = false;
let grabAbortRequested = false;
let keepaliveTimer = null;
let pendingBatchJob = null; // { sessions, weekLabel, semesterTerm, resumeIndex, pendingBridgeJobIds }
let activeGrabDownloadContext = null; // { sessionId, sessionTitle, folderCategory, semesterTerm, targetFolderPath, expiresAt }
let currentStepElements = [];
let currentViewport = { width: 1280, height: 800 };

const state = {
  status: 'idle', // idle | running | paused | confirm | need_human | done | error
  targetTabId: null,
  targetWindowId: null,
  targetTabTitle: '',
  targetTabUrl: '',
  goal: '',
  preset: 'general', // general | elentra | shopping | download
  stepCount: 0,
  runStartedAt: 0,
  elapsedSec: 0,
  grabProgress: null, // { phase, totalPhases, phaseLabel, percent, metrics }
  batchQueue: [], // [{ id, title, category, status, detail }]
  lastIntent: '',
  lastThought: '',
  lastModel: '',
  lastEngine: '',
  errorMessage: '',
  summary: '',
  pendingDecision: null,
  needHumanReason: '',
  history: [],
  steeringQueue: [],
  extractedLinks: [],
  filedDownloads: [],
  downloadedFileNames: [],
  autoFileConfig: {
    enabled: true,
    targetFolderPath: '',
    targetFolderLabel: 'Lecture Slides (Winter 2027)',
    folderCategory: 'lecture',
    semesterTerm: 'winter-2027',
    sessionId: '',
    sessionTitle: '',
    ingestToKevinOs: true,
  },
};

function relayToKevinOsTabs(payload) {
  try {
    chrome.tabs.query(
      { url: ['https://kevin-os-xr4m.vercel.app/*', 'http://localhost:3000/*'] },
      (tabs) => {
        if (!Array.isArray(tabs)) return;
        for (const t of tabs) {
          if (t?.id) {
            chrome.tabs.sendMessage(t.id, payload).catch(() => {});
          }
        }
      }
    );
  } catch {
    // ignore
  }
}

function startKeepaliveHeartbeat() {
  stopKeepaliveHeartbeat();
  state.runStartedAt = Date.now();
  state.elapsedSec = 0;
  let tick = 0;
  keepaliveTimer = setInterval(() => {
    tick += 1;
    if (state.status === 'running' && state.runStartedAt > 0) {
      state.elapsedSec = Math.max(0, Math.floor((Date.now() - state.runStartedAt) / 1000));
      // Every 4s touch a Chrome extension API so MV3 Service Worker NEVER idles out during long fetches!
      if (tick % 4 === 0) {
        chrome.runtime.getPlatformInfo(() => {});
      }
      const tickMsg = {
        type: 'COPILOT_TICK',
        elapsedSec: state.elapsedSec,
        status: state.status,
      };
      chrome.runtime.sendMessage(tickMsg).catch(() => {});
      relayToKevinOsTabs(tickMsg);
    } else if (!loopRunning && !grabRunning) {
      stopKeepaliveHeartbeat();
    }
  }, 1000);
}

function stopKeepaliveHeartbeat() {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function broadcastState() {
  const snapshot = {
    ...state,
    steeringQueueCount: state.steeringQueue.length,
  };
  const msg = { type: 'COPILOT_STATE', state: snapshot };
  chrome.runtime.sendMessage(msg).catch(() => {
    // Co-Pilot popup window may not be open (silent web-page bridge mode!)
  });
  relayToKevinOsTabs(msg);
}

async function ensureOverlay(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-overlay.js'],
    });
  } catch (err) {
    throw new Error(`Cannot inject into this page (${err?.message || 'restricted URL'}). Navigate to a normal webpage first.`);
  }
}

async function execInPage(tabId, fn, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: fn,
    args,
  });
  return results?.[0]?.result;
}

async function updatePageBanner(tabId, mode, text) {
  if (!tabId) return;
  try {
    await ensureOverlay(tabId);
    await execInPage(
      tabId,
      (m, t) => {
        if (m === 'clear') window.__kevinOsCopilot?.clearBanner();
        else window.__kevinOsCopilot?.setBanner(m, t);
      },
      [mode, text || '']
    );
  } catch {
    // ignore on chrome:// or vivaldi:// internal pages
  }
}

async function attachDebugger(tabId) {
  if (debuggerAttachedTabId === tabId) return;
  if (debuggerAttachedTabId !== null && debuggerAttachedTabId !== tabId) {
    await detachDebugger();
  }
  await chrome.debugger.attach({ tabId }, '1.3');
  debuggerAttachedTabId = tabId;
}

async function detachDebugger() {
  if (debuggerAttachedTabId === null) return;
  const tabId = debuggerAttachedTabId;
  debuggerAttachedTabId = null;
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // already detached
  }
}

async function sendCdp(tabId, method, params = {}) {
  await attachDebugger(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function cdpClick(tabId, x, y, label) {
  const px = Math.max(1, Math.round(x));
  const py = Math.max(1, Math.round(y));
  try {
    await execInPage(
      tabId,
      (cx, cy, lbl) => window.__kevinOsCopilot?.showClickRing(cx, cy, lbl),
      [px, py, label || 'Clicking...']
    );
  } catch {
    // ignore visual indicator failure
  }
  await sleep(240);
  await sendCdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, buttons: 0 });
  await sleep(40);
  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: px,
    y: py,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await sleep(45);
  await sendCdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: px,
    y: py,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

const KEY_CODE_MAP = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
};

async function cdpKey(tabId, keyName, modifiers = 0) {
  const def = KEY_CODE_MAP[keyName] || { key: keyName, code: keyName, windowsVirtualKeyCode: 0 };
  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    nativeVirtualKeyCode: def.windowsVirtualKeyCode,
    modifiers,
  });
  if (keyName === 'Enter') {
    await sendCdp(tabId, 'Input.dispatchKeyEvent', { type: 'char', text: '\r' });
  }
  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    nativeVirtualKeyCode: def.windowsVirtualKeyCode,
    modifiers,
  });
}

async function cdpSelectAllAndClear(tabId) {
  // Ctrl+A (modifiers: 2 = Ctrl) then Backspace
  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await sleep(40);
  await cdpKey(tabId, 'Backspace');
}

async function waitForTabLoad(tabId, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (state.status !== 'running') return;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') {
        await sleep(350);
        return;
      }
    } catch {
      return;
    }
    await sleep(250);
  }
}

async function refreshTargetTabMeta() {
  if (!state.targetTabId) return null;
  try {
    const tab = await chrome.tabs.get(state.targetTabId);
    state.targetTabTitle = tab.title || '';
    state.targetTabUrl = tab.url || '';
    state.targetWindowId = tab.windowId;
    return tab;
  } catch {
    state.targetTabId = null;
    state.targetTabTitle = '';
    state.targetTabUrl = '';
    return null;
  }
}

async function pickActiveBrowserTab() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const focused = wins.find((w) => w.focused) || wins[0];
  if (!focused || !focused.tabs) return null;
  const activeTab = focused.tabs.find((t) => t.active) || focused.tabs[0];
  if (!activeTab || !activeTab.id) return null;
  state.targetTabId = activeTab.id;
  state.targetWindowId = activeTab.windowId;
  state.targetTabTitle = activeTab.title || '';
  state.targetTabUrl = activeTab.url || '';
  broadcastState();
  return activeTab;
}

async function captureAnnotatedTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url || '';
  const isScriptable = /^https?:\/\//i.test(url);

  let somData = {
    elements: [],
    viewport: { width: 1280, height: 800 },
    url,
    title: tab.title || '',
  };

  if (isScriptable) {
    await ensureOverlay(tabId);
    const tagged = await execInPage(tabId, () => window.__kevinOsCopilot?.tagElements());
    if (tagged && Array.isArray(tagged.elements)) {
      somData = tagged;
    }
    // Brief single frame so browser paints badges before screenshot
    await sleep(75);
  }

  let screenshotBase64 = '';
  try {
    // Make sure the target tab is active inside its Vivaldi window for visible capture
    await chrome.tabs.update(tabId, { active: true });
    await sleep(60);
    screenshotBase64 = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'jpeg',
      quality: 72,
    });
  } finally {
    if (isScriptable) {
      await execInPage(tabId, () => window.__kevinOsCopilot?.clearTags()).catch(() => {});
    }
  }

  currentStepElements = somData.elements || [];
  currentViewport = somData.viewport || { width: 1280, height: 800 };

  return {
    screenshotBase64,
    elements: currentStepElements,
    viewport: currentViewport,
    url: somData.url || url,
    title: somData.title || tab.title || '',
  };
}

async function executePlannedActions(tabId, actions, intentLabel) {
  const summaries = [];
  for (const act of actions) {
    if (state.status !== 'running') break;

    if (act.type === 'click_element') {
      const el = currentStepElements.find((e) => Number(e.id) === Number(act.elementId));
      if (!el) {
        summaries.push(`Element [${act.elementId}] not found`);
        continue;
      }
      await cdpClick(tabId, el.x, el.y, intentLabel || `Click [${el.id}] ${el.text || ''}`);
      summaries.push(`Clicked [${el.id}] "${(el.text || el.tag).slice(0, 32)}"`);
      await sleep(500);
    } else if (act.type === 'click_xy') {
      const rawX = Number(act.x ?? 500);
      const rawY = Number(act.y ?? 500);
      const useNorm = act.normalized !== false && rawX <= 1000 && rawY <= 1000;
      const x = useNorm ? (rawX / 1000) * currentViewport.width : rawX;
      const y = useNorm ? (rawY / 1000) * currentViewport.height : rawY;
      await cdpClick(tabId, x, y, intentLabel || 'Click target');
      summaries.push(`Clicked (${Math.round(x)}, ${Math.round(y)})`);
      await sleep(500);
    } else if (act.type === 'type') {
      if (act.elementId !== undefined && act.elementId !== null) {
        const el = currentStepElements.find((e) => Number(e.id) === Number(act.elementId));
        if (el) {
          await cdpClick(tabId, el.x, el.y, `Focus input [${el.id}]`);
          await sleep(120);
        }
      }
      if (act.clearFirst) {
        await cdpSelectAllAndClear(tabId);
        await sleep(60);
      }
      const txt = String(act.text || '');
      if (txt) {
        await sendCdp(tabId, 'Input.insertText', { text: txt });
        await sleep(80);
      }
      if (act.pressEnter) {
        await cdpKey(tabId, 'Enter');
        await sleep(600);
      }
      summaries.push(`Typed "${txt.slice(0, 36)}"${act.pressEnter ? ' + Enter' : ''}`);
    } else if (act.type === 'key') {
      await cdpKey(tabId, String(act.key || 'Enter'));
      summaries.push(`Pressed ${act.key || 'Enter'}`);
      await sleep(300);
    } else if (act.type === 'scroll') {
      const dy = Number(act.deltaY ?? 600);
      await sendCdp(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(currentViewport.width / 2),
        y: Math.round(currentViewport.height / 2),
        deltaX: 0,
        deltaY: dy,
      });
      summaries.push(`Scrolled ${dy > 0 ? 'down' : 'up'} ${Math.abs(dy)}px`);
      await sleep(450);
    } else if (act.type === 'navigate' && act.url) {
      const url = String(act.url).trim();
      if (/^https?:\/\//i.test(url)) {
        await chrome.tabs.update(tabId, { url });
        summaries.push(`Navigated to ${url.slice(0, 50)}`);
        await waitForTabLoad(tabId, 9000);
      }
    } else if (act.type === 'open_tab' && act.url) {
      const url = String(act.url).trim();
      if (/^https?:\/\//i.test(url)) {
        const created = await chrome.tabs.create({
          windowId: state.targetWindowId || undefined,
          url,
          active: true,
        });
        if (created?.id) {
          await detachDebugger();
          state.targetTabId = created.id;
          state.targetWindowId = created.windowId;
          tabId = created.id;
          summaries.push(`Opened tab ${url.slice(0, 48)}`);
          await waitForTabLoad(tabId, 9000);
        }
      }
    } else if (act.type === 'go_back') {
      await chrome.tabs.goBack(tabId);
      summaries.push('Went back');
      await waitForTabLoad(tabId, 6000);
    } else if (act.type === 'download_url' && act.url) {
      const url = String(act.url).trim();
      if (/^https?:\/\//i.test(url)) {
        await chrome.downloads.download({ url, conflictAction: 'uniquify' });
        summaries.push(`Triggered download ${url.slice(0, 48)}`);
        await sleep(800);
      }
    } else if (act.type === 'wait') {
      const ms = Math.min(4000, Math.max(300, Number(act.ms || 1200)));
      await sleep(ms);
      summaries.push(`Waited ${ms}ms`);
    }
  }
  return summaries.join(' · ') || 'No-op';
}

async function runLoop() {
  if (loopRunning) return;
  loopRunning = true;
  state.grabProgress = null;
  startKeepaliveHeartbeat();

  try {
    while (state.status === 'running') {
      if (state.stepCount >= MAX_STEPS_PER_RUN) {
        state.status = 'paused';
        state.needHumanReason = `Reached ${MAX_STEPS_PER_RUN} steps — review progress and click Resume to continue.`;
        await updatePageBanner(state.targetTabId, 'paused', 'Reached step cap — click Resume in Co-Pilot');
        broadcastState();
        break;
      }

      const tab = await refreshTargetTabMeta();
      if (!tab || !tab.id) {
        state.status = 'error';
        state.errorMessage = 'Target Vivaldi tab was closed. Pick an active tab and try again.';
        broadcastState();
        break;
      }

      const stepNumber = state.stepCount + 1;
      // Drain any queued live user steering notes for this step!
      const appliedSteering = state.steeringQueue.splice(0, state.steeringQueue.length);

      state.lastIntent =
        appliedSteering.length > 0
          ? `Applying your correction: "${appliedSteering[appliedSteering.length - 1]}"...`
          : `Observing page (Step ${stepNumber})...`;
      await updatePageBanner(tab.id, 'running', `Step ${stepNumber}: ${state.lastIntent}`);
      broadcastState();

      // 1. Capture live screenshot + Set-of-Marks badges
      const obs = await captureAnnotatedTab(tab.id);
      if (state.status !== 'running') break;

      // 2. Ask Kevin-OS Computer Use Vision Planner for next action
      const resp = await fetch(`${KEVIN_OS_API}/api/ai/computer-use`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'step',
          goal: state.goal,
          preset: state.preset,
          url: obs.url,
          pageTitle: obs.title,
          viewport: obs.viewport,
          screenshotBase64: obs.screenshotBase64,
          screenshotMimeType: 'image/jpeg',
          elements: obs.elements,
          history: state.history.slice(-10),
          steeringNotes: appliedSteering,
          downloadedFiles: state.downloadedFileNames,
          targetFolderLabel: state.autoFileConfig.targetFolderLabel,
        }),
      });

      if (state.status !== 'running') break;

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.success || !data?.decision) {
        if (resp.status === 429 || data?.quotaExceeded || /quota|rate.?limit|429|resource_exhausted/i.test(String(data?.error || ''))) {
          throw new Error(
            'Google AI Studio free-tier rate limit reached (429). Wait ~60s before AI Vision steps — or for Schulich Elentra / Panopto modules, click "⚡ 1-Click Grab All Files, Text & Panopto" (uses 0 AI quota!).'
          );
        }
        throw new Error(data?.error || `Co-Pilot API HTTP ${resp.status}`);
      }

      const decision = data.decision;
      state.stepCount = stepNumber;
      state.lastIntent = decision.intent || 'Next step';
      state.lastThought = decision.thought || '';
      state.lastModel = decision.modelUsed || '';
      state.lastEngine = decision.engine || '';

      if (Array.isArray(decision.extractedLinks) && decision.extractedLinks.length > 0) {
        for (const item of decision.extractedLinks) {
          const exists = state.extractedLinks.some((x) => x.url && x.url === item.url && x.label === item.label);
          if (!exists) state.extractedLinks.push(item);
        }
      }

      // Check Safety Approval Gate
      if (decision.status === 'confirm' || decision.requiresApproval) {
        state.status = 'confirm';
        state.pendingDecision = decision;
        state.history.push({
          step: stepNumber,
          intent: decision.intent,
          actionSummary: `Paused for approval: ${decision.approvalReason || 'Sensitive action'}`,
          steeringNote: appliedSteering.join(' | ') || undefined,
        });
        await updatePageBanner(tab.id, 'confirm', `Approval required: ${decision.intent}`);
        broadcastState();
        break;
      }

      // Check Human Needed (CAPTCHA / 2FA / Login)
      if (decision.status === 'need_human') {
        state.status = 'need_human';
        state.needHumanReason =
          decision.summary || decision.thought || decision.intent || 'Please complete login/2FA/CAPTCHA in Vivaldi, then click Resume.';
        state.history.push({
          step: stepNumber,
          intent: decision.intent,
          actionSummary: `Waiting for Kevin: ${state.needHumanReason}`,
          steeringNote: appliedSteering.join(' | ') || undefined,
        });
        await updatePageBanner(tab.id, 'need_human', 'Your turn in Vivaldi — click Resume when ready');
        broadcastState();
        break;
      }

      // Check Done (defensively run any trailing actions first so downloads are never skipped)
      if (decision.status === 'done') {
        let trailingSummary = 'Completed';
        if (Array.isArray(decision.actions) && decision.actions.length > 0) {
          trailingSummary = await executePlannedActions(tab.id, decision.actions, decision.intent);
        }
        state.status = 'done';
        state.summary = decision.summary || decision.intent || 'Task complete!';
        state.history.push({
          step: stepNumber,
          intent: decision.intent || 'Done',
          actionSummary: trailingSummary,
          result: state.summary.slice(0, 140),
          steeringNote: appliedSteering.join(' | ') || undefined,
        });
        await updatePageBanner(tab.id, 'clear');
        await detachDebugger();
        broadcastState();
        break;
      }

      // 3. Execute live action(s) in Vivaldi
      await updatePageBanner(tab.id, 'running', `Step ${stepNumber}: ${decision.intent}`);
      broadcastState();
      const actionSummary = await executePlannedActions(tab.id, decision.actions || [], decision.intent);

      state.history.push({
        step: stepNumber,
        intent: decision.intent,
        actionSummary,
        result: 'OK',
        steeringNote: appliedSteering.join(' | ') || undefined,
      });
      broadcastState();

      // Calm pacing pause so page settles, Kevin can steer cleanly, and free-tier RPM stays healthy
      await sleep(1300);
    }
  } catch (err) {
    state.status = 'error';
    state.errorMessage = err instanceof Error ? err.message : String(err);
    await updatePageBanner(state.targetTabId, 'paused', `Error: ${state.errorMessage.slice(0, 50)}`);
    broadcastState();
  } finally {
    loopRunning = false;
    stopKeepaliveHeartbeat();
    if (state.status === 'idle' || state.status === 'done') {
      await detachDebugger();
    }
  }
}

async function runElentraGrabJob(autoFileOverride = null) {
  if (grabRunning || loopRunning) return;
  grabRunning = true;
  grabAbortRequested = false;
  startKeepaliveHeartbeat();

  try {
    if (!state.targetTabId) await pickActiveBrowserTab();
    const tab = await refreshTargetTabMeta();
    if (!tab || !tab.id) {
      throw new Error('No active Vivaldi tab found. Click "Pick Tab" on your Elentra/Rise/Panopto tab first.');
    }

    if (autoFileOverride) {
      state.autoFileConfig = { ...state.autoFileConfig, ...autoFileOverride };
    }

    state.status = 'running';
    state.stepCount = 1;
    state.errorMessage = '';
    state.summary = '';
    state.needHumanReason = '';
    state.pendingDecision = null;
    state.history = [];
    state.batchQueue = [];
    state.steeringQueue = [];
    state.extractedLinks = [];
    state.downloadedFileNames = [];
    state.lastEngine = 'zero_quota_grabber';
    state.lastModel = '0 AI Quota (Local DOM + Vivaldi SSO)';
    state.lastIntent = 'Scanning module lessons, files & Panopto videos...';
    state.lastThought = 'Direct Vivaldi extraction — zero Gemini API calls used';
    state.grabProgress = {
      phase: 1,
      totalPhases: 5,
      phaseLabel: 'Starting Grab',
      percent: 2,
      metrics: {
        lessonsDone: 0,
        lessonsTotal: 1,
        filesFound: 0,
        filesSaved: 0,
        filesSynced: 0,
        textChars: 0,
        textSaved: false,
        panoptoFound: 0,
        panoptoSaved: 0,
      },
    };
    broadcastState();

    activeGrabDownloadContext = {
      sessionId: state.autoFileConfig.sessionId || '',
      sessionTitle: state.autoFileConfig.sessionTitle || '',
      folderCategory: state.autoFileConfig.folderCategory || 'lecture',
      semesterTerm: state.autoFileConfig.semesterTerm || 'winter-2027',
      targetFolderPath: state.autoFileConfig.targetFolderPath || '',
      expiresAt: Date.now() + 240_000,
    };

    await updatePageBanner(tab.id, 'running', '⚡ Grabbing module files, text & Panopto (0 Quota)...');

    const res = await runZeroQuotaElentraGrab({
      tabId: tab.id,
      windowId: tab.windowId,
      autoFileConfig: state.autoFileConfig,
      shouldAbort: () => grabAbortRequested || state.status !== 'running',
      onProgress: ({ phase, totalPhases, phaseLabel, percent, intent, detail, metrics, log }) => {
        state.grabProgress = {
          phase: phase || 1,
          totalPhases: totalPhases || 5,
          phaseLabel: phaseLabel || 'Working',
          percent: typeof percent === 'number' ? percent : 0,
          metrics: metrics || state.grabProgress?.metrics || {},
        };
        state.lastIntent = intent || 'Grabbing module...';
        state.lastThought = detail || 'Zero-quota direct Vivaldi extractor';
        if (log !== false) {
          state.stepCount = state.history.length + 1;
          state.history.push({
            step: state.stepCount,
            intent: intent || 'Grab step',
            actionSummary: detail || '0 AI quota',
            result: 'OK',
            ts: Date.now(),
          });
        }
        void updatePageBanner(tab.id, 'running', `[${Math.round(percent || 0)}%] ${intent || 'Grabbing module...'}`);
        broadcastState();
      },
      onFileSaved: (item) => {
        if (item.fileName && !state.downloadedFileNames.includes(item.fileName)) {
          state.downloadedFileNames.push(item.fileName);
        }
        state.filedDownloads.unshift(item);
        broadcastState();
      },
      onFileUpdated: (jobId, patch) => {
        if (!jobId) return;
        const target = state.filedDownloads.find((d) => d.jobId === jobId);
        if (target) {
          Object.assign(target, patch);
          broadcastState();
        }
      },
    });

    if (res?.aborted || grabAbortRequested) {
      state.status = 'idle';
      state.grabProgress = null;
      await updatePageBanner(tab.id, 'clear');
      broadcastState();
      return;
    }

    if (activeGrabDownloadContext) {
      activeGrabDownloadContext.sessionId = res.sessionId || activeGrabDownloadContext.sessionId;
      activeGrabDownloadContext.sessionTitle = res.sessionTitle || activeGrabDownloadContext.sessionTitle;
      activeGrabDownloadContext.expiresAt = Date.now() + 30_000;
    }

    if (res.sessionId && !state.autoFileConfig.sessionId) {
      state.autoFileConfig.sessionId = res.sessionId;
      state.autoFileConfig.sessionTitle = res.sessionTitle || '';
    }

    const lines = [
      `Card: ${res.sessionTitle || '(Unmatched — pick card in dropdown)'}${res.sessionId ? ' (attached in Kevin-OS!)' : ''}`,
      `• Lessons scanned: ${res.lessonsWalked}`,
      `• Files saved: ${res.filesSaved}/${res.filesFound}${res.bridgeOnline ? ' → OneDrive + Google Drive + Kevin-OS' : ' → Kevin-OS Cloud + Google Drive'}`,
      `• Module text: ${res.moduleTextSaved ? `Saved (${res.moduleTextChars.toLocaleString()} chars)` : 'None detected'}`,
      `• Panopto transcripts: ${res.panoptoSaved}/${res.panoptoFound} grabbed`,
      `• Synced to Kevin-OS Vault: ${res.syncedToVaultCount ?? 0} item(s)`,
      `• Elapsed: ${state.elapsedSec}s · Gemini API quota used: 0 calls`,
    ];
    if (res.filesFailed?.length > 0) {
      lines.push(
        `\nSkipped/Failed files:\n${res.filesFailed.map((f) => `- ${f.label}: ${f.reason}`).join('\n')}`
      );
    }
    if (res.panoptoWarnings?.length > 0) {
      lines.push(`\nPanopto notes:\n${res.panoptoWarnings.map((w) => `- ${w}`).join('\n')}`);
    }

    if (res.panoptoNeedsAuth) {
      state.status = 'need_human';
      state.needHumanReason =
        'Panopto opened a Western SSO sign-in tab in Vivaldi. Sign in once there, then click "Done — Resume" to pull the transcripts!';
      state.summary = lines.join('\n');
      await updatePageBanner(tab.id, 'need_human', 'Sign into Panopto tab once, then click Resume');
    } else {
      state.status = 'done';
      state.summary = lines.join('\n');
      await updatePageBanner(tab.id, 'clear');
    }

    state.history.push({
      step: state.history.length + 1,
      intent: 'Zero-Quota Module Grab Complete',
      actionSummary: `${res.filesSaved} files · ${res.moduleTextSaved ? 'module text' : 'no text'} · ${res.panoptoSaved} Panopto · ${res.syncedToVaultCount ?? 0} synced`,
      result: res.sessionTitle || 'Done',
      ts: Date.now(),
    });
    broadcastState();
  } catch (err) {
    state.status = 'error';
    state.errorMessage = err instanceof Error ? err.message : String(err);
    await updatePageBanner(state.targetTabId, 'paused', `Grab error: ${state.errorMessage.slice(0, 50)}`);
    broadcastState();
  } finally {
    grabRunning = false;
    stopKeepaliveHeartbeat();
  }
}

async function runWeeklyBatchJob({
  sessions = [],
  weekLabel = 'Selected Week',
  semesterTerm = 'winter-2027',
  resumeIndex = 0,
  pendingBridgeJobIds = [],
} = {}) {
  if (grabRunning || loopRunning) return;
  if (!Array.isArray(sessions) || sessions.length === 0) return;

  grabRunning = true;
  grabAbortRequested = false;
  pendingBatchJob = {
    sessions,
    weekLabel,
    semesterTerm,
    resumeIndex,
    pendingBridgeJobIds: [...pendingBridgeJobIds],
  };
  startKeepaliveHeartbeat();

  try {
    if (!state.targetWindowId) {
      await pickActiveBrowserTab();
    }

    state.status = 'running';
    state.stepCount = resumeIndex + 1;
    state.errorMessage = '';
    state.summary = '';
    state.needHumanReason = '';
    state.pendingDecision = null;
    if (resumeIndex === 0) {
      state.history = [];
      state.extractedLinks = [];
      state.downloadedFileNames = [];
    }
    state.steeringQueue = [];
    state.lastEngine = 'zero_quota_week_batch';
    state.lastModel = '0 AI Quota (Proactive Weekly Batch)';
    state.lastIntent = `Starting ${weekLabel} batch grab (${sessions.length} sessions)...`;
    state.lastThought = 'Reuses 1 background Vivaldi tab · 0 Gemini API calls';
    state.grabProgress = {
      phase: Math.min(sessions.length, resumeIndex + 1),
      totalPhases: sessions.length,
      phaseLabel: `${weekLabel} · Starting`,
      percent: Math.round((resumeIndex / Math.max(1, sessions.length)) * 86) + 2,
      metrics: {
        lessonsDone: resumeIndex,
        lessonsTotal: sessions.length,
        filesFound: 0,
        filesSaved: 0,
        filesSynced: 0,
        textChars: 0,
        textSaved: false,
        panoptoFound: 0,
        panoptoSaved: 0,
        isBatch: true,
      },
    };
    broadcastState();

    const res = await runWeeklyBatchGrab({
      sessions,
      startIndex: resumeIndex,
      weekLabel,
      semesterTerm,
      windowId: state.targetWindowId || undefined,
      existingPendingJobIds: pendingBridgeJobIds,
      shouldAbort: () => grabAbortRequested || state.status !== 'running',
      onBatchQueueUpdate: (queueItems) => {
        state.batchQueue = queueItems;
        broadcastState();
      },
      onProgress: ({ phase, totalPhases, phaseLabel, percent, intent, detail, metrics, log }) => {
        state.grabProgress = {
          phase: phase || 1,
          totalPhases: totalPhases || sessions.length,
          phaseLabel: phaseLabel || weekLabel,
          percent: typeof percent === 'number' ? percent : 0,
          metrics: metrics || state.grabProgress?.metrics || {},
        };
        state.lastIntent = intent || `Grabbing ${weekLabel}...`;
        state.lastThought = detail || 'Zero-quota weekly batch extractor';
        if (log) {
          state.stepCount = state.history.length + 1;
          state.history.push({
            step: state.stepCount,
            intent: intent || 'Week grab step',
            actionSummary: detail || '0 AI quota',
            result: 'OK',
            ts: Date.now(),
          });
        }
        broadcastState();
      },
      onFileSaved: (item) => {
        if (item.fileName && !state.downloadedFileNames.includes(item.fileName)) {
          state.downloadedFileNames.push(item.fileName);
        }
        state.filedDownloads.unshift(item);
        broadcastState();
      },
      onFileUpdated: (jobId, patch) => {
        if (!jobId) return;
        const target = state.filedDownloads.find((d) => d.jobId === jobId);
        if (target) {
          Object.assign(target, patch);
          broadcastState();
        }
      },
    });

    if (res?.aborted || grabAbortRequested) {
      if (state.status === 'paused' && pendingBatchJob) {
        pendingBatchJob.resumeIndex = res.resumeIndex ?? resumeIndex;
        pendingBatchJob.pendingBridgeJobIds = res.pendingBridgeJobIds || pendingBridgeJobIds;
        broadcastState();
        return;
      }
      state.status = 'idle';
      state.grabProgress = null;
      pendingBatchJob = null;
      broadcastState();
      return;
    }

    if (res?.needsAuth) {
      if (pendingBatchJob) {
        pendingBatchJob.resumeIndex = res.resumeIndex ?? resumeIndex;
        pendingBatchJob.pendingBridgeJobIds = res.pendingBridgeJobIds || pendingBridgeJobIds;
      }
      state.status = 'need_human';
      state.needHumanReason =
        res.authReason ||
        'Sign into Western SSO in the opened Vivaldi tab, then click "▶ Done — Resume" to continue the week!';
      broadcastState();
      return;
    }

    pendingBatchJob = null;
    const lines = [
      `📅 ${weekLabel} — Proactive Weekly Grab Complete!`,
      `• Sessions scanned: ${res.sessionsProcessed}/${res.sessionsTotal}`,
      `• Files saved: ${res.filesSaved}${res.bridgeOnline ? ' → OneDrive + Google Drive + Kevin-OS' : ' → Kevin-OS Cloud + Google Drive'}`,
      `• Module texts captured: ${res.moduleTextSaved}`,
      `• Panopto transcripts captured: ${res.panoptoSaved}`,
      `• Synced to Kevin-OS Vault: ${res.syncedToVaultCount} item(s)`,
      `• Elapsed: ${state.elapsedSec}s · Gemini API quota used: 0 calls`,
    ];
    if (res.warnings?.length > 0) {
      lines.push(`\nNotes:\n${res.warnings.slice(0, 8).map((w) => `- ${w}`).join('\n')}`);
    }

    state.status = 'done';
    state.summary = lines.join('\n');
    state.history.push({
      step: state.history.length + 1,
      intent: `${weekLabel} Batch Complete`,
      actionSummary: `${res.sessionsProcessed} sessions · ${res.filesSaved} files · ${res.panoptoSaved} Panopto · ${res.syncedToVaultCount} synced`,
      result: 'Done',
      ts: Date.now(),
    });
    broadcastState();
  } catch (err) {
    state.status = 'error';
    state.errorMessage = err instanceof Error ? err.message : String(err);
    broadcastState();
  } finally {
    grabRunning = false;
    stopKeepaliveHeartbeat();
  }
}

// ============================================================================
// AUTOMATIC DOWNLOAD AUTO-FILER -> KEVIN-OS DESKTOP BRIDGE (127.0.0.1:43127)
// ============================================================================
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta?.state || delta.state.current !== 'complete') return;
  try {
    const items = await chrome.downloads.search({ id: delta.id });
    const item = items?.[0];
    if (!item || !item.filename) return;

    const baseName = item.filename.split(/[\\/]/).pop() || item.filename;
    if (!state.downloadedFileNames.includes(baseName)) {
      state.downloadedFileNames.push(baseName);
    }

    // Only auto-file while Co-Pilot is open/active OR during an active 1-Click Elentra Grab
    const hasActiveGrabCtx = Boolean(activeGrabDownloadContext && Date.now() < activeGrabDownloadContext.expiresAt);
    const copilotActiveOrOpen =
      copilotWindowId !== null ||
      hasActiveGrabCtx ||
      ['running', 'paused', 'confirm', 'need_human'].includes(state.status);
    const cfg = state.autoFileConfig;
    const effectiveTargetFolder = hasActiveGrabCtx
      ? activeGrabDownloadContext.targetFolderPath || cfg.targetFolderPath
      : cfg.targetFolderPath;
    const shouldAutoFile = hasActiveGrabCtx || (cfg.enabled && Boolean(effectiveTargetFolder));

    if (!copilotActiveOrOpen || !shouldAutoFile || !effectiveTargetFolder) {
      if (copilotActiveOrOpen) {
        state.filedDownloads.unshift({
          fileName: baseName,
          destPath: item.filename,
          folderLabel: 'Downloads (kept)',
          gdriveLinked: false,
          status: 'downloaded',
          ts: Date.now(),
        });
        broadcastState();
      }
      return;
    }

    const res = await fetch(`${DESKTOP_BRIDGE_URL}/file-download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath: item.filename,
        targetFolderPath: effectiveTargetFolder,
        folderCategory: hasActiveGrabCtx ? activeGrabDownloadContext.folderCategory : cfg.folderCategory,
        semesterTerm: hasActiveGrabCtx ? activeGrabDownloadContext.semesterTerm : cfg.semesterTerm,
        sessionId: (hasActiveGrabCtx ? activeGrabDownloadContext.sessionId : cfg.sessionId) || null,
        sessionTitle: (hasActiveGrabCtx ? activeGrabDownloadContext.sessionTitle : cfg.sessionTitle) || null,
        ingestToKevinOs: hasActiveGrabCtx ? true : Boolean(cfg.ingestToKevinOs),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      state.filedDownloads.unshift({
        fileName: data.fileName || baseName,
        destPath: data.destPath || item.filename,
        folderLabel: data.folderLabel || cfg.targetFolderLabel || cfg.targetFolderPath,
        gdriveLinked: Boolean(data.gdriveLinked),
        ingested: Boolean(data.ingested),
        slideCount: data.slideCount || 0,
        status: 'filed',
        ts: Date.now(),
      });
    } else {
      state.filedDownloads.unshift({
        fileName: baseName,
        destPath: item.filename,
        folderLabel: 'Downloads (Desktop bridge warning)',
        error: data?.error || `HTTP ${res.status}`,
        status: 'warning',
        ts: Date.now(),
      });
    }
    broadcastState();
  } catch (err) {
    // Desktop companion offline — file stays safely in Downloads
    broadcastState();
  }
});

// If user clicks "Cancel" on Chrome/Vivaldi's yellow debugger banner, pause cleanly
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === debuggerAttachedTabId) {
    debuggerAttachedTabId = null;
    if (state.status === 'running') {
      state.status = 'paused';
      state.needHumanReason = 'Browser control paused — click Resume whenever ready.';
      broadcastState();
    }
  }
});

// Track new tabs opened by clicking a target="_blank" link while Co-Pilot is running
chrome.tabs.onCreated.addListener((tab) => {
  if (state.status === 'running' && tab.openerTabId && tab.openerTabId === state.targetTabId && tab.id) {
    void detachDebugger().then(() => {
      state.targetTabId = tab.id;
      state.targetWindowId = tab.windowId;
      state.targetTabTitle = tab.title || 'New tab';
      state.targetTabUrl = tab.pendingUrl || tab.url || '';
      broadcastState();
    });
  }
});

// Open or focus the floating Vivaldi Co-Pilot Control Window
async function openCopilotWindow() {
  const activeTab = await pickActiveBrowserTab();

  if (copilotWindowId !== null) {
    try {
      await chrome.windows.update(copilotWindowId, { focused: true });
      broadcastState();
      return;
    } catch {
      copilotWindowId = null;
    }
  }

  let left = 900;
  let top = 60;
  let height = 840;
  try {
    if (activeTab?.windowId) {
      const hostWin = await chrome.windows.get(activeTab.windowId);
      if (typeof hostWin.left === 'number' && typeof hostWin.width === 'number') {
        left = Math.max(40, hostWin.left + hostWin.width - 450);
      }
      if (typeof hostWin.top === 'number') top = Math.max(20, hostWin.top + 48);
      if (typeof hostWin.height === 'number') height = Math.min(920, Math.max(680, hostWin.height - 80));
    }
  } catch {
    // fallback default coordinates
  }

  const created = await chrome.windows.create({
    url: chrome.runtime.getURL('copilot-window.html'),
    type: 'popup',
    width: 440,
    height,
    left,
    top,
    focused: true,
  });
  copilotWindowId = created?.id ?? null;
}

chrome.action.onClicked.addListener(() => {
  void openCopilotWindow();
});

chrome.windows.onRemoved.addListener((winId) => {
  if (winId === copilotWindowId) {
    copilotWindowId = null;
  }
});

// Message RPC from copilot-window.js & content-overlay.js
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (!msg || !msg.type) {
      sendResponse({ ok: false });
      return;
    }

    if (msg.type === 'COPILOT_GET_STATE') {
      if (!state.targetTabId) await pickActiveBrowserTab();
      else await refreshTargetTabMeta();
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_PICK_ACTIVE_TAB') {
      const tab = await pickActiveBrowserTab();
      sendResponse({ ok: Boolean(tab), state });
      return;
    }

    if (msg.type === 'COPILOT_UPDATE_AUTOFILE') {
      state.autoFileConfig = { ...state.autoFileConfig, ...(msg.config || {}) };
      broadcastState();
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_GRAB_ELENTRA') {
      if (!state.targetTabId) await pickActiveBrowserTab();
      void runElentraGrabJob(msg.autoFileConfig || null);
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_GRAB_WEEK') {
      void runWeeklyBatchJob({
        sessions: Array.isArray(msg.sessions) ? msg.sessions : [],
        weekLabel: String(msg.weekLabel || 'Selected Week'),
        semesterTerm: String(msg.semesterTerm || 'winter-2027'),
        resumeIndex: 0,
        pendingBridgeJobIds: [],
      });
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_GRAB_SESSION_BY_URL' && msg.session) {
      const s = msg.session;
      const title = String(s.title || 'Selected Module');
      void runWeeklyBatchJob({
        sessions: [
          {
            id: s.id,
            title,
            category: s.category || 'lecture',
            elentra_url: s.elentra_url || '',
          },
        ],
        weekLabel: title.slice(0, 42),
        semesterTerm: String(msg.semesterTerm || 'winter-2027'),
        resumeIndex: 0,
        pendingBridgeJobIds: [],
      });
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_OPEN_FOLDER' && msg.folderPath) {
      void fetch(`${DESKTOP_BRIDGE_URL}/open-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: String(msg.folderPath) }),
      }).catch(() => {});
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'COPILOT_START') {
      if (!state.targetTabId) await pickActiveBrowserTab();
      await refreshTargetTabMeta();
      const goalText = String(msg.goal || '').trim();
      state.goal = goalText;
      state.preset = msg.preset || state.preset;
      if (msg.autoFileConfig) {
        state.autoFileConfig = { ...state.autoFileConfig, ...msg.autoFileConfig };
      }

      // Smart Zero-Quota Auto-Route: if on Elentra / Rise 360 / Panopto and asking to grab/retrieve/download module files or transcripts,
      // run our deterministic 0-quota extractor directly instead of burning Gemini Vision quota!
      const isSchoolUrl = /elentra\.schulich\.uwo\.ca|panopto\.com|rise\.articulate|\/object\/|owl\.uwo\.ca/i.test(
        state.targetTabUrl || ''
      );
      const isGrabGoal =
        /\b(grab|retrieve|collect|compile|extract|capture|pull|download|get)\b.*\b(files?|slides?|pdf|pptx|docx|transcripts?|captions?|panopto|module|text|everything|all|resources?)\b/i.test(
          goalText
        );
      if (isSchoolUrl && isGrabGoal) {
        void runElentraGrabJob(msg.autoFileConfig || null);
        sendResponse({ ok: true, state });
        return;
      }

      state.status = 'running';
      state.stepCount = 0;
      state.errorMessage = '';
      state.summary = '';
      state.needHumanReason = '';
      state.pendingDecision = null;
      state.history = [];
      state.steeringQueue = [];
      state.extractedLinks = [];
      state.downloadedFileNames = [];
      broadcastState();
      void runLoop();
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_STEER') {
      const note = String(msg.note || '').trim();
      if (note) {
        state.steeringQueue.push(note);
        state.history.push({
          step: state.stepCount,
          intent: 'User live correction',
          actionSummary: `Queued steering: "${note}"`,
          steeringNote: note,
        });
        // If user submits steering while paused/waiting on approval, resume immediately!
        if (msg.resumeIfPaused && (state.status === 'paused' || state.status === 'confirm' || state.status === 'need_human')) {
          state.pendingDecision = null;
          state.needHumanReason = '';
          state.status = 'running';
          broadcastState();
          void runLoop();
        } else {
          broadcastState();
        }
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_PAUSE' || msg.type === 'COPILOT_PAUSE_FROM_PAGE') {
      if (state.status === 'running') {
        state.status = 'paused';
        await updatePageBanner(state.targetTabId, 'paused', 'Paused — take over in Vivaldi or send steering');
        broadcastState();
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_RESUME') {
      if (state.status === 'paused' || state.status === 'need_human' || state.status === 'error') {
        if (state.lastEngine === 'zero_quota_week_batch' && pendingBatchJob) {
          void runWeeklyBatchJob(pendingBatchJob);
          sendResponse({ ok: true, state });
          return;
        }
        if (state.lastEngine === 'zero_quota_grabber') {
          void runElentraGrabJob();
          sendResponse({ ok: true, state });
          return;
        }
        state.status = 'running';
        state.errorMessage = '';
        state.needHumanReason = '';
        state.pendingDecision = null;
        broadcastState();
        void runLoop();
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_APPROVE') {
      if (state.status === 'confirm' && state.pendingDecision && state.targetTabId) {
        const decision = state.pendingDecision;
        state.pendingDecision = null;
        state.status = 'running';
        broadcastState();
        try {
          const actionSummary = await executePlannedActions(
            state.targetTabId,
            decision.actions || [],
            `Approved: ${decision.intent}`
          );
          state.history.push({
            step: state.stepCount,
            intent: `Approved: ${decision.intent}`,
            actionSummary,
            result: 'Approved by Kevin',
          });
          broadcastState();
          void runLoop();
        } catch (err) {
          state.status = 'error';
          state.errorMessage = err instanceof Error ? err.message : String(err);
          broadcastState();
        }
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_SKIP_APPROVAL') {
      if (state.status === 'confirm') {
        state.pendingDecision = null;
        state.status = 'paused';
        state.history.push({
          step: state.stepCount,
          intent: 'Skipped sensitive action',
          actionSummary: 'Blocked by Kevin — waiting for steering or manual action',
        });
        await updatePageBanner(state.targetTabId, 'paused', 'Action skipped — steer or take over');
        broadcastState();
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_STOP') {
      const prevTab = state.targetTabId;
      grabAbortRequested = true;
      pendingBatchJob = null;
      stopKeepaliveHeartbeat();
      state.status = 'idle';
      state.grabProgress = null;
      state.pendingDecision = null;
      state.needHumanReason = '';
      state.steeringQueue = [];
      await updatePageBanner(prevTab, 'clear');
      await detachDebugger();
      broadcastState();
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_OPEN_URL') {
      const url = String(msg.url || '').trim();
      if (/^https?:\/\//i.test(url)) {
        if (state.targetTabId && !msg.newTab) {
          await chrome.tabs.update(state.targetTabId, { url, active: true });
        } else {
          const tab = await chrome.tabs.create({
            windowId: state.targetWindowId || undefined,
            url,
            active: true,
          });
          if (tab?.id) {
            state.targetTabId = tab.id;
            state.targetWindowId = tab.windowId;
          }
        }
        await refreshTargetTabMeta();
        broadcastState();
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (msg.type === 'COPILOT_INJECT_MEMORY_BRIEF') {
      const briefText = String(msg.text || '').trim();
      if (!briefText) {
        sendResponse({ ok: false, error: 'Empty memory brief.' });
        return;
      }
      const tabId = state.targetTabId || (await resolveActiveBrowserTab())?.id;
      if (!tabId) {
        sendResponse({ ok: false, injected: false, error: 'No active browser tab found.' });
        return;
      }
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId },
          func: (textToInsert) => {
            const isEditable = (el) => {
              if (!el || el.disabled || el.readOnly) return false;
              const tag = (el.tagName || '').toLowerCase();
              if (tag === 'textarea') return true;
              if (tag === 'input' && /^(text|search|url|email)?$/i.test(el.type || 'text')) return true;
              if (el.isContentEditable) return true;
              if (el.getAttribute && el.getAttribute('role') === 'textbox') return true;
              return false;
            };
            const isVisible = (el) => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              return r.width > 40 && r.height > 16;
            };

            let target = isEditable(document.activeElement) ? document.activeElement : null;
            if (!target) {
              const candidates = Array.from(
                document.querySelectorAll(
                  'textarea, [contenteditable="true"], [role="textbox"], input[type="search"], input[type="text"]'
                )
              ).filter((el) => isEditable(el) && isVisible(el));
              // Prefer largest visible prompt/chat box near the bottom or center
              candidates.sort((a, b) => {
                const ra = a.getBoundingClientRect();
                const rb = b.getBoundingClientRect();
                return rb.width * rb.height - ra.width * ra.height;
              });
              target = candidates[0] || null;
            }
            if (!target) return { injected: false, reason: 'no_input_found' };

            target.focus();
            const tag = (target.tagName || '').toLowerCase();
            if (tag === 'textarea' || tag === 'input') {
              const existing = target.value || '';
              const nextVal = existing.trim() ? `${textToInsert}\n\n${existing}` : `${textToInsert}\n\n`;
              const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(target, nextVal);
              else target.value = nextVal;
              target.dispatchEvent(new Event('input', { bubbles: true }));
              target.dispatchEvent(new Event('change', { bubbles: true }));
              return { injected: true, kind: tag };
            }

            // ContentEditable (Gemini Web, Claude, ChatGPT, Google Search AI Mode, Perplexity)
            const inserted = document.execCommand && document.execCommand('insertText', false, `${textToInsert}\n\n`);
            if (!inserted) {
              target.innerText = target.innerText?.trim()
                ? `${textToInsert}\n\n${target.innerText}`
                : `${textToInsert}\n\n`;
              target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: textToInsert }));
            }
            return { injected: true, kind: 'contenteditable' };
          },
          args: [briefText],
        });
        const out = res?.[0]?.result || { injected: false };
        sendResponse({ ok: true, ...out });
      } catch (err) {
        sendResponse({ ok: false, injected: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (msg.type === 'COPILOT_GET_TAB_SELECTION') {
      const tabId = state.targetTabId || (await resolveActiveBrowserTab())?.id;
      if (!tabId) {
        sendResponse({ ok: false, error: 'No active browser tab found.' });
        return;
      }
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const sel = String(window.getSelection ? window.getSelection().toString() : '').trim();
            return {
              selection: sel,
              title: document.title || '',
              url: window.location.href || '',
            };
          },
        });
        const out = res?.[0]?.result || { selection: '', title: '', url: '' };
        sendResponse({ ok: true, ...out });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendResponse({ ok: false, error: 'Unknown message type' });
  })();
  return true;
});
