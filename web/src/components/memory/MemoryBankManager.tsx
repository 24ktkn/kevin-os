'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  Edit3,
  Layers,
  LayoutGrid,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import MemoryWorldCanvas, { WorldViewMode } from '@/components/memory/MemoryWorldCanvas';
import {
  MEMORY_SOURCE_LABELS,
  MEMORY_TOPICS,
  MEMORY_TOPIC_MAP,
  MemoryBankStats,
  MemorySourceAi,
  MemoryTopic,
  SharedMemoryItem,
} from '@/types/memory';

export default function MemoryBankManager() {
  const [memories, setMemories] = useState<SharedMemoryItem[]>([]);
  const [stats, setStats] = useState<MemoryBankStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<WorldViewMode>('biome');
  const [showCollection, setShowCollection] = useState(false);
  const [showCustomise, setShowCustomise] = useState(false);
  const [showStars, setShowStars] = useState(true);
  const [showPortal, setShowPortal] = useState(true);
  const [showTopicHudInBiome, setShowTopicHudInBiome] = useState(false);

  const [zoom, setZoom] = useState(1);
  const [resetSignal, setResetSignal] = useState(0);
  const [highlightedTopic, setHighlightedTopic] = useState<MemoryTopic | null>(null);
  const [selectedMemory, setSelectedMemory] = useState<SharedMemoryItem | null>(null);

  // Collection filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<MemorySourceAi | 'all'>('all');

  // Add / Edit modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formTopic, setFormTopic] = useState<MemoryTopic>('med_school');
  const [formSubtopic, setFormSubtopic] = useState('');
  const [formTags, setFormTags] = useState('');
  const [formImportance, setFormImportance] = useState<1 | 2 | 3>(2);
  const [formPinned, setFormPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  };

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/memory', { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        setMemories(data.memories || []);
        setStats(data.stats || null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const openAddModal = (presetTopic?: MemoryTopic) => {
    setEditingId(null);
    setFormTitle('');
    setFormContent('');
    setFormTopic(presetTopic || highlightedTopic || 'med_school');
    setFormSubtopic('');
    setFormTags('');
    setFormImportance(2);
    setFormPinned(false);
    setAddModalOpen(true);
  };

  const openEditModal = (mem: SharedMemoryItem) => {
    setEditingId(mem.id);
    setFormTitle(mem.title);
    setFormContent(mem.content);
    setFormTopic(mem.topic);
    setFormSubtopic(mem.subtopic || '');
    setFormTags(mem.tags.join(', '));
    setFormImportance(mem.importance);
    setFormPinned(mem.pinned);
    setAddModalOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formContent.trim() || saving) return;
    setSaving(true);
    try {
      const tagsArr = formTags
        .split(/[,\s]+/)
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);

      const res = await fetch('/api/memory', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(editingId ? { id: editingId } : {}),
          title: formTitle.trim() || undefined,
          content: formContent.trim(),
          topic: formTopic,
          subtopic: formSubtopic.trim() || undefined,
          tags: tagsArr,
          importance: formImportance,
          pinned: formPinned,
          sourceAi: 'manual',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showToast(`⚠️ ${data.error || 'Could not save memory.'}`);
        return;
      }
      setMemories(data.memories || []);
      setStats(data.stats || null);
      if (data.memory) setSelectedMemory(data.memory);
      setAddModalOpen(false);
      showToast(
        editingId
          ? 'Memory tile updated across all 4 AIs!'
          : data.updatedExisting
          ? 'Updated matching memory tile across all 4 AIs!'
          : 'Planted a new 3D memory tile onto your Knowledge World!'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (mem: SharedMemoryItem) => {
    const res = await fetch('/api/memory', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: mem.id, pinned: !mem.pinned }),
    });
    const data = await res.json();
    if (data.success) {
      setMemories(data.memories || []);
      setStats(data.stats || null);
      if (selectedMemory?.id === mem.id && data.memory) setSelectedMemory(data.memory);
      showToast(!mem.pinned ? 'Pinned as Core Memory (always recalled by all AIs)' : 'Unpinned memory');
    }
  };

  const handleDeleteMemory = async (mem: SharedMemoryItem) => {
    const res = await fetch(`/api/memory?id=${encodeURIComponent(mem.id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      setMemories(data.memories || []);
      setStats(data.stats || null);
      if (selectedMemory?.id === mem.id) setSelectedMemory(null);
      showToast(`Forgotten "${mem.title}" across all connected AIs.`);
    }
  };

  const handleCopyCoreBrief = async () => {
    try {
      const res = await fetch('/api/memory?format=brief', { cache: 'no-store' });
      const data = await res.json();
      if (!data.success || !data.brief) {
        showToast('⚠️ Could not build Core Memory Brief.');
        return;
      }
      await navigator.clipboard.writeText(data.brief);
      showToast(
        `Copied Core Memory Brief (${data.count} tiles · ~${data.wordCount} words) — paste into Google Search AI Mode or any AI!`
      );
    } catch {
      showToast('⚠️ Clipboard blocked — try copying from Collection.');
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), memories }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kevin-os-memory-bank-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      if (highlightedTopic && m.topic !== highlightedTopic) return false;
      if (sourceFilter !== 'all' && m.sourceAi !== sourceFilter) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q) ||
        (m.subtopic || '').toLowerCase().includes(q) ||
        m.tags.some((t) => t.includes(q))
      );
    });
  }, [highlightedTopic, memories, searchQuery, sourceFilter]);

  const activeTopicsCount = useMemo(
    () => (stats?.topicDistribution || []).filter((d) => d.count > 0).length,
    [stats]
  );

  const showLeftTopicHud = viewMode === 'tiles' || showTopicHudInBiome;

  return (
    <div className="relative w-full h-[calc(100dvh-56px)] md:h-[100dvh] bg-[#04040a] text-white overflow-hidden">
      {/* FULL-BLEED INTERACTIVE 3D ISOMETRIC KNOWLEDGE WORLD */}
      <MemoryWorldCanvas
        memories={memories}
        stats={stats}
        viewMode={viewMode}
        selectedMemoryId={selectedMemory?.id || null}
        highlightedTopic={highlightedTopic}
        showStars={showStars}
        showPortal={showPortal}
        zoom={zoom}
        resetSignal={resetSignal}
        onZoomChange={setZoom}
        onSelectMemory={(mem) => setSelectedMemory(mem)}
        onSelectTopic={(topic) => setHighlightedTopic(topic)}
      />

      {/* TOP-LEFT: Dashboard Back Pill (Nebulearn signature!) */}
      <div className="absolute top-4 left-4 z-20 flex items-center gap-2">
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#121024]/75 hover:bg-[#1c1836]/90 backdrop-blur-md border border-white/12 text-xs font-semibold text-zinc-100 shadow-lg transition"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-zinc-300" />
          <span>Dashboard</span>
        </Link>
        {highlightedTopic && (
          <button
            type="button"
            onClick={() => setHighlightedTopic(null)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-purple-500/25 hover:bg-purple-500/35 backdrop-blur-md border border-purple-400/45 text-xs font-semibold text-purple-100 cursor-pointer"
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: MEMORY_TOPIC_MAP[highlightedTopic]?.color }}
            />
            <span>{MEMORY_TOPIC_MAP[highlightedTopic]?.label}</span>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* TOP-CENTER: Floating Glass Pill Dock (View · Collection · Customise · + Remember) */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2 py-1.5 rounded-full bg-[#131126]/80 backdrop-blur-xl border border-white/14 shadow-2xl shadow-purple-950/60 max-w-[95vw]">
        <button
          type="button"
          onClick={() => setViewMode((v) => (v === 'biome' ? 'tiles' : 'biome'))}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
            viewMode === 'tiles'
              ? 'bg-amber-400/20 text-amber-200 border border-amber-400/40'
              : 'bg-white/10 text-white border border-white/15 hover:bg-white/15'
          }`}
          title="Toggle between 3D Biome World and Color-Coded Topic Tiles"
        >
          <Layers className="h-3.5 w-3.5 text-amber-300" />
          <span className="hidden sm:inline">{viewMode === 'biome' ? 'View: World' : 'View: Tiles'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setShowCollection((v) => !v);
            setShowCustomise(false);
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
            showCollection
              ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/45'
              : 'text-zinc-200 hover:bg-white/10 border border-transparent'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5 text-cyan-300" />
          <span className="hidden sm:inline">Collection</span>
          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-white/10 text-zinc-200">
            {memories.length}
          </span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowCustomise((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
              showCustomise
                ? 'bg-purple-500/25 text-purple-100 border border-purple-400/45'
                : 'text-zinc-200 hover:bg-white/10 border border-transparent'
            }`}
          >
            <Sliders className="h-3.5 w-3.5 text-purple-300" />
            <span className="hidden sm:inline">Customise</span>
          </button>

          {showCustomise && (
            <div className="absolute right-0 mt-2.5 w-60 rounded-2xl bg-[#111022]/95 backdrop-blur-xl border border-white/15 p-3.5 shadow-2xl space-y-2.5 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                World Display
              </div>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-zinc-200">Constellation Stars</span>
                <input
                  type="checkbox"
                  checked={showStars}
                  onChange={(e) => setShowStars(e.target.checked)}
                  className="accent-purple-400"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-zinc-200">Supernova Portal Ring</span>
                <input
                  type="checkbox"
                  checked={showPortal}
                  onChange={(e) => setShowPortal(e.target.checked)}
                  className="accent-purple-400"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-zinc-200">Topic Legend in World</span>
                <input
                  type="checkbox"
                  checked={showTopicHudInBiome}
                  onChange={(e) => setShowTopicHudInBiome(e.target.checked)}
                  className="accent-purple-400"
                />
              </label>
              <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void loadMemories()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-zinc-200 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-zinc-200 cursor-pointer"
                >
                  <Download className="h-3 w-3" />
                  <span>Backup</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleCopyCoreBrief()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold text-emerald-200 hover:bg-emerald-500/15 border border-emerald-400/25 transition cursor-pointer"
          title="Copy a compact Core Context Brief of your pinned memories to paste into Google Search AI Mode or any non-MCP AI"
        >
          <Copy className="h-3.5 w-3.5 text-emerald-300" />
          <span className="hidden md:inline">Copy Brief</span>
        </button>

        <button
          type="button"
          onClick={() => openAddModal()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-[#0B0918] hover:bg-purple-100 text-xs font-bold shadow-md transition cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Remember</span>
        </button>
      </div>

      {/* TOP-RIGHT: Nebulearn Rank Orb + 4-AI Unified Sync Indicator */}
      {stats && (
        <div className="hidden lg:flex flex-col items-end gap-2 absolute top-4 right-5 z-20">
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-[10px] font-bold tracking-widest uppercase text-amber-300/90">
                RANK {stats.rankTier} · {stats.rankName}
              </div>
              <div className="text-xl font-black tracking-tight text-white leading-tight font-mono">
                {stats.knowledgeScore.toLocaleString()}{' '}
                <span className="text-[10px] font-semibold text-zinc-400">PTS</span>
              </div>
              <div className="text-[10px] text-zinc-400">
                {stats.nextRankName
                  ? `${stats.pointsToNextRank.toLocaleString()} to ${stats.nextRankName}`
                  : 'Max Cosmic Tier'}
              </div>
            </div>
            <div className="relative h-12 w-12 rounded-full bg-gradient-to-tr from-purple-600 via-fuchsia-500 to-cyan-400 p-[2px] shadow-lg shadow-purple-500/40">
              <div className="h-full w-full rounded-full bg-[#0C091D] flex items-center justify-center">
                <Sparkles className="h-5 w-5 text-fuchsia-300" />
              </div>
            </div>
          </div>

          {/* 4-AI Live Sync Strip */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#111024]/78 backdrop-blur-md border border-white/10 text-[10px]">
            {(['kevin_os', 'open_ultron', 'vivaldi_copilot', 'antigravity'] as MemorySourceAi[]).map((src) => (
              <span
                key={src}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white/5 text-zinc-300"
                title={`${MEMORY_SOURCE_LABELS[src].label} synced (${stats.sourceCounts[src] || 0} memories contributed)`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: MEMORY_SOURCE_LABELS[src].color }}
                />
                <span>{MEMORY_SOURCE_LABELS[src].label}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* LEFT FLOATING TOPIC DISTRIBUTION HUD (Nebulearn 00:08–00:11 Color-Tile Breakdown!) */}
      {showLeftTopicHud && stats && (
        <div className="absolute left-5 top-1/2 -translate-y-1/2 z-20 w-64 space-y-2.5 pointer-events-auto">
          <div className="text-[10.5px] font-mono uppercase tracking-[0.18em] text-zinc-400 pl-1">
            {activeTopicsCount} TOPICS · {stats.totalMemories} TILES
          </div>
          <div className="space-y-1">
            {stats.topicDistribution.map((row) => {
              const isSelected = highlightedTopic === row.topic;
              return (
                <button
                  key={row.topic}
                  type="button"
                  onClick={() => setHighlightedTopic(isSelected ? null : row.topic)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition cursor-pointer ${
                    isSelected
                      ? 'bg-white/14 border border-white/25 text-white shadow-lg'
                      : 'hover:bg-white/8 border border-transparent text-zinc-200'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-sm shrink-0 shadow-sm"
                      style={{ backgroundColor: row.color, boxShadow: `0 0 8px ${row.color}` }}
                    />
                    <span className="truncate font-semibold">{row.label}</span>
                  </span>
                  <span className="flex items-center gap-2.5 font-mono text-[11px] shrink-0">
                    <span className="text-white font-bold">{row.count}</span>
                    <span className="text-zinc-400 w-8 text-right">{row.pct}%</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* SELECTED HEX TILE INSPECTOR CARD (Bottom-Left or Right) */}
      {selectedMemory && !showCollection && (
        <div className="absolute bottom-5 left-4 sm:left-5 z-25 w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-[#0F0E20]/92 backdrop-blur-xl border border-white/15 p-4 shadow-2xl shadow-purple-950/70 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold border"
                  style={{
                    color: MEMORY_TOPIC_MAP[selectedMemory.topic]?.color,
                    borderColor: `${MEMORY_TOPIC_MAP[selectedMemory.topic]?.color}55`,
                    backgroundColor: `${MEMORY_TOPIC_MAP[selectedMemory.topic]?.color}18`,
                  }}
                >
                  {MEMORY_TOPIC_MAP[selectedMemory.topic]?.label}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white/8 text-zinc-300 font-mono">
                  via {MEMORY_SOURCE_LABELS[selectedMemory.sourceAi]?.label}
                </span>
                {selectedMemory.pinned && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/40 font-bold">
                    <Pin className="h-2.5 w-2.5" /> CORE
                  </span>
                )}
              </div>
              <h3 className="text-sm font-bold text-white mt-1.5 leading-snug">
                {selectedMemory.title}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedMemory(null)}
              className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap">
            {selectedMemory.content}
          </p>

          {selectedMemory.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {selectedMemory.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/6 text-zinc-400"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-mono text-zinc-400">
              {selectedMemory.recallCount} AI recalls · {'★'.repeat(selectedMemory.importance)}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleTogglePin(selectedMemory)}
                className={`px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                  selectedMemory.pinned
                    ? 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                    : 'bg-white/6 border-white/10 text-zinc-300 hover:text-white'
                }`}
                title="Pin as Core Memory (auto-recalled on every AI chat)"
              >
                <Pin className="h-3 w-3 inline mr-1" />
                {selectedMemory.pinned ? 'Pinned' : 'Pin'}
              </button>
              <button
                type="button"
                onClick={() => openEditModal(selectedMemory)}
                className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-zinc-100 font-semibold cursor-pointer"
              >
                <Edit3 className="h-3 w-3 inline mr-1" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteMemory(selectedMemory)}
                className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/28 border border-rose-500/35 text-rose-200 font-semibold cursor-pointer"
                title="Forget this memory across all AIs"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RIGHT SLIDE-OVER: MEMORY COLLECTION & MANAGEMENT DRAWER */}
      {showCollection && (
        <aside className="absolute top-16 right-4 bottom-14 z-30 w-[calc(100vw-2rem)] sm:w-[410px] rounded-2xl bg-[#0D0C1D]/94 backdrop-blur-xl border border-white/15 shadow-2xl flex flex-col overflow-hidden">
          <div className="p-3.5 border-b border-white/10 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <LayoutGrid className="h-4 w-4 text-cyan-300" />
                <span>Memory Collection ({filteredMemories.length})</span>
              </div>
              <button
                type="button"
                onClick={() => setShowCollection(false)}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="h-3.5 w-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search memories, tags, devices, rules..."
                className="w-full bg-white/6 border border-white/12 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-400/60"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                ['all', 'kevin_os', 'open_ultron', 'gemini_web', 'claude', 'chatgpt', 'vivaldi_copilot', 'antigravity', 'manual'] as const
              ).map(
                (src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setSourceFilter(src)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border cursor-pointer ${
                      sourceFilter === src
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-100'
                        : 'bg-white/5 border-white/10 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {src === 'all' ? 'All AIs' : MEMORY_SOURCE_LABELS[src].label}
                  </button>
                )
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {filteredMemories.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500">
                No memories match this filter yet.
              </div>
            ) : (
              filteredMemories.map((m) => {
                const meta = MEMORY_TOPIC_MAP[m.topic];
                const isSel = selectedMemory?.id === m.id;
                return (
                  <div
                    key={m.id}
                    onClick={() => setSelectedMemory(m)}
                    className={`p-3 rounded-xl border transition cursor-pointer space-y-1.5 ${
                      isSel
                        ? 'bg-purple-500/18 border-purple-400/50'
                        : 'bg-white/[0.03] hover:bg-white/[0.07] border-white/10'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[10px]">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: meta?.color }}
                          />
                          <span style={{ color: meta?.color }} className="font-semibold">
                            {meta?.label}
                          </span>
                          <span className="text-zinc-500">·</span>
                          <span className="text-zinc-400 font-mono">
                            {MEMORY_SOURCE_LABELS[m.sourceAi]?.label}
                          </span>
                          {m.pinned && <Pin className="h-2.5 w-2.5 text-amber-300" />}
                        </div>
                        <div className="text-xs font-bold text-white mt-0.5">{m.title}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(m)}
                          className={`p-1 rounded hover:bg-white/10 cursor-pointer ${
                            m.pinned ? 'text-amber-300' : 'text-zinc-500 hover:text-zinc-200'
                          }`}
                          title="Pin/Unpin Core Memory"
                        >
                          <Pin className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(m)}
                          className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
                          title="Edit memory"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMemory(m)}
                          className="p-1 rounded text-zinc-500 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                          title="Forget memory"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-300 line-clamp-2 leading-relaxed">{m.content}</p>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* BOTTOM-RIGHT: Zoom Controls + Nebulearn Tile/Star Counter */}
      <div className="absolute bottom-4 right-5 z-20 flex items-center gap-2.5">
        <div className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#121024]/75 backdrop-blur-md border border-white/12 text-xs">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.15).toFixed(2))))}
            className="p-1 rounded-full hover:bg-white/10 text-zinc-300 cursor-pointer"
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="font-mono text-[10px] text-zinc-300 w-9 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.1, Number((z + 0.15).toFixed(2))))}
            className="p-1 rounded-full hover:bg-white/10 text-zinc-300 cursor-pointer"
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setResetSignal((n) => n + 1);
              setHighlightedTopic(null);
            }}
            className="p-1 rounded-full hover:bg-white/10 text-zinc-300 cursor-pointer"
            title="Reset world view"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>

        <div className="hidden sm:block text-[10.5px] font-mono tracking-wider text-zinc-400">
          {memories.length} TILES · {activeTopicsCount} STARS · 4 AIS SYNCED
        </div>
      </div>

      {/* TOAST BANNER */}
      {toast && (
        <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full bg-[#14122b]/95 backdrop-blur-md border border-cyan-400/40 text-xs font-semibold text-cyan-100 shadow-2xl flex items-center gap-2">
          <Check className="h-3.5 w-3.5 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}

      {/* PLANT / EDIT MEMORY MODAL */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveForm}
            className="w-full max-w-lg rounded-2xl bg-[#100F22] border border-purple-500/35 p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-purple-300" />
                <span>{editingId ? 'Edit Memory Tile' : 'Plant New Shared Memory Tile'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="text-zinc-400 block mb-1">Short Title</label>
                <input
                  type="text"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="e.g. Prefer 25/5 Pomodoro blocks or MacBook Serial Number"
                  className="w-full bg-white/6 border border-white/12 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-purple-400"
                />
              </div>

              <div>
                <label className="text-zinc-400 block mb-1">Memory Fact / Rule / Detail *</label>
                <textarea
                  rows={4}
                  required
                  value={formContent}
                  onChange={(e) => setFormContent(e.target.value)}
                  placeholder="Write the exact fact, preference, rule, person, or project detail you want ALL 4 AIs (Kevin-OS, OpenUltron, Vivaldi, Antigravity) to remember..."
                  className="w-full bg-white/6 border border-white/12 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-purple-400"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-zinc-400 block mb-1">Biome / Topic</label>
                  <select
                    value={formTopic}
                    onChange={(e) => setFormTopic(e.target.value as MemoryTopic)}
                    className="w-full bg-[#16152c] border border-white/12 rounded-xl px-3 py-2 text-white"
                  >
                    {MEMORY_TOPICS.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label} ({t.biomeName})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Star Brightness (Importance)</label>
                  <select
                    value={formImportance}
                    onChange={(e) => setFormImportance(Number(e.target.value) as 1 | 2 | 3)}
                    className="w-full bg-[#16152c] border border-white/12 rounded-xl px-3 py-2 text-white"
                  >
                    <option value={1}>★ Soft Star (Note)</option>
                    <option value={2}>★★ Clear Star (Important)</option>
                    <option value={3}>★★★ Radiant Star (Core)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-zinc-400 block mb-1">Subtopic (optional)</label>
                  <input
                    type="text"
                    value={formSubtopic}
                    onChange={(e) => setFormSubtopic(e.target.value)}
                    placeholder="e.g. Cardiology, Hardware, Gym"
                    className="w-full bg-white/6 border border-white/12 rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Tags (comma separated)</label>
                  <input
                    type="text"
                    value={formTags}
                    onChange={(e) => setFormTags(e.target.value)}
                    placeholder="e.g. anki, study, preference"
                    className="w-full bg-white/6 border border-white/12 rounded-xl px-3 py-2 text-white"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 pt-1 cursor-pointer text-zinc-200">
                <input
                  type="checkbox"
                  checked={formPinned}
                  onChange={(e) => setFormPinned(e.target.checked)}
                  className="accent-amber-400"
                />
                <Star className="h-3.5 w-3.5 text-amber-300" />
                <span>Pin as Core Memory (auto-injected into every AI chat + glowing beacon on island)</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-xs font-semibold text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !formContent.trim()}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-purple-500 to-cyan-500 hover:from-purple-400 hover:to-cyan-400 disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
              >
                {saving ? 'Syncing...' : editingId ? 'Save Changes' : 'Plant Tile & Sync to All AIs'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
