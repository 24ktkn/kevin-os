'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  ExternalLink,
  FilePlus2,
  FolderSync,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Tag,
  Video,
  X,
  Zap,
} from 'lucide-react';
import {
  NotebookStructuredJson,
  SchoolMaterial,
  SchoolNotebook,
  SchoolSession,
} from '@/types/school';

interface NotebooksTabProps {
  initialSearch?: string;
  initialSessionId?: string;
  onJumpToSessionAnkiAudit?: (session: SchoolSession) => void;
}

function formatSimpleMarkdownHtml(md: string): string {
  return md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/^- (.+)$/gm, '<li>$1</li>')
    .replace(/\n/g, '<br/>');
}

function renderBoldText(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={idx} className="text-white font-semibold">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export default function NotebooksTab({
  initialSearch = '',
  initialSessionId = '',
  onJumpToSessionAnkiAudit,
}: NotebooksTabProps) {
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [selectedSession, setSelectedSession] = useState<SchoolSession | null>(null);

  const [notebook, setNotebook] = useState<SchoolNotebook | null>(null);
  const [materials, setMaterials] = useState<SchoolMaterial[]>([]);
  const [loadingNotebook, setLoadingNotebook] = useState(false);

  // Editable personal notes state
  const [userNotes, setUserNotes] = useState('');
  const [slideAnnotations, setSlideAnnotations] = useState<Record<string, string>>({});
  const [mccTagsInput, setMccTagsInput] = useState('');
  const [isCompleted, setIsCompleted] = useState(false);

  // Action states
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncingElentra, setSyncingElentra] = useState(false);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latestMarkdown, setLatestMarkdown] = useState('');

  // Quick Add Session / Paste Slides + Transcript Modal
  const [ingestModalOpen, setIngestModalOpen] = useState(false);
  const [ingestTitle, setIngestTitle] = useState('');
  const [ingestCategory, setIngestCategory] = useState('lecture');
  const [ingestSlideText, setIngestSlideText] = useState('');
  const [ingestSrtText, setIngestSrtText] = useState('');
  const [ingestPanoptoUrl, setIngestPanoptoUrl] = useState('');
  const [ingesting, setIngesting] = useState(false);

  // Zoomed slide lightbox
  const [zoomedSlide, setZoomedSlide] = useState<{ url: string; caption: string } | null>(null);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetch('/api/school/sessions?limit=200');
      const data = await res.json();
      if (data.success && Array.isArray(data.sessions)) {
        setSessions(data.sessions);
      }
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const loadSessionDetail = useCallback(async (sess: SchoolSession) => {
    setSelectedSession(sess);
    setLoadingNotebook(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/school/notebooks?sessionId=${encodeURIComponent(sess.id)}`);
      const data = await res.json();
      if (data.success) {
        const nb = (data.notebook as SchoolNotebook | null) || null;
        setNotebook(nb);
        setMaterials(Array.isArray(data.materials) ? data.materials : []);
        setUserNotes(nb?.user_notes_markdown || '');
        setSlideAnnotations((nb?.slide_annotations as Record<string, string>) || {});
        setIsCompleted(Boolean(nb?.is_completed || sess.status_flags?.completed));
        setMccTagsInput((nb?.mcc_approaches || sess.mcc_presentations || []).join(', '));
      }
    } finally {
      setLoadingNotebook(false);
    }
  }, []);

  useEffect(() => {
    if (!initialSessionId || sessions.length === 0) return;
    const match = sessions.find((s) => s.id === initialSessionId);
    if (match && selectedSession?.id !== match.id) {
      void loadSessionDetail(match);
    }
  }, [initialSessionId, sessions, selectedSession?.id, loadSessionDetail]);

  const handleSyncElentraSessions = async () => {
    setSyncingElentra(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/school/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_from_elentra' }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Could not sync Elentra sessions.');
      } else {
        setStatusMsg(data.message || 'Synced Elentra sessions!');
        await loadSessions();
      }
    } finally {
      setSyncingElentra(false);
    }
  };

  const handleScanOneDrive = async () => {
    if (!window.kevinDesktop?.scanLocalFolder) return;
    setScanningFolder(true);
    setErrorMsg(null);
    try {
      const res = await window.kevinDesktop.scanLocalFolder({
        subpath: 'First Year/Foundations of Medicine/Lecture Slides',
        maxFiles: 12,
      });
      setStatusMsg(
        `Scanned OneDrive: ${res.processed} ingested, ${res.skipped} skipped${res.errors?.length ? ` (${res.errors.length} warnings)` : ''}.`
      );
      await loadSessions();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Folder scan failed.');
    } finally {
      setScanningFolder(false);
    }
  };

  const handleGenerateNotebook = async () => {
    if (!selectedSession) return;
    setGenerating(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/school/notebooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          session_id: selectedSession.id,
          block_id: selectedSession.block_id,
          title: selectedSession.title,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.error || 'Failed to pre-write lecture notes.');
        return;
      }
      setNotebook(data.notebook);
      setLatestMarkdown(data.markdown || '');
      setMccTagsInput((data.notebook?.mcc_approaches || []).join(', '));
      setStatusMsg(`Pre-written with ${data.modelUsed} and indexed to Clerkship Vault!`);

      // Auto-mirror to OneDrive Notes/*.md when running inside Desktop App
      if (data.markdown && window.kevinDesktop?.mirrorMarkdownNote) {
        const safeName = selectedSession.title.replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 80);
        await window.kevinDesktop.mirrorMarkdownNote({
          relativePath: `Lectures/${safeName}.md`,
          content: data.markdown,
        });
      }
      await loadSessions();
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveNotes = async (overrideCompleted?: boolean) => {
    if (!selectedSession) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const completedFlag = typeof overrideCompleted === 'boolean' ? overrideCompleted : isCompleted;
      const mccList = mccTagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await fetch('/api/school/notebooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          session_id: selectedSession.id,
          block_id: selectedSession.block_id,
          title: selectedSession.title,
          user_notes_markdown: userNotes,
          slide_annotations: slideAnnotations,
          is_completed: completedFlag,
          mcc_approaches: mccList,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Failed to save annotations.');
        return;
      }
      setNotebook(data.notebook);
      setIsCompleted(completedFlag);
      setLatestMarkdown(data.markdown || '');

      let mirrorSuffix = '';
      if (data.markdown && window.kevinDesktop?.mirrorMarkdownNote) {
        const safeName = selectedSession.title.replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 80);
        const mRes = await window.kevinDesktop.mirrorMarkdownNote({
          relativePath: `Lectures/${safeName}.md`,
          content: data.markdown,
        });
        if (mRes.ok) mirrorSuffix = ' · Mirrored to OneDrive Notes/*.md';
      }
      setStatusMsg(`Saved personal notes & updated Clerkship Vault${mirrorSuffix}!`);
      await loadSessions();
    } finally {
      setSaving(false);
    }
  };

  const handleCopyForOneNote = async () => {
    const md = latestMarkdown || userNotes || JSON.stringify(notebook?.ai_generated_json || {}, null, 2);
    const html = formatSimpleMarkdownHtml(md);
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([md], { type: 'text/plain' }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(md);
      }
      setStatusMsg('Copied formatted notes to clipboard — paste straight into OneNote!');
    } catch {
      await navigator.clipboard.writeText(md);
      setStatusMsg('Copied Markdown notes to clipboard.');
    }
  };

  const handleDownloadMarkdown = () => {
    const md = latestMarkdown || userNotes || '';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(selectedSession?.title || 'lecture-notes').replace(/[^a-zA-Z0-9._ -]/g, '')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleQuickIngestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ingestTitle.trim() && !selectedSession) return;
    setIngesting(true);
    setErrorMsg(null);
    try {
      const targetTitle = ingestTitle.trim() || selectedSession?.title || 'Untitled Lecture';
      if (ingestSlideText.trim()) {
        await fetch('/api/school/materials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: selectedSession?.id || null,
            session_title: targetTitle,
            file_name: `${targetTitle} - Slides.txt`,
            file_type: 'slides_pdf',
            category: ingestCategory,
            extracted_text: ingestSlideText.trim(),
            panopto_url: ingestPanoptoUrl.trim() || undefined,
            indexToVault: true,
          }),
        });
      }
      if (ingestSrtText.trim()) {
        await fetch('/api/school/materials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: selectedSession?.id || null,
            session_title: targetTitle,
            file_name: `${targetTitle} - Panopto.srt`,
            file_type: 'transcript_srt',
            category: ingestCategory,
            raw_srt: ingestSrtText.trim(),
            panopto_url: ingestPanoptoUrl.trim() || undefined,
            indexToVault: true,
          }),
        });
      }
      setIngestModalOpen(false);
      setIngestSlideText('');
      setIngestSrtText('');
      setStatusMsg(`Ingested materials for "${targetTitle}" into Kevin-OS & Clerkship Vault!`);
      await loadSessions();
      if (selectedSession) await loadSessionDetail(selectedSession);
    } finally {
      setIngesting(false);
    }
  };

  const filteredSessions = sessions.filter((s) => {
    if (categoryFilter !== 'all' && s.category !== categoryFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return `${s.title} ${s.session_code} ${s.category} ${(s.mcc_presentations || []).join(' ')}`
        .toLowerCase()
        .includes(q);
    }
    return true;
  });

  const aiJson = (notebook?.ai_generated_json || {}) as NotebookStructuredJson;
  const hasAiContent = Boolean(aiJson.big_picture || (aiJson.blocks && aiJson.blocks.length > 0));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* LEFT RAIL: Schulich Session Browser */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="rounded-2xl border border-zinc-800/90 bg-[#121218] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-cyan-400" />
              <span>Sessions &amp; Modules</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => {
                  setIngestTitle(selectedSession?.title || '');
                  setIngestModalOpen(true);
                }}
                title="Add / Paste Slides or Panopto Transcript"
                className="p-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 cursor-pointer"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleSyncElentraSessions}
                disabled={syncingElentra}
                title="Sync Sessions from Elentra Feed"
                className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 border border-zinc-800 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${syncingElentra ? 'animate-spin text-cyan-400' : ''}`} />
                <span>Elentra</span>
              </button>
              {typeof window !== 'undefined' && window.kevinDesktop?.isDesktop && (
                <button
                  onClick={handleScanOneDrive}
                  disabled={scanningFolder}
                  title="Scan OneDrive Schulich Folder"
                  className="p-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 cursor-pointer"
                >
                  <FolderSync className={`h-3.5 w-3.5 ${scanningFolder ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter lectures, ISGL, DSSG, MCC..."
              className="w-full bg-[#0A0B10] border border-zinc-800 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {['all', 'lecture', 'module', 'isgl', 'dssg', 'anatomy', 'clinical_skills'].map((cat) => (
              <button
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                className={`px-2 py-1 rounded-lg text-[10px] font-medium uppercase tracking-wide transition cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/35'
                    : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                }`}
              >
                {cat.replace('_', ' ')}
              </button>
            ))}
          </div>

          <div className="space-y-1.5 max-h-[64vh] overflow-y-auto pr-1">
            {loadingSessions ? (
              <div className="py-10 text-center text-xs text-zinc-500">Loading sessions...</div>
            ) : filteredSessions.length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500 space-y-2">
                <p>No sessions indexed yet.</p>
                <button
                  onClick={handleSyncElentraSessions}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-xs font-medium cursor-pointer"
                >
                  Sync from Schulich Elentra Feed
                </button>
              </div>
            ) : (
              filteredSessions.map((sess) => {
                const active = selectedSession?.id === sess.id;
                const flags = sess.status_flags || {};
                return (
                  <button
                    key={sess.id}
                    onClick={() => void loadSessionDetail(sess)}
                    className={`w-full text-left p-3 rounded-xl border transition cursor-pointer space-y-1 ${
                      active
                        ? 'bg-cyan-500/10 border-cyan-500/45 shadow-sm'
                        : 'bg-[#0D0E15] border-zinc-800/80 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono uppercase px-1.5 py-0.2 rounded bg-zinc-900 text-cyan-300 border border-zinc-800">
                        {sess.week_number ? `W${sess.week_number} · ` : ''}
                        {sess.category}
                      </span>
                      <div className="flex items-center gap-1">
                        {flags.notes_ready && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300">Notes</span>
                        )}
                        {flags.captions_ready && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded bg-purple-500/20 text-purple-300">SRT</span>
                        )}
                        {flags.completed && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                      </div>
                    </div>
                    <div className="text-xs font-medium text-white line-clamp-2 leading-snug">
                      {sess.title}
                    </div>
                    {sess.session_date && (
                      <div className="text-[10px] text-zinc-500 font-mono">{sess.session_date}</div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* RIGHT WORKSPACE: Slide-Synced Editable Notebook */}
      <section className="lg:col-span-8 space-y-4">
        {statusMsg && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between">
            <span>✅ {statusMsg}</span>
            <button onClick={() => setStatusMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between">
            <span>⚠️ {errorMsg}</span>
            <button onClick={() => setErrorMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!selectedSession ? (
          <div className="rounded-2xl border border-dashed border-zinc-800 bg-[#121218]/60 p-12 text-center space-y-3">
            <BookOpen className="h-10 w-10 text-cyan-400/70 mx-auto" />
            <h3 className="text-sm font-semibold text-white">Select a Schulich Session to Open Its Editable Notebook</h3>
            <p className="text-xs text-zinc-400 max-w-lg mx-auto leading-relaxed">
              Gemini pre-writes comprehensive, slide-aligned lecture notes (Objectives, Terms Primer, Big Picture, Panopto exam signals, Comparison Tables, and Gap Checks) so you can annotate live while watching modules — autosaved to Supabase and mirrored to OneDrive <code className="text-cyan-300">Notes/*.md</code>.
            </p>
            <button
              onClick={() => setIngestModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Ingest Slides / Transcript</span>
            </button>
          </div>
        ) : loadingNotebook ? (
          <div className="py-20 text-center text-xs text-zinc-400">
            <RefreshCw className="h-6 w-6 text-cyan-400 animate-spin mx-auto mb-2" />
            Loading editable notebook &amp; slide assets...
          </div>
        ) : (
          <div className="space-y-4">
            {/* Notebook Header & Action Bar */}
            <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[10px]">
                    <span className="font-mono uppercase px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                      {selectedSession.category}
                    </span>
                    <span className="text-zinc-400">{materials.length} file(s) attached</span>
                    {notebook?.model_used && (
                      <span className="font-mono text-indigo-300">Model: {notebook.model_used}</span>
                    )}
                  </div>
                  <h2 className="text-base font-bold text-white leading-snug">{selectedSession.title}</h2>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => {
                      setIngestTitle(selectedSession.title);
                      setIngestModalOpen(true);
                    }}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 cursor-pointer"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-cyan-400" />
                    <span>+ Material</span>
                  </button>

                  <button
                    onClick={handleGenerateNotebook}
                    disabled={generating}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 text-white text-xs font-semibold cursor-pointer"
                  >
                    {generating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    <span>{generating ? 'Pre-Writing...' : hasAiContent ? 'Regenerate Notes' : 'Pre-Write Notes'}</span>
                  </button>

                  <button
                    onClick={() => void handleSaveNotes()}
                    disabled={saving}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/35 text-xs font-semibold cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? 'Saving...' : 'Save Notes'}</span>
                  </button>

                  <button
                    onClick={handleCopyForOneNote}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 cursor-pointer"
                    title="Copy formatted rich HTML for OneNote"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">OneNote</span>
                  </button>

                  <button
                    onClick={handleDownloadMarkdown}
                    className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 cursor-pointer"
                    title="Download Markdown (.md)"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* MCC Approaches Tag Bar + Clerkship Completion Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 text-xs">
                <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                  <Tag className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  <input
                    type="text"
                    value={mccTagsInput}
                    onChange={(e) => setMccTagsInput(e.target.value)}
                    placeholder="Clerkship MCC Approaches (comma-separated, e.g. Approach to Fever, Lymphadenopathy)"
                    className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-white placeholder-zinc-500"
                  />
                </div>

                <div className="flex items-center gap-2">
                  {onJumpToSessionAnkiAudit && (
                    <button
                      onClick={() => onJumpToSessionAnkiAudit(selectedSession)}
                      className="px-2.5 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/35 text-purple-200 text-[11px] font-medium cursor-pointer"
                    >
                      Audit Anki Deck
                    </button>
                  )}
                  <button
                    onClick={() => void handleSaveNotes(!isCompleted)}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                      isCompleted
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-zinc-900 text-zinc-400 border-zinc-700 hover:text-white'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{isCompleted ? 'Completed · In Clerkship Vault' : 'Mark Completed'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Big Picture + ELI5 + Said Out Loud in Panopto */}
            {hasAiContent && (
              <div className="space-y-4">
                {aiJson.big_picture && (
                  <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-[#141425] to-[#11121A] p-4 space-y-2.5">
                    <div className="text-xs font-bold uppercase tracking-wider text-indigo-300">
                      Big Picture &amp; Plain-English Breakdown
                    </div>
                    <p className="text-xs text-zinc-200 leading-relaxed">{aiJson.big_picture}</p>
                    {aiJson.eli5 && aiJson.eli5.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        {aiJson.eli5.map(([concept, exp], i) => (
                          <div key={i} className="p-2.5 rounded-xl bg-[#0B0C14] border border-zinc-800 text-xs">
                            <span className="font-semibold text-cyan-300">{concept}:</span>{' '}
                            <span className="text-zinc-300">{exp}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Said Out Loud in Panopto */}
                {aiJson.said_in_lecture && aiJson.said_in_lecture.length > 0 && (
                  <div className="rounded-2xl border border-purple-500/35 bg-purple-950/15 p-4 space-y-2">
                    <div className="text-xs font-bold uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
                      <Video className="h-3.5 w-3.5" />
                      <span>Said Out Loud in Panopto (Exam Signals &amp; Clarifications)</span>
                    </div>
                    <div className="space-y-1.5">
                      {aiJson.said_in_lecture.map((sig, i) => (
                        <div
                          key={i}
                          className={`flex items-start justify-between gap-2 p-2.5 rounded-xl text-xs border ${
                            sig.isNotTested
                              ? 'bg-zinc-900/60 border-zinc-800 text-zinc-400'
                              : 'bg-[#121020] border-purple-500/25 text-zinc-200'
                          }`}
                        >
                          <div>
                            {sig.isNotTested && (
                              <span className="mr-1.5 text-[10px] font-bold uppercase px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400">
                                Not Tested
                              </span>
                            )}
                            {renderBoldText(sig.point)}
                          </div>
                          {sig.panoptoUrl ? (
                            <a
                              href={sig.panoptoUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 inline-flex items-center gap-1 font-mono text-[10px] px-2 py-0.5 rounded bg-purple-500/20 text-purple-200 hover:bg-purple-500/30"
                            >
                              <span>{sig.timeStr}</span>
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          ) : (
                            <span className="shrink-0 font-mono text-[10px] text-purple-300">{sig.timeStr}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Terms Primer + Don't Confuse */}
                {((aiJson.terms && aiJson.terms.length > 0) || (aiJson.dont_confuse && aiJson.dont_confuse.length > 0)) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {aiJson.terms && aiJson.terms.length > 0 && (
                      <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wider text-cyan-300">Terms Primer</div>
                        <ul className="space-y-1 text-xs text-zinc-300">
                          {aiJson.terms.map(([t, d], i) => (
                            <li key={i}>
                              <strong className="text-white">{t}:</strong> {d}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {aiJson.dont_confuse && aiJson.dont_confuse.length > 0 && (
                      <div className="rounded-2xl border border-amber-500/25 bg-amber-950/10 p-4 space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wider text-amber-300">
                          Don&apos;t Confuse
                        </div>
                        <ul className="space-y-1.5 text-xs text-zinc-300">
                          {aiJson.dont_confuse.map((dc, i) => (
                            <li key={i}>• {renderBoldText(dc)}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Slide-by-Slide Editable Blocks */}
                {(aiJson.blocks || []).map((blk, bIdx) => (
                  <div
                    key={blk.id || bIdx}
                    className={`rounded-2xl border bg-[#121218] p-4 space-y-3 ${
                      blk.isGapCheck ? 'border-amber-500/35' : blk.highYield ? 'border-cyan-500/30' : 'border-zinc-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                        {blk.highYield && <Zap className="h-3.5 w-3.5 text-amber-400" />}
                        <span>{blk.heading}</span>
                        {blk.isGapCheck && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            Gap Check
                          </span>
                        )}
                      </h3>
                    </div>

                    <div className="space-y-3">
                      {(blk.rows || []).map((row) => (
                        <div
                          key={row.id}
                          className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-xl bg-[#0C0D14] border border-zinc-800/80"
                        >
                          <div className={row.slideImageUrl ? 'md:col-span-8 space-y-2' : 'md:col-span-12 space-y-2'}>
                            <ul className="space-y-1.5 text-xs text-zinc-200 leading-relaxed">
                              {(row.bullets || []).map((b, i) => (
                                <li key={i} className="flex items-start gap-2">
                                  <span className="text-cyan-400 mt-0.5">•</span>
                                  <span>{renderBoldText(b)}</span>
                                </li>
                              ))}
                            </ul>

                            <textarea
                              rows={2}
                              value={slideAnnotations[row.id] || ''}
                              onChange={(e) =>
                                setSlideAnnotations((prev) => ({ ...prev, [row.id]: e.target.value }))
                              }
                              placeholder={`Add your own notes/pearls while watching${row.slideNumber ? ` (Slide ${row.slideNumber})` : ''}...`}
                              className="w-full bg-[#131521] border border-zinc-800 focus:border-cyan-500/50 rounded-lg px-2.5 py-1.5 text-xs text-cyan-100 placeholder-zinc-600 focus:outline-none"
                            />
                          </div>

                          {row.slideImageUrl && (
                            <div className="md:col-span-4 space-y-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setZoomedSlide({
                                    url: row.slideImageUrl!,
                                    caption: row.slideCaption || `Slide ${row.slideNumber}`,
                                  })
                                }
                                className="block w-full overflow-hidden rounded-lg border border-zinc-700 hover:border-cyan-400 transition cursor-pointer"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={row.slideImageUrl}
                                  alt={row.slideCaption || 'Lecture slide'}
                                  className="w-full h-auto object-cover"
                                />
                              </button>
                              <div className="text-[10px] text-zinc-500 font-mono flex items-center gap-1">
                                <ImageIcon className="h-3 w-3" />
                                <span>{row.slideCaption || `Slide ${row.slideNumber}`}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Inline Comparison Tables belonging after this block */}
                    {(aiJson.tables || [])
                      .filter((t) => t.afterBlockIndex === bIdx)
                      .map((tbl, tIdx) => (
                        <div key={tIdx} className="rounded-xl border border-indigo-500/30 overflow-hidden">
                          <div className="px-3 py-2 bg-indigo-500/15 text-xs font-semibold text-indigo-200">
                            {tbl.title}
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#0E101A] text-zinc-400 border-b border-zinc-800">
                                <tr>
                                  {(tbl.cols || []).map((c, ci) => (
                                    <th key={ci} className="px-3 py-2 font-semibold">
                                      {c}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-zinc-800/80">
                                {(tbl.rows || []).map((r, ri) => (
                                  <tr
                                    key={ri}
                                    className={
                                      tbl.highlightRows?.includes(ri)
                                        ? 'bg-cyan-500/10 text-white'
                                        : 'bg-[#0B0C12] text-zinc-300'
                                    }
                                  >
                                    {r.map((cell, ci) => (
                                      <td key={ci} className="px-3 py-2 align-top">
                                        {renderBoldText(String(cell || ''))}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {tbl.note && (
                            <div className="px-3 py-1.5 bg-[#0D0E15] text-[11px] text-zinc-400 border-t border-zinc-800">
                              💡 {tbl.note}
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            )}

            {/* Freeform Personal Notes Scratchpad (Always Editable) */}
            <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                  My Personal Lecture Notes &amp; Clinical Pearls (Markdown)
                </h3>
                <button
                  onClick={() => void handleSaveNotes()}
                  disabled={saving}
                  className="text-xs text-cyan-300 hover:text-cyan-200 font-medium cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save & Index'}
                </button>
              </div>
              <textarea
                rows={7}
                value={userNotes}
                onChange={(e) => setUserNotes(e.target.value)}
                placeholder="Type additional takeaways, mnemonics, clinical pearls, or questions while watching the Panopto module..."
                className="w-full bg-[#0A0B10] border border-zinc-800 focus:border-cyan-500 rounded-xl p-3 text-xs text-white font-mono leading-relaxed focus:outline-none"
              />
            </div>
          </div>
        )}
      </section>

      {/* Quick Ingest Modal */}
      {ingestModalOpen && (
        <div
          className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIngestModalOpen(false);
          }}
        >
          <form
            onSubmit={handleQuickIngestSubmit}
            className="w-full max-w-2xl rounded-2xl bg-[#11121A] border border-zinc-700 p-5 space-y-4 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Add Lecture Slides / Panopto Captions</h3>
              <button type="button" onClick={() => setIngestModalOpen(false)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-zinc-400 block mb-1">Session Title</label>
                <input
                  type="text"
                  required
                  value={ingestTitle}
                  onChange={(e) => setIngestTitle(e.target.value)}
                  placeholder="e.g. Approach to Fever & Sepsis"
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Category</label>
                <select
                  value={ingestCategory}
                  onChange={(e) => setIngestCategory(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="lecture">Lecture</option>
                  <option value="module">Online Module</option>
                  <option value="isgl">ISGL</option>
                  <option value="dssg">DSSG / Case of the Week</option>
                  <option value="anatomy">Anatomy</option>
                  <option value="clinical_skills">Clinical Skills</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-zinc-400 block mb-1">Panopto Recording URL (Optional, for clickable timestamps)</label>
              <input
                type="url"
                value={ingestPanoptoUrl}
                onChange={(e) => setIngestPanoptoUrl(e.target.value)}
                placeholder="https://uwo.ca.panopto.com/Panopto/Pages/Viewer.aspx?id=..."
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-zinc-400 block mb-1">Slide Text / Handout Outline</label>
              <textarea
                rows={5}
                value={ingestSlideText}
                onChange={(e) => setIngestSlideText(e.target.value)}
                placeholder="Paste slide text (or drop PDFs directly into your synced OneDrive folder when using Kevin-OS Desktop)..."
                className="w-full bg-zinc-900 border border-zinc-700 rounded-xl p-2.5 text-white"
              />
            </div>
            <div>
              <label className="text-zinc-400 block mb-1">Panopto SRT Captions (Optional)</label>
              <textarea
                rows={3}
                value={ingestSrtText}
                onChange={(e) => setIngestSrtText(e.target.value)}
                placeholder="Paste raw .srt captions..."
                className="w-full bg-zinc-900 border border-zinc-700 rounded-xl p-2.5 text-white font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIngestModalOpen(false)}
                className="px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={ingesting}
                className="px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 text-white font-semibold cursor-pointer"
              >
                {ingesting ? 'Indexing...' : 'Save & Index'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Zoomed Slide Lightbox */}
      {zoomedSlide && (
        <div
          className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setZoomedSlide(null)}
        >
          <div className="max-w-4xl w-full space-y-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={zoomedSlide.url} alt={zoomedSlide.caption} className="w-full rounded-xl border border-zinc-700 shadow-2xl" />
            <div className="text-center text-xs text-zinc-300">{zoomedSlide.caption}</div>
          </div>
        </div>
      )}
    </div>
  );
}
