'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Database,
  Image as ImageIcon,
  Inbox,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AnkiProposal,
  AnkiSemesterIndexSummary,
  AnkiSyncState,
  StagedCardMatchRef,
  StagedNewCardDraft,
} from '@/types/anki';
import { SchoolSession } from '@/types/school';

interface AnkiAiStudioProps {
  availableDecks: string[];
  defaultDeck: string;
  syncState?: AnkiSyncState | null;
  bridgeOnline?: boolean;
  semesterIndexSummary?: AnkiSemesterIndexSummary | null;
  onTriggerSync?: () => Promise<void> | void;
  onInboxChanged: () => void;
}

type OutdatedDecision = 'suspend' | 'delete' | 'keep';

function formatSyncTimestamp(iso?: string | null): string {
  if (!iso) return 'Never synced yet';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Unknown';
  const diffMins = Math.round((Date.now() - dt.getTime()) / 60_000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHrs = Math.round(diffMins / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  return dt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function AnkiAiStudio({
  availableDecks,
  defaultDeck,
  syncState,
  bridgeOnline = false,
  semesterIndexSummary,
  onTriggerSync,
  onInboxChanged,
}: AnkiAiStudioProps) {
  const [syncingNow, setSyncingNow] = useState(false);
  const [proposals, setProposals] = useState<AnkiProposal[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(true);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [selectedProposalCards, setSelectedProposalCards] = useState<Record<string, Set<number>>>({});
  const [auditEditSelections, setAuditEditSelections] = useState<Record<string, Set<number>>>({});
  const [auditNewSelections, setAuditNewSelections] = useState<Record<string, Set<number>>>({});
  const [auditOutdatedDecisions, setAuditOutdatedDecisions] = useState<
    Record<string, Record<number, OutdatedDecision>>
  >({});
  const [inboxMsg, setInboxMsg] = useState<string | null>(null);

  // In-House Schulich Deck Slide Auditor state
  const [sessions, setSessions] = useState<SchoolSession[]>([]);
  const [auditSessionId, setAuditSessionId] = useState('');
  // Blank = search ALL indexed Winter 2027 (PoM1*) decks while automatically excluding archived Fall FoM decks
  const [auditDeck, setAuditDeck] = useState('');
  const [auditRawSlides, setAuditRawSlides] = useState('');
  const [auditCap, setAuditCap] = useState(65);
  const [runningAudit, setRunningAudit] = useState(false);
  const [auditFeedback, setAuditFeedback] = useState<string | null>(null);

  // Direct Quick Matcher & Gap Card Generator state
  const [sourceTitle, setSourceTitle] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [targetDeck, setTargetDeck] = useState(defaultDeck || 'PoM1');
  const [modelName, setModelName] = useState<'Cloze' | 'Basic'>('Cloze');
  const [runningMatch, setRunningMatch] = useState(false);
  const [matchedSuspended, setMatchedSuspended] = useState<StagedCardMatchRef[]>([]);
  const [selectedMatchIds, setSelectedMatchIds] = useState<Set<number>>(new Set());
  const [generatedCards, setGeneratedCards] = useState<StagedNewCardDraft[]>([]);
  const [studioMsg, setStudioMsg] = useState<string | null>(null);
  const [applyingStudio, setApplyingStudio] = useState(false);

  const loadProposals = useCallback(async () => {
    setLoadingInbox(true);
    try {
      const res = await fetch('/api/anki/proposals?status=pending');
      const data = await res.json();
      if (data.success && Array.isArray(data.proposals)) {
        const list = data.proposals as AnkiProposal[];
        setProposals(list);
        const initSelections: Record<string, Set<number>> = {};
        const initEdits: Record<string, Set<number>> = {};
        const initNew: Record<string, Set<number>> = {};
        const initOutdated: Record<string, Record<number, OutdatedDecision>> = {};

        for (const p of list) {
          const ids = p.payload?.cardIds || (p.payload?.matches || []).map((m) => m.cardId);
          initSelections[p.id] = new Set(ids);
          initEdits[p.id] = new Set((p.payload?.edits || []).map((e) => Number(e.noteId)));
          initNew[p.id] = new Set((p.payload?.cards || []).map((_, idx) => idx));
          const odMap: Record<number, OutdatedDecision> = {};
          for (const od of p.payload?.outdated || []) {
            odMap[od.cardId] = od.defaultAction === 'delete' ? 'delete' : 'suspend';
          }
          initOutdated[p.id] = odMap;
        }
        setSelectedProposalCards(initSelections);
        setAuditEditSelections(initEdits);
        setAuditNewSelections(initNew);
        setAuditOutdatedDecisions(initOutdated);
      }
    } finally {
      setLoadingInbox(false);
    }
  }, []);

  useEffect(() => {
    void loadProposals();
    fetch('/api/school/sessions?semester=winter-2027')
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.sessions)) setSessions(d.sessions);
      })
      .catch(() => {});
  }, [loadProposals]);

  useEffect(() => {
    if (defaultDeck && targetDeck === 'Schulich') {
      setTargetDeck(defaultDeck);
    }
  }, [defaultDeck, targetDeck]);

  const handleManualSync = async () => {
    if (!onTriggerSync || syncingNow) return;
    setSyncingNow(true);
    try {
      await onTriggerSync();
    } finally {
      setSyncingNow(false);
    }
  };

  const handleRunDeckAudit = async () => {
    if (!auditSessionId && !auditRawSlides.trim()) {
      setAuditFeedback('Pick a synced Schulich session or paste this year’s slides first.');
      return;
    }
    setRunningAudit(true);
    setAuditFeedback(null);
    try {
      const sessObj = sessions.find((s) => s.id === auditSessionId);
      const res = await fetch('/api/anki/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: auditSessionId || null,
          session_title: sessObj?.title || auditDeck,
          deckPrefix: auditDeck.trim(),
          raw_slides_text: auditRawSlides.trim() || undefined,
          activeCap: auditCap,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setAuditFeedback(`⚠️ ${data.error || 'Audit failed.'}`);
        return;
      }
      setAuditFeedback(
        `✅ Read ${data.counts?.auditedNotes || 0} closest notes out of ${(
          data.counts?.totalIndexedCards ||
          data.auditCoverage?.totalIndexedCards ||
          0
        ).toLocaleString()} indexed Winter 2027 cards (${data.modelUsed}): staged ${data.counts?.edits || 0} in-place edit(s), ${data.counts?.unsuspend || 0} unsuspend(s), ${data.counts?.outdated || 0} irrelevant/outdated (Suspend/Delete Inbox), and ${data.counts?.newCards || 0} duplicate-checked gap card(s) above!`
      );
      setAuditRawSlides('');
      await loadProposals();
      onInboxChanged();
    } finally {
      setRunningAudit(false);
    }
  };

  const handleProposalDecision = async (proposal: AnkiProposal, decision: 'approve' | 'reject') => {
    setBusyProposalId(proposal.id);
    setInboxMsg(null);
    try {
      const body: Record<string, unknown> = { id: proposal.id, decision };
      if (decision === 'approve') {
        if (proposal.proposal_type === 'unsuspend_cards' || proposal.proposal_type === 'suspend_cards') {
          body.selectedCardIds = Array.from(selectedProposalCards[proposal.id] || []);
        } else if (proposal.proposal_type === 'deck_audit') {
          body.approvedEditNoteIds = Array.from(auditEditSelections[proposal.id] || []);
          body.unsuspendCardIds = Array.from(selectedProposalCards[proposal.id] || []);
          body.approvedNewCardIndices = Array.from(auditNewSelections[proposal.id] || []);
          const odMap = auditOutdatedDecisions[proposal.id] || {};
          const suspendCardIds: number[] = [];
          const deleteNoteIds: number[] = [];
          for (const od of proposal.payload?.outdated || []) {
            const act = odMap[od.cardId] || 'suspend';
            if (act === 'suspend') suspendCardIds.push(od.cardId);
            else if (act === 'delete') deleteNoteIds.push(od.noteId);
          }
          body.suspendCardIds = suspendCardIds;
          body.deleteNoteIds = deleteNoteIds;
        }
      }

      const res = await fetch('/api/anki/proposals', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.success) {
        setInboxMsg(
          decision === 'approve'
            ? data.message || 'Approved and queued for AnkiConnect v2 sync (with local backup snapshot)!'
            : `Dismissed proposal "${proposal.title}".`
        );
        await loadProposals();
        onInboxChanged();
      }
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleRunMatcher = async (mode: 'match_suspended' | 'both') => {
    if (!sourceTitle.trim() && !sourceText.trim()) return;
    setRunningMatch(true);
    setStudioMsg(null);
    try {
      const res = await fetch('/api/anki/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          sourceTitle: sourceTitle.trim(),
          sourceText: sourceText.trim(),
          targetDeck: targetDeck.trim() || defaultDeck || 'PoM1',
          modelName,
          maxMatches: 25,
          maxCards: 8,
        }),
      });
      const data = await res.json();
      if (data.success) {
        const matches = (data.matches || []) as StagedCardMatchRef[];
        setMatchedSuspended(matches);
        setSelectedMatchIds(new Set(matches.filter((m) => (m.matchScore || 0) >= 40).map((m) => m.cardId)));
        setGeneratedCards((data.draftCards || []) as StagedNewCardDraft[]);
        setStudioMsg(
          `Read ${(data.totalIndexedCards || 0).toLocaleString()} indexed Winter 2027 Anki cards: found ${matches.length} matching suspended card(s)${
            mode === 'both' ? ` and drafted ${(data.draftCards || []).length} duplicate-checked gap card(s)` : ''
          }.`
        );
      }
    } finally {
      setRunningMatch(false);
    }
  };

  const handleUnsuspendStudioMatches = async () => {
    const ids = Array.from(selectedMatchIds);
    if (ids.length === 0) return;
    setApplyingStudio(true);
    try {
      const res = await fetch('/api/anki/cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unsuspend', cardIds: ids, source: 'kevin_os_ui' }),
      });
      const data = await res.json();
      if (data.success) {
        setStudioMsg(`Unsuspended ${ids.length} matching card(s) and queued AnkiWeb sync!`);
        setMatchedSuspended((prev) => prev.filter((m) => !selectedMatchIds.has(m.cardId)));
        setSelectedMatchIds(new Set());
        onInboxChanged();
      }
    } finally {
      setApplyingStudio(false);
    }
  };

  const handleAddGeneratedCards = async (cardsToAdd: StagedNewCardDraft[]) => {
    if (cardsToAdd.length === 0) return;
    setApplyingStudio(true);
    try {
      for (const c of cardsToAdd) {
        await fetch('/api/anki/cards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'add_note',
            deckName: c.deckName || targetDeck || defaultDeck || 'PoM1',
            modelName: c.modelName || modelName,
            front: c.front,
            back: c.back,
            extra: c.extra,
            tags: c.tags || ['new'],
            source: 'kevin_os_ui',
          }),
        });
      }
      setStudioMsg(`Queued ${cardsToAdd.length} new card(s) to sync into Anki Desktop & AnkiWeb!`);
      setGeneratedCards((prev) => prev.filter((g) => !cardsToAdd.includes(g)));
      onInboxChanged();
    } finally {
      setApplyingStudio(false);
    }
  };

  const activeRootDecks = (semesterIndexSummary?.rootDecks || []).filter((d) => !d.archived);
  const archivedRootDecks = (semesterIndexSummary?.rootDecks || []).filter((d) => d.archived);
  const hasCurrentSemesterCards = (semesterIndexSummary?.currentSemesterTotal || 0) > 0;

  return (
    <div className="space-y-6">
      {/* SECTION 0: Live Indexed Winter 2027 Anki Coverage Proof (Verifies Exactly What Kevin-OS Reads!) */}
      <div
        className={`rounded-2xl border p-4 sm:p-5 space-y-3 ${
          hasCurrentSemesterCards
            ? 'border-emerald-500/35 bg-gradient-to-br from-[#0E1B19] via-[#10131C] to-[#0E1320]'
            : 'border-amber-500/40 bg-gradient-to-br from-[#1C160E] via-[#141218] to-[#121218]'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div
              className={`h-9 w-9 rounded-xl border flex items-center justify-center shrink-0 ${
                hasCurrentSemesterCards
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
              }`}
            >
              <Database className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Live Anki Decks Read by Kevin-OS AI
                </h3>
                <span
                  className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    bridgeOnline
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-zinc-900 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {bridgeOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                  {bridgeOnline ? 'AnkiConnect Live' : 'Anki Desktop Offline'}
                </span>
                <span className="text-[10px] font-mono text-zinc-400">
                  Last full card sync: {formatSyncTimestamp(syncState?.last_full_sync_at)}
                </span>
              </div>
              <p className="text-xs text-zinc-300 mt-1">
                {hasCurrentSemesterCards ? (
                  <>
                    <span className="text-emerald-300 font-semibold">
                      {(semesterIndexSummary?.currentSemesterTotal || 0).toLocaleString()} Winter 2027 cards indexed
                    </span>{' '}
                    ({(semesterIndexSummary?.currentSemesterActive || 0).toLocaleString()} active ·{' '}
                    {(semesterIndexSummary?.currentSemesterSuspended || 0).toLocaleString()} suspended)
                    {(semesterIndexSummary?.archivedTotal || 0) > 0 && (
                      <span className="text-zinc-400">
                        {' '}
                        · {(semesterIndexSummary?.archivedTotal || 0).toLocaleString()} archived Fall 2026 (FoM) cards automatically ignored
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-amber-200">
                    No Winter 2027 (PoM1) cards indexed yet — open Anki Desktop with Kevin-OS Desktop running to auto-sync in ~25s before generating AI cards.
                  </span>
                )}
              </p>
            </div>
          </div>

          {onTriggerSync && (
            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncingNow}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin text-emerald-400' : 'text-emerald-400'}`} />
              <span>{syncingNow ? 'Syncing...' : 'Sync Anki Now'}</span>
            </button>
          )}
        </div>

        {activeRootDecks.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {activeRootDecks.map((d) => (
              <div
                key={d.rootDeck}
                className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-emerald-950/35 border border-emerald-500/30 text-[11px]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="font-mono font-semibold text-white">{d.rootDeck}</span>
                <span className="text-emerald-200 font-mono">
                  {d.totalCards.toLocaleString()} cards
                </span>
                <span className="text-zinc-400">
                  ({d.activeCards.toLocaleString()} active · {d.suspendedCards.toLocaleString()} susp
                  {d.subdeckCount > 1 ? ` · ${d.subdeckCount} subdecks` : ''})
                </span>
              </div>
            ))}
            {archivedRootDecks.map((d) => (
              <div
                key={d.rootDeck}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-zinc-900/80 border border-zinc-800 text-[11px] text-zinc-500"
                title="Excluded automatically from Winter 2027 AI card generation, audits, and quizzing"
              >
                <PauseCircle className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                <span className="font-mono line-through">{d.rootDeck}</span>
                <span>({d.totalCards.toLocaleString()} archived · ignored)</span>
              </div>
            ))}
          </div>
        )}

        <p className="text-[11px] text-zinc-400 leading-relaxed">
          Every Slide Audit &amp; Gap Card run reads these indexed Winter 2027 cards (active + suspended), blocks duplicates across all{' '}
          {(semesterIndexSummary?.currentSemesterTotal || 0).toLocaleString()} cards, unlocks matching suspended cards instead of recreating them, and routes irrelevant/not-this-year cards to the Deletion &amp; Suspend Inbox below.
        </p>
      </div>

      {/* SECTION 1: 1-Click Approval Inbox (With Side-by-Side Slide Audit Diffs + Suspend/Delete Toggles) */}
      <div className="rounded-2xl border border-indigo-500/35 bg-gradient-to-br from-[#141425] via-[#121218] to-[#0E131D] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-indigo-500/20 border border-indigo-500/35 flex items-center justify-center">
              <Inbox className="h-4.5 w-4.5 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                1-Click Approval Inbox
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/35">
                  {proposals.length} pending
                </span>
              </h3>
              <p className="text-xs text-zinc-400">
                Review in-house Schulich deck audits, cropped slide JPEG attachments, edits, and outdated cards (choose Tag &amp; Suspend or Permanent Delete) before AnkiConnect touches your collection.
              </p>
            </div>
          </div>

          <button
            onClick={loadProposals}
            className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 cursor-pointer"
            title="Refresh Approval Inbox"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingInbox ? 'animate-spin text-cyan-400' : ''}`} />
          </button>
        </div>

        {inboxMsg && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-center justify-between">
            <span>✅ {inboxMsg}</span>
            <button onClick={() => setInboxMsg(null)} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {loadingInbox ? (
          <div className="py-10 text-center text-xs text-zinc-400">Loading staged proposals...</div>
        ) : proposals.length === 0 ? (
          <div className="py-10 text-center rounded-xl border border-dashed border-zinc-800 bg-[#0D0E15]/60 space-y-1.5">
            <CheckCircle2 className="h-7 w-7 text-emerald-400/70 mx-auto" />
            <div className="text-xs font-medium text-zinc-300">Approval Inbox is clear</div>
            <p className="text-[11px] text-zinc-500 max-w-lg mx-auto">
              Run an In-House Schulich Deck Slide Audit below, turn Q-Bank misses into cards, or propose changes from Antigravity/Gemini MCP — everything lands here safely first.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {proposals.map((prop) => {
              const isBusy = busyProposalId === prop.id;
              const selSet = selectedProposalCards[prop.id] || new Set<number>();
              const editSet = auditEditSelections[prop.id] || new Set<number>();
              const newSet = auditNewSelections[prop.id] || new Set<number>();
              const odMap = auditOutdatedDecisions[prop.id] || {};

              return (
                <div
                  key={prop.id}
                  className="p-4 rounded-xl bg-[#0F1019] border border-indigo-500/30 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                          {prop.proposal_type.replace('_', ' ')}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-400">{prop.source_label}</span>
                        {prop.deck_name && (
                          <span className="text-[11px] font-mono text-indigo-300">→ {prop.deck_name}</span>
                        )}
                      </div>
                      <h4 className="text-sm font-semibold text-white">{prop.title}</h4>
                      {prop.reasoning && <p className="text-xs text-zinc-400 leading-relaxed">{prop.reasoning}</p>}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => handleProposalDecision(prop, 'approve')}
                        disabled={isBusy}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-emerald-950 text-xs font-semibold transition cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{isBusy ? 'Syncing...' : 'Approve Selected & Sync'}</span>
                      </button>
                      <button
                        onClick={() => handleProposalDecision(prop, 'reject')}
                        disabled={isBusy}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-rose-500/15 text-zinc-400 hover:text-rose-300 border border-zinc-800 text-xs transition cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  </div>

                  {/* DECK AUDIT DIFF VIEW */}
                  {prop.proposal_type === 'deck_audit' && (
                    <div className="space-y-4">
                      {/* Verified Anki Coverage Proof Strip */}
                      {prop.payload?.auditCoverage && (
                        <div className="p-3 rounded-xl bg-emerald-950/25 border border-emerald-500/30 space-y-1.5 text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-emerald-300 flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                              Verified Anki Context Read: {prop.payload.auditCoverage.cardsSentToAi} closest notes checked out of{' '}
                              {prop.payload.auditCoverage.totalIndexedCards.toLocaleString()} indexed cards
                            </span>
                            <span className="font-mono text-[10px] text-emerald-200/80">
                              Duplicate-checked vs. all {prop.payload.auditCoverage.duplicateCheckedPool.toLocaleString()} cards
                              {prop.payload.auditCoverage.archivedCardsExcluded > 0
                                ? ` · ${prop.payload.auditCoverage.archivedCardsExcluded.toLocaleString()} Fall FoM excluded`
                                : ''}
                            </span>
                          </div>
                          {prop.payload.auditCoverage.decksRead.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-300">
                              <span className="text-zinc-500">Decks scanned:</span>
                              {prop.payload.auditCoverage.decksRead.map((dr) => (
                                <span
                                  key={dr.deck}
                                  className="font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-200"
                                >
                                  {dr.deck} ({dr.count})
                                </span>
                              ))}
                            </div>
                          )}
                          {prop.payload.auditCoverage.recurringTopics &&
                            prop.payload.auditCoverage.recurringTopics.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-300">
                                <span className="text-zinc-500">Recurring themes prioritized:</span>
                                {prop.payload.auditCoverage.recurringTopics.slice(0, 8).map((topic) => (
                                  <span
                                    key={topic}
                                    className="px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-200"
                                  >
                                    {topic}
                                  </span>
                                ))}
                              </div>
                            )}
                        </div>
                      )}

                      {/* 0. Matching Suspended In-House Cards to Unsuspend */}
                      {(prop.payload?.matches || []).length > 0 && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">
                            Matching Suspended In-House Cards to Unsuspend ({selSet.size}/{(prop.payload.matches || []).length})
                          </div>
                          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                            {(prop.payload.matches || []).map((m) => {
                              const checked = selSet.has(m.cardId);
                              return (
                                <label
                                  key={m.cardId}
                                  className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#131526] border border-indigo-500/25 text-xs cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedProposalCards((prev) => {
                                        const next = new Set(prev[prop.id] || []);
                                        if (next.has(m.cardId)) next.delete(m.cardId);
                                        else next.add(m.cardId);
                                        return { ...prev, [prop.id]: next };
                                      })
                                    }
                                    className="mt-0.5 accent-indigo-400"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-white leading-snug">{m.frontSnippet}</div>
                                    <div className="text-[10px] text-zinc-400 mt-0.5 flex flex-wrap gap-2">
                                      <span className="font-mono text-indigo-300">{m.deckName}</span>
                                      {m.matchedTerms?.[0] && <span>• {m.matchedTerms[0]}</span>}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 1. Card Edits + Slide Image Attachment */}
                      {(prop.payload?.edits || []).length > 0 && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                            Proposed In-Place Edits &amp; Slide Attachments ({editSet.size}/{(prop.payload.edits || []).length})
                          </div>
                          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                            {(prop.payload.edits || []).map((ed) => {
                              const checked = editSet.has(ed.noteId);
                              return (
                                <div
                                  key={ed.noteId}
                                  className={`p-3 rounded-xl border text-xs space-y-2 ${
                                    checked ? 'bg-[#121626] border-cyan-500/35' : 'bg-[#0C0D14] border-zinc-800 opacity-60'
                                  }`}
                                >
                                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                                    <span className="flex items-center gap-2 font-medium text-cyan-200">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setAuditEditSelections((prev) => {
                                            const s = new Set(prev[prop.id] || []);
                                            if (s.has(ed.noteId)) s.delete(ed.noteId);
                                            else s.add(ed.noteId);
                                            return { ...prev, [prop.id]: s };
                                          })
                                        }
                                        className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                                      />
                                      <span>{ed.reason}</span>
                                    </span>
                                    <span className="font-mono text-[10px] text-zinc-500">
                                      #{ed.addTags || 'edited'} {ed.slideNumber ? `· Slide ${ed.slideNumber}` : ''}
                                    </span>
                                  </label>

                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                    <div className="p-2 rounded-lg bg-rose-950/20 border border-rose-500/20">
                                      <div className="text-[10px] font-bold text-rose-300 mb-0.5">BEFORE</div>
                                      <div className="text-zinc-300">{ed.beforeFront}</div>
                                    </div>
                                    <div className="p-2 rounded-lg bg-emerald-950/20 border border-emerald-500/25 space-y-1">
                                      <div className="text-[10px] font-bold text-emerald-300">AFTER (Preserves FSRS)</div>
                                      <div className="text-white">{ed.afterFront}</div>
                                      {ed.afterExtra && (
                                        <div className="text-[11px] text-zinc-400 border-t border-zinc-800 pt-1">
                                          Extra: {ed.afterExtra.replace(/<[^>]+>/g, ' ')}
                                        </div>
                                      )}
                                      {ed.slideImageUrl && (
                                        <div className="flex items-center gap-1.5 text-[10px] text-cyan-300 pt-0.5">
                                          <ImageIcon className="h-3 w-3" />
                                          <span>Will upload cropped slide JPEG via AnkiConnect ({ed.slideLabel})</span>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 2. Irrelevant / Outdated / Not-Tested Deletion & Suspend Inbox */}
                      {(prop.payload?.outdated || []).length > 0 && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                              Irrelevant / Outdated Deletion &amp; Suspend Inbox ({(prop.payload.outdated || []).length}) — Local Backup Saved Before Delete
                            </span>
                            <div className="flex items-center gap-1.5 text-[10px]">
                              <button
                                type="button"
                                onClick={() => {
                                  const next: Record<number, OutdatedDecision> = {};
                                  for (const o of prop.payload.outdated || []) next[o.cardId] = 'suspend';
                                  setAuditOutdatedDecisions((p) => ({ ...p, [prop.id]: next }));
                                }}
                                className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 cursor-pointer"
                              >
                                All Suspend
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const next: Record<number, OutdatedDecision> = {};
                                  for (const o of prop.payload.outdated || []) next[o.cardId] = 'delete';
                                  setAuditOutdatedDecisions((p) => ({ ...p, [prop.id]: next }));
                                }}
                                className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 cursor-pointer"
                              >
                                All Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const next: Record<number, OutdatedDecision> = {};
                                  for (const o of prop.payload.outdated || []) next[o.cardId] = 'keep';
                                  setAuditOutdatedDecisions((p) => ({ ...p, [prop.id]: next }));
                                }}
                                className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700 cursor-pointer"
                              >
                                All Keep
                              </button>
                            </div>
                          </div>
                          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                            {(prop.payload.outdated || []).map((od) => {
                              const decision = odMap[od.cardId] || 'suspend';
                              return (
                                <div
                                  key={od.cardId}
                                  className="p-2.5 rounded-xl bg-[#14141F] border border-zinc-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="text-white line-clamp-2">{od.frontSnippet}</div>
                                    <div className="text-[10px] text-zinc-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                      <span className="font-mono text-amber-300">#{od.suggestedTag}</span>
                                      <span className="font-mono text-indigo-300">{od.deckName}</span>
                                      <span
                                        className={`px-1.5 py-0.2 rounded font-mono ${
                                          od.currentlySuspended
                                            ? 'bg-zinc-800 text-zinc-400'
                                            : 'bg-emerald-500/15 text-emerald-300'
                                        }`}
                                      >
                                        {od.currentlySuspended ? 'Already Suspended' : 'Active'}
                                      </span>
                                      <span>· {od.reason}</span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setAuditOutdatedDecisions((p) => ({
                                          ...p,
                                          [prop.id]: { ...(p[prop.id] || {}), [od.cardId]: 'suspend' },
                                        }))
                                      }
                                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border cursor-pointer ${
                                        decision === 'suspend'
                                          ? 'bg-amber-500/25 text-amber-200 border-amber-500/50'
                                          : 'bg-zinc-900 text-zinc-500 border-zinc-800'
                                      }`}
                                    >
                                      <PauseCircle className="h-3 w-3" /> Suspend
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setAuditOutdatedDecisions((p) => ({
                                          ...p,
                                          [prop.id]: { ...(p[prop.id] || {}), [od.cardId]: 'delete' },
                                        }))
                                      }
                                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border cursor-pointer ${
                                        decision === 'delete'
                                          ? 'bg-rose-500/25 text-rose-200 border-rose-500/50'
                                          : 'bg-zinc-900 text-zinc-500 border-zinc-800'
                                      }`}
                                    >
                                      <Trash2 className="h-3 w-3" /> Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setAuditOutdatedDecisions((p) => ({
                                          ...p,
                                          [prop.id]: { ...(p[prop.id] || {}), [od.cardId]: 'keep' },
                                        }))
                                      }
                                      className={`px-2 py-1 rounded-lg text-[10px] border cursor-pointer ${
                                        decision === 'keep'
                                          ? 'bg-zinc-700 text-white border-zinc-600'
                                          : 'bg-zinc-900 text-zinc-500 border-zinc-800'
                                      }`}
                                    >
                                      Keep
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 3. Missing High-Yield Gap Cards */}
                      {(prop.payload?.cards || []).length > 0 && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                            New Missing Gap Cards ({newSet.size}/{(prop.payload.cards || []).length})
                          </div>
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                            {(prop.payload.cards || []).map((c, idx) => {
                              const checked = newSet.has(idx);
                              return (
                                <label
                                  key={idx}
                                  className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#141622] border border-zinc-800 text-xs cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setAuditNewSelections((prev) => {
                                        const s = new Set(prev[prop.id] || []);
                                        if (s.has(idx)) s.delete(idx);
                                        else s.add(idx);
                                        return { ...prev, [prop.id]: s };
                                      })
                                    }
                                    className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                                  />
                                  <div className="flex-1 min-w-0 space-y-0.5">
                                    <div className="text-white">{c.front}</div>
                                    {c.extra && (
                                      <div className="text-[11px] text-zinc-400">
                                        {c.extra.replace(/<[^>]+>/g, ' ')}
                                      </div>
                                    )}
                                    {c.slideImageUrl && (
                                      <div className="text-[10px] text-cyan-300 flex items-center gap-1">
                                        <ImageIcon className="h-3 w-3" /> Attaches {c.slideLabel}
                                      </div>
                                    )}
                                    {c.duplicateWarning ? (
                                      <div className="text-amber-300 text-[10px] flex items-center gap-1">
                                        <AlertTriangle className="h-3 w-3 shrink-0" />
                                        <span>{c.duplicateWarning}</span>
                                      </div>
                                    ) : (
                                      <div className="text-emerald-400/80 text-[10px]">
                                        ✓ Duplicate-checked against all indexed Winter 2027 cards · Target: {c.deckName}
                                      </div>
                                    )}
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Legacy new_cards preview */}
                  {prop.proposal_type === 'new_cards' && Array.isArray(prop.payload?.cards) && (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {prop.payload.cards.map((c, idx) => (
                        <div key={idx} className="p-3 rounded-lg bg-[#141622] border border-zinc-800 text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                            <span className="font-mono text-cyan-300">
                              {c.modelName} · {c.deckName}
                            </span>
                            {c.tags && c.tags.length > 0 && (
                              <span className="font-mono text-zinc-500">
                                {c.tags.map((t) => `#${t}`).join(' ')}
                              </span>
                            )}
                          </div>
                          <div className="text-white">{c.front}</div>
                          {c.back && <div className="text-cyan-200">Back: {c.back}</div>}
                          {c.extra && <div className="text-zinc-400">Extra: {c.extra}</div>}
                          {c.duplicateWarning && (
                            <div className="text-amber-300 flex items-center gap-1 text-[11px] pt-0.5">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{c.duplicateWarning}</span>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Legacy unsuspend/suspend preview */}
                  {(prop.proposal_type === 'unsuspend_cards' || prop.proposal_type === 'suspend_cards') &&
                    Array.isArray(prop.payload?.matches) && (
                      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                        {prop.payload.matches.map((m) => (
                          <label
                            key={m.cardId}
                            className="flex items-start gap-2.5 p-2.5 rounded-lg bg-[#141622] border border-zinc-800 text-xs cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={selSet.has(m.cardId)}
                              onChange={() => {
                                setSelectedProposalCards((prev) => {
                                  const nextSet = new Set(prev[prop.id] || []);
                                  if (nextSet.has(m.cardId)) nextSet.delete(m.cardId);
                                  else nextSet.add(m.cardId);
                                  return { ...prev, [prop.id]: nextSet };
                                });
                              }}
                              className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="text-white leading-snug">{m.frontSnippet}</div>
                              <div className="text-[10px] text-zinc-500 mt-0.5 font-mono">{m.deckName}</div>
                            </div>
                          </label>
                        ))}
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION 2: In-House Schulich Deck Slide Auditor (NEW!) */}
      <div className="rounded-2xl border border-purple-500/35 bg-gradient-to-br from-[#161224] via-[#121218] to-[#0E1520] p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-purple-500/20 border border-purple-500/35 flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5 text-purple-300" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">
              In-House Schulich Deck Slide Auditor (CLim · Daniel Li · Cadaver Lab)
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Compares your existing upperclassman/in-house Anki deck against THIS year&apos;s slides &amp; Panopto exam signals — fixing typos/outdated facts, attaching cropped slide JPEGs via AnkiConnect, flagging outdated cards for Suspend or Delete, and filling missing objectives into your Approval Inbox above.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="text-zinc-400 block mb-1">This Year&apos;s Schulich Session</label>
            <select
              value={auditSessionId}
              onChange={(e) => setAuditSessionId(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
            >
              <option value="">— Select synced session (or paste slides below) —</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-zinc-400 block mb-1">In-House Anki Deck Filter (optional)</label>
            <input
              list="audit-decks-list"
              value={auditDeck}
              onChange={(e) => setAuditDeck(e.target.value)}
              placeholder="Blank = ALL Winter 2027 PoM1* decks (or e.g. PoM1::Block 1::Week 1)"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
            />
            <datalist id="audit-decks-list">
              {availableDecks.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="text-zinc-400 block mb-1">Active Card Cap / Lecture</label>
            <input
              type="number"
              min={20}
              max={150}
              value={auditCap}
              onChange={(e) => setAuditCap(parseInt(e.target.value, 10) || 65)}
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white font-mono"
            />
          </div>
        </div>

        <div className="text-xs">
          <label className="text-zinc-400 block mb-1">Optional Pasted Slides (if not yet ingested via OneDrive/Elentra)</label>
          <textarea
            rows={3}
            value={auditRawSlides}
            onChange={(e) => setAuditRawSlides(e.target.value)}
            placeholder="Optional: paste slide text here if auditing a lecture not yet uploaded..."
            className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2 text-white"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500">
            Zero blind edits: every change lands in the Approval Inbox above, and Desktop auto-saves a JSON rollback backup before writing.
          </span>
          <button
            onClick={handleRunDeckAudit}
            disabled={runningAudit}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-purple-500 to-cyan-500 hover:from-purple-400 hover:to-cyan-400 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
          >
            {runningAudit ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>{runningAudit ? 'Auditing Deck vs. Slides...' : 'Audit Deck → Approval Inbox'}</span>
          </button>
        </div>

        {auditFeedback && (
          <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/30 text-xs text-purple-100">
            {auditFeedback}
          </div>
        )}
      </div>

      {/* SECTION 3: Quick Suspended-Card Matcher & Gap-Card Studio */}
      <div className="rounded-2xl border border-zinc-800/90 bg-[#121218] p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Bot className="h-5 w-5 text-cyan-400" />
          <div>
            <h3 className="text-sm font-semibold text-white">Quick Suspended-Card Matcher &amp; Gap-Card Studio</h3>
            <p className="text-xs text-zinc-400">
              Paste a lecture outline to match suspended cards in your Schulich deck AND draft missing Cloze/Basic cards.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="text-zinc-400 block mb-1">Lecture / Source Title</label>
            <input
              type="text"
              value={sourceTitle}
              onChange={(e) => setSourceTitle(e.target.value)}
              placeholder="e.g. Infection Foundations: Antibiotics"
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="text-zinc-400 block mb-1">Target Deck for New Cards</label>
            <input
              list="studio-decks-list"
              value={targetDeck}
              onChange={(e) => setTargetDeck(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
            />
            <datalist id="studio-decks-list">
              {availableDecks.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="text-zinc-400 block mb-1">New Card Style</label>
            <select
              value={modelName}
              onChange={(e) => setModelName(e.target.value as 'Cloze' | 'Basic')}
              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white"
            >
              <option value="Cloze">Cloze (&#123;&#123;c1::...&#125;&#125;)</option>
              <option value="Basic">Basic (Front / Back)</option>
            </select>
          </div>
        </div>

        <div className="text-xs">
          <textarea
            rows={4}
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            placeholder="Paste high-yield takeaways or lecture outline..."
            className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-cyan-500"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => handleRunMatcher('match_suspended')}
            disabled={runningMatch || (!sourceTitle.trim() && !sourceText.trim())}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-500/35 text-xs font-semibold disabled:opacity-50 transition cursor-pointer"
          >
            {runningMatch ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <PlayCircle className="h-3.5 w-3.5" />}
            <span>Find Matching Suspended Cards</span>
          </button>

          <button
            onClick={() => handleRunMatcher('both')}
            disabled={runningMatch || (!sourceTitle.trim() && !sourceText.trim())}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-xs font-semibold disabled:opacity-50 transition cursor-pointer"
          >
            {runningMatch ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>Match Suspended + Draft Missing Cards</span>
          </button>
        </div>

        {studioMsg && (
          <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/25 text-cyan-200 text-xs">
            ✨ {studioMsg}
          </div>
        )}

        {matchedSuspended.length > 0 && (
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-300">
                Matching Suspended Cards ({matchedSuspended.length})
              </span>
              <button
                onClick={handleUnsuspendStudioMatches}
                disabled={applyingStudio || selectedMatchIds.size === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 text-emerald-950 text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                Unsuspend Selected ({selectedMatchIds.size})
              </button>
            </div>
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {matchedSuspended.map((m) => (
                <label
                  key={m.cardId}
                  className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#0F1017] border border-zinc-800 text-xs cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedMatchIds.has(m.cardId)}
                    onChange={() =>
                      setSelectedMatchIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(m.cardId)) next.delete(m.cardId);
                        else next.add(m.cardId);
                        return next;
                      })
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-cyan-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-white">{m.frontSnippet}</div>
                    <div className="text-[10px] text-zinc-500 font-mono">{m.deckName}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {generatedCards.length > 0 && (
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-cyan-300">Drafted Missing Cards ({generatedCards.length})</span>
              <button
                onClick={() => handleAddGeneratedCards(generatedCards)}
                disabled={applyingStudio}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500 text-cyan-950 text-xs font-semibold cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add All ({generatedCards.length})
              </button>
            </div>
            <div className="space-y-2">
              {generatedCards.map((c, idx) => (
                <div key={idx} className="p-3 rounded-xl bg-[#0F1017] border border-cyan-500/25 text-xs space-y-1">
                  <div className="text-white">{c.front}</div>
                  {c.extra && <div className="text-zinc-400">Extra: {c.extra}</div>}
                  {c.duplicateWarning ? (
                    <div className="text-amber-300 flex items-center gap-1 text-[10px]">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>{c.duplicateWarning}</span>
                    </div>
                  ) : (
                    <div className="text-emerald-400/80 text-[10px]">
                      ✓ Duplicate-checked against indexed Winter 2027 cards · Target: {c.deckName}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
