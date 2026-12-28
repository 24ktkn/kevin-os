'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Bold,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Filter,
  Heading2,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Laptop,
  List,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Video,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEDICATED_WORKSPACE_TABS,
  SESSION_CATEGORY_OPTIONS,
  getBlockReviewTabTitle,
  getSessionCategoryMeta,
  isAnatomySession,
  isOnlineModuleSession,
  isTimedAnatomyModule,
  sessionMatchesCategoryFilter,
} from '@/lib/schulich-curriculum';
import type {
  CurriculumSessionCategory,
  SchoolBlock,
  SchoolMaterial,
  SchoolSession,
  SlideAsset,
  TranscriptSegment,
} from '@/types/school';
import type { WorkspaceSearchHit } from '@/app/api/school/workspace/search/route';
import ReassignMaterialModal from './ReassignMaterialModal';
import RichNoteEditor, { RichFormatAction, RichNoteEditorHandle } from './RichNoteEditor';
import { stripLeadingLinksHeader } from '@/lib/note-markdown-utils';
import { useVivaldiGrabberBridge } from '@/hooks/useVivaldiGrabberBridge';
import { GrabWeekModal, VivaldiGrabberLivePanel } from './VivaldiGrabberLivePanel';

interface NotebookWorkspaceTabProps {
  initialSessionId?: string;
  headerCompact?: boolean;
  onJumpToAnkiInbox?: () => void;
}

const BLOCK_COLORS: Record<string, string> = {
  Cardio: '#f43f5e',
  Resp: '#06b6d4',
  GI: '#f59e0b',
  GU: '#10b981',
  Review: '#8b5cf6',
  B1: '#06b6d4',
  B2: '#8b5cf6',
  B3: '#ec4899',
  B4: '#14b8a6',
  FoM: '#6366f1',
  Heme: '#ec4899',
  'I&I': '#14b8a6',
};

const LAYOUT_STORAGE_KEY = 'kevin_os_onenote_workspace_layout_v1';

const SUGGESTED_CUSTOM_TAGS = [
  'High-Yield',
  'Exam Focus',
  'Re-watch',
  'Needs Anki',
  'Pharm',
  'Path',
  'Clinical Pearl',
  'PT1',
  'PT2',
  'PT3',
];

