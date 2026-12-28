'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Flame,
  FolderSync,
  Image as ImageIcon,
  KeyRound,
  Layers,
  Link2,
  Paperclip,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Video,
  X,
  Zap,
} from 'lucide-react';
import {
  CurriculumSessionCategory,
  SchoolBlock,
  SchoolMaterial,
  SchoolNotebook,
  SchoolSession,
} from '@/types/school';
import {
  SESSION_CATEGORY_OPTIONS,
  formatSessionDocHeadingTitle,
  getSessionCategoryMeta,
  isOnlineModuleSession,
  isTimedAnatomyModule,
  sessionMatchesCategoryFilter,
} from '@/lib/schulich-curriculum';
import type { SemesterMasterDocConfig } from '@/lib/google-docs-school';
import ReassignMaterialModal from './ReassignMaterialModal';
import { useVivaldiGrabberBridge } from '@/hooks/useVivaldiGrabberBridge';
import { GrabWeekModal, VivaldiGrabberLivePanel } from './VivaldiGrabberLivePanel';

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
  B1: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  B2: 'bg-violet-500/15 text-violet-300 border-violet-500/35',
  B3: 'bg-pink-500/15 text-pink-300 border-pink-500/35',
  B4: 'bg-teal-500/15 text-teal-300 border-teal-500/35',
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
  const [statusFilter, setStatusFilter] = useState<'all' | 'incomplete' | 'complete'>('all');
  const [selectedTagFilters, setSelectedTagFilters] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [collapsedWeeks, setCollapsedWeeks] = useState<Record<string, boolean>>({});

  const [selectedSession, setSelectedSession] = useState<SchoolSession | null>(null);
  const [grabWeekModalOpen, setGrabWeekModalOpen] = useState(false);
  const [grabWeekInitialNum, setGrabWeekInitialNum] = useState<number | null>(null);
  const selectedSessionRef = useRef<SchoolSession | null>(null);
  selectedSessionRef.current = selectedSession;

  const vivaldi = useVivaldiGrabberBridge({
    onCompleted: () => {
      void loadSessions();
      const cur = selectedSessionRef.current;
      if (cur) {
        setTimeout(() => {
          void loadSessionDetail(cur);
        }, 400);
      }
      setStatusMsg('✅ Vivaldi Grab finished — slides, module text & Panopto transcripts synced!');
    },
  });
  const [materials, setMaterials] = useState<SchoolMaterial[]>([]);
  const [legacyNotebook, setLegacyNotebook] = useState<SchoolNotebook | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Upload, Drive linking & Paste Panopto Captions states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [driveLinkOpen, setDriveLinkOpen] = useState(false);
  const [driveLinkTitle, setDriveLinkTitle] = useState('');
  const [driveLinkUrl, setDriveLinkUrl] = useState('');
  const [savingDriveLink, setSavingDriveLink] = useState(false);
  const [panoptoPasteOpen, setPanoptoPasteOpen] = useState(false);
  const [panoptoPasteText, setPanoptoPasteText] = useState('');
  const [savingPanoptoPaste, setSavingPanoptoPaste] = useState(false);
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

  // Master Semester Google Doc & Red-Highlight states (Phase B!)
  const [gdocConnected, setGdocConnected] = useState(false);
  const [gdocAuthUrl, setGdocAuthUrl] = useState('');
  const [gdocMap, setGdocMap] = useState<
    Partial<Record<'winter-2027' | 'fall-2026', SemesterMasterDocConfig>>
  >({});
  const [gdocConnectModalOpen, setGdocConnectModalOpen] = useState(false);
  const [gdocTokenInput, setGdocTokenInput] = useState('');
  const [connectingGdoc, setConnectingGdoc] = useState(false);
  const [initingGdoc, setInitingGdoc] = useState(false);
  const [existingDocIdInput, setExistingDocIdInput] = useState('');
  const [writingGdoc, setWritingGdoc] = useState(false);
  const [deletingGdocNote, setDeletingGdocNote] = useState(false);
  const [syncingGdoc, setSyncingGdoc] = useState(false);
  const [exportingNlm, setExportingNlm] = useState(false);
  const [auditingRedAnki, setAuditingRedAnki] = useState(false);
  const [coupleAnkiOnWrite, setCoupleAnkiOnWrite] = useState(true);
  const [ankiDeckHint, setAnkiDeckHint] = useState('');

  // Compile Resources for the Week (Elentra SSO crawler + Verification Checklist before Google Docs!)
  const [compileModalOpen, setCompileModalOpen] = useState(false);
  const [compileWeekKey, setCompileWeekKey] = useState('');
  const [compileSelectedIds, setCompileSelectedIds] = useState<Set<string>>(new Set());
  const [compilingWeek, setCompilingWeek] = useState(false);
  const [compileProgress, setCompileProgress] = useState<{
    index: number;
    total: number;
    sessionTitle: string;
    stage: string;
    detail: string;
  } | null>(null);
  const [compileResults, setCompileResults] = useState<{
    pulledFilesCount: number;
    pulledCaptionsCount: number;
    sessionResults: Array<{
      sessionId?: string;
      sessionTitle: string;
      elentraUrl?: string;
      filesFound: number;
      filesDownloaded: Array<{ fileName: string; localPath: string; slideCount?: number }>;
      captionsDownloaded: number;
      panoptoUrls: string[];
      status: 'downloaded' | 'no_files_posted' | 'no_url' | 'error';
      note?: string;
    }>;
  } | null>(null);
  const [compileError, setCompileError] = useState<string | null>(null);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reassignMaterial, setReassignMaterial] = useState<SchoolMaterial | null>(null);

  const loadGdocStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/school/gdoc');
      const data = await res.json();
      if (data.success) {
        setGdocConnected(Boolean(data.connected));
        if (data.authUrl) setGdocAuthUrl(data.authUrl);
        if (data.docs) setGdocMap(data.docs);
      }
    } catch {
      // non-fatal
    }
  }, []);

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
    void loadGdocStatus();
  }, [loadSessions, loadGdocStatus]);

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
    // 2-Pass Smart Default: Online Modules (all black text = high-yield) audit on pre-write;
    // Live Lectures, DSSGs & ISGLs wait for Pass 2 after Kevin annotates & marks RED in Google Docs!
    setCoupleAnkiOnWrite(isOnlineModuleSession(sess));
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
        syncGoogleTask: true,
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
      const bits: string[] = [];
      if (data.taskSync?.googleTaskPatched) bits.push('Google Task checked off');
      if (data.taskSync?.calendarPatched) bits.push('Homepage/Calendar timeblock updated');
      else if (data.taskSync?.synced) bits.push('Homepage & Scheduler synced');
      bits.push(nextVal ? 'Green banner syncing to Google Doc' : 'Red banner syncing to Google Doc');
      setStatusMsg(
        `${nextVal ? '🟢 Marked Complete' : '🔴 Marked Incomplete / In Progress'} · ${bits.join(' · ')}`
      );
      void fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_session_heading', sessionId: updated.id }),
      }).catch(() => {});
    }
  };

  const handleToggleTagOnSelected = async (rawTag: string) => {
    if (!selectedSession) return;
    const clean = rawTag.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!clean) return;
    const current = selectedSession.tags || [];
    const exists = current.some((t) => t.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? current.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : [...current, clean];
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: selectedSession.id, tags: next }),
    });
    const data = await res.json();
    if (data.success) {
      const saved: string[] = Array.isArray(data.session?.tags) ? data.session.tags : next;
      const updated = {
        ...selectedSession,
        tags: saved,
        status_flags: { ...selectedSession.status_flags, custom_tags: saved },
      };
      setSelectedSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    }
  };

  const handleChangeCategory = async (nextCat: CurriculumSessionCategory) => {
    if (!selectedSession) return;
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: selectedSession.id,
        category: nextCat,
      }),
    });
    const data = await res.json();
    if (data.success) {
      const updated = { ...selectedSession, category: nextCat };
      setSelectedSession(updated);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      const meta = getSessionCategoryMeta(nextCat);
      setStatusMsg(`Updated category to ${meta.icon} ${meta.label} (syncing Master Google Doc heading)`);
      void fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_session_heading', sessionId: updated.id }),
      }).catch(() => {});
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

  // Master Semester Google Doc handlers
  const activeSemesterKey: 'winter-2027' | 'fall-2026' =
    semesterView === 'fall-2026' ? 'fall-2026' : 'winter-2027';
  const activeMasterDoc = gdocMap[activeSemesterKey] || null;

  const handleConnectGdoc = async () => {
    if (!gdocTokenInput.trim()) return;
    setConnectingGdoc(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/auth/google-docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenOrCode: gdocTokenInput.trim() }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Could not connect Google Docs & Drive.');
      } else {
        setGdocTokenInput('');
        setGdocConnectModalOpen(false);
        setStatusMsg(data.message || 'Connected Google Docs & Drive!');
        await loadGdocStatus();
      }
    } finally {
      setConnectingGdoc(false);
    }
  };

  const handleInitMasterDoc = async () => {
    setInitingGdoc(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let existingId = existingDocIdInput.trim();
      const idMatch = existingId.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
      if (idMatch?.[1]) existingId = idMatch[1];

      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'init_semester_doc',
          semesterKey: activeSemesterKey,
          existingDocumentId: existingId || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        if (data.needsAuth) setGdocConnectModalOpen(true);
        setErrorMsg(data.error || 'Could not initialize Master Google Doc.');
      } else {
        setExistingDocIdInput('');
        setStatusMsg(data.message || 'Master Semester Google Doc created with Block → Week tabs!');
        await loadGdocStatus();
      }
    } finally {
      setInitingGdoc(false);
    }
  };

  const handleWriteSessionToGdoc = async () => {
    if (!selectedSession) return;
    setWritingGdoc(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'write_session_notes',
          sessionId: selectedSession.id,
          runAnkiAudit: coupleAnkiOnWrite,
          deckFilter: ankiDeckHint.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        if (data.needsAuth) setGdocConnectModalOpen(true);
        setErrorMsg(data.error || 'Could not write notes to Master Google Doc.');
      } else {
        setStatusMsg(data.message || 'Pre-written notes added to Master Google Doc!');
        await Promise.all([loadSessionDetail(selectedSession), loadSessions(), loadGdocStatus()]);
      }
    } finally {
      setWritingGdoc(false);
    }
  };

  const handleSyncGdocBackToVault = async () => {
    setSyncingGdoc(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync_from_gdoc',
          semesterKey: activeSemesterKey,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        if (data.needsAuth) setGdocConnectModalOpen(true);
        setErrorMsg(data.error || 'Could not sync Master Google Doc.');
      } else {
        setStatusMsg(data.message || 'Synced Google Doc edits & red highlights to Clerkship Vault!');
        await Promise.all([
          loadGdocStatus(),
          loadSessions(),
          selectedSession ? loadSessionDetail(selectedSession) : Promise.resolve(),
        ]);
      }
    } finally {
      setSyncingGdoc(false);
    }
  };

  const handleExportNotebookLm = async (opts?: { blockName?: string; weekNumber?: number }) => {
    setExportingNlm(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'export_notebooklm',
          semesterKey: activeSemesterKey,
          blockName: opts?.blockName,
          weekNumber: opts?.weekNumber,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'NotebookLM export failed.');
      } else {
        const blob = new Blob([data.markdown || ''], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.filename || 'Schulich-NotebookLM.md';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setStatusMsg(
          `Downloaded ${data.filename} (${data.sectionCount} sessions, ${data.redHighlightCount} red high-importance highlights tagged for NotebookLM)!`
        );
      }
    } finally {
      setExportingNlm(false);
    }
  };

  const handleAuditAnkiFromRed = async (opts?: {
    sessionId?: string;
    blockName?: string;
    weekNumber?: number;
  }) => {
    setAuditingRedAnki(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'audit_anki_from_red',
          semesterKey: activeSemesterKey,
          sessionId: opts?.sessionId,
          blockName: opts?.blockName,
          weekNumber: opts?.weekNumber,
          deckFilter: ankiDeckHint.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        if (data.needsAuth) setGdocConnectModalOpen(true);
        setErrorMsg(data.error || 'Could not run Smart Post-Edit Anki Diff.');
      } else {
        setStatusMsg(data.message || 'Staged Smart Post-Edit Anki Diff in Approval Inbox!');
      }
    } finally {
      setAuditingRedAnki(false);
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
      B1: 10,
      B2: 11,
      B3: 12,
      B4: 13,
      FoM: 14,
      Heme: 15,
      'I&I': 16,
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

  const allTagsWithCounts = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const s of semesterSessions) {
      for (const t of s.tags || []) {
        const k = t.toLowerCase();
        const prev = map.get(k);
        if (prev) prev.count += 1;
        else map.set(k, { label: t, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [semesterSessions]);

  // Apply block, category, status, tag, and keyword search filters
  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return semesterSessions.filter((s) => {
      if (blockFilter !== 'all' && (s.block_short_code || 'Other') !== blockFilter) return false;
      if (categoryFilter !== 'all' && !sessionMatchesCategoryFilter(s, categoryFilter)) return false;
      const isDone = Boolean(s.status_flags?.completed);
      if (statusFilter === 'complete' && !isDone) return false;
      if (statusFilter === 'incomplete' && isDone) return false;
      if (selectedTagFilters.length > 0) {
        const keys = new Set((s.tags || []).map((t) => t.toLowerCase()));
        if (!selectedTagFilters.some((tf) => keys.has(tf.toLowerCase()))) return false;
      }
      if (q) {
        const hay = `${s.title} ${s.session_code} ${s.block_name || ''} ${s.block_short_code || ''} week ${s.week_number || ''} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [semesterSessions, blockFilter, categoryFilter, statusFilter, selectedTagFilters, searchQuery]);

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

  // Subscribe to real-time Electron Elentra resource compiler progress events
  useEffect(() => {
    if (typeof window === 'undefined' || !window.kevinDesktop?.onCompileProgress) return;
    const unsub = window.kevinDesktop.onCompileProgress((ev) => {
      setCompileProgress({
        index: ev.index,
        total: ev.total,
        sessionTitle: ev.sessionTitle,
        stage: ev.stage,
        detail: ev.detail,
      });
    });
    return () => unsub();
  }, []);

  // Subscribe to live Interactive Module Capture Window updates (auto-refresh card when captured!)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.kevinDesktop?.onCaptureUpdate) return;
    const unsub = window.kevinDesktop.onCaptureUpdate((ev) => {
      setStatusMsg(`✅ Capture Window: ${ev.detail}`);
      void loadSessions();
      if (selectedSession && selectedSession.id === ev.sessionId) {
        void loadSessionDetail(selectedSession);
      }
    });
    return () => unsub();
  }, [loadSessions, loadSessionDetail, selectedSession]);

  const handleDeleteSessionGdocNote = async () => {
    if (!selectedSession || deletingGdocNote) return;
    const ok = window.confirm(
      `Delete the pre-written note for "${selectedSession.title}" from Kevin-OS & your Google Doc so you can rewrite it fresh?`
    );
    if (!ok) return;
    setDeletingGdocNote(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete_session_notes',
          sessionId: selectedSession.id,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Could not delete pre-written note.');
      } else {
        setLegacyNotebook(null);
        setStatusMsg(data.message || 'Deleted pre-written note — ready to rewrite!');
        await loadSessions();
      }
    } finally {
      setDeletingGdocNote(false);
    }
  };

  const handleOpenCaptureWindow = async (sess: SchoolSession) => {
    if (typeof window === 'undefined' || !window.kevinDesktop?.openModuleCaptureWindow) {
      setErrorMsg('Open Kevin-OS Desktop (start-desktop.bat) to use the Interactive Module Capture Window.');
      return;
    }
    setErrorMsg(null);
    const res = await window.kevinDesktop.openModuleCaptureWindow({
      sessionId: sess.id,
      sessionTitle: sess.title,
      elentraUid: sess.elentra_uid || undefined,
      elentraUrl: sess.elentra_url || undefined,
      panoptoUrl: sess.panopto_url || undefined,
      blockId: sess.block_id || null,
      blockName: sess.block_name,
      weekNumber: sess.week_number || null,
      semesterKey: sess.semester_key,
      category: sess.category,
    });
    if (!res?.ok) {
      setErrorMsg(res?.error || 'Could not open Module Capture Window.');
    }
  };

  const handleSavePastedPanoptoCaptions = async () => {
    if (!selectedSession || !panoptoPasteText.trim()) return;
    setSavingPanoptoPaste(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/school/materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: selectedSession.id,
          block_id: selectedSession.block_id || null,
          file_name: `${selectedSession.title} - Panopto Captions.srt`,
          original_file_name: 'panopto_pasted_captions.txt',
          file_type: 'transcript_srt',
          category: selectedSession.category,
          raw_srt: panoptoPasteText.trim(),
          panopto_url: selectedSession.panopto_url || undefined,
          indexToVault: true,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrorMsg(data.error || 'Could not parse Panopto captions.');
      } else {
        setPanoptoPasteText('');
        setPanoptoPasteOpen(false);
        setStatusMsg(
          `Saved & indexed Panopto captions (${data.transcriptSegmentsCount || 0} timestamped segments, ${data.indexedChunks || 0} Vault chunks)!`
        );
        await Promise.all([loadSessionDetail(selectedSession), loadSessions()]);
      }
    } finally {
      setSavingPanoptoPaste(false);
    }
  };

  const openCompileWeekModal = (preferredWeekKey?: string) => {
    const targetGrp =
      (preferredWeekKey ? weekGroups.find((g) => g.key === preferredWeekKey) : null) ||
      (selectedSession
        ? weekGroups.find((g) => g.items.some((it) => it.id === selectedSession.id))
        : null) ||
      weekGroups[0] ||
      null;

    if (targetGrp) {
      setCompileWeekKey(targetGrp.key);
      // Pre-select all non-optional academic sessions in the week
      setCompileSelectedIds(
        new Set(
          targetGrp.items
            .filter((s) => !/optional office hours|town hall|mission statement/i.test(s.title))
            .map((s) => s.id)
        )
      );
    } else {
      setCompileWeekKey('');
      setCompileSelectedIds(new Set());
    }
    setCompileProgress(null);
    setCompileResults(null);
    setCompileError(null);
    setCompileModalOpen(true);
  };

  const activeCompileWeekGroup = useMemo(
    () => weekGroups.find((g) => g.key === compileWeekKey) || weekGroups[0] || null,
    [weekGroups, compileWeekKey]
  );

  const handleRunCompileWeekResources = async () => {
    if (!activeCompileWeekGroup) return;
    const chosen = activeCompileWeekGroup.items.filter((s) => compileSelectedIds.has(s.id));
    if (chosen.length === 0) {
      setCompileError('Select at least one module, lecture, or assignment to compile.');
      return;
    }

    if (typeof window === 'undefined' || !window.kevinDesktop?.pullElentraWeek) {
      setCompileError(
        'Open Kevin-OS Desktop (start-desktop.bat) to run automated Elentra SSO downloads. From the web browser, click any Elentra link below and drag-and-drop the files onto each card.'
      );
      return;
    }

    setCompilingWeek(true);
    setCompileError(null);
    setCompileResults(null);
    setCompileProgress({
      index: 0,
      total: chosen.length,
      sessionTitle: 'Checking Western / Elentra SSO session...',
      stage: 'opening',
      detail: `Preparing ${chosen.length} session(s) in Week ${activeCompileWeekGroup.weekNumber}...`,
    });

    try {
      // Ensure every session has fresh Elentra event URLs before crawling (preserving any custom /object/ links!)
      const missingUrls = chosen.filter((s) => !s.elentra_url).length;
      if (missingUrls > 0) {
        await fetch('/api/school/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'sync_from_elentra' }),
        }).catch(() => {});
      }

      const res = await window.kevinDesktop.pullElentraWeek({
        weekNumber: activeCompileWeekGroup.weekNumber,
        blockName: activeCompileWeekGroup.blockCodes[0] || undefined,
        sessions: chosen.map((s) => ({
          id: s.id,
          title: s.title,
          elentra_uid: s.elentra_uid,
          elentra_url: s.elentra_url,
          block_id: s.block_id,
          block_name: s.block_name,
          week_number: s.week_number,
          semester_key: s.semester_key,
          category: s.category,
          session_date: s.session_date,
        })),
      });

      if (!res.ok) {
        setCompileError(res.error || 'Could not compile Elentra resources.');
      } else {
        setCompileResults({
          pulledFilesCount: res.pulledFiles?.length || 0,
          pulledCaptionsCount: res.pulledCaptions?.length || 0,
          sessionResults: res.sessionResults || [],
        });
        setStatusMsg(
          `Compiled Week ${activeCompileWeekGroup.weekNumber}: ${res.pulledFiles?.length || 0} file(s) & ${res.pulledCaptions?.length || 0} Panopto transcript(s) attached for verification!`
        );
        await loadSessions();
        if (selectedSession) await loadSessionDetail(selectedSession);
      }
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : 'Compile failed.');
    } finally {
      setCompilingWeek(false);
    }
  };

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
              onClick={() => {
                if (vivaldi.extensionConnected) {
                  setGrabWeekInitialNum(selectedSession?.week_number || weekGroups[0]?.weekNumber || 1);
                  setGrabWeekModalOpen(true);
                } else {
                  openCompileWeekModal();
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-emerald-500/25 to-cyan-500/25 text-emerald-100 border border-emerald-500/40 hover:from-emerald-500/35 hover:to-cyan-500/35 transition cursor-pointer"
              title={
                vivaldi.extensionConnected
                  ? 'Silently grabs all modules, lectures, slides, Mini-Text notes & Panopto transcripts for any week via Vivaldi (0 AI quota)'
                  : 'Opens every module, lecture, and assignment for the selected week in Elentra, downloads all resources into Drive, and attaches them to your cards for verification before pre-writing Google Doc notes'
              }
            >
              {vivaldi.extensionConnected ? (
                <Rocket className="h-3.5 w-3.5 text-emerald-300" />
              ) : (
                <Download className="h-3.5 w-3.5 text-emerald-300" />
              )}
              <span>
                {vivaldi.isRunning
                  ? `Grabbing Week (${vivaldi.grabState?.grabProgress?.percent ?? 0}%)`
                  : vivaldi.extensionConnected
                  ? 'Grab Week (Silent Vivaldi)'
                  : 'Compile Resources for the Week'}
              </span>
            </button>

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
            className="bg-[#0A0A0D] border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500/60 cursor-pointer"
          >
            <option value="all">All Types</option>
            {SESSION_CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.icon} {opt.label}
              </option>
            ))}
          </select>
          <div className="inline-flex p-0.5 rounded-xl bg-[#0A0A0D] border border-zinc-800 text-xs">
            {(
              [
                ['all', 'All'],
                ['incomplete', '🔴 Incomp'],
                ['complete', '🟢 Done'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-2.5 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                  statusFilter === val ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Custom Tag Filter Bar (Lectures & Files) */}
        {allTagsWithCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1">
              <Tag className="h-3 w-3" />
              Tags:
            </span>
            {allTagsWithCounts.map(({ label, count }) => {
              const active = selectedTagFilters.some(
                (t) => t.toLowerCase() === label.toLowerCase()
              );
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() =>
                    setSelectedTagFilters((prev) =>
                      prev.some((t) => t.toLowerCase() === label.toLowerCase())
                        ? prev.filter((t) => t.toLowerCase() !== label.toLowerCase())
                        : [...prev, label]
                    )
                  }
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border transition cursor-pointer ${
                    active
                      ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                      : 'bg-[#0A0A0D] border-zinc-800 text-zinc-400 hover:text-amber-200 hover:border-amber-500/40'
                  }`}
                >
                  #{label} ({count})
                </button>
              );
            })}
            {selectedTagFilters.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedTagFilters([])}
                className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-200 hover:bg-rose-500/25 cursor-pointer"
              >
                Clear Tags
              </button>
            )}
          </div>
        )}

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

        {/* Master Per-Block Google Docs Strip */}
        <div className="p-3 rounded-xl bg-gradient-to-r from-indigo-500/10 via-cyan-500/10 to-rose-500/10 border border-cyan-500/25 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-8 w-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
                <FileText className="h-4 w-4 text-cyan-300" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white flex items-center gap-2 flex-wrap">
                  <span>
                    {activeMasterDoc
                      ? activeMasterDoc.title
                      : `${activeSemesterKey === 'winter-2027' ? 'Winter 2027' : 'Fall 2026'} Per-Block Google Docs`}
                  </span>
                  {activeMasterDoc && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                      {activeMasterDoc.mode === 'per_block'
                        ? `${
                            Object.values(activeMasterDoc.blocks || {}).reduce(
                              (sum, b) => sum + 1 + (Array.isArray(b.extraDocumentIds) ? b.extraDocumentIds.length : 0),
                              0
                            ) + (activeMasterDoc.dedicatedDocumentId ? 1 : 0)
                          } Block Docs`
                        : `${Object.values(activeMasterDoc.blocks || {}).reduce(
                            (acc, b) => acc + 1 + Object.keys(b.weeks || {}).length,
                            0
                          )} Tabs`}
                    </span>
                  )}
                  {typeof activeMasterDoc?.totalRedHighlights === 'number' &&
                    activeMasterDoc.totalRedHighlights > 0 && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/40 font-mono inline-flex items-center gap-1">
                        <Flame className="h-2.5 w-2.5 text-rose-400" />
                        {activeMasterDoc.totalRedHighlights} Red High-Yield
                      </span>
                    )}
                </div>
                <p className="text-[11px] text-zinc-400 truncate">
                  Individual Per-Block Google Docs · Two-Way Sync (Google Docs edits &amp; RED highlights → Kevin-OS Vault) · Direct #heading deep links
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {!gdocConnected ? (
                <button
                  onClick={() => setGdocConnectModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-100 border border-amber-500/40 hover:bg-amber-500/30 transition cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Connect Google Docs & Drive</span>
                </button>
              ) : !activeMasterDoc ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    value={existingDocIdInput}
                    onChange={(e) => setExistingDocIdInput(e.target.value)}
                    placeholder="Optional existing Doc URL/ID"
                    className="bg-[#0A0A0D] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-white w-44"
                  />
                  <button
                    onClick={handleInitMasterDoc}
                    disabled={initingGdoc}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-cyan-500 to-indigo-500 text-white hover:from-cyan-400 hover:to-indigo-400 transition disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className={`h-3.5 w-3.5 ${initingGdoc ? 'animate-spin' : ''}`} />
                    <span>
                      {initingGdoc
                        ? 'Building Docs...'
                        : `Create ${activeSemesterKey === 'winter-2027' ? 'Winter 2027' : 'Fall 2026'} Block Docs`}
                    </span>
                  </button>
                </div>
              ) : (
                <>
                  <a
                    href={activeMasterDoc.docUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 hover:bg-cyan-500/30"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>{activeMasterDoc.mode === 'per_block' ? 'Docs Folder' : 'Open Doc'}</span>
                  </a>
                  <button
                    onClick={handleSyncGdocBackToVault}
                    disabled={syncingGdoc}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/15 text-emerald-200 border border-emerald-500/35 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
                    title="Read all edits & red highlights from all Block Google Docs into Kevin-OS Vault"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingGdoc ? 'animate-spin' : ''}`} />
                    <span>{syncingGdoc ? 'Syncing...' : 'Sync All Docs & Red → Vault'}</span>
                  </button>
                  <button
                    onClick={() =>
                      void handleExportNotebookLm({
                        blockName:
                          blockFilter !== 'all'
                            ? blockPills.find((b) => b.code === blockFilter)?.name
                            : undefined,
                      })
                    }
                    disabled={exportingNlm}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-500/15 text-indigo-200 border border-indigo-500/35 hover:bg-indigo-500/25 disabled:opacity-50 cursor-pointer"
                    title="Download Markdown with explicit [DISCUSSED IN CLASS — HIGH IMPORTANCE] markers for NotebookLM"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{exportingNlm ? 'Exporting...' : 'NotebookLM .md'}</span>
                  </button>
                  <button
                    onClick={() =>
                      void handleAuditAnkiFromRed({
                        blockName:
                          blockFilter !== 'all'
                            ? blockPills.find((b) => b.code === blockFilter)?.name
                            : undefined,
                      })
                    }
                    disabled={auditingRedAnki}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-violet-500/15 text-violet-200 border border-violet-500/35 hover:bg-violet-500/25 disabled:opacity-50 cursor-pointer"
                    title="Run Smart Anki Diff from your edited notes (black text + optional red highlights), prioritizing recurring high-yield concepts"
                  >
                    <Brain className="h-3.5 w-3.5" />
                    <span>{auditingRedAnki ? 'Staging...' : 'Notes → Anki'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Direct Per-Block Google Doc Quick Links */}
          {activeMasterDoc?.mode === 'per_block' && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-cyan-500/15">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mr-1">
                Block Docs:
              </span>
              {activeMasterDoc.dedicatedDocUrl && (
                <a
                  href={activeMasterDoc.dedicatedDocUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/35 hover:bg-amber-500/25"
                >
                  <span>📚 Reference (Nicole/Clin/Anat/ISGL)</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
              {Object.values(activeMasterDoc.blocks || {}).flatMap((blk) => {
                const extras = Array.isArray(blk.extraDocumentIds) ? blk.extraDocumentIds.filter(Boolean) : [];
                const pillClass =
                  BLOCK_PILL_COLORS[blk.shortCode] || 'bg-zinc-900 text-zinc-200 border-zinc-700';
                const links: Array<{ key: string; label: string; url: string }> = [];
                if (blk.docUrl) {
                  links.push({
                    key: `${blk.shortCode}-p1`,
                    label: extras.length > 0 ? `${blk.blockName} (Part 1)` : blk.blockName,
                    url: blk.docUrl,
                  });
                }
                extras.forEach((eid, idx) => {
                  links.push({
                    key: `${blk.shortCode}-p${idx + 2}`,
                    label: `${blk.blockName} (Part ${idx + 2})`,
                    url: `https://docs.google.com/document/d/${eid}/edit`,
                  });
                });
                return links.map((lnk) => (
                  <a
                    key={lnk.key}
                    href={lnk.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border hover:brightness-125 ${pillClass}`}
                  >
                    <span>{lnk.label}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                ));
              })}
            </div>
          )}
        </div>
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
                    <div className="w-full px-3.5 py-2.5 bg-[#0D0D13] hover:bg-[#14141D] flex items-center justify-between gap-2 sticky top-0 z-10 border-b border-zinc-800/50">
                      <button
                        onClick={() =>
                          setCollapsedWeeks((prev) => ({ ...prev, [grp.key]: !prev[grp.key] }))
                        }
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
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
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const wkDate = grp.items[0]?.week_monday || grp.items[0]?.session_date || newDate;
                            if (wkDate) setNewDate(wkDate.slice(0, 10));
                            setAddModalOpen(true);
                          }}
                          className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-200 border border-cyan-500/35 hover:bg-cyan-500/25 font-semibold cursor-pointer"
                          title={`Add a new lecture or assignment to Week ${grp.weekNumber}`}
                        >
                          <Plus className="h-2.5 w-2.5" />
                          <span>Add</span>
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (vivaldi.extensionConnected) {
                              setGrabWeekInitialNum(grp.weekNumber);
                              setGrabWeekModalOpen(true);
                            } else {
                              openCompileWeekModal(grp.key);
                            }
                          }}
                          className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25 font-semibold cursor-pointer"
                          title={
                            vivaldi.extensionConnected
                              ? `Silently grab all files & Panopto transcripts for Week ${grp.weekNumber} via Vivaldi (0 AI quota)`
                              : `Compile all Elentra resources for Week ${grp.weekNumber}`
                          }
                        >
                          {vivaldi.extensionConnected ? (
                            <Zap className="h-2.5 w-2.5" />
                          ) : (
                            <Download className="h-2.5 w-2.5" />
                          )}
                          <span>{vivaldi.extensionConnected ? 'Grab Wk' : 'Compile'}</span>
                        </button>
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
                    </div>

                    {!isCollapsed && (
                      <div className="divide-y divide-zinc-800/40">
                        {grp.items.map((sess) => {
                          const isSelected = selectedSession?.id === sess.id;
                          const catMeta = getSessionCategoryMeta(sess.category);
                          const matCount = sess.material_count || 0;
                          const isDone = Boolean(sess.status_flags?.completed);
                          return (
                            <button
                              key={sess.id}
                              onClick={() => void loadSessionDetail(sess)}
                              className={`w-full text-left px-3.5 py-2.5 transition cursor-pointer border-l-3 ${
                                isSelected
                                  ? isDone
                                    ? 'bg-emerald-500/20 border-l-emerald-400'
                                    : 'bg-rose-500/18 border-l-rose-400'
                                  : isDone
                                  ? 'bg-emerald-500/8 hover:bg-emerald-500/14 border-l-emerald-500/60'
                                  : 'bg-rose-500/6 hover:bg-rose-500/12 border-l-rose-500/50'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span
                                  className={`text-xs font-medium leading-snug ${
                                    isDone ? 'text-emerald-100' : 'text-rose-50'
                                  }`}
                                >
                                  <span className="mr-1.5">{isDone ? '🟢' : '🔴'}</span>
                                  {sess.title}
                                </span>
                                <div className="flex items-center gap-1 shrink-0 mt-0.5">
                                  {sess.gdoc_url && (
                                    <a
                                      href={sess.gdoc_url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="p-0.5 rounded text-cyan-400/80 hover:text-cyan-200 hover:bg-cyan-500/20"
                                      title="Open exact note location in Google Docs (new window)"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  {isDone && (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${catMeta.badgeClass}`}>
                                  {catMeta.icon} {catMeta.label}
                                  {isOnlineModuleSession(sess) && sess.duration_mins > 0
                                    ? ` · ${sess.duration_mins}m`
                                    : ''}
                                </span>
                                {isTimedAnatomyModule(sess) && (
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                      sess.category === 'module'
                                        ? getSessionCategoryMeta('anatomy').badgeClass
                                        : getSessionCategoryMeta('module').badgeClass
                                    }`}
                                  >
                                    {sess.category === 'module' ? '🦴 Anatomy' : '💻 Module'}
                                  </span>
                                )}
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
                                {(sess.tags || []).slice(0, 3).map((t) => (
                                  <span
                                    key={t}
                                    className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-200 border border-amber-500/30 font-semibold"
                                  >
                                    #{t}
                                  </span>
                                ))}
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
                      <select
                        value={selectedSession.category || 'lecture'}
                        onChange={(e) =>
                          void handleChangeCategory(e.target.value as CurriculumSessionCategory)
                        }
                        aria-label="Edit session category"
                        title="Change category label (syncs directly to Master Google Doc heading!)"
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-[#0E1019] focus:outline-none cursor-pointer ${
                          getSessionCategoryMeta(selectedSession.category).badgeClass
                        }`}
                      >
                        {SESSION_CATEGORY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} className="bg-[#12131C] text-zinc-100">
                            {opt.icon} {opt.label}
                          </option>
                        ))}
                      </select>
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
                    {/* Inline Custom Tags Editor */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <Tag className="h-3 w-3 text-amber-400 shrink-0" />
                      {(selectedSession.tags || []).map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-200"
                        >
                          <span>#{t}</span>
                          <button
                            type="button"
                            onClick={() => void handleToggleTagOnSelected(t)}
                            className="text-amber-300/70 hover:text-white cursor-pointer"
                            title={`Remove #${t}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (tagDraft.trim()) {
                            void handleToggleTagOnSelected(tagDraft);
                            setTagDraft('');
                          }
                        }}
                        className="inline-flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={tagDraft}
                          onChange={(e) => setTagDraft(e.target.value)}
                          placeholder="+ Add tag (Enter)..."
                          className="w-32 px-2 py-0.5 rounded-full bg-[#0A0A0D] border border-zinc-800 focus:border-amber-500/50 text-[10px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none"
                        />
                      </form>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleToggleCompleted}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        selectedSession.status_flags?.completed
                          ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50 hover:bg-emerald-500/30'
                          : 'bg-rose-500/20 text-rose-200 border-rose-400/50 hover:bg-rose-500/30'
                      }`}
                      title="Toggle Complete (Green) vs Incomplete / In Progress (Red) — syncs to Master Google Doc!"
                    >
                      <span>{selectedSession.status_flags?.completed ? '🟢 Complete' : '🔴 Incomplete'}</span>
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

                {/* Quick External Links Row (Google Doc / Elentra / Silent Vivaldi Grab / Capture Window / Panopto) */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {selectedSession.elentra_url && (
                    <button
                      type="button"
                      disabled={vivaldi.isRunning}
                      onClick={() => {
                        if (!vivaldi.extensionConnected) {
                          setGrabWeekInitialNum(selectedSession.week_number || 1);
                          setGrabWeekModalOpen(true);
                          return;
                        }
                        vivaldi.grabSession(selectedSession);
                      }}
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-gradient-to-r from-emerald-500/25 to-cyan-500/20 text-emerald-100 border border-emerald-400/50 hover:from-emerald-500/35 hover:to-cyan-500/30 disabled:opacity-45 cursor-pointer"
                      title="Silently grab slides, Mini-Text notes, Module Text & Panopto captions via Vivaldi (0 AI quota)"
                    >
                      <Zap className="h-3 w-3 text-emerald-300" />
                      <span>{vivaldi.isRunning ? 'Grabbing...' : 'Grab Files & Panopto (0 Quota)'}</span>
                    </button>
                  )}
                  {selectedSession.gdoc_url && (
                    <a
                      href={selectedSession.gdoc_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-100 border border-cyan-400/45 hover:bg-cyan-500/30"
                      title={
                        selectedSession.gdoc_url.includes('#heading=')
                          ? 'Open exact note heading inside Google Docs (new window)'
                          : 'Open this Week tab in Google Docs (new window)'
                      }
                    >
                      <ExternalLink className="h-3 w-3 text-cyan-300" />
                      <span>
                        {selectedSession.gdoc_url.includes('#heading=') ? 'Open Note in Google Doc ↗' : 'Open Week in Google Doc ↗'}
                      </span>
                    </a>
                  )}
                  {typeof window !== 'undefined' && window.kevinDesktop?.openModuleCaptureWindow && (
                    <button
                      onClick={() => void handleOpenCaptureWindow(selectedSession)}
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-gradient-to-r from-emerald-500/20 to-cyan-500/20 text-emerald-200 border border-emerald-500/40 hover:from-emerald-500/30 hover:to-cyan-500/30 cursor-pointer"
                      title="Opens Elentra/Module inside Kevin-OS Desktop with pinned Capture Module Text+PDF, Grab Panopto Captions & Auto-Download toolbar"
                    >
                      <FolderSync className="h-3 w-3 text-emerald-300" />
                      <span>Open Module Capture Window</span>
                    </button>
                  )}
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
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => {
                        setPanoptoPasteOpen((v) => !v);
                        setDriveLinkOpen(false);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-violet-500/15 text-violet-200 border border-violet-500/35 hover:bg-violet-500/25 transition cursor-pointer"
                    >
                      <Video className="h-3.5 w-3.5 text-violet-300" />
                      <span>Paste Panopto Captions</span>
                    </button>
                    <button
                      onClick={() => {
                        setDriveLinkOpen((v) => !v);
                        setPanoptoPasteOpen(false);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-zinc-200 border border-zinc-700 hover:border-cyan-500/50 transition cursor-pointer"
                    >
                      <Link2 className="h-3.5 w-3.5 text-cyan-400" />
                      <span>Link Google Drive File</span>
                    </button>
                  </div>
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

                {/* Inline Paste Panopto Captions Form (handles copy-pasted timestamps like 0:04 ...) */}
                {panoptoPasteOpen && (
                  <div className="p-3.5 rounded-xl bg-[#0A0A0D] border border-violet-500/35 space-y-2.5">
                    <div className="text-xs font-semibold text-violet-200">
                      Paste Copy-Pasted Panopto Captions (With Timestamps)
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      Copy straight from Panopto&apos;s Captions sidebar and paste below — Kevin-OS parses timestamps (<code>0:04</code>, <code>12:35</code>, <code>1:02:10</code>) into clickable jump segments &amp; indexes them into your Clerkship Vault!
                    </p>
                    <textarea
                      rows={5}
                      value={panoptoPasteText}
                      onChange={(e) => setPanoptoPasteText(e.target.value)}
                      placeholder={'0:04\nWelcome everyone to today\'s lecture on ECGs...\n0:18\nLet\'s start with the normal P wave...'}
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleSavePastedPanoptoCaptions}
                        disabled={savingPanoptoPaste || !panoptoPasteText.trim()}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-violet-500/25 text-violet-100 border border-violet-500/45 hover:bg-violet-500/35 disabled:opacity-50 cursor-pointer"
                      >
                        {savingPanoptoPaste ? 'Parsing & Indexing...' : 'Save & Index Captions'}
                      </button>
                      <button
                        onClick={() => setPanoptoPasteOpen(false)}
                        className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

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
                            <div
                              className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                mat.file_type === 'reading'
                                  ? 'bg-amber-500/10 border-amber-500/30'
                                  : mat.file_type === 'module_txt'
                                  ? 'bg-indigo-500/15 border-indigo-500/35'
                                  : mat.file_type === 'transcript_srt' || mat.file_type === 'transcript_txt'
                                  ? 'bg-violet-500/15 border-violet-500/35'
                                  : mat.file_type === 'handout' || mat.file_type === 'docx'
                                  ? 'bg-sky-500/10 border-sky-500/30'
                                  : 'bg-cyan-500/10 border-cyan-500/25'
                              }`}
                            >
                              {mat.file_type === 'pptx' ? (
                                <FileSpreadsheet className="h-4 w-4 text-amber-300" />
                              ) : mat.file_type === 'transcript_srt' || mat.file_type === 'transcript_txt' ? (
                                <Video className="h-4 w-4 text-violet-300" />
                              ) : mat.file_type === 'module_txt' ? (
                                <BookOpen className="h-4 w-4 text-indigo-300" />
                              ) : mat.file_type === 'reading' ? (
                                <FileText className="h-4 w-4 text-amber-300" />
                              ) : (
                                <FileText className="h-4 w-4 text-cyan-300" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white truncate">
                                {mat.file_name}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-400 mt-0.5">
                                <span
                                  className={`uppercase font-mono font-semibold ${
                                    mat.file_type === 'reading'
                                      ? 'text-amber-300'
                                      : mat.file_type === 'module_txt'
                                      ? 'text-indigo-300'
                                      : mat.file_type === 'transcript_srt' || mat.file_type === 'transcript_txt'
                                      ? 'text-violet-300'
                                      : mat.file_type === 'handout' || mat.file_type === 'docx'
                                      ? 'text-sky-300'
                                      : 'text-cyan-300/90'
                                  }`}
                                >
                                  {mat.file_type === 'module_txt'
                                    ? 'MODULE TXT'
                                    : mat.file_type === 'reading'
                                    ? 'READING / CASE'
                                    : mat.file_type === 'handout'
                                    ? 'NOTES / HANDOUT'
                                    : mat.file_type.replace('_', ' ')}
                                </span>
                                {slidesCount > 0 && (
                                  <span>
                                    {slidesCount} {mat.file_type === 'reading' ? 'pages' : 'slides/pages'}
                                  </span>
                                )}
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
                            {(openUrl || mat.gdrive_file_id) && (
                              <a
                                href={`/api/school/materials/file?id=${encodeURIComponent(mat.id)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-emerald-500/15 text-emerald-200 border border-emerald-500/35 hover:bg-emerald-500/25"
                                title="View original PDF/file natively on PC or iPhone (no Google cookie wall)"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>View File</span>
                              </a>
                            )}
                            {openUrl && (
                              <a
                                href={openUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-indigo-500/15 text-indigo-200 border border-indigo-500/35 hover:bg-indigo-500/25"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Drive</span>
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
                              type="button"
                              onClick={() => setReassignMaterial(mat)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/35 hover:bg-amber-500/25 transition cursor-pointer"
                              title="Move/reassign this file to a different lecture or module card"
                            >
                              <ArrowLeftRight className="h-3 w-3" />
                              <span>Move</span>
                            </button>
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

              {/* Live Master Semester Google Doc + Coupled Anki Card */}
              <div className="bg-gradient-to-r from-indigo-500/10 via-cyan-500/10 to-rose-500/10 border border-cyan-500/25 rounded-2xl p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-cyan-300" />
                    <span>Google Doc Pre-Written Notes & Coupled Anki Audit</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-200 border border-cyan-500/30 font-mono">
                    {selectedSession.block_name} → Week {selectedSession.week_number || 1}
                  </span>
                </div>

                <p className="text-xs text-zinc-300 leading-relaxed">
                  Writes slide-aligned notes (or DSSG/ISGL answers) under{' '}
                  <code className="text-cyan-300 bg-zinc-900 px-1.5 py-0.5 rounded">
                    {formatSessionDocHeadingTitle(
                      selectedSession.title.slice(0, 48),
                      selectedSession.category,
                      Boolean(selectedSession.status_flags?.completed)
                    )}
                  </code>{' '}
                  inside your cumulative Semester Google Doc (black text — highlight actually-discussed content in{' '}
                  <span className="text-rose-400 font-semibold">RED</span> during class so Kevin-OS prioritizes it for Anki & NotebookLM).
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={coupleAnkiOnWrite}
                      onChange={(e) => setCoupleAnkiOnWrite(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-900 accent-cyan-400"
                    />
                    <span>
                      {isOnlineModuleSession(selectedSession)
                        ? 'Pass 1: Audit in-house Anki deck now (Online Module)'
                        : 'Pass 1: Audit Anki on pre-write (unchecked by default — wait for Pass 2 after adding your class notes/edits)'}
                    </span>
                  </label>
                  <input
                    type="text"
                    value={ankiDeckHint}
                    onChange={(e) => setAnkiDeckHint(e.target.value)}
                    placeholder="Deck filter (e.g. PoM, CLim, Daniel Li)"
                    className="bg-[#0A0A0D] border border-zinc-700 rounded-lg px-2.5 py-1 text-[11px] text-white w-52"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleWriteSessionToGdoc}
                    disabled={writingGdoc}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-gradient-to-r from-cyan-500 to-indigo-500 text-white hover:from-cyan-400 hover:to-indigo-400 transition disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className={`h-3.5 w-3.5 ${writingGdoc ? 'animate-spin' : ''}`} />
                    <span>
                      {writingGdoc
                        ? 'Writing to Google Doc...'
                        : coupleAnkiOnWrite
                        ? 'Pass 1: Pre-Write to Google Doc + Audit Anki'
                        : 'Pass 1: Pre-Write to Google Doc'}
                    </span>
                  </button>

                  {(legacyNotebook?.user_notes_markdown || selectedSession.status_flags?.notes_ready) && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteSessionGdocNote()}
                      disabled={deletingGdocNote || writingGdoc}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-500/15 text-rose-200 border border-rose-500/40 hover:bg-rose-500/25 transition disabled:opacity-50 cursor-pointer"
                      title="Delete this pre-written note from Kevin-OS & Google Docs so you can rewrite fresh"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{deletingGdocNote ? 'Deleting...' : 'Delete Note'}</span>
                    </button>
                  )}

                  {activeMasterDoc && (
                    <button
                      onClick={() =>
                        void handleAuditAnkiFromRed({
                          sessionId: selectedSession.id,
                          blockName: selectedSession.block_name,
                          weekNumber: selectedSession.week_number || undefined,
                        })
                      }
                      disabled={auditingRedAnki}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-violet-500/20 text-violet-100 border border-violet-500/40 hover:bg-violet-500/30 transition disabled:opacity-50 cursor-pointer"
                      title="Reads ALL your edited notes (black + optional red) & slides, prioritizes concepts that recur across your content, and stages an FSRS-safe 4-Way Smart Diff (Edit · Unsuspend · Gap Cards · Outdated Suspend/Delete) into Approval Inbox"
                    >
                      <Brain className={`h-3.5 w-3.5 text-violet-300 ${auditingRedAnki ? 'animate-spin' : ''}`} />
                      <span>
                        {auditingRedAnki
                          ? 'Running Smart Anki Diff...'
                          : 'Pass 2: Sync Notes & Edits → Smart Anki Diff'}
                      </span>
                    </button>
                  )}

                  {legacyNotebook?.md_mirror_path && /^https?:\/\//i.test(legacyNotebook.md_mirror_path) && (
                    <a
                      href={legacyNotebook.md_mirror_path}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-emerald-500/15 text-emerald-200 border border-emerald-500/35 hover:bg-emerald-500/25"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Jump to This Lecture in Google Doc</span>
                    </a>
                  )}

                  {activeMasterDoc && (
                    <button
                      onClick={() =>
                        void handleExportNotebookLm({
                          blockName: selectedSession.block_name,
                          weekNumber: selectedSession.week_number || undefined,
                        })
                      }
                      disabled={exportingNlm}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-zinc-900 text-zinc-200 border border-zinc-700 hover:border-cyan-500/40 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5 text-cyan-400" />
                      <span>Export Week {selectedSession.week_number || 1} for NotebookLM</span>
                    </button>
                  )}
                </div>

                {/* Red-Highlighted Discussed-in-Class Callout (Populated automatically on Google Doc Sync!) */}
                {Array.isArray(
                  (legacyNotebook?.ai_generated_json as Record<string, unknown> | undefined)
                    ?.discussed_in_class_red
                ) &&
                  (
                    (legacyNotebook?.ai_generated_json as Record<string, unknown>)
                      .discussed_in_class_red as string[]
                  ).length > 0 && (
                    <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-rose-200 flex items-center gap-1.5">
                          <Flame className="h-3.5 w-3.5 text-rose-400" />
                          High-Importance Red Highlights (Discussed in Class)
                        </span>
                        <button
                          onClick={() =>
                            void handleAuditAnkiFromRed({
                              blockName: selectedSession.block_name,
                              weekNumber: selectedSession.week_number || undefined,
                            })
                          }
                          disabled={auditingRedAnki}
                          className="text-[11px] px-2 py-0.5 rounded bg-rose-500/20 text-rose-100 border border-rose-500/40 hover:bg-rose-500/30 cursor-pointer"
                        >
                          Make Priority Anki Cards
                        </button>
                      </div>
                      <ul className="space-y-1 text-xs text-rose-100/90 list-disc pl-4">
                        {(
                          (legacyNotebook?.ai_generated_json as Record<string, unknown>)
                            .discussed_in_class_red as string[]
                        )
                          .slice(0, 12)
                          .map((pt, i) => (
                            <li key={i}>{pt}</li>
                          ))}
                      </ul>
                    </div>
                  )}

                {legacyNotebook && (
                  <div className="pt-1">
                    <button
                      onClick={() => setShowLegacyNotes((v) => !v)}
                      className="text-[11px] text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
                    >
                      {showLegacyNotes ? 'Hide synced notes preview' : 'Preview synced Google Doc notes for this session'}
                    </button>
                    {showLegacyNotes && (
                      <div className="mt-2 p-3 rounded-xl bg-[#0A0A0D] border border-zinc-800 text-xs text-zinc-300 space-y-2 max-h-72 overflow-y-auto">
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
                    {SESSION_CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.icon} {opt.label}
                      </option>
                    ))}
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

      {/* Compile Resources for the Week Modal (Elentra SSO Crawler + Pre-Write Verification) */}
      {compileModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#121218] border border-emerald-500/35 rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Download className="h-4 w-4 text-emerald-400" />
                  Compile Elentra Resources for the Week
                </h3>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Opens each checked module, lecture, DSSG, and ISGL on Elentra, downloads all attached PDFs/PPTXs/DOCXs &amp; Panopto captions to Drive, and attaches them to your Kevin-OS cards for verification <strong>before</strong> you pre-write Google Doc notes.
                </p>
              </div>
              <button
                onClick={() => !compilingWeek && setCompileModalOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              {/* Week Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-1 min-w-[240px]">
                  <label className="text-xs text-zinc-400 shrink-0">Target Week:</label>
                  <select
                    value={activeCompileWeekGroup?.key || ''}
                    disabled={compilingWeek}
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      setCompileWeekKey(nextKey);
                      const grp = weekGroups.find((g) => g.key === nextKey);
                      if (grp) {
                        setCompileSelectedIds(
                          new Set(
                            grp.items
                              .filter((s) => !/optional office hours|town hall|mission statement/i.test(s.title))
                              .map((s) => s.id)
                          )
                        );
                      }
                      setCompileResults(null);
                      setCompileError(null);
                    }}
                    className="flex-1 bg-[#0A0A0D] border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    {weekGroups.map((g) => (
                      <option key={g.key} value={g.key}>
                        {g.semesterLabel} · Week {g.weekNumber} ({g.weekRange}) — {g.blockCodes.join('/')} ({g.items.length} items)
                      </option>
                    ))}
                  </select>
                </div>

                {activeCompileWeekGroup && !compilingWeek && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      onClick={() =>
                        setCompileSelectedIds(new Set(activeCompileWeekGroup.items.map((s) => s.id)))
                      }
                      className="text-cyan-300 hover:text-cyan-200 cursor-pointer"
                    >
                      Select all
                    </button>
                    <span className="text-zinc-600">·</span>
                    <button
                      onClick={() => setCompileSelectedIds(new Set())}
                      className="text-zinc-400 hover:text-white cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {typeof window !== 'undefined' && !window.kevinDesktop?.isDesktop && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
                  <strong>Desktop Companion Required for Auto-Download:</strong> Automated Elentra SSO crawling uses your local persistent Western session inside <strong>Kevin-OS Desktop</strong> (<code>start-desktop.bat</code>). From a regular browser, you can still click the direct Elentra links below and drag-and-drop files onto each card.
                </div>
              )}

              {compileError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200">
                  ⚠️ {compileError}
                </div>
              )}

              {/* Live Progress Bar while Crawling Elentra */}
              {compilingWeek && compileProgress && (
                <div className="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/30 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-cyan-200 flex items-center gap-2">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {compileProgress.index}/{compileProgress.total} — {compileProgress.sessionTitle}
                    </span>
                    <span className="font-mono text-[11px] text-cyan-300">
                      {Math.round(
                        (compileProgress.index / Math.max(1, compileProgress.total)) * 100
                      )}
                      %
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-400 to-cyan-400 transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((compileProgress.index / Math.max(1, compileProgress.total)) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-zinc-300">{compileProgress.detail}</p>
                </div>
              )}

              {/* Post-Compile Verification Checklist (Review every downloaded file before pre-writing!) */}
              {compileResults ? (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-emerald-200 font-semibold">
                      ✅ Compiled {compileResults.pulledFilesCount} file(s) &amp;{' '}
                      {compileResults.pulledCaptionsCount} Panopto transcript(s) — verify below before pre-writing Google Doc notes!
                    </span>
                    <button
                      onClick={() => setCompileResults(null)}
                      className="text-[11px] text-cyan-300 underline cursor-pointer"
                    >
                      Run another week
                    </button>
                  </div>

                  <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
                    {compileResults.sessionResults.map((sr, i) => {
                      const ok = sr.status === 'downloaded';
                      return (
                        <div
                          key={sr.sessionId || i}
                          className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                            ok
                              ? 'bg-emerald-500/5 border-emerald-500/30'
                              : 'bg-[#0A0A0D] border-zinc-800'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-white">
                              {ok ? '✅' : sr.status === 'error' ? '❌' : '⏳'} {sr.sessionTitle}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {sr.elentraUrl && (
                                <a
                                  href={sr.elentraUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[11px] px-2 py-0.5 rounded bg-zinc-900 text-cyan-300 border border-zinc-700 hover:border-cyan-500/40"
                                >
                                  Elentra ↗
                                </a>
                              )}
                              {sr.sessionId && (
                                <button
                                  onClick={() => {
                                    const match = sessions.find((s) => s.id === sr.sessionId);
                                    if (match) {
                                      setCompileModalOpen(false);
                                      void loadSessionDetail(match);
                                    }
                                  }}
                                  className="text-[11px] px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-200 border border-cyan-500/35 hover:bg-cyan-500/25 cursor-pointer"
                                >
                                  Inspect Card →
                                </button>
                              )}
                              {sr.sessionId &&
                                typeof window !== 'undefined' &&
                                window.kevinDesktop?.openModuleCaptureWindow && (
                                  <button
                                    onClick={() => {
                                      const match = sessions.find((s) => s.id === sr.sessionId);
                                      if (match) void handleOpenCaptureWindow(match);
                                    }}
                                    className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-200 border border-emerald-500/35 hover:bg-emerald-500/25 cursor-pointer"
                                  >
                                    Capture Window
                                  </button>
                                )}
                            </div>
                          </div>

                          {sr.filesDownloaded.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {sr.filesDownloaded.map((fd, fi) => (
                                <span
                                  key={fi}
                                  className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-200 border border-emerald-500/30"
                                >
                                  <Paperclip className="h-2.5 w-2.5" />
                                  {fd.fileName}
                                  {fd.slideCount ? ` (${fd.slideCount} slides)` : ''}
                                </span>
                              ))}
                              {sr.captionsDownloaded > 0 && (
                                <span className="text-[10px] px-2 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-500/30">
                                  🎥 {sr.captionsDownloaded} Panopto .srt
                                </span>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-zinc-400">{sr.note}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* Pre-Compile Session Selection Checklist */
                activeCompileWeekGroup && (
                  <div className="space-y-1.5 max-h-[45vh] overflow-y-auto pr-1">
                    {activeCompileWeekGroup.items.map((sess) => {
                      const checked = compileSelectedIds.has(sess.id);
                      const cat = CATEGORY_BADGES[sess.category] || CATEGORY_BADGES.lecture;
                      return (
                        <label
                          key={sess.id}
                          className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-[#0A0A0D] border border-zinc-800 hover:border-zinc-700 text-xs cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={compilingWeek}
                              onChange={() =>
                                setCompileSelectedIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(sess.id)) next.delete(sess.id);
                                  else next.add(sess.id);
                                  return next;
                                })
                              }
                              className="accent-emerald-400"
                            />
                            <div className="min-w-0">
                              <div className="text-zinc-100 font-medium truncate flex items-center gap-1.5">
                                <span>{sess.status_flags?.completed ? '🟢' : '🔴'}</span>
                                <span className="truncate">{sess.title}</span>
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <span className={`text-[10px] px-1.5 py-0.2 rounded border ${getSessionCategoryMeta(sess.category).badgeClass}`}>
                                  {getSessionCategoryMeta(sess.category).icon} {getSessionCategoryMeta(sess.category).label}
                                </span>
                                <span className="text-[10px] text-zinc-500">
                                  {formatDateShort(sess.session_date)}
                                </span>
                                {(sess.material_count || 0) > 0 && (
                                  <span className="text-[10px] text-emerald-300 font-mono">
                                    📎 {sess.material_count} already attached
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          {sess.elentra_url && (
                            <a
                              href={sess.elentra_url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-[10px] px-2 py-1 rounded bg-zinc-900 text-cyan-300 border border-zinc-700 hover:border-cyan-500/40 shrink-0"
                            >
                              Elentra ↗
                            </a>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-zinc-800 flex items-center justify-between gap-2 bg-[#0E0E14]">
              <span className="text-[11px] text-zinc-400">
                {compileSelectedIds.size} session(s) selected · Saves to OneDrive/Drive + Kevin-OS cards (does not pre-write Google Doc notes yet)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCompileModalOpen(false)}
                  disabled={compilingWeek}
                  className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
                >
                  Close
                </button>
                {!compileResults && (
                  <button
                    onClick={handleRunCompileWeekResources}
                    disabled={compilingWeek || compileSelectedIds.size === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-emerald-500 to-cyan-500 text-black hover:from-emerald-400 hover:to-cyan-400 disabled:opacity-50 cursor-pointer"
                  >
                    <Download className={`h-3.5 w-3.5 ${compilingWeek ? 'animate-bounce' : ''}`} />
                    <span>
                      {compilingWeek
                        ? 'Compiling from Elentra...'
                        : `Compile ${compileSelectedIds.size} Session(s)`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Connect Google Docs & Drive One-Time OAuth Modal */}
      {gdocConnectModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#121218] border border-zinc-800 rounded-2xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-cyan-400" />
                Connect Google Docs & Google Drive (One-Time)
              </h3>
              <button
                onClick={() => setGdocConnectModalOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ol className="text-xs text-zinc-300 space-y-2 list-decimal pl-4 leading-relaxed">
              <li>
                Click{' '}
                {gdocAuthUrl ? (
                  <a
                    href={gdocAuthUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-cyan-300 underline font-semibold hover:text-cyan-200"
                  >
                    Authorize Kevin-OS for Google Docs &amp; Drive ↗
                  </a>
                ) : (
                  <span className="text-amber-300">Google OAuth client not configured</span>
                )}{' '}
                and sign in with <strong className="text-white">24ktkn@gmail.com</strong>.
              </li>
              <li>
                After clicking Approve, copy the full redirect URL (containing <code className="text-cyan-300">code=...</code>) from your browser address bar and paste it below:
              </li>
            </ol>
            <input
              type="text"
              value={gdocTokenInput}
              onChange={(e) => setGdocTokenInput(e.target.value)}
              placeholder="Paste redirect URL (https://developers.google.com/oauthplayground/?code=...) or Refresh Token"
              className="w-full bg-[#0A0A0D] border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setGdocConnectModalOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConnectGdoc}
                disabled={connectingGdoc || !gdocTokenInput.trim()}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500 text-black hover:bg-cyan-400 disabled:opacity-50 cursor-pointer"
              >
                {connectingGdoc ? 'Connecting...' : 'Save & Connect'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reassign / Move File to Another Lecture or Module Modal */}
      <ReassignMaterialModal
        material={reassignMaterial}
        currentSession={selectedSession}
        sessions={sessions}
        onClose={() => setReassignMaterial(null)}
        onMoved={(targetSess) => {
          const movedId = reassignMaterial?.id;
          const movedName = reassignMaterial?.file_name || 'File';
          if (movedId) {
            setMaterials((prev) => prev.filter((m) => m.id !== movedId));
            if (previewMaterialId === movedId) setPreviewMaterialId(null);
            setSessions((prev) =>
              prev.map((s) => {
                if (selectedSession && s.id === selectedSession.id) {
                  return { ...s, material_count: Math.max(0, (s.material_count || 1) - 1) };
                }
                if (s.id === targetSess.id) {
                  return { ...s, material_count: (s.material_count || 0) + 1 };
                }
                return s;
              })
            );
          }
          setStatusMsg(
            `Moved "${movedName}" → ${targetSess.block_short_code || ''} ${
              targetSess.week_number ? `Wk ${targetSess.week_number}` : ''
            } · ${targetSess.title}`
          );
        }}
      />

      {/* Silent Vivaldi Whole-Week Grab Modal */}
      <GrabWeekModal
        open={grabWeekModalOpen}
        onClose={() => setGrabWeekModalOpen(false)}
        sessions={semesterSessions}
        initialWeekNumber={grabWeekInitialNum}
        extensionConnected={vivaldi.extensionConnected}
        extensionVersion={vivaldi.extensionVersion}
        isRunning={vivaldi.isRunning}
        onStartGrabWeek={(selected, weekLabel, semTerm) => {
          vivaldi.grabWeek(selected, weekLabel, semTerm);
        }}
        onRefreshSessions={() => void loadSessions()}
      />

      {/* Floating Real-Time Grab Progress Tracker */}
      <VivaldiGrabberLivePanel
        visible={vivaldi.trackerVisible}
        grabState={vivaldi.grabState}
        extensionVersion={vivaldi.extensionVersion}
        onPause={vivaldi.pauseGrab}
        onResume={vivaldi.resumeGrab}
        onStop={vivaldi.stopGrab}
        onDismiss={vivaldi.dismissTracker}
        onOpenFolder={vivaldi.openFolder}
      />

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
