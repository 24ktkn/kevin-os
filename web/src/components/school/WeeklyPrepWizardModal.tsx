'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Laptop,
  Play,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { addDaysToDateStr, getTodayDateStr } from '@/lib/date-utils';
import { isOnlineModuleSession } from '@/lib/schulich-curriculum';
import { SchoolSession } from '@/types/school';

interface WeeklyPrepWizardModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}

interface StepLog {
  label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  detail?: string;
}

export default function WeeklyPrepWizardModal({
  open,
  onClose,
  onCompleted,
}: WeeklyPrepWizardModalProps) {
  const [startDate, setStartDate] = useState(() => getTodayDateStr());
  const [endDate, setEndDate] = useState(() => addDaysToDateStr(getTodayDateStr(), 7));
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());

  // Granular action checkboxes (100% manual & selective!)
  const [doElentraPull, setDoElentraPull] = useState(true);
  const [doPreWriteNotes, setDoPreWriteNotes] = useState(true);
  const [doDraftAssignments, setDoDraftAssignments] = useState(true);
  const [doAnkiAudit, setDoAnkiAudit] = useState(false);
  const [doGenerateOc, setDoGenerateOc] = useState(false);
  const [doScheduleCalendar, setDoScheduleCalendar] = useState(true);
  const [targetAnkiDeck, setTargetAnkiDeck] = useState('PoM1');

  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<StepLog[]>([]);
  const [handoffCopied, setHandoffCopied] = useState(false);

  const loadRangeSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      // First sync Elentra iCal events into school_sessions for this date range
      await fetch('/api/school/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_from_elentra', startDate, endDate }),
      }).catch(() => {});

      const res = await fetch(
        `/api/school/sessions?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}&limit=100`
      );
      const data = await res.json();
      if (data.success && Array.isArray(data.sessions)) {
        const list = data.sessions as SchoolSession[];
        setSessions(list);
        setSelectedSessionIds(new Set(list.map((s) => s.id)));
      }
    } finally {
      setLoadingSessions(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    if (open) {
      setLogs([]);
      setHandoffCopied(false);
      void loadRangeSessions();
    }
  }, [open, loadRangeSessions]);

  if (!open) return null;

  const isDesktop = typeof window !== 'undefined' && Boolean(window.kevinDesktop?.isDesktop);
  const selectedSessions = sessions.filter((s) => selectedSessionIds.has(s.id));

  const updateLog = (idx: number, patch: Partial<StepLog>) => {
    setLogs((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const handleRunInApp = async () => {
    setRunning(true);
    const planSteps: StepLog[] = [];
    if (doElentraPull) planSteps.push({ label: 'Pull Elentra Slides & Panopto Captions', status: 'pending' });
    if (doPreWriteNotes) planSteps.push({ label: `Pre-Write Editable Notes (${selectedSessions.length} selected)`, status: 'pending' });
    if (doDraftAssignments) planSteps.push({ label: 'Draft Selected DSSG / ISGL Prep', status: 'pending' });
    if (doAnkiAudit) planSteps.push({ label: `Audit In-House Anki Deck (${targetAnkiDeck})`, status: 'pending' });
    if (doGenerateOc) planSteps.push({ label: 'Generate Objective-Check Questions', status: 'pending' });
    if (doScheduleCalendar) planSteps.push({ label: 'Schedule Open Slots on Google Calendar (7 AM–11 PM)', status: 'pending' });

    setLogs(planSteps);
    let stepIdx = 0;

    try {
      // Step 1: Elentra + Panopto Pull (Desktop App persistent SSO)
      if (doElentraPull) {
        updateLog(stepIdx, { status: 'running' });
        if (isDesktop && window.kevinDesktop?.pullElentraWeek) {
          const pullRes = await window.kevinDesktop.pullElentraWeek({
            startDate,
            endDate,
            sessionUids: selectedSessions.map((s) => s.elentra_uid).filter(Boolean) as string[],
          });
          if (pullRes.ok) {
            updateLog(stepIdx, {
              status: 'done',
              detail: `Pulled ${pullRes.pulledFiles.length} file(s), ${pullRes.pulledCaptions.length} Panopto transcript(s). ${
                pullRes.missingRecordings.length > 0
                  ? `${pullRes.missingRecordings.length} recording(s) still pending.`
                  : ''
              }`,
            });
          } else {
            updateLog(stepIdx, { status: 'failed', detail: pullRes.error || 'Elentra SSO login needed in Desktop Tray.' });
          }
        } else {
          updateLog(stepIdx, {
            status: 'skipped',
            detail: 'Open Kevin-OS Desktop App for persistent Western SSO Elentra/Panopto file downloads.',
          });
        }
        stepIdx += 1;
      }

      // Step 2: Pre-Write Slide-Aligned Notes to Master Semester Google Doc (+ Coupled Anki Audit!)
      if (doPreWriteNotes) {
        updateLog(stepIdx, { status: 'running' });
        const targets = selectedSessions
          .filter((s) => ['lecture', 'module', 'anatomy', 'dssg', 'isgl'].includes(s.category))
          .slice(0, 8);
        let built = 0;
        let gdocMode = false;
        for (const s of targets) {
          // Prefer Master Semester Google Doc when connected & initialized; fallback to internal notebook
          // 2-Pass Smart Diff rule: Online Modules audit Anki on Pass 1; live lectures/DSSG/ISGL wait for Pass 2 red highlights!
          const runPass1Anki = doAnkiAudit && isOnlineModuleSession(s);
          const gRes = await fetch('/api/school/gdoc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'write_session_notes',
              sessionId: s.id,
              runAnkiAudit: runPass1Anki,
              deckFilter: targetAnkiDeck,
            }),
          });
          const gData = await gRes.json();
          if (gData.success) {
            built += 1;
            gdocMode = true;
          } else if (gData.needsAuth || gData.needsInit) {
            const r = await fetch('/api/school/notebooks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'generate', session_id: s.id, block_id: s.block_id, title: s.title }),
            });
            const d = await r.json();
            if (d.success) built += 1;
          }
        }
        updateLog(stepIdx, {
          status: 'done',
          detail: gdocMode
            ? `Wrote ${built}/${targets.length} sessions into Master Semester Google Doc (Block → Week subtabs)${doAnkiAudit ? ' + staged Anki audits' : ''}.`
            : `Pre-written ${built}/${targets.length} session notes (connect Master Google Doc in Lectures & Files to write straight to Google Docs).`,
        });
        stepIdx += 1;
      }

      // Step 3: Draft DSSG / ISGL
      if (doDraftAssignments) {
        updateLog(stepIdx, { status: 'running' });
        const assignTargets = selectedSessions.filter((s) => ['dssg', 'isgl', 'assignment'].includes(s.category));
        updateLog(stepIdx, {
          status: 'done',
          detail:
            assignTargets.length > 0
              ? `Found ${assignTargets.length} DSSG/ISGL session(s) in range — ready in DSSG/ISGL Prep tab.`
              : 'No DSSG/ISGL items selected in this window.',
        });
        stepIdx += 1;
      }

      // Step 4: Anki Slide Audit
      if (doAnkiAudit) {
        updateLog(stepIdx, { status: 'running' });
        const auditTargets = selectedSessions.filter((s) => ['lecture', 'module'].includes(s.category)).slice(0, 3);
        let staged = 0;
        for (const s of auditTargets) {
          const r = await fetch('/api/anki/audit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: s.id, session_title: s.title, deckPrefix: targetAnkiDeck }),
          });
          const d = await r.json();
          if (d.success) staged += 1;
        }
        updateLog(stepIdx, {
          status: 'done',
          detail: `Staged ${staged} in-house deck audit diff(s) into Anki Studio Approval Inbox.`,
        });
        stepIdx += 1;
      }

      // Step 5: Objective-Check Qs
      if (doGenerateOc) {
        updateLog(stepIdx, { status: 'running' });
        const ocTargets = selectedSessions.filter((s) => ['lecture', 'module'].includes(s.category)).slice(0, 3);
        let totalQs = 0;
        for (const s of ocTargets) {
          const r = await fetch('/api/school/questions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'generate_oc', session_id: s.id, count: 10 }),
          });
          const d = await r.json();
          if (d.success) totalQs += d.count || 0;
        }
        updateLog(stepIdx, { status: 'done', detail: `Added ${totalQs} Objective-Check Q(s) to Question Bank.` });
        stepIdx += 1;
      }

      // Step 6: Calendar Auto-Scheduling (respecting existing events & 11 PM–7 AM protected sleep!)
      if (doScheduleCalendar) {
        updateLog(stepIdx, { status: 'running' });
        const r = await fetch('/api/school/recommend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'batch',
            startDate,
            endDate,
            includeOverdueModules: true,
            maxModulesPerDay: 4,
            preferredStartHour: 7,
            commit: false,
          }),
        });
        const d = await r.json();
        const count = Array.isArray(d.plannedSlots) ? d.plannedSlots.length : 0;
        updateLog(stepIdx, {
          status: 'done',
          detail: `Planned ${count} non-overlapping study block(s) between 7 AM–11 PM. Review & commit in Planner tab.`,
        });
      }

      onCompleted?.();
    } finally {
      setRunning(false);
    }
  };

  const handleCopyAntigravityHandoff = async () => {
    const actions: string[] = [];
    if (doElentraPull) actions.push('Pull slides/docs & Panopto captions into my Drive folder and link to each Kevin-OS session card');
    if (doPreWriteNotes) actions.push('Pre-write slide-aligned OneNote-ready notes into my Cumulative Semester Google Doc under Block -> Week subtabs using my exact prefixes (** online module, ++ lecture, == DSSG, ^^ ISGL)');
    if (doDraftAssignments) actions.push('Complete selected DSSGs & ISGLs in my bulleted + bolded key terms + verified clickable source links format inside the Google Doc (black text so I can highlight discussed points in red during class)');
    if (doAnkiAudit) actions.push(`While writing each session note, audit my in-house Schulich Anki deck (${targetAnkiDeck}) against the slides/notes (prioritizing any red-highlighted discussed-in-class concepts) and stage edits/outdated suspend-or-delete/new cards in Approval Inbox`);
    if (doGenerateOc) actions.push('Generate Objective-Check Qs (<=20/lecture)');
    if (doScheduleCalendar) actions.push('Schedule study blocks onto Google Calendar around existing events and protected 11 PM–7 AM sleep');

    const prompt = `Run my selective Kevin-OS "Plan My Week" prep (${startDate} to ${endDate}) using the schulich-weekly-prep skill and Google AI Pro Frontier reasoning + live web search citations.

SELECTED ACTIONS:
${actions.map((a, i) => `${i + 1}. ${a}`).join('\n')}

SELECTED SCHULICH SESSIONS (${selectedSessions.length}):
${selectedSessions.map((s) => `- [${s.category.toUpperCase()}] ${s.session_date || ''} · ${s.title} (session_id: ${s.id})`).join('\n')}

Save all finished notes, DSSG/ISGL drafts, Q-bank items, and Anki audit diffs straight into Kevin-OS Supabase & OneDrive Notes/*.md.`;

    await navigator.clipboard.writeText(prompt);
    setHandoffCopied(true);
  };

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#11121A] border border-cyan-500/40 shadow-2xl">
        <div className="sticky top-0 z-10 px-5 py-4 border-b border-zinc-800 bg-[#0D0E15]/95 backdrop-blur flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-indigo-500 to-cyan-500 flex items-center justify-center">
              <Calendar className="h-4.5 w-4.5 text-white" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">Plan My Week — Manual Selective Prep Wizard</h2>
              <p className="text-[11px] text-zinc-400">
                Run whenever you want (Friday, Saturday, Sunday, or mid-week) — check only what you want done right now.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={running}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Step 1: Date Range */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="text-zinc-400 block mb-1">From Date</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white [color-scheme:dark]"
              />
            </div>
            <div>
              <label className="text-zinc-400 block mb-1">To Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white [color-scheme:dark]"
              />
            </div>
            <button
              onClick={() => void loadRangeSessions()}
              disabled={loadingSessions}
              className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 font-medium cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingSessions ? 'animate-spin text-cyan-400' : ''}`} />
              <span>Load Elentra Sessions</span>
            </button>
          </div>

          {/* Step 2: Select Exact Sessions */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">
                1. Pick Exact Sessions ({selectedSessionIds.size}/{sessions.length} selected)
              </span>
              <div className="flex gap-2 text-[11px]">
                <button
                  onClick={() => setSelectedSessionIds(new Set(sessions.map((s) => s.id)))}
                  className="text-cyan-300 hover:underline cursor-pointer"
                >
                  Select All
                </button>
                <button
                  onClick={() => setSelectedSessionIds(new Set())}
                  className="text-zinc-400 hover:underline cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1 rounded-xl border border-zinc-800 bg-[#0B0C12] p-2.5">
              {loadingSessions ? (
                <div className="py-6 text-center text-zinc-500">Syncing sessions from Schulich Elentra...</div>
              ) : sessions.length === 0 ? (
                <div className="py-6 text-center text-zinc-500">No Elentra sessions found in this date range.</div>
              ) : (
                sessions.map((s) => {
                  const checked = selectedSessionIds.has(s.id);
                  const flags = s.status_flags || {};
                  return (
                    <label
                      key={s.id}
                      className={`flex items-center justify-between gap-2 p-2 rounded-lg border cursor-pointer ${
                        checked ? 'bg-cyan-500/10 border-cyan-500/35' : 'bg-zinc-900/40 border-zinc-800/80'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedSessionIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(s.id)) next.delete(s.id);
                              else next.add(s.id);
                              return next;
                            })
                          }
                          className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                        />
                        <span className="font-mono text-[10px] text-zinc-500 shrink-0">{s.session_date}</span>
                        <span className="text-[10px] font-mono uppercase px-1.5 rounded bg-zinc-800 text-cyan-300 shrink-0">
                          {s.category}
                        </span>
                        <span className="text-white truncate">{s.title}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0 text-[9px]">
                        {flags.pulled && <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300">Pulled</span>}
                        {flags.notes_ready && <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300">Notes</span>}
                        {flags.captions_pending && <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300">SRT Pending</span>}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          {/* Step 3: Select Exact Prep Actions */}
          <div className="space-y-2">
            <div className="font-semibold text-white">2. Choose Which Prep Tasks to Run</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doElentraPull} onChange={(e) => setDoElentraPull(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div>
                  <div className="text-white font-medium flex items-center gap-1.5">
                    <span>Pull Elentra Slides &amp; Panopto Captions</span>
                    {!isDesktop && <Laptop className="h-3 w-3 text-amber-400" />}
                  </div>
                  <div className="text-[11px] text-zinc-400">Uses persistent Western SSO in Kevin-OS Desktop</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doPreWriteNotes} onChange={(e) => setDoPreWriteNotes(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div>
                  <div className="text-white font-medium">Pre-Write Editable Lecture Notes</div>
                  <div className="text-[11px] text-zinc-400">Slide-synced notes + Panopto exam signals + OneDrive .md</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doDraftAssignments} onChange={(e) => setDoDraftAssignments(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div>
                  <div className="text-white font-medium">Prep Selected DSSGs &amp; ISGLs</div>
                  <div className="text-[11px] text-zinc-400">Your bulleted + bold + clickable source link format</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doAnkiAudit} onChange={(e) => setDoAnkiAudit(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div className="flex-1">
                  <div className="text-white font-medium">Audit In-House Schulich Anki Deck</div>
                  <input
                    type="text"
                    value={targetAnkiDeck}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setTargetAnkiDeck(e.target.value)}
                    placeholder="Target deck (e.g. FoM)"
                    className="mt-1 w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-[11px] text-cyan-200"
                  />
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doGenerateOc} onChange={(e) => setDoGenerateOc(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div>
                  <div className="text-white font-medium">Generate Objective-Check Questions</div>
                  <div className="text-[11px] text-zinc-400">Quick post-lecture checks (≤20/lecture)</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0D0F16] border border-zinc-800 cursor-pointer">
                <input type="checkbox" checked={doScheduleCalendar} onChange={(e) => setDoScheduleCalendar(e.target.checked)} className="mt-0.5 h-3.5 w-3.5" />
                <div>
                  <div className="text-white font-medium">Auto-Slot Google Calendar Blocks</div>
                  <div className="text-[11px] text-zinc-400">Respects existing events &amp; 11 PM–7 AM sleep</div>
                </div>
              </label>
            </div>
          </div>

          {/* Live Execution Logs */}
          {logs.length > 0 && (
            <div className="space-y-1.5 p-3.5 rounded-xl bg-[#0B0C13] border border-zinc-800">
              {logs.map((l, idx) => (
                <div key={idx} className="flex items-start justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    {l.status === 'running' && <RefreshCw className="h-3.5 w-3.5 text-cyan-400 animate-spin" />}
                    {l.status === 'done' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                    {l.status === 'failed' && <X className="h-3.5 w-3.5 text-rose-400" />}
                    {l.status === 'pending' && <span className="h-2 w-2 rounded-full bg-zinc-600 ml-1" />}
                    {l.status === 'skipped' && <span className="h-2 w-2 rounded-full bg-amber-400 ml-1" />}
                    <span className="text-white font-medium">{l.label}</span>
                  </div>
                  {l.detail && <span className="text-[11px] text-zinc-400 text-right max-w-sm">{l.detail}</span>}
                </div>
              ))}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
            <button
              onClick={handleCopyAntigravityHandoff}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-200 font-semibold cursor-pointer"
            >
              {handoffCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              <span>
                {handoffCopied
                  ? 'Copied Scope for Antigravity!'
                  : 'Hand Off Scope → Antigravity (Google AI Pro Frontier)'}
              </span>
            </button>

            <button
              onClick={handleRunInApp}
              disabled={running || selectedSessionIds.size === 0}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-50 text-white font-semibold cursor-pointer"
            >
              {running ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              <span>{running ? 'Running Selected Prep...' : 'Run Selected In-App'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
