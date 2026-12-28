'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Brain,
  LayoutGrid,
  RefreshCw,
  RotateCcw,
  Target,
  X,
} from 'lucide-react';
import { SchoolQuestion, SchoolQuestionAttempt } from '@/types/school';

interface TopicWeakSpot {
  topic: string;
  total: number;
  attempted: number;
  correct: number;
  missed: number;
  flagged: number;
  accuracyPct: number | null;
}

interface WeakSpotsTabProps {
  onRetryMisses?: (topic?: string) => void;
  onOpenAnkiInbox?: () => void;
}

export default function WeakSpotsTab({ onRetryMisses, onOpenAnkiInbox }: WeakSpotsTabProps) {
  const [loading, setLoading] = useState(true);
  const [layout, setLayout] = useState<'bars' | 'tiles'>('bars');
  const [weakSpots, setWeakSpots] = useState<TopicWeakSpot[]>([]);
  const [questions, setQuestions] = useState<SchoolQuestion[]>([]);
  const [attempts, setAttempts] = useState<Record<string, SchoolQuestionAttempt>>({});
  const [errataQuestions, setErrataQuestions] = useState<SchoolQuestion[]>([]);
  const [sendingAnki, setSendingAnki] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/school/questions?semester=winter-2027');
      const data = await res.json();
      if (data.success) {
        setQuestions(data.questions || []);
        setAttempts(data.attempts || {});
        setWeakSpots(data.weakSpots || []);
        setErrataQuestions(data.errataQuestions || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const missedQuestions = questions.filter((q) => {
    const att = attempts[q.id];
    return Boolean(att && att.picked && att.picked.length > 0 && !att.is_correct);
  });

  const handleSendMissesToAnki = async () => {
    if (missedQuestions.length === 0) return;
    setSendingAnki(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/school/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_misses_to_anki',
          question_ids: missedQuestions.slice(0, 12).map((q) => q.id),
        }),
      });
      const data = await res.json();
      if (data.success) {
        setFeedback(data.message || 'Staged Anki cards into Approval Inbox!');
      } else {
        setFeedback(data.error || 'Failed to stage Anki cards.');
      }
    } finally {
      setSendingAnki(false);
    }
  };

  if (loading) {
    return <div className="py-16 text-center text-xs text-zinc-400">Calculating weak spots &amp; errata...</div>;
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between">
          <span>✅ {feedback}</span>
          <div className="flex items-center gap-2">
            {onOpenAnkiInbox && (
              <button onClick={onOpenAnkiInbox} className="underline text-cyan-300 font-semibold cursor-pointer">
                Open Anki Inbox
              </button>
            )}
            <button onClick={() => setFeedback(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Top Action Header */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Target className="h-4.5 w-4.5 text-rose-400" />
            <span>Weak Spots Analytics ({missedQuestions.length} Missed · {errataQuestions.length} Key Errata)</span>
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Accuracy sorted lowest-first across all Schulich topics, plus professor/Q-bank answer-key contradictions caught against your slides.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setLayout(layout === 'bars' ? 'tiles' : 'bars')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 cursor-pointer"
          >
            {layout === 'bars' ? <LayoutGrid className="h-3.5 w-3.5" /> : <BarChart3 className="h-3.5 w-3.5" />}
            <span>{layout === 'bars' ? 'Tiles' : 'Bars'}</span>
          </button>

          {missedQuestions.length > 0 && onRetryMisses && (
            <button
              onClick={() => onRetryMisses()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/35 text-rose-200 text-xs font-semibold cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Retry All Misses ({missedQuestions.length})</span>
            </button>
          )}

          {missedQuestions.length > 0 && (
            <button
              onClick={handleSendMissesToAnki}
              disabled={sendingAnki}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-purple-500 to-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              {sendingAnki ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Brain className="h-3.5 w-3.5" />}
              <span>Turn Misses → Anki Inbox</span>
            </button>
          )}
        </div>
      </div>

      {/* Topic Accuracy Breakdown */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-5 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">Accuracy by Topic</h3>
        {weakSpots.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-500">
            Answer practice questions in the Question Bank tab to populate live weak-spot analytics.
          </div>
        ) : layout === 'bars' ? (
          <div className="space-y-2.5">
            {weakSpots.map((ws) => {
              const pct = ws.accuracyPct ?? 0;
              const barColor =
                ws.accuracyPct === null
                  ? 'bg-zinc-700'
                  : pct < 60
                  ? 'bg-rose-500'
                  : pct < 80
                  ? 'bg-amber-400'
                  : 'bg-emerald-400';
              return (
                <div key={ws.topic} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <button
                      onClick={() => onRetryMisses?.(ws.topic)}
                      className="font-medium text-white hover:text-cyan-300 cursor-pointer"
                    >
                      {ws.topic}
                    </button>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {ws.accuracyPct !== null ? `${ws.accuracyPct}%` : 'Unseen'} · {ws.correct}/{ws.attempted} ({ws.total} Qs)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-zinc-900 overflow-hidden">
                    <div className={`h-full ${barColor} transition-all`} style={{ width: `${ws.accuracyPct ?? 4}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {weakSpots.map((ws) => (
              <button
                key={ws.topic}
                onClick={() => onRetryMisses?.(ws.topic)}
                className="text-left p-3.5 rounded-xl bg-[#0C0D14] border border-zinc-800 hover:border-cyan-500/40 space-y-1 cursor-pointer"
              >
                <div className="text-xs font-semibold text-white truncate">{ws.topic}</div>
                <div className="text-xl font-bold font-mono text-cyan-300">
                  {ws.accuracyPct !== null ? `${ws.accuracyPct}%` : '—'}
                </div>
                <div className="text-[10px] text-zinc-400">
                  {ws.correct} correct · {ws.missed} missed · {ws.flagged} flagged
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Answer-Key Fixes (Errata) Panel */}
      <div className="rounded-2xl border border-amber-500/35 bg-[#121218] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            <span>Answer-Key Fixes &amp; Errata ({errataQuestions.length})</span>
          </h3>
          <span className="text-[11px] text-zinc-400">Professor / Q-bank keys that contradict slides or rationales</span>
        </div>

        {errataQuestions.length === 0 ? (
          <div className="py-6 text-center text-xs text-zinc-500">
            No answer-key errata flagged yet. When you parse a Schulich Q-bank PDF, Gemini solves every question independently and logs suspicious keys right here.
          </div>
        ) : (
          <div className="space-y-2.5">
            {errataQuestions.map((eq) => (
              <div key={eq.id} className="p-3.5 rounded-xl bg-amber-950/15 border border-amber-500/30 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-amber-300">
                  <span>{eq.id} · {eq.topic}</span>
                  <span>Defensible Key: {(eq.answer_keys || []).join(', ')} · {eq.ref}</span>
                </div>
                <div className="text-white line-clamp-2">{eq.stem}</div>
                <div className="text-amber-200 font-medium pt-0.5">⚠️ {eq.errata}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
