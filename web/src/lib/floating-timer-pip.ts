'use client';

import {
  ACTIVE_STUDY_EVENT,
  advanceStudyDraftPomodoro,
  createStudyDraft,
  fetchStudyProjectsLite,
  finishAndLogStudyDraft,
  getStudyDraftDisplayState,
  loadActiveStudyDraftLocal,
  loadPomodoroConfigLocal,
  loadStudyProjectsCacheLocal,
  pauseStudyDraft,
  resumeStudyDraft,
  StudyProjectLite,
} from '@/lib/study-timer-client';
import { playSetCompleteTick, unlockWorkoutAudio } from '@/lib/workout-audio';
import { FloatingTimerSyncPayload } from '@/types/school';
import { ActiveStudyDraft } from '@/types/study';

interface DocumentPictureInPictureApi {
  window: Window | null;
  requestWindow: (options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
    preferInitialWindowPlacement?: boolean;
  }) => Promise<Window>;
}

type WindowWithDocPip = Window & {
  documentPictureInPicture?: DocumentPictureInPictureApi;
};

let activeDocPipWindow: Window | null = null;
let docPipIntervalId: number | null = null;
let docPipCleanupFn: (() => void) | null = null;
let cachedProjectsForPip: StudyProjectLite[] = [];
let selectedProjectIdForPip = '';
let pipToastMsg: string | null = null;
let pipToastTimeoutId: number | null = null;
let pipLoggingInFlight = false;

// Video PiP fallback handles (Firefox / Safari / older Chromium)
let videoPipEl: HTMLVideoElement | null = null;
let videoPipIntervalId: number | null = null;

export function buildFloatingTimerSyncPayload(
  draft: ActiveStudyDraft | null,
  projects: StudyProjectLite[],
  selectedProjectId?: string,
  statusToast?: string | null,
  nowMs = Date.now()
): FloatingTimerSyncPayload {
  const defaultProj =
    projects.find((p) => p.id === selectedProjectId) || projects[0] || null;

  if (!draft) {
    const cfg = loadPomodoroConfigLocal();
    return {
      active: false,
      isRunning: false,
      mode: 'idle',
      label: defaultProj?.name || 'Study Timer',
      sublabel: `Ready · ${cfg.focusMins}/${cfg.shortBreakMins} Pomodoro`,
      emoji: defaultProj?.emoji || '🍅',
      accentColor: defaultProj?.color || '#06b6d4',
      displayClock: `${String(cfg.focusMins).padStart(2, '0')}:00`,
      progress: 0,
      isPomo: false,
      isPomoBreak: false,
      isTimerDone: false,
      defaultProjectName: defaultProj?.name || 'Study',
      defaultProjectEmoji: defaultProj?.emoji || '📚',
      statusToast: statusToast || null,
    };
  }

  const st = getStudyDraftDisplayState(draft, nowMs);
  return {
    active: true,
    isRunning: st.isRunning,
    mode: draft.mode,
    label: st.label,
    sublabel: st.sublabel,
    emoji: st.emoji,
    accentColor: st.accentColor,
    displayClock: st.displayClock,
    progress: st.progress,
    isPomo: st.isPomo,
    isPomoBreak: st.isPomoBreak,
    isTimerDone: st.isTimerDone,
    pomoRound: st.pomoRound,
    pomoTotalRounds: st.pomoTotalRounds,
    pomoCompletedInCycle: st.pomoCompletedInCycle,
    defaultProjectName: defaultProj?.name,
    defaultProjectEmoji: defaultProj?.emoji,
    statusToast: statusToast || null,
  };
}

export function setFloatingPipProjects(projects: StudyProjectLite[], preferredId?: string): void {
  if (projects.length > 0) {
    cachedProjectsForPip = projects;
  }
  if (preferredId) {
    selectedProjectIdForPip = preferredId;
  } else if (!selectedProjectIdForPip && cachedProjectsForPip[0]) {
    selectedProjectIdForPip = cachedProjectsForPip[0].id;
  }
}

