'use client';

import React, { useState, useRef, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Bot,
  Camera,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Lock,
  Mic,
  MicOff,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onresult: ((ev: {
    resultIndex: number;
    results: ArrayLike<{
      isFinal?: boolean;
      0: { transcript: string };
    }>;
  }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_`>~•⚡🔒📚🔴✅⚠️]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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
  gdocUrl?: string;
  sessionId?: string | null;
}

interface UndoToken {
  kind: string;
  data: Record<string, unknown>;
}

interface ExecutedAction {
  id: string;
  tool: string;
  summary: string;
  ok: boolean;
  detail?: string;
  undoToken?: UndoToken;
  undone?: boolean;
  undoing?: boolean;
  undoNote?: string;
}

interface AssistantMsg {
  role: 'user' | 'assistant';
  text: string;
  mode: AssistantMode;
  imagePreview?: string;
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

async function compressImageFile(file: File): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const src = String(reader.result || '');
      const img = new Image();
      img.onerror = () => resolve({ dataUrl: src, mimeType: file.type || 'image/jpeg' });
      img.onload = () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: src, mimeType: file.type || 'image/jpeg' });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.82);
        resolve({ dataUrl: compressed, mimeType: 'image/jpeg' });
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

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
  const [attachedImage, setAttachedImage] = useState<{ dataUrl: string; mimeType: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [syncingGdoc, setSyncingGdoc] = useState(false);
  const [syncBanner, setSyncBanner] = useState<string | null>(null);
  // Live 2-way Voice Conversation Mode (hands-free STT + spoken TTS + barge-in interrupt)
  const [liveVoiceMode, setLiveVoiceMode] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const liveVoiceModeRef = useRef(false);
  const speakRepliesRef = useRef(true);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const sendingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    liveVoiceModeRef.current = liveVoiceMode;
  }, [liveVoiceMode]);
  useEffect(() => {
    speakRepliesRef.current = speakReplies;
  }, [speakReplies]);
  useEffect(() => {
    sendingRef.current = sending;
  }, [sending]);

  const stopSpeaking = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setIsSpeaking(false);
  };

  const stopListening = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setLiveTranscript('');
  };

  const startVoiceListen = (autoLoop: boolean) => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceError('Speech recognition is unavailable in this browser — try Vivaldi, Chrome, or Safari.');
      setLiveVoiceMode(false);
      return;
    }
    stopSpeaking();
    stopListening();
    setVoiceError(null);

    const rec = new Ctor();
    rec.lang = 'en-CA';
    rec.interimResults = true;
    rec.continuous = false;
    recognitionRef.current = rec;

    let finalSpoken = '';

    rec.onstart = () => {
      setIsListening(true);
      setLiveTranscript('');
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i]?.[0]?.transcript || '';
        if (event.results[i]?.isFinal) {
          finalSpoken += `${piece} `;
        } else {
          interim += piece;
        }
      }
      const combined = `${finalSpoken}${interim}`.trim();
      setLiveTranscript(combined);
      if (!autoLoop && combined) {
        setInput(combined);
      }
    };

    rec.onerror = (ev) => {
      const code = ev?.error || '';
      setIsListening(false);
      recognitionRef.current = null;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setVoiceError('Microphone access was blocked — allow mic permission for Kevin-OS in your browser.');
        setLiveVoiceMode(false);
      } else if (code === 'no-speech' && autoLoop && liveVoiceModeRef.current && !sendingRef.current) {
        // Quiet pause during hands-free live voice -> softly resume listening
        setTimeout(() => {
          if (liveVoiceModeRef.current && !sendingRef.current) startVoiceListen(true);
        }, 350);
      }
    };

    rec.onend = () => {
      setIsListening(false);
      recognitionRef.current = null;
      const toSend = finalSpoken.trim();
      setLiveTranscript('');
      if (toSend) {
        void sendMessage(toSend, undefined, true);
      } else if (autoLoop && liveVoiceModeRef.current && !sendingRef.current) {
        setTimeout(() => {
          if (liveVoiceModeRef.current && !sendingRef.current) startVoiceListen(true);
        }, 400);
      }
    };

    try {
      rec.start();
    } catch {
      setIsListening(false);
      recognitionRef.current = null;
    }
  };

  const speakAssistantReply = (rawText: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      if (liveVoiceModeRef.current) {
        setTimeout(() => {
          if (liveVoiceModeRef.current && !sendingRef.current) startVoiceListen(true);
        }, 300);
      }
      return;
    }
    const clean = cleanTextForSpeech(rawText);
    if (!clean) return;

    try {
      window.speechSynthesis.cancel();
      // Trim very long essays to ~950 chars for comfortable spoken delivery (full text remains visible on screen!)
      const spokenText = clean.length > 950 ? `${clean.slice(0, 930)}... See the full details on screen.` : clean;
      const utter = new SpeechSynthesisUtterance(spokenText);
      utter.lang = 'en-CA';
      utter.rate = 1.06;
      const voices = window.speechSynthesis.getVoices() || [];
      const preferred =
        voices.find((v) => /natural|neural|google us english|samantha|aria|guy/i.test(v.name) && /^en/i.test(v.lang)) ||
        voices.find((v) => /^en-(CA|US)/i.test(v.lang));
      if (preferred) utter.voice = preferred;

      utter.onstart = () => setIsSpeaking(true);
      utter.onend = () => {
        setIsSpeaking(false);
        if (liveVoiceModeRef.current && !sendingRef.current) {
          setTimeout(() => {
            if (liveVoiceModeRef.current && !sendingRef.current) startVoiceListen(true);
          }, 300);
        }
      };
      utter.onerror = () => {
        setIsSpeaking(false);
      };
      window.speechSynthesis.speak(utter);
    } catch {
      setIsSpeaking(false);
    }
  };

  const toggleLiveVoiceMode = () => {
    if (liveVoiceMode) {
      setLiveVoiceMode(false);
      liveVoiceModeRef.current = false;
      stopListening();
      stopSpeaking();
      return;
    }
    setLiveVoiceMode(true);
    liveVoiceModeRef.current = true;
    setSpeakReplies(true);
    speakRepliesRef.current = true;
    startVoiceListen(true);
  };

  const messages = threads[mode];
  const isVault = mode === 'vault';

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

  const handleAttachFile = async (file: File | null | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const compressed = await compressImageFile(file);
      setAttachedImage(compressed);
      setTimeout(() => inputRef.current?.focus(), 30);
    } catch {
      setSyncBanner('⚠️ Could not process image attachment.');
    }
  };

  const sendMessage = async (
    textOverride?: string,
    modeOverride?: AssistantMode,
    fromVoice = false
  ) => {
    const targetMode = modeOverride || mode;
    const content = (textOverride || input).trim();
    const imgSnap = textOverride ? null : attachedImage;
    if ((!content && !imgSnap) || sending) return;

    stopSpeaking();

    if (modeOverride && modeOverride !== mode) {
      switchMode(modeOverride);
    }

    const displayText =
      content || (targetMode === 'vault' ? 'Check this photo against my Schulich notes & Vault' : 'Schedule / analyze this photo');

    setInput('');
    if (!textOverride) setAttachedImage(null);

    const currentThread = threads[targetMode];
    const nextThread: AssistantMsg[] = [
      ...currentThread,
      {
        role: 'user',
        text: displayText,
        mode: targetMode,
        imagePreview: imgSnap?.dataUrl,
      },
    ];
    setThreads((prev) => ({ ...prev, [targetMode]: nextThread }));
    setSending(true);

    try {
      const apiMessage =
        fromVoice || liveVoiceModeRef.current
          ? `${displayText}\n\n(Voice conversation active: keep your spoken answer crisp and direct while preserving exact facts/numbers.)`
          : displayText;
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: apiMessage,
          mode: targetMode,
          pathname,
          ...(imgSnap
            ? { imageBase64: imgSnap.dataUrl, imageMimeType: imgSnap.mimeType }
            : {}),
          history: currentThread.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json();
      const replyText = data.success
        ? data.reply
        : `⚠️ ${data.error || 'Could not reach Gemini Assistant.'}`;
      setThreads((prev) => ({
        ...prev,
        [targetMode]: [
          ...prev[targetMode],
          {
            role: 'assistant',
            mode: targetMode,
            text: replyText,
            model: data.modelUsed,
            domains: Array.isArray(data.domainsAccessed) ? data.domainsAccessed : [],
            citations: Array.isArray(data.vaultCitations) ? data.vaultCitations : [],
            executedActions: Array.isArray(data.executedActions) ? data.executedActions : [],
            notFoundInVault: Boolean(data.notFoundInVault),
            sourceCount: typeof data.sourceCount === 'number' ? data.sourceCount : undefined,
            originalQuery: displayText,
          },
        ],
      }));
      if (data.success && (liveVoiceModeRef.current || (fromVoice && speakRepliesRef.current))) {
        speakAssistantReply(replyText);
      }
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

  const handleUndoSingleAction = async (msgIdx: number, actionId: string) => {
    const targetMsg = threads[mode][msgIdx];
    const targetAct = targetMsg?.executedActions?.find((a) => a.id === actionId);
    if (!targetAct?.undoToken || targetAct.undone || targetAct.undoing) return;

    const activeMode = mode;
    setThreads((prev) => ({
      ...prev,
      [activeMode]: prev[activeMode].map((msg, i) =>
        i !== msgIdx
          ? msg
          : {
              ...msg,
              executedActions: msg.executedActions?.map((a) =>
                a.id === actionId ? { ...a, undoing: true } : a
              ),
            }
      ),
    }));

    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quickAction: 'undo_action',
          actionPayload: { undoToken: targetAct.undoToken },
        }),
      });
      const data = await res.json();
      setThreads((prev) => ({
        ...prev,
        [activeMode]: prev[activeMode].map((msg, i) =>
          i !== msgIdx
            ? msg
            : {
                ...msg,
                executedActions: msg.executedActions?.map((a) =>
                  a.id === actionId
                    ? {
                        ...a,
                        undoing: false,
                        undone: Boolean(data.success),
                        undoNote: data.message || data.error || (data.success ? 'Undone.' : 'Undo failed.'),
                      }
                    : a
                ),
              }
        ),
      }));
    } catch {
      setThreads((prev) => ({
        ...prev,
        [activeMode]: prev[activeMode].map((msg, i) =>
          i !== msgIdx
            ? msg
            : {
                ...msg,
                executedActions: msg.executedActions?.map((a) =>
                  a.id === actionId ? { ...a, undoing: false, undoNote: 'Network error undoing action.' } : a
                ),
              }
        ),
      }));
    }
  };

  const handleUndoAllInMessage = async (msgIdx: number) => {
    const targetMsg = threads[mode][msgIdx];
    const undoable = (targetMsg?.executedActions || []).filter(
      (a) => a.ok && a.undoToken && !a.undone && !a.undoing
    );
    if (undoable.length === 0) return;

    const activeMode = mode;
    const ids = new Set(undoable.map((a) => a.id));

    setThreads((prev) => ({
      ...prev,
      [activeMode]: prev[activeMode].map((msg, i) =>
        i !== msgIdx
          ? msg
          : {
              ...msg,
              executedActions: msg.executedActions?.map((a) =>
                ids.has(a.id) ? { ...a, undoing: true } : a
              ),
            }
      ),
    }));

    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quickAction: 'undo_action',
          actionPayload: { undoTokens: undoable.map((a) => a.undoToken) },
        }),
      });
      const data = await res.json();
      const perItem = Array.isArray(data.results) ? data.results : [];
      setThreads((prev) => ({
        ...prev,
        [activeMode]: prev[activeMode].map((msg, i) =>
          i !== msgIdx
            ? msg
            : {
                ...msg,
                executedActions: msg.executedActions?.map((a) => {
                  const uIdx = undoable.findIndex((u) => u.id === a.id);
                  if (uIdx === -1) return a;
                  const r = perItem[uIdx];
                  return {
                    ...a,
                    undoing: false,
                    undone: r ? Boolean(r.ok) : Boolean(data.success),
                    undoNote: r?.message || data.message || 'Undone.',
                  };
                }),
              }
        ),
      }));
    } catch {
      setThreads((prev) => ({
        ...prev,
        [activeMode]: prev[activeMode].map((msg, i) =>
          i !== msgIdx
            ? msg
            : {
                ...msg,
                executedActions: msg.executedActions?.map((a) =>
                  ids.has(a.id) ? { ...a, undoing: false, undoNote: 'Network error undoing.' } : a
                ),
              }
        ),
      }));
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
    if (!isOpen) {
      setLiveVoiceMode(false);
      liveVoiceModeRef.current = false;
      stopListening();
      stopSpeaking();
      return;
    }
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    return () => {
      liveVoiceModeRef.current = false;
      stopListening();
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    <div className="fixed inset-0 h-[100dvh] z-[95] flex justify-end bg-black/55 backdrop-blur-[2px] overscroll-contain">
      <div className="hidden sm:block sm:flex-1" onClick={onClose} />
      <aside
        className={`w-full sm:max-w-md bg-[#0F1018] sm:border-l h-[100dvh] max-h-[100dvh] flex flex-col shadow-2xl transition-colors duration-200 overflow-hidden ${
          isVault ? 'border-emerald-500/40' : 'border-zinc-800'
        }`}
        style={{
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        {/* Header (clears iPhone Dynamic Island / Status Bar & stays pinned above keyboard!) */}
        <div
          className={`shrink-0 px-4 pb-3 border-b transition-colors duration-200 space-y-2.5 ${
            isVault
              ? 'bg-[#091412] border-emerald-500/30'
              : 'bg-[#0B0C12] border-zinc-800'
          }`}
          style={{
            paddingTop: 'max(0.875rem, calc(env(safe-area-inset-top, 0px) + 0.5rem))',
          }}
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
                    : `General Q&A + Reversible Actions + Photo Capture · ${pathname}`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={toggleLiveVoiceMode}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                  liveVoiceMode
                    ? 'bg-rose-500/25 border-rose-400/60 text-rose-100 shadow-sm shadow-rose-500/20 animate-pulse'
                    : 'bg-indigo-500/15 hover:bg-indigo-500/25 border-indigo-400/35 text-indigo-200'
                }`}
                title={
                  liveVoiceMode
                    ? 'Stop Live 2-Way Voice Conversation'
                    : 'Start Live 2-Way Voice Conversation (hands-free listening + spoken replies)'
                }
              >
                {liveVoiceMode ? <PhoneCall className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span>{liveVoiceMode ? 'Live On' : 'Voice'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !speakReplies;
                  setSpeakReplies(next);
                  if (!next) stopSpeaking();
                }}
                className={`p-1.5 rounded-xl border transition cursor-pointer ${
                  speakReplies
                    ? 'bg-zinc-900 border-zinc-700 text-cyan-300 hover:text-white'
                    : 'bg-zinc-900/60 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                }`}
                title={speakReplies ? 'Spoken audio replies ON (click to mute)' : 'Spoken audio replies muted'}
                aria-label="Toggle spoken replies"
              >
                {speakReplies ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setThreads((prev) => ({ ...prev, [mode]: [] }))}
                  className="p-2 rounded-xl text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent hover:border-zinc-700 cursor-pointer"
                  title={`Clear ${isVault ? 'School Vault' : 'OS Assistant'} conversation`}
                  aria-label="Clear conversation"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                  }
                  onClose();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-2 sm:px-2 sm:py-1.5 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 active:bg-zinc-600 border border-zinc-600/80 text-white text-xs font-semibold shadow-sm cursor-pointer touch-manipulation"
                aria-label="Close Gemini Assistant"
                title="Close Assistant (Esc)"
              >
                <X className="h-4 w-4 shrink-0" />
                <span className="sm:hidden">Close</span>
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
                General Q&amp;A · Snap a photo (📷) to schedule · 1-click Undo on every action
              </span>
            </div>
          )}

          {(liveVoiceMode || isListening || isSpeaking || voiceError) && (
            <div
              className={`px-2.5 py-2 rounded-xl border text-[11px] flex items-center justify-between gap-2 ${
                voiceError
                  ? 'bg-rose-950/50 border-rose-500/40 text-rose-200'
                  : isSpeaking
                  ? 'bg-indigo-950/60 border-indigo-400/45 text-indigo-100'
                  : isListening
                  ? 'bg-rose-950/45 border-rose-400/50 text-rose-100'
                  : 'bg-cyan-950/40 border-cyan-500/35 text-cyan-100'
              }`}
            >
              <div className="min-w-0 flex-1 flex items-center gap-2">
                {isSpeaking ? (
                  <Volume2 className="h-3.5 w-3.5 text-indigo-300 shrink-0 animate-pulse" />
                ) : isListening ? (
                  <Mic className="h-3.5 w-3.5 text-rose-400 shrink-0 animate-pulse" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 text-cyan-300 shrink-0 animate-spin" />
                )}
                <span className="truncate">
                  {voiceError
                    ? voiceError
                    : isSpeaking
                    ? 'Speaking reply aloud...'
                    : isListening
                    ? liveTranscript || 'Listening... speak naturally'
                    : sending
                    ? 'Thinking & pulling your Kevin-OS data...'
                    : 'Live Voice active — waiting for your voice...'}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {isSpeaking && (
                  <button
                    type="button"
                    onClick={() => {
                      stopSpeaking();
                      if (liveVoiceMode) startVoiceListen(true);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/50 text-[10px] font-bold text-rose-100 cursor-pointer"
                  >
                    <Square className="h-2.5 w-2.5" />
                    <span>Interrupt</span>
                  </button>
                )}
                {liveVoiceMode && (
                  <button
                    type="button"
                    onClick={toggleLiveVoiceMode}
                    className="px-2 py-0.5 rounded-lg bg-zinc-900/90 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200 cursor-pointer"
                  >
                    End
                  </button>
                )}
              </div>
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
                    : 'Ask general questions, snap a photo (📷) of an assignment to auto-schedule it, or tell me to update tasks, habits, journal, groceries & drafts — with 1-click Undo.'}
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
            messages.map((m, idx) => {
              const undoableCount = (m.executedActions || []).filter(
                (a) => a.ok && a.undoToken && !a.undone
              ).length;
              return (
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
                    {m.role === 'user' && m.imagePreview && (
                      <img
                        src={m.imagePreview}
                        alt="Attached photo"
                        className="mb-2 max-h-40 rounded-xl border border-white/15 object-cover"
                      />
                    )}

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

                    {/* Executed Live OS Actions with 1-click Undo */}
                    {m.executedActions && m.executedActions.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-white/10 space-y-1.5">
                        {undoableCount > 1 && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => void handleUndoAllInMessage(idx)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-[10px] font-semibold text-amber-200 transition cursor-pointer"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              <span>Undo All ({undoableCount})</span>
                            </button>
                          </div>
                        )}
                        {m.executedActions.map((act) => (
                          <div
                            key={act.id}
                            className={`flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-[10.5px] ${
                              act.undone
                                ? 'bg-zinc-900/90 border-zinc-700/80 text-zinc-400'
                                : act.ok
                                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                                : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
                            }`}
                          >
                            <div className="flex items-start gap-1.5 min-w-0">
                              {act.undone ? (
                                <RotateCcw className="h-3.5 w-3.5 text-zinc-400 shrink-0 mt-0.5" />
                              ) : act.ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                              ) : (
                                <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
                              )}
                              <div className="min-w-0">
                                <div className={`font-semibold ${act.undone ? 'line-through opacity-75' : ''}`}>
                                  {act.summary}
                                </div>
                                {act.detail && !act.undone && (
                                  <div className="text-[10px] opacity-80 mt-0.5">{act.detail}</div>
                                )}
                                {act.undoNote && (
                                  <div className="text-[10px] text-amber-200/90 mt-0.5">
                                    {act.undoNote}
                                  </div>
                                )}
                              </div>
                            </div>

                            {act.ok && act.undoToken && !act.undone && (
                              <button
                                type="button"
                                disabled={Boolean(act.undoing)}
                                onClick={() => void handleUndoSingleAction(idx, act.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/90 hover:bg-amber-500/20 border border-zinc-700 hover:border-amber-400/50 text-[10px] font-bold text-zinc-200 hover:text-amber-200 shrink-0 transition cursor-pointer disabled:opacity-50"
                                title="Undo this action"
                              >
                                {act.undoing ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-2.5 w-2.5" />
                                )}
                                <span>{act.undoing ? 'Undoing…' : 'Undo'}</span>
                              </button>
                            )}
                            {act.undone && (
                              <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0">
                                Undone
                              </span>
                            )}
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

                  {/* Clickable Source Citations (Jump to exact Kevin-OS lecture OR open exact Google Doc/Drive link in a new window!) */}
                  {m.citations && m.citations.length > 0 && (
                    <div className="pl-1 flex flex-wrap gap-1.5">
                      {m.citations.map((c) => (
                        <div
                          key={c.id}
                          className={`inline-flex items-center rounded-lg border text-[10px] overflow-hidden ${
                            m.mode === 'vault'
                              ? 'bg-[#0B1715] border-emerald-500/30 text-emerald-300'
                              : 'bg-[#101320] border-cyan-500/25 text-cyan-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              router.push(
                                c.sessionId
                                  ? `/school?tab=workspace&sessionId=${encodeURIComponent(c.sessionId)}`
                                  : c.sourceType === 'master_gdoc'
                                  ? '/school?tab=workspace'
                                  : '/school?tab=vault'
                              );
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-1 transition cursor-pointer ${
                              m.mode === 'vault'
                                ? 'hover:bg-emerald-950/80'
                                : 'hover:bg-zinc-800'
                            }`}
                            title={`Open "${c.title}" in Kevin-OS (${c.subtitle})`}
                          >
                            <BookOpen className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate max-w-[165px]">
                              {c.sourceType === 'master_gdoc' ? 'GDoc: ' : ''}
                              {c.title}
                              {c.slideNumber ? ` · p.${c.slideNumber}` : ''}
                            </span>
                          </button>
                          {(c.gdocUrl || c.panoptoUrl) && (
                            <a
                              href={c.gdocUrl || c.panoptoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className={`px-1.5 py-1 border-l transition inline-flex items-center ${
                                m.mode === 'vault'
                                  ? 'border-emerald-500/25 hover:bg-emerald-500/20 text-emerald-200'
                                  : 'border-cyan-500/20 hover:bg-cyan-500/20 text-cyan-200'
                              }`}
                              title={
                                c.gdocUrl?.includes('docs.google.com')
                                  ? 'Open exact location in Google Doc (new tab)'
                                  : 'Open original source file in new tab'
                              }
                            >
                              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Attached Photo Preview Strip */}
        {attachedImage && (
          <div className="px-3 pt-2 pb-1 bg-[#0B0C12] border-t border-zinc-800/80 flex items-center gap-2.5">
            <img
              src={attachedImage.dataUrl}
              alt="Ready to send"
              className="h-12 w-12 rounded-lg object-cover border border-cyan-500/40 shrink-0"
            />
            <div className="flex-1 min-w-0 text-[11px] text-zinc-300">
              <div className="font-semibold text-white truncate">Photo attached</div>
              <div className="text-[10px] text-zinc-400 truncate">
                {isVault
                  ? 'Will match against your Master GDoc & Vault'
                  : 'e.g., "Schedule this assignment" or "Make an Anki card"'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              title="Remove photo"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Input (16px font on mobile prevents iOS Safari auto-zoom; respects Home Indicator safe area) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className={`shrink-0 px-3 pt-3 border-t flex items-center gap-2 transition-colors duration-200 ${
            isVault
              ? 'bg-[#091412] border-emerald-500/30'
              : 'bg-[#0B0C12] border-zinc-800'
          }`}
          style={{
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))',
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              void handleAttachFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={sending}
            className={`p-2 rounded-xl border transition cursor-pointer shrink-0 ${
              attachedImage
                ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                : 'bg-[#131521] border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'
            }`}
            title="Attach or take a photo (assignment, syllabus, slide) — or paste with Ctrl+V"
          >
            <Camera className="h-4 w-4" />
          </button>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items || []);
              const imgItem = items.find((it) => it.type.startsWith('image/'));
              if (imgItem) {
                e.preventDefault();
                void handleAttachFile(imgItem.getAsFile());
              }
            }}
            placeholder={
              isVault
                ? '🔒 Ask strictly from your Master Google Doc & Vault...'
                : '⚡ Ask, paste/snap a photo, or tell me to do something...'
            }
            className={`flex-1 min-w-0 bg-[#131521] border rounded-xl px-3 py-2 text-[16px] sm:text-xs text-white focus:outline-none transition ${
              isVault
                ? 'border-emerald-800/80 focus:border-emerald-400'
                : 'border-zinc-800 focus:border-cyan-500'
            }`}
          />
          <button
            type="button"
            onClick={() => {
              if (isListening) {
                stopListening();
              } else {
                startVoiceListen(false);
              }
            }}
            disabled={sending}
            className={`p-2 rounded-xl border transition cursor-pointer shrink-0 ${
              isListening
                ? 'bg-rose-500/25 border-rose-400/60 text-rose-200 animate-pulse'
                : 'bg-[#131521] border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'
            }`}
            title={isListening ? 'Stop listening' : 'Tap to speak a question (auto-sends)'}
            aria-label="Speak a question"
          >
            {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>
          <button
            type="submit"
            disabled={sending || (!input.trim() && !attachedImage)}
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
