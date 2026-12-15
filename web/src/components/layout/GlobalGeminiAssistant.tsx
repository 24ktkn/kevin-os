'use client';

import React, { useState, useRef, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  BookOpen,
  Bot,
  ExternalLink,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

interface VaultCitation {
  id: string;
  title: string;
  subtitle: string;
  sourceType: string;
  slideNumber?: number | null;
  imageUrl?: string;
  panoptoUrl?: string;
  sessionId?: string | null;
}

interface AssistantMsg {
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  domains?: string[];
  citations?: VaultCitation[];
}

interface GlobalGeminiAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  initialPrompt?: string;
  onConsumedInitialPrompt?: () => void;
}

export default function GlobalGeminiAssistant({
  isOpen,
  onClose,
  initialPrompt,
  onConsumedInitialPrompt,
}: GlobalGeminiAssistantProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [messages, setMessages] = useState<AssistantMsg[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride || input).trim();
    if (!content || sending) return;
    setInput('');
    const nextHist = [...messages, { role: 'user' as const, text: content }];
    setMessages(nextHist);
    setSending(true);
    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: content,
          pathname,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json();
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: data.success ? data.reply : `⚠️ ${data.error || 'Could not reach Gemini Assistant.'}`,
          model: data.modelUsed,
          domains: Array.isArray(data.domainsAccessed) ? data.domainsAccessed : [],
          citations: Array.isArray(data.vaultCitations) ? data.vaultCitations : [],
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && initialPrompt && initialPrompt.trim()) {
      void sendMessage(initialPrompt);
      onConsumedInitialPrompt?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialPrompt]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[95] flex justify-end bg-black/55 backdrop-blur-[2px]">
      <div className="flex-1" onClick={onClose} />
      <aside className="w-full max-w-md bg-[#0F1018] border-l border-zinc-800 h-full flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-zinc-800 bg-[#0B0C12] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-indigo-600 flex items-center justify-center shadow-md shadow-cyan-500/20">
              <Bot className="h-4.5 w-4.5 text-white" />
            </div>
            <div>
              <h2 className="text-xs font-bold text-white flex items-center gap-1.5">
                <span>Kevin-OS Gemini Assistant</span>
                <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  ⌘J
                </span>
              </h2>
              <p className="text-[10px] text-zinc-400">
                All-Access OS · Health, Workouts, Tasks, Calendar, School &amp; Email · {pathname}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {messages.length > 0 && (
              <button
                onClick={() => setMessages([])}
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                title="Clear conversation"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              aria-label="Close Gemini Assistant"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 ? (
            <div className="py-8 space-y-4 text-center">
              <Sparkles className="h-8 w-8 text-cyan-400/70 mx-auto" />
              <div className="space-y-1">
                <div className="text-xs font-semibold text-white">Ask anything across ALL of Kevin-OS</div>
                <p className="text-[11px] text-zinc-400 max-w-xs mx-auto leading-relaxed">
                  Connected live to Health &amp; Sleep, Workouts, Google Calendar &amp; Tasks, Study Timer, Habits, Meals, Journal, CaRMS Portfolio, Email, Anki &amp; Schulich Notes.
                </p>
              </div>
              <div className="space-y-1.5 text-left">
                {[
                  'What has my sleep average hours been in November and December?',
                  "What's on my calendar, tasks, and Anki due load today?",
                  'How are my recent workouts, muscle recovery, and habit streaks?',
                  'Summarize my study timer hours this week & any urgent emails',
                ].map((chip) => (
                  <button
                    key={chip}
                    onClick={() => void sendMessage(chip)}
                    className="w-full text-left px-3 py-2 rounded-xl bg-[#141622] hover:bg-zinc-800 border border-zinc-800 hover:border-cyan-500/40 text-[11px] text-zinc-200 transition cursor-pointer"
                  >
                    ✨ {chip}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div key={idx} className="space-y-2">
                <div
                  className={`p-3 rounded-2xl text-xs leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-cyan-500/15 border border-cyan-500/35 text-cyan-50 ml-6'
                      : 'bg-[#141622] border border-zinc-800 text-zinc-200 mr-2'
                  }`}
                >
                  {m.text}
                  {(m.model || (m.domains && m.domains.length > 0)) && (
                    <div className="flex flex-wrap items-center gap-1 mt-2 pt-1.5 border-t border-zinc-800/70">
                      {m.domains?.map((d) => (
                        <span
                          key={d}
                          className="text-[9px] px-1.5 py-0.2 rounded-full bg-cyan-500/12 border border-cyan-500/30 text-cyan-300 font-medium"
                        >
                          {d}
                        </span>
                      ))}
                      {m.model && (
                        <span className="text-[9px] font-mono text-zinc-500 ml-auto">{m.model}</span>
                      )}
                    </div>
                  )}
                </div>

                {m.citations && m.citations.length > 0 && (
                  <div className="pl-1 flex flex-wrap gap-1.5">
                    {m.citations.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => {
                          onClose();
                          router.push('/school?tab=vault');
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#101320] hover:bg-zinc-800 border border-cyan-500/25 text-[10px] text-cyan-300 cursor-pointer"
                      >
                        <BookOpen className="h-2.5 w-2.5" />
                        <span className="truncate max-w-[180px]">
                          {c.title}
                          {c.slideNumber ? ` · p.${c.slideNumber}` : ''}
                        </span>
                        {c.panoptoUrl && <ExternalLink className="h-2.5 w-2.5 text-purple-300" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="p-3 border-t border-zinc-800 bg-[#0B0C12] flex gap-2"
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about sleep, workouts, tasks, calendar, email, or school..."
            className="flex-1 bg-[#131521] border border-zinc-800 focus:border-cyan-500 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 disabled:opacity-50 text-white cursor-pointer"
          >
            {sending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>
      </aside>
    </div>
  );
}