export function isFloatingDesktopTimerOpen(): boolean {
  if (typeof window === 'undefined') return false;
  if (activeDocPipWindow && !activeDocPipWindow.closed) return true;
  if (typeof document !== 'undefined' && document.pictureInPictureElement) return true;
  return false;
}

export function closeFloatingDesktopTimer(): void {
  if (docPipCleanupFn) {
    docPipCleanupFn();
    docPipCleanupFn = null;
  }
  if (activeDocPipWindow && !activeDocPipWindow.closed) {
    try {
      activeDocPipWindow.close();
    } catch {
      // ignore
    }
  }
  activeDocPipWindow = null;

  if (videoPipIntervalId !== null) {
    window.clearInterval(videoPipIntervalId);
    videoPipIntervalId = null;
  }
  if (typeof document !== 'undefined' && document.pictureInPictureElement) {
    void document.exitPictureInPicture().catch(() => undefined);
  }
  if (videoPipEl) {
    videoPipEl.remove();
    videoPipEl = null;
  }
  if (typeof window !== 'undefined' && window.kevinDesktop?.closeFloatingTimer) {
    void window.kevinDesktop.closeFloatingTimer();
  }
}

function setPipToast(msg: string, renderFn: () => void) {
  pipToastMsg = msg;
  renderFn();
  if (pipToastTimeoutId !== null) window.clearTimeout(pipToastTimeoutId);
  pipToastTimeoutId = window.setTimeout(() => {
    pipToastMsg = null;
    renderFn();
  }, 4500);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDocPipStyles(): string {
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #0b0c12;
      color: #f4f4f8;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      user-select: none;
    }
    .wrap {
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: 100%;
      padding: 11px 13px 11px;
      background: radial-gradient(120% 90% at 50% 0%, var(--accent-glow, rgba(6,182,212,0.18)), #0b0c12 70%);
    }
    .prog-track {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 3px;
      background: rgba(255,255,255,0.07);
    }
    .prog-fill {
      height: 100%;
      width: var(--prog, 0%);
      background: var(--accent, #06b6d4);
      transition: width 0.35s linear;
    }
    .top-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 22px;
    }
    .subject {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
      font-weight: 700;
      color: #fff;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--accent, #06b6d4);
      flex-shrink: 0;
    }
    .dot.pulse {
      animation: pulse 1.5s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.82); }
    }
    .subject-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 170px;
    }
    .pomo-dots {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .pomo-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.25);
      background: transparent;
    }
    .pomo-dot.done {
      background: #f43f5e;
      border-color: #fb7185;
    }
    .pomo-dot.current {
      background: rgba(244,63,94,0.35);
      border-color: #fda4af;
    }
    .mid-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin: 2px 0;
    }
    .clock {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 38px;
      line-height: 1;
      font-weight: 800;
      letter-spacing: -0.03em;
      font-variant-numeric: tabular-nums;
      color: #ffffff;
    }
    .clock.overtime { color: #fcd34d; }
    .clock.break { color: #6ee7b7; }
    .meta {
      text-align: right;
      font-size: 11px;
      color: #a1a1aa;
      line-height: 1.25;
      max-width: 145px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .meta strong { color: #e4e4e7; font-weight: 600; }
    .controls {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    button, select {
      font-family: inherit;
      outline: none;
    }
    .btn {
      flex: 1;
      height: 32px;
      border-radius: 9px;
      border: 1px solid rgba(255,255,255,0.12);
      background: rgba(255,255,255,0.06);
      color: #f4f4f5;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 0 8px;
      transition: background 0.15s, border-color 0.15s, transform 0.1s;
    }
    .btn:hover { background: rgba(255,255,255,0.13); border-color: rgba(255,255,255,0.22); }
    .btn:active { transform: scale(0.98); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary {
      background: var(--accent, #06b6d4);
      border-color: transparent;
      color: #05070b;
    }
    .btn-primary:hover { filter: brightness(1.1); background: var(--accent, #06b6d4); }
    .btn-log {
      background: rgba(16,185,129,0.18);
      border-color: rgba(16,185,129,0.45);
      color: #a7f3d0;
    }
    .btn-log:hover { background: rgba(16,185,129,0.3); }
    .btn-icon {
      flex: 0 0 32px;
      padding: 0;
    }
    .idle-select {
      width: 100%;
      height: 28px;
      border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.14);
      background: #141622;
      color: #f4f4f5;
      font-size: 11.5px;
      font-weight: 600;
      padding: 0 8px;
      cursor: pointer;
      margin-bottom: 6px;
    }
    .toast {
      font-size: 10.5px;
      color: #6ee7b7;
      background: rgba(16,185,129,0.14);
      border: 1px solid rgba(16,185,129,0.35);
      border-radius: 7px;
      padding: 3px 7px;
      margin-bottom: 4px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `;
}

async function openDocumentPipWindow(): Promise<{ ok: boolean; error?: string }> {
  const winWithPip = window as WindowWithDocPip;
  if (!winWithPip.documentPictureInPicture) {
    return { ok: false, error: 'Document Picture-in-Picture is not supported in this browser.' };
  }

  if (activeDocPipWindow && !activeDocPipWindow.closed) {
    activeDocPipWindow.focus();
    return { ok: true };
  }

  try {
    const pipWin = await winWithPip.documentPictureInPicture.requestWindow({
      width: 344,
      height: 162,
    });
    activeDocPipWindow = pipWin;
    pipWin.document.title = 'Study Timer · Kevin-OS';

    const styleEl = pipWin.document.createElement('style');
    styleEl.textContent = buildDocPipStyles();
    pipWin.document.head.appendChild(styleEl);

    const root = pipWin.document.createElement('div');
    root.className = 'wrap';
    pipWin.document.body.appendChild(root);

    // Ensure we have subjects cached
    if (cachedProjectsForPip.length === 0) {
      cachedProjectsForPip = loadStudyProjectsCacheLocal();
      if (!selectedProjectIdForPip && cachedProjectsForPip[0]) {
        selectedProjectIdForPip = cachedProjectsForPip[0].id;
      }
      void fetchStudyProjectsLite().then((list) => {
        if (list.length > 0) {
          cachedProjectsForPip = list;
          if (!selectedProjectIdForPip) selectedProjectIdForPip = list[0].id;
          render();
        }
      });
    }

    const render = () => {
      if (!activeDocPipWindow || activeDocPipWindow.closed) return;
      const draft = loadActiveStudyDraftLocal();

      if (!draft) {
        const cfg = loadPomodoroConfigLocal();
        const selectedProj =
          cachedProjectsForPip.find((p) => p.id === selectedProjectIdForPip) ||
          cachedProjectsForPip[0] ||
          null;
        const accent = selectedProj?.color || '#06b6d4';
        root.style.setProperty('--accent', accent);
        root.style.setProperty('--accent-glow', `${accent}26`);
        root.style.setProperty('--prog', '0%');
        pipWin.document.title = 'Study Timer · Kevin-OS';

        const optionsHtml =
          cachedProjectsForPip.length > 0
            ? cachedProjectsForPip
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.id)}" ${
                      selectedProj && p.id === selectedProj.id ? 'selected' : ''
                    }>${escapeHtml(p.emoji)} ${escapeHtml(p.name)}</option>`
                )
                .join('')
            : `<option value="">Open Kevin-OS Study Timer to add a subject</option>`;

        root.innerHTML = `
          <div class="prog-track"><div class="prog-fill"></div></div>
          <div>
            <div class="top-row" style="margin-bottom:6px">
              <div class="subject">
                <span class="dot"></span>
                <span>🍅</span>
                <span class="subject-name">Kevin-OS Study Timer</span>
              </div>
              <button class="btn btn-icon" data-action="focus-app" title="Return to Kevin-OS" style="height:24px;flex-basis:26px;font-size:11px">↗</button>
            </div>
            ${pipToastMsg ? `<div class="toast">${escapeHtml(pipToastMsg)}</div>` : ''}
            <select class="idle-select" data-action="select-project" aria-label="Study subject">
              ${optionsHtml}
            </select>
          </div>
          <div class="controls">
            <button class="btn btn-primary" data-action="start-pomo-default" ${
              !selectedProj ? 'disabled' : ''
            }>🍅 ${cfg.focusMins}/${cfg.shortBreakMins}</button>
            <button class="btn" data-action="start-pomo-50" ${
              !selectedProj ? 'disabled' : ''
            }>🔥 50/10</button>
            <button class="btn" data-action="start-stopwatch" ${
              !selectedProj ? 'disabled' : ''
            }>⏱ Stopwatch</button>
          </div>
        `;
        return;
      }

      const st = getStudyDraftDisplayState(draft, Date.now());
      root.style.setProperty('--accent', st.accentColor);
      root.style.setProperty('--accent-glow', `${st.accentColor}2e`);
      root.style.setProperty('--prog', `${Math.round(st.progress * 100)}%`);
      pipWin.document.title = `${st.isRunning ? '' : '⏸ '}${st.displayClock} · ${st.label}`;

      let pomoDotsHtml = '';
      if (st.isPomo) {
        const dots: string[] = [];
        for (let i = 0; i < st.pomoTotalRounds; i++) {
          const cls =
            i < st.pomoCompletedInCycle
              ? 'pomo-dot done'
              : !st.isPomoBreak && i === st.pomoRound - 1
              ? 'pomo-dot current'
              : 'pomo-dot';
          dots.push(`<span class="${cls}"></span>`);
        }
        pomoDotsHtml = `<div class="pomo-dots" title="Pomodoro cycle">${dots.join('')}</div>`;
      }

      const clockClass = st.isTimerDone
        ? 'clock overtime'
        : st.isPomoBreak
        ? 'clock break'
        : 'clock';

      root.innerHTML = `
        <div class="prog-track"><div class="prog-fill"></div></div>
        <div class="top-row">
          <div class="subject">
            <span class="dot ${st.isRunning ? 'pulse' : ''}"></span>
            <span>${escapeHtml(st.emoji)}</span>
            <span class="subject-name">${escapeHtml(st.label)}</span>
          </div>
          ${pomoDotsHtml}
        </div>
        ${pipToastMsg ? `<div class="toast">${escapeHtml(pipToastMsg)}</div>` : ''}
        <div class="mid-row">
          <div class="${clockClass}">${escapeHtml(st.displayClock)}</div>
          <div class="meta">
            <div><strong>${escapeHtml(st.sublabel)}</strong></div>
            <div>${draft.syncToCalendar !== false ? '📅 Cal sync on' : 'Local log only'}</div>
          </div>
        </div>
        <div class="controls">
          <button class="btn btn-primary" data-action="toggle-pause">
            ${st.isRunning ? '⏸ Pause' : '▶ Resume'}
          </button>
          ${
            st.isPomo
              ? `<button class="btn" data-action="advance-pomo" title="${
                  st.isPomoBreak ? 'Start next focus round' : 'Start break now'
                }">${st.isPomoBreak ? '🍅 Focus' : '☕ Break'}</button>`
              : ''
          }
          <button class="btn btn-log" data-action="finish-log" ${
            pipLoggingInFlight ? 'disabled' : ''
          } title="Finish & save to Kevin-OS + Google Calendar">
            ${pipLoggingInFlight ? '…' : '✓ Log'}
          </button>
          <button class="btn btn-icon" data-action="focus-app" title="Return to Kevin-OS">↗</button>
        </div>
      `;
    };

    const handleClick = async (ev: Event) => {
      const target = (ev.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
      if (!target) return;
      const action = target.getAttribute('data-action');
      if (!action || action === 'select-project') return;

      const draft = loadActiveStudyDraftLocal();

      if (action === 'focus-app') {
        window.focus();
        return;
      }

      if (action === 'toggle-pause' && draft) {
        if (draft.runningSinceMs) {
          pauseStudyDraft(draft);
        } else {
          unlockWorkoutAudio();
          playSetCompleteTick();
          resumeStudyDraft(draft);
        }
        render();
        return;
      }

      if (action === 'advance-pomo' && draft && draft.mode === 'pomodoro') {
        const proj = cachedProjectsForPip.find((p) => p.id === draft.projectId);
        const res = await advanceStudyDraftPomodoro(draft, {
          autoStartNext: true,
          skipCurrent: !getStudyDraftDisplayState(draft).isTimerDone && getStudyDraftDisplayState(draft).phaseElapsed < 30,
          calendarName: proj?.calendar_name || 'School',
        });
        if (res.toastMessage) setPipToast(res.toastMessage, render);
        render();
        return;
      }

      if (action === 'finish-log' && draft && !pipLoggingInFlight) {
        pipLoggingInFlight = true;
        render();
        const proj = cachedProjectsForPip.find((p) => p.id === draft.projectId);
        const res = await finishAndLogStudyDraft(draft, {
          calendarName: proj?.calendar_name || 'School',
        });
        pipLoggingInFlight = false;
        setPipToast(res.message, render);
        render();
        return;
      }

      if (
        (action === 'start-pomo-default' ||
          action === 'start-pomo-50' ||
          action === 'start-stopwatch') &&
        !draft
      ) {
        const proj =
          cachedProjectsForPip.find((p) => p.id === selectedProjectIdForPip) ||
          cachedProjectsForPip[0];
        if (!proj) return;
        unlockWorkoutAudio();
        playSetCompleteTick();
        const baseCfg = loadPomodoroConfigLocal();
        if (action === 'start-stopwatch') {
          createStudyDraft({ project: proj, mode: 'stopwatch' });
        } else if (action === 'start-pomo-50') {
          createStudyDraft({
            project: proj,
            mode: 'pomodoro',
            pomoConfig: { ...baseCfg, focusMins: 50, shortBreakMins: 10, longBreakMins: 20, roundsBeforeLongBreak: 3 },
          });
        } else {
          createStudyDraft({ project: proj, mode: 'pomodoro', pomoConfig: baseCfg });
        }
        render();
      }
    };

    const handleChange = (ev: Event) => {
      const target = ev.target as HTMLSelectElement | null;
      if (target && target.getAttribute('data-action') === 'select-project') {
        selectedProjectIdForPip = target.value;
        render();
      }
    };

    root.addEventListener('click', handleClick);
    root.addEventListener('change', handleChange);

    const onSync = () => render();
    window.addEventListener(ACTIVE_STUDY_EVENT, onSync);
    window.addEventListener('storage', onSync);

    render();
    docPipIntervalId = window.setInterval(render, 500);

    const cleanup = () => {
      if (docPipIntervalId !== null) {
        window.clearInterval(docPipIntervalId);
        docPipIntervalId = null;
      }
      window.removeEventListener(ACTIVE_STUDY_EVENT, onSync);
      window.removeEventListener('storage', onSync);
      root.removeEventListener('click', handleClick);
      root.removeEventListener('change', handleChange);
      activeDocPipWindow = null;
    };

    docPipCleanupFn = cleanup;
    pipWin.addEventListener('pagehide', cleanup);

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not open Picture-in-Picture window.',
    };
  }
}

async function openVideoPipFallback(): Promise<{ ok: boolean; error?: string }> {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 280;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, error: 'Canvas unavailable.' };

    const drawFrame = () => {
      const draft = loadActiveStudyDraftLocal();
      const payload = buildFloatingTimerSyncPayload(
        draft,
        cachedProjectsForPip,
        selectedProjectIdForPip,
        pipToastMsg
      );

      ctx.fillStyle = '#0b0c12';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Top accent bar
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, 0, canvas.width, 8);
      ctx.fillStyle = payload.accentColor;
      ctx.fillRect(0, 0, Math.round(canvas.width * payload.progress), 8);

      // Subject
      ctx.fillStyle = '#e4e4e7';
      ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${payload.emoji} ${payload.label}`.slice(0, 32), 28, 62);

      // Big Clock
      ctx.fillStyle = payload.isTimerDone ? '#fcd34d' : payload.isPomoBreak ? '#6ee7b7' : '#ffffff';
      ctx.font = 'bold 104px ui-monospace, Consolas, monospace';
      ctx.fillText(payload.displayClock, 28, 184);

      // Sublabel
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '600 22px system-ui, -apple-system, sans-serif';
      ctx.fillText(payload.sublabel, 28, 240);
    };

    drawFrame();
    const captureCanvas = canvas as HTMLCanvasElement & {
      captureStream?: (fps?: number) => MediaStream;
    };
    if (typeof captureCanvas.captureStream !== 'function') {
      return { ok: false, error: 'Picture-in-Picture is not supported in this browser.' };
    }

    const stream = captureCanvas.captureStream(2);
    if (videoPipEl) videoPipEl.remove();
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.style.position = 'fixed';
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.style.width = '1px';
    video.style.height = '1px';
    document.body.appendChild(video);
    videoPipEl = video;

    await video.play();
    if (typeof video.requestPictureInPicture !== 'function') {
      video.remove();
      videoPipEl = null;
      return { ok: false, error: 'Picture-in-Picture is unavailable in this browser.' };
    }

    await video.requestPictureInPicture();
    videoPipIntervalId = window.setInterval(drawFrame, 500);
    video.addEventListener('leavepictureinpicture', () => {
      if (videoPipIntervalId !== null) {
        window.clearInterval(videoPipIntervalId);
        videoPipIntervalId = null;
      }
      video.remove();
      videoPipEl = null;
    });

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Video Picture-in-Picture failed.',
    };
  }
}

