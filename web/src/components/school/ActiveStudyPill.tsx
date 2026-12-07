'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Pause, Timer } from 'lucide-react';
import {
  ACTIVE_STUDY_EVENT,
  computeDraftElapsedSeconds,
  formatTimerClock,
  loadActiveStudyDraftLocal,
  saveActiveStudyDraftLocal,
} from '@/lib/study-timer-client';
import { playRestCompleteChime } from '@/lib/workout-audio';
import { ActiveStudyDraft } from '@/types/study';

function ActiveStudyPillInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [draft, setDraft] = useState<ActiveStudyDraft | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const sync = () => setDraft(loadActiveStudyDraftLocal());
    sync();
    window.addEventListener(ACTIVE_STUDY_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(ACTIVE_STUDY_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    if (!draft) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      // Chime once if a countdown timer completes while browsing another page
      if (
        draft.mode === 'timer' &&
        draft.runningSinceMs &&
        draft.chimeEnabled &&
        !draft.chimePlayed &&
        draft.targetSeconds > 0
      ) {
        const elapsed = computeDraftElapsedSeconds(draft, t);
        if (elapsed >= draft.targetSeconds) {
          playRestCompleteChime();
          const updated: ActiveStudyDraft = { ...draft, chimePlayed: true };
          saveActiveStudyDraftLocal(updated);
          setDraft(updated);
        }
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [draft]);

  const isOnStudyPage =
    pathname.startsWith('/study') ||
    (pathname.startsWith('/school') && (searchParams.get('tab') || '').toLowerCase() === 'study');

  if (!draft || isOnStudyPage) return null;

  const isRunning = Boolean(draft.runningSinceMs);
  const elapsed = computeDraftElapsedSeconds(draft, nowMs);
  const isTimerDone = draft.mode === 'timer' && draft.targetSeconds > 0 && elapsed >= draft.targetSeconds;
  const displayClock =
    draft.mode === 'timer'
      ? isTimerDone
        ? `+${formatTimerClock(elapsed - draft.targetSeconds)}`
        : formatTimerClock(Math.max(0, draft.targetSeconds - elapsed))
      : formatTimerClock(elapsed, elapsed >= 3600);

  return (
    <Link
      href="/study"
      className="fixed bottom-20 md:bottom-6 right-16 md:right-20 z-40 flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-[#12121A]/95 hover:bg-[#191926] text-white border shadow-2xl backdrop-blur-md transition"
      style={{
        borderColor: isTimerDone ? 'rgba(245,158,11,0.7)' : `${draft.projectColor}88`,
        boxShadow: `0 12px 32px -10px ${draft.projectColor}55`,
      }}
      title="Return to active study session"
    >
      <span
        className={`h-2.5 w-2.5 rounded-full shrink-0 ${isRunning ? 'animate-pulse' : 'opacity-50'}`}
        style={{ backgroundColor: isTimerDone ? '#f59e0b' : draft.projectColor }}
      />
      <span className="text-sm leading-none">{draft.projectEmoji}</span>
      <div className="text-left leading-tight">
        <div className="text-[11px] font-bold tracking-tight flex items-center gap-1.5">
          <span className="max-w-[110px] truncate">{draft.projectName}</span>
          <span className="font-mono tabular-nums text-cyan-200">{displayClock}</span>
        </div>
        <div className="text-[10px] text-zinc-400 flex items-center gap-1">
          {isTimerDone ? (
            <span className="text-amber-300 font-semibold">Timer done · Finish &amp; log</span>
          ) : isRunning ? (
            <>
              <Timer className="h-2.5 w-2.5 text-cyan-400" />
              <span>Studying · Tap to open</span>
            </>
          ) : (
            <>
              <Pause className="h-2.5 w-2.5 text-zinc-400" />
              <span>Paused · {formatTimerClock(elapsed)} logged</span>
            </>
          )}
        </div>
      </div>
    </Link>
  );
}

export default function ActiveStudyPill() {
  return (
    <Suspense fallback={null}>
      <ActiveStudyPillInner />
    </Suspense>
  );
}
