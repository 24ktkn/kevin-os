'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  Bot,
  Clock,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Stethoscope,
} from 'lucide-react';
import { MedTutorMode, SchoolSession } from '@/types/school';

const MODES: Array<{ id: MedTutorMode; label: string; desc: string; starter: string }> = [
  {
    id: 'check_model',
    label: 'Check My Model',
    desc: 'Explain a concept in your own words → ✅ right, ⚠️ off, ➕ missing pearl',
    starter: 'Let me explain this mechanism in my own words — tell me what is right, off, or missing:',
  },
  {
    id: 'quiz_me',
    label: 'Quiz Me (NBME)',
    desc: '1 clinical vignette at a time with full distractor rationales',
    starter: 'Give me my first NBME/MCCQE-style clinical vignette on this topic (wait for my answer).',
  },
  {
    id: 'socratic',
    label: 'Socratic Walkthrough',
    desc: 'Step-by-step guided physiology/pharmacology chain',
    starter: 'Walk me through the core pathway Socratically, one step at a time.',
  },
  {
    id: 'anatomy_whiteboard',
    label: 'Anatomy Whiteboard',
    desc: 'Structure → course → innervation → action → clinical lesion',
    starter: 'Quiz me whiteboard-style on the key structures, innervation, and lesions.',
  },
  {
    id: 'rapid_review',
    label: 'Rapid Review Blitz',
    desc: 'Fast buzzword one-liners & compare-and-contrast drills',
    starter: 'Start a rapid-fire pre-exam buzzword blitz on this session.',
  },
  {
    id: 'lecture_2x',
    label: 'Lecture at 2x',
    desc: 'Fast pre-watch synthesis + 2 comprehension checks',
    starter: 'Give me a Lecture at 2x overview of this session before I watch Panopto.',
  },
  {
    id: 'teach_back',
    label: 'Teach-Back',
    desc: 'You teach; Gemini plays a confused classmate + gives a feedback card',
    starter: 'I am going to teach you this concept — ask me 1-2 realistic classmate questions then grade my clarity.',
  },
  {
    id: 'tosce_sp',
    label: 'Schulich TOSCE SP',
    desc: '8-minute timed Standardized Patient encounter + CS1/CS2 FIFE rubric',
    starter: 'Start an 8-minute Schulich TOSCE Standardized Patient station. Give me only the doorway prompt first.',
  },
];

export default function MedTutorTab() {
  const [mode, setMode] = useState<MedTutorMode>('check_model');
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [sessionId, setSessionId] = useState<string>('');
  const [topic, setTopic] = useState('');
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string; model?: string }>>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  // TOSCE 8-minute timer
  const [timerSecs, setTimerSecs] = useState(8 * 60);
  const [timerRunning, setTimerRunning] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetch('/api/school/sessions?semester=winter-2027')
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.sessions)) setSessions(d.sessions);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!timerRunning) return;
    const id = setInterval(() => {
      setTimerSecs((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [timerRunning]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride || input).trim();
    if (!content || sending) return;
    setInput('');
    const nextHistory = [...messages, { role: 'user' as const, text: content }];
    setMessages(nextHistory);
    setSending(true);
    try {
      const res = await fetch('/api/school/tutor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          session_id: sessionId || null,
          topic: topic.trim() || undefined,
          message: content,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json();
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: data.success ? data.reply : `⚠️ ${data.error || 'Tutor request failed.'}`,
          model: data.modelUsed,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const activeModeObj = MODES.find((m) => m.id === mode) || MODES[0];
  const minsLeft = String(Math.floor(timerSecs / 60)).padStart(2, '0');
  const secsLeft = String(timerSecs % 60).padStart(2, '0');

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Mode Selector */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-3">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Bot className="h-4 w-4 text-cyan-400" />
            <span>8-Mode Schulich Tutor</span>
          </h2>

          <div className="space-y-2 text-xs">
            <div>
              <label className="text-zinc-400 block mb-1">Anchor to Lecture / Session Slides</label>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
              >
                <option value="">General Med School / Weak Spots</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-zinc-400 block mb-1">Focus Topic (Optional)</label>
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Coagulation cascade, Chest pain TOSCE..."
                className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`w-full text-left p-2.5 rounded-xl border transition cursor-pointer ${
                  mode === m.id
                    ? 'bg-cyan-500/15 border-cyan-500/45 text-white'
                    : 'bg-[#0D0E15] border-zinc-800/80 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                <div className="text-xs font-semibold flex items-center justify-between">
                  <span>{m.label}</span>
                  {m.id === 'tosce_sp' && <Stethoscope className="h-3.5 w-3.5 text-emerald-400" />}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5 leading-snug">{m.desc}</div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Right Interactive Chat Workspace */}
      <section className="lg:col-span-8 rounded-2xl border border-zinc-800 bg-[#121218] flex flex-col h-[74vh] overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 bg-[#0F1017] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
              <span>{activeModeObj.label}</span>
            </div>
            <div className="text-[11px] text-zinc-400">{activeModeObj.desc}</div>
          </div>

          <div className="flex items-center gap-2">
            {mode === 'tosce_sp' && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs font-mono text-emerald-200">
                <Clock className="h-3.5 w-3.5" />
                <span>{minsLeft}:{secsLeft}</span>
                <button
                  onClick={() => setTimerRunning((v) => !v)}
                  className="ml-1 text-emerald-300 hover:text-white cursor-pointer"
                  title={timerRunning ? 'Pause timer' : 'Start 8-min TOSCE timer'}
                >
                  <Play className="h-3 w-3" />
                </button>
                <button
                  onClick={() => {
                    setTimerRunning(false);
                    setTimerSecs(8 * 60);
                  }}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>
            )}
            <button
              onClick={() => setMessages([])}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-400 hover:text-white cursor-pointer"
            >
              Clear Chat
            </button>
          </div>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center space-y-3 px-4">
              <Bot className="h-10 w-10 text-cyan-400/70" />
              <div className="text-sm font-semibold text-white">Ready for {activeModeObj.label}</div>
              <p className="text-xs text-zinc-400 max-w-md">
                Grounded in your Schulich slides, editable notes, and current Q-bank weak spots. Click below to kick off a session.
              </p>
              <button
                onClick={() => {
                  if (mode === 'tosce_sp') setTimerRunning(true);
                  void sendMessage(activeModeObj.starter);
                }}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 text-white text-xs font-semibold cursor-pointer"
              >
                Start {activeModeObj.label}
              </button>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div
                key={idx}
                className={`p-3.5 rounded-2xl text-xs leading-relaxed whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'bg-cyan-500/15 border border-cyan-500/30 text-cyan-50 ml-8'
                    : 'bg-[#0C0D14] border border-zinc-800 text-zinc-200 mr-8'
                }`}
              >
                {m.text}
                {m.model && <div className="text-[9px] font-mono text-zinc-500 mt-1.5">{m.model}</div>}
              </div>
            ))
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="p-3 border-t border-zinc-800 bg-[#0F1017] flex gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              mode === 'tosce_sp'
                ? 'Ask the patient a question (or type "End Station" for CS1/CS2 rubric grading)...'
                : 'Type your explanation, answer letter, or question...'
            }
            className="flex-1 bg-[#0A0B10] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {sending ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            <span>Send</span>
          </button>
        </form>
      </section>
    </div>
  );
}