/**
 * 3-Tier "Float on Desktop" launcher:
 * 1. Kevin-OS Desktop Companion (Electron) -> native frameless Always-On-Top Windows widget
 * 2. Vivaldi / Chrome / Edge -> native interactive Always-On-Top Document Picture-in-Picture window
 * 3. Firefox / Safari fallback -> Canvas -> Video Picture-in-Picture
 */
export async function openFloatingDesktopTimer(opts?: {
  projects?: StudyProjectLite[];
  selectedProjectId?: string;
  statusToast?: string | null;
}): Promise<{ ok: boolean; mode: 'electron' | 'document-pip' | 'video-pip' | 'unsupported'; error?: string }> {
  if (typeof window === 'undefined') {
    return { ok: false, mode: 'unsupported', error: 'Window unavailable.' };
  }

  if (opts?.projects && opts.projects.length > 0) {
    setFloatingPipProjects(opts.projects, opts.selectedProjectId);
  } else if (opts?.selectedProjectId) {
    selectedProjectIdForPip = opts.selectedProjectId;
  }

  // Tier 1: Native Electron Always-On-Top floating mini-window
  if (window.kevinDesktop?.openFloatingTimer) {
    const draft = loadActiveStudyDraftLocal();
    const initial = buildFloatingTimerSyncPayload(
      draft,
      cachedProjectsForPip,
      selectedProjectIdForPip,
      opts?.statusToast
    );
    const res = await window.kevinDesktop.openFloatingTimer(initial);
    if (res?.ok) {
      return { ok: true, mode: 'electron' };
    }
  }

  // Tier 2: Chromium Document Picture-in-Picture (Vivaldi / Chrome / Edge)
  if ((window as WindowWithDocPip).documentPictureInPicture) {
    const res = await openDocumentPipWindow();
    if (res.ok) return { ok: true, mode: 'document-pip' };
    return { ok: false, mode: 'document-pip', error: res.error };
  }

  // Tier 3: Video Picture-in-Picture fallback
  const fallback = await openVideoPipFallback();
  if (fallback.ok) return { ok: true, mode: 'video-pip' };
  return { ok: false, mode: 'unsupported', error: fallback.error };
}
