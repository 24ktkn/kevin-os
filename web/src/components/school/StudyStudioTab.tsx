'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Flame,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  Presentation,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Unlock,
  Video,
  XCircle,
} from 'lucide-react';
import type { SummarySlideSpec } from '@/lib/pptx-builder';
import type { SchoolQuestion } from '@/types/school';

interface StudioMaterialItem {
  id: string;
  fileName: string;
  fileType: string;
  pageCount: number;
  charCount: number;
  wordCount: number;
}

interface StudioNotebookItem {
  id: string;
  charCount: number;
  wordCount: number;
  redCount: number;
  tabUrl: string;
}

interface StudioSessionCatalogItem {
  id: string;
  title: string;
  category: string;
  sessionDate: string;
  semesterKey: 'winter-2027' | 'fall-2026' | 'other';
  academicYear: string;
  blockName: string;
  blockShortCode: string;
  weekNumber: number;
  weekRangeLabel: string;
  isCompleted: boolean;
  panoptoUrl: string;
  materials: StudioMaterialItem[];
  notebook: StudioNotebookItem | null;
  sourceCount: number;
}

interface StudioCitation {
  refId: string;
  label: string;
  sessionId: string;
  sessionTitle: string;
  panoptoUrl: string;
  location: string;
  quote: string;
}

interface StudioChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: StudioCitation[];
  notCovered?: boolean;
  sourcesUsed?: number;
}

interface GeneratedFlashcard {
  deckName: string;
  modelName: string;
  front: string;
  back: string;
  extra: string;
  tags: string[];
}

interface StudyStudioTabProps {
  headerCompact?: boolean;
  onOpenInWorkspace?: (sessionId: string) => void;
  onOpenAnkiInbox?: () => void;
  onOpenQbank?: () => void;
}

