'use client';

import React from 'react';
import Link from 'next/link';
import { GraduationCap, Timer } from 'lucide-react';
import StudyTimerTab from '@/components/school/StudyTimerTab';

export default function StudyTimerPage() {
  return (
    <div className="min-h-screen bg-[#0A0A0D] text-white">
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-[#0F0F14]/95 backdrop-blur-md px-4 sm:px-8 py-3.5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-cyan-500 via-indigo-500 to-violet-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <Timer className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-white flex items-center gap-2">
                <span>Study Timer</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/25 font-mono">
                  Focus · Running Totals
                </span>
              </h1>
              <p className="text-xs text-zinc-400">
                Stopwatch, countdown &amp; Pomodoro cycles · Subject totals · Retroactive School Google Calendar blocks
              </p>
            </div>
          </div>

          <Link
            href="/school?tab=notebooks"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-900 border border-zinc-800 hover:border-cyan-500/40 transition"
          >
            <GraduationCap className="h-3.5 w-3.5 text-cyan-400" />
            <span>Open Lectures &amp; Files</span>
          </Link>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-6">
        <StudyTimerTab />
      </main>
    </div>
  );
}
