'use client';

import React, { useState, useRef, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';

type AssistantMode = 'os' | 'vault';

const ASSISTANT_MODE_STORAGE_KEY = 'kevin_os_gemini_assistant_mode_v1';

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

interface ExecutedAction {
  tool: string;
  summary: string;
  ok: boolean;
  detail?: string;
}

interface AssistantMsg {
  role: 'user' | 'assistant';
  text: string;
  mode: AssistantMode;
  model?: string;
  domains?: string[];
  citations?: VaultCitation[];
  executedActions?: ExecutedAction[];
  notFoundInVault?: boolean;
  sourceCount?: number;
  originalQuery?: string;
}

interface GlobalGeminiAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  initialPrompt?: string;
  initialMode?: AssistantMode;
  onConsumedInitialPrompt?: () => void;
}

const OS_STARTER_CHIPS = [
  'Schedule a 1-hour Cardiology review tomorrow afternoon',
  'What has my sleep average hours been in November and December?',
  "What's on my calendar, tasks, and Anki due load today?",
  'Log my Anki habit as done today & check my streaks',
];

const VAULT_STARTER_CHIPS = [
  'Summarize all 🔴 Discussed in Class highlights from my Cardiology notes',
  'What do my uploaded slides & Master Google Doc say about cardiac electrical physiology?',
  'Quiz me with 3 high-yield questions strictly from my uploaded Schulich notes',
  'What does my Master Google Doc say about fever & hyperthermia management?',
];

