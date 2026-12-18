'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  ClipboardCopy,
  Download,
  ExternalLink,
  FileText,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { SchoolAssignment } from '@/types/school';

function renderMarkdownPreview(md: string) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const parseInline = (txt: string) => {
    const tokens = txt.split(/(\[[^\]]+\]\(https?:\/\/[^)]+\)|\*\*[^*]+\*\*)/g);
    return tokens.map((tok, i) => {
      if (tok.startsWith('**') && tok.endsWith('**')) {
        return (
          <strong key={i} className="text-white font-semibold">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      const lm = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      if (lm) {
        return (
          <a
            key={i}
            href={lm[2]}
            target="_blank"
            rel="noreferrer"
            className="text-cyan-300 hover:text-cyan-200 underline inline-flex items-center gap-0.5"
          >
            {lm[1]}
            <ExternalLink className="h-2.5 w-2.5 inline" />
          </a>
        );
      }
      return <React.Fragment key={i}>{tok}</React.Fragment>;
    });
  };

  return (
    <div className="space-y-1.5 text-xs text-zinc-200 leading-relaxed">
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={idx} className="h-2" />;
        if (line.startsWith('### ')) {
          return (
            <h4 key={idx} className="text-xs font-bold text-cyan-300 pt-2">
              {line.slice(4).replace(/\*\*/g, '')}
            </h4>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <h3 key={idx} className="text-sm font-bold text-white pt-3 border-b border-zinc-800 pb-1">
              {line.slice(3).replace(/\*\*/g, '')}
            </h3>
          );
        }
        if (line.startsWith('# ')) {
          return (
            <h2 key={idx} className="text-base font-bold text-white pt-1">
              {line.slice(2).replace(/\*\*/g, '')}
            </h2>
          );
        }
        if (/^\s*[-*•]\s+/.test(line)) {
          const indent = Math.min(2, Math.floor((line.match(/^(\s*)/)?.[1]?.length || 0) / 2));
          return (
            <div key={idx} className="flex items-start gap-2" style={{ paddingLeft: `${indent * 16}px` }}>
              <span className="text-cyan-400 mt-0.5">•</span>
              <span>{parseInline(line.replace(/^\s*[-*•]\s+/, ''))}</span>
            </div>
          );
        }
        return <p key={idx}>{parseInline(line)}</p>;
      })}
    </div>
  );
}