function getDriveViewUrl(mat: SchoolMaterial | null): string {
  if (!mat) return '';
  if (mat.gdrive_file_id) {
    if (/^https?:\/\//i.test(mat.gdrive_file_id)) return mat.gdrive_file_id;
    return `https://drive.google.com/file/d/${mat.gdrive_file_id}/view`;
  }
  return '';
}

function getDirectFileStreamUrl(mat: SchoolMaterial | null): string {
  if (!mat) return '';
  if (mat.gdrive_file_id || (mat.local_path && /^https?:\/\//i.test(mat.local_path))) {
    return `/api/school/materials/file?id=${encodeURIComponent(mat.id)}`;
  }
  return '';
}

function getEmbeddableFileUrl(mat: SchoolMaterial | null): string {
  if (!mat) return '';
  if (mat.gdrive_file_id) {
    if (/^https?:\/\//i.test(mat.gdrive_file_id)) {
      const m = mat.gdrive_file_id.match(/\/d\/([a-zA-Z0-9_-]+)/i);
      return m ? `https://drive.google.com/file/d/${m[1]}/preview` : mat.gdrive_file_id;
    }
    return `https://drive.google.com/file/d/${mat.gdrive_file_id}/preview`;
  }
  if (mat.local_path && /^https?:\/\//i.test(mat.local_path)) {
    return mat.local_path;
  }
  return '';
}

function renderHighlightedSnippet(text: string, query: string): React.ReactNode {
  if (!query.trim()) return text;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return parts.map((p, idx) =>
    p.toLowerCase() === query.trim().toLowerCase() ? (
      <mark key={idx} className="bg-amber-400/35 text-amber-100 px-0.5 rounded">
        {p}
      </mark>
    ) : (
      <React.Fragment key={idx}>{p}</React.Fragment>
    )
  );
}

/**
 * Renders Kevin's Google Doc notes in Maggie's Med Notes aesthetic:
 * - Obsidian/Maggie callout boxes (> [!check], > [!tip], > [!warning], > [!info])
 * - Responsive Markdown comparison tables (| Col | Col |)
 * - H1..H4/H6 headings, nested bullets, <red>...</red> highlights, <mark> highlights
 * - Clickable [Slide N] jump chips & inline embedded slide diagrams / photos!
 */
function renderAnnotatedNotesPreview(
  md: string,
  onClickSlideRef: (slideNum: number) => void,
  onZoomImage?: (img: { url: string; alt: string }) => void,
  onRemoveImageLine?: (rawLine: string) => void
): React.ReactNode {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');

  const renderInline = (raw: string, keyPfx: string): React.ReactNode => {
    const tokens = raw.split(
      /(<red>[\s\S]+?<\/red>|<mark[^>]*>[\s\S]+?<\/mark>|\*\*[^*]+\*\*|\*[^*]+\*|\[Slide\s+\d+\]|\[[^\]]+\]\(https?:\/\/[^)]+\))/gi
    );
    return tokens.map((tok, idx) => {
      if (/^<red>[\s\S]+<\/red>$/i.test(tok)) {
        const inner = tok.replace(/^<red>|<\/red>$/gi, '');
        return (
          <span
            key={`${keyPfx}-${idx}`}
            className="text-rose-400 bg-rose-500/12 border-b border-rose-500/50 px-1 rounded font-medium"
            title="Marked RED — Discussed in Class (Priority #1)"
          >
            {renderInline(inner, `${keyPfx}-r-${idx}`)}
          </span>
        );
      }
      if (/^<mark[^>]*>[\s\S]+<\/mark>$/i.test(tok)) {
        const inner = tok.replace(/^<mark[^>]*>|<\/mark>$/gi, '');
        const isRedMark = /hltr-red/i.test(tok);
        const isGreenMark = /hltr-green/i.test(tok);
        const isBlueMark = /hltr-blue/i.test(tok);
        const cls = isRedMark
          ? 'bg-rose-500/20 text-rose-200 px-1 rounded'
          : isGreenMark
          ? 'bg-emerald-500/20 text-emerald-200 px-1 rounded'
          : isBlueMark
          ? 'bg-cyan-500/20 text-cyan-200 px-1 rounded'
          : 'bg-amber-400/25 text-amber-100 px-1 rounded';
        return (
          <span key={`${keyPfx}-${idx}`} className={cls}>
            {renderInline(inner, `${keyPfx}-m-${idx}`)}
          </span>
        );
      }
      if (tok.startsWith('**') && tok.endsWith('**')) {
        return (
          <strong key={`${keyPfx}-${idx}`} className="text-white font-semibold">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        return (
          <em key={`${keyPfx}-${idx}`} className="text-zinc-300 italic">
            {tok.slice(1, -1)}
          </em>
        );
      }
      const slMatch = tok.match(/^\[Slide\s+(\d+)\]$/i);
      if (slMatch) {
        const n = parseInt(slMatch[1], 10);
        return (
          <button
            key={`${keyPfx}-${idx}`}
            type="button"
            onClick={() => onClickSlideRef(n)}
            className="inline-flex items-center px-1.5 py-0.2 mx-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-mono text-[10px] font-semibold cursor-pointer"
            title={`Jump to Slide ${n}`}
          >
            Slide {n}
          </button>
        );
      }
      const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      if (linkMatch) {
        return (
          <a
            key={`${keyPfx}-${idx}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="text-cyan-300 underline hover:text-cyan-200"
          >
            {linkMatch[1]}
          </a>
        );
      }
      return <React.Fragment key={`${keyPfx}-${idx}`}>{tok}</React.Fragment>;
    });
  };

  const renderEmbeddedImage = (alt: string, url: string, trimmedRaw: string, key: string) => (
    <div
      key={key}
      className="my-2.5 rounded-xl bg-[#13141F] border border-zinc-800/90 overflow-hidden shadow-md group"
    >
      <div className="px-3 py-1.5 bg-[#171826] border-b border-zinc-800/80 flex items-center justify-between gap-2 text-[10px]">
        <span className="text-cyan-300 font-semibold truncate flex items-center gap-1.5">
          <ImageIcon className="h-3 w-3 shrink-0" />
          <span className="truncate">{alt}</span>
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {onZoomImage && (
            <button
              type="button"
              onClick={() => onZoomImage({ url, alt })}
              className="text-zinc-400 hover:text-white cursor-pointer"
              title="Expand full-size"
            >
              Zoom
            </button>
          )}
          {onRemoveImageLine && (
            <button
              type="button"
              onClick={() => onRemoveImageLine(trimmedRaw)}
              className="text-rose-400/80 hover:text-rose-200 cursor-pointer"
              title="Remove this image from note"
            >
              × Remove
            </button>
          )}
        </div>
      </div>
      <div className="bg-white/95 p-1 flex justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={alt}
          onClick={() => onZoomImage?.({ url, alt })}
          className="max-h-[420px] w-auto max-w-full rounded object-contain cursor-zoom-in"
          loading="lazy"
        />
      </div>
    </div>
  );

  const CALLOUT_STYLES: Record<string, { icon: string; box: string; title: string; label: string }> = {
    check: {
      icon: '✅',
      label: 'Objectives',
      box: 'bg-emerald-500/8 border-emerald-500/35 border-l-emerald-400',
      title: 'text-emerald-200',
    },
    tip: {
      icon: '💡',
      label: 'Key Distinction',
      box: 'bg-cyan-500/8 border-cyan-500/35 border-l-cyan-400',
      title: 'text-cyan-200',
    },
    warning: {
      icon: '⚠️',
      label: 'Clinical Warning',
      box: 'bg-amber-500/10 border-amber-500/40 border-l-rose-400',
      title: 'text-amber-200',
    },
    info: {
      icon: '🩺',
      label: 'Clinical Relevance',
      box: 'bg-indigo-500/10 border-indigo-500/35 border-l-indigo-400',
      title: 'text-indigo-200',
    },
  };

  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      blocks.push(<div key={`sp-${i}`} className="h-1.5" />);
      i += 1;
      continue;
    }

    // 1. Obsidian / Maggie-style Callout Block (> [!tip] Title ... > body)
    const calloutStart = trimmed.match(
      /^>\s*\[!(check|tip|warning|caution|important|info|note|clinical|danger)\]\s*(.*)$/i
    );
    if (calloutStart) {
      const rawKind = calloutStart[1].toLowerCase();
      const kind =
        rawKind === 'caution' || rawKind === 'danger' || rawKind === 'important'
          ? 'warning'
          : rawKind === 'note' || rawKind === 'clinical'
          ? 'info'
          : rawKind;
      const st = CALLOUT_STYLES[kind] || CALLOUT_STYLES.info;
      const title = (calloutStart[2] || st.label).trim();
      const startIdx = i;
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }

      blocks.push(
        <div
          key={`co-${startIdx}`}
          className={`my-2 rounded-xl border border-l-4 px-3.5 py-2.5 space-y-1.5 ${st.box}`}
        >
          <div className={`text-xs font-bold flex items-center gap-1.5 ${st.title}`}>
            <span>{st.icon}</span>
            <span>{renderInline(title, `co-t-${startIdx}`)}</span>
          </div>
          <div className="space-y-1">
            {bodyLines.map((bl, bi) => {
              const bt = bl.trim();
              if (!bt) return <div key={bi} className="h-1" />;
              const bImg = bt.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
              if (bImg) {
                return renderEmbeddedImage(bImg[1].trim() || 'Figure', bImg[2], bt, `co-img-${startIdx}-${bi}`);
              }
              if (/^#{1,6}\s+/.test(bt)) {
                return (
                  <div key={bi} className="text-[11px] font-bold text-white pt-1">
                    {renderInline(bt.replace(/^#{1,6}\s+/, ''), `co-h-${startIdx}-${bi}`)}
                  </div>
                );
              }
              if (/^[-*•]\s+/.test(bt)) {
                return (
                  <div key={bi} className="flex items-start gap-2 text-xs text-zinc-200 leading-relaxed">
                    <span className="text-cyan-400 mt-0.5">•</span>
                    <span>{renderInline(bt.replace(/^[-*•]\s+/, ''), `co-b-${startIdx}-${bi}`)}</span>
                  </div>
                );
              }
              return (
                <p key={bi} className="text-xs text-zinc-200 leading-relaxed">
                  {renderInline(bt, `co-p-${startIdx}-${bi}`)}
                </p>
              );
            })}
          </div>
        </div>
      );
      continue;
    }

    // 2. Standard Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const startIdx = i;
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${startIdx}`}
          className="my-2 pl-3 py-1.5 border-l-2 border-indigo-400/60 bg-indigo-500/6 rounded-r-lg space-y-1"
        >
          {qLines.map((ql, qi) => (
            <p key={qi} className="text-xs text-zinc-200 italic leading-relaxed">
              {renderInline(ql, `bq-${startIdx}-${qi}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // 3. Markdown Table Block (| Col A | Col B | ...)
    if (/^\|.+\|$/.test(trimmed)) {
      const startIdx = i;
      const rawRows: string[] = [];
      while (i < lines.length && /^\|.+\|$/.test(lines[i].trim())) {
        rawRows.push(lines[i].trim());
        i += 1;
      }
      const parseCells = (r: string) =>
        r
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim());
      const hasSeparator = rawRows.length >= 2 && /^\|[\s:|-]+\|$/.test(rawRows[1]);
      const headerCells = hasSeparator ? parseCells(rawRows[0]) : null;
      const dataRows = (hasSeparator ? rawRows.slice(2) : rawRows)
        .filter((r) => !/^\|[\s:|-]+\|$/.test(r))
        .map(parseCells);

      blocks.push(
        <div
          key={`tbl-${startIdx}`}
          className="my-2.5 overflow-x-auto rounded-xl border border-zinc-800 bg-[#0C0D15]"
        >
          <table className="w-full text-left border-collapse text-[11px]">
            {headerCells && (
              <thead>
                <tr className="bg-[#151828] border-b border-zinc-700/80">
                  {headerCells.map((hc, ci) => (
                    <th key={ci} className="px-2.5 py-2 font-bold text-cyan-200 align-top">
                      {renderInline(hc, `th-${startIdx}-${ci}`)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-zinc-800/80">
              {dataRows.map((row, ri) => (
                <tr key={ri} className={ri % 2 === 1 ? 'bg-zinc-900/40' : ''}>
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 text-zinc-200 align-top leading-relaxed">
                      {renderInline(cell, `td-${startIdx}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 4. Embedded image line: ![Caption](https://...)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
    if (imgMatch) {
      blocks.push(renderEmbeddedImage(imgMatch[1].trim() || 'Embedded Image', imgMatch[2], trimmed, `img-${i}`));
      i += 1;
      continue;
    }

    // 5. Horizontal Rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="border-zinc-800 my-2.5" />);
      i += 1;
      continue;
    }

    // 6. Headings (H1..H6)
    if (/^#{4,6}\s+/.test(trimmed)) {
      blocks.push(
        <h5 key={`h4-${i}`} className="text-xs font-bold text-cyan-300/95 pt-2">
          {renderInline(trimmed.replace(/^#{4,6}\s+/, ''), `l-${i}`)}
        </h5>
      );
      i += 1;
      continue;
    }
    if (trimmed.startsWith('### ')) {
      blocks.push(
        <h4 key={`h3-${i}`} className="text-xs font-bold text-indigo-200 pt-2.5">
          {renderInline(trimmed.slice(4), `l-${i}`)}
        </h4>
      );
      i += 1;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      blocks.push(
        <h3 key={`h2-${i}`} className="text-sm font-bold text-cyan-200 pt-3 pb-1 border-b border-zinc-800/80">
          {renderInline(trimmed.slice(3), `l-${i}`)}
        </h3>
      );
      i += 1;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      blocks.push(
        <h2 key={`h1-${i}`} className="text-base font-bold text-white pt-1">
          {renderInline(trimmed.slice(2), `l-${i}`)}
        </h2>
      );
      i += 1;
      continue;
    }

    // 7. Nested Bullet Lists
    if (/^[-*•]\s+/.test(trimmed)) {
      const indent = line.length - line.trimStart().length;
      blocks.push(
        <div
          key={`li-${i}`}
          className="flex items-start gap-2 text-xs text-zinc-200 leading-relaxed"
          style={{ paddingLeft: `${Math.min(44, Math.floor(indent / 2) * 14)}px` }}
        >
          <span className={indent >= 2 ? 'text-indigo-400 mt-0.5' : 'text-cyan-400 mt-0.5'}>
            {indent >= 2 ? '◦' : '•'}
          </span>
          <span>{renderInline(trimmed.replace(/^[-*•]\s+/, ''), `l-${i}`)}</span>
        </div>
      );
      i += 1;
      continue;
    }

    // 8. Standard Paragraph
    blocks.push(
      <p key={`p-${i}`} className="text-xs text-zinc-200 leading-relaxed">
        {renderInline(trimmed, `l-${i}`)}
      </p>
    );
    i += 1;
  }

  return <div className="space-y-1.5">{blocks}</div>;
}

export default function NotebookWorkspaceTab({
  initialSessionId,
  headerCompact = false,
  onJumpToAnkiInbox,
}: NotebookWorkspaceTabProps) {
  // Layout state (persisted in localStorage!)
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [fullScreenFocus, setFullScreenFocus] = useState(false);
  const [notesOnLeft, setNotesOnLeft] = useState(true); // Default: Master Google Doc LEFT, Resource RIGHT!
  const [splitRatio, setSplitRatio] = useState<40 | 50 | 60>(50);
  const [editorView, setEditorView] = useState<'visual' | 'source'>('visual');
  const [editorReloadSeq, setEditorReloadSeq] = useState(0);
  const richEditorRef = useRef<RichNoteEditorHandle | null>(null);

  // Navigation tree state
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [blocks, setBlocks] = useState<SchoolBlock[]>([]);
  const [semesterView, setSemesterView] = useState<'winter-2027' | 'fall-2026'>('winter-2027');
  // Default ALL blocks & weeks COLLAPSED — only the active current week (and its parent block) opens automatically!
  const [expandedBlocks, setExpandedBlocks] = useState<Record<string, boolean>>({});
  const [expandedWeeks, setExpandedWeeks] = useState<Record<string, boolean>>({});
  const lastInitializedSemesterRef = useRef<string>('');
  const [collapsedDedicated, setCollapsedDedicated] = useState<Record<string, boolean>>({
    nicoles_notes: true,
    clinical_skills: true,
    anatomy: true,
    isgl: true,
  });
  const [syncingDocTabs, setSyncingDocTabs] = useState(false);
  const [syncingBlockToVault, setSyncingBlockToVault] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SchoolSession | null>(null);
  const [grabWeekModalOpen, setGrabWeekModalOpen] = useState(false);
  const [grabWeekInitialNum, setGrabWeekInitialNum] = useState<number | null>(null);
  const selectedSessionRef = useRef<SchoolSession | null>(null);
  selectedSessionRef.current = selectedSession;

  // Add New Lecture / Assignment Modal State
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addTitle, setAddTitle] = useState('');
  const [addCategory, setAddCategory] = useState<CurriculumSessionCategory>('lecture');
  const [addBlockCode, setAddBlockCode] = useState('');
  const [addWeekNumber, setAddWeekNumber] = useState<number>(1);
  const [addSessionDate, setAddSessionDate] = useState('');
  const [addCompleted, setAddCompleted] = useState(false);
  const [addElentraUrl, setAddElentraUrl] = useState('');
  const [addPanoptoUrl, setAddPanoptoUrl] = useState('');
  const [addTagsText, setAddTagsText] = useState('');
  const [creatingSession, setCreatingSession] = useState(false);

  // Category, Status & Custom Multi-Tag Filters (Sidebar + Quick View!)
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'incomplete' | 'complete'>('all');
  const [selectedTagFilters, setSelectedTagFilters] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [flatFilteredView, setFlatFilteredView] = useState(false);

  // Inline Custom Tag Editor Popover on Active Session
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');

  // OneNote-style Full-Text + Gemini AI Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [useAiSearch, setUseAiSearch] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchHits, setSearchHits] = useState<WorkspaceSearchHit[]>([]);
  const [expandedConcepts, setExpandedConcepts] = useState<string[]>([]);
  const [aiSearchSummary, setAiSearchSummary] = useState('');

  // Quick Lecture Jump Switcher (Ctrl+G — works even in Full-Screen Focus Mode!)
  const [jumpModalOpen, setJumpModalOpen] = useState(false);
  const [jumpFilter, setJumpFilter] = useState('');
  const jumpInputRef = useRef<HTMLInputElement | null>(null);

  // Active Session Notes (Master Google Doc synced!)
  const [notesMarkdown, setNotesMarkdown] = useState('');
  const [savedMarkdownSnapshot, setSavedMarkdownSnapshot] = useState('');
  const [tabUrl, setTabUrl] = useState('');
  const [tabTitle, setTabTitle] = useState('');
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [prewritingNotes, setPrewritingNotes] = useState(false);
  const [deletingNotes, setDeletingNotes] = useState(false);
  const [rewritePopoverOpen, setRewritePopoverOpen] = useState(false);
  const [rewriteInstructions, setRewriteInstructions] = useState('');
  const [auditingAnki, setAuditingAnki] = useState(false);
  const [workspaceStatus, setWorkspaceStatus] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Active Session Resources (PDF / PPTX / DOCX / Module Text / Panopto SRT)
  const [materials, setMaterials] = useState<SchoolMaterial[]>([]);
  const [activeMaterialId, setActiveMaterialId] = useState<string>('');
  const [resourceViewMode, setResourceViewMode] = useState<'slides' | 'embed'>('slides');
  const [slideZoom, setSlideZoom] = useState<number>(100);
  const [inResourceFilter, setInResourceFilter] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);
  const [deletingMaterialId, setDeletingMaterialId] = useState<string | null>(null);
  const [excludedPrewriteIds, setExcludedPrewriteIds] = useState<string[]>([]);
  const [reassignMaterial, setReassignMaterial] = useState<SchoolMaterial | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const slideRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // Embedded Note Image states (Screenshot Paste Ctrl+V, Photo Upload, Drag-Drop & Insert Slide!)
  const [uploadingNoteImage, setUploadingNoteImage] = useState(false);
  const [draggingNoteImage, setDraggingNoteImage] = useState(false);
  const [zoomedNoteImage, setZoomedNoteImage] = useState<{ url: string; alt: string } | null>(null);
  const noteImageInputRef = useRef<HTMLInputElement | null>(null);

  // Restore saved layout preferences
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { notesOnLeft?: boolean; splitRatio?: 40 | 50 | 60 };
        if (typeof parsed.notesOnLeft === 'boolean') setNotesOnLeft(parsed.notesOnLeft);
        if (parsed.splitRatio === 40 || parsed.splitRatio === 50 || parsed.splitRatio === 60) {
          setSplitRatio(parsed.splitRatio);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const persistLayout = (nextNotesOnLeft: boolean, nextSplit: 40 | 50 | 60) => {
    try {
      window.localStorage.setItem(
        LAYOUT_STORAGE_KEY,
        JSON.stringify({ notesOnLeft: nextNotesOnLeft, splitRatio: nextSplit })
      );
    } catch {
      // ignore
    }
  };

  // Load all curriculum sessions
  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetch('/api/school/sessions?semester=all', { cache: 'no-store' });
      const data = await res.json();
      if (data.success && Array.isArray(data.sessions)) {
        const list = data.sessions as SchoolSession[];
        setSessions(list);
        if (Array.isArray(data.blocks)) setBlocks(data.blocks as SchoolBlock[]);
      }
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Silent Web-Page <-> Vivaldi Extension Bridge (0 AI quota, live progress & auto-reload!)
  const vivaldi = useVivaldiGrabberBridge({
    onCompleted: () => {
      void loadSessions();
      const cur = selectedSessionRef.current;
      if (cur) {
        setTimeout(() => {
          void selectSession(cur);
        }, 400);
      }
      setWorkspaceStatus('✅ Vivaldi Grab finished — slides, module text & Panopto transcripts loaded!');
    },
  });

  // Select a session -> load BOTH Master Google Doc section AND Attached Resources!
  const selectSession = useCallback(
    async (
      sess: SchoolSession,
      opts?: { targetMaterialId?: string; targetSlideNumber?: number }
    ) => {
      setSelectedSession(sess);
      if (sess.block_short_code) {
        setExpandedBlocks((prev) => ({ ...prev, [sess.block_short_code!]: true }));
        if ((sess.week_number || 0) > 0) {
          setExpandedWeeks((prev) => ({
            ...prev,
            [`${sess.block_short_code}|W${sess.week_number}`]: true,
          }));
        }
      }
      setWorkspaceError(null);
      setWorkspaceStatus(null);
      setInResourceFilter('');
      setExcludedPrewriteIds([]);
      setLoadingNotes(true);

      try {
        const [nbRes, gdocRes] = await Promise.all([
          fetch(`/api/school/notebooks?sessionId=${encodeURIComponent(sess.id)}`, { cache: 'no-store' }).then((r) =>
            r.json()
          ),
          fetch('/api/school/gdoc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'pull_session_section', sessionId: sess.id }),
          })
            .then((r) => r.json())
            .catch(() => null),
        ]);

        const mats = Array.isArray(nbRes?.materials) ? (nbRes.materials as SchoolMaterial[]) : [];
        setMaterials(mats);

        // Pick target material (prefer requested material -> slides_pdf/pptx -> docx/handout -> first)
        const preferred =
          (opts?.targetMaterialId && mats.find((m) => m.id === opts.targetMaterialId)) ||
          mats.find((m) => m.file_type === 'slides_pdf' || m.file_type === 'pptx') ||
          mats.find((m) => m.file_type === 'handout' || m.file_type === 'docx' || m.file_type === 'dssg_guide') ||
          mats[0] ||
          null;
        setActiveMaterialId(preferred?.id || '');

        const hasVisualSlideImages = Boolean(
          preferred &&
            Array.isArray(preferred.slides_json) &&
            preferred.slides_json.some((sl) => Boolean(sl.imageUrl))
        );
        const hasEmbedUrl = Boolean(getEmbeddableFileUrl(preferred));
        setResourceViewMode(hasVisualSlideImages ? 'slides' : hasEmbedUrl ? 'embed' : 'slides');

        const dbMd = String(nbRes?.notebook?.user_notes_markdown || '');
        const gdocMd =
          gdocRes?.success && typeof gdocRes.markdown === 'string' ? gdocRes.markdown : '';
        // If Google Doc holds a condensed mirror (due to Google Docs' 1.02M-char document cap) while Kevin-OS stores
        // the full verbatim OneNote transcript, always open the full verbatim note inside Notebook Workspace!
        const isCondensedGdocMirror =
          gdocMd.includes('[Full verbatim note') ||
          (dbMd.length > 4000 && gdocMd.length > 0 && dbMd.length > gdocMd.length * 1.6);
        const pulledMd = stripLeadingLinksHeader(isCondensedGdocMirror ? dbMd : gdocMd || dbMd);
        setNotesMarkdown(pulledMd);
        setSavedMarkdownSnapshot(pulledMd);
        setEditorReloadSeq((n) => n + 1);
        setTabUrl(gdocRes?.tabUrl || nbRes?.notebook?.md_mirror_path || sess.gdoc_url || '');
        if (gdocRes?.syncedChangesToVault) {
          setWorkspaceStatus('✅ Synced latest edits & RED highlights from Google Docs into Kevin-OS Vault!');
        }
        setTabTitle(
          gdocRes?.tabTitle || `${sess.block_name || 'Block'} → Week ${sess.week_number || 1}`
        );

        if (opts?.targetSlideNumber) {
          setTimeout(() => {
            slideRefs.current[opts.targetSlideNumber!]?.scrollIntoView({
              behavior: 'smooth',
              block: 'start',
            });
          }, 250);
        }
      } catch (err) {
        setWorkspaceError(err instanceof Error ? err.message : 'Failed to load lecture workspace.');
      } finally {
        setLoadingNotes(false);
      }
    },
    []
  );

  // Listen for Capture Window live updates so newly downloaded slides pop into the Resource pane immediately!
  useEffect(() => {
    if (typeof window === 'undefined' || !window.kevinDesktop?.onCaptureUpdate) return;
    const unsub = window.kevinDesktop.onCaptureUpdate((ev) => {
      if (selectedSession && ev.sessionId === selectedSession.id) {
        setWorkspaceStatus(`✅ ${ev.detail}`);
        void selectSession(selectedSession);
      }
    });
    return () => unsub();
  }, [selectedSession, selectSession]);

  // All sessions in active semester (for counts, tag catalog, and block selector)
  const semesterSessions = useMemo(
    () => sessions.filter((s) => s.semester_key === semesterView),
    [sessions, semesterView]
  );

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of semesterSessions) {
      map[s.category] = (map[s.category] || 0) + 1;
      // Timed Anatomy online modules belong to BOTH `module` and `anatomy` counts!
      if (s.category !== 'module' && isOnlineModuleSession(s)) {
        map.module = (map.module || 0) + 1;
      }
      if (s.category !== 'anatomy' && isAnatomySession(s)) {
        map.anatomy = (map.anatomy || 0) + 1;
      }
    }
    return map;
  }, [semesterSessions]);

  const allTagsWithCounts = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const s of semesterSessions) {
      for (const raw of s.tags || []) {
        const key = raw.toLowerCase();
        const prev = map.get(key);
        if (prev) prev.count += 1;
        else map.set(key, { label: raw, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [semesterSessions]);

  const hasActiveFilters =
    categoryFilter !== 'all' || statusFilter !== 'all' || selectedTagFilters.length > 0;

  const filteredSemesterSessions = useMemo(() => {
    return semesterSessions.filter((s) => {
      if (categoryFilter !== 'all' && !sessionMatchesCategoryFilter(s, categoryFilter)) return false;
      const isDone = Boolean(s.status_flags?.completed);
      if (statusFilter === 'complete' && !isDone) return false;
      if (statusFilter === 'incomplete' && isDone) return false;
      if (selectedTagFilters.length > 0) {
        const sTagKeys = new Set((s.tags || []).map((t) => t.toLowerCase()));
        if (tagMatchMode === 'all') {
          if (!selectedTagFilters.every((tf) => sTagKeys.has(tf.toLowerCase()))) return false;
        } else {
          if (!selectedTagFilters.some((tf) => sTagKeys.has(tf.toLowerCase()))) return false;
        }
      }
      return true;
    });
  }, [semesterSessions, categoryFilter, statusFilter, selectedTagFilters, tagMatchMode]);

  // All unique blocks in semester (even if currently filtered out, for Add Modal selector)
  const semesterBlockOptions = useMemo(() => {
    const map = new Map<string, { code: string; name: string }>();
    for (const s of semesterSessions) {
      const code = s.block_short_code || 'Other';
      if (!map.has(code)) map.set(code, { code, name: s.block_name || code });
    }
    return Array.from(map.values());
  }, [semesterSessions]);

  // Dedicated Reference & Longitudinal Hub Sections (Nicole's Notes, Clinical Skills, Anatomy, ISGL — matches OneNote top tabs!)
  const dedicatedSections = useMemo(() => {
    return DEDICATED_WORKSPACE_TABS.map((def) => {
      const items = filteredSemesterSessions.filter((s) => {
        const uid = String(s.elentra_uid || '').toLowerCase();
        if (def.key === 'nicoles_notes') {
          return uid.includes('dedicated:') && uid.includes('nicoles_notes') || /nicole'?s\s*notes/i.test(s.title);
        }
        if (def.key === 'clinical_skills') {
          return (uid.includes('dedicated:') && uid.includes('clinical_skills')) || s.category === 'clinical_skills';
        }
        if (def.key === 'anatomy') {
          return isAnatomySession(s);
        }
        return (uid.includes('dedicated:') && uid.includes('isgl')) || s.category === 'isgl';
      });
      return { ...def, items };
    });
  }, [filteredSemesterSessions]);

  // Organize 3-level hierarchy: Block -> [PT/Exam Review + Week 1..N] -> Sessions
  const oneNoteTree = useMemo(() => {
    const inSem = filteredSemesterSessions.filter((s) => {
      const uid = String(s.elentra_uid || '').toLowerCase();
      // Keep dedicated top-level hubs cleanly in the top Dedicated section (not duplicated under Block Week 1!)
      if (uid.startsWith('dedicated:')) return false;
      return true;
    });
    const blockOrder: Record<string, number> = {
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

    const blkMap = new Map<
      string,
      {
        code: string;
        name: string;
        color: string;
        order: number;
        reviewTitle: string;
        reviewItems: SchoolSession[];
        weeks: Map<number, { weekNumber: number; weekRange: string; weekMonday: string; items: SchoolSession[] }>;
      }
    >();

    for (const s of inSem) {
      const code = s.block_short_code || 'Other';
      const name = s.block_name || code;
      let blk = blkMap.get(code);
      if (!blk) {
        blk = {
          code,
          name,
          color: BLOCK_COLORS[code] || '#06b6d4',
          order: blockOrder[code] ?? 99,
          reviewTitle: getBlockReviewTabTitle(code),
          reviewItems: [],
          weeks: new Map(),
        };
        blkMap.set(code, blk);
      }

      const uid = String(s.elentra_uid || '').toLowerCase();
      if (uid.startsWith('ptreview:') || s.week_number === 0) {
        blk.reviewItems.push(s);
        continue;
      }

      const wkNum = s.week_number || 1;
      let wk = blk.weeks.get(wkNum);
      if (!wk) {
        wk = {
          weekNumber: wkNum,
          weekRange: s.week_range_label || '',
          weekMonday: s.week_monday || (s.session_date ? String(s.session_date).slice(0, 10) : ''),
          items: [],
        };
        blk.weeks.set(wkNum, wk);
      } else if (!wk.weekMonday && (s.week_monday || s.session_date)) {
        wk.weekMonday = s.week_monday || String(s.session_date).slice(0, 10);
      }
      wk.items.push(s);
    }

    return Array.from(blkMap.values())
      .sort((a, b) => a.order - b.order)
      .map((b) => ({
        ...b,
        reviewItems: b.reviewItems.sort((a, b2) => {
          const rank = (u?: string | null) =>
            String(u || '').includes('pt_review') ? 0 : String(u || '').includes('weekly_quizzes') ? 1 : 2;
          return rank(a.elentra_uid) - rank(b2.elentra_uid);
        }),
        weeksList: Array.from(b.weeks.values()).sort((a, b2) => a.weekNumber - b2.weekNumber),
      }));
  }, [filteredSemesterSessions]);

  // Determine the single "current week" (and its parent block) for the active semester based on today's date
  const currentTarget = useMemo(() => {
    if (oneNoteTree.length === 0) return null;
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;

    const addDays = (isoDate: string, days: number) => {
      const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return isoDate;
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const allWeeks: Array<{ blockCode: string; weekNumber: number; start: string; end: string }> = [];
    for (const blk of oneNoteTree) {
      for (const wk of blk.weeksList) {
        const start = wk.weekMonday || '';
        const end = start ? addDays(start, 6) : '';
        allWeeks.push({ blockCode: blk.code, weekNumber: wk.weekNumber, start, end });
      }
    }
    if (allWeeks.length === 0) {
      return { blockCode: oneNoteTree[0].code, weekNumber: 1, weekKey: `${oneNoteTree[0].code}|W1` };
    }

    // 1. Exact week containing today's date
    const activeToday = allWeeks.find((w) => w.start && w.end && todayStr >= w.start && todayStr <= w.end);
    if (activeToday) {
      return {
        blockCode: activeToday.blockCode,
        weekNumber: activeToday.weekNumber,
        weekKey: `${activeToday.blockCode}|W${activeToday.weekNumber}`,
      };
    }

    // 2. If today is before the semester starts (or during a break week), open the next upcoming week (e.g. Week 1)
    const nextUpcoming = allWeeks.find((w) => w.start && w.start > todayStr);
    if (nextUpcoming) {
      return {
        blockCode: nextUpcoming.blockCode,
        weekNumber: nextUpcoming.weekNumber,
        weekKey: `${nextUpcoming.blockCode}|W${nextUpcoming.weekNumber}`,
      };
    }

    // 3. If the entire semester is in the past (e.g. browsing Fall 2026), open its final week
    const latest = allWeeks[allWeeks.length - 1];
    return {
      blockCode: latest.blockCode,
      weekNumber: latest.weekNumber,
      weekKey: `${latest.blockCode}|W${latest.weekNumber}`,
    };
  }, [oneNoteTree]);

  // Auto-collapse everything except the current week + its parent block when a semester loads or switches
  useEffect(() => {
    if (!currentTarget || hasActiveFilters) return;
    if (lastInitializedSemesterRef.current === semesterView) return;
    lastInitializedSemesterRef.current = semesterView;

    // If an explicit initialSessionId was passed for this semester, open its block/week instead
    const initialMatch = initialSessionId
      ? semesterSessions.find((s) => s.id === initialSessionId)
      : null;
    if (initialMatch && initialMatch.block_short_code && (initialMatch.week_number || 0) > 0) {
      const bCode = initialMatch.block_short_code;
      const wKey = `${bCode}|W${initialMatch.week_number}`;
      setExpandedBlocks({ [bCode]: true });
      setExpandedWeeks({ [wKey]: true });
      return;
    }

    setExpandedBlocks({ [currentTarget.blockCode]: true });
    setExpandedWeeks({ [currentTarget.weekKey]: true });
  }, [currentTarget, hasActiveFilters, semesterView, initialSessionId, semesterSessions]);

  const snapToCurrentWeekOnly = useCallback(() => {
    if (!currentTarget) return;
    setExpandedBlocks({ [currentTarget.blockCode]: true });
    setExpandedWeeks({ [currentTarget.weekKey]: true });
    setCollapsedDedicated({
      nicoles_notes: true,
      clinical_skills: true,
      anatomy: true,
      isgl: true,
    });
  }, [currentTarget]);

  // Auto-select initialSessionId or first session in the active current week
  useEffect(() => {
    if (sessions.length === 0) return;
    if (initialSessionId) {
      const match = sessions.find((s) => s.id === initialSessionId);
      if (match && selectedSession?.id !== match.id) {
        if (match.semester_key === 'fall-2026') setSemesterView('fall-2026');
        else setSemesterView('winter-2027');
        void selectSession(match);
        return;
      }
    }
    if (!selectedSession) {
      const inSem = sessions.filter((s) => s.semester_key === semesterView);
      const inCurrentWk = currentTarget
        ? inSem.filter(
            (s) =>
              s.block_short_code === currentTarget.blockCode &&
              (s.week_number || 1) === currentTarget.weekNumber
          )
        : [];
      const best =
        inCurrentWk.find((s) => (s.material_count || 0) > 0 || s.status_flags?.notes_ready) ||
        inCurrentWk[0] ||
        inSem.find((s) => (s.material_count || 0) > 0 || s.status_flags?.notes_ready) ||
        inSem[0] ||
        sessions[0];
      if (best) void selectSession(best);
    }
  }, [initialSessionId, sessions, selectedSession, semesterView, selectSession, currentTarget]);

  // OneNote Exact + Gemini AI Search
  const runWorkspaceSearch = useCallback(
    async (qOverride?: string, aiOverride?: boolean) => {
      const q = (qOverride ?? searchQuery).trim();
      if (q.length < 2) {
        setSearchHits([]);
        setExpandedConcepts([]);
        setAiSearchSummary('');
        return;
      }
      setSearching(true);
      setSearchOpen(true);
      try {
        const useAiFlag = aiOverride ?? useAiSearch;
        const res = await fetch(
          `/api/school/workspace/search?q=${encodeURIComponent(q)}&ai=${useAiFlag ? 'true' : 'false'}&semester=all`,
          { cache: 'no-store' }
        );
        const data = await res.json();
        if (data.success) {
          setSearchHits(Array.isArray(data.hits) ? data.hits : []);
          setExpandedConcepts(Array.isArray(data.expandedConcepts) ? data.expandedConcepts : []);
          setAiSearchSummary(String(data.aiSummary || ''));
        }
      } finally {
        setSearching(false);
      }
    },
    [searchQuery, useAiSearch]
  );

  // Instant exact search on typing (debounced 320ms, AI expansion triggered on Enter or ✨ button)
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchHits([]);
      setSearchOpen(false);
      return;
    }
    const id = window.setTimeout(() => {
      void runWorkspaceSearch(q, false);
    }, 320);
    return () => window.clearTimeout(id);
  }, [searchQuery, runWorkspaceSearch]);

  // Editor formatting helpers (including Ctrl+Shift+R for RED Highlight & Ctrl+S for Save!)
  const wrapEditorSelection = useCallback((before: string, after = '', fallbackText = 'text') => {
    const ta = textareaRef.current;
    if (!ta) {
      setNotesMarkdown((prev) => `${prev}${prev ? '\n' : ''}${before}${fallbackText}${after}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = notesMarkdown.slice(start, end);

    // If nothing selected & applying <red>, mark the ENTIRE current line red (super fast during live class!)
    if (!selected && before === '<red>') {
      const lineStart = notesMarkdown.lastIndexOf('\n', start - 1) + 1;
      const nextNl = notesMarkdown.indexOf('\n', start);
      const lineEnd = nextNl === -1 ? notesMarkdown.length : nextNl;
      const lineText = notesMarkdown.slice(lineStart, lineEnd);
      if (lineText.trim()) {
        const prefixMatch = lineText.match(/^(\s*(?:#{1,3}|[-*•])\s+)/);
        const pfx = prefixMatch ? prefixMatch[1] : '';
        const body = lineText.slice(pfx.length);
        const nextVal =
          notesMarkdown.slice(0, lineStart) +
          pfx +
          `<red>${body}</red>` +
          notesMarkdown.slice(lineEnd);
        setNotesMarkdown(nextVal);
        return;
      }
    }

    const replacement = `${before}${selected || fallbackText}${after}`;
    const nextVal = notesMarkdown.slice(0, start) + replacement + notesMarkdown.slice(end);
    setNotesMarkdown(nextVal);
    requestAnimationFrame(() => {
      ta.focus();
      const newCursor = start + before.length + (selected || fallbackText).length + after.length;
      ta.setSelectionRange(newCursor, newCursor);
    });
  }, [notesMarkdown]);

  const insertAtCursor = useCallback((snippet: string) => {
    const ta = textareaRef.current;
    if (!ta) {
      setNotesMarkdown((prev) => `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${snippet}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const nextVal = notesMarkdown.slice(0, start) + snippet + notesMarkdown.slice(end);
    setNotesMarkdown(nextVal);
    requestAnimationFrame(() => {
      ta.focus();
      const pos = start + snippet.length;
      ta.setSelectionRange(pos, pos);
    });
  }, [notesMarkdown]);

  const handleSaveNotes = useCallback(async () => {
    if (!selectedSession || savingNotes) return;
    setSavingNotes(true);
    setWorkspaceError(null);
    setWorkspaceStatus(null);
    try {
      const latestMarkdown =
        editorView === 'visual' && richEditorRef.current
          ? richEditorRef.current.getMarkdown()
          : notesMarkdown;
      if (latestMarkdown !== notesMarkdown) {
        setNotesMarkdown(latestMarkdown);
      }
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_workspace_notes',
          sessionId: selectedSession.id,
          customMarkdown: latestMarkdown,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setWorkspaceError(data.error || 'Could not save notes.');
      } else {
        setSavedMarkdownSnapshot(latestMarkdown);
        if (data.tabUrl) setTabUrl(data.tabUrl);
        setWorkspaceStatus(data.message || 'Saved & synced to Master Google Doc!');
      }
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingNotes(false);
    }
  }, [selectedSession, savingNotes, notesMarkdown, editorView]);

  const triggerRichFormat = useCallback(
    (action: RichFormatAction) => {
      if (editorView === 'visual' && richEditorRef.current) {
        richEditorRef.current.applyFormat(action);
        return;
      }
      if (action === 'bold') wrapEditorSelection('**', '**', 'bold term');
      else if (action === 'italic') wrapEditorSelection('*', '*', 'italic');
      else if (action === 'h2') insertAtCursor('\n## ');
      else if (action === 'h3') insertAtCursor('\n### ');
      else if (action === 'h4') insertAtCursor('\n#### ');
      else if (action === 'bullet') insertAtCursor('\n- ');
      else if (action === 'red') wrapEditorSelection('<red>', '</red>', 'discussed in class');
      else if (action === 'highlight') wrapEditorSelection('<mark class="hltr-yellow">', '</mark>', 'key point');
      else if (action === 'callout_tip') insertAtCursor('\n> [!tip] Key Distinction\n> - \n');
      else if (action === 'callout_warning') insertAtCursor('\n> [!warning] Clinical Warning\n> - \n');
      else if (action === 'callout_info') insertAtCursor('\n> [!info] Clinical Relevance\n> - \n');
    },
    [editorView, wrapEditorSelection, insertAtCursor]
  );

  // Keyboard shortcuts: Ctrl+S to Save & Sync, Ctrl+Shift+R to Mark Red, Ctrl+G to Quick Jump, Esc to close!
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveNotes();
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        triggerRichFormat('red');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setJumpModalOpen((v) => !v);
        setJumpFilter('');
        setTimeout(() => jumpInputRef.current?.focus(), 40);
      } else if (e.key === 'Escape') {
        if (zoomedNoteImage) {
          setZoomedNoteImage(null);
        } else if (addModalOpen) {
          setAddModalOpen(false);
        } else if (tagPopoverOpen) {
          setTagPopoverOpen(false);
        } else if (jumpModalOpen) {
          setJumpModalOpen(false);
        } else if (fullScreenFocus) {
          setFullScreenFocus(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSaveNotes, triggerRichFormat, fullScreenFocus, jumpModalOpen, addModalOpen, tagPopoverOpen, zoomedNoteImage]);

  // Flat ordered session list for active semester (powers Prev/Next & Ctrl+G Quick Jumper!)
  const flatSemesterSessions = useMemo(
    () => oneNoteTree.flatMap((b) => b.weeksList.flatMap((w) => w.items)),
    [oneNoteTree]
  );

  // Filtered Quick Jump sessions: puts current week first when unfiltered, or searches full semester!
  const quickJumpList = useMemo(() => {
    const q = jumpFilter.trim().toLowerCase();
    if (!q) {
      const currentWk = selectedSession?.week_number;
      const currentBlock = selectedSession?.block_short_code || selectedSession?.block_name;
      const inCurrentWeek = flatSemesterSessions.filter(
        (s) =>
          s.week_number === currentWk &&
          (!currentBlock || (s.block_short_code || s.block_name) === currentBlock)
      );
      const others = flatSemesterSessions.filter((s) => !inCurrentWeek.includes(s)).slice(0, 30);
      return { currentWeekItems: inCurrentWeek, otherItems: others };
    }
    const matches = flatSemesterSessions.filter((s) => {
      const hay = `${s.title} ${s.block_name || ''} ${s.block_short_code || ''} week ${s.week_number || ''} ${s.category}`.toLowerCase();
      return hay.includes(q);
    });
    return { currentWeekItems: matches.slice(0, 40), otherItems: [] as SchoolSession[] };
  }, [flatSemesterSessions, jumpFilter, selectedSession]);

  const stepAdjacentSession = (delta: -1 | 1) => {
    if (!selectedSession || flatSemesterSessions.length === 0) return;
    const idx = flatSemesterSessions.findIndex((s) => s.id === selectedSession.id);
    if (idx === -1) return;
    const next = flatSemesterSessions[idx + delta];
    if (next) void selectSession(next);
  };

  const handlePrewriteNotes = async (customInstructions?: string) => {
    if (!selectedSession || prewritingNotes) return;
    setPrewritingNotes(true);
    setRewritePopoverOpen(false);
    setWorkspaceError(null);
    setWorkspaceStatus(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'write_session_notes',
          sessionId: selectedSession.id,
          runAnkiAudit: isOnlineModuleSession(selectedSession),
          excludeMaterialIds: excludedPrewriteIds,
          customInstructions: customInstructions?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setWorkspaceError(data.error || 'Could not pre-write notes.');
      } else {
        setRewriteInstructions('');
        setEditorView('visual');
        if (data.tabUrl) {
          setTabUrl(data.tabUrl);
          setSessions((prev) =>
            prev.map((s) => (s.id === selectedSession.id ? { ...s, gdoc_url: data.tabUrl } : s))
          );
          setSelectedSession((prev) =>
            prev && prev.id === selectedSession.id ? { ...prev, gdoc_url: data.tabUrl } : prev
          );
        }
        setWorkspaceStatus(data.message || 'Pre-written notes added to your Master Google Doc!');
        if (!data.headingOnly) {
          await selectSession(selectedSession);
        }
      }
    } finally {
      setPrewritingNotes(false);
    }
  };

  const handleDeleteSessionNotes = async () => {
    if (!selectedSession || deletingNotes) return;
    const ok = window.confirm(
      `Delete the pre-written note for "${selectedSession.title}"?\n\nThis removes the note from Kevin-OS & your Master Google Doc so you can Pre-Write fresh. Your attached slide/transcript files will stay intact.`
    );
    if (!ok) return;

    setDeletingNotes(true);
    setRewritePopoverOpen(false);
    setWorkspaceError(null);
    setWorkspaceStatus(null);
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
      if (!res.ok || !data?.success) {
        setWorkspaceError(data?.error || 'Could not delete note.');
      } else {
        setNotesMarkdown('');
        setSavedMarkdownSnapshot('');
        setEditorReloadSeq((n) => n + 1);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === selectedSession.id
              ? { ...s, status_flags: { ...s.status_flags, notes_ready: false } }
              : s
          )
        );
        setSelectedSession((prev) =>
          prev && prev.id === selectedSession.id
            ? { ...prev, status_flags: { ...prev.status_flags, notes_ready: false } }
            : prev
        );
        setWorkspaceStatus(data.message || 'Deleted pre-written note — click Pre-Write to generate a fresh version!');
      }
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Failed to delete note.');
    } finally {
      setDeletingNotes(false);
    }
  };

  const toggleExcludeFromPrewrite = (matId: string) => {
    setExcludedPrewriteIds((prev) =>
      prev.includes(matId) ? prev.filter((id) => id !== matId) : [...prev, matId]
    );
  };

  const handleDeleteMaterial = async (mat: SchoolMaterial) => {
    if (!selectedSession || deletingMaterialId) return;
    const confirmed = window.confirm(
      `Remove "${mat.file_name}" from "${selectedSession.title}"?\n\nThis unlinks it from this lecture (and excludes it from Pre-Write & Vault) without deleting your local OneDrive file.`
    );
    if (!confirmed) return;

    setDeletingMaterialId(mat.id);
    setWorkspaceError(null);
    setWorkspaceStatus(null);
    try {
      const res = await fetch(`/api/school/materials?id=${encodeURIComponent(mat.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Could not remove file.');
      }
      setMaterials((prev) => {
        const remaining = prev.filter((m) => m.id !== mat.id);
        if (activeMaterialId === mat.id) {
          setActiveMaterialId(remaining[0]?.id || '');
        }
        return remaining;
      });
      setExcludedPrewriteIds((prev) => prev.filter((id) => id !== mat.id));
      setSessions((prev) =>
        prev.map((s) =>
          s.id === selectedSession.id
            ? { ...s, material_count: Math.max(0, (s.material_count || 1) - 1) }
            : s
        )
      );
      setWorkspaceStatus(`Removed "${mat.file_name}" from this lecture.`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Failed to remove file.');
    } finally {
      setDeletingMaterialId(null);
    }
  };

  const handleAuditRedAnki = async () => {
    if (!selectedSession || auditingAnki) return;
    setAuditingAnki(true);
    setWorkspaceError(null);
    try {
      // Save latest edits first so red highlights are synced!
      if (notesMarkdown !== savedMarkdownSnapshot) {
        await handleSaveNotes();
      }
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'audit_anki_from_red',
          semesterKey: selectedSession.semester_key === 'fall-2026' ? 'fall-2026' : 'winter-2027',
          sessionId: selectedSession.id,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setWorkspaceError(data.error || 'Could not run Notes → Anki Smart Diff.');
      } else {
        setWorkspaceStatus(data.message || 'Staged Notes → Anki Smart Diff in Approval Inbox!');
      }
    } finally {
      setAuditingAnki(false);
    }
  };

  const syncHeadingToGoogleDocQuietly = async (sessionId: string) => {
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_session_heading', sessionId }),
      });
      const data = await res.json();
      if (data?.success && data.updated && data.tabUrl && selectedSession?.id === sessionId) {
        setTabUrl(data.tabUrl);
      }
    } catch {
      // non-fatal background heading sync
    }
  };

  const handleToggleCompleted = async (sess: SchoolSession) => {
    const nextVal = !Boolean(sess.status_flags?.completed);
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sess.id,
        status_flags: { completed: nextVal },
        syncGoogleTask: true,
      }),
    });
    const data = await res.json();
    if (data.success) {
      const updated = { ...sess, status_flags: { ...sess.status_flags, completed: nextVal } };
      setSessions((prev) => prev.map((s) => (s.id === sess.id ? updated : s)));
      if (selectedSession?.id === sess.id) setSelectedSession(updated);
      const syncBits: string[] = [];
      if (data.taskSync?.googleTaskPatched) syncBits.push('Google Task checked off');
      if (data.taskSync?.calendarPatched) syncBits.push('Homepage/Calendar timeblock updated');
      else if (data.taskSync?.synced) syncBits.push('Homepage & Scheduler synced');
      syncBits.push(nextVal ? 'Green banner syncing to Google Doc' : 'Red banner syncing to Google Doc');
      setWorkspaceStatus(
        `${nextVal ? '🟢 Marked Complete' : '🔴 Marked Incomplete / In Progress'} · ${syncBits.join(' · ')}`
      );
      void syncHeadingToGoogleDocQuietly(sess.id);
    }
  };

  const handleUpdateSessionTags = async (sess: SchoolSession, nextTags: string[]) => {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const raw of nextTags) {
      const c = raw.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 32);
      if (!c) continue;
      const k = c.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push(c);
    }
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: sess.id, tags: deduped }),
    });
    const data = await res.json();
    if (data.success) {
      const savedTags: string[] = Array.isArray(data.session?.tags) ? data.session.tags : deduped;
      const updated = {
        ...sess,
        tags: savedTags,
        status_flags: { ...sess.status_flags, custom_tags: savedTags },
      };
      setSessions((prev) => prev.map((s) => (s.id === sess.id ? updated : s)));
      if (selectedSession?.id === sess.id) setSelectedSession(updated);
    }
  };

  const handleToggleTagOnSelected = async (tagLabel: string) => {
    if (!selectedSession) return;
    const current = selectedSession.tags || [];
    const exists = current.some((t) => t.toLowerCase() === tagLabel.toLowerCase());
    const next = exists
      ? current.filter((t) => t.toLowerCase() !== tagLabel.toLowerCase())
      : [...current, tagLabel];
    await handleUpdateSessionTags(selectedSession, next);
  };

  const toggleTagFilterChip = (tagLabel: string) => {
    setSelectedTagFilters((prev) =>
      prev.some((t) => t.toLowerCase() === tagLabel.toLowerCase())
        ? prev.filter((t) => t.toLowerCase() !== tagLabel.toLowerCase())
        : [...prev, tagLabel]
    );
  };

  const handleChangeCategory = async (sess: SchoolSession, nextCat: CurriculumSessionCategory) => {
    const res = await fetch('/api/school/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: sess.id, category: nextCat }),
    });
    const data = await res.json();
    if (data.success) {
      const updated = { ...sess, category: nextCat };
      setSessions((prev) => prev.map((s) => (s.id === sess.id ? updated : s)));
      if (selectedSession?.id === sess.id) setSelectedSession(updated);
      const meta = getSessionCategoryMeta(nextCat);
      setWorkspaceStatus(`Updated category to ${meta.icon} ${meta.label} (syncing Master Google Doc heading)`);
      void syncHeadingToGoogleDocQuietly(sess.id);
    }
  };

  const openAddItemModal = (opts?: {
    blockCode?: string;
    weekNumber?: number;
    weekMonday?: string;
  }) => {
    const fallbackSess = selectedSession || flatSemesterSessions[0];
    setAddTitle('');
    setAddCategory('lecture');
    setAddBlockCode(opts?.blockCode || fallbackSess?.block_short_code || oneNoteTree[0]?.code || 'Cardio');
    setAddWeekNumber(opts?.weekNumber || fallbackSess?.week_number || 1);
    setAddSessionDate(opts?.weekMonday || fallbackSess?.week_monday || (semesterView === 'fall-2026' ? '2026-08-31' : '2027-01-04'));
    setAddCompleted(false);
    setAddElentraUrl('');
    setAddPanoptoUrl('');
    setAddTagsText('');
    setAddModalOpen(true);
  };

  const handleCreateCustomSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTitle.trim() || creatingSession) return;
    setCreatingSession(true);
    setWorkspaceError(null);
    try {
      const matchedBlock = blocks.find(
        (b) => (b.short_code || '').toLowerCase() === addBlockCode.toLowerCase()
      );
      // Infer clean Monday date matching chosen week if user left date matching another week
      const weekSample = sessions.find(
        (s) =>
          s.semester_key === semesterView &&
          s.week_number === addWeekNumber &&
          (!addBlockCode || (s.block_short_code || '').toLowerCase() === addBlockCode.toLowerCase())
      );
      const effectiveDate = weekSample?.week_monday || matchedBlock?.start_date || addSessionDate.trim() || '2027-01-04';

      const res = await fetch('/api/school/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert',
          session: {
            title: addTitle.trim(),
            category: addCategory,
            block_id: matchedBlock?.id || null,
            week_number: addWeekNumber,
            session_date: effectiveDate,
            elentra_url: addElentraUrl.trim(),
            panopto_url: addPanoptoUrl.trim(),
            status_flags: { completed: addCompleted },
            tags: addTagsText
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          },
        }),
      });
      const data = await res.json();
      if (!data.success || !data.session) {
        throw new Error(data.error || 'Could not add lecture/assignment.');
      }
      setAddModalOpen(false);
      setExpandedBlocks((prev) => ({ ...prev, [addBlockCode]: true }));
      setExpandedWeeks((prev) => ({ ...prev, [`${addBlockCode}|W${addWeekNumber}`]: true }));
      const listRes = await fetch('/api/school/sessions?semester=all', { cache: 'no-store' });
      const listJson = await listRes.json();
      if (listJson.success && Array.isArray(listJson.sessions)) {
        const refreshed = listJson.sessions as SchoolSession[];
        setSessions(refreshed);
        const created = refreshed.find((s) => s.id === data.session.id);
        if (created) {
          void selectSession(created);
        }
      }
      const meta = getSessionCategoryMeta(addCategory);
      setWorkspaceStatus(`Added ${meta.icon} ${meta.label} "${addTitle.trim()}" to Week ${addWeekNumber}!`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Failed to create item.');
    } finally {
      setCreatingSession(false);
    }
  };

  const handleSyncBlockGdocToVault = async () => {
    if (syncingBlockToVault) return;
    setSyncingBlockToVault(true);
    setWorkspaceError(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync_from_gdoc',
          semesterKey: semesterView,
          ...(selectedSession?.block_short_code
            ? { blockShortCode: selectedSession.block_short_code }
            : {}),
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Google Doc sync failed.');
      setWorkspaceStatus(data.message || 'Synced Google Doc edits & RED highlights into Kevin-OS Vault!');
      if (selectedSession) await selectSession(selectedSession);
      await loadSessions();
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Google Doc sync failed.');
    } finally {
      setSyncingBlockToVault(false);
    }
  };

  const handleSyncMasterDocTabs = async () => {
    if (syncingDocTabs) return;
    setSyncingDocTabs(true);
    setWorkspaceError(null);
    try {
      const res = await fetch('/api/school/gdoc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'init_semester_doc',
          semesterKey: semesterView,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Could not sync Master Google Doc tabs.');
      setWorkspaceStatus(data.message || 'Synced Dedicated & PT Review tabs to Master Google Doc!');
      await loadSessions();
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Tab sync failed.');
    } finally {
      setSyncingDocTabs(false);
    }
  };

  const handleLinkFileIntoNotes = (mat: SchoolMaterial) => {
    const href = mat.gdrive_file_id
      ? /^https?:\/\//i.test(mat.gdrive_file_id)
        ? mat.gdrive_file_id
        : `https://drive.google.com/file/d/${mat.gdrive_file_id}/view`
      : mat.local_path && /^https?:\/\//i.test(mat.local_path)
      ? mat.local_path
      : '';
    if (!href) {
      setWorkspaceError('This file does not have a Drive or web link yet — upload it via the Upload button to generate one.');
      return;
    }
    const mdLink = `- 📄 [${mat.file_name} — Open Full PDF/Doc](${href})`;
    if (editorView === 'visual' && richEditorRef.current) {
      richEditorRef.current.insertMarkdownBlock(mdLink);
    } else {
      insertAtCursor(`\n${mdLink}\n`);
    }
    setWorkspaceStatus(`Linked "${mat.file_name}" in your notes — press Save → GDoc (Ctrl+S) to add the clickable link to your Master Google Doc!`);
  };

  const handleImportDocTextIntoNotes = (mat: SchoolMaterial) => {
    const slides = (Array.isArray(mat.slides_json) ? mat.slides_json : []) as SlideAsset[];
    let raw = String(mat.extracted_text || '').trim();
    if (!raw && slides.length > 0) {
      raw = slides
        .map((sl) => `## Page ${sl.slideNumber}\n${String(sl.text || '').trim()}`)
        .filter((s) => s.length > 12)
        .join('\n\n');
    }
    if (!raw) {
      setWorkspaceError('No selectable text was found in this file (it may be a scanned image PDF — use "Insert Slide" on individual pages instead!).');
      return;
    }
    const cleanChunk = raw.slice(0, 16000);
    const mdBlock = `## Imported from ${mat.file_name}\n\n${cleanChunk}`;
    if (editorView === 'visual' && richEditorRef.current) {
      richEditorRef.current.insertMarkdownBlock(mdBlock);
    } else {
      insertAtCursor(`\n${mdBlock}\n`);
    }
    setWorkspaceStatus(
      `Imported text from "${mat.file_name}" into your notes — edit/highlight in RED and press Save → GDoc (Ctrl+S) to sync into your Master Google Doc!`
    );
  };

  const handleQuickUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !selectedSession || uploadingFile) return;
    setUploadingFile(true);
    setWorkspaceError(null);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('sessionId', selectedSession.id);
        if (selectedSession.block_id) fd.append('blockId', selectedSession.block_id);
        fd.append('category', selectedSession.category);
        if (selectedSession.panopto_url) fd.append('panoptoUrl', selectedSession.panopto_url);
        const res = await fetch('/api/school/materials/upload', { method: 'POST', body: fd });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || `Failed to upload ${file.name}`);
      }
      setWorkspaceStatus('Uploaded & indexed file onto this page!');
      await selectSession(selectedSession);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploadingFile(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  };

  const activeMaterial = useMemo(
    () => materials.find((m) => m.id === activeMaterialId) || materials[0] || null,
    [materials, activeMaterialId]
  );

  const activeEmbedUrl = useMemo(() => getEmbeddableFileUrl(activeMaterial), [activeMaterial]);

  const redHighlightCount = useMemo(() => {
    const matches = notesMarkdown.match(/<red>[\s\S]+?<\/red>/gi);
    return matches ? matches.length : 0;
  }, [notesMarkdown]);

  const embeddedNoteImages = useMemo(() => {
    const out: Array<{ alt: string; url: string; rawLine: string }> = [];
    for (const rawLine of notesMarkdown.replace(/\r\n/g, '\n').split('\n')) {
      const t = rawLine.trim();
      const m = t.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
      if (m) out.push({ alt: m[1].trim() || 'Image', url: m[2], rawLine: t });
    }
    return out;
  }, [notesMarkdown]);

  // Convert WebP/other clipboard formats to PNG so Google Docs insertInlineImage accepts 100% of photos/screenshots!
  const normalizeImageForGoogleDocs = async (file: File): Promise<File> => {
    const t = (file.type || '').toLowerCase();
    if (t === 'image/png' || t === 'image/jpeg' || t === 'image/jpg' || t === 'image/gif') {
      return file;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(bitmap, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) return file;
      const base = (file.name || 'screenshot').replace(/\.[a-zA-Z0-9]+$/, '');
      return new File([blob], `${base}.png`, { type: 'image/png' });
    } catch {
      return file;
    }
  };

  const handleUploadAndInsertNoteImage = async (file: File, labelOverride?: string) => {
    if (!selectedSession || uploadingNoteImage) return;
    setUploadingNoteImage(true);
    setWorkspaceError(null);
    try {
      const normalized = await normalizeImageForGoogleDocs(file);
      const fd = new FormData();
      fd.append('file', normalized);
      fd.append('sessionId', selectedSession.id);
      fd.append(
        'label',
        labelOverride ||
          (file.name && file.name !== 'image.png'
            ? file.name.replace(/\.[a-zA-Z0-9]+$/, '')
            : `Screenshot (${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`)
      );
      const res = await fetch('/api/school/workspace/upload-image', { method: 'POST', body: fd });
      const data = await res.json();
      if (!data.success || !data.imageUrl) {
        throw new Error(data.error || 'Could not upload image.');
      }
      const caption = data.label || 'Screenshot';
      if (editorView === 'visual' && richEditorRef.current) {
        richEditorRef.current.insertImage(data.imageUrl, caption);
      } else {
        insertAtCursor(`\n![${caption}](${data.imageUrl})\n`);
      }
      setWorkspaceStatus(
        `🖼️ Embedded "${caption}" into notes — press Save → GDoc (Ctrl+S) to insert it into your Master Google Doc!`
      );
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploadingNoteImage(false);
      if (noteImageInputRef.current) noteImageInputRef.current.value = '';
    }
  };

  const handleInsertSlidePageIntoNotes = (sl: SlideAsset) => {
    if (!sl.imageUrl) return;
    const deckLabel = (activeMaterial?.file_name || selectedSession?.title || 'Deck')
      .replace(/\.[a-zA-Z0-9]+$/, '')
      .replace(/[\[\]()\r\n]+/g, ' ')
      .trim()
      .slice(0, 42);
    const caption = `Slide ${sl.slideNumber} — ${deckLabel}`;
    if (editorView === 'visual' && richEditorRef.current) {
      richEditorRef.current.insertImage(sl.imageUrl, caption);
    } else {
      insertAtCursor(`\n![${caption}](${sl.imageUrl})\n`);
    }
    setWorkspaceStatus(
      `🖼️ Inserted Slide ${sl.slideNumber} into your notes — press Save → GDoc (Ctrl+S) to embed it directly into your Master Google Doc!`
    );
  };

  const handleRemoveImageFromNotes = (rawLineToRemove: string) => {
    setNotesMarkdown((prev) => {
      const lines = prev.replace(/\r\n/g, '\n').split('\n');
      const idx = lines.findIndex((l) => l.trim() === rawLineToRemove.trim());
      if (idx === -1) return prev;
      lines.splice(idx, 1);
      return lines.join('\n').replace(/\n{3,}/g, '\n\n');
    });
  };

  const handleNoteTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void handleUploadAndInsertNoteImage(file);
          return;
        }
      }
    }
  };

  const handleNoteDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingNoteImage(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.type.startsWith('image/')
    );
    if (files.length > 0) {
      void handleUploadAndInsertNoteImage(files[0]);
    }
  };

  const hasUnsavedChanges = notesMarkdown !== savedMarkdownSnapshot;

  const jumpToSlideNumber = (slideNum: number) => {
    setResourceViewMode('slides');
    setTimeout(() => {
      slideRefs.current[slideNum]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // Notes Panel (Master Google Doc Synced Editor!)
  const renderNotesPane = () => (
    <div className="h-full flex flex-col bg-[#0F1017] rounded-2xl border border-zinc-800/90 overflow-hidden">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-zinc-800/80 bg-[#13141E] flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <BookOpen className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-white truncate">
              {selectedSession ? selectedSession.title : 'Master Google Doc Notes'}
            </span>
            {hasUnsavedChanges && (
              <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/35 font-semibold shrink-0">
                Unsaved
              </span>
            )}
          </div>
          <div className="text-[10px] text-zinc-400 flex items-center gap-1.5 flex-wrap">
            {selectedSession && (
              <>
                {/* 1-Click Green (Complete) / Red (Incomplete) Status Toggle */}
                <button
                  type="button"
                  onClick={() => void handleToggleCompleted(selectedSession)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border transition cursor-pointer ${
                    selectedSession.status_flags?.completed
                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30'
                      : 'bg-rose-500/20 border-rose-400/50 text-rose-200 hover:bg-rose-500/30'
                  }`}
                  title="Toggle Complete (Green) vs Incomplete / In Progress (Red) — syncs directly to Master Google Doc heading!"
                >
                  <span>{selectedSession.status_flags?.completed ? '🟢 Complete' : '🔴 Incomplete'}</span>
                </button>

                {/* Editable Category Dropdown (Fix Miscategorizations Instantly!) */}
                <select
                  value={selectedSession.category || 'lecture'}
                  onChange={(e) =>
                    void handleChangeCategory(
                      selectedSession,
                      e.target.value as CurriculumSessionCategory
                    )
                  }
                  aria-label="Edit session category"
                  title="Change category label (syncs directly to Master Google Doc heading!)"
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-[#0E1019] focus:outline-none cursor-pointer ${
                    getSessionCategoryMeta(selectedSession.category).badgeClass
                  }`}
                >
                  {SESSION_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value} className="bg-[#12131C] text-zinc-100">
                      {opt.icon} {opt.label}
                    </option>
                  ))}
                </select>

                {/* Custom Lecture / Tab Tags + Inline "+ Tag" Picker */}
                {(selectedSession.tags || []).map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-200"
                  >
                    <button
                      type="button"
                      onClick={() => toggleTagFilterChip(t)}
                      className="hover:underline cursor-pointer"
                      title={`Filter sidebar by #${t}`}
                    >
                      #{t}
                    </button>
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

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setTagPopoverOpen((v) => !v);
                      setTagInput('');
                    }}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 hover:border-amber-500/40 text-[10px] font-semibold text-zinc-300 hover:text-amber-200 cursor-pointer"
                    title="Add custom tags to this lecture/tab for custom filtering"
                  >
                    <Tag className="h-2.5 w-2.5 text-amber-400" />
                    <span>+ Tag</span>
                  </button>

                  {tagPopoverOpen && (
                    <div
                      className="absolute left-0 top-full mt-1.5 w-64 rounded-xl bg-[#12131D] border border-amber-500/40 shadow-2xl p-2.5 space-y-2 z-50"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={tagInput}
                          onChange={(e) => setTagInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const clean = tagInput.trim();
                              if (clean) {
                                void handleToggleTagOnSelected(clean);
                                setTagInput('');
                              }
                            }
                          }}
                          placeholder="New tag + Enter (e.g. PT1, ECG)..."
                          className="flex-1 px-2 py-1 rounded-lg bg-[#0A0A0F] border border-zinc-700 focus:border-amber-500/50 text-[11px] text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const clean = tagInput.trim();
                            if (clean) {
                              void handleToggleTagOnSelected(clean);
                              setTagInput('');
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] font-bold text-amber-200 cursor-pointer"
                        >
                          Add
                        </button>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[9px] uppercase tracking-wider font-bold text-zinc-500">
                          Quick Tags (click to toggle)
                        </div>
                        <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                          {Array.from(
                            new Set([
                              ...allTagsWithCounts.map((t) => t.label),
                              ...SUGGESTED_CUSTOM_TAGS,
                            ])
                          ).map((tagOpt) => {
                            const active = (selectedSession.tags || []).some(
                              (t) => t.toLowerCase() === tagOpt.toLowerCase()
                            );
                            return (
                              <button
                                key={tagOpt}
                                type="button"
                                onClick={() => void handleToggleTagOnSelected(tagOpt)}
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border transition cursor-pointer ${
                                  active
                                    ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                                    : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-600'
                                }`}
                              >
                                {active ? '✓ ' : '+ '}#{tagOpt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
            <span className="truncate text-zinc-400">{tabTitle || 'Master Semester Google Doc'}</span>
            {redHighlightCount > 0 && (
              <span className="text-rose-300 font-semibold shrink-0">
                · 🖍️ {redHighlightCount} discussed-in-class
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {selectedSession && (() => {
            const hasActivePrewriteFiles = materials.some(
              (m) => !excludedPrewriteIds.includes(m.id)
            );
            const hasExistingNote = notesMarkdown.trim().length > 0;
            const isHeadingOnlyMode = !hasExistingNote && !hasActivePrewriteFiles;
            return (
            <div className="relative flex items-center gap-1">
              {(hasActivePrewriteFiles || !hasExistingNote) && (
                <button
                  type="button"
                  disabled={prewritingNotes || deletingNotes}
                  onClick={() => {
                    if (hasExistingNote) {
                      setRewritePopoverOpen((v) => !v);
                    } else {
                      void handlePrewriteNotes();
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-indigo-500/25 to-cyan-500/25 border border-cyan-500/40 text-[11px] font-semibold text-cyan-100 hover:brightness-110 disabled:opacity-50 cursor-pointer"
                  title={
                    isHeadingOnlyMode
                      ? 'No files attached — creates the styled heading & Google Doc Quick Jump link so you can type your own notes'
                      : hasExistingNote
                      ? 'Rewrite this pre-written note in Maggie’s Notes style with embedded visuals (optional custom guidance)'
                      : 'Have Gemini pre-write detailed Maggie-style notes + visual figures into your Master Google Doc'
                  }
                >
                  <Sparkles className={`h-3 w-3 ${prewritingNotes ? 'animate-spin' : ''}`} />
                  <span>
                    {prewritingNotes
                      ? isHeadingOnlyMode
                        ? 'Creating...'
                        : 'Writing...'
                      : isHeadingOnlyMode
                      ? 'Create Heading'
                      : hasExistingNote
                      ? 'Rewrite'
                      : 'Pre-Write'}
                  </span>
                </button>
              )}

              {rewritePopoverOpen && (
                <div
                  className="absolute right-0 top-full mt-1.5 w-72 rounded-xl bg-[#12131D] border border-cyan-500/45 shadow-2xl p-3 space-y-2 z-50"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-cyan-200">
                      ✨ Rewrite Pre-Written Note
                    </span>
                    <button
                      type="button"
                      onClick={() => setRewritePopoverOpen(false)}
                      className="text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="text-[10px] text-zinc-400">
                    Replaces this note using Maggie&apos;s Notes depth, callouts, tables &amp; slide figures (skipping any excluded files).
                  </p>
                  <textarea
                    rows={2}
                    value={rewriteInstructions}
                    onChange={(e) => setRewriteInstructions(e.target.value)}
                    placeholder="Optional guidance (e.g. 'More detail on ionic currents & Panopto pearls')..."
                    className="w-full rounded-lg bg-[#090A10] border border-zinc-700 focus:border-cyan-500/50 p-2 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none resize-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRewritePopoverOpen(false)}
                      className="px-2 py-1 rounded-lg text-[10px] text-zinc-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={prewritingNotes}
                      onClick={() => void handlePrewriteNotes(rewriteInstructions)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 text-[10px] font-bold text-white hover:brightness-110 disabled:opacity-50 cursor-pointer"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>Rewrite Now</span>
                    </button>
                  </div>
                </div>
              )}

              {notesMarkdown.trim().length > 0 && (
                <button
                  type="button"
                  disabled={deletingNotes || prewritingNotes}
                  onClick={() => void handleDeleteSessionNotes()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/28 border border-rose-500/40 text-[11px] font-semibold text-rose-200 disabled:opacity-40 cursor-pointer"
                  title="Delete this pre-written note from Kevin-OS & your Google Doc so you can rewrite fresh"
                >
                  <Trash2 className="h-3 w-3" />
                  <span className="hidden xl:inline">{deletingNotes ? 'Deleting...' : 'Delete Note'}</span>
                </button>
              )}
            </div>
            );
          })()}
          {selectedSession && (
            <button
              type="button"
              disabled={loadingNotes}
              onClick={() => void selectSession(selectedSession)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-40 cursor-pointer"
              title="Pull latest edits & RED highlights for this session from Google Docs into Kevin-OS"
            >
              <Download className="h-3 w-3 text-cyan-400" />
              <span className="hidden sm:inline">Pull</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncingBlockToVault}
            onClick={() => void handleSyncBlockGdocToVault()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/12 hover:bg-emerald-500/24 border border-emerald-500/35 text-[11px] text-emerald-200 disabled:opacity-40 cursor-pointer"
            title="Sync all edits & RED highlights made directly in this Block's Google Doc back into Kevin-OS Vault"
          >
            <RefreshCw className={`h-3 w-3 text-emerald-400 ${syncingBlockToVault ? 'animate-spin' : ''}`} />
            <span className="hidden md:inline">{syncingBlockToVault ? 'Syncing...' : 'Sync GDoc → Vault'}</span>
          </button>
          <button
            type="button"
            disabled={savingNotes || !selectedSession}
            onClick={() => void handleSaveNotes()}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition disabled:opacity-40 cursor-pointer ${
              hasUnsavedChanges
                ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-100 hover:bg-emerald-500/35'
                : 'bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-cyan-500/40'
            }`}
            title="Save edits & sync real Red RGB highlights to your Block Google Doc (Ctrl+S)"
          >
            <Save className="h-3 w-3" />
            <span>{savingNotes ? 'Syncing...' : 'Save → GDoc'}</span>
          </button>
          {(tabUrl || selectedSession?.gdoc_url) && (
            <a
              href={tabUrl || selectedSession?.gdoc_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/40 hover:bg-cyan-500/25 text-[11px] font-semibold text-cyan-200"
              title={
                (tabUrl || selectedSession?.gdoc_url || '').includes('#heading=')
                  ? "Jump straight to this note's exact location in Google Docs (opens new window)"
                  : 'Open this Week tab directly in Google Docs (opens new window)'
              }
            >
              <ExternalLink className="h-3 w-3" />
              <span className="hidden sm:inline">
                {(tabUrl || selectedSession?.gdoc_url || '').includes('#heading=') ? 'GDoc Page' : 'Open GDoc'}
              </span>
            </a>
          )}
        </div>
      </div>

      {/* Rich OneNote / Google Docs WYSIWYG Formatting Toolbar */}
      <div className="px-3 py-1.5 border-b border-zinc-800/70 bg-[#0C0C13] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('h2')}
            className="px-1.5 py-1 rounded-lg hover:bg-zinc-800 text-[11px] font-bold text-cyan-200 hover:text-white cursor-pointer"
            title="Section Heading"
          >
            H2
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('h3')}
            className="px-1.5 py-1 rounded-lg hover:bg-zinc-800 text-[11px] font-bold text-indigo-200 hover:text-white cursor-pointer"
            title="Subheading"
          >
            H3
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('paragraph')}
            className="px-1.5 py-1 rounded-lg hover:bg-zinc-800 text-[11px] font-medium text-zinc-400 hover:text-white cursor-pointer"
            title="Normal paragraph text"
          >
            Text
          </button>
          <div className="h-4 w-px bg-zinc-800 mx-0.5" />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('bold')}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer"
            title="Bold (Ctrl+B)"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('italic')}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer"
            title="Italic (Ctrl+I)"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('bullet')}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer"
            title="Bullet list"
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('highlight')}
            className="px-1.5 py-1 rounded-lg bg-amber-400/15 hover:bg-amber-400/28 border border-amber-400/35 text-[10px] font-bold text-amber-200 cursor-pointer"
            title="Toggle yellow highlight on selected text"
          >
            Highlight
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('callout_tip')}
            className="px-1.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-[10px] font-semibold text-cyan-200 cursor-pointer"
            title="Insert a Maggie-style Key Distinction callout box"
          >
            💡 Tip
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('callout_warning')}
            className="px-1.5 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[10px] font-semibold text-amber-200 cursor-pointer"
            title="Insert a Clinical Warning callout box"
          >
            ⚠️ Warn
          </button>
          <input
            ref={noteImageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadAndInsertNoteImage(f);
            }}
          />
          <button
            type="button"
            disabled={uploadingNoteImage || !selectedSession}
            onClick={() => noteImageInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/24 border border-cyan-500/35 text-[11px] font-semibold text-cyan-200 disabled:opacity-40 cursor-pointer"
            title="Insert a photo or screenshot (also supports Ctrl+V paste or drag-and-drop directly into notes!)"
          >
            {uploadingNoteImage ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <ImageIcon className="h-3 w-3" />
            )}
            <span>{uploadingNoteImage ? 'Uploading...' : 'Image'}</span>
          </button>
          <div className="h-4 w-px bg-zinc-800 mx-0.5" />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerRichFormat('red')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/28 border border-rose-500/40 text-[11px] font-bold text-rose-300 cursor-pointer"
            title="Mark selected text (or current line) RED = Actually Discussed in Class (Ctrl+Shift+R)"
          >
            <Highlighter className="h-3 w-3" />
            <span>Mark RED</span>
          </button>
          <button
            type="button"
            disabled={auditingAnki || !selectedSession}
            onClick={() => void handleAuditRedAnki()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/12 hover:bg-violet-500/22 border border-violet-500/35 text-[11px] font-semibold text-violet-200 disabled:opacity-40 cursor-pointer"
            title="Run Smart Anki Diff from all your edited notes (black text + optional red), prioritizing recurring high-yield topics"
          >
            <Brain className="h-3 w-3" />
            <span className="hidden md:inline">{auditingAnki ? 'Auditing...' : 'Notes → Anki'}</span>
          </button>
        </div>

        <div className="inline-flex p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px]">
          <button
            type="button"
            onClick={() => {
              if (editorView !== 'visual') {
                setEditorView('visual');
                setEditorReloadSeq((n) => n + 1);
              }
            }}
            className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
              editorView === 'visual' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
            title="Visual Rich-Text Editor (headings, colors, tables & inline images)"
          >
            Visual
          </button>
          <button
            type="button"
            onClick={() => {
              if (editorView === 'visual' && richEditorRef.current) {
                setNotesMarkdown(richEditorRef.current.getMarkdown());
              }
              setEditorView('source');
            }}
            className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
              editorView === 'source' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
            title="Raw Markdown source"
          >
            MD
          </button>
        </div>
      </div>

      {/* Editor Body: True Visual WYSIWYG Document Editor (with Ctrl+V screenshots & drag-drop photos!) */}
      <div
        className={`flex-1 min-h-0 flex flex-col overflow-hidden relative ${
          draggingNoteImage ? 'ring-2 ring-inset ring-cyan-400 bg-cyan-500/10' : ''
        }`}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
            e.preventDefault();
            setDraggingNoteImage(true);
          }
        }}
        onDragLeave={() => setDraggingNoteImage(false)}
        onDrop={handleNoteDrop}
      >
        {draggingNoteImage && (
          <div className="absolute inset-0 z-20 bg-[#0B0C14]/85 backdrop-blur-xs flex flex-col items-center justify-center gap-2 pointer-events-none">
            <ImageIcon className="h-8 w-8 text-cyan-400" />
            <span className="text-sm font-bold text-cyan-200">
              Drop screenshot or photo to embed in notes &amp; Master Google Doc
            </span>
          </div>
        )}

        {loadingNotes ? (
          <div className="flex-1 flex items-center justify-center text-xs text-zinc-500 gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
            <span>Loading Master Google Doc notes...</span>
          </div>
        ) : editorView === 'visual' ? (
          <RichNoteEditor
            ref={richEditorRef}
            markdown={notesMarkdown}
            reloadKey={`${selectedSession?.id || 'none'}:${editorReloadSeq}`}
            placeholder="Click Pre-Write to generate clean Maggie-style notes with visual diagrams, or start typing right here (Ctrl+V to paste screenshots, Ctrl+Shift+R to mark RED, Ctrl+S to sync to Google Docs)..."
            onChange={(nextMd) => setNotesMarkdown(nextMd)}
            onPasteImage={(file) => void handleUploadAndInsertNoteImage(file)}
            onZoomImage={setZoomedNoteImage}
            onClickSlideRef={jumpToSlideNumber}
          />
        ) : (
          <textarea
            ref={textareaRef}
            value={notesMarkdown}
            onChange={(e) => setNotesMarkdown(e.target.value)}
            onPaste={handleNoteTextareaPaste}
            placeholder="Raw Markdown source..."
            className="flex-1 w-full resize-none bg-[#0B0C12] p-5 text-xs font-mono text-zinc-200 leading-relaxed focus:outline-none"
          />
        )}
      </div>
    </div>
  );

  // Resource Viewer Panel (Slides PDF / PowerPoint / Word Doc / Module Text / Panopto Transcript!)
  const renderResourcePane = () => {
    const slides = (Array.isArray(activeMaterial?.slides_json) ? activeMaterial.slides_json : []) as SlideAsset[];
    const segments = (
      Array.isArray(activeMaterial?.transcript_segments) ? activeMaterial.transcript_segments : []
    ) as TranscriptSegment[];
    const filterQ = inResourceFilter.trim().toLowerCase();

    const visibleSlides = filterQ
      ? slides.filter(
          (sl) =>
            String(sl.text || '').toLowerCase().includes(filterQ) ||
            String(sl.ocrText || '').toLowerCase().includes(filterQ) ||
            String(sl.slideNumber) === filterQ
        )
      : slides;

    const visibleSegments = filterQ
      ? segments.filter((seg) => String(seg.text || '').toLowerCase().includes(filterQ))
      : segments;

    return (
      <div className="h-full flex flex-col bg-[#0F1017] rounded-2xl border border-zinc-800/90 overflow-hidden">
        {/* Resource File Tabs + Action Bar */}
        <div className="px-3 py-2 border-b border-zinc-800/80 bg-[#13141E] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none flex-1 min-w-0">
              {materials.length === 0 ? (
                <span className="text-xs text-zinc-400">No files attached yet</span>
              ) : (
                materials.map((m) => {
                  const isAct = activeMaterial?.id === m.id;
                  const isExcluded = excludedPrewriteIds.includes(m.id);
                  return (
                    <div
                      key={m.id}
                      className={`group inline-flex items-center rounded-lg border transition shrink-0 ${
                        isAct
                          ? 'bg-cyan-500/20 border-cyan-500/45 text-white'
                          : 'bg-[#0B0C12] border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      } ${isExcluded ? 'opacity-65 border-dashed border-amber-500/45' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveMaterialId(m.id);
                          const hasSlides = Array.isArray(m.slides_json) && m.slides_json.length > 0;
                          setResourceViewMode(hasSlides ? 'slides' : getEmbeddableFileUrl(m) ? 'embed' : 'slides');
                        }}
                        className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer"
                        title={
                          isExcluded
                            ? `${m.file_name} (Excluded from Pre-Write)`
                            : m.file_name
                        }
                      >
                        {m.file_type === 'pptx' ? (
                          <FileSpreadsheet className="h-3 w-3 text-amber-300" />
                        ) : m.file_type === 'transcript_srt' || m.file_type === 'transcript_txt' ? (
                          <Video className="h-3 w-3 text-violet-300" />
                        ) : (
                          <FileText
                            className={`h-3 w-3 ${
                              m.file_type === 'reading' ? 'text-amber-300' : 'text-cyan-300'
                            }`}
                          />
                        )}
                        <span className={`max-w-[150px] truncate ${isExcluded ? 'line-through' : ''}`}>
                          {m.file_name}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={deletingMaterialId === m.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteMaterial(m);
                        }}
                        className="pr-1.5 pl-0.5 py-1 text-zinc-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                        title={`Remove "${m.file_name}" from this lecture`}
                        aria-label={`Remove ${m.file_name}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {selectedSession?.elentra_url && (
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
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200 disabled:opacity-45 cursor-pointer"
                  title={
                    vivaldi.extensionConnected
                      ? 'Silently grab slides, Mini-Text notes, Module Text & Panopto transcripts in Vivaldi (0 AI quota)'
                      : 'Reload Vivaldi Co-Pilot extension v1.4.0 to enable silent 1-click grabbing'
                  }
                >
                  <Zap className="h-3 w-3 text-emerald-400" />
                  <span>{vivaldi.isRunning ? 'Grabbing...' : 'Grab'}</span>
                </button>
              )}
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                accept=".pdf,.pptx,.docx,.srt,.vtt,.txt"
                className="hidden"
                onChange={(e) => void handleQuickUpload(e.target.files)}
              />
              <button
                type="button"
                disabled={uploadingFile || !selectedSession}
                onClick={() => uploadInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
                title="Upload PDF, PPTX, DOCX, or SRT to this lecture"
              >
                <Upload className="h-3 w-3 text-cyan-400" />
                <span>{uploadingFile ? 'Uploading...' : 'Upload'}</span>
              </button>
              {selectedSession &&
                typeof window !== 'undefined' &&
                window.kevinDesktop?.openModuleCaptureWindow && (
                  <button
                    type="button"
                    onClick={() =>
                      void window.kevinDesktop?.openModuleCaptureWindow?.({
                        sessionId: selectedSession.id,
                        sessionTitle: selectedSession.title,
                        elentraUid: selectedSession.elentra_uid || undefined,
                        elentraUrl: selectedSession.elentra_url || undefined,
                        panoptoUrl: selectedSession.panopto_url || undefined,
                        blockId: selectedSession.block_id || null,
                        blockName: selectedSession.block_name,
                        weekNumber: selectedSession.week_number || null,
                        semesterKey: selectedSession.semester_key,
                        category: selectedSession.category,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-[11px] text-cyan-200 cursor-pointer"
                    title="Open Elentra / Rise Module Capture Window"
                  >
                    <Laptop className="h-3 w-3" />
                    <span className="hidden sm:inline">Capture</span>
                  </button>
                )}
            </div>
          </div>

          {/* Sub-bar: Slide Printout vs Embed toggle, Zoom, In-File Search & Open Local */}
          {activeMaterial && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
                <div className="relative flex-1 max-w-[220px]">
                  <Search className="h-3 w-3 text-zinc-500 absolute left-2 top-2" />
                  <input
                    type="text"
                    value={inResourceFilter}
                    onChange={(e) => setInResourceFilter(e.target.value)}
                    placeholder="Find inside this file..."
                    className="w-full pl-7 pr-2 py-1 rounded-lg bg-[#0A0A0F] border border-zinc-800 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500/40"
                  />
                </div>

                {activeEmbedUrl && (
                  <div className="inline-flex p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setResourceViewMode('embed')}
                      className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                        resourceViewMode === 'embed' ? 'bg-cyan-500/25 text-cyan-100' : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Original File
                    </button>
                    {slides.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setResourceViewMode('slides')}
                        className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                          resourceViewMode === 'slides' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Text ({slides.length})
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {slides.length > 0 && resourceViewMode === 'slides' && (
                  <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
                    <button
                      type="button"
                      onClick={() => setSlideZoom((z) => Math.max(70, z - 15))}
                      className="text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <ZoomOut className="h-3 w-3" />
                    </button>
                    <span className="font-mono text-[10px] text-zinc-300 w-8 text-center">{slideZoom}%</span>
                    <button
                      type="button"
                      onClick={() => setSlideZoom((z) => Math.min(145, z + 15))}
                      className="text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <ZoomIn className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {activeMaterial && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleLinkFileIntoNotes(activeMaterial)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/24 border border-cyan-500/35 text-[10px] font-semibold text-cyan-200 cursor-pointer"
                      title="Insert a clickable Google Drive link to this full PDF/Word doc inside your Google Doc notes"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Link in GDoc</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleImportDocTextIntoNotes(activeMaterial)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/28 border border-indigo-400/40 text-[10px] font-semibold text-indigo-100 cursor-pointer"
                      title="Import extracted text from this Word doc or PDF into your editable left Notes pane & Master Google Doc"
                    >
                      <FileText className="h-3 w-3" />
                      <span>Import Text</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleExcludeFromPrewrite(activeMaterial.id)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                        excludedPrewriteIds.includes(activeMaterial.id)
                          ? 'bg-zinc-900 border-amber-500/45 text-amber-300 hover:bg-amber-500/15'
                          : 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/22'
                      }`}
                      title={
                        excludedPrewriteIds.includes(activeMaterial.id)
                          ? 'Currently SKIPPED during Pre-Write — click to re-include'
                          : 'Included in Pre-Write — click to keep attached while skipping it when pre-writing notes'
                      }
                    >
                      <span>
                        {excludedPrewriteIds.includes(activeMaterial.id) ? '⊘ Skip Pre-Write' : '✓ In Pre-Write'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setReassignMaterial(activeMaterial)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/28 border border-amber-400/40 text-[10px] font-semibold text-amber-200 cursor-pointer"
                      title="Move/reassign this file to a different lecture or module card"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                      <span>Move</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingMaterialId === activeMaterial.id}
                      onClick={() => void handleDeleteMaterial(activeMaterial)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/28 border border-rose-500/40 text-[10px] font-semibold text-rose-200 disabled:opacity-40 cursor-pointer"
                      title="Remove this file from the lecture (does not delete your local OneDrive file)"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{deletingMaterialId === activeMaterial.id ? 'Removing...' : 'Remove'}</span>
                    </button>
                  </>
                )}

                {activeMaterial && getDirectFileStreamUrl(activeMaterial) && (
                  <a
                    href={getDirectFileStreamUrl(activeMaterial)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[10px] font-semibold text-emerald-200"
                    title="Open original PDF / file natively in a new tab (best full-screen viewer on iPhone & PC!)"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Open File ↗</span>
                  </a>
                )}

                {activeMaterial && getDriveViewUrl(activeMaterial) && (
                  <a
                    href={getDriveViewUrl(activeMaterial)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] font-semibold text-zinc-200"
                    title="Open original file in Google Drive"
                  >
                    <ExternalLink className="h-3 w-3 text-cyan-400" />
                    <span>Drive</span>
                  </a>
                )}

                {selectedSession?.panopto_url && (
                  <a
                    href={selectedSession.panopto_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/15 border border-violet-500/35 text-[10px] font-semibold text-violet-200"
                    title="Open Panopto recording (great for second monitor!)"
                  >
                    <Video className="h-3 w-3" />
                    <span>Panopto ↗</span>
                  </a>
                )}

                {activeMaterial.local_path &&
                  !/^https?:\/\//i.test(activeMaterial.local_path) &&
                  typeof window !== 'undefined' &&
                  window.kevinDesktop?.openLocalPath && (
                    <button
                      type="button"
                      onClick={() => void window.kevinDesktop?.openLocalPath(activeMaterial.local_path)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-700 text-[10px] text-zinc-200 hover:border-cyan-500/40 cursor-pointer"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Local</span>
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>

        {/* Resource Body */}
        <div className="flex-1 min-h-0 overflow-auto bg-[#0A0B10]">
          {!activeMaterial ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-3 text-xs text-zinc-500">
              <FileText className="h-8 w-8 text-zinc-700" />
              <div className="space-y-1 max-w-sm">
                <p className="text-zinc-300 font-medium">No slides or documents attached to this lecture yet.</p>
                <p>
                  Click <strong>Upload</strong> above (supports PDF, PowerPoint, Word, Panopto SRT) or open the{' '}
                  <strong>Capture Window</strong> to pull slides straight from Elentra.
                </p>
              </div>
            </div>
          ) : resourceViewMode === 'embed' && activeEmbedUrl ? (
            <iframe
              src={activeEmbedUrl}
              title={activeMaterial.file_name}
              className="w-full h-full border-0 bg-white"
            />
          ) : slides.length > 0 ? (
            /* Full-Width Continuous Vertical Slide Printout (scales edge-to-edge on ultrawide monitors!) */
            <div className="p-2 sm:p-3 space-y-4">
              {visibleSlides.map((sl) => (
                <div
                  key={sl.slideNumber}
                  ref={(el) => {
                    slideRefs.current[sl.slideNumber] = el;
                  }}
                  className="mx-auto rounded-2xl bg-[#12131C] border border-zinc-800/90 overflow-hidden shadow-lg"
                  style={{
                    width: `${slideZoom}%`,
                    minWidth: slideZoom > 100 ? `${slideZoom}%` : undefined,
                  }}
                >
                  <div className="px-3.5 py-2 bg-[#171825] border-b border-zinc-800/80 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-bold text-cyan-300">
                      Slide {sl.slideNumber} / {slides.length}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {sl.imageUrl && (
                        <button
                          type="button"
                          onClick={() => handleInsertSlidePageIntoNotes(sl)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/45 text-[10px] font-semibold text-indigo-100 cursor-pointer"
                          title={`Insert Slide ${sl.slideNumber} image directly into your notes & Master Google Doc`}
                        >
                          <ImageIcon className="h-2.5 w-2.5" />
                          <span>Insert Slide</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => insertAtCursor(` [Slide ${sl.slideNumber}] `)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10px] font-semibold text-cyan-200 cursor-pointer"
                        title={`Insert [Slide ${sl.slideNumber}] citation into your notes`}
                      >
                        <Pin className="h-2.5 w-2.5" />
                        <span>Cite [Slide {sl.slideNumber}]</span>
                      </button>
                    </div>
                  </div>

                  {sl.imageUrl && (
                    <div className="bg-white">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={sl.imageUrl}
                        alt={`Slide ${sl.slideNumber}`}
                        className="w-full h-auto block"
                        loading="lazy"
                      />
                    </div>
                  )}

                  {(sl.text || sl.ocrText) && (
                    <div className="p-3.5 text-xs text-zinc-300 leading-relaxed space-y-1.5 border-t border-zinc-800/70">
                      {sl.text && <p>{renderHighlightedSnippet(sl.text, inResourceFilter)}</p>}
                      {sl.ocrText && (
                        <p className="text-[11px] text-indigo-300/90">
                          <strong>Diagram OCR:</strong> {renderHighlightedSnippet(sl.ocrText, inResourceFilter)}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : segments.length > 0 ? (
            /* Timestamped Panopto Transcript Reader */
            <div className="p-4 space-y-2">
              {visibleSegments.map((seg, idx) => {
                const jumpHref = selectedSession?.panopto_url
                  ? `${selectedSession.panopto_url}${selectedSession.panopto_url.includes('?') ? '&' : '?'}start=${Math.floor(seg.startSecs || 0)}`
                  : '';
                return (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-[#12131C] border border-zinc-800/80 flex items-start gap-3 text-xs"
                  >
                    <div className="flex flex-col items-start gap-1 shrink-0">
                      {jumpHref ? (
                        <a
                          href={jumpHref}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-500/40 text-violet-200 font-mono text-[10px] font-bold hover:bg-violet-500/30"
                        >
                          ▶ {seg.timeStr}
                        </a>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono text-[10px]">
                          {seg.timeStr}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => insertAtCursor(` [Panopto ${seg.timeStr}] `)}
                        className="text-[10px] text-cyan-400 hover:underline cursor-pointer"
                      >
                        + Cite
                      </button>
                    </div>
                    <p className="text-zinc-200 leading-relaxed flex-1">
                      {renderHighlightedSnippet(seg.text, inResourceFilter)}
                    </p>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Clean Word (.docx) / Module Text / Reading Document Viewer */
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
                <span className="text-xs font-bold text-white">{activeMaterial.file_name}</span>
                <button
                  type="button"
                  onClick={() =>
                    insertAtCursor(`\n> From ${activeMaterial.file_name}: `)
                  }
                  className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
                >
                  + Cite in Notes
                </button>
              </div>
              <div className="text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap">
                {renderHighlightedSnippet(activeMaterial.extracted_text || 'No extracted text available.', inResourceFilter)}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={
        fullScreenFocus
          ? 'fixed inset-0 z-[70] bg-[#0A0A0D] p-2 sm:p-3 flex flex-col gap-2 overflow-hidden'
          : 'space-y-3'
      }
    >
      {/* Top OneNote Global Search + Split Layout Controls */}
      <div className="p-2.5 rounded-2xl bg-[#101017] border border-zinc-800/90 flex flex-wrap items-center justify-between gap-2 relative shrink-0">
        <div className="flex items-center gap-1.5 flex-1 min-w-[220px]">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-white cursor-pointer"
            title={sidebarOpen ? 'Hide OneNote navigation rail' : 'Show OneNote navigation rail'}
          >
            {sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>

          {/* Quick Prev / Next + Instant Ctrl+G Lecture Jumper (works in Full Screen even with sidebar hidden!) */}
          <div className="inline-flex items-center rounded-xl bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => stepAdjacentSession(-1)}
              className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              title="Previous lecture/assignment"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setJumpModalOpen(true);
                setJumpFilter('');
                setTimeout(() => jumpInputRef.current?.focus(), 40);
              }}
              className="px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200 hover:text-white hover:bg-zinc-800 border-x border-zinc-800 flex items-center gap-1.5 max-w-[180px] sm:max-w-[230px] cursor-pointer"
              title="Quick-jump to any lecture or assignment in this week or semester (Ctrl+G)"
            >
              <span className="truncate">
                {selectedSession
                  ? `Wk ${selectedSession.week_number || 1} · ${
                      selectedSession.status_flags?.completed ? '🟢' : '🔴'
                    } ${getSessionCategoryMeta(selectedSession.category).icon} ${selectedSession.title}`
                  : 'Jump to Lecture'}
              </span>
              <kbd className="hidden lg:inline text-[9px] font-mono px-1 py-0.2 rounded bg-zinc-950 border border-zinc-700 text-zinc-400 shrink-0">
                Ctrl+G
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => stepAdjacentSession(1)}
              className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              title="Next lecture/assignment"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* OneNote-Style Instant Exact + Gemini AI Concept Search */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runWorkspaceSearch(searchQuery, useAiSearch);
            }}
            className="relative flex-1 max-w-xl flex items-center gap-1.5"
          >
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 text-cyan-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => {
                  if (searchHits.length > 0) setSearchOpen(true);
                }}
                placeholder="OneNote Search: find exact words or concepts across ALL lectures & notes..."
                className="w-full pl-9 pr-8 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white placeholder:text-zinc-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchHits([]);
                    setSearchOpen(false);
                  }}
                  className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={searching || searchQuery.trim().length < 2}
              onClick={() => setUseAiSearch(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-indigo-500/20 to-cyan-500/20 hover:from-indigo-500/30 hover:to-cyan-500/30 border border-cyan-500/40 text-xs font-semibold text-cyan-200 disabled:opacity-40 shrink-0 cursor-pointer"
              title="Run Gemini AI semantic & concept-expansion search across every lecture and note"
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">AI Concept Search</span>
            </button>
          </form>
        </div>

        {/* Split-Screen Controls: Swap Sides + Ratio */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              const next = !notesOnLeft;
              setNotesOnLeft(next);
              persistLayout(next, splitRatio);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 hover:border-cyan-500/45 text-xs font-semibold text-zinc-200 transition cursor-pointer"
            title="Switch Master Google Doc and Resource Viewer between Left & Right sides"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" />
            <span>{notesOnLeft ? 'Doc Left · Slides Right' : 'Slides Left · Doc Right'}</span>
          </button>

          <div className="hidden md:inline-flex p-0.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-[10px]">
            {([40, 50, 60] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => {
                  setSplitRatio(r);
                  persistLayout(notesOnLeft, r);
                }}
                className={`px-2 py-1 rounded-lg font-mono font-semibold cursor-pointer ${
                  splitRatio === r ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {r}/{100 - r}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setFullScreenFocus((prev) => {
                const next = !prev;
                if (next) setSidebarOpen(false);
                return next;
              });
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
              fullScreenFocus
                ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-100 hover:bg-cyan-500/30'
                : 'bg-gradient-to-r from-indigo-500/15 to-cyan-500/15 hover:from-indigo-500/25 hover:to-cyan-500/25 border-cyan-500/35 text-cyan-200'
            }`}
            title={
              fullScreenFocus
                ? 'Exit Full-Screen Study Mode (Esc)'
                : 'Hide Kevin-OS sidebar & top header for 100% Full-Screen Notes + Slides!'
            }
          >
            {fullScreenFocus ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{fullScreenFocus ? 'Exit Full Screen' : 'Full Screen'}</span>
          </button>

          {!fullScreenFocus && (
            <button
              type="button"
              onClick={() => {
                if (vivaldi.isRunning && !vivaldi.trackerVisible) {
                  vivaldi.showTracker();
                  return;
                }
                setGrabWeekInitialNum(currentTarget?.weekNumber || selectedSession?.week_number || 1);
                setGrabWeekModalOpen(true);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                vivaldi.isRunning
                  ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-100 animate-pulse'
                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200'
              }`}
              title={
                vivaldi.extensionConnected
                  ? `Proactively grab all files, module text & Panopto transcripts for an entire week via silent Vivaldi Bridge v${vivaldi.extensionVersion}`
                  : 'Proactively grab an entire week silently via Vivaldi Co-Pilot extension v1.4.0'
              }
            >
              <Rocket className="h-3.5 w-3.5 text-emerald-400" />
              <span>
                {vivaldi.isRunning
                  ? `Grabbing ${vivaldi.grabState?.grabProgress?.percent ?? 0}%`
                  : 'Grab Week'}
              </span>
              {vivaldi.extensionConnected && !vivaldi.isRunning && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          )}

          {onJumpToAnkiInbox && !fullScreenFocus && (
            <button
              type="button"
              onClick={onJumpToAnkiInbox}
              className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-violet-500/12 hover:bg-violet-500/22 border border-violet-500/35 text-xs font-medium text-violet-200 cursor-pointer"
            >
              <Brain className="h-3.5 w-3.5" />
              <span>Anki Inbox</span>
            </button>
          )}
        </div>

        {/* OneNote-Style Global Search Results Dropdown */}
        {searchOpen && (searchHits.length > 0 || searching || aiSearchSummary) && (
          <div className="absolute left-0 right-0 top-full mt-2 z-40 rounded-2xl bg-[#12131D] border border-cyan-500/40 shadow-2xl max-h-[60vh] overflow-y-auto p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-800">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-white">
                  {searching ? 'Searching across all lectures & notes...' : `${searchHits.length} matching lecture(s) / note(s)`}
                </span>
                {expandedConcepts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-indigo-300">✨ AI concepts:</span>
                    {expandedConcepts.map((c) => (
                      <span
                        key={c}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {aiSearchSummary && (
              <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-xs text-indigo-100">
                <strong className="text-indigo-300">✨ Concept Anchor:</strong> {aiSearchSummary}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {searchHits.map((hit) => (
                <div
                  key={hit.sessionId}
                  className="p-3 rounded-xl bg-[#0B0C13] border border-zinc-800 hover:border-cyan-500/50 transition space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const target = sessions.find((s) => s.id === hit.sessionId);
                        if (target) {
                          if (target.semester_key === 'fall-2026') setSemesterView('fall-2026');
                          else setSemesterView('winter-2027');
                          void selectSession(target, {
                            targetMaterialId: hit.snippets[0]?.materialId,
                            targetSlideNumber: hit.snippets[0]?.slideNumber,
                          });
                        }
                        setSearchOpen(false);
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="text-xs font-bold text-white hover:text-cyan-200 truncate">
                        {hit.sessionTitle}
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        {hit.blockName} · {hit.weekNumber > 0 ? `Week ${hit.weekNumber}` : 'Review / Reference'} · {hit.matchCount} match{hit.matchCount === 1 ? '' : 'es'}
                      </div>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      {(() => {
                        const matchSess = sessions.find((s) => s.id === hit.sessionId);
                        return matchSess?.gdoc_url ? (
                          <a
                            href={matchSess.gdoc_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/28 border border-cyan-500/35 text-cyan-200"
                            title="Open exact note location in Google Docs (new window)"
                          >
                            <span>GDoc</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        ) : null;
                      })()}
                      <span
                        className={`text-[9px] uppercase font-bold px-1.5 py-0.5 rounded shrink-0 ${
                          hit.matchType === 'exact'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : hit.matchType === 'both'
                            ? 'bg-cyan-500/15 text-cyan-300'
                            : 'bg-indigo-500/15 text-indigo-300'
                        }`}
                      >
                        {hit.matchType === 'ai_concept' ? '✨ AI' : hit.matchType}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {hit.snippets.slice(0, 2).map((sn, si) => (
                      <button
                        key={si}
                        type="button"
                        onClick={() => {
                          const target = sessions.find((s) => s.id === hit.sessionId);
                          if (target) {
                            if (target.semester_key === 'fall-2026') setSemesterView('fall-2026');
                            else setSemesterView('winter-2027');
                            void selectSession(target, {
                              targetMaterialId: sn.materialId,
                              targetSlideNumber: sn.slideNumber,
                            });
                          }
                          setSearchOpen(false);
                        }}
                        className="w-full text-left p-2 rounded-lg bg-zinc-900/70 hover:bg-zinc-800/80 text-[11px] space-y-0.5 cursor-pointer"
                      >
                        <div className={`text-[10px] font-semibold ${sn.isRed ? 'text-rose-300' : 'text-cyan-300'}`}>
                          {sn.sourceLabel}
                        </div>
                        <div className="text-zinc-300 line-clamp-2">
                          {renderHighlightedSnippet(sn.excerpt, searchQuery)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Inline Status / Error Toast */}
      {(workspaceStatus || workspaceError) && (
        <div
          className={`px-3.5 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            workspaceError
              ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
              : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
          }`}
        >
          <span>{workspaceError || workspaceStatus}</span>
          <button
            type="button"
            onClick={() => {
              setWorkspaceError(null);
              setWorkspaceStatus(null);
            }}
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Split-Screen Layout: [Collapsible Nav Rail] + [Edge-to-Edge Swappable Split Panes] */}
      <div
        className={`flex flex-col lg:flex-row gap-2.5 ${
          fullScreenFocus
            ? 'flex-1 min-h-0'
            : headerCompact
            ? 'h-[calc(100vh-106px)] min-h-[600px]'
            : 'h-[calc(100vh-178px)] min-h-[560px]'
        }`}
      >
        {/* Hierarchical Navigation Sidebar (Semester -> Block -> Week -> Items) */}
        {sidebarOpen && (
          <aside className="w-full lg:w-72 shrink-0 rounded-2xl bg-[#101017] border border-zinc-800/90 flex flex-col overflow-hidden max-h-[38vh] lg:max-h-full">
            <div className="p-2.5 border-b border-zinc-800/80 bg-[#13141E] space-y-2">
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSemesterView('winter-2027')}
                  className={`py-1 rounded-lg font-semibold cursor-pointer ${
                    semesterView === 'winter-2027' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Winter 2027
                </button>
                <button
                  type="button"
                  onClick={() => setSemesterView('fall-2026')}
                  className={`py-1 rounded-lg font-semibold cursor-pointer ${
                    semesterView === 'fall-2026' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Fall 2026
                </button>
              </div>
              <div className="text-[10px] text-zinc-400 px-1 flex items-center justify-between gap-1.5">
                <span className="truncate">🟢 Complete · 🔴 Incomplete</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={syncingDocTabs}
                    onClick={() => void handleSyncMasterDocTabs()}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-[10px] font-semibold text-indigo-200 disabled:opacity-50 cursor-pointer"
                    title="Ensure Nicole's Notes, Clinical Skills, Anatomy, ISGL & all PT/Exam Review tabs exist in your Master Google Doc"
                  >
                    <Sparkles className={`h-2.5 w-2.5 ${syncingDocTabs ? 'animate-spin' : ''}`} />
                    <span>{syncingDocTabs ? 'Syncing...' : 'Doc Tabs'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAddItemModal()}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10px] font-semibold text-cyan-200 cursor-pointer"
                    title="Add a new lecture or assignment to a week"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add</span>
                  </button>
                  <button
                    type="button"
                    onClick={snapToCurrentWeekOnly}
                    className="px-1.5 py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] font-semibold text-zinc-300 hover:text-cyan-200 cursor-pointer"
                    title="Collapse all other blocks & weeks and show only your current week"
                  >
                    Wk {currentTarget?.weekNumber ?? 1}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadSessions()}
                    className="p-0.5 hover:text-white cursor-pointer"
                    title="Refresh notebooks"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingSessions ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Category Filter Dropdown + Status Filter Toggle */}
              <div className="flex items-center gap-1">
                <div className="relative flex-1 min-w-0">
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    aria-label="Filter by category"
                    className="w-full px-2 py-1 rounded-lg bg-[#0A0A0F] border border-zinc-800 hover:border-cyan-500/40 text-[11px] font-medium text-zinc-200 focus:outline-none cursor-pointer"
                  >
                    <option value="all" className="bg-[#12131C]">
                      All Types ({semesterSessions.length})
                    </option>
                    {SESSION_CATEGORY_OPTIONS.map((opt) => {
                      const cnt = categoryCounts[opt.value] || 0;
                      return (
                        <option key={opt.value} value={opt.value} className="bg-[#12131C]">
                          {opt.icon} {opt.label} ({cnt})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="inline-flex p-0.5 rounded-lg bg-[#0A0A0F] border border-zinc-800 text-[10px] shrink-0">
                  {(
                    [
                      ['all', 'All', 'Show all'],
                      ['incomplete', '🔴', 'Incomplete only'],
                      ['complete', '🟢', 'Complete only'],
                    ] as const
                  ).map(([val, lbl, tip]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setStatusFilter(val)}
                      title={tip}
                      className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                        statusFilter === val
                          ? 'bg-zinc-800 text-white'
                          : 'text-zinc-500 hover:text-zinc-200'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Multi-Tag Filter Bar */}
              {(allTagsWithCounts.length > 0 || hasActiveFilters) && (
                <div className="space-y-1.5 pt-0.5">
                  {allTagsWithCounts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 max-h-20 overflow-y-auto">
                      <Tag className="h-3 w-3 text-amber-400 shrink-0" />
                      {allTagsWithCounts.map(({ label, count }) => {
                        const isPicked = selectedTagFilters.some(
                          (t) => t.toLowerCase() === label.toLowerCase()
                        );
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => toggleTagFilterChip(label)}
                            className={`px-1.5 py-0.5 rounded-full text-[9px] font-semibold border transition cursor-pointer ${
                              isPicked
                                ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                                : 'bg-[#0A0A0F] border-zinc-800 text-zinc-400 hover:text-amber-200 hover:border-amber-500/35'
                            }`}
                            title={isPicked ? `Remove #${label} filter` : `Filter by #${label}`}
                          >
                            #{label} <span className="opacity-70">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {hasActiveFilters && (
                    <div className="flex items-center justify-between gap-1 text-[10px] px-1">
                      <span className="text-cyan-300 font-semibold flex items-center gap-1">
                        <Filter className="h-2.5 w-2.5" />
                        {filteredSemesterSessions.length} match{filteredSemesterSessions.length === 1 ? '' : 'es'}
                      </span>
                      <div className="flex items-center gap-1">
                        {selectedTagFilters.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setTagMatchMode((m) => (m === 'any' ? 'all' : 'any'))}
                            className="px-1.5 py-0.2 rounded bg-zinc-900 border border-zinc-700 text-[9px] text-zinc-300 hover:text-white cursor-pointer"
                            title="Switch between matching ANY selected tag vs ALL selected tags"
                          >
                            {tagMatchMode === 'any' ? 'ANY' : 'ALL'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setFlatFilteredView((v) => !v)}
                          className="px-1.5 py-0.2 rounded bg-zinc-900 border border-zinc-700 text-[9px] text-zinc-300 hover:text-white cursor-pointer"
                          title="Toggle between Flat combined list and Block/Week tree"
                        >
                          {flatFilteredView ? 'Tree' : 'Flat List'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCategoryFilter('all');
                            setStatusFilter('all');
                            setSelectedTagFilters([]);
                            setFlatFilteredView(false);
                          }}
                          className="px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/35 text-[9px] text-rose-200 hover:bg-rose-500/25 cursor-pointer"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {loadingSessions ? (
                <div className="py-10 text-center text-xs text-zinc-500">Loading curriculum...</div>
              ) : filteredSemesterSessions.length === 0 ? (
                <div className="py-10 px-3 text-center text-xs text-zinc-500 space-y-2">
                  <p>No lectures or assignments match the active filter.</p>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter('all');
                        setStatusFilter('all');
                        setSelectedTagFilters([]);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-700 text-cyan-300 hover:text-white cursor-pointer"
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              ) : hasActiveFilters && flatFilteredView ? (
                /* Flat Combined Filtered View — see all matching category/tag items together at once! */
                <div className="space-y-1">
                  {filteredSemesterSessions.map((sess) => {
                    const isSelected = selectedSession?.id === sess.id;
                    const isDone = Boolean(sess.status_flags?.completed);
                    const catMeta = getSessionCategoryMeta(sess.category);
                    const sessTags = sess.tags || [];
                    return (
                      <div
                        key={sess.id}
                        className={`group flex flex-col gap-1 px-2 py-1.5 rounded-lg text-[11px] transition cursor-pointer border ${
                          isSelected
                            ? isDone
                              ? 'bg-emerald-500/22 border-emerald-400/70 text-white font-semibold shadow-sm'
                              : 'bg-rose-500/20 border-rose-400/70 text-white font-semibold shadow-sm'
                            : isDone
                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-100/95 hover:bg-emerald-500/18'
                            : 'bg-rose-500/8 border-rose-500/25 text-rose-100/90 hover:bg-rose-500/16'
                        }`}
                        onClick={() => void selectSession(sess)}
                      >
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleCompleted(sess);
                            }}
                            className={`h-4 w-4 rounded-full flex items-center justify-center text-[9px] shrink-0 border transition cursor-pointer ${
                              isDone
                                ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200 hover:bg-emerald-500/50'
                                : 'bg-rose-500/25 border-rose-400 text-rose-200 hover:bg-emerald-500/35'
                            }`}
                            title={
                              isDone
                                ? 'Complete (Green) — click to mark Incomplete'
                                : 'Incomplete / In Progress (Red) — click to mark Complete & check off Google Task'
                            }
                          >
                            {isDone ? '✓' : '•'}
                          </button>
                          <span className={`text-[9px] font-bold px-1 py-0.2 rounded border shrink-0 leading-tight ${catMeta.badgeClass}`}>
                            {catMeta.icon} {catMeta.shortLabel}
                          </span>
                          {isTimedAnatomyModule(sess) && (
                            <span
                              className={`text-[9px] font-bold px-1 py-0.2 rounded border shrink-0 leading-tight ${
                                sess.category === 'module'
                                  ? getSessionCategoryMeta('anatomy').badgeClass
                                  : getSessionCategoryMeta('module').badgeClass
                              }`}
                              title="Timed Anatomy Online Module"
                            >
                              {sess.category === 'module' ? '🦴 ANAT' : '💻 MOD'}
                            </span>
                          )}
                          <span className="truncate flex-1" title={sess.title}>
                            {sess.title}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 pl-5 text-[9px] text-zinc-400">
                          <span>{sess.block_short_code || ''} · Wk {sess.week_number || 1}</span>
                          {sessTags.slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="px-1 py-0 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  {/* Top Dedicated Separate Tabs: Nicole's Notes, Clinical Skills, Anatomy, ISGL! */}
                  <div className="space-y-1 pb-1.5 mb-1.5 border-b border-zinc-800/80">
                    {dedicatedSections.map((sec) => {
                      const isOpen = hasActiveFilters || !collapsedDedicated[sec.key];
                      const primaryHub = sec.items[0] || null;
                      return (
                        <div
                          key={sec.key}
                          className="rounded-xl bg-[#0B0C12] border border-zinc-800/80 overflow-hidden"
                        >
                          <div className="w-full px-2.5 py-1.5 bg-[#141522] hover:bg-[#191B2C] flex items-center gap-2 relative">
                            <span
                              className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full"
                              style={{ backgroundColor: sec.color }}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                if (sec.items.length === 1 && primaryHub) {
                                  void selectSession(primaryHub);
                                } else {
                                  setCollapsedDedicated((prev) => ({
                                    ...prev,
                                    [sec.key]: !prev[sec.key],
                                  }));
                                }
                              }}
                              className="flex items-center gap-1.5 flex-1 min-w-0 text-left ml-1 cursor-pointer"
                            >
                              {sec.items.length > 1 &&
                                (isOpen ? (
                                  <ChevronDown className="h-3 w-3 text-zinc-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 text-zinc-500 shrink-0" />
                                ))}
                              <span className="text-xs shrink-0">{sec.icon}</span>
                              <span
                                className={`text-xs font-bold truncate ${
                                  primaryHub && selectedSession?.id === primaryHub.id
                                    ? 'text-cyan-300'
                                    : 'text-white'
                                }`}
                              >
                                {sec.title}
                              </span>
                            </button>
                            <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                              {sec.items.length}
                            </span>
                          </div>

                          {isOpen && sec.items.length > 1 && (
                            <div className="p-1.5 space-y-1">
                              {sec.items.map((sess) => {
                                const isSelected = selectedSession?.id === sess.id;
                                const isDone = Boolean(sess.status_flags?.completed);
                                return (
                                  <div
                                    key={sess.id}
                                    onClick={() => void selectSession(sess)}
                                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] transition cursor-pointer border ${
                                      isSelected
                                        ? isDone
                                          ? 'bg-emerald-500/22 border-emerald-400/70 text-white font-semibold'
                                          : 'bg-rose-500/20 border-rose-400/70 text-white font-semibold'
                                        : isDone
                                        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-100 hover:bg-emerald-500/18'
                                        : 'bg-rose-500/8 border-rose-500/25 text-rose-100 hover:bg-rose-500/16'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleToggleCompleted(sess);
                                      }}
                                      className={`h-3.5 w-3.5 rounded-full flex items-center justify-center text-[8px] shrink-0 border cursor-pointer ${
                                        isDone
                                          ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200'
                                          : 'bg-rose-500/25 border-rose-400 text-rose-200'
                                      }`}
                                    >
                                      {isDone ? '✓' : '•'}
                                    </button>
                                    <span className="truncate flex-1" title={sess.title}>
                                      {sess.title}
                                    </span>
                                    {(sess.material_count || 0) > 0 && (
                                      <span className="text-[9px] font-mono text-cyan-300 shrink-0">
                                        📎{sess.material_count}
                                      </span>
                                    )}
                                    {sess.gdoc_url && (
                                      <a
                                        href={sess.gdoc_url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="p-0.5 rounded text-cyan-400/75 hover:text-cyan-200 hover:bg-cyan-500/20 shrink-0"
                                        title="Open exact note in Google Docs (new window)"
                                      >
                                        <ExternalLink className="h-2.5 w-2.5" />
                                      </a>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Block -> [PT / Exam Review + Weeks] Hierarchy */}
                  {oneNoteTree.map((blk) => {
                    const isBlkCollapsed = !hasActiveFilters && !expandedBlocks[blk.code];
                    const revKey = `${blk.code}|PT_REVIEW`;
                    const isRevCollapsed = !hasActiveFilters && !expandedWeeks[revKey];
                    return (
                      <div key={blk.code} className="rounded-xl bg-[#0B0C12] border border-zinc-800/70 overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedBlocks((prev) => ({ ...prev, [blk.code]: !prev[blk.code] }))
                          }
                          className="w-full px-2.5 py-2 bg-[#141520] hover:bg-[#191B29] flex items-center gap-2 text-left cursor-pointer relative"
                        >
                          <span
                            className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full"
                            style={{ backgroundColor: blk.color }}
                          />
                          {isBlkCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0 ml-1" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 text-zinc-300 shrink-0 ml-1" />
                          )}
                          <span className="text-xs font-bold text-white truncate flex-1">{blk.name}</span>
                          <span className="text-[10px] text-zinc-500 font-mono">{blk.weeksList.length}w</span>
                        </button>

                        {!isBlkCollapsed && (
                          <div className="p-1.5 space-y-1">
                            {/* Dedicated Per-Block PT / Exam Review Section (PT Review, Weekly Quizzes, Practice Questions) */}
                            {blk.reviewItems.length > 0 && (
                              <div className="rounded-lg bg-amber-500/6 border border-amber-500/20 p-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedWeeks((prev) => ({ ...prev, [revKey]: !prev[revKey] }))
                                  }
                                  className="w-full px-1.5 py-1 rounded hover:bg-amber-500/10 flex items-center justify-between text-[11px] font-bold text-amber-200 cursor-pointer"
                                >
                                  <span className="flex items-center gap-1.5">
                                    {isRevCollapsed ? (
                                      <ChevronRight className="h-3 w-3 text-amber-400/70" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3 text-amber-400" />
                                    )}
                                    <span>🎯 {blk.reviewTitle}</span>
                                  </span>
                                  <span className="text-[10px] text-amber-300/70 font-mono">
                                    {blk.reviewItems.length}
                                  </span>
                                </button>
                                {!isRevCollapsed && (
                                  <div className="pl-2 pr-0.5 py-0.5 space-y-1">
                                    {blk.reviewItems.map((sess) => {
                                      const isSelected = selectedSession?.id === sess.id;
                                      const isDone = Boolean(sess.status_flags?.completed);
                                      return (
                                        <div
                                          key={sess.id}
                                          onClick={() => void selectSession(sess)}
                                          className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] transition cursor-pointer border ${
                                            isSelected
                                              ? isDone
                                                ? 'bg-emerald-500/22 border-emerald-400/70 text-white font-semibold'
                                                : 'bg-amber-500/22 border-amber-400/70 text-white font-semibold'
                                              : isDone
                                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-100 hover:bg-emerald-500/18'
                                              : 'bg-zinc-900/70 border-zinc-800 text-amber-100/90 hover:bg-amber-500/12'
                                          }`}
                                        >
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void handleToggleCompleted(sess);
                                            }}
                                            className={`h-3.5 w-3.5 rounded-full flex items-center justify-center text-[8px] shrink-0 border cursor-pointer ${
                                              isDone
                                                ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200'
                                                : 'bg-rose-500/25 border-rose-400 text-rose-200'
                                            }`}
                                          >
                                            {isDone ? '✓' : '•'}
                                          </button>
                                          <span className="truncate flex-1">{sess.title}</span>
                                          {(sess.material_count || 0) > 0 && (
                                            <span className="text-[9px] font-mono text-cyan-300 shrink-0">
                                              📎{sess.material_count}
                                            </span>
                                          )}
                                          {sess.gdoc_url && (
                                            <a
                                              href={sess.gdoc_url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              onClick={(e) => e.stopPropagation()}
                                              className="p-0.5 rounded text-cyan-400/75 hover:text-cyan-200 hover:bg-cyan-500/20 shrink-0"
                                              title="Open exact note in Google Docs (new window)"
                                            >
                                              <ExternalLink className="h-2.5 w-2.5" />
                                            </a>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}

                            {blk.weeksList.map((wk) => {
                            const wkKey = `${blk.code}|W${wk.weekNumber}`;
                            const isWkCollapsed = !hasActiveFilters && !expandedWeeks[wkKey];
                            const isCurrentWeek = currentTarget?.weekKey === wkKey;
                            return (
                              <div key={wkKey}>
                                <div className="w-full px-2 py-1 rounded-lg hover:bg-zinc-900 flex items-center justify-between gap-1 text-[11px] font-semibold text-zinc-300">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedWeeks((prev) => ({ ...prev, [wkKey]: !prev[wkKey] }))
                                    }
                                    className="flex items-center gap-1.5 flex-1 text-left cursor-pointer"
                                  >
                                    {isWkCollapsed ? (
                                      <ChevronRight className="h-3 w-3 text-zinc-500" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3 text-cyan-400" />
                                    )}
                                    <span>Week {wk.weekNumber}</span>
                                    {isCurrentWeek && (
                                      <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-cyan-500/20 border border-cyan-400/45 text-cyan-200 font-bold">
                                        Current
                                      </span>
                                    )}
                                  </button>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <span className="text-[10px] text-zinc-500 font-mono">
                                      {wk.items.length}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setGrabWeekInitialNum(wk.weekNumber);
                                        setGrabWeekModalOpen(true);
                                      }}
                                      className="p-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/30 text-emerald-300 transition cursor-pointer"
                                      title={`Grab all files & Panopto transcripts for Week ${wk.weekNumber} (0 AI quota)`}
                                    >
                                      <Zap className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openAddItemModal({
                                          blockCode: blk.code,
                                          weekNumber: wk.weekNumber,
                                          weekMonday: wk.items[0]?.week_monday,
                                        });
                                      }}
                                      className="p-0.5 rounded bg-zinc-800/80 hover:bg-cyan-500/25 text-zinc-400 hover:text-cyan-200 transition cursor-pointer"
                                      title={`Add a new lecture or assignment to ${blk.name} Week ${wk.weekNumber}`}
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>

                                {!isWkCollapsed && (
                                  <div className="pl-2 pr-0.5 py-0.5 space-y-1">
                                    {wk.items.map((sess) => {
                                      const isSelected = selectedSession?.id === sess.id;
                                      const isDone = Boolean(sess.status_flags?.completed);
                                      const catMeta = getSessionCategoryMeta(sess.category);
                                      const sessTags = sess.tags || [];
                                      return (
                                        <div
                                          key={sess.id}
                                          className={`group flex flex-col gap-1 px-2 py-1.5 rounded-lg text-[11px] transition cursor-pointer border ${
                                            isSelected
                                              ? isDone
                                                ? 'bg-emerald-500/22 border-emerald-400/70 text-white font-semibold shadow-sm'
                                                : 'bg-rose-500/20 border-rose-400/70 text-white font-semibold shadow-sm'
                                              : isDone
                                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-100/95 hover:bg-emerald-500/18'
                                              : 'bg-rose-500/8 border-rose-500/25 text-rose-100/90 hover:bg-rose-500/16'
                                          }`}
                                          onClick={() => void selectSession(sess)}
                                        >
                                          <div className="flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                void handleToggleCompleted(sess);
                                              }}
                                              className={`h-4 w-4 rounded-full flex items-center justify-center text-[9px] shrink-0 border transition cursor-pointer ${
                                                isDone
                                                  ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200 hover:bg-emerald-500/50'
                                                  : 'bg-rose-500/25 border-rose-400 text-rose-200 hover:bg-emerald-500/35'
                                              }`}
                                              title={
                                                isDone
                                                  ? 'Complete (Green) — click to mark Incomplete'
                                                  : 'Incomplete / In Progress (Red) — click to mark Complete & check off Google Task'
                                              }
                                            >
                                              {isDone ? '✓' : '•'}
                                            </button>
                                            <span
                                              className={`text-[9px] font-bold px-1 py-0.2 rounded border shrink-0 leading-tight ${catMeta.badgeClass}`}
                                              title={catMeta.label}
                                            >
                                              {catMeta.icon} {catMeta.shortLabel}
                                            </span>
                                            {isTimedAnatomyModule(sess) && (
                                              <span
                                                className={`text-[9px] font-bold px-1 py-0.2 rounded border shrink-0 leading-tight ${
                                                  sess.category === 'module'
                                                    ? getSessionCategoryMeta('anatomy').badgeClass
                                                    : getSessionCategoryMeta('module').badgeClass
                                                }`}
                                                title="Timed Anatomy Online Module"
                                              >
                                                {sess.category === 'module' ? '🦴 ANAT' : '💻 MOD'}
                                              </span>
                                            )}
                                            <span className="truncate flex-1" title={sess.title}>
                                              {sess.title}
                                            </span>
                                            {(sess.material_count || 0) > 0 && (
                                              <span className="text-[9px] font-mono text-cyan-300 shrink-0">
                                                📎{sess.material_count}
                                              </span>
                                            )}
                                            {sess.gdoc_url && (
                                              <a
                                                href={sess.gdoc_url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={(e) => e.stopPropagation()}
                                                className="p-0.5 rounded text-cyan-400/70 hover:text-cyan-200 hover:bg-cyan-500/20 shrink-0"
                                                title="Open exact note location in Google Docs (new window)"
                                              >
                                                <ExternalLink className="h-2.5 w-2.5" />
                                              </a>
                                            )}
                                          </div>
                                          {sessTags.length > 0 && (
                                            <div className="flex flex-wrap items-center gap-1 pl-5">
                                              {sessTags.slice(0, 3).map((t) => (
                                                <span
                                                  key={t}
                                                  className="text-[9px] px-1 py-0 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200 leading-tight"
                                                >
                                                  #{t}
                                                </span>
                                              ))}
                                              {sessTags.length > 3 && (
                                                <span className="text-[9px] text-amber-300/70">
                                                  +{sessTags.length - 3}
                                                </span>
                                              )}
                                            </div>
                                          )}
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
                })}
                </>
              )}
            </div>
          </aside>
        )}

        {/* Swappable Side-by-Side Workspace Panes */}
        <div className="flex-1 min-w-0 grid grid-cols-1 lg:grid-cols-12 gap-3 h-full overflow-hidden">
          <div
            className={`h-full min-h-0 ${
              splitRatio === 40 ? 'lg:col-span-5' : splitRatio === 60 ? 'lg:col-span-7' : 'lg:col-span-6'
            }`}
          >
            {notesOnLeft ? renderNotesPane() : renderResourcePane()}
          </div>
          <div
            className={`h-full min-h-0 ${
              splitRatio === 40 ? 'lg:col-span-7' : splitRatio === 60 ? 'lg:col-span-5' : 'lg:col-span-6'
            }`}
          >
            {notesOnLeft ? renderResourcePane() : renderNotesPane()}
          </div>
        </div>
      </div>

      {/* Ctrl+G Instant Lecture & Assignment Quick Jumper (works in Full-Screen Focus Mode too!) */}
      {jumpModalOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-start justify-center pt-16 sm:pt-24 p-4"
          onClick={() => setJumpModalOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-[#101018] border border-cyan-500/40 shadow-2xl overflow-hidden flex flex-col max-h-[70vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-3 border-b border-zinc-800 flex items-center gap-2 bg-[#141520]">
              <Search className="h-4 w-4 text-cyan-400 shrink-0" />
              <input
                ref={jumpInputRef}
                type="text"
                value={jumpFilter}
                onChange={(e) => setJumpFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const firstHit =
                      quickJumpList.currentWeekItems[0] || quickJumpList.otherItems[0];
                    if (firstHit) {
                      setJumpModalOpen(false);
                      void selectSession(firstHit);
                    }
                  }
                }}
                placeholder="Jump to any lecture, module, DSSG, or ISGL (e.g. ECG, Week 2, DSSG)..."
                className="flex-1 bg-transparent text-xs sm:text-sm text-white placeholder:text-zinc-500 focus:outline-none"
              />
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-400">
                ESC
              </kbd>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {quickJumpList.currentWeekItems.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    {jumpFilter.trim()
                      ? `Matching Lectures & Assignments (${quickJumpList.currentWeekItems.length})`
                      : `Current Week (Week ${selectedSession?.week_number || 1}) · ${quickJumpList.currentWeekItems.length} items`}
                  </div>
                  <div className="space-y-1">
                    {quickJumpList.currentWeekItems.map((s) => {
                      const isActive = selectedSession?.id === s.id;
                      const isDone = Boolean(s.status_flags?.completed);
                      const catMeta = getSessionCategoryMeta(s.category);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setJumpModalOpen(false);
                            void selectSession(s);
                          }}
                          className={`w-full text-left px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition cursor-pointer border ${
                            isActive
                              ? isDone
                                ? 'bg-emerald-500/22 border-emerald-400/60 text-white'
                                : 'bg-rose-500/22 border-rose-400/60 text-white'
                              : isDone
                              ? 'bg-emerald-500/10 hover:bg-emerald-500/18 border-emerald-500/25 text-emerald-100'
                              : 'bg-rose-500/8 hover:bg-rose-500/16 border-rose-500/25 text-rose-100'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold truncate flex items-center gap-1.5">
                              <span>{isDone ? '🟢' : '🔴'}</span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.2 rounded border shrink-0 ${catMeta.badgeClass}`}
                              >
                                {catMeta.icon} {catMeta.label}
                              </span>
                              <span className="truncate">{s.title}</span>
                            </div>
                            <div className="text-[10px] text-zinc-400 flex items-center gap-2 mt-0.5">
                              <span>{s.block_short_code || s.block_name || 'Block'}</span>
                              <span>·</span>
                              <span>Week {s.week_number || 1}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {s.status_flags?.notes_ready && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-200 border border-cyan-500/30 font-semibold">
                                Notes
                              </span>
                            )}
                            {(s.material_count || 0) > 0 && (
                              <span className="text-[10px] font-mono text-cyan-300">
                                📎{s.material_count}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!jumpFilter.trim() && quickJumpList.otherItems.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Other Weeks in Semester (type to filter all {flatSemesterSessions.length})
                  </div>
                  <div className="space-y-0.5">
                    {quickJumpList.otherItems.map((s) => {
                      const isDone = Boolean(s.status_flags?.completed);
                      const catMeta = getSessionCategoryMeta(s.category);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setJumpModalOpen(false);
                            void selectSession(s);
                          }}
                          className={`w-full text-left px-3 py-1.5 rounded-xl text-xs flex items-center justify-between gap-2 cursor-pointer border ${
                            isDone
                              ? 'bg-emerald-500/8 hover:bg-emerald-500/15 border-emerald-500/20 text-emerald-100'
                              : 'bg-rose-500/6 hover:bg-rose-500/14 border-rose-500/20 text-rose-100'
                          }`}
                        >
                          <span className="truncate flex items-center gap-1.5">
                            <span>{isDone ? '🟢' : '🔴'}</span>
                            <span className={`text-[9px] px-1 py-0.2 rounded border ${catMeta.badgeClass}`}>
                              {catMeta.icon} {catMeta.shortLabel}
                            </span>
                            <span className="truncate">{s.title}</span>
                          </span>
                          <span className="text-[10px] text-zinc-400 shrink-0">
                            {s.block_short_code || ''} · Wk {s.week_number || 1}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {quickJumpList.currentWeekItems.length === 0 && (
                <div className="py-8 text-center text-xs text-zinc-500">
                  No lectures or assignments matched &ldquo;{jumpFilter}&rdquo;.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add Lecture / Assignment to Week Modal */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-[85] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setAddModalOpen(false)}
        >
          <form
            onSubmit={(e) => void handleCreateCustomSession(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#101018] border border-cyan-500/40 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-zinc-800 bg-[#141522] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Plus className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-white">Add Lecture / Assignment to Week</h3>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Title <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={addTitle}
                  onChange={(e) => setAddTitle(e.target.value)}
                  placeholder="e.g. Guest Lecture: Pediatric Arrhythmias or DSSG #2"
                  className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">Category Label</label>
                  <select
                    value={addCategory}
                    onChange={(e) => setAddCategory(e.target.value as CurriculumSessionCategory)}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white focus:outline-none cursor-pointer"
                  >
                    {SESSION_CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value} className="bg-[#12131C]">
                        {opt.icon} {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">Status</label>
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[#0A0A0F] border border-zinc-800">
                    <button
                      type="button"
                      onClick={() => setAddCompleted(false)}
                      className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        !addCompleted
                          ? 'bg-rose-500/25 text-rose-200 border border-rose-500/50'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      🔴 Incomp
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddCompleted(true)}
                      className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        addCompleted
                          ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/50'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      🟢 Done
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">Block</label>
                  <select
                    value={addBlockCode}
                    onChange={(e) => setAddBlockCode(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white focus:outline-none cursor-pointer"
                  >
                    {semesterBlockOptions.map((b) => (
                      <option key={b.code} value={b.code} className="bg-[#12131C]">
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">Week #</label>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={addWeekNumber}
                    onChange={(e) => setAddWeekNumber(Math.max(1, parseInt(e.target.value || '1', 10)))}
                    className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Custom Tags <span className="text-zinc-500">(optional, comma-separated)</span>
                </label>
                <input
                  type="text"
                  value={addTagsText}
                  onChange={(e) => setAddTagsText(e.target.value)}
                  placeholder="e.g. High-Yield, PT1, ECG"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-amber-500/50 text-[11px] text-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Elentra Link <span className="text-zinc-500">(optional)</span>
                  </label>
                  <input
                    type="url"
                    value={addElentraUrl}
                    onChange={(e) => setAddElentraUrl(e.target.value)}
                    placeholder="https://elentra.schulich.uwo.ca/..."
                    className="w-full px-2.5 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-[11px] text-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Panopto Link <span className="text-zinc-500">(optional)</span>
                  </label>
                  <input
                    type="url"
                    value={addPanoptoUrl}
                    onChange={(e) => setAddPanoptoUrl(e.target.value)}
                    placeholder="https://westernuniversity.ca.panopto.com/..."
                    className="w-full px-2.5 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-[11px] text-white focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-zinc-800 bg-[#141522] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingSession || !addTitle.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:brightness-110 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
              >
                {creatingSession ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span>Add to Week {addWeekNumber}</span>
              </button>
            </div>
          </form>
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
            setMaterials((prev) => {
              const remaining = prev.filter((m) => m.id !== movedId);
              if (activeMaterialId === movedId) {
                setActiveMaterialId(remaining[0]?.id || '');
              }
              return remaining;
            });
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
          setWorkspaceStatus(
            `Moved "${movedName}" → ${targetSess.block_short_code || ''} ${
              targetSess.week_number ? `Wk ${targetSess.week_number}` : ''
            } · ${targetSess.title}`
          );
        }}
      />

      {/* Silent Vivaldi Whole-Week Grab Picker Modal */}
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

      {/* Floating Real-Time Grab Progress Tracker (Progress Bar, Timer, Queue, Files, Log) */}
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

      {/* Full-Size Embedded Note Image Lightbox */}
      {zoomedNoteImage && (
        <div
          className="fixed inset-0 z-[90] bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-4 sm:p-8 gap-3"
          onClick={() => setZoomedNoteImage(null)}
        >
          <div className="flex items-center justify-between w-full max-w-5xl text-xs text-zinc-200">
            <span className="font-semibold truncate">{zoomedNoteImage.alt}</span>
            <button
              type="button"
              onClick={() => setZoomedNoteImage(null)}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-700 hover:bg-zinc-800 text-white cursor-pointer"
            >
              Close (Esc)
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomedNoteImage.url}
            alt={zoomedNoteImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-[92vw] rounded-xl bg-white shadow-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
