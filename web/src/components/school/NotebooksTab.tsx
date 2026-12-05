'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderSync,
  Image as ImageIcon,
  Layers,
  Link2,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  CurriculumSessionCategory,
  SchoolBlock,
  SchoolMaterial,
  SchoolNotebook,
  SchoolSession,
} from '@/types/school';

interface NotebooksTabProps {
  initialSearch?: string;
  initialSessionId?: string;
  onJumpToSessionAnkiAudit?: (session: SchoolSession) => void;
}

type SemesterView = 'winter-2027' | 'fall-2026' | 'all';

const CATEGORY_BADGES: Record<string, { label: string; cls: string }> = {
  module: { label: 'Module', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
  lecture: { label: 'Lecture', cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' },
  dssg: { label: 'DSSG / CoW', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  isgl: { label: 'ISGL', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30' },
  anatomy: { label: 'Anatomy', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  clinical_skills: { label: 'Clinical Skills', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  practice: { label: 'Exam / Quiz', cls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30' },
  assignment: { label: 'Assignment', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30' },
  reading: { label: 'Reading', cls: 'bg-teal-500/15 text-teal-300 border-teal-500/30' },
  class: { label: 'Class', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' },
};

const BLOCK_PILL_COLORS: Record<string, string> = {
  Cardio: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  Resp: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  GI: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  GU: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  Review: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
  FoM: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  Heme: 'bg-red-500/15 text-red-300 border-red-500/35',
  'I&I': 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
};

function formatDateShort(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
    return d.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function getMaterialOpenUrl(mat: SchoolMaterial): string | null {
  if (mat.gdrive_file_id) {
    if (/^https?:\/\//i.test(mat.gdrive_file_id)) return mat.gdrive_file_id;
    return `https://drive.google.com/file/d/${mat.gdrive_file_id}/view`;
  }
  if (mat.local_path && /^https?:\/\//i.test(mat.local_path)) {
    return mat.local_path;
  }
  return null;
}

export default function NotebooksTab({
  initialSearch = '',
  initialSessionId = '',
  onJumpToSessionAnkiAudit,
}: NotebooksTabProps) {
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [blocks, setBlocks] = useState<SchoolBlock[]>([]);
  const [semesterCounts, setSemesterCounts] = useState<{
    'winter-2027': number;
    'fall-2026': number;
    other: number;
    all: number;
  }>({ 'winter-2027': 0, 'fall-2026': 0, other: 0, all: 0 });
  const [loadingSessions, setLoadingSessions] = useState(true);

  // Clean-slate default: Winter 2027 first, with 1-click toggle to Fall 2026 Archive!
  const [semesterView, setSemesterView] = useState<SemesterView>('winter-2027');
  const [blockFilter, setBlockFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [collapsedWeeks, setCollapsedWeeks] = useState<Record<string, boolean>>({});

  const [selectedSession, setSelectedSession] = useState<SchoolSession | null>(null);
  const [materials, setMaterials] = useState<SchoolMaterial[]>([]);
  const [legacyNotebook, setLegacyNotebook] = useState<SchoolNotebook | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Upload & Drive linking states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [driveLinkOpen, setDriveLinkOpen] = useState(false);
  const [driveLinkTitle, setDriveLinkTitle] = useState('');
  const [driveLinkUrl, setDriveLinkUrl] = useState('');
  const [savingDriveLink, setSavingDriveLink] = useState(false);
  const [deletingMatId, setDeletingMatId] = useState<string | null>(null);

  // Preview states
  const [previewMaterialId, setPreviewMaterialId] = useState<string | null>(null);
  const [showLegacyNotes, setShowLegacyNotes] = useState(false);
  const [zoomedSlide, setZoomedSlide] = useState<{ url: string; caption: string } | null>(null);

  // Sync & Add Session states
  const [syncingElentra, setSyncingElentra] = useState(false);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<CurriculumSessionCategory>('lecture');
  const [newDate, setNewDate] = useState('2027-01-04');
  const [newPanoptoUrl, setNewPanoptoUrl] = useState('');
  const [creatingSession, setCreatingSession] = useState(false);

  // Inline URL edit for Elentra/Panopto on selected card
  const [editingUrls, setEditingUrls] = useState(false);
  const [editElentraUrl, setEditElentraUrl] = useState('');
  const [editPanoptoUrl, setEditPanoptoUrl] = useState('');

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetch('/api/school/sessions?semester=all');
      const data = await res.json();
      if (data.success) {
        const list = Array.isArray(data.sessions) ? (data.sessions as SchoolSession[]) : [];
        setSessions(list);
        if (Array.isArray(data.blocks)) setBlocks(data.blocks as SchoolBlock[]);
        if (data.semesterCounts) setSemesterCounts(data.semesterCounts);
      }
    } catch {
      setErrorMsg('Failed to load school sessions.');
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const loadSessionDetail = useCallback(async (sess: SchoolSession) => {
    setSelectedSession(sess);
    setLoadingDetail(true);
    setStatusMsg(null);
    setErrorMsg(null);
    setPreviewMaterialId(null);
    setShowLegacyNotes(false);
    setEditingUrls(false);
    setEditElentraUrl(sess.elentra_url || '');
    setEditPanoptoUrl(sess.panopto_url || '');
    try {
      const res = await fetch(`/api/school/notebooks?sessionId=${encodeURIComponent(sess.id)}`);
      const data = await res.json();
      if (data.success) {
        setMaterials(Array.isArray(data.materials) ? (data.materials as SchoolMaterial[]) : []);
        setLegacyNotebook((data.notebook as SchoolNotebook | null) || null);
      }
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!initialSessionId || sessions.length === 0) return;
    const match = sessions.find((s) => s.id === initialSessionId);
    if (match) {
      if (match.semester_key === 'fall-2026') setSemesterView('fall-2026');
      else if (match.semester_key === 'winter-2027') setSemesterView('winter-2027');
      if (selectedSession?.id !== match.id) {
        void loadSessionDetail(match);
      }
    }
  }, [initialSessionId, sessions, selectedSession?.id, loadSessionDetail]);

  // Reset block filter when switching semesters
  useEffect(() => {
    setBlockFilter('all');
  }, [semesterView]);

  const handleSyncElentraSessions = async () => {
    setSyncingElentra(true);
    setErrorMsg(null);
    setStatusMsg(null);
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
        setStatusMsg(data.message || `Synced ${data.syncedCount} sessions!`);
        await loadSessions();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Elentra sync failed.');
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
        subpath: semesterView === 'winter-2027' ? 'First Year/Principles of Medicine' : 'First Year/Foundations of Medicine',
        maxFiles: 25,
      });
      setStatusMsg(
        `Scanned OneDrive: ${res.processed} ingested, ${res.skipped} skipped${res.errors?.length ? ` (${res.errors.length} warnings)` : ''}.`
      );
      await loadSessions();
      if (selectedSession) await loadSessionDetail(selectedSession);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Folder scan failed.');
    } finally {
      setScanningFolder(false);
    }
  };

  /**
   * Direct per-session upload of PDF, PPTX, DOCX, SRT, VTT, TXT.
   * Uses multipart FormData for files <= 3.5 MB and Supabase Signed Upload URLs
   * for large files (> 3.5 MB) so 10-40 MB slide decks never hit Vercel's 4.5 MB limit!
   */
  const handleUploadFilesToSession = async (fileList: FileList | File[]) => {
    if (!selectedSession) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setErrorMsg(null);
    setStatusMsg(null);
    setUploadingFiles(files.map((f) => f.name));

    const successes: string[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const useSignedFlow = file.size > 3.5 * 1024 * 1024;
        let data: { success?: boolean; error?: string; message?: string } = {};

        if (useSignedFlow) {
          // 1. Request signed Supabase Storage upload URL
          const signRes = await fetch(
            `/api/school/materials/upload?action=signed_url&sessionId=${encodeURIComponent(selectedSession.id)}&fileName=${encodeURIComponent(file.name)}`
          );
          const signData = await signRes.json();
          if (!signData.success || !signData.signedUrl) {
            throw new Error(signData.error || 'Could not initialize large-file upload.');
          }

          // 2. PUT file binary directly to Supabase Storage
          const putRes = await fetch(signData.signedUrl, {
            method: 'PUT',
            headers: {
              'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
          });
          if (!putRes.ok) {
            throw new Error(`Storage upload failed (HTTP ${putRes.status})`);
          }

          // 3. Finalize parse & Vault indexing on server
          const finRes = await fetch('/api/school/materials/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              storagePath: signData.storagePath,
              publicUrl: signData.publicUrl,
              fileName: file.name,
              sessionId: selectedSession.id,
              blockId: selectedSession.block_id || null,
              category: selectedSession.category,
              panoptoUrl: selectedSession.panopto_url || '',
            }),
          });
          data = await finRes.json();
        } else {
          const fd = new FormData();
          fd.append('file', file);
          fd.append('sessionId', selectedSession.id);
          if (selectedSession.block_id) fd.append('blockId', selectedSession.block_id);
          fd.append('category', selectedSession.category);
          if (selectedSession.panopto_url) fd.append('panoptoUrl', selectedSession.panopto_url);

          const res = await fetch('/api/school/materials/upload', {
            method: 'POST',
            body: fd,
          });
          data = await res.json();
        }

        if (!data.success) {
          errors.push(`${file.name}: ${data.error || 'Upload failed'}`);
        } else {
          successes.push(data.message || file.name);
        }
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Upload error'}`);
      }
    }

    setUploadingFiles([]);
    if (fileInputRef.current) fileInputRef.current.value = '';

    if (successes.length > 0) {
      setStatusMsg(successes.join(' · '));
      await Promise.all([loadSessionDetail(selectedSession), loadSessions()]);
    }
    if (errors.length > 0) {
      setErrorMsg(errors.join(' | '));
    }
  };

  const handleAttachDriveLink = async () => {
    if (!selectedSession || !driveLinkUrl.trim()) return;
    setSavingDriveLink(true);
    setErrorMsg(null);
    try {
      const url = driveLinkUrl.trim();
      const label = driveLinkTitle.trim() || `${selectedSession.title} (Google Drive)`;
      const res = await fetch('/api/school/materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: selectedSession.id,
          block_id: selectedSession.block_id || null,
          file_name: label,
          original_file_name: label,
          file_type: selectedSession.category === 'dssg' ? 'dssg_guide' : 'slides_pdf',
          category: selectedSession.category,
          gdrive_file_id: url,
          indexToVault: false,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Could not attach Drive link.');
      } else {
        setDriveLinkTitle('');
        setDriveLinkUrl('');
        setDriveLinkOpen(false);
        setStatusMsg(`Linked "${label}" to this session card!`);
        await Promise.all([loadSessionDetail(selectedSession), loadSessions()]);
      }
    } finally {
      setSavingDriveLink(false);
    }
  };

  const handleDeleteMaterial = async (matId: string) => {
    if (!selectedSession) return;
    setDeletingMatId(matId);
    try {
      const res = await fetch(`/api/school/materials?id=${encodeURIComponent(matId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        setMaterials((prev) => prev.filter((m) => m.id !== matId));
        setStatusMsg('Removed attachment.');
        await loadSessions();
      } else {
        setErrorMsg(data.error || 'Could not delete attachment.');
      }
    } finally {
      setDeletingMatId(null);
    }
  };

  const handleToggleCompleted = async () => {
    if (!selectedSession) return;
    const nextVal = !Boolean(selectedSession.status_flags?.completed);
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: selectedSession.id,
        status_flags: { completed: nextVal },
      }),
    });
    const data = await res.json();
    if (data.success) {
      const updated = {
        ...selectedSession,
        status_flags: { ...selectedSession.status_flags, completed: nextVal },
      };
      setSelectedSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    }
  };

  const handleSaveSessionUrls = async () => {
    if (!selectedSession) return;
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: selectedSession.id,
        elentra_url: editElentraUrl.trim(),
        panopto_url: editPanoptoUrl.trim(),
      }),
    });
    const data = await res.json();
    if (data.success) {
      const updated = {
        ...selectedSession,
        elentra_url: editElentraUrl.trim(),
        panopto_url: editPanoptoUrl.trim(),
      };
      setSelectedSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setEditingUrls(false);
      setStatusMsg('Saved session links.');
    }
  };

  const handleCreateManualSession = async () => {
    if (!newTitle.trim()) return;
    setCreatingSession(true);
    try {
      const res = await fetch('/api/school/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert',
          session: {
            title: newTitle.trim(),
            category: newCategory,
            session_date: newDate,
            panopto_url: newPanoptoUrl.trim(),
          },
        }),
      });
      const data = await res.json();
      if (data.success && data.session) {
        setAddModalOpen(false);
        setNewTitle('');
        setNewPanoptoUrl('');
        await loadSessions();
        await loadSessionDetail(data.session);
      } else {
        setErrorMsg(data.error || 'Could not create session.');
      }
    } finally {
      setCreatingSession(false);
    }
  };

  // Sessions scoped to active semester view
  const semesterSessions = useMemo(() => {
    if (semesterView === 'all') return sessions;
    return sessions.filter((s) => s.semester_key === semesterView);
  }, [sessions, semesterView]);

  // Dynamic block filter pills for current semester
  const blockPills = useMemo(() => {
    const counts = new Map<string, { code: string; name: string; count: number; order: number }>();
    const orderMap: Record<string, number> = {
      Cardio: 1,
      Resp: 2,
      GI: 3,
      GU: 4,
      Review: 5,
      FoM: 10,
      Heme: 11,
      'I&I': 12,
    };
    for (const s of semesterSessions) {
      const code = s.block_short_code || 'Other';
      const name = s.block_name || code;
      const prev = counts.get(code) || { code, name, count: 0, order: orderMap[code] ?? 99 };
      prev.count += 1;
      counts.set(code, prev);
    }
    return Array.from(counts.values()).sort((a, b) => a.order - b.order);
  }, [semesterSessions]);

  // Apply block, category, and keyword search filters
  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return semesterSessions.filter((s) => {
      if (blockFilter !== 'all' && (s.block_short_code || 'Other') !== blockFilter) return false;
      if (categoryFilter !== 'all' && s.category !== categoryFilter) return false;
      if (q) {
        const hay = `${s.title} ${s.session_code} ${s.block_name || ''} ${s.block_short_code || ''} week ${s.week_number || ''} ${s.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [semesterSessions, blockFilter, categoryFilter, searchQuery]);

  // Group filtered sessions cleanly by Semester + Week # (sorted chronologically!)
  const weekGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        semesterLabel: string;
        weekNumber: number;
        weekRange: string;
        weekMonday: string;
        blockCodes: string[];
        items: SchoolSession[];
      }
    >();

    for (const s of filteredSessions) {
      const wk = s.week_number || 1;
      const sem = s.academic_year || (s.semester_key === 'fall-2026' ? 'Fall 2026' : 'Winter 2027');
      const key = `${sem}|W${String(wk).padStart(2, '0')}|${s.week_monday || ''}`;
      let grp = map.get(key);
      if (!grp) {
        grp = {
          key,
          semesterLabel: sem,
          weekNumber: wk,
          weekRange: s.week_range_label || '',
          weekMonday: s.week_monday || s.session_date || '',
          blockCodes: [],
          items: [],
        };
        map.set(key, grp);
      }
      const code = s.block_short_code || '';
      if (code && !grp.blockCodes.includes(code)) grp.blockCodes.push(code);
      grp.items.push(s);
    }

    return Array.from(map.values()).sort((a, b) => a.weekMonday.localeCompare(b.weekMonday));
  }, [filteredSessions]);

  const previewMaterial = useMemo(
    () => materials.find((m) => m.id === previewMaterialId) || null,
    [materials, previewMaterialId]
  );

  // Check if Winter 2027 hasn't been synced yet (only Fall 2026 up to Oct 22 exists in DB)
  const needsResyncBanner = !loadingSessions && semesterCounts['winter-2027'] === 0 && sessions.length > 0;

  return (
    <div className="space-y-4">
      {/* Top Semester Switcher & Sync Bar */}
      <div className="bg-[#121218] border border-zinc-800/80 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Semester Toggle (Winter 2027 Clean Slate Default | Fall 2026 Archive) */}
          <div className="flex items-center gap-1.5 bg-[#0A0A0D] p-1 rounded-xl border border-zinc-800">
            {(
              [
                { key: 'winter-2027', label: 'Winter 2027 (Clean Slate)', count: semesterCounts['winter-2027'] },
                { key: 'fall-2026', label: 'Fall 2026 Archive', count: semesterCounts['fall-2026'] },
                { key: 'all', label: 'All Year', count: semesterCounts.all },
              ] as const
            ).map((tab) => {
              const active = semesterView === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setSemesterView(tab.key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-cyan-500/25 to-indigo-500/25 text-white border border-cyan-500/40'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                      active ? 'bg-cyan-500/20 text-cyan-200' : 'bg-zinc-900 text-zinc-500'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleSyncElentraSessions}
              disabled={syncingElentra}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/15 text-cyan-200 border border-cyan-500/35 hover:bg-cyan-500/25 transition disabled:opacity-50 cursor-pointer"
              title="Pulls all Fall 2026 + Winter 2027 Elentra sessions and labels every Block & Week automatically"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingElentra ? 'animate-spin' : ''}`} />
              <span>{syncingElentra ? 'Syncing Elentra...' : 'Sync Full Elentra Calendar'}</span>
            </button>

            {typeof window !== 'undefined' && window.kevinDesktop?.isDesktop && (
              <button
                onClick={handleScanOneDrive}
                disabled={scanningFolder}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 hover:bg-indigo-500/25 transition disabled:opacity-50 cursor-pointer"
              >
                <FolderSync className={`h-3.5 w-3.5 ${scanningFolder ? 'animate-spin' : ''}`} />
                <span>{scanningFolder ? 'Scanning...' : 'Scan OneDrive'}</span>
              </button>
            )}

            <button
              onClick={() => setAddModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-200 border border-zinc-700 hover:border-zinc-500 transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Session</span>
            </button>
          </div>
        </div>

        {/* Block Filter Pills (Cardiology, Respirology, GI, GU / FoM, Heme, I&I) */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-500 mr-1 flex items-center gap-1">
            <Layers className="h-3 w-3" /> Block:
          </span>
          <button
            onClick={() => setBlockFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
              blockFilter === 'all'
                ? 'bg-white/10 text-white border-zinc-500'
                : 'bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-zinc-200'
            }`}
          >
            All Blocks ({semesterSessions.length})
          </button>
          {blockPills.map((bp) => {
            const active = blockFilter === bp.code;
            const colorCls = BLOCK_PILL_COLORS[bp.code] || 'bg-zinc-800 text-zinc-200 border-zinc-700';
            return (
              <button
                key={bp.code}
                onClick={() => setBlockFilter(bp.code)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                  active ? `${colorCls} ring-1 ring-white/25` : 'bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                }`}
              >
                {bp.name} <span className="opacity-70 font-mono text-[10px]">({bp.count})</span>
              </button>
            );
          })}
        </div>

        {/* Search & Category Row */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search lectures, modules, DSSG, ISGL, block, or week (e.g. 'Week 3', 'ECG', 'DSSG')..."
              className="w-full bg-[#0A0A0D] border border-zinc-800 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500/60"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500/60"
          >
            <option value="all">All Types</option>
            <option value="module">Online Modules</option>
            <option value="lecture">Lectures / Classes</option>
            <option value="dssg">DSSG / Case of the Week</option>
            <option value="isgl">ISGL</option>
            <option value="anatomy">Anatomy Labs</option>
            <option value="clinical_skills">Clinical Skills / TOSCE</option>
            <option value="practice">Exams / Progress Tests / Quizzes</option>
            <option value="assignment">Assignments</option>
          </select>
        </div>

        {needsResyncBanner && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-amber-200">
              Click <strong>Sync Full Elentra Calendar</strong> once to pull all 305 Winter 2027 sessions (Cardiology, Respirology, GI, GU) and re-tag all Fall 2026 sessions cleanly!
            </span>
            <button
              onClick={handleSyncElentraSessions}
              disabled={syncingElentra}
              className="px-3 py-1 rounded-lg bg-amber-500/20 text-amber-100 border border-amber-500/40 font-semibold hover:bg-amber-500/30 cursor-pointer"
            >
              Sync Now
            </button>
          </div>
        )}

        {statusMsg && (
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between">
            <span>{statusMsg}</span>
            <button onClick={() => setStatusMsg(null)} className="text-emerald-300 hover:text-white cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {errorMsg && (
          <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between">
            <span>{errorMsg}</span>
            <button onClick={() => setErrorMsg(null)} className="text-rose-300 hover:text-white cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Main Split Workspace: Week-Grouped Session Cards (Left) + File Upload & Details (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT: Week-grouped session cards */}
        <div className="lg:col-span-5 bg-[#121218] border border-zinc-800/80 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between text-xs text-zinc-400">
            <span>
              Showing <strong className="text-white">{filteredSessions.length}</strong> sessions across{' '}
              <strong className="text-white">{weekGroups.length}</strong> weeks
            </span>
            {weekGroups.length > 0 && (
              <button
                onClick={() => {
                  const anyCollapsed = Object.values(collapsedWeeks).some(Boolean);
                  if (anyCollapsed) {
                    setCollapsedWeeks({});
                  } else {
                    const next: Record<string, boolean> = {};
                    for (const g of weekGroups) next[g.key] = true;
                    setCollapsedWeeks(next);
                  }
                }}
                className="text-[11px] text-cyan-300 hover:text-cyan-200 cursor-pointer"
              >
                {Object.values(collapsedWeeks).some(Boolean) ? 'Expand all' : 'Collapse all'}
              </button>
            )}
          </div>

          <div className="max-h-[72vh] overflow-y-auto divide-y divide-zinc-800/60">
            {loadingSessions ? (
              <div className="p-8 text-center text-xs text-zinc-400">Loading Schulich sessions...</div>
            ) : weekGroups.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-xs text-zinc-400">
                  {sessions.length === 0
                    ? 'No sessions synced yet.'
                    : 'No sessions match the selected semester/block filter.'}
                </p>
                <button
                  onClick={handleSyncElentraSessions}
                  disabled={syncingElentra}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-500/35 hover:bg-cyan-500/30 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingElentra ? 'animate-spin' : ''}`} />
                  Sync Full Elentra Calendar
                </button>
              </div>
            ) : (
              weekGroups.map((grp) => {
                const isCollapsed = Boolean(collapsedWeeks[grp.key]);
                return (
                  <div key={grp.key}>
                    <button
                      onClick={() =>
                        setCollapsedWeeks((prev) => ({ ...prev, [grp.key]: !prev[grp.key] }))
                      }
                      className="w-full px-3.5 py-2.5 bg-[#0D0D13] hover:bg-[#14141D] flex items-center justify-between gap-2 text-left sticky top-0 z-10 border-b border-zinc-800/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-white">
                          Week {grp.weekNumber}
                        </span>
                        {grp.weekRange && (
                          <span className="text-[11px] text-zinc-400 font-mono truncate">
                            {grp.weekRange}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {grp.blockCodes.map((bc) => (
                          <span
                            key={bc}
                            className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                              BLOCK_PILL_COLORS[bc] || 'bg-zinc-800 text-zinc-300 border-zinc-700'
                            }`}
                          >
                            {bc}
                          </span>
                        ))}
                        <span className="text-[10px] text-zinc-500 font-mono">
                          {grp.items.length}
                        </span>
                      </div>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y divide-zinc-800/40">
                        {grp.items.map((sess) => {
                          const isSelected = selectedSession?.id === sess.id;
                          const cat = CATEGORY_BADGES[sess.category] || CATEGORY_BADGES.lecture;
                          const matCount = sess.material_count || 0;
                          const isDone = Boolean(sess.status_flags?.completed);
                          return (
                            <button
                              key={sess.id}
                              onClick={() => void loadSessionDetail(sess)}
                              className={`w-full text-left px-3.5 py-2.5 transition cursor-pointer ${
                                isSelected
                                  ? 'bg-cyan-500/12 border-l-2 border-l-cyan-400'
                                  : 'hover:bg-zinc-900/60 border-l-2 border-l-transparent'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span
                                  className={`text-xs font-medium leading-snug ${
                                    isDone ? 'text-zinc-400 line-through' : 'text-zinc-100'
                                  }`}
                                >
                                  {sess.title}
                                </span>
                                {isDone && (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span className={`text-[10px] px-1.5 py-0.5 rounded border ${cat.cls}`}>
                                  {cat.label}
                                  {sess.category === 'module' && sess.duration_mins > 0
                                    ? ` · ${sess.duration_mins}m`
                                    : ''}
                                </span>
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800 font-mono">
                                  Wk {sess.week_number || grp.weekNumber}
                                </span>
                                {sess.session_date && (
                                  <span className="text-[10px] text-zinc-500">
                                    {formatDateShort(sess.session_date)}
                                  </span>
                                )}
                                {matCount > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                                    <Paperclip className="h-2.5 w-2.5" />
                                    {matCount}
                                  </span>
                                )}
                              </div>
                            </button>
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

        {/* RIGHT: Selected Session Card — Materials Upload, Drive Links & Preview */}
        <div className="lg:col-span-7 space-y-4">
          {!selectedSession ? (
            <div className="bg-[#121218] border border-zinc-800/80 rounded-2xl p-10 text-center space-y-3">
              <BookOpen className="h-8 w-8 text-cyan-400/70 mx-auto" />
              <h3 className="text-sm font-semibold text-white">
                Select any lecture, module, DSSG, or ISGL card
              </h3>
              <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                Upload PDFs, PowerPoints, Word docs, or Panopto `.srt` captions directly onto any session card, attach Google Drive links, and index every file into your Clerkship Knowledge Vault.
              </p>
              {blocks.length > 0 && (
                <div className="pt-2 flex flex-wrap justify-center gap-1.5">
                  {blockPills.map((b) => (
                    <span
                      key={b.code}
                      className={`text-[10px] px-2 py-0.5 rounded-full border ${
                        BLOCK_PILL_COLORS[b.code] || 'bg-zinc-900 text-zinc-400 border-zinc-800'
                      }`}
                    >
                      {b.name} · {b.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Session Header Card */}
              <div className="bg-[#121218] border border-zinc-800/80 rounded-2xl p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${
                          BLOCK_PILL_COLORS[selectedSession.block_short_code || ''] ||
                          'bg-zinc-800 text-zinc-200 border-zinc-700'
                        }`}
                      >
                        {selectedSession.block_name || 'Schulich Block'}
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-900 text-zinc-300 border border-zinc-700 font-mono">
                        {selectedSession.academic_year || 'Winter 2027'} · Week {selectedSession.week_number || 1}
                        {selectedSession.block_week_number
                          ? ` (Block Wk ${selectedSession.block_week_number})`
                          : ''}
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full border ${
                          (CATEGORY_BADGES[selectedSession.category] || CATEGORY_BADGES.lecture).cls
                        }`}
                      >
                        {(CATEGORY_BADGES[selectedSession.category] || CATEGORY_BADGES.lecture).label}
                      </span>
                      {selectedSession.session_date && (
                        <span className="text-[11px] text-zinc-400">
                          {formatDateShort(selectedSession.session_date)}
                        </span>
                      )}
                      {selectedSession.duration_mins > 0 && (
                        <span className="text-[11px] text-zinc-500 font-mono">
                          {selectedSession.duration_mins} min
                        </span>
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-white leading-snug">
                      {selectedSession.title}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleToggleCompleted}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                        selectedSession.status_flags?.completed
                          ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                          : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-zinc-500'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{selectedSession.status_flags?.completed ? 'Completed' : 'Mark Done'}</span>
                    </button>

                    {onJumpToSessionAnkiAudit && (
                      <button
                        onClick={() => onJumpToSessionAnkiAudit(selectedSession)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-500/15 text-indigo-200 border border-indigo-500/35 hover:bg-indigo-500/25 transition cursor-pointer"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Anki Studio</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Quick External Links Row (Elentra / Panopto) */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {selectedSession.elentra_url && (
                    <a
                      href={selectedSession.elentra_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-cyan-500/10 text-cyan-300 border border-cyan-500/25 hover:bg-cyan-500/20"
                    >
                      <ExternalLink className="h-3 w-3" /> Open in Elentra
                    </a>
                  )}
                  {selectedSession.panopto_url && (
                    <a
                      href={selectedSession.panopto_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-violet-500/10 text-violet-300 border border-violet-500/25 hover:bg-violet-500/20"
                    >
                      <Video className="h-3 w-3" /> Watch on Panopto
                    </a>
                  )}
                  <button
                    onClick={() => setEditingUrls((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-white cursor-pointer"
                  >
                    <Link2 className="h-3 w-3" />
                    {editingUrls ? 'Cancel Links' : 'Edit Elentra / Panopto URLs'}
                  </button>
                </div>

                {editingUrls && (
                  <div className="p-3 rounded-xl bg-[#0A0A0D] border border-zinc-800 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="url"
                        value={editElentraUrl}
                        onChange={(e) => setEditElentraUrl(e.target.value)}
                        placeholder="Elentra learning event URL..."
                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                      />
                      <input
                        type="url"
                        value={editPanoptoUrl}
                        onChange={(e) => setEditPanoptoUrl(e.target.value)}
                        placeholder="Panopto recording URL..."
                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                      />
                    </div>
                    <button
                      onClick={handleSaveSessionUrls}
                      className="px-3 py-1 rounded-lg text-xs font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 hover:bg-cyan-500/30 cursor-pointer"
                    >
                      Save Links
                    </button>
                  </div>
                )}
              </div>

              {/* Direct Per-Lecture File Upload + Attached Materials Panel */}
              <div className="bg-[#121218] border border-zinc-800/80 rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Paperclip className="h-4 w-4 text-cyan-400" />
                      <span>Attached Slides, Docs & Transcripts</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-zinc-900 text-zinc-300 border border-zinc-800 font-mono">
                        {materials.length}
                      </span>
                    </h3>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Upload PDF, PowerPoint (.pptx), Word (.docx), or Panopto captions (.srt/.vtt) straight onto this card — automatically extracted & indexed into your Clerkship Vault.
                    </p>
                  </div>
                  <button
                    onClick={() => setDriveLinkOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-200 border border-zinc-700 hover:border-cyan-500/50 transition cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 text-cyan-400" />
                    <span>Link Google Drive File</span>
                  </button>
                </div>

                {/* Drag-and-Drop / File Picker Upload Zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    if (e.dataTransfer.files?.length) {
                      void handleUploadFilesToSession(e.dataTransfer.files);
                    }
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-xl p-5 text-center transition cursor-pointer ${
                    isDragging
                      ? 'border-cyan-400 bg-cyan-500/10'
                      : 'border-zinc-700/80 bg-[#0A0A0D]/70 hover:border-cyan-500/60 hover:bg-cyan-500/5'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.pptx,.docx,.srt,.vtt,.txt"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleUploadFilesToSession(e.target.files);
                      }
                    }}
                  />
                  {uploadingFiles.length > 0 ? (
                    <div className="space-y-1.5">
                      <CloudUpload className="h-6 w-6 text-cyan-400 mx-auto animate-bounce" />
                      <p className="text-xs font-semibold text-cyan-200">
                        Uploading & extracting {uploadingFiles.join(', ')}...
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        Parsing slides/text and indexing into Clerkship Vault
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <Upload className="h-5 w-5 text-cyan-400 mx-auto" />
                      <p className="text-xs font-medium text-zinc-200">
                        Drag & drop files here, or <span className="text-cyan-300 underline">browse computer</span>
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Supports PDF slides, PowerPoint (.pptx), Word (.docx), and Panopto captions (.srt / .vtt / .txt)
                      </p>
                    </div>
                  )}
                </div>

                {/* Inline Link Google Drive URL Form */}
                {driveLinkOpen && (
                  <div className="p-3.5 rounded-xl bg-[#0A0A0D] border border-cyan-500/30 space-y-2.5">
                    <div className="text-xs font-semibold text-cyan-200">
                      Attach a Google Drive Link to this Card
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={driveLinkTitle}
                        onChange={(e) => setDriveLinkTitle(e.target.value)}
                        placeholder="Label (e.g. Lecture Slides PDF)"
                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="url"
                        value={driveLinkUrl}
                        onChange={(e) => setDriveLinkUrl(e.target.value)}
                        placeholder="https://drive.google.com/file/d/..."
                        className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleAttachDriveLink}
                        disabled={savingDriveLink || !driveLinkUrl.trim()}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 hover:bg-cyan-500/30 disabled:opacity-50 cursor-pointer"
                      >
                        {savingDriveLink ? 'Linking...' : 'Save Drive Link'}
                      </button>
                      <button
                        onClick={() => setDriveLinkOpen(false)}
                        className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* List of Attached Files */}
                {loadingDetail ? (
                  <div className="text-xs text-zinc-400 py-4 text-center">Loading materials...</div>
                ) : materials.length === 0 ? (
                  <div className="text-xs text-zinc-500 py-3 text-center border border-zinc-800/60 rounded-xl bg-[#0A0A0D]/40">
                    No files attached to this session yet. Drop a PDF, PPTX, or DOCX above!
                  </div>
                ) : (
                  <div className="space-y-2">
                    {materials.map((mat) => {
                      const openUrl = getMaterialOpenUrl(mat);
                      const isLocalOnly = Boolean(mat.local_path && !/^https?:\/\//i.test(mat.local_path));
                      const slidesCount = Array.isArray(mat.slides_json) ? mat.slides_json.length : mat.page_count || 0;
                      const segCount = Array.isArray(mat.transcript_segments) ? mat.transcript_segments.length : 0;
                      const isPreviewOpen = previewMaterialId === mat.id;

                      return (
                        <div
                          key={mat.id}
                          className="p-3 rounded-xl bg-[#0A0A0D] border border-zinc-800/90 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div className="h-8 w-8 rounded-lg bg-cyan-500/10 border border-cyan-500/25 flex items-center justify-center shrink-0">
                              {mat.file_type === 'pptx' ? (
                                <FileSpreadsheet className="h-4 w-4 text-amber-300" />
                              ) : mat.file_type === 'transcript_srt' || mat.file_type === 'transcript_txt' ? (
                                <Video className="h-4 w-4 text-violet-300" />
                              ) : (
                                <FileText className="h-4 w-4 text-cyan-300" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white truncate">
                                {mat.file_name}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-400 mt-0.5">
                                <span className="uppercase font-mono text-cyan-300/90">
                                  {mat.file_type.replace('_', ' ')}
                                </span>
                                {slidesCount > 0 && <span>{slidesCount} slides/pages</span>}
                                {segCount > 0 && <span>{segCount} transcript blocks</span>}
                                {mat.extracted_text?.length > 0 && (
                                  <span className="text-emerald-400/90">
                                    ✓ {mat.extracted_text.length.toLocaleString()} chars indexed
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {(mat.extracted_text || slidesCount > 0) && (
                              <button
                                onClick={() => setPreviewMaterialId(isPreviewOpen ? null : mat.id)}
                                className={`px-2 py-1 rounded-lg text-[11px] border transition cursor-pointer ${
                                  isPreviewOpen
                                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                                    : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:text-white'
                                }`}
                              >
                                {isPreviewOpen ? 'Hide Preview' : 'Preview'}
                              </button>
                            )}
                            {openUrl && (
                              <a
                                href={openUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-indigo-500/15 text-indigo-200 border border-indigo-500/35 hover:bg-indigo-500/25"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Open</span>
                              </a>
                            )}
                            {isLocalOnly && typeof window !== 'undefined' && window.kevinDesktop?.openLocalPath && (
                              <button
                                onClick={() => void window.kevinDesktop?.openLocalPath(mat.local_path)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-zinc-900 text-zinc-200 border border-zinc-700 hover:border-cyan-500/40 cursor-pointer"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Open Local</span>
                              </button>
                            )}
                            <button
                              onClick={() => void handleDeleteMaterial(mat.id)}
                              disabled={deletingMatId === mat.id}
                              className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                              title="Remove file from this session"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Extracted Slide/Text Preview Drawer */}
                {previewMaterial && (
                  <div className="p-4 rounded-xl bg-[#0A0A0D] border border-cyan-500/30 space-y-3 max-h-96 overflow-y-auto">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-cyan-200">
                        Extracted Content Preview — {previewMaterial.file_name}
                      </span>
                      <button
                        onClick={() => setPreviewMaterialId(null)}
                        className="text-zinc-400 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {Array.isArray(previewMaterial.slides_json) && previewMaterial.slides_json.length > 0 ? (
                      <div className="space-y-2.5">
                        {previewMaterial.slides_json.slice(0, 40).map((sl) => (
                          <div
                            key={sl.slideNumber}
                            className="p-2.5 rounded-lg bg-zinc-900/70 border border-zinc-800 flex gap-3 items-start"
                          >
                            {sl.imageUrl && (
                              <button
                                onClick={() =>
                                  setZoomedSlide({
                                    url: sl.imageUrl!,
                                    caption: sl.caption || `Slide ${sl.slideNumber}`,
                                  })
                                }
                                className="shrink-0 w-24 rounded overflow-hidden border border-zinc-700 hover:border-cyan-400 cursor-pointer"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={sl.imageUrl}
                                  alt={`Slide ${sl.slideNumber}`}
                                  className="w-full h-auto object-cover"
                                />
                              </button>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-[11px] font-mono text-cyan-300 mb-0.5 flex items-center gap-1.5">
                                <ImageIcon className="h-3 w-3" />
                                Slide {sl.slideNumber}
                              </div>
                              <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap">
                                {sl.text || sl.ocrText || '(Diagram / image slide)'}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <pre className="text-xs text-zinc-300 whitespace-pre-wrap font-sans leading-relaxed">
                        {previewMaterial.extracted_text.slice(0, 12000)}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Google Docs Master Semester Notebook Handoff Banner */}
              <div className="bg-gradient-to-r from-indigo-500/10 via-cyan-500/10 to-emerald-500/10 border border-cyan-500/25 rounded-2xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-cyan-300" />
                    <span>Master Semester Google Doc Notes (Phase B)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-200 border border-cyan-500/30 font-mono">
                    {selectedSession.block_name} → Week {selectedSession.week_number || 1}
                  </span>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Pre-written notes for this item will write directly to your cumulative Semester Google Doc under{' '}
                  <strong className="text-white">
                    {selectedSession.block_name} → Week {selectedSession.week_number || 1}
                  </strong>{' '}
                  in your OneNote-ready heading format, index back into the Clerkship Vault, and stage matching in-house Anki deck updates in your Approval Inbox.
                </p>

                {legacyNotebook && (
                  <div className="pt-1">
                    <button
                      onClick={() => setShowLegacyNotes((v) => !v)}
                      className="text-[11px] text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
                    >
                      {showLegacyNotes ? 'Hide existing saved notes' : 'View previously saved notes for this session'}
                    </button>
                    {showLegacyNotes && (
                      <div className="mt-2 p-3 rounded-xl bg-[#0A0A0D] border border-zinc-800 text-xs text-zinc-300 space-y-2 max-h-72 overflow-y-auto">
                        {legacyNotebook.ai_generated_json?.big_picture && (
                          <p>
                            <strong className="text-white">Big Picture: </strong>
                            {legacyNotebook.ai_generated_json.big_picture}
                          </p>
                        )}
                        {legacyNotebook.user_notes_markdown && (
                          <pre className="whitespace-pre-wrap font-sans text-zinc-200">
                            {legacyNotebook.user_notes_markdown}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Add Manual Session Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#121218] border border-zinc-800 rounded-2xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Add Custom Session</h3>
              <button onClick={() => setAddModalOpen(false)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Session Title</label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. (60 minutes) Heart Failure Pathophysiology"
                  className="w-full bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as CurriculumSessionCategory)}
                    className="w-full bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="module">Online Module</option>
                    <option value="lecture">Lecture</option>
                    <option value="dssg">DSSG / CoW</option>
                    <option value="isgl">ISGL</option>
                    <option value="anatomy">Anatomy</option>
                    <option value="clinical_skills">Clinical Skills</option>
                    <option value="assignment">Assignment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Date</label>
                  <input
                    type="date"
                    value={newDate}
                    onChange={(e) => setNewDate(e.target.value)}
                    className="w-full bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Panopto URL (Optional)</label>
                <input
                  type="url"
                  value={newPanoptoUrl}
                  onChange={(e) => setNewPanoptoUrl(e.target.value)}
                  placeholder="https://uwo.ca.panopto.com/..."
                  className="w-full bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setAddModalOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateManualSession}
                disabled={creatingSession || !newTitle.trim()}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500 text-black hover:bg-cyan-400 disabled:opacity-50 cursor-pointer"
              >
                {creatingSession ? 'Creating...' : 'Create Session'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zoomed Slide Lightbox */}
      {zoomedSlide && (
        <div
          onClick={() => setZoomedSlide(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6 cursor-pointer"
        >
          <div className="max-w-4xl w-full space-y-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between text-xs text-zinc-300">
              <span>{zoomedSlide.caption}</span>
              <button onClick={() => setZoomedSlide(null)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={zoomedSlide.url} alt={zoomedSlide.caption} className="w-full rounded-xl border border-zinc-700" />
          </div>
        </div>
      )}
    </div>
  );
}