export default function GlobalGeminiAssistant({
  isOpen,
  onClose,
  initialPrompt,
  initialMode,
  onConsumedInitialPrompt,
}: GlobalGeminiAssistantProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mode, setMode] = useState<AssistantMode>('os');
  const [threads, setThreads] = useState<Record<AssistantMode, AssistantMsg[]>>({
    os: [],
    vault: [],
  });
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [syncingGdoc, setSyncingGdoc] = useState(false);
  const [syncBanner, setSyncBanner] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const messages = threads[mode];
  const isVault = mode === 'vault';

  // Restore last-used mode preference
  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
      return;
    }
    try {
      const saved = window.localStorage.getItem(ASSISTANT_MODE_STORAGE_KEY);
      if (saved === 'vault' || saved === 'os') setMode(saved);
    } catch {
      // ignore
    }
  }, [initialMode]);

  const switchMode = (nextMode: AssistantMode) => {
    setMode(nextMode);
    setSyncBanner(null);
    try {
      window.localStorage.setItem(ASSISTANT_MODE_STORAGE_KEY, nextMode);
    } catch {
      // ignore
    }
    setTimeout(() => inputRef.current?.focus(), 30);
  };

  const sendMessage = async (textOverride?: string, modeOverride?: AssistantMode) => {
    const targetMode = modeOverride || mode;
    const content = (textOverride || input).trim();
    if (!content || sending) return;

    if (modeOverride && modeOverride !== mode) {
      switchMode(modeOverride);
    }

    setInput('');
    const currentThread = threads[targetMode];
    const nextThread: AssistantMsg[] = [
      ...currentThread,
      { role: 'user', text: content, mode: targetMode },
    ];
    setThreads((prev) => ({ ...prev, [targetMode]: nextThread }));
    setSending(true);

    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: content,
          mode: targetMode,
          pathname,
          history: currentThread.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json();
      setThreads((prev) => ({
        ...prev,
        [targetMode]: [
          ...prev[targetMode],
          {
            role: 'assistant',
            mode: targetMode,
            text: data.success ? data.reply : `⚠️ ${data.error || 'Could not reach Gemini Assistant.'}`,
            model: data.modelUsed,
            domains: Array.isArray(data.domainsAccessed) ? data.domainsAccessed : [],
            citations: Array.isArray(data.vaultCitations) ? data.vaultCitations : [],
            executedActions: Array.isArray(data.executedActions) ? data.executedActions : [],
            notFoundInVault: Boolean(data.notFoundInVault),
            sourceCount: typeof data.sourceCount === 'number' ? data.sourceCount : undefined,
            originalQuery: content,
          },
        ],
      }));
    } catch {
      setThreads((prev) => ({
        ...prev,
        [targetMode]: [
          ...prev[targetMode],
          {
            role: 'assistant',
            mode: targetMode,
            text: '⚠️ Network error reaching Kevin-OS Gemini Assistant.',
          },
        ],
      }));
    } finally {
      setSending(false);
    }
  };

  const handleSyncGdoc = async () => {
    if (syncingGdoc) return;
    setSyncingGdoc(true);
    setSyncBanner(null);
    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quickAction: 'sync_master_gdoc' }),
      });
      const data = await res.json();
      setSyncBanner(
        data.success
          ? data.message || 'Synced Master Google Doc into Vault!'
          : `⚠️ ${data.message || data.error || 'Could not sync Master Google Doc.'}`
      );
    } catch {
      setSyncBanner('⚠️ Network error syncing Master Google Doc.');
    } finally {
      setSyncingGdoc(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && initialPrompt && initialPrompt.trim()) {
      void sendMessage(initialPrompt, initialMode || mode);
      onConsumedInitialPrompt?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialPrompt]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, mode]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[95] flex justify-end bg-black/55 backdrop-blur-[2px]">
      <div className="flex-1" onClick={onClose} />
      <aside
        className={`w-full max-w-md bg-[#0F1018] border-l h-full flex flex-col shadow-2xl transition-colors duration-200 ${
          isVault ? 'border-emerald-500/40' : 'border-zinc-800'
        }`}
      >
        {/* Header */}
        <div
          className={`px-4 pt-3.5 pb-3 border-b transition-colors duration-200 space-y-2.5 ${
            isVault
              ? 'bg-[#091412] border-emerald-500/30'
              : 'bg-[#0B0C12] border-zinc-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`h-8 w-8 rounded-xl flex items-center justify-center shadow-md shrink-0 transition-all ${
                  isVault
                    ? 'bg-gradient-to-tr from-emerald-500 to-teal-600 shadow-emerald-500/25'
                    : 'bg-gradient-to-tr from-cyan-500 to-indigo-600 shadow-cyan-500/25'
                }`}
              >
                {isVault ? (
                  <BookOpen className="h-4.5 w-4.5 text-white" />
                ) : (
                  <Bot className="h-4.5 w-4.5 text-white" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="text-xs font-bold text-white flex items-center gap-1.5">
                  <span className="truncate">
                    {isVault ? 'School Vault Study AI' : 'Kevin-OS Assistant'}
                  </span>
                  <span
                    className={`text-[9px] font-mono px-1.5 py-0.2 rounded border shrink-0 ${
                      isVault
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                    }`}
                  >
                    ⌘J
                  </span>
                </h2>
                <p className="text-[10px] text-zinc-400 truncate">
                  {isVault
                    ? 'Strictly Master GDoc, Slides & Clerkship Vault · Zero outside facts'
                    : `General Q&A + Live Actions · Health, Tasks, Calendar, Email · ${pathname}`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setThreads((prev) => ({ ...prev, [mode]: [] }))}
                  className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                  title={`Clear ${isVault ? 'School Vault' : 'OS Assistant'} conversation`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
                aria-label="Close Gemini Assistant"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Unmistakable 2-Mode Segmented Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#07080D] border border-zinc-800/90">
            <button
              type="button"
              onClick={() => switchMode('os')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                !isVault
                  ? 'bg-gradient-to-r from-cyan-500/25 to-indigo-500/25 border border-cyan-400/50 text-cyan-100 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              <Zap className={`h-3.5 w-3.5 ${!isVault ? 'text-cyan-300' : 'text-zinc-500'}`} />
              <span>OS Assistant</span>
            </button>
            <button
              type="button"
              onClick={() => switchMode('vault')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                isVault
                  ? 'bg-gradient-to-r from-emerald-500/25 to-teal-500/25 border border-emerald-400/55 text-emerald-100 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              <Lock className={`h-3 w-3 ${isVault ? 'text-emerald-300' : 'text-zinc-500'}`} />
              <span>School Vault Only</span>
            </button>
          </div>

          {/* Active Mode Identity Strip */}
          {isVault ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-200">
              <span className="flex items-center gap-1.5 min-w-0">
                <Lock className="h-3 w-3 text-emerald-400 shrink-0" />
                <span className="truncate font-medium">
                  Source-Locked: Master GDoc · Slides · Clerkship Vault
                </span>
              </span>
              <button
                type="button"
                disabled={syncingGdoc}
                onClick={() => void handleSyncGdoc()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-100 font-semibold shrink-0 transition cursor-pointer disabled:opacity-50"
                title="Re-sync latest edits & RED highlights from your Master Google Doc into the Vault"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${syncingGdoc ? 'animate-spin' : ''}`} />
                <span>{syncingGdoc ? 'Syncing…' : 'Sync GDoc'}</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-cyan-500/8 border border-cyan-500/25 text-[10px] text-cyan-200/90">
              <Zap className="h-3 w-3 text-cyan-400 shrink-0" />
              <span className="truncate">
                Can answer general questions &amp; take live actions (schedule, complete tasks, habits, journal, drafts)
              </span>
            </div>
          )}

          {syncBanner && (
            <div className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-[10px] text-emerald-200 flex items-center justify-between gap-2">
              <span className="truncate">{syncBanner}</span>
              <button
                type="button"
                onClick={() => setSyncBanner(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 ? (
            <div className="py-6 space-y-4 text-center">
              {isVault ? (
                <div className="h-11 w-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center mx-auto">
                  <Lock className="h-5 w-5 text-emerald-400" />
                </div>
              ) : (
                <div className="h-11 w-11 rounded-2xl bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center mx-auto">
                  <Sparkles className="h-5 w-5 text-cyan-400" />
                </div>
              )}

              <div className="space-y-1">
                <div className="text-xs font-bold text-white">
                  {isVault
                    ? 'Strict School Vault Mode (Zero Outside Hallucination)'
                    : 'All-Access Kevin-OS Assistant'}
                </div>
                <p className="text-[11px] text-zinc-400 max-w-xs mx-auto leading-relaxed">
                  {isVault
                    ? 'Answers are sourced exclusively from your Master Google Doc, 🔴 Discussed in Class highlights, uploaded lecture slides/PDFs, and Clerkship Vault.'
                    : 'Ask general questions, query your live Health, Sleep, Workouts, Calendar, Study Timer & Email, or tell me to schedule, check off tasks, log habits, or draft emails.'}
                </p>
              </div>

              <div className="space-y-1.5 text-left">
                {(isVault ? VAULT_STARTER_CHIPS : OS_STARTER_CHIPS).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void sendMessage(chip)}
                    className={`w-full text-left px-3 py-2 rounded-xl bg-[#141622] hover:bg-zinc-800 border text-[11px] text-zinc-200 transition cursor-pointer ${
                      isVault
                        ? 'border-emerald-900/60 hover:border-emerald-500/45'
                        : 'border-zinc-800 hover:border-cyan-500/40'
                    }`}
                  >
                    {isVault ? '📚 ' : '⚡ '}
                    {chip}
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
                      ? m.mode === 'vault'
                        ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-50 ml-6'
                        : 'bg-cyan-500/15 border border-cyan-500/35 text-cyan-50 ml-6'
                      : m.mode === 'vault'
                      ? 'bg-[#0F1917] border border-emerald-500/25 text-zinc-100 mr-2'
                      : 'bg-[#141622] border border-zinc-800 text-zinc-200 mr-2'
                  }`}
                >
                  {m.role === 'assistant' && (
                    <div className="flex items-center justify-between gap-2 mb-1.5 pb-1.5 border-b border-white/5">
                      <span
                        className={`inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md border ${
                          m.mode === 'vault'
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : 'bg-cyan-500/15 border-cyan-500/30 text-cyan-300'
                        }`}
                      >
                        {m.mode === 'vault' ? (
                          <>
                            <Lock className="h-2.5 w-2.5" />
                            <span>
                              Vault-Only
                              {typeof m.sourceCount === 'number' ? ` · ${m.sourceCount} sources` : ''}
                            </span>
                          </>
                        ) : (
                          <>
                            <Zap className="h-2.5 w-2.5" />
                            <span>OS Assistant</span>
                          </>
                        )}
                      </span>
                      {m.model && (
                        <span className="text-[9px] font-mono text-zinc-500">{m.model}</span>
                      )}
                    </div>
                  )}

                  {m.text}

                  {/* Executed Live OS Actions */}
                  {m.executedActions && m.executedActions.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-white/10 space-y-1.5">
                      {m.executedActions.map((act, aIdx) => (
                        <div
                          key={aIdx}
                          className={`flex items-start gap-1.5 px-2.5 py-1.5 rounded-xl border text-[10.5px] ${
                            act.ok
                              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
                          }`}
                        >
                          {act.ok ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold">{act.summary}</div>
                            {act.detail && (
                              <div className="text-[10px] opacity-80 mt-0.5">{act.detail}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Quick fallback button if Vault had 0 matches */}
                  {m.notFoundInVault && m.originalQuery && (
                    <div className="mt-2.5 pt-2 border-t border-emerald-500/20">
                      <button
                        type="button"
                        onClick={() => void sendMessage(m.originalQuery, 'os')}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10.5px] font-semibold text-cyan-200 transition cursor-pointer"
                      >
                        <Zap className="h-3 w-3" />
                        <span>Ask in ⚡ OS Assistant (general knowledge) instead</span>
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  {/* Domain tags */}
                  {m.role === 'assistant' && m.domains && m.domains.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 mt-2 pt-1.5 border-t border-white/5">
                      {m.domains.map((d) => (
                        <span
                          key={d}
                          className={`text-[9px] px-1.5 py-0.2 rounded-full border font-medium ${
                            m.mode === 'vault'
                              ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300'
                              : 'bg-cyan-500/12 border-cyan-500/30 text-cyan-300'
                          }`}
                        >
                          {d}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Clickable Source Citations */}
                {m.citations && m.citations.length > 0 && (
                  <div className="pl-1 flex flex-wrap gap-1.5">
                    {m.citations.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          onClose();
                          router.push(
                            c.sourceType === 'master_gdoc' || c.sessionId
                              ? '/school?tab=workspace'
                              : '/school?tab=vault'
                          );
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] transition cursor-pointer ${
                          m.mode === 'vault'
                            ? 'bg-[#0B1715] hover:bg-emerald-950/80 border-emerald-500/30 text-emerald-300'
                            : 'bg-[#101320] hover:bg-zinc-800 border-cyan-500/25 text-cyan-300'
                        }`}
                        title={`${c.title} (${c.subtitle})`}
                      >
                        <BookOpen className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate max-w-[185px]">
                          {c.sourceType === 'master_gdoc' ? 'GDoc: ' : ''}
                          {c.title}
                          {c.slideNumber ? ` · p.${c.slideNumber}` : ''}
                        </span>
                        {c.panoptoUrl && <ExternalLink className="h-2.5 w-2.5 text-purple-300 shrink-0" />}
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
          className={`p-3 border-t flex gap-2 transition-colors duration-200 ${
            isVault
              ? 'bg-[#091412] border-emerald-500/30'
              : 'bg-[#0B0C12] border-zinc-800'
          }`}
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              isVault
                ? '🔒 Ask strictly from your Master Google Doc & Vault...'
                : '⚡ Ask anything or tell me to do something in Kevin-OS...'
            }
            className={`flex-1 bg-[#131521] border rounded-xl px-3 py-2 text-xs text-white focus:outline-none transition ${
              isVault
                ? 'border-emerald-800/80 focus:border-emerald-400'
                : 'border-zinc-800 focus:border-cyan-500'
            }`}
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className={`px-3.5 py-2 rounded-xl disabled:opacity-50 text-white cursor-pointer transition ${
              isVault
                ? 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400'
                : 'bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400'
            }`}
          >
            {sending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>
      </aside>
    </div>
  );
}
