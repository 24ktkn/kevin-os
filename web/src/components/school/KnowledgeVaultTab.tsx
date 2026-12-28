'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  BookOpen,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Stethoscope,
  Video,
} from 'lucide-react';
import { KnowledgeSearchHit } from '@/types/school';

interface ApproachGroup {
  approach: string;
  count: number;
  items: Array<{ notebookId: string; sessionId: string; title: string; isCompleted: boolean }>;
}

interface KnowledgeVaultTabProps {
  onOpenSessionNotebook?: (sessionId: string) => void;
}

export default function KnowledgeVaultTab({ onOpenSessionNotebook }: KnowledgeVaultTabProps) {
  const [query, setQuery] = useState('');
  const [semesterScope, setSemesterScope] = useState<'winter-2027' | 'all'>('winter-2027');
  const [onlyCompleted, setOnlyCompleted] = useState(false);
  const [sourceType, setSourceType] = useState('all');
  const [searching, setSearching] = useState(false);
  const [usedSemantic, setUsedSemantic] = useState(false);

  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);
  const [ankiMatches, setAnkiMatches] = useState<
    Array<{ card_id: number; deck_name: string; front_text: string; extra_text: string; suspended: boolean; lapses: number }>
  >([]);
  const [questionMatches, setQuestionMatches] = useState<
    Array<{ id: string; topic: string; source: string; stem: string; ref: string }>
  >([]);
  const [approaches, setApproaches] = useState<ApproachGroup[]>([]);
  const [zoomImg, setZoomImg] = useState<string | null>(null);

  const loadApproaches = useCallback(async () => {
    try {
      const res = await fetch(`/api/school/vault/search?mode=approaches&semester=${encodeURIComponent(semesterScope)}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.approaches)) {
        setApproaches(data.approaches);
      }
    } catch {
      // ignore
    }
  }, [semesterScope]);

  const runSearch = useCallback(
    async (qStr: string) => {
      setSearching(true);
      try {
        const params = new URLSearchParams({
          q: qStr,
          semester: semesterScope,
          onlyCompleted: String(onlyCompleted),
          sourceType,
          limit: '30',
        });
        const res = await fetch(`/api/school/vault/search?${params.toString()}`);
        const data = await res.json();
        if (data.success) {
          setHits(Array.isArray(data.hits) ? data.hits : []);
          setAnkiMatches(Array.isArray(data.ankiMatches) ? data.ankiMatches : []);
          setQuestionMatches(Array.isArray(data.questionMatches) ? data.questionMatches : []);
          setUsedSemantic(Boolean(data.usedSemantic));
        }
      } finally {
        setSearching(false);
      }
    },
    [semesterScope, onlyCompleted, sourceType]
  );

  useEffect(() => {
    void loadApproaches();
    void runSearch('');
  }, [loadApproaches, runSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  return (
    <div className="space-y-5">
      {/* Search Hero */}
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-cyan-500/30 bg-gradient-to-br from-[#101826] via-[#12121A] to-[#151224] p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Stethoscope className="h-4.5 w-4.5 text-cyan-400" />
              <span>Clerkship Knowledge Vault (OCR + Multimodal Semantic Search)</span>
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Search every completed lecture slide, diagram OCR, personal annotation, Panopto quote, DSSG/ISGL, Q-Bank item, and Anki card across all semesters.
            </p>
          </div>
          {usedSemantic && (
            <span className="text-[10px] font-mono px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-500/35 flex items-center gap-1">
              <Sparkles className="h-3 w-3" />
              <span>gemini-embedding-2 hybrid active</span>
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search clinical approaches, drugs, mechanisms, ECG findings (e.g. 'approach to fever and rash', 'nephritic syndrome')..."
              className="w-full bg-[#0A0B10] border border-zinc-700/80 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {searching ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            <span>Search Vault</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'all', label: 'All Sources' },
              { id: 'slide', label: 'Slides & OCR' },
              { id: 'notebook', label: 'Pre-Written Notes' },
              { id: 'user_note', label: 'My Notes' },
              { id: 'transcript', label: 'Panopto Quotes' },
              { id: 'assignment', label: 'DSSG / ISGL' },
              { id: 'anki_card', label: 'Anki Cards' },
              { id: 'question', label: 'Q-Bank' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSourceType(f.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  sourceType === f.id
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex p-0.5 rounded-lg bg-[#0A0B10] border border-zinc-800 text-[11px]">
              <button
                type="button"
                onClick={() => setSemesterScope('winter-2027')}
                className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                  semesterScope === 'winter-2027'
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Winter 2027 (Current)
              </button>
              <button
                type="button"
                onClick={() => setSemesterScope('all')}
                className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                  semesterScope === 'all'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                All Semesters (Include Fall 2026)
              </button>
            </div>

            <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyCompleted}
                onChange={(e) => setOnlyCompleted(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
              />
              <span>Completed modules only</span>
            </label>
          </div>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Main Search Results */}
        <div className="lg:col-span-8 space-y-4">
          {/* Knowledge Chunks (Slides, Notes, Transcripts, DSSG/ISGL) */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-zinc-400 flex items-center justify-between">
              <span>Indexed Slides, Notes &amp; Transcripts ({hits.length})</span>
            </div>

            {hits.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 bg-[#121218]/50 p-10 text-center text-xs text-zinc-500">
                No indexed matches yet. Ingest lecture PDFs/PPTX/DOCX via Kevin-OS Desktop or Notebooks tab to populate your Clerkship Vault.
              </div>
            ) : (
              hits.map((h) => (
                <div
                  key={h.id}
                  className="rounded-2xl border border-zinc-800/90 bg-[#121218] hover:border-cyan-500/35 p-4 transition grid grid-cols-1 sm:grid-cols-12 gap-3"
                >
                  <div className={h.image_url ? 'sm:col-span-8 space-y-1.5' : 'sm:col-span-12 space-y-1.5'}>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="font-mono uppercase px-2 py-0.2 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                        {h.source_type.replace('_', ' ')}
                      </span>
                      {h.subtitle && <span className="font-mono text-zinc-400">{h.subtitle}</span>}
                      {h.is_completed_source && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" /> Vetted
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-white">{h.title}</h3>
                    <p className="text-xs text-zinc-300 line-clamp-4 leading-relaxed whitespace-pre-line">
                      {h.content}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {h.session_id && onOpenSessionNotebook && (
                        <button
                          onClick={() => onOpenSessionNotebook(h.session_id!)}
                          className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 cursor-pointer"
                        >
                          <BookOpen className="h-3 w-3" /> Open Notebook
                        </button>
                      )}
                      {h.panopto_url && (
                        <a
                          href={h.panopto_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-purple-300 hover:text-purple-200"
                        >
                          <Video className="h-3 w-3" /> Jump to Panopto
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  </div>
                  {h.image_url && (
                    <div className="sm:col-span-4">
                      <button
                        type="button"
                        onClick={() => setZoomImg(h.image_url)}
                        className="w-full overflow-hidden rounded-lg border border-zinc-700 hover:border-cyan-400 cursor-pointer"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={h.image_url} alt={h.title} className="w-full h-auto object-cover" />
                      </button>
                      <div className="text-[10px] text-zinc-500 mt-1 flex items-center gap-1 font-mono">
                        <ImageIcon className="h-3 w-3" />
                        <span>Slide {h.slide_number || '?'}</span>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Matching Anki Cards */}
          {ankiMatches.length > 0 && (
            <div className="rounded-2xl border border-indigo-500/30 bg-[#121218] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                <Brain className="h-4 w-4" />
                <span>Matching Schulich Anki Cards ({ankiMatches.length})</span>
              </div>
              <div className="space-y-1.5">
                {ankiMatches.map((c) => (
                  <div key={c.card_id} className="p-2.5 rounded-xl bg-[#0B0C13] border border-zinc-800 text-xs space-y-0.5">
                    <div className="text-[10px] font-mono text-cyan-300 flex items-center justify-between">
                      <span>{c.deck_name}</span>
                      <span>{c.suspended ? 'Suspended' : `Active · ${c.lapses} lapses`}</span>
                    </div>
                    <div className="text-zinc-200 line-clamp-2">{c.front_text}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Matching Q-Bank Items */}
          {questionMatches.length > 0 && (
            <div className="rounded-2xl border border-amber-500/30 bg-[#121218] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                <ClipboardCheck className="h-4 w-4" />
                <span>Matching Practice Questions ({questionMatches.length})</span>
              </div>
              <div className="space-y-1.5">
                {questionMatches.map((qm) => (
                  <div key={qm.id} className="p-2.5 rounded-xl bg-[#0B0C13] border border-zinc-800 text-xs space-y-0.5">
                    <div className="text-[10px] font-mono text-amber-300">
                      {qm.id} · {qm.topic} ({qm.source})
                    </div>
                    <div className="text-zinc-200 line-clamp-2">{qm.stem}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Sidebar: MCC Presentations / Clinical Approaches Index */}
        <aside className="lg:col-span-4 space-y-3">
          <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5" />
                <span>Clerkship MCC Approaches</span>
              </h3>
              <span className="text-[10px] font-mono text-zinc-500">{approaches.length} topics</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Auto-built from your tagged lecture notebooks for rapid lookup during Clerkship rotations.
            </p>
            {approaches.length === 0 ? (
              <div className="py-6 text-center text-xs text-zinc-500">
                Generate or tag lecture notebooks with MCC Approaches (e.g. &ldquo;Approach to Fever&rdquo;) to populate this index.
              </div>
            ) : (
              <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                {approaches.map((grp) => (
                  <div key={grp.approach} className="p-2.5 rounded-xl bg-[#0C0D14] border border-zinc-800 space-y-1">
                    <button
                      onClick={() => {
                        setQuery(grp.approach);
                        void runSearch(grp.approach);
                      }}
                      className="w-full flex items-center justify-between text-xs font-semibold text-white hover:text-cyan-300 cursor-pointer"
                    >
                      <span>{grp.approach}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300">
                        {grp.count}
                      </span>
                    </button>
                    <div className="space-y-0.5">
                      {grp.items.slice(0, 3).map((it) => (
                        <div key={it.notebookId} className="text-[11px] text-zinc-400 truncate">
                          • {it.title}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {zoomImg && (
        <div
          className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setZoomImg(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={zoomImg} alt="Slide preview" className="max-w-4xl w-full rounded-xl border border-zinc-700" />
        </div>
      )}
    </div>
  );
}
