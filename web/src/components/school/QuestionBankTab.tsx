'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Flag,
  HelpCircle,
  List,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Shuffle,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { SchoolQuestion, SchoolQuestionAttempt, SchoolSession } from '@/types/school';

interface QuestionBankTabProps {
  initialStatusFilter?: 'all' | 'unseen' | 'done' | 'missed' | 'flagged';
  initialTopicFilter?: string;
}

export default function QuestionBankTab({
  initialStatusFilter = 'all',
  initialTopicFilter = 'all',
}: QuestionBankTabProps) {
  const [questions, setQuestions] = useState<SchoolQuestion[]>([]);
  const [attempts, setAttempts] = useState<Record<string, SchoolQuestionAttempt>>({});
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters & view state
  const [viewMode, setViewMode] = useState<'single' | 'list'>('single');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);
  const [topicFilter, setTopicFilter] = useState<string>(initialTopicFilter);
  const [shuffledOrder, setShuffledOrder] = useState<string[] | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [stickyQuestionId, setStickyQuestionId] = useState<string | null>(null);

  // Active question interaction state
  const [selectedLetters, setSelectedLetters] = useState<Record<string, string[]>>({});
  const [strikethroughs, setStrikethroughs] = useState<Record<string, string[]>>({});
  const [showHint, setShowHint] = useState<Record<string, boolean>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  // Inline spoiler-safe Ask AI state
  const [askOpen, setAskOpen] = useState(false);
  const [askInput, setAskInput] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [askHistory, setAskHistory] = useState<Record<string, Array<{ role: 'user' | 'assistant'; text: string }>>>({});

  // Generate / Import Questions modal
  const [genOpen, setGenOpen] = useState(false);
  const [genAction, setGenAction] = useState<'generate_oc' | 'generate_nbme' | 'parse_faculty_qbank'>('generate_oc');
  const [genSessionId, setGenSessionId] = useState('');
  const [genCourseName, setGenCourseName] = useState('Principles of Medicine');
  const [genWeekLabel, setGenWeekLabel] = useState('Week 1');
  const [genTopic, setGenTopic] = useState('');
  const [genCount, setGenCount] = useState(10);
  const [genRawText, setGenRawText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [qRes, sRes] = await Promise.all([
        fetch('/api/school/questions?semester=winter-2027'),
        fetch('/api/school/sessions?semester=winter-2027'),
      ]);
      const qData = await qRes.json();
      const sData = await sRes.json();
      if (qData.success) {
        setQuestions(Array.isArray(qData.questions) ? qData.questions : []);
        setAttempts(qData.attempts || {});
      }
      if (sData.success && Array.isArray(sData.sessions)) {
        setSessions(sData.sessions);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  useEffect(() => {
    setTopicFilter(initialTopicFilter);
  }, [initialTopicFilter]);

  const availableTopics = useMemo(
    () => Array.from(new Set(questions.map((q) => q.topic).filter(Boolean))).sort(),
    [questions]
  );

  const filteredQuestions = useMemo(() => {
    let list = questions.filter((q) => {
      if (q.id === stickyQuestionId) return true;
      if (sourceFilter !== 'all' && q.source !== sourceFilter) return false;
      if (topicFilter !== 'all' && q.topic !== topicFilter) return false;
      const att = attempts[q.id];
      const hasAnswered = Boolean(att && att.picked && att.picked.length > 0);
      if (statusFilter === 'unseen' && hasAnswered) return false;
      if (statusFilter === 'done' && !hasAnswered) return false;
      if (statusFilter === 'missed' && !(hasAnswered && !att.is_correct)) return false;
      if (statusFilter === 'flagged' && !att?.flagged) return false;
      return true;
    });

    if (shuffledOrder) {
      const rank = new Map(shuffledOrder.map((id, idx) => [id, idx]));
      list = [...list].sort((a, b) => (rank.get(a.id) ?? 99999) - (rank.get(b.id) ?? 99999));
    }
    return list;
  }, [questions, attempts, sourceFilter, statusFilter, topicFilter, shuffledOrder, stickyQuestionId]);

  const safeIndex = Math.min(currentIndex, Math.max(0, filteredQuestions.length - 1));
  const currentQ = filteredQuestions[safeIndex] || null;

  const toggleSelectLetter = (q: SchoolQuestion, letter: string) => {
    const att = attempts[q.id];
    if (att && att.picked && att.picked.length > 0) return; // already submitted
    const isMulti = (q.answer_keys || []).length > 1;
    setSelectedLetters((prev) => {
      const cur = prev[q.id] || [];
      if (!isMulti) return { ...prev, [q.id]: [letter] };
      return {
        ...prev,
        [q.id]: cur.includes(letter) ? cur.filter((l) => l !== letter) : [...cur, letter],
      };
    });
  };

  const toggleStrikethrough = (qId: string, letter: string) => {
    setStrikethroughs((prev) => {
      const cur = prev[qId] || attempts[qId]?.strikethroughs || [];
      return {
        ...prev,
        [qId]: cur.includes(letter) ? cur.filter((l) => l !== letter) : [...cur, letter],
      };
    });
  };

  const handleSubmitAnswer = async (q: SchoolQuestion) => {
    const picked = selectedLetters[q.id] || [];
    if (picked.length === 0) return;
    setSubmittingId(q.id);
    setStickyQuestionId(q.id);
    try {
      const res = await fetch('/api/school/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'attempt',
          question_id: q.id,
          picked,
          strikethroughs: strikethroughs[q.id] || [],
        }),
      });
      const data = await res.json();
      if (data.success && data.attempt) {
        setAttempts((prev) => ({ ...prev, [q.id]: data.attempt }));
      }
    } finally {
      setSubmittingId(null);
    }
  };

  const handleResetQuestion = async (q: SchoolQuestion) => {
    await fetch('/api/school/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'attempt', question_id: q.id, reset: true }),
    });
    setSelectedLetters((prev) => ({ ...prev, [q.id]: [] }));
    setAttempts((prev) => {
      const next = { ...prev };
      if (next[q.id]) next[q.id] = { ...next[q.id], picked: [], is_correct: false };
      return next;
    });
  };

  const handleToggleFlag = async (q: SchoolQuestion) => {
    const nextFlag = !attempts[q.id]?.flagged;
    const res = await fetch('/api/school/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'attempt', question_id: q.id, flagged: nextFlag }),
    });
    const data = await res.json();
    if (data.success && data.attempt) {
      setAttempts((prev) => ({ ...prev, [q.id]: data.attempt }));
    }
  };

  const handleAskAi = async (q: SchoolQuestion, customPrompt?: string) => {
    const promptStr = (customPrompt || askInput).trim();
    if (!promptStr) return;
    setAskLoading(true);
    setAskInput('');
    const prevHist = askHistory[q.id] || [];
    const nextHist = [...prevHist, { role: 'user' as const, text: promptStr }];
    setAskHistory((prev) => ({ ...prev, [q.id]: nextHist }));
    try {
      const submitted = Boolean(attempts[q.id]?.picked?.length);
      const res = await fetch('/api/school/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ask_question_ai',
          question_id: q.id,
          user_prompt: promptStr,
          submitted,
          history: prevHist,
        }),
      });
      const data = await res.json();
      if (data.success && data.reply) {
        setAskHistory((prev) => ({
          ...prev,
          [q.id]: [...nextHist, { role: 'assistant', text: data.reply }],
        }));
      }
    } finally {
      setAskLoading(false);
    }
  };

  const handleGenerateQuestions = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/school/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: genAction,
          session_id: genSessionId || null,
          course_name: genCourseName,
          week_label: genWeekLabel,
          topic: genTopic,
          count: genCount,
          raw_text: genRawText,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setBannerMsg(`Error: ${data.error || 'Could not build questions.'}`);
        return;
      }
      setGenOpen(false);
      setGenRawText('');
      setBannerMsg(
        `Added ${data.count} question(s) using ${data.modelUsed}${data.errataCount ? ` (${data.errataCount} answer-key errata flagged!)` : ''}!`
      );
      await loadData();
    } finally {
      setGenerating(false);
    }
  };

  const renderQuestionCard = (q: SchoolQuestion) => {
    const att = attempts[q.id];
    const submitted = Boolean(att && att.picked && att.picked.length > 0);
    const activePicks = submitted ? att.picked : selectedLetters[q.id] || [];
    const activeStrikes = strikethroughs[q.id] || att?.strikethroughs || [];
    const ansSet = new Set((q.answer_keys || []).map((a) => a.toUpperCase()));
    const qHist = askHistory[q.id] || [];

    return (
      <div key={q.id} className="rounded-2xl border border-zinc-800 bg-[#121218] p-5 space-y-4 shadow-sm">
        {/* Meta Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[10px]">
            <span className="font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 uppercase">
              {q.source}
            </span>
            <span className="font-mono text-zinc-400">{q.topic}</span>
            <span className="font-mono text-zinc-500">{q.week_label}</span>
            <span className="font-mono text-zinc-600">{q.id}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {q.hint && !submitted && (
              <button
                onClick={() => setShowHint((p) => ({ ...p, [q.id]: !p[q.id] }))}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-amber-300 hover:border-amber-500/40 cursor-pointer"
              >
                <HelpCircle className="h-3 w-3" /> Hint
              </button>
            )}
            <button
              onClick={() => void handleToggleFlag(q)}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] cursor-pointer ${
                att?.flagged
                  ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                  : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-white'
              }`}
            >
              <Flag className="h-3 w-3" /> {att?.flagged ? 'Flagged' : 'Flag'}
            </button>
            <button
              onClick={() => setAskOpen((v) => !v)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-[11px] text-indigo-200 cursor-pointer"
            >
              <Bot className="h-3 w-3" /> Ask AI
            </button>
          </div>
        </div>

        {/* Stem */}
        <div className="text-sm text-white leading-relaxed whitespace-pre-line">{q.stem}</div>

        {/* Optional Images (Anatomy Pins, ECGs, Histology) */}
        {q.images_json && q.images_json.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {q.images_json.map((img, i) => (
              <figure key={i} className="rounded-xl overflow-hidden border border-zinc-800 bg-black/40 p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.url} alt={img.caption || 'Question figure'} className="w-full h-auto rounded-lg" />
                {img.caption && <figcaption className="text-[10px] text-zinc-400 mt-1">{img.caption}</figcaption>}
              </figure>
            ))}
          </div>
        )}

        {showHint[q.id] && !submitted && q.hint && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            💡 <strong>Hint:</strong> {q.hint}
          </div>
        )}

        {/* Answer Options (Right-Click to Strikethrough!) */}
        <div className="space-y-2">
          <div className="text-[10px] text-zinc-500">
            Click to select · Right-click an option to strikethrough
            {(q.answer_keys || []).length > 1 ? ' · Select all that apply' : ''}
          </div>
          {(q.options_json || []).map(([letter, text]) => {
            const isPicked = activePicks.includes(letter);
            const isCorrectOpt = ansSet.has(letter.toUpperCase());
            const isStruck = activeStrikes.includes(letter);

            let cardStyle = 'bg-[#0C0D14] border-zinc-800 hover:border-zinc-600 text-zinc-200';
            if (submitted) {
              if (isCorrectOpt) cardStyle = 'bg-emerald-950/40 border-emerald-500/50 text-emerald-100';
              else if (isPicked && !isCorrectOpt) cardStyle = 'bg-rose-950/40 border-rose-500/50 text-rose-100';
            } else if (isPicked) {
              cardStyle = 'bg-cyan-500/15 border-cyan-500/60 text-white';
            }

            return (
              <div
                key={letter}
                onClick={() => toggleSelectLetter(q, letter)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  toggleStrikethrough(q.id, letter);
                }}
                className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-3 transition cursor-pointer select-none ${cardStyle}`}
              >
                <div className="flex items-start gap-2.5 flex-1">
                  <span className="font-mono font-bold text-cyan-300 shrink-0">{letter}.</span>
                  <span className={isStruck && !submitted ? 'line-through opacity-45' : ''}>{text}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {submitted && isCorrectOpt && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
                  {submitted && isPicked && !isCorrectOpt && <XCircle className="h-4 w-4 text-rose-400" />}
                </div>
              </div>
            );
          })}
        </div>

        {/* Submit / Try Again Row */}
        <div className="flex items-center justify-between pt-1">
          {!submitted ? (
            <button
              onClick={() => void handleSubmitAnswer(q)}
              disabled={submittingId === q.id || activePicks.length === 0}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
            >
              {submittingId === q.id ? 'Checking...' : 'Submit Answer'}
            </button>
          ) : (
            <div className="flex items-center gap-3">
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                  att.is_correct
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                }`}
              >
                {att.is_correct ? '✓ Correct' : `✗ Incorrect · Key: ${(q.answer_keys || []).join(', ')}`}
              </span>
              <button
                onClick={() => void handleResetQuestion(q)}
                className="flex items-center gap-1 text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" /> Try Again
              </button>
            </div>
          )}

          {q.ref && <span className="text-[11px] font-mono text-zinc-500">Ref: {q.ref}</span>}
        </div>

        {/* Full Post-Submit Explanation + Every Answer Choice + Errata */}
        {submitted && (
          <div className="p-4 rounded-xl bg-[#0B0C13] border border-zinc-800 space-y-3 text-xs">
            {q.errata && (
              <div className="p-3 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <strong>Answer-Key Errata Flagged:</strong> {q.errata}
                </div>
              </div>
            )}

            {q.explanation && (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 mb-1">Core Rule</div>
                <p className="text-zinc-200 leading-relaxed">{q.explanation}</p>
              </div>
            )}

            {q.why_json && Object.keys(q.why_json).length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-zinc-800">
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                  Every Answer Choice
                </div>
                {Object.entries(q.why_json).map(([letter, reason]) => (
                  <div key={letter} className="text-zinc-300 leading-relaxed">
                    <span
                      className={`font-mono font-bold mr-1.5 ${
                        ansSet.has(letter.toUpperCase()) ? 'text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {letter}:
                    </span>
                    <span>{reason}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Inline Spoiler-Safe Ask AI Panel */}
        {askOpen && (
          <div className="p-3.5 rounded-xl bg-[#101120] border border-indigo-500/35 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-indigo-200 flex items-center gap-1.5">
                <Bot className="h-3.5 w-3.5 text-cyan-400" />
                Ask Gemini About This Question {!submitted && '(Spoiler-Safe Mode)'}
              </span>
              <button onClick={() => setAskOpen(false)} className="text-zinc-500 hover:text-white cursor-pointer">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(submitted
                ? ['Explain why the distractors are wrong', 'Give me a 1-line mnemonic', 'How could this be tested differently?']
                : ['Give me a clinical nudge without spoiling', 'What key lab/finding in the stem matters most?']
              ).map((chip) => (
                <button
                  key={chip}
                  onClick={() => void handleAskAi(q, chip)}
                  disabled={askLoading}
                  className="px-2 py-1 rounded-lg bg-zinc-900 hover:bg-indigo-500/20 border border-zinc-700 text-[11px] text-zinc-300 cursor-pointer"
                >
                  {chip}
                </button>
              ))}
            </div>

            {qHist.length > 0 && (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {qHist.map((m, idx) => (
                  <div
                    key={idx}
                    className={`p-2.5 rounded-lg ${
                      m.role === 'user' ? 'bg-cyan-500/15 text-cyan-100 ml-6' : 'bg-zinc-900 text-zinc-200 mr-6'
                    }`}
                  >
                    {m.text}
                  </div>
                ))}
              </div>
            )}

            <div className="flex gap-2">
              <input
                type="text"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAskAi(q);
                }}
                placeholder="Ask a follow-up about this vignette..."
                className="flex-1 bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
              />
              <button
                onClick={() => void handleAskAi(q)}
                disabled={askLoading || !askInput.trim()}
                className="px-3 py-1.5 rounded-lg bg-indigo-500 text-white font-semibold cursor-pointer"
              >
                {askLoading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Filter & Generator Bar */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <ClipboardCheck className="h-4.5 w-4.5 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">
              Schulich Question Bank ({filteredQuestions.length} shown · {questions.length} total)
            </h2>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
              Winter 2027 Only
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setViewMode(viewMode === 'single' ? 'list' : 'single')}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 cursor-pointer"
            >
              {viewMode === 'single' ? <List className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
              <span>{viewMode === 'single' ? 'List View' : 'One at a Time'}</span>
            </button>
            <button
              onClick={() => {
                const ids = questions.map((q) => q.id).sort(() => Math.random() - 0.5);
                setShuffledOrder(ids);
                setCurrentIndex(0);
              }}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 cursor-pointer"
            >
              <Shuffle className="h-3.5 w-3.5" />
              <span>Shuffle</span>
            </button>
            <button
              onClick={() => setGenOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Generate / Import Qs</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setCurrentIndex(0);
            }}
            className="bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
          >
            <option value="all">All Sources</option>
            <option value="prof">Professor / Schulich QBank</option>
            <option value="oc">Objective Checks (Post-Lecture)</option>
            <option value="nbme">NBME / MCCQE Vignettes</option>
            <option value="anatomy_pin">Anatomy Pins</option>
            <option value="ecg">ECG Drills</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setStickyQuestionId(null);
              setCurrentIndex(0);
            }}
            className="bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
          >
            <option value="all">Show: All</option>
            <option value="unseen">Unseen Only</option>
            <option value="done">Answered</option>
            <option value="missed">Missed Only</option>
            <option value="flagged">Flagged Only</option>
          </select>

          <select
            value={topicFilter}
            onChange={(e) => {
              setTopicFilter(e.target.value);
              setCurrentIndex(0);
            }}
            className="bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
          >
            <option value="all">All Topics ({availableTopics.length})</option>
            {availableTopics.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        {bannerMsg && (
          <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-xs text-cyan-200 flex items-center justify-between">
            <span>✨ {bannerMsg}</span>
            <button onClick={() => setBannerMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-16 text-center text-xs text-zinc-400">Loading Question Bank...</div>
      ) : filteredQuestions.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-[#121218]/60 p-12 text-center space-y-3">
          <ClipboardCheck className="h-10 w-10 text-cyan-400/70 mx-auto" />
          <div className="text-sm font-semibold text-white">No questions match this filter yet</div>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            Generate Objective-Check questions right after a lecture, build NBME/MCCQE vignettes, or paste a Schulich Q-Bank PDF to parse verbatim with automatic Answer-Key Errata auditing.
          </p>
          <button
            onClick={() => setGenOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 text-white text-xs font-semibold cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Generate or Parse Questions</span>
          </button>
        </div>
      ) : viewMode === 'single' && currentQ ? (
        <div className="space-y-3">
          {renderQuestionCard(currentQ)}
          <div className="flex items-center justify-between">
            <button
              onClick={() => {
                setStickyQuestionId(null);
                setCurrentIndex((i) => Math.max(0, i - 1));
              }}
              disabled={safeIndex === 0}
              className="flex items-center gap-1 px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 disabled:opacity-40 text-xs text-zinc-200 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </button>
            <span className="text-xs font-mono text-zinc-400">
              Question {safeIndex + 1} / {filteredQuestions.length}
            </span>
            <button
              onClick={() => {
                setStickyQuestionId(null);
                setCurrentIndex((i) => Math.min(filteredQuestions.length - 1, i + 1));
              }}
              disabled={safeIndex >= filteredQuestions.length - 1}
              className="flex items-center gap-1 px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 disabled:opacity-40 text-xs text-zinc-200 cursor-pointer"
            >
              Next <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">{filteredQuestions.map((q) => renderQuestionCard(q))}</div>
      )}

      {/* Generate / Parse Modal */}
      {genOpen && (
        <div
          className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setGenOpen(false);
          }}
        >
          <form
            onSubmit={handleGenerateQuestions}
            className="w-full max-w-2xl rounded-2xl bg-[#11121A] border border-zinc-700 p-5 space-y-3.5 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Generate or Parse Practice Questions</h3>
              <button type="button" onClick={() => setGenOpen(false)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'generate_oc', label: 'Objective Checks (≤20)' },
                { id: 'generate_nbme', label: 'NBME / MCCQE Vignettes' },
                { id: 'parse_faculty_qbank', label: 'Parse Schulich Q-Bank + Errata' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setGenAction(m.id as typeof genAction)}
                  className={`p-2.5 rounded-xl border text-center font-semibold cursor-pointer ${
                    genAction === m.id
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="text-zinc-400 block mb-1">Link to Session (Optional)</label>
                <select
                  value={genSessionId}
                  onChange={(e) => setGenSessionId(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-white"
                >
                  <option value="">— Paste content below —</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Course / Block</label>
                <input
                  type="text"
                  value={genCourseName}
                  onChange={(e) => setGenCourseName(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Week / Count</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={genWeekLabel}
                    onChange={(e) => setGenWeekLabel(e.target.value)}
                    className="w-2/3 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-white"
                  />
                  <input
                    type="number"
                    min={3}
                    max={20}
                    value={genCount}
                    onChange={(e) => setGenCount(parseInt(e.target.value, 10) || 10)}
                    className="w-1/3 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-white font-mono"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="text-zinc-400 block mb-1">Topic Label (Optional)</label>
              <input
                type="text"
                value={genTopic}
                onChange={(e) => setGenTopic(e.target.value)}
                placeholder="e.g. Hemostasis & Platelets"
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
              />
            </div>

            <div>
              <label className="text-zinc-400 block mb-1">
                {genAction === 'parse_faculty_qbank'
                  ? 'Paste Faculty / Schulich Q-Bank Questions (Stems, Options & Keys)'
                  : 'Optional Extra Slide Text / Objectives (auto-loads from linked session if blank)'}
              </label>
              <textarea
                rows={6}
                value={genRawText}
                onChange={(e) => setGenRawText(e.target.value)}
                placeholder="Paste content here..."
                className="w-full bg-zinc-900 border border-zinc-700 rounded-xl p-2.5 text-white"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                className="px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={generating}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 text-white font-semibold cursor-pointer"
              >
                {generating && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>{generating ? 'Building Questions...' : 'Build & Save'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
