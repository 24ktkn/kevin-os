'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Dumbbell, Timer } from 'lucide-react';
import {
  ACTIVE_WORKOUT_EVENT,
  formatDurationClock,
  loadActiveWorkoutDraftLocal,
} from '@/lib/workout-audio';
import { ActiveWorkoutDraft } from '@/types/workout';

/**
 * Floating global mini-pill shown across Kevin-OS whenever a live workout is running
 * and Kevin navigates to /health, /, /school, etc. between sets.
 */
export default function ActiveWorkoutPill() {
  const pathname = usePathname();
  const [draft, setDraft] = useState<ActiveWorkoutDraft | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const sync = () => setDraft(loadActiveWorkoutDraftLocal());
    sync();
    window.addEventListener(ACTIVE_WORKOUT_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(ACTIVE_WORKOUT_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    if (!draft) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [draft]);

  if (!draft || pathname.startsWith('/workouts')) return null;

  const elapsedSecs = Math.max(0, Math.floor((nowMs - Date.parse(draft.startedAt)) / 1000));
  const restRemaining =
    draft.restTimer?.active && draft.restTimer.endsAtMs
      ? Math.max(0, Math.ceil((draft.restTimer.endsAtMs - nowMs) / 1000))
      : 0;

  return (
    <Link
      href="/workouts"
      className="fixed bottom-20 md:bottom-6 left-4 md:left-72 z-40 flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-gradient-to-r from-emerald-600/95 to-cyan-600/95 hover:from-emerald-500 hover:to-cyan-500 text-white border border-emerald-300/30 shadow-xl shadow-emerald-950/60 backdrop-blur-md transition"
    >
      <span className="h-2 w-2 rounded-full bg-white animate-ping" />
      <Dumbbell className="h-4 w-4 shrink-0" />
      <div className="text-left leading-tight">
        <div className="text-[11px] font-extrabold tracking-tight flex items-center gap-1.5">
          <span>{draft.title || draft.splitDay}</span>
          <span className="font-mono text-emerald-100">{formatDurationClock(elapsedSecs)}</span>
        </div>
        {restRemaining > 0 ? (
          <div className="text-[10px] font-bold text-amber-100 flex items-center gap-1">
            <Timer className="h-3 w-3" />
            <span>Rest {formatDurationClock(restRemaining)}</span>
          </div>
        ) : (
          <div className="text-[10px] text-emerald-100">Tap to return to live workout</div>
        )}
      </div>
    </Link>
  );
}
