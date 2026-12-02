'use client';

import React, { useState, useEffect } from 'react';
import {
  Check,
  Cpu,
  FolderOpen,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { SchoolStudyProfile } from '@/types/school';

interface AvailableModelOption {
  id: string;
  label: string;
  tier: string;
  description: string;
}

interface SchoolSettingsModalProps {
  open: boolean;
  onClose: () => void;
  profile: SchoolStudyProfile;
  availableModels: AvailableModelOption[];
  onSaved: (nextProfile: SchoolStudyProfile) => void;
}

export default function SchoolSettingsModal({
  open,
  onClose,
  profile,
  availableModels,
  onSaved,
}: SchoolSettingsModalProps) {
  const [draft, setDraft] = useState<SchoolStudyProfile>(profile);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setDraft(profile);
    setFeedback(null);
  }, [profile, open]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/school/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setFeedback(data.error || 'Could not save settings.');
        return;
      }
      onSaved(data.profile);
      setFeedback('Saved Study Profile & AI Model Settings!');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[88vh] overflow-y-auto rounded-2xl bg-[#11121A] border border-zinc-700/80 shadow-2xl">
        <div className="sticky top-0 z-10 px-5 py-4 border-b border-zinc-800 bg-[#0D0E15]/95 backdrop-blur flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center">
              <Settings className="h-4 w-4 text-cyan-300" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">Med School Engine &amp; AI Settings</h2>
              <p className="text-[11px] text-zinc-400">
                Protected sleep window, Gemini 4 model routing, OneDrive sync &amp; DSSG/ISGL formatting exemplars
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5 text-xs">
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 flex items-center gap-2">
              <Check className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}

          {/* Section 1: Schedule & Protected Sleep */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-zinc-800 space-y-3">
            <div className="font-semibold text-white flex items-center gap-2">
              <Moon className="h-4 w-4 text-indigo-400" />
              <span>Calendar Guardrails &amp; Protected Sleep</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-zinc-400 block mb-1">Program Year</label>
                <input
                  type="text"
                  value={draft.program_year}
                  onChange={(e) => setDraft({ ...draft, program_year: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Sleep Start (Protected)</label>
                <input
                  type="time"
                  value={draft.sleep_start}
                  onChange={(e) => setDraft({ ...draft, sleep_start: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white [color-scheme:dark]"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Sleep End (Wake)</label>
                <input
                  type="time"
                  value={draft.sleep_end}
                  onChange={(e) => setDraft({ ...draft, sleep_end: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white [color-scheme:dark]"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Gemini 4 Model Routing */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-indigo-500/30 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-white flex items-center gap-2">
                <Cpu className="h-4 w-4 text-cyan-400" />
                <span>Gemini Model Routing (@google/genai)</span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Free Tier: gemini-4-hydrogen + gemini-embedding-2
              </span>
            </div>

            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Your <strong className="text-zinc-200">Google AI Pro</strong> plan powers Frontier Gemini 4 models when you hand off heavy weekly prep to Antigravity. Inside the standalone web/desktop app, <code className="text-cyan-300">gemini-4-hydrogen</code> and multimodal <code className="text-cyan-300">gemini-embedding-2</code> run free of charge. Flip Paid API Billing on below only if you enable pay-as-you-go billing on Google AI Studio.
            </p>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.paid_api_enabled}
                  onChange={(e) => setDraft({ ...draft, paid_api_enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                />
                <span>Paid Google AI Studio API Key Enabled (unlocks gemini-4-carbon)</span>
              </label>

              <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!draft.paid_api_enabled}
                  checked={draft.paid_api_enabled && draft.use_google_search_grounding}
                  onChange={(e) => setDraft({ ...draft, use_google_search_grounding: e.target.checked })}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-cyan-500 disabled:opacity-40"
                />
                <span className={!draft.paid_api_enabled ? 'text-zinc-500' : ''}>
                  Enable API Google Search Grounding (Paid key · 5,000 free/mo)
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div>
                <label className="text-zinc-400 block mb-1">In-App Tutor &amp; Assistant</label>
                <select
                  value={draft.in_app_model}
                  onChange={(e) => setDraft({ ...draft, in_app_model: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id} disabled={m.tier === 'paid' && !draft.paid_api_enabled}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Notes, DSSG/ISGL &amp; Anki Audit</label>
                <select
                  value={draft.heavy_model}
                  onChange={(e) => setDraft({ ...draft, heavy_model: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id} disabled={m.tier === 'paid' && !draft.paid_api_enabled}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Bulk Slide OCR</label>
                <select
                  value={draft.ocr_model}
                  onChange={(e) => setDraft({ ...draft, ocr_model: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id} disabled={m.tier === 'paid' && !draft.paid_api_enabled}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Section 3: OneDrive & Markdown Mirror + Anki Cap */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-zinc-800 space-y-3">
            <div className="font-semibold text-white flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-amber-400" />
              <span>OneDrive / Google Drive Sync &amp; Anki Audit Cap</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-zinc-400 block mb-1">Local UWO OneDrive Schulich Root</label>
                <input
                  type="text"
                  value={draft.onedrive_root_path}
                  onChange={(e) => setDraft({ ...draft, onedrive_root_path: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Google Drive Folder ID (Synced)</label>
                <input
                  type="text"
                  value={draft.gdrive_folder_id}
                  onChange={(e) => setDraft({ ...draft, gdrive_folder_id: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white font-mono text-[11px]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.notes_mirror_enabled}
                  onChange={(e) => setDraft({ ...draft, notes_mirror_enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                />
                <span>Mirror all editable notes &amp; DSSG/ISGL drafts to OneDrive <code className="text-cyan-300">Notes/*.md</code> (Obsidian-ready)</span>
              </label>

              <div className="flex items-center gap-2">
                <label className="text-zinc-400">Active Anki Cap / Lecture:</label>
                <input
                  type="number"
                  min={20}
                  max={150}
                  value={draft.anki_active_cap}
                  onChange={(e) => setDraft({ ...draft, anki_active_cap: parseInt(e.target.value, 10) || 65 })}
                  className="w-20 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-white font-mono text-center"
                />
              </div>
            </div>
          </div>

          {/* Section 4: DSSG & ISGL Style Exemplars */}
          <div className="p-4 rounded-xl bg-[#0D0F16] border border-zinc-800 space-y-3">
            <div className="font-semibold text-white flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-purple-400" />
              <span>Your DSSG &amp; ISGL Formatting Exemplars</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Paste a sample of your favorite completed DSSG or ISGL notes below so Gemini mirrors your exact headings, bullet nesting, bolded key terms, and source-link layout.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-zinc-400 block mb-1">DSSG / Case of the Week Style Sample</label>
                <textarea
                  rows={5}
                  value={draft.dssg_style_exemplar}
                  onChange={(e) => setDraft({ ...draft, dssg_style_exemplar: e.target.value })}
                  placeholder="Paste an example of your DSSG headings, bulleted answers, bolded key terms, and source links..."
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2 text-white font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">ISGL Module Style Sample</label>
                <textarea
                  rows={5}
                  value={draft.isgl_style_exemplar}
                  onChange={(e) => setDraft({ ...draft, isgl_style_exemplar: e.target.value })}
                  placeholder="Paste an example of your ISGL formatting..."
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2 text-white font-mono text-[11px]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
            <span className="text-[11px] text-zinc-500 flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              Saved to Supabase <code className="text-zinc-400">school_study_profile</code>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 text-white font-semibold cursor-pointer"
              >
                {saving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>{saving ? 'Saving...' : 'Save Settings'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
