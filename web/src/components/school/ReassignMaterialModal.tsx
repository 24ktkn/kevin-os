'use client';

import React, { useMemo, useState } from 'react';
import { ArrowRightLeft, Loader2, Search, X } from 'lucide-react';
import { getSessionCategoryMeta } from '@/lib/schulich-curriculum';
import type { SchoolMaterial, SchoolSession } from '@/types/school';

interface ReassignMaterialModalProps {
  material: SchoolMaterial | null;
  currentSession: SchoolSession | null;
  sessions: SchoolSession[];
  onClose: () => void;
  onMoved: (targetSession: SchoolSession) => void;
}

export default function ReassignMaterialModal({
  material,
  currentSession,
  sessions,
  onClose,
  onMoved,
}: ReassignMaterialModalProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'same_semester' | 'all'>('same_semester');
  const [movingToId, setMovingToId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeSemesterKey = currentSession?.semester_key || 'winter-2027';

  const candidates = useMemo(() => {
    if (!material) return [];
    const q = query.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];

    return sessions
      .filter((s) => {
        if (currentSession && s.id === currentSession.id) return false;
        if (scope === 'same_semester' && s.semester_key && s.semester_key !== activeSemesterKey) {
          return false;
        }
        if (terms.length === 0) return true;
        const hay = [
          s.title,
          s.block_name,
          s.block_short_code,
          s.week_number ? `week ${s.week_number} wk ${s.week_number} w${s.week_number}` : '',
          s.category,
          ...(s.tags || []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 80);
  }, [material, sessions, currentSession, scope, activeSemesterKey, query]);

  if (!material) return null;

  const handleMove = async (target: SchoolSession) => {
    if (movingToId) return;
    setMovingToId(target.id);
    setError(null);
    try {
      const res = await fetch('/api/school/materials', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: material.id,
          targetSessionId: target.id,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Move failed (HTTP ${res.status})`);
      }
      onMoved(target);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to move file.');
    } finally {
      setMovingToId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[#11121B] border border-cyan-500/35 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-zinc-800 bg-[#151724] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <ArrowRightLeft className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
              <span>Reassign File to Another Lecture / Module</span>
            </div>
            <div className="text-[11px] text-cyan-300 truncate mt-0.5" title={material.file_name}>
              {material.file_name}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-3 border-b border-zinc-800/80 space-y-2 bg-[#0D0E16]">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-2.5" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search destination by title, block, or week (e.g. 'Week 3 ECG', 'DSSG', 'Anatomy')..."
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#090A10] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white placeholder:text-zinc-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="inline-flex p-0.5 rounded-lg bg-[#090A10] border border-zinc-800">
              <button
                type="button"
                onClick={() => setScope('same_semester')}
                className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                  scope === 'same_semester'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {activeSemesterKey === 'fall-2026' ? 'Fall 2026' : 'Winter 2027'}
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                  scope === 'all' ? 'bg-cyan-500/20 text-cyan-200' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                All Semesters
              </button>
            </div>
            <span className="text-zinc-500 font-mono">
              {candidates.length} match{candidates.length === 1 ? '' : 'es'}
            </span>
          </div>

          {error && (
            <div className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] text-rose-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {candidates.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              No matching lectures/modules found. Try switching to All Semesters or clearing your filter.
            </div>
          ) : (
            candidates.map((sess) => {
              const catMeta = getSessionCategoryMeta(sess.category);
              const isBusy = movingToId === sess.id;
              return (
                <button
                  key={sess.id}
                  type="button"
                  disabled={Boolean(movingToId)}
                  onClick={() => void handleMove(sess)}
                  className="w-full text-left px-3 py-2 rounded-xl bg-[#0D0E16] hover:bg-[#171A29] border border-zinc-800/80 hover:border-cyan-500/45 flex items-center justify-between gap-2 transition disabled:opacity-50 cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${catMeta.badgeClass}`}>
                        {catMeta.icon} {catMeta.shortLabel}
                      </span>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {sess.block_short_code || 'Block'} · {sess.week_number ? `Wk ${sess.week_number}` : 'Hub'}
                      </span>
                      {scope === 'all' && sess.semester_key && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400">
                          {sess.semester_key === 'fall-2026' ? 'Fall 2026' : 'Winter 2027'}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-white truncate">{sess.title}</div>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-[11px] font-semibold text-cyan-200 shrink-0">
                    {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Move Here'}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