export default function AssignmentsTab() {
  const [assignments, setAssignments] = useState<SchoolAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState('all');
  const [selected, setSelected] = useState<SchoolAssignment | null>(null);

  // Composer / Editor state
  const [creatingNew, setCreatingNew] = useState(false);
  const [title, setTitle] = useState('');
  const [assignmentType, setAssignmentType] = useState<SchoolAssignment['assignment_type']>('dssg');
  const [dueDate, setDueDate] = useState('');
  const [promptText, setPromptText] = useState('');
  const [editedMarkdown, setEditedMarkdown] = useState('');
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview');

  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadAssignments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/school/assignments');
      const data = await res.json();
      if (data.success && Array.isArray(data.assignments)) {
        setAssignments(data.assignments);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAssignments();
  }, [loadAssignments]);

  const selectItem = (a: SchoolAssignment) => {
    setCreatingNew(false);
    setSelected(a);
    setTitle(a.title);
    setAssignmentType(a.assignment_type);
    setDueDate(a.due_date || '');
    setPromptText(a.prompt_text || '');
    setEditedMarkdown(a.user_edited_markdown || a.draft_markdown || '');
    setMsg(null);
    setErrMsg(null);
  };

  const startNew = () => {
    setCreatingNew(true);
    setSelected(null);
    setTitle('');
    setAssignmentType('dssg');
    setDueDate('');
    setPromptText('');
    setEditedMarkdown('');
    setViewMode('preview');
    setMsg(null);
    setErrMsg(null);
  };

  const handleDraftWithGemini = async () => {
    if (!title.trim() || !promptText.trim()) {
      setErrMsg('Provide an assignment title and paste the DSSG/ISGL case questions first.');
      return;
    }
    setDrafting(true);
    setErrMsg(null);
    setMsg(null);
    try {
      const res = await fetch('/api/school/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'draft',
          id: selected?.id,
          title: title.trim(),
          assignment_type: assignmentType,
          due_date: dueDate || null,
          prompt_text: promptText.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrMsg(data.error || 'Could not generate draft.');
        return;
      }
      const next = data.assignment as SchoolAssignment;
      setSelected(next);
      setCreatingNew(false);
      setEditedMarkdown(next.user_edited_markdown || next.draft_markdown || '');
      setMsg(`Drafted with ${data.modelUsed} in your bulleted + bold + cited format!`);

      if (window.kevinDesktop?.mirrorMarkdownNote && next.draft_markdown) {
        const safe = next.title.replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 80);
        await window.kevinDesktop.mirrorMarkdownNote({
          relativePath: `Assignments/${assignmentType.toUpperCase()} - ${safe}.md`,
          content: next.draft_markdown,
        });
      }
      await loadAssignments();
    } finally {
      setDrafting(false);
    }
  };

  const handleSave = async (nextStatus?: SchoolAssignment['status']) => {
    if (!selected && !title.trim()) return;
    setSaving(true);
    setErrMsg(null);
    try {
      const res = await fetch('/api/school/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          id: selected?.id,
          title: title.trim(),
          assignment_type: assignmentType,
          due_date: dueDate || null,
          prompt_text: promptText,
          user_edited_markdown: editedMarkdown,
          status: nextStatus || selected?.status || 'drafted',
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setErrMsg(data.error || 'Save failed.');
        return;
      }
      setSelected(data.assignment);
      setCreatingNew(false);
      if (window.kevinDesktop?.mirrorMarkdownNote && editedMarkdown) {
        const safe = title.replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 80);
        await window.kevinDesktop.mirrorMarkdownNote({
          relativePath: `Assignments/${assignmentType.toUpperCase()} - ${safe}.md`,
          content: editedMarkdown,
        });
      }
      setMsg('Saved edits & indexed to Clerkship Knowledge Vault!');
      await loadAssignments();
    } finally {
      setSaving(false);
    }
  };

  const handleExportDocx = async () => {
    setExporting(true);
    try {
      const res = await fetch('/api/school/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'export_docx',
          id: selected?.id,
          title: title || 'Schulich Prep',
          user_edited_markdown: editedMarkdown,
        }),
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(title || 'schulich-prep').replace(/[^a-zA-Z0-9._ -]/g, '')}.docx`;
      a.click();
      URL.revokeObjectURL(url);
      setMsg('Downloaded formatted Word (.docx) document!');
    } finally {
      setExporting(false);
    }
  };

  const handleCopyAntigravityHandoff = async () => {
    const handoff = `Draft my Schulich ${assignmentType.toUpperCase()} study prep for "${title || 'Untitled'}" using Google AI Pro Frontier reasoning + live web search for real clickable clinical source links (Canadian guidelines / StatPearls / MCC objectives). Format strictly with clear headings, crisp bullets, **bolded key terms**, slide citations, and clickable URLs, then save it back to Kevin-OS.\n\nPrompt:\n${promptText}`;
    await navigator.clipboard.writeText(handoff);
    setMsg('Copied Antigravity Frontier Handoff prompt! Paste in Antigravity for Google AI Pro + live web citations.');
  };

  const filtered = assignments.filter((a) => typeFilter === 'all' || a.assignment_type === typeFilter);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Assignment List */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="rounded-2xl border border-zinc-800/90 bg-[#121218] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <FileText className="h-4 w-4 text-amber-400" />
              <span>DSSG, CoW &amp; ISGL Prep</span>
            </h2>
            <button
              onClick={startNew}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/35 text-xs font-semibold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1">
            {['all', 'dssg', 'case_of_the_week', 'isgl', 'anatomy_lab', 'clinical_skills'].map((t) => (
              <button
                key={t}
                onClick={() => setTypeFilter(t)}
                className={`px-2 py-1 rounded-lg text-[10px] font-medium uppercase transition cursor-pointer ${
                  typeFilter === t
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                    : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
                }`}
              >
                {t.replace(/_/g, ' ')}
              </button>
            ))}
          </div>

          <div className="space-y-1.5 max-h-[62vh] overflow-y-auto pr-1">
            {loading ? (
              <div className="py-8 text-center text-xs text-zinc-500">Loading assignments...</div>
            ) : filtered.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">
                No DSSG/ISGL drafts yet. Click <strong>New</strong> to draft one in your format.
              </div>
            ) : (
              filtered.map((a) => (
                <button
                  key={a.id}
                  onClick={() => selectItem(a)}
                  className={`w-full text-left p-3 rounded-xl border transition cursor-pointer space-y-1 ${
                    selected?.id === a.id
                      ? 'bg-amber-500/10 border-amber-500/45'
                      : 'bg-[#0D0E15] border-zinc-800/80 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="font-mono uppercase px-1.5 py-0.2 rounded bg-zinc-900 text-amber-300 border border-zinc-800">
                      {a.assignment_type.replace(/_/g, ' ')}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {a.md_mirror_path && /^https?:\/\//i.test(a.md_mirror_path) && (
                        <a
                          href={a.md_mirror_path}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 hover:bg-cyan-500/25 font-semibold"
                          title="Open exact location in Google Doc (new window)"
                        >
                          <span>GDoc</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      <span className="font-mono text-emerald-300">{a.status}</span>
                    </div>
                  </div>
                  <div className="text-xs font-medium text-white line-clamp-2">{a.title}</div>
                  {a.due_date && <div className="text-[10px] text-zinc-500 font-mono">Due {a.due_date}</div>}
                </button>
              ))
            )}
          </div>
        </div>
      </aside>

      {/* Right Assignment Workspace */}
      <section className="lg:col-span-8 space-y-4">
        {msg && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between">
            <span>✅ {msg}</span>
            <button onClick={() => setMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {errMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between">
            <span>⚠️ {errMsg}</span>
            <button onClick={() => setErrMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!selected && !creatingNew ? (
          <div className="rounded-2xl border border-dashed border-zinc-800 bg-[#121218]/60 p-12 text-center space-y-3">
            <FileText className="h-10 w-10 text-amber-400/70 mx-auto" />
            <h3 className="text-sm font-semibold text-white">DSSG, Case of the Week &amp; ISGL Prep Studio</h3>
            <p className="text-xs text-zinc-400 max-w-lg mx-auto leading-relaxed">
              Paste your student guide prompt (or pull automatically from Elentra) and let Gemini draft structured answers in your exact formatting: headings, crisp bullets, <strong>bolded key terms</strong>, and clickable source links — ready to review, copy into OneNote, or export as Word <code>.docx</code>.
            </p>
            <button
              onClick={startNew}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 text-zinc-950 text-xs font-bold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Start DSSG / ISGL Prep</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Metadata & Prompt Box */}
            <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-1">
                  <label className="text-zinc-400 block mb-1">Assignment Title</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Week 6 DSSG — Fever & Rash"
                    className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Type</label>
                  <select
                    value={assignmentType}
                    onChange={(e) => setAssignmentType(e.target.value as SchoolAssignment['assignment_type'])}
                    className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white"
                  >
                    <option value="dssg">DSSG</option>
                    <option value="case_of_the_week">Case of the Week (CoW)</option>
                    <option value="isgl">ISGL Module</option>
                    <option value="anatomy_lab">Anatomy Lab</option>
                    <option value="clinical_skills">Clinical Skills</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Session / Due Date</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full bg-[#0A0B10] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-white [color-scheme:dark]"
                  />
                </div>
              </div>

              <div>
                <label className="text-zinc-400 block mb-1">Case Prompt / Learning Questions</label>
                <textarea
                  rows={4}
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder="Paste the DSSG student copy questions, CoW vignette, or ISGL objectives..."
                  className="w-full bg-[#0A0B10] border border-zinc-800 rounded-xl p-2.5 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  onClick={handleCopyAntigravityHandoff}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 border border-indigo-500/35 font-medium cursor-pointer"
                  title="Use your Google AI Pro Frontier Gemini 4 model + live web search inside Antigravity"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  <span>Hand Off to Antigravity (Google AI Pro)</span>
                </button>

                <button
                  onClick={handleDraftWithGemini}
                  disabled={drafting}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-cyan-500 hover:from-amber-400 hover:to-cyan-400 text-zinc-950 font-bold cursor-pointer"
                >
                  {drafting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  <span>{drafting ? 'Drafting...' : 'Draft Prep (My Format)'}</span>
                </button>
              </div>
            </div>

            {/* Editable Formatted Output */}
            <div className="rounded-2xl border border-zinc-800 bg-[#121218] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setViewMode('preview')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                      viewMode === 'preview' ? 'bg-cyan-500/20 text-cyan-300' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Formatted Preview
                  </button>
                  <button
                    onClick={() => setViewMode('edit')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                      viewMode === 'edit' ? 'bg-cyan-500/20 text-cyan-300' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Edit Markdown
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => void handleSave('reviewed')}
                    disabled={saving}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/35 text-xs font-semibold cursor-pointer"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Mark Reviewed</span>
                  </button>
                  <button
                    onClick={() => void handleSave()}
                    disabled={saving}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save</span>
                  </button>
                  <button
                    onClick={handleExportDocx}
                    disabled={exporting || !editedMarkdown.trim()}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 text-blue-200 border border-blue-500/35 text-xs font-semibold cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{exporting ? 'Exporting...' : 'Export .docx'}</span>
                  </button>
                </div>
              </div>

              {viewMode === 'edit' ? (
                <textarea
                  rows={16}
                  value={editedMarkdown}
                  onChange={(e) => setEditedMarkdown(e.target.value)}
                  placeholder="Edit your bulleted answers, bolded key terms, and source links..."
                  className="w-full bg-[#0A0B10] border border-zinc-800 rounded-xl p-3 text-xs text-white font-mono leading-relaxed focus:outline-none focus:border-cyan-500"
                />
              ) : editedMarkdown.trim() ? (
                <div className="p-3 rounded-xl bg-[#0B0C12] border border-zinc-800/70 max-h-[60vh] overflow-y-auto">
                  {renderMarkdownPreview(editedMarkdown)}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-zinc-500">
                  Click <strong>Draft Prep (My Format)</strong> above to generate structured answers with citations.
                </div>
              )}

              {/* Verified Grounded Source Links Bar */}
              {selected?.citations_json && selected.citations_json.length > 0 && (
                <div className="pt-2 border-t border-zinc-800 space-y-1.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Cited Sources ({selected.citations_json.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selected.citations_json.map((c, idx) =>
                      c.url ? (
                        <a
                          key={idx}
                          href={c.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-[11px] text-cyan-200"
                        >
                          <span className="truncate max-w-[220px]">{c.label}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      ) : (
                        <span
                          key={idx}
                          className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300"
                        >
                          {c.label}
                        </span>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