function renderSimpleMarkdown(md: string): React.ReactNode {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;

  const renderInline = (line: string, keyPrefix: string) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\[S\d+[^\]]*\])/g);
    return parts.map((p, idx) => {
      if (p.startsWith('**') && p.endsWith('**')) {
        return (
          <strong key={`${keyPrefix}-${idx}`} className="text-white font-semibold">
            {p.slice(2, -2)}
          </strong>
        );
      }
      if (p.startsWith('`') && p.endsWith('`')) {
        return (
          <code
            key={`${keyPrefix}-${idx}`}
            className="px-1 py-0.5 rounded bg-zinc-800/90 text-cyan-200 font-mono text-[11px]"
          >
            {p.slice(1, -1)}
          </code>
        );
      }
      if (/^\[S\d+[^\]]*\]$/.test(p)) {
        return (
          <span
            key={`${keyPrefix}-${idx}`}
            className="inline-flex items-center px-1.5 py-0.2 mx-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 font-mono text-[10px] font-semibold"
          >
            {p}
          </span>
        );
      }
      return <React.Fragment key={`${keyPrefix}-${idx}`}>{p}</React.Fragment>;
    });
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown table block
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length && lines[i + 1].includes('---')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim());
        i += 1;
      }
      const rows = tableLines
        .filter((l, idx) => !(idx === 1 && /^[\|\s:-]+$/.test(l)))
        .map((l) =>
          l
            .slice(1, -1)
            .split('|')
            .map((cell) => cell.trim())
        );
      if (rows.length > 0) {
        nodes.push(
          <div key={`tbl-${i}`} className="overflow-x-auto my-2 rounded-xl border border-zinc-800">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-zinc-900/90 text-cyan-200">
                <tr>
                  {rows[0].map((h, ci) => (
                    <th key={ci} className="px-3 py-2 border-b border-zinc-800 font-semibold">
                      {renderInline(h, `th-${i}-${ci}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {rows.slice(1).map((r, ri) => (
                  <tr key={ri} className="hover:bg-zinc-900/40">
                    {r.map((cell, ci) => (
                      <td key={ci} className="px-3 py-2 text-zinc-300 align-top">
                        {renderInline(cell, `td-${i}-${ri}-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      continue;
    }

    if (trimmed.startsWith('### ')) {
      nodes.push(
        <h4 key={`h3-${i}`} className="text-xs font-bold text-indigo-200 mt-3 mb-1">
          {renderInline(trimmed.slice(4), `h3-${i}`)}
        </h4>
      );
    } else if (trimmed.startsWith('## ')) {
      nodes.push(
        <h3 key={`h2-${i}`} className="text-sm font-bold text-cyan-200 mt-3.5 mb-1.5 border-b border-zinc-800/80 pb-1">
          {renderInline(trimmed.slice(3), `h2-${i}`)}
        </h3>
      );
    } else if (trimmed.startsWith('# ')) {
      nodes.push(
        <h2 key={`h1-${i}`} className="text-base font-bold text-white mt-2 mb-2">
          {renderInline(trimmed.slice(2), `h1-${i}`)}
        </h2>
      );
    } else if (/^[-*•]\s+/.test(trimmed)) {
      const indent = line.length - line.trimStart().length;
      nodes.push(
        <div
          key={`li-${i}`}
          className="flex items-start gap-2 text-xs text-zinc-200 leading-relaxed my-0.5"
          style={{ paddingLeft: `${Math.min(36, Math.floor(indent / 2) * 14)}px` }}
        >
          <span className="text-cyan-400 mt-0.5">•</span>
          <span>{renderInline(trimmed.replace(/^[-*•]\s+/, ''), `li-${i}`)}</span>
        </div>
      );
    } else {
      nodes.push(
        <p key={`p-${i}`} className="text-xs text-zinc-200 leading-relaxed my-1">
          {renderInline(trimmed, `p-${i}`)}
        </p>
      );
    }
    i += 1;
  }

  return <div className="space-y-0.5">{nodes}</div>;
}

export default function StudyStudioTab({
  headerCompact = false,
  onOpenInWorkspace,
  onOpenAnkiInbox,
  onOpenQbank,
}: StudyStudioTabProps) {
  const [loading, setLoading] = useState(true);
  const [fullScreenStudio, setFullScreenStudio] = useState(false);
  const [catalog, setCatalog] = useState<StudioSessionCatalogItem[]>([]);
  const [semesterFilter, setSemesterFilter] = useState<'all' | 'winter-2027' | 'fall-2026'>('winter-2027');
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourceTypeFilter, setSourceTypeFilter] = useState<'all' | 'slides' | 'notes' | 'transcript' | 'reading'>('all');
  const [collapsedBlocks, setCollapsedBlocks] = useState<Record<string, boolean>>({});
  const [collapsedWeeks, setCollapsedWeeks] = useState<Record<string, boolean>>({});

  // Checked sources (NotebookLM style!)
  const [checkedMaterialIds, setCheckedMaterialIds] = useState<Set<string>>(new Set());
  const [checkedNotebookSessionIds, setCheckedNotebookSessionIds] = useState<Set<string>>(new Set());

  // Grounding & chat state
  const [strictSourcesOnly, setStrictSourcesOnly] = useState(true);
  const [prioritizeRed, setPrioritizeRed] = useState(true);
  const [messages, setMessages] = useState<StudioChatMessage[]>([]);
  const [questionInput, setQuestionInput] = useState('');
  const [asking, setAsking] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Studio outputs (Right panel)
  const [focusTopic, setFocusTopic] = useState('');
  const [activeStudioOutput, setActiveStudioOutput] = useState<
    'none' | 'summary' | 'slides' | 'quiz' | 'flashcards'
  >('none');
  const [generatingAction, setGeneratingAction] = useState<string | null>(null);
  const [studioStatus, setStudioStatus] = useState<string | null>(null);
  const [studioError, setStudioError] = useState<string | null>(null);

  const [summaryMarkdown, setSummaryMarkdown] = useState('');
  const [copiedSummary, setCopiedSummary] = useState(false);

  const [deckTitle, setDeckTitle] = useState('');
  const [generatedSlides, setGeneratedSlides] = useState<SummarySlideSpec[]>([]);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [downloadingPptx, setDownloadingPptx] = useState(false);

  const [quizQuestions, setQuizQuestions] = useState<SchoolQuestion[]>([]);
  const [quizPicked, setQuizPicked] = useState<Record<string, string>>({});
  const [quizSubmitted, setQuizSubmitted] = useState<Record<string, boolean>>({});

  const [generatedCards, setGeneratedCards] = useState<GeneratedFlashcard[]>([]);
  const [stagedDeckName, setStagedDeckName] = useState('');

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/school/studio', { cache: 'no-store' });
      const data = await res.json();
      if (data.success && Array.isArray(data.sessions)) {
        const list = data.sessions as StudioSessionCatalogItem[];
        setCatalog(list);
        // Auto-select the first current-semester (Winter 2027) session's sources so Studio NEVER starts on Fall 2026!
        const defaultSess = list.find((s) => s.semesterKey === 'winter-2027') || list[0];
        setCheckedMaterialIds((prev) => {
          if (prev.size > 0 || !defaultSess) return prev;
          const next = new Set<string>();
          for (const m of defaultSess.materials) {
            if (m.fileType !== 'reading') next.add(m.id);
          }
          if (next.size === 0 && defaultSess.materials[0]) next.add(defaultSess.materials[0].id);
          return next;
        });
        setCheckedNotebookSessionIds((prev) => {
          if (prev.size > 0 || !defaultSess) return prev;
          const next = new Set<string>();
          if (defaultSess.notebook) next.add(defaultSess.id);
          return next;
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, asking]);

  useEffect(() => {
    if (!fullScreenStudio) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullScreenStudio(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreenStudio]);

  const filteredCatalog = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    return catalog.filter((s) => {
      if (semesterFilter !== 'all' && s.semesterKey !== semesterFilter) return false;
      if (!q) return true;
      const inTitle = `${s.title} ${s.blockName} week ${s.weekNumber}`.toLowerCase().includes(q);
      const inMats = s.materials.some((m) => m.fileName.toLowerCase().includes(q));
      return inTitle || inMats;
    });
  }, [catalog, semesterFilter, sourceSearch]);

  // Group into Block -> Week -> Sessions
  const groupedBlocks = useMemo(() => {
    const blkMap = new Map<
      string,
      {
        blockKey: string;
        blockName: string;
        blockShortCode: string;
        semesterLabel: string;
        weeks: Map<
          number,
          { weekNumber: number; weekRangeLabel: string; sessions: StudioSessionCatalogItem[] }
        >;
      }
    >();

    for (const s of filteredCatalog) {
      const bKey = `${s.semesterKey}|${s.blockShortCode}`;
      let blk = blkMap.get(bKey);
      if (!blk) {
        blk = {
          blockKey: bKey,
          blockName: s.blockName,
          blockShortCode: s.blockShortCode,
          semesterLabel: s.academicYear,
          weeks: new Map(),
        };
        blkMap.set(bKey, blk);
      }
      let wk = blk.weeks.get(s.weekNumber);
      if (!wk) {
        wk = { weekNumber: s.weekNumber, weekRangeLabel: s.weekRangeLabel, sessions: [] };
        blk.weeks.set(s.weekNumber, wk);
      }
      wk.sessions.push(s);
    }

    return Array.from(blkMap.values()).map((b) => ({
      ...b,
      weeksList: Array.from(b.weeks.values()).sort((a, b2) => a.weekNumber - b2.weekNumber),
    }));
  }, [filteredCatalog]);

  const materialMatchesType = (fileType: string): boolean => {
    if (sourceTypeFilter === 'all') return true;
    if (sourceTypeFilter === 'slides') {
      return ['slides_pdf', 'pptx', 'docx', 'handout', 'module_txt', 'dssg_guide', 'isgl_module', 'anatomy_lab'].includes(fileType);
    }
    if (sourceTypeFilter === 'transcript') {
      return fileType === 'transcript_srt' || fileType === 'transcript_txt';
    }
    if (sourceTypeFilter === 'reading') return fileType === 'reading';
    return false;
  };

  // Selection helpers
  const toggleMaterial = (id: string) => {
    setCheckedMaterialIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleNotebook = (sessionId: string) => {
    setCheckedNotebookSessionIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const selectSessionsBatch = (sessionsToToggle: StudioSessionCatalogItem[], check: boolean) => {
    setCheckedMaterialIds((prev) => {
      const next = new Set(prev);
      for (const s of sessionsToToggle) {
        for (const m of s.materials) {
          if (!materialMatchesType(m.fileType)) continue;
          if (check) next.add(m.id);
          else next.delete(m.id);
        }
      }
      return next;
    });
    setCheckedNotebookSessionIds((prev) => {
      const next = new Set(prev);
      for (const s of sessionsToToggle) {
        if (!s.notebook) continue;
        if (sourceTypeFilter !== 'all' && sourceTypeFilter !== 'notes') continue;
        if (check) next.add(s.id);
        else next.delete(s.id);
      }
      return next;
    });
  };

  const selectedStats = useMemo(() => {
    let words = 0;
    let redCount = 0;
    for (const s of catalog) {
      if (s.notebook && checkedNotebookSessionIds.has(s.id)) {
        words += s.notebook.wordCount;
        redCount += s.notebook.redCount;
      }
      for (const m of s.materials) {
        if (checkedMaterialIds.has(m.id)) words += m.wordCount;
      }
    }
    return {
      count: checkedMaterialIds.size + checkedNotebookSessionIds.size,
      words,
      redCount,
    };
  }, [catalog, checkedMaterialIds, checkedNotebookSessionIds]);

  const handleAsk = async (presetQ?: string) => {
    const q = (presetQ ?? questionInput).trim();
    if (!q || asking) return;
    if (selectedStats.count === 0) {
      setStudioError('Check at least one source in the left panel first.');
      return;
    }

    setStudioError(null);
    const userMsg: StudioChatMessage = { id: `u-${Date.now()}`, role: 'user', text: q };
    setMessages((prev) => [...prev, userMsg]);
    if (!presetQ) setQuestionInput('');
    setAsking(true);

    try {
      const res = await fetch('/api/school/studio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ask',
          materialIds: Array.from(checkedMaterialIds),
          notebookSessionIds: Array.from(checkedNotebookSessionIds),
          strictSourcesOnly,
          prioritizeRed,
          question: q,
          history: messages.slice(-8).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setStudioError(data.error || 'Could not answer question.');
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: data.answer || '',
            citations: Array.isArray(data.citations) ? data.citations : [],
            notCovered: Boolean(data.notCovered),
            sourcesUsed: data.sourcesUsed || selectedStats.count,
          },
        ]);
      }
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Network error.');
    } finally {
      setAsking(false);
    }
  };

  const runStudioGenerator = async (
    action: 'generate_summary' | 'generate_slides' | 'generate_quiz' | 'generate_flashcards' | 'export_notebooklm_bundle'
  ) => {
    if (selectedStats.count === 0) {
      setStudioError('Check at least one source on the left first.');
      return;
    }
    setGeneratingAction(action);
    setStudioError(null);
    setStudioStatus(null);

    try {
      const res = await fetch('/api/school/studio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          materialIds: Array.from(checkedMaterialIds),
          notebookSessionIds: Array.from(checkedNotebookSessionIds),
          strictSourcesOnly,
          prioritizeRed,
          focusTopic: focusTopic.trim() || undefined,
          slideCount: 10,
          quizCount: 6,
          cardCount: 12,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setStudioError(data.error || 'Generator failed.');
        return;
      }

      if (action === 'generate_summary') {
        setSummaryMarkdown(data.markdown || '');
        setActiveStudioOutput('summary');
        setStudioStatus(`Generated Summary Study Guide from ${data.sourcesUsed} source(s)!`);
      } else if (action === 'generate_slides') {
        setDeckTitle(data.deckTitle || 'Kevin-OS Summary Slides');
        setGeneratedSlides(Array.isArray(data.slides) ? data.slides : []);
        setActiveSlideIdx(0);
        setActiveStudioOutput('slides');
        setStudioStatus(`Created ${data.slides?.length || 0}-slide review deck from ${data.sourcesUsed} source(s)!`);
      } else if (action === 'generate_quiz') {
        setQuizQuestions(Array.isArray(data.questions) ? data.questions : []);
        setQuizPicked({});
        setQuizSubmitted({});
        setActiveStudioOutput('quiz');
        setStudioStatus(
          `Generated ${data.questions?.length || 0} NBME-style MCQs${data.savedToQbank ? ' & saved straight to Question Bank!' : '!'}`
        );
      } else if (action === 'generate_flashcards') {
        setGeneratedCards(Array.isArray(data.cards) ? data.cards : []);
        setStagedDeckName(data.deckName || 'Schulich');
        setActiveStudioOutput('flashcards');
        setStudioStatus(data.message || `Staged ${data.cards?.length || 0} flashcards to Anki Studio!`);
      } else if (action === 'export_notebooklm_bundle') {
        const blob = new Blob([data.markdown || ''], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.filename || 'KevinOS-NotebookLM-Bundle.md';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setStudioStatus(
          `Downloaded ${data.filename} (${data.sourceCount} sources merged into 1 NotebookLM file · ~${Number(data.wordCount || 0).toLocaleString()} words)!`
        );
      }
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Studio request failed.');
    } finally {
      setGeneratingAction(null);
    }
  };

  const handleDownloadPptx = async () => {
    if (generatedSlides.length === 0 || downloadingPptx) return;
    setDownloadingPptx(true);
    try {
      const res = await fetch('/api/school/studio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'download_pptx',
          deckTitle: deckTitle || 'Kevin-OS Summary Deck',
          slides: generatedSlides,
        }),
      });
      if (!res.ok) throw new Error('Could not build .pptx file');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(deckTitle || 'KevinOS_Summary').replace(/[^a-zA-Z0-9._ -]+/g, '').replace(/\s+/g, '_')}.pptx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStudioStatus('Downloaded PowerPoint (.pptx) summary deck!');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'PPTX download failed.');
    } finally {
      setDownloadingPptx(false);
    }
  };

  const handleSubmitQuizOption = async (q: SchoolQuestion, optLetter: string) => {
    setQuizPicked((prev) => ({ ...prev, [q.id]: optLetter }));
    setQuizSubmitted((prev) => ({ ...prev, [q.id]: true }));
    // Record attempt into Q-Bank so Weak Spots stays updated!
    void fetch('/api/school/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'attempt',
        question_id: q.id,
        picked: [optLetter],
      }),
    }).catch(() => {});
  };

  return (
    <div
      className={
        fullScreenStudio
          ? 'fixed inset-0 z-[70] bg-[#0A0A0D] p-2.5 sm:p-4 flex flex-col gap-3 overflow-hidden'
          : 'space-y-4'
      }
    >
      {/* Top Status Banner */}
      {(studioError || studioStatus) && (
        <div
          className={`px-4 py-2.5 rounded-2xl border text-xs flex items-center justify-between gap-2 shrink-0 ${
            studioError
              ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
              : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
          }`}
        >
          <span>{studioError || studioStatus}</span>
          <button
            type="button"
            onClick={() => {
              setStudioError(null);
              setStudioStatus(null);
            }}
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* 3-Pane NotebookLM-Style Workspace */}
      <div
        className={`grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch ${
          fullScreenStudio ? 'flex-1 min-h-0' : ''
        }`}
      >
        {/* LEFT PANE: Checkbox Source Picker (Unlimited Sources across Blocks/Weeks!) */}
        <div
          className={`xl:col-span-3 rounded-2xl bg-[#101017] border border-zinc-800/90 overflow-hidden flex flex-col ${
            fullScreenStudio
              ? 'h-full min-h-0'
              : headerCompact
              ? 'h-[calc(100vh-88px)] min-h-[600px]'
              : 'h-[calc(100vh-158px)] min-h-[560px]'
          }`}
        >
          <div className="p-3.5 border-b border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-cyan-400" />
                <h2 className="text-xs font-bold text-white uppercase tracking-wider">Sources</h2>
              </div>
              <button
                type="button"
                onClick={() => void loadCatalog()}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
                title="Refresh indexed sources"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Semester Pills */}
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-[10px]">
              {(
                [
                  ['winter-2027', 'Winter 27'],
                  ['all', 'All'],
                  ['fall-2026', 'Fall 26'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setSemesterFilter(k);
                    if (k === 'winter-2027') {
                      const winterMatIds = new Set(
                        catalog.filter((s) => s.semesterKey === 'winter-2027').flatMap((s) => s.materials.map((m) => m.id))
                      );
                      const winterSessIds = new Set(
                        catalog.filter((s) => s.semesterKey === 'winter-2027').map((s) => s.id)
                      );
                      setCheckedMaterialIds((prev) => new Set(Array.from(prev).filter((id) => winterMatIds.has(id))));
                      setCheckedNotebookSessionIds((prev) => new Set(Array.from(prev).filter((id) => winterSessIds.has(id))));
                    }
                  }}
                  className={`py-1 rounded-lg font-semibold transition cursor-pointer ${
                    semesterFilter === k ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {/* Search + Type Filter */}
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={sourceSearch}
                onChange={(e) => setSourceSearch(e.target.value)}
                placeholder="Filter lectures or files..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500/40"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['all', 'All'],
                  ['slides', 'Slides/Docs'],
                  ['notes', 'GDoc Notes'],
                  ['transcript', 'Panopto'],
                  ['reading', 'Readings'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSourceTypeFilter(k)}
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-medium border cursor-pointer ${
                    sourceTypeFilter === k
                      ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {/* Selection Summary & Bulk Controls */}
            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-zinc-800/70">
              <span className="text-zinc-300 font-medium">
                <strong className="text-cyan-300 font-mono">{selectedStats.count}</strong> selected
                <span className="text-zinc-500 ml-1">
                  (~{(selectedStats.words / 1000).toFixed(1)}k words)
                </span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => selectSessionsBatch(filteredCatalog, true)}
                  className="text-[10px] text-cyan-300 hover:underline cursor-pointer"
                >
                  All
                </button>
                <span className="text-zinc-600">·</span>
                <button
                  type="button"
                  onClick={() => {
                    setCheckedMaterialIds(new Set());
                    setCheckedNotebookSessionIds(new Set());
                  }}
                  className="text-[10px] text-zinc-400 hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          </div>

          {/* Collapsible Block -> Week -> Session -> File Checkbox Tree */}
          <div className="flex-1 overflow-y-auto p-2 space-y-2">
            {loading ? (
              <div className="py-10 text-center text-xs text-zinc-500">Loading your indexed sources...</div>
            ) : groupedBlocks.length === 0 ? (
              <div className="py-10 px-3 text-center text-xs text-zinc-500 space-y-1.5">
                <p>No indexed slides, transcripts, or Google Doc notes yet.</p>
                <p className="text-[11px] text-zinc-400">
                  Upload or compile files in <strong>Lectures &amp; Files</strong> and they appear here automatically!
                </p>
              </div>
            ) : (
              groupedBlocks.map((blk) => {
                const isBlkCollapsed = Boolean(collapsedBlocks[blk.blockKey]);
                const blkSessions = blk.weeksList.flatMap((w) => w.sessions);
                return (
                  <div key={blk.blockKey} className="rounded-xl bg-[#0B0B11] border border-zinc-800/70 overflow-hidden">
                    <div className="px-2.5 py-2 bg-[#13131D] flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedBlocks((prev) => ({ ...prev, [blk.blockKey]: !prev[blk.blockKey] }))
                        }
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {isBlkCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                        )}
                        <span className="text-xs font-bold text-white truncate">{blk.blockName}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => selectSessionsBatch(blkSessions, true)}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 shrink-0 cursor-pointer"
                        title={`Select all sources in ${blk.blockName}`}
                      >
                        + Block
                      </button>
                    </div>

                    {!isBlkCollapsed && (
                      <div className="p-1.5 space-y-1.5">
                        {blk.weeksList.map((wk) => {
                          const wkKey = `${blk.blockKey}|W${wk.weekNumber}`;
                          const isWkCollapsed = Boolean(collapsedWeeks[wkKey]);
                          return (
                            <div key={wkKey} className="rounded-lg bg-[#0E0E15] border border-zinc-800/60">
                              <div className="px-2 py-1.5 flex items-center justify-between gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCollapsedWeeks((prev) => ({ ...prev, [wkKey]: !prev[wkKey] }))
                                  }
                                  className="flex items-center gap-1 text-[11px] font-semibold text-zinc-300 cursor-pointer"
                                >
                                  {isWkCollapsed ? (
                                    <ChevronRight className="h-3 w-3 text-zinc-500" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3 text-indigo-400" />
                                  )}
                                  <span>Week {wk.weekNumber}</span>
                                  <span className="text-[10px] text-zinc-500 font-normal">
                                    ({wk.sessions.length})
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => selectSessionsBatch(wk.sessions, true)}
                                  className="text-[10px] text-indigo-300 hover:underline cursor-pointer"
                                >
                                  + Week
                                </button>
                              </div>

                              {!isWkCollapsed && (
                                <div className="px-2 pb-2 space-y-2">
                                  {wk.sessions.map((sess) => {
                                    const visibleMats = sess.materials.filter((m) =>
                                      materialMatchesType(m.fileType)
                                    );
                                    const showNb =
                                      Boolean(sess.notebook) &&
                                      (sourceTypeFilter === 'all' || sourceTypeFilter === 'notes');
                                    if (visibleMats.length === 0 && !showNb) return null;

                                    return (
                                      <div key={sess.id} className="space-y-1 pt-1 border-t border-zinc-800/50">
                                        <div className="text-[11px] font-semibold text-zinc-200 leading-snug truncate" title={sess.title}>
                                          {sess.title}
                                        </div>
                                        {showNb && sess.notebook && (
                                          <label className="flex items-center gap-2 pl-1 py-0.5 text-[11px] text-zinc-300 hover:text-white cursor-pointer">
                                            <input
                                              type="checkbox"
                                              checked={checkedNotebookSessionIds.has(sess.id)}
                                              onChange={() => toggleNotebook(sess.id)}
                                              className="accent-rose-500 h-3.5 w-3.5 shrink-0"
                                            />
                                            <BookOpen className="h-3 w-3 text-indigo-300 shrink-0" />
                                            <span className="truncate flex-1">Google Doc Notes</span>
                                            {sess.notebook.redCount > 0 && (
                                              <span className="text-[9px] px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 font-semibold shrink-0">
                                                🔥{sess.notebook.redCount}
                                              </span>
                                            )}
                                          </label>
                                        )}
                                        {visibleMats.map((m) => (
                                          <label
                                            key={m.id}
                                            className="flex items-center gap-2 pl-1 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                                          >
                                            <input
                                              type="checkbox"
                                              checked={checkedMaterialIds.has(m.id)}
                                              onChange={() => toggleMaterial(m.id)}
                                              className="accent-cyan-500 h-3.5 w-3.5 shrink-0"
                                            />
                                            {m.fileType === 'transcript_srt' || m.fileType === 'transcript_txt' ? (
                                              <Video className="h-3 w-3 text-violet-300 shrink-0" />
                                            ) : (
                                              <FileText
                                                className={`h-3 w-3 shrink-0 ${
                                                  m.fileType === 'reading'
                                                    ? 'text-amber-300'
                                                    : m.fileType === 'module_txt'
                                                    ? 'text-indigo-300'
                                                    : 'text-cyan-300'
                                                }`}
                                              />
                                            )}
                                            <span className="truncate flex-1" title={m.fileName}>
                                              {m.fileName}
                                            </span>
                                          </label>
                                        ))}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* CENTER PANE: Strict Sources-Only Grounded Chat (NotebookLM Core!) */}
        <div
          className={`xl:col-span-5 rounded-2xl bg-[#101017] border border-zinc-800/90 flex flex-col overflow-hidden ${
            fullScreenStudio
              ? 'h-full min-h-0'
              : headerCompact
              ? 'h-[calc(100vh-88px)] min-h-[600px]'
              : 'h-[calc(100vh-158px)] min-h-[560px]'
          }`}
        >
          <div className="px-4 py-3 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 bg-[#13131D]">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-cyan-400" />
              <span className="text-xs font-bold text-white">Grounded Q&amp;A</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300 font-mono">
                {selectedStats.count} source{selectedStats.count === 1 ? '' : 's'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setStrictSourcesOnly((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${
                  strictSourcesOnly
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                }`}
                title="When ON, Gemini answers ONLY from your checked sources and refuses to invent outside facts"
              >
                {strictSourcesOnly ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                <span>{strictSourcesOnly ? 'Strict Sources-Only' : '+ Outside Guidelines'}</span>
              </button>

              <button
                type="button"
                onClick={() => setPrioritizeRed((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${
                  prioritizeRed
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
                title="Weight RED discussed-in-class highlights as Priority #1"
              >
                <Flame className="h-3 w-3" />
                <span>RED Priority</span>
              </button>

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  className="text-[10px] text-zinc-400 hover:text-white px-1.5 py-1 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Messages Scroll Area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 space-y-4">
                <div className="h-12 w-12 rounded-2xl bg-gradient-to-tr from-cyan-500/20 to-indigo-500/20 border border-cyan-500/35 flex items-center justify-center">
                  <ShieldCheck className="h-6 w-6 text-cyan-300" />
                </div>
                <div className="space-y-1 max-w-md">
                  <h3 className="text-sm font-bold text-white">Ask Your Checked Sources Anything</h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Answers strictly from your selected Schulich slides, Panopto transcripts, readings, and Google Doc notes — with exact inline citations and zero 50-source cap.
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5 max-w-md">
                  {[
                    'Compare the key mechanisms across my selected sources in a table',
                    'What RED discussed-in-class concepts are highest yield here?',
                    'Explain the pathophysiology step-by-step using only these slides',
                    'List every drug class, mechanism, and side effect mentioned',
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={selectedStats.count === 0 || asking}
                      onClick={() => void handleAsk(prompt)}
                      className="text-left px-3 py-1.5 rounded-xl bg-[#161622] hover:bg-[#1D1D2C] border border-zinc-800 hover:border-cyan-500/40 text-[11px] text-zinc-300 hover:text-white transition disabled:opacity-40 cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[94%] rounded-2xl px-4 py-3 ${
                      m.role === 'user'
                        ? 'bg-gradient-to-r from-cyan-600/30 to-indigo-600/30 border border-cyan-500/40 text-white text-xs'
                        : 'bg-[#151520] border border-zinc-800/90 text-zinc-200'
                    }`}
                  >
                    {m.role === 'user' ? (
                      <p className="leading-relaxed whitespace-pre-wrap">{m.text}</p>
                    ) : (
                      <>
                        {renderSimpleMarkdown(m.text)}
                        {m.citations && m.citations.length > 0 && (
                          <div className="mt-3 pt-2.5 border-t border-zinc-800/80 space-y-1.5">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                              Grounded Citations ({m.sourcesUsed || m.citations.length} sources checked)
                            </div>
                            <div className="grid grid-cols-1 gap-1.5">
                              {m.citations.map((cit, idx) => (
                                <div
                                  key={`${cit.refId}-${idx}`}
                                  className="p-2 rounded-xl bg-[#0C0C13] border border-zinc-800/80 text-[11px] space-y-0.5"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-cyan-300 truncate">
                                      [{cit.refId}] {cit.label}
                                      {cit.location ? ` · ${cit.location}` : ''}
                                    </span>
                                    {cit.sessionId && onOpenInWorkspace && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenInWorkspace(cit.sessionId)}
                                        className="text-[10px] text-indigo-300 hover:underline shrink-0 cursor-pointer"
                                      >
                                        Open ↗
                                      </button>
                                    )}
                                  </div>
                                  {cit.quote && (
                                    <p className="text-zinc-400 italic text-[10px] leading-snug">
                                      &ldquo;{cit.quote}&rdquo;
                                    </p>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
            {asking && (
              <div className="flex items-center gap-2 text-xs text-cyan-300 px-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Synthesizing strictly from {selectedStats.count} selected source(s)...</span>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Question Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAsk();
            }}
            className="p-3 border-t border-zinc-800/80 bg-[#0D0D14] flex items-center gap-2"
          >
            <input
              type="text"
              value={questionInput}
              onChange={(e) => setQuestionInput(e.target.value)}
              placeholder={
                selectedStats.count > 0
                  ? `Ask strictly across ${selectedStats.count} checked source(s)...`
                  : 'Check sources on the left first...'
              }
              disabled={asking || selectedStats.count === 0}
              className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#14141F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={asking || !questionInput.trim() || selectedStats.count === 0}
              className="p-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 hover:from-cyan-400 hover:to-indigo-500 text-white disabled:opacity-40 cursor-pointer transition"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>

        {/* RIGHT PANE: Studio Generators (Summary Guide, .pptx Slides, Q-Bank Quiz, Anki Cards, NLM Bundle) */}
        <div
          className={`xl:col-span-4 rounded-2xl bg-[#101017] border border-zinc-800/90 flex flex-col overflow-hidden ${
            fullScreenStudio
              ? 'h-full min-h-0'
              : headerCompact
              ? 'h-[calc(100vh-88px)] min-h-[600px]'
              : 'h-[calc(100vh-158px)] min-h-[560px]'
          }`}
        >
          <div className="p-3.5 border-b border-zinc-800/80 bg-[#13131D] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                <h2 className="text-xs font-bold text-white uppercase tracking-wider">Studio Generators</h2>
              </div>
              <div className="flex items-center gap-2">
                {selectedStats.redCount > 0 && (
                  <span className="text-[10px] text-rose-300 font-semibold">
                    🔥 {selectedStats.redCount} RED pts
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setFullScreenStudio((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] font-semibold text-cyan-200 cursor-pointer"
                  title={fullScreenStudio ? 'Exit Full Screen (Esc)' : 'Expand Study Studio to Full Screen'}
                >
                  {fullScreenStudio ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
                  <span>{fullScreenStudio ? 'Exit' : 'Full Screen'}</span>
                </button>
              </div>
            </div>

            <input
              type="text"
              value={focusTopic}
              onChange={(e) => setFocusTopic(e.target.value)}
              placeholder="Optional focus topic (e.g. ECG intervals, Beta blockers)..."
              className="w-full px-3 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/50"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={Boolean(generatingAction) || selectedStats.count === 0}
                onClick={() => void runStudioGenerator('generate_summary')}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-[#161624] hover:bg-[#1D1D30] border border-zinc-800 hover:border-cyan-500/45 text-left transition disabled:opacity-40 cursor-pointer"
              >
                {generatingAction === 'generate_summary' ? (
                  <Loader2 className="h-4 w-4 text-cyan-400 animate-spin shrink-0" />
                ) : (
                  <FileText className="h-4 w-4 text-cyan-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-white truncate">Summary Notes</div>
                  <div className="text-[10px] text-zinc-400 truncate">Cheat sheet + tables</div>
                </div>
              </button>

              <button
                type="button"
                disabled={Boolean(generatingAction) || selectedStats.count === 0}
                onClick={() => void runStudioGenerator('generate_slides')}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-[#161624] hover:bg-[#1D1D30] border border-zinc-800 hover:border-amber-500/45 text-left transition disabled:opacity-40 cursor-pointer"
              >
                {generatingAction === 'generate_slides' ? (
                  <Loader2 className="h-4 w-4 text-amber-400 animate-spin shrink-0" />
                ) : (
                  <Presentation className="h-4 w-4 text-amber-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-white truncate">Summary Slides</div>
                  <div className="text-[10px] text-zinc-400 truncate">Deck + .pptx export</div>
                </div>
              </button>

              <button
                type="button"
                disabled={Boolean(generatingAction) || selectedStats.count === 0}
                onClick={() => void runStudioGenerator('generate_quiz')}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-[#161624] hover:bg-[#1D1D30] border border-zinc-800 hover:border-emerald-500/45 text-left transition disabled:opacity-40 cursor-pointer"
              >
                {generatingAction === 'generate_quiz' ? (
                  <Loader2 className="h-4 w-4 text-emerald-400 animate-spin shrink-0" />
                ) : (
                  <ClipboardCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-white truncate">Practice Quiz</div>
                  <div className="text-[10px] text-zinc-400 truncate">NBME MCQs → Q-Bank</div>
                </div>
              </button>

              <button
                type="button"
                disabled={Boolean(generatingAction) || selectedStats.count === 0}
                onClick={() => void runStudioGenerator('generate_flashcards')}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-[#161624] hover:bg-[#1D1D30] border border-zinc-800 hover:border-violet-500/45 text-left transition disabled:opacity-40 cursor-pointer"
              >
                {generatingAction === 'generate_flashcards' ? (
                  <Loader2 className="h-4 w-4 text-violet-400 animate-spin shrink-0" />
                ) : (
                  <Brain className="h-4 w-4 text-violet-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-white truncate">Anki Flashcards</div>
                  <div className="text-[10px] text-zinc-400 truncate">Deduped → Inbox</div>
                </div>
              </button>
            </div>

            <button
              type="button"
              disabled={Boolean(generatingAction) || selectedStats.count === 0}
              onClick={() => void runStudioGenerator('export_notebooklm_bundle')}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/22 border border-indigo-500/30 text-[11px] font-semibold text-indigo-200 transition disabled:opacity-40 cursor-pointer"
              title="Merge ALL checked slides, transcripts & Google Doc notes into 1 mega-file for Google NotebookLM Audio Overviews"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export 1-File Mega-Bundle for NotebookLM (.md)</span>
            </button>
          </div>

          {/* Studio Output Viewer */}
          <div className="flex-1 overflow-y-auto p-4">
            {activeStudioOutput === 'none' && (
              <div className="h-full flex flex-col items-center justify-center text-center text-xs text-zinc-500 px-4 space-y-2">
                <Sparkles className="h-6 w-6 text-zinc-600" />
                <p>
                  Select any combination of lectures, slides, Panopto captions, or Google Doc notes on the left, then click a generator above.
                </p>
              </div>
            )}

            {/* Output: Summary Study Guide */}
            {activeStudioOutput === 'summary' && summaryMarkdown && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-800">
                  <span className="text-xs font-bold text-cyan-200">Summary Study Guide</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(summaryMarkdown);
                        setCopiedSummary(true);
                        setTimeout(() => setCopiedSummary(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-700 text-[10px] text-zinc-200 hover:text-white cursor-pointer"
                    >
                      {copiedSummary ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedSummary ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([summaryMarkdown], { type: 'text/markdown;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = 'KevinOS-Summary-Study-Guide.md';
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-[10px] text-cyan-200 cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                      <span>.md</span>
                    </button>
                  </div>
                </div>
                {renderSimpleMarkdown(summaryMarkdown)}
              </div>
            )}

            {/* Output: Summary Slide Deck Carousel + .pptx Download */}
            {activeStudioOutput === 'slides' && generatedSlides.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-amber-200 truncate">{deckTitle}</span>
                  <button
                    type="button"
                    disabled={downloadingPptx}
                    onClick={() => void handleDownloadPptx()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] font-semibold text-amber-100 shrink-0 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{downloadingPptx ? 'Building...' : 'Download .pptx'}</span>
                  </button>
                </div>

                {/* Slide Card */}
                {(() => {
                  const sl = generatedSlides[activeSlideIdx] || generatedSlides[0];
                  return (
                    <div className="rounded-2xl bg-[#0B0D16] border border-cyan-500/30 p-4 space-y-3 shadow-lg">
                      <div className="h-1 w-12 rounded-full bg-cyan-400" />
                      <h3 className="text-sm font-bold text-cyan-200 leading-snug">{sl.title}</h3>
                      {sl.subtitle && <p className="text-xs text-zinc-400">{sl.subtitle}</p>}
                      <ul className="space-y-1.5">
                        {(sl.bullets || []).map((b, bi) => (
                          <li key={bi} className="flex items-start gap-2 text-xs text-zinc-200 leading-relaxed">
                            <span className="text-cyan-400 mt-0.5">•</span>
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                      {sl.pearl && (
                        <div className="p-2.5 rounded-xl bg-indigo-500/12 border border-indigo-500/35 text-[11px] text-indigo-100">
                          <strong className="text-indigo-300">High-Yield Pearl:</strong> {sl.pearl}
                        </div>
                      )}
                      <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between text-[10px] text-zinc-500 font-mono">
                        <span className="truncate">{sl.citation ? `Source: ${sl.citation}` : 'Kevin-OS Studio'}</span>
                        <span>
                          Slide {activeSlideIdx + 1} / {generatedSlides.length}
                        </span>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    disabled={activeSlideIdx === 0}
                    onClick={() => setActiveSlideIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={activeSlideIdx >= generatedSlides.length - 1}
                    onClick={() => setActiveSlideIdx((i) => Math.min(generatedSlides.length - 1, i + 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Output: Interactive Practice Quiz (also saved to Q-Bank!) */}
            {activeStudioOutput === 'quiz' && quizQuestions.length > 0 && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-800">
                  <span className="text-xs font-bold text-emerald-200">
                    Practice Quiz ({quizQuestions.length} MCQs)
                  </span>
                  {onOpenQbank && (
                    <button
                      type="button"
                      onClick={onOpenQbank}
                      className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline cursor-pointer"
                    >
                      <span>Open in Q-Bank</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {quizQuestions.map((q, qi) => {
                  const picked = quizPicked[q.id];
                  const isSub = Boolean(quizSubmitted[q.id]);
                  const correctKeys = (q.answer_keys || []).map((k) => k.toUpperCase());
                  return (
                    <div key={q.id} className="p-3.5 rounded-2xl bg-[#0C0C13] border border-zinc-800 space-y-2.5">
                      <div className="flex items-center justify-between text-[10px] text-zinc-500">
                        <span className="font-bold text-cyan-300">Q{qi + 1} · {q.topic}</span>
                        <span>{q.ref}</span>
                      </div>
                      <p className="text-xs text-zinc-100 leading-relaxed">{q.stem}</p>
                      <div className="space-y-1.5">
                        {(q.options_json || []).map(([letter, text]) => {
                          const isThisPicked = picked === letter;
                          const isThisCorrect = correctKeys.includes(letter.toUpperCase());
                          let style = 'bg-zinc-900/90 border-zinc-800 text-zinc-300 hover:border-cyan-500/40';
                          if (isSub && isThisCorrect) {
                            style = 'bg-emerald-500/15 border-emerald-500/50 text-emerald-100';
                          } else if (isSub && isThisPicked && !isThisCorrect) {
                            style = 'bg-rose-500/15 border-rose-500/50 text-rose-100';
                          }
                          return (
                            <button
                              key={letter}
                              type="button"
                              disabled={isSub}
                              onClick={() => void handleSubmitQuizOption(q, letter)}
                              className={`w-full text-left px-3 py-2 rounded-xl border text-xs flex items-start gap-2 transition cursor-pointer ${style}`}
                            >
                              <span className="font-mono font-bold shrink-0">{letter}.</span>
                              <span className="flex-1">{text}</span>
                              {isSub && isThisCorrect && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />}
                              {isSub && isThisPicked && !isThisCorrect && <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />}
                            </button>
                          );
                        })}
                      </div>
                      {isSub && q.explanation && (
                        <div className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800 text-[11px] text-zinc-300 leading-relaxed">
                          <strong className="text-emerald-300">Explanation:</strong> {q.explanation}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Output: Staged Anki Flashcards */}
            {activeStudioOutput === 'flashcards' && generatedCards.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-800">
                  <div>
                    <div className="text-xs font-bold text-violet-200">
                      {generatedCards.length} Flashcards Staged
                    </div>
                    <div className="text-[10px] text-zinc-400">Deck: {stagedDeckName}</div>
                  </div>
                  {onOpenAnkiInbox && (
                    <button
                      type="button"
                      onClick={onOpenAnkiInbox}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-[11px] font-semibold text-violet-100 cursor-pointer"
                    >
                      <span>Approve in Anki →</span>
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  {generatedCards.map((c, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-[#0C0C13] border border-zinc-800 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between text-[10px] text-zinc-500">
                        <span className="font-mono text-violet-300">{c.modelName}</span>
                        <span>{(c.tags || []).slice(0, 2).join(' · ')}</span>
                      </div>
                      <p className="text-zinc-100 leading-relaxed">{c.front}</p>
                      {c.back && <p className="text-cyan-200 border-t border-zinc-800/70 pt-1">{c.back}</p>}
                      {c.extra && <p className="text-[11px] text-zinc-400">{c.extra}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
