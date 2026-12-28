// Silent Web-Page <-> Vivaldi Extension Bridge for Kevin-OS
// Runs ONLY on https://kevin-os-xr4m.vercel.app/* and http://localhost:3000/*
// Lets Kevin trigger 0-quota Grab Module & Grab Whole Week directly from buttons inside Kevin-OS
// and stream full live progress (phase, %, timer, queue, files, logs) without opening the popup!

(() => {
  if (window.__kevinOsWebBridgeLoaded) return;
  window.__kevinOsWebBridgeLoaded = true;

  const EXT_VERSION = chrome.runtime.getManifest?.().version || '1.4.0';
  try {
    document.documentElement.dataset.kevinOsExtensionVersion = EXT_VERSION;
  } catch {}

  function postToPage(type, payload = {}) {
    try {
      window.postMessage(
        {
          source: 'kevin-os-extension',
          type,
          version: EXT_VERSION,
          ...payload,
        },
        '*'
      );
    } catch {}
  }

  // Relay live state & 1-second timer ticks from background.js -> React page
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'COPILOT_STATE' && msg.state) {
      postToPage('COPILOT_STATE', { state: msg.state });
    } else if (msg.type === 'COPILOT_TICK') {
      postToPage('COPILOT_TICK', {
        elapsedSec: msg.elapsedSec,
        status: msg.status,
      });
    }
  });

  // Receive commands from Kevin-OS React hooks -> background.js
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'kevin-os-web' || !data.type) return;

    const replyState = (resp) => {
      if (resp?.state) {
        postToPage('COPILOT_STATE', { state: resp.state });
      }
    };

    try {
      if (data.type === 'PING') {
        chrome.runtime.sendMessage({ type: 'COPILOT_GET_STATE' }, (resp) => {
          postToPage('BRIDGE_READY', { state: resp?.state || null });
        });
        return;
      }

      if (data.type === 'GRAB_SESSION' && data.session) {
        chrome.runtime.sendMessage(
          {
            type: 'COPILOT_GRAB_SESSION_BY_URL',
            session: data.session,
            semesterTerm: data.semesterTerm || 'winter-2027',
          },
          replyState
        );
        return;
      }

      if (data.type === 'GRAB_WEEK' && Array.isArray(data.sessions)) {
        chrome.runtime.sendMessage(
          {
            type: 'COPILOT_GRAB_WEEK',
            sessions: data.sessions,
            weekLabel: data.weekLabel || 'Selected Week',
            semesterTerm: data.semesterTerm || 'winter-2027',
          },
          replyState
        );
        return;
      }

      if (data.type === 'PAUSE') {
        chrome.runtime.sendMessage({ type: 'COPILOT_PAUSE' }, replyState);
        return;
      }

      if (data.type === 'RESUME') {
        chrome.runtime.sendMessage({ type: 'COPILOT_RESUME' }, replyState);
        return;
      }

      if (data.type === 'STOP') {
        chrome.runtime.sendMessage({ type: 'COPILOT_STOP' }, replyState);
        return;
      }

      if (data.type === 'OPEN_FOLDER' && data.folderPath) {
        chrome.runtime.sendMessage({ type: 'COPILOT_OPEN_FOLDER', folderPath: data.folderPath });
        return;
      }
    } catch {
      // Extension reloaded while page stayed open — ask page to refresh if needed
      postToPage('BRIDGE_DISCONNECTED');
    }
  });

  // Announce presence immediately and sync any active grab state (survives page reload!)
  chrome.runtime.sendMessage({ type: 'COPILOT_GET_STATE' }, (resp) => {
    postToPage('BRIDGE_READY', { state: resp?.state || null });
  });
})();
