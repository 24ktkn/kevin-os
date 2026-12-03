'use client';

import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  inferStrengthDefaultsForExercise,
} from '@/lib/workout-progression';
import { ExerciseCatalogItem } from '@/lib/workout-seeder';
import { ProgressionStyle, WorkoutTemplate } from '@/types/workout';

interface EditableExercise {
  key: string;
  exerciseName: string;
  muscleGroup: string;
  targetSets: number;
  repRangeMin: number;
  repRangeMax: number;
  targetRpe: number;
  defaultRestSecs: number;
  weightIncrementLbs: number;
  progressionStyle: ProgressionStyle;
  notes: string;
}

interface TemplateEditorModalProps {
  template: WorkoutTemplate | null; // null = create new
  exerciseLibrary: ExerciseCatalogItem[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

const COLORS = [
  { id: 'cyan', label: 'Cyan', cls: 'bg-cyan-500' },
  { id: 'emerald', label: 'Emerald', cls: 'bg-emerald-500' },
  { id: 'purple', label: 'Purple', cls: 'bg-purple-500' },
  { id: 'amber', label: 'Amber', cls: 'bg-amber-500' },
  { id: 'rose', label: 'Rose', cls: 'bg-rose-500' },
];

export default function TemplateEditorModal({
  template,
  exerciseLibrary,
  onClose,
  onSaved,
}: TemplateEditorModalProps) {
  const [name, setName] = useState(template?.name || '');
  const [splitDay, setSplitDay] = useState(template?.splitDay || '');
  const [color, setColor] = useState(template?.color || 'cyan');
  const [notes, setNotes] = useState(template?.notes || '');
  const [exercises, setExercises] = useState<EditableExercise[]>(() =>
    (template?.exercises || []).map((e, i) => ({
      key: `${e.id || i}_${Math.random().toString(36).slice(2, 7)}`,
      exerciseName: e.exerciseName,
      muscleGroup: e.muscleGroup,
      targetSets: e.targetSets,
      repRangeMin: e.repRangeMin,
      repRangeMax: e.repRangeMax,
      targetRpe: e.targetRpe,
      defaultRestSecs: e.defaultRestSecs,
      weightIncrementLbs: e.weightIncrementLbs,
      progressionStyle: e.progressionStyle,
      notes: e.notes || '',
    }))
  );
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return exerciseLibrary.slice(0, 12);
    return exerciseLibrary
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.muscleGroup.toLowerCase().includes(q) ||
          item.equipment.toLowerCase().includes(q)
      )
      .slice(0, 16);
  }, [exerciseLibrary, search]);

  const addExerciseByName = (exName: string) => {
    const clean = exName.trim();
    if (!clean) return;
    const d = inferStrengthDefaultsForExercise(clean);
    setExercises((prev) => [
      ...prev,
      {
        key: `new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        exerciseName: clean,
        muscleGroup: d.muscleGroup,
        targetSets: d.targetSets,
        repRangeMin: d.repRangeMin,
        repRangeMax: d.repRangeMax,
        targetRpe: d.targetRpe,
        defaultRestSecs: d.defaultRestSecs,
        weightIncrementLbs: d.weightIncrementLbs,
        progressionStyle: d.progressionStyle,
        notes: '',
      },
    ]);
    setSearch('');
  };

  const moveExercise = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= exercises.length) return;
    setExercises((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const updateExercise = (idx: number, patch: Partial<EditableExercise>) => {
    setExercises((prev) => prev.map((ex, i) => (i === idx ? { ...ex, ...patch } : ex)));
  };

  const removeExercise = (idx: number) => {
    setExercises((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError('Give this workout day a name (e.g. Push, Pull, Legs & Abs).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = {
        id: template?.id,
        name: name.trim(),
        splitDay: splitDay.trim() || name.trim(),
        color,
        notes: notes.trim() || null,
        exercises: exercises.map((e) => ({
          exerciseName: e.exerciseName,
          muscleGroup: e.muscleGroup,
          targetSets: e.targetSets,
          repRangeMin: e.repRangeMin,
          repRangeMax: e.repRangeMax,
          targetRpe: e.targetRpe,
          defaultRestSecs: e.defaultRestSecs,
          weightIncrementLbs: e.weightIncrementLbs,
          progressionStyle: e.progressionStyle,
          notes: e.notes || null,
        })),
      };

      const res = await fetch('/api/workouts/templates', {
        method: template ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to save routine');
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-[#11121A] border border-zinc-700/80 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-black text-white">
              {template ? `Edit Routine · ${template.name}` : 'Create Workout Day Routine'}
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Configure strength rep ranges, RPE targets, rest timers, and load jumps.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-zinc-900 text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                Routine Name
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Push"
                className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-sm text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                Split Label (for analytics)
              </label>
              <input
                value={splitDay}
                onChange={(e) => setSplitDay(e.target.value)}
                placeholder="e.g. Push (Chest/Shoulders/Triceps)"
                className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-sm text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold uppercase text-zinc-400">Color:</span>
              {COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setColor(c.id)}
                  className={`h-6 w-6 rounded-full ${c.cls} transition cursor-pointer ${
                    color === c.id ? 'ring-2 ring-white ring-offset-2 ring-offset-[#11121A]' : 'opacity-50'
                  }`}
                  title={c.label}
                />
              ))}
            </div>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional routine notes..."
              className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500"
            />
          </div>

          {/* Exercise List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                Exercises ({exercises.length})
              </span>
              <span className="text-[10px] text-zinc-500">
                Heavy compounds: 5–8 reps · 180s rest · +5 lbs
              </span>
            </div>

            {exercises.map((ex, idx) => (
              <div
                key={ex.key}
                className="p-3 rounded-xl bg-[#161722] border border-zinc-800 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">{ex.exerciseName}</div>
                    <div className="text-[10px] text-cyan-400 font-semibold">{ex.muscleGroup}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => moveExercise(idx, -1)}
                      disabled={idx === 0}
                      className="p-1.5 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveExercise(idx, 1)}
                      disabled={idx === exercises.length - 1}
                      className="p-1.5 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeExercise(idx)}
                      className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  <label className="text-[10px] text-zinc-400">
                    Sets
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={ex.targetSets}
                      onChange={(e) =>
                        updateExercise(idx, { targetSets: Math.max(1, Number(e.target.value) || 3) })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                  <label className="text-[10px] text-zinc-400">
                    Min Reps
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={ex.repRangeMin}
                      onChange={(e) =>
                        updateExercise(idx, { repRangeMin: Math.max(1, Number(e.target.value) || 6) })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                  <label className="text-[10px] text-zinc-400">
                    Max Reps
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={ex.repRangeMax}
                      onChange={(e) =>
                        updateExercise(idx, { repRangeMax: Math.max(2, Number(e.target.value) || 10) })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                  <label className="text-[10px] text-zinc-400">
                    Target RPE
                    <input
                      type="number"
                      step={0.5}
                      min={5}
                      max={10}
                      value={ex.targetRpe}
                      onChange={(e) =>
                        updateExercise(idx, { targetRpe: Math.min(10, Math.max(5, Number(e.target.value) || 8)) })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                  <label className="text-[10px] text-zinc-400">
                    Rest (sec)
                    <input
                      type="number"
                      step={15}
                      min={30}
                      max={360}
                      value={ex.defaultRestSecs}
                      onChange={(e) =>
                        updateExercise(idx, {
                          defaultRestSecs: Math.max(30, Number(e.target.value) || 90),
                        })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                  <label className="text-[10px] text-zinc-400">
                    +lbs Jump
                    <input
                      type="number"
                      step={2.5}
                      min={0}
                      max={25}
                      value={ex.weightIncrementLbs}
                      onChange={(e) =>
                        updateExercise(idx, {
                          weightIncrementLbs: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="mt-0.5 w-full px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-white font-semibold"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>

          {/* Add Exercise Picker */}
          <div className="p-3.5 rounded-xl bg-zinc-900/70 border border-zinc-800 space-y-2.5">
            <div className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-zinc-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim()) {
                    e.preventDefault();
                    addExerciseByName(search);
                  }
                }}
                placeholder="Search exercise library or type any custom movement + Enter..."
                className="flex-1 bg-transparent text-xs text-white focus:outline-none"
              />
              {search.trim() && (
                <button
                  type="button"
                  onClick={() => addExerciseByName(search)}
                  className="px-2.5 py-1 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-[11px] font-bold text-cyan-300 hover:bg-cyan-500/30 cursor-pointer"
                >
                  + Add Custom
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {filteredCatalog.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => addExerciseByName(item.name)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#161722] border border-zinc-800 hover:border-cyan-500/50 text-[11px] text-zinc-200 hover:text-white transition cursor-pointer"
                >
                  <Plus className="h-3 w-3 text-cyan-400" />
                  <span>{item.name}</span>
                  <span className="text-[9px] text-zinc-500">({item.muscleGroup})</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 flex items-center justify-end gap-2.5 bg-[#0D0E14]">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-semibold text-zinc-300 hover:text-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-xs font-bold text-white flex items-center gap-2 shadow-lg shadow-cyan-500/20 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving...' : 'Save Routine'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
