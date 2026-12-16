import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  parseGeminiJson,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  addPortfolioEntry,
  completeTask,
  deleteTask,
  draftEmail,
  getAnkiOverview,
  getEmailInbox,
  getHabitsData,
  getHealthSummary,
  getJournalData,
  getMealsAndGroceries,
  getPortfolioEntries,
  getScheduleAndTasks,
  getSchoolModules,
  getWeakSpotsAndErrata,
  getWorkoutsData,
  getWorkoutTemplatesAndProgression,
  logHabit,
  rescheduleTask,
  saveJournalEntry,
  scheduleItem,
  scheduleWeekModules,
  syncSemesterGdocToVault,
  toggleGroceryItem,
} from '@/lib/kevin-os-tools';
import { loadStudyTimerData } from '@/lib/study-timer-store';
import { addDaysToDateStr, getTodayDateStr } from '@/lib/date-utils';
import { CalendarName } from '@/types/task';
import { KnowledgeSearchHit } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export type AssistantMode = 'os' | 'vault';

interface ExecutedActionRecord {
  tool: string;
  summary: string;
  ok: boolean;
  detail?: string;
}

interface UnifiedCitation {
  id: string;
  title: string;
  subtitle: string;
  sourceType: string;
  slideNumber?: number | null;
  imageUrl?: string;
  panoptoUrl?: string;
  sessionId?: string | null;
}

const STOP_WORDS = new Set([
  'what', 'when', 'where', 'which', 'who', 'why', 'how', 'does', 'did', 'are', 'was', 'were',
  'the', 'and', 'for', 'with', 'from', 'about', 'into', 'onto', 'that', 'this', 'these', 'those',
  'your', 'mine', 'my', 'our', 'can', 'could', 'would', 'should', 'tell', 'explain', 'summarize',
  'summary', 'give', 'list', 'compare', 'difference', 'between', 'notes', 'slides', 'lecture',
  'module', 'master', 'google', 'doc', 'vault', 'school', 'say', 'says', 'mention', 'mentioned',
  'have', 'has', 'had', 'been', 'being', 'will', 'just', 'like', 'some', 'any', 'all', 'only',
]);

function extractSearchTerms(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return Array.from(new Set(cleaned)).slice(0, 8);
}

function scoreTextMatch(text: string, title: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  const hayText = text.toLowerCase();
  const hayTitle = title.toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (hayTitle.includes(t)) score += 3;
    if (hayText.includes(t)) score += 1;
  }
  return score;
}

function extractRelevantExcerpt(text: string, terms: string[], maxLen = 1600): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const lower = trimmed.toLowerCase();
  let bestIdx = -1;
  for (const t of terms) {
    const idx = lower.indexOf(t);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }
  if (bestIdx === -1) return trimmed.slice(0, maxLen);
  const start = Math.max(0, bestIdx - 280);
  const end = Math.min(trimmed.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < trimmed.length ? '…' : '';
  return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

async function retrieveStrictSchoolSources(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  query: string,
  historyText: string
): Promise<{
  excerpts: Array<{
    tag: string;
    title: string;
    sourceType: string;
    slideNumber?: number | null;
    isRedPriority?: boolean;
    content: string;
  }>;
  citations: UnifiedCitation[];
  searchedCatalogCount: number;
}> {
  if (!sb) return { excerpts: [], citations: [], searchedCatalogCount: 0 };

  const combinedQuery = historyText ? `${query} ${historyText.slice(-300)}` : query;
  const terms = extractSearchTerms(query);
  const broadTerms = terms.length > 0 ? terms : extractSearchTerms(combinedQuery);

  const [chunkHits, notebooksRes, materialsRes, weakSpotsRes] = await Promise.all([
    // 1. Hybrid vector + keyword search on Clerkship Knowledge Vault chunks
    (async (): Promise<KnowledgeSearchHit[]> => {
      try {
        const emb = await embedMultimodalContent({ text: combinedQuery }).catch(() => null);
        if (emb) {
          const rpc = await sb.rpc('search_school_knowledge', {
            query_text: query,
            query_embedding: emb,
            match_count: 14,
            only_completed: false,
            source_filter: null,
          });
          if (!rpc.error && Array.isArray(rpc.data) && rpc.data.length > 0) {
            return rpc.data as KnowledgeSearchHit[];
          }
        }
        // Multi-term keyword fallback across chunks
        if (broadTerms.length > 0) {
          const orClauses = broadTerms
            .slice(0, 4)
            .flatMap((t) => [`title.ilike.%${t}%`, `content.ilike.%${t}%`])
            .join(',');
          const { data: fb } = await sb
            .from('school_knowledge_chunks')
            .select(
              'id, block_id, session_id, source_type, source_id, title, subtitle, content, slide_number, image_url, panopto_url, mcc_tags, is_completed_source'
            )
            .or(orClauses)
            .limit(12);
          return (fb || []).map((r: Record<string, unknown>) => ({
            ...(r as unknown as Omit<KnowledgeSearchHit, 'keyword_score' | 'semantic_score' | 'combined_score'>),
            keyword_score: 0.6,
            semantic_score: 0,
            combined_score: 0.6,
          }));
        }
        return [];
      } catch {
        return [];
      }
    })(),

    // 2. Direct scan of Master Google Doc / synced notebooks + RED discussed-in-class highlights
    sb
      .from('school_notebooks')
      .select('id, session_id, title, user_notes_markdown, ai_generated_json, is_completed')
      .limit(400)
      .then((r: { data: unknown[] | null }) => r.data || [])
      .catch(() => []),

    // 3. Direct scan of uploaded Schulich materials (slides, PDFs, Word docs, transcripts, Nicole's Notes, etc.)
    sb
      .from('school_materials')
      .select('id, session_id, file_name, file_type, category, page_count, extracted_text')
      .limit(500)
      .then((r: { data: unknown[] | null }) => r.data || [])
      .catch(() => []),

    // 4. Kevin's saved Weak Spots & Errata
    getWeakSpotsAndErrata().catch(() => null),
  ]);

  const excerpts: Array<{
    tag: string;
    title: string;
    sourceType: string;
    slideNumber?: number | null;
    isRedPriority?: boolean;
    content: string;
  }> = [];
  const citations: UnifiedCitation[] = [];
  const seenCitationKeys = new Set<string>();

  const pushCitation = (c: UnifiedCitation) => {
    const key = `${c.sourceType}:${c.title}:${c.slideNumber || ''}`.toLowerCase();
    if (seenCitationKeys.has(key)) return;
    seenCitationKeys.add(key);
    citations.push(c);
  };

  // A. Add top Vault chunk hits (filter out very weak noise if semantic score is tiny and no keywords match)
  const filteredChunks = chunkHits.filter((h) => {
    const combined = Number(h.combined_score || 0);
    const kwScore = scoreTextMatch(String(h.content || ''), String(h.title || ''), broadTerms);
    return combined >= 0.25 || kwScore >= 1;
  });

  for (const h of filteredChunks.slice(0, 10)) {
    const content = String(h.content || '').trim();
    if (!content) continue;
    const isRed = /\[DISCUSSED IN CLASS|RED HIGHLIGHT|🔴/i.test(content);
    const idx = excerpts.length + 1;
    excerpts.push({
      tag: `S${idx}`,
      title: h.title || 'Clerkship Vault Source',
      sourceType: h.source_type || 'vault',
      slideNumber: h.slide_number,
      isRedPriority: isRed,
      content: content.slice(0, 1500),
    });
    pushCitation({
      id: h.id || `chunk-${idx}`,
      title: h.title || 'Clerkship Vault',
      subtitle: h.subtitle || h.source_type || 'Vault',
      sourceType: h.source_type || 'vault',
      slideNumber: h.slide_number,
      imageUrl: h.image_url,
      panoptoUrl: h.panopto_url,
      sessionId: h.session_id,
    });
  }

  // B. Rank Master Google Doc / Notebooks (including RED discussed-in-class highlights!)
  const rankedNotebooks = (
    notebooksRes as Array<{
      id: string;
      session_id?: string | null;
      title?: string;
      user_notes_markdown?: string;
      ai_generated_json?: { red_highlights?: string[] } | null;
    }>
  )
    .map((nb) => {
      const md = String(nb.user_notes_markdown || '').trim();
      const reds = Array.isArray(nb.ai_generated_json?.red_highlights)
        ? nb.ai_generated_json!.red_highlights.filter(Boolean)
        : [];
      const fullText = [reds.length > 0 ? `RED HIGHLIGHTS: ${reds.join(' | ')}` : '', md]
        .filter(Boolean)
        .join('\n');
      const score = scoreTextMatch(fullText, String(nb.title || ''), broadTerms);
      // Extra boost if a RED highlight directly matches query terms!
      const redBonus = reds.length > 0 ? scoreTextMatch(reds.join(' '), '', broadTerms) * 2 : 0;
      return { nb, md, reds, score: score + redBonus };
    })
    .filter((x) => x.score > 0 && (x.md.length > 0 || x.reds.length > 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  for (const { nb, md, reds } of rankedNotebooks) {
    const idx = excerpts.length + 1;
    const redBlock =
      reds.length > 0
        ? `🔴 DISCUSSED IN CLASS (RED HIGHLIGHTS — PRIORITY #1):\n${reds.map((r) => `- ${r}`).join('\n')}\n\n`
        : '';
    const bodyExcerpt = md ? extractRelevantExcerpt(md, broadTerms, 1500) : '';
    excerpts.push({
      tag: `S${idx}`,
      title: nb.title || 'Master Google Doc Notes',
      sourceType: 'master_gdoc',
      isRedPriority: reds.length > 0,
      content: `${redBlock}${bodyExcerpt}`.trim(),
    });
    pushCitation({
      id: `nb-${nb.id}`,
      title: nb.title || 'Master Google Doc',
      subtitle: reds.length > 0 ? `Master GDoc · ${reds.length} RED highlights` : 'Master GDoc Notes',
      sourceType: 'master_gdoc',
      sessionId: nb.session_id || null,
    });
  }

  // C. Rank direct uploaded materials (PDFs, PPTX, DOCX, Nicole's Notes, transcripts)
  const rankedMaterials = (
    materialsRes as Array<{
      id: string;
      session_id?: string | null;
      file_name?: string;
      file_type?: string;
      category?: string;
      page_count?: number;
      extracted_text?: string;
    }>
  )
    .map((m) => {
      const text = String(m.extracted_text || '').trim();
      const score = scoreTextMatch(text, String(m.file_name || ''), broadTerms);
      return { m, text, score };
    })
    .filter((x) => x.score > 0 && x.text.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  for (const { m, text } of rankedMaterials) {
    const idx = excerpts.length + 1;
    excerpts.push({
      tag: `S${idx}`,
      title: m.file_name || 'Uploaded School Material',
      sourceType: m.category || m.file_type || 'material',
      content: extractRelevantExcerpt(text, broadTerms, 1500),
    });
    pushCitation({
      id: `mat-${m.id}`,
      title: m.file_name || 'Uploaded Material',
      subtitle: `${(m.category || m.file_type || 'file').toUpperCase()}${m.page_count ? ` · ${m.page_count}p` : ''}`,
      sourceType: m.category || m.file_type || 'material',
      sessionId: m.session_id || null,
    });
  }

  // D. Check matching weak spots / errata
  if (weakSpotsRes && Array.isArray(weakSpotsRes.weakSpots)) {
    const matchedWeak = (
      weakSpotsRes.weakSpots as Array<{ id?: string; concept?: string; notes?: string; block?: string }>
    )
      .filter((w) => scoreTextMatch(`${w.concept || ''} ${w.notes || ''}`, w.concept || '', broadTerms) > 0)
      .slice(0, 3);
    if (matchedWeak.length > 0) {
      const idx = excerpts.length + 1;
      excerpts.push({
        tag: `S${idx}`,
        title: 'My Saved Weak Spots & Errata',
        sourceType: 'weak_spots',
        content: matchedWeak
          .map((w) => `- ${w.concept || 'Weak spot'}${w.block ? ` (${w.block})` : ''}: ${w.notes || ''}`)
          .join('\n'),
      });
    }
  }

  return {
    excerpts,
    citations: citations.slice(0, 8),
    searchedCatalogCount:
      (notebooksRes as unknown[]).length + (materialsRes as unknown[]).length + chunkHits.length,
  };
}

function mightWantOsAction(message: string): boolean {
  return /\b(schedule|book|add|create|put|set up|remind|complete|check off|mark\b.*\b(done|complete|finished|incomplete)|finish|uncheck|reschedule|move|push|shift|log\b|record|journal|diary|grocery|groceries|costco|draft\b|reply|portfolio|carms|anki\b.*\b(card|flashcard|stage|make|create|add)|stage\b|auto-?schedule|delete\b|remove\b|sync\b.*(gdoc|google doc|vault))\b/i.test(
    message
  );
}

interface PlannedOsAction {
  tool:
    | 'schedule_item'
    | 'complete_task'
    | 'reschedule_task'
    | 'delete_task'
    | 'log_habit'
    | 'save_journal'
    | 'toggle_grocery'
    | 'add_portfolio_entry'
    | 'draft_email'
    | 'stage_anki_card'
    | 'schedule_week_modules'
    | 'sync_master_gdoc';
  params: Record<string, unknown>;
}

async function planAndExecuteOsActions(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  message: string,
  todayStr: string,
  historyStr: string,
  quickContextSummary: string
): Promise<ExecutedActionRecord[]> {
  if (!mightWantOsAction(message)) return [];

  const plannerPrompt = `You are the Action Planner for Kevin-OS. Decide if Kevin's latest message is explicitly asking you to PERFORM an action/write inside Kevin-OS (as opposed to only asking a question or requesting analysis/advice).
Today's date: ${todayStr} (America/New_York).
Protected sleep rule: NEVER schedule anything between 11:00 PM (23:00) and 7:00 AM (07:00).

AVAILABLE ACTIONS (return JSON: { "actions": [ ... ] }; return { "actions": [] } if Kevin is only asking a question or chatting):
1. "schedule_item": { "title": string, "date": "YYYY-MM-DD", "time": "h:mm AM/PM" (optional — omit to auto-pick open slot), "durationMins": number (default 60), "calendar": "School"|"Kevin Nguyen"|"Family"|"Volunteering", "autoFindEmptySlot": boolean, "isStandaloneEvent": boolean, "description": string }
2. "complete_task": { "title": string, "completed": boolean, "calendarName": "School"|"Kevin Nguyen"|"Family"|"Volunteering" }
3. "reschedule_task": { "title": string, "newDate": "YYYY-MM-DD", "newTime": "h:mm AM/PM" (optional), "durationMins": number (optional), "autoFindEmptySlot": boolean, "calendarName": "School"|"Kevin Nguyen"|"Family"|"Volunteering" }
4. "delete_task": { "title": string, "calendarName": "School"|"Kevin Nguyen"|"Family"|"Volunteering" } — ONLY if user explicitly asks to delete/remove a specific task/event.
5. "log_habit": { "habit": "Wake Up On Time"|"Gym Workout"|"Journaling"|"Anki", "completed": boolean, "date": "YYYY-MM-DD" }
6. "save_journal": { "entry": string, "date": "YYYY-MM-DD", "mode": "append"|"replace" }
7. "toggle_grocery": { "itemName": string, "isChecked": boolean }
8. "add_portfolio_entry": { "title": string, "category": string, "organization": string, "role": string, "hours": number, "description": string }
9. "draft_email": { "to": string[], "subject": string, "bodyText": string, "account": string (optional) } — ALWAYS creates a draft for Kevin to review (never sends).
10. "stage_anki_card": { "front": string, "extra": string, "deckName": string }
11. "schedule_week_modules": { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD", "dryRun": boolean } — set dryRun=false only when user explicitly asks to auto-schedule/commit them now.
12. "sync_master_gdoc": { "semesterKey": "winter-2027"|"fall-2026" }

CONTEXT SNIPPET:
${quickContextSummary.slice(0, 3000)}

${historyStr ? `RECENT CHAT:\n${historyStr.slice(-1200)}\n\n` : ''}KEVIN'S LATEST MESSAGE:
${message}

Respond ONLY with valid JSON: { "actions": PlannedAction[] }`;

  try {
    const planRes = await runGeminiInteraction({
      tier: 'in_app',
      input: plannerPrompt,
      temperature: 0.05,
      jsonMode: true,
    });
    const parsed = parseGeminiJson<{ actions?: PlannedOsAction[] }>(planRes.text);
    const planned = Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 4) : [];
    if (planned.length === 0) return [];

    const results: ExecutedActionRecord[] = [];
    for (const act of planned) {
      const p = act.params || {};
      try {
        if (act.tool === 'schedule_item') {
          const title = String(p.title || '').trim();
          if (!title) continue;
          const res = await scheduleItem({
            title,
            date: p.date ? String(p.date) : todayStr,
            time: p.time ? String(p.time) : undefined,
            durationMins: p.durationMins ? Number(p.durationMins) : 60,
            calendar: (p.calendar as CalendarName) || 'School',
            autoFindEmptySlot: p.autoFindEmptySlot !== false && !p.time,
            isStandaloneEvent: Boolean(p.isStandaloneEvent),
            description: p.description ? String(p.description) : undefined,
          });
          results.push({
            tool: 'schedule_item',
            ok: Boolean(res?.success !== false),
            summary: `Scheduled "${title}" on ${res.scheduledDate} at ${res.scheduledTime} (${res.durationMins}m · ${res.calendar})`,
            detail: res.slotReasoning || undefined,
          });
        } else if (act.tool === 'complete_task') {
          const title = String(p.title || '').trim();
          if (!title) continue;
          const completed = p.completed !== false;
          const res = await completeTask({
            title,
            completed,
            calendarName: p.calendarName as CalendarName | undefined,
          });
          results.push({
            tool: 'complete_task',
            ok: Boolean(res?.success !== false),
            summary: `${completed ? 'Completed' : 'Reopened'} "${title}" across Kevin-OS, Google Tasks & Calendar`,
          });
        } else if (act.tool === 'reschedule_task') {
          const title = String(p.title || '').trim();
          const newDate = String(p.newDate || todayStr);
          if (!title) continue;
          const res = await rescheduleTask({
            title,
            newDate,
            newTime: p.newTime ? String(p.newTime) : undefined,
            durationMins: p.durationMins ? Number(p.durationMins) : undefined,
            autoFindEmptySlot: p.autoFindEmptySlot === true || !p.newTime,
            calendarName: p.calendarName as CalendarName | undefined,
          });
          results.push({
            tool: 'reschedule_task',
            ok: Boolean(res?.success !== false),
            summary: `Rescheduled "${title}" to ${newDate}${p.newTime ? ` at ${String(p.newTime)}` : ' (open slot)'}`,
          });
        } else if (act.tool === 'delete_task') {
          const title = String(p.title || '').trim();
          if (!title) continue;
          const res = await deleteTask({
            title,
            calendarName: p.calendarName as CalendarName | undefined,
          });
          results.push({
            tool: 'delete_task',
            ok: Boolean(res?.success !== false),
            summary: `Removed "${title}" from Kevin-OS, Google Tasks & Calendar`,
          });
        } else if (act.tool === 'log_habit') {
          const rawHabit = String(p.habit || '');
          const validHabits = ['Wake Up On Time', 'Gym Workout', 'Journaling', 'Anki'] as const;
          const matchedHabit = validHabits.find(
            (h) => h.toLowerCase() === rawHabit.toLowerCase()
          );
          if (!matchedHabit) continue;
          const completed = p.completed !== false;
          const res = await logHabit({
            habit: matchedHabit,
            completed,
            date: p.date ? String(p.date) : todayStr,
          });
          results.push({
            tool: 'log_habit',
            ok: Boolean(res?.success !== false),
            summary: `${completed ? 'Logged' : 'Unchecked'} habit "${matchedHabit}" (${p.date ? String(p.date) : todayStr})`,
          });
        } else if (act.tool === 'save_journal') {
          const entry = String(p.entry || '').trim();
          if (!entry) continue;
          const res = await saveJournalEntry({
            entry,
            date: p.date ? String(p.date) : undefined,
            mode: p.mode === 'replace' ? 'replace' : 'append',
          });
          results.push({
            tool: 'save_journal',
            ok: Boolean(res?.success !== false),
            summary: `Saved journal note (${p.date ? String(p.date) : todayStr})`,
          });
        } else if (act.tool === 'toggle_grocery') {
          const itemName = String(p.itemName || '').trim();
          if (!itemName) continue;
          const isChecked = p.isChecked !== false;
          const res = await toggleGroceryItem({ itemName, isChecked });
          results.push({
            tool: 'toggle_grocery',
            ok: Boolean(res?.success !== false),
            summary: res?.success === false
              ? String(res.error || `Could not find grocery item "${itemName}"`)
              : `${isChecked ? 'Checked off' : 'Unchecked'} "${itemName}" on grocery list`,
          });
        } else if (act.tool === 'add_portfolio_entry') {
          const title = String(p.title || '').trim();
          if (!title) continue;
          const res = await addPortfolioEntry({
            title,
            category: p.category ? String(p.category) : 'Leadership',
            organization: p.organization ? String(p.organization) : '',
            role: p.role ? String(p.role) : '',
            hours: p.hours ? Number(p.hours) : undefined,
            description: p.description ? String(p.description) : '',
          });
          results.push({
            tool: 'add_portfolio_entry',
            ok: Boolean(res?.success !== false),
            summary: `Added CaRMS portfolio entry "${title}"`,
          });
        } else if (act.tool === 'draft_email') {
          const bodyText = String(p.bodyText || '').trim();
          if (!bodyText) continue;
          const res = await draftEmail({
            to: Array.isArray(p.to) ? p.to.map(String) : undefined,
            subject: p.subject ? String(p.subject) : '(No Subject)',
            bodyText,
            account: p.account ? String(p.account) : undefined,
            rationale: 'Drafted by Kevin-OS Gemini Assistant',
          });
          results.push({
            tool: 'draft_email',
            ok: Boolean(res && !('error' in res && res.error)),
            summary: `Created email draft "${p.subject ? String(p.subject) : '(No Subject)'}" (not sent — ready for review)`,
          });
        } else if (act.tool === 'stage_anki_card' && sb) {
          const front = String(p.front || '').trim();
          if (!front) continue;
          const deckName = String(p.deckName || 'Schulich').trim();
          const extra = String(p.extra || '').trim();
          await sb.from('anki_staged_proposals').insert({
            proposal_type: 'new_cards',
            title: `Assistant Pearl Card → ${deckName}`,
            source_label: 'Kevin-OS Global Assistant',
            deck_name: deckName,
            reasoning: 'Staged directly from Kevin-OS Gemini Assistant.',
            payload: {
              cards: [
                {
                  deckName,
                  modelName: /\{\{c\d+::/.test(front) ? 'Cloze' : 'Basic',
                  front,
                  back: '',
                  extra,
                  tags: ['source::assistant', 'new'],
                },
              ],
            },
            status: 'pending',
          });
          results.push({
            tool: 'stage_anki_card',
            ok: true,
            summary: `Staged Anki flashcard into "${deckName}" Approval Inbox`,
          });
        } else if (act.tool === 'schedule_week_modules') {
          const res = await scheduleWeekModules({
            startDate: p.startDate ? String(p.startDate) : todayStr,
            endDate: p.endDate ? String(p.endDate) : addDaysToDateStr(todayStr, 6),
            dryRun: Boolean(p.dryRun),
          });
          results.push({
            tool: 'schedule_week_modules',
            ok: Boolean(res?.success !== false),
            summary: `${p.dryRun ? 'Previewed' : 'Auto-scheduled'} ${res?.scheduledCount ?? 0} online module(s)`,
          });
        } else if (act.tool === 'sync_master_gdoc') {
          const sem = p.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
          const res = await syncSemesterGdocToVault({ semesterKey: sem });
          results.push({
            tool: 'sync_master_gdoc',
            ok: Boolean(res?.success !== false),
            summary: `Synced Master Google Doc (${sem}) into Clerkship Vault`,
          });
        }
      } catch (toolErr: unknown) {
        results.push({
          tool: act.tool,
          ok: false,
          summary: `Action "${act.tool}" failed`,
          detail: toolErr instanceof Error ? toolErr.message : String(toolErr),
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * POST /api/ai/assistant
 * Dual-mode Kevin-OS Global Gemini Assistant powering the persistent ⌘J drawer:
 *  - mode: 'os'    -> All-Access OS Assistant (general Q&A + live data across every Kevin-OS module + real OS actions)
 *  - mode: 'vault' -> Strict School Vault Only (answers EXCLUSIVELY from Kevin's Master Google Doc, uploaded slides/docs, & Clerkship Vault)
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    const body = (await req.json().catch(() => ({}))) as {
      message?: string;
      mode?: AssistantMode;
      pathname?: string;
      pageContext?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      quickAction?: 'stage_anki_pearl' | 'schedule_study_block' | 'sync_master_gdoc';
      actionPayload?: Record<string, unknown>;
    };

    // Direct 1-click quick actions from UI buttons
    if (body.quickAction === 'sync_master_gdoc') {
      const sem = body.actionPayload?.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
      const syncRes = await syncSemesterGdocToVault({ semesterKey: sem });
      return NextResponse.json({
        success: Boolean(syncRes?.success !== false),
        synced: syncRes,
        message:
          syncRes?.success === false
            ? syncRes?.error || 'Could not sync Master Google Doc.'
            : `Synced Master Google Doc (${sem}) into your Clerkship Vault!`,
      });
    }

    if (body.quickAction === 'stage_anki_pearl' && sb) {
      const front = String(body.actionPayload?.front || '').trim();
      const extra = String(body.actionPayload?.extra || '').trim();
      const deckName = String(body.actionPayload?.deckName || 'Schulich').trim();
      if (!front) {
        return NextResponse.json({ success: false, error: 'Card front required.' }, { status: 400 });
      }
      const { data: prop } = await sb
        .from('anki_staged_proposals')
        .insert({
          proposal_type: 'new_cards',
          title: `Assistant Pearl Card → ${deckName}`,
          source_label: 'Kevin-OS Global Assistant',
          deck_name: deckName,
          reasoning: 'Staged directly from the Global Gemini Assistant drawer.',
          payload: {
            cards: [
              {
                deckName,
                modelName: /\{\{c\d+::/.test(front) ? 'Cloze' : 'Basic',
                front,
                back: '',
                extra,
                tags: ['source::assistant', 'new'],
              },
            ],
          },
          status: 'pending',
        })
        .select('*')
        .single();
      return NextResponse.json({ success: true, proposal: prop, message: 'Staged into Anki Approval Inbox!' });
    }

    if (body.quickAction === 'schedule_study_block') {
      const title = String(body.actionPayload?.title || 'Study Session').trim();
      const durationMins = Number(body.actionPayload?.durationMins) || 60;
      const date = String(body.actionPayload?.date || getTodayDateStr());
      const res = await scheduleItem({
        title,
        date,
        durationMins,
        calendar: 'School',
        autoFindEmptySlot: true,
      });
      return NextResponse.json({ success: true, scheduled: res });
    }

    const message = (body.message || '').trim();
    if (!message) {
      return NextResponse.json({ success: false, error: 'Message is required.' }, { status: 400 });
    }

    const mode: AssistantMode = body.mode === 'vault' ? 'vault' : 'os';
    const pathname = String(body.pathname || '/');
    const todayStr = getTodayDateStr();
    const recentHistory = (body.history || []).slice(-8);
    const recentChatText = recentHistory
      .slice(-4)
      .map((h) => h.text)
      .join(' ');
    const historyStr = recentHistory
      .map((h) => `${h.role === 'user' ? 'Kevin' : 'Assistant'}: ${h.text}`)
      .join('\n\n');

    // =========================================================================
    // MODE A: STRICT SCHOOL VAULT ONLY (Master GDoc + Uploaded Slides/Docs + Clerkship Vault)
    // =========================================================================
    if (mode === 'vault') {
      const { excerpts, citations, searchedCatalogCount } = await retrieveStrictSchoolSources(
        sb,
        message,
        recentChatText
      );

      if (excerpts.length === 0) {
        return NextResponse.json({
          success: true,
          mode: 'vault',
          notFoundInVault: true,
          sourceCount: 0,
          domainsAccessed: ['Master GDoc & Vault (0 matches)'],
          vaultCitations: [],
          executedActions: [],
          reply: `**Not found in your Master Google Doc or Clerkship Vault.**\n\nI searched across ${searchedCatalogCount} indexed Schulich sources (Master Google Doc notes, uploaded slides/PDFs/Word docs, transcripts, and Clerkship Vault chunks) and found no excerpts matching this question.\n\n- Click **Sync GDoc** above if you recently added notes to your Master Google Doc.\n- Upload the lecture slides/PDF in **Lectures & Files** or **Notebook Workspace** to index them.\n- Or switch to **⚡ OS Assistant** if you want a general medical answer outside your Schulich resources.`,
        });
      }

      const sourceBlock = excerpts
        .map(
          (ex) =>
            `[${ex.tag} · ${ex.sourceType.toUpperCase()} · ${ex.title}${
              ex.slideNumber ? ` · Slide/Page ${ex.slideNumber}` : ''
            }${ex.isRedPriority ? ' · 🔴 DISCUSSED IN CLASS (RED)' : ''}]\n${ex.content}`
        )
        .join('\n\n---\n\n');

      const vaultSystemInstruction = `You are Kevin Nguyen's STRICT Source-Only Schulich Medicine Study Assistant ("School Vault Only" mode inside Kevin-OS).
CRITICAL ZERO-HALLUCINATION RULES — FOLLOW WITHOUT EXCEPTION:
1. Answer EXCLUSIVELY using facts, definitions, mechanisms, thresholds, drug names, and details explicitly present in the RETRIEVED SCHOOL SOURCES below (Kevin's Master Google Doc, uploaded slides/PDFs/readings, transcripts, and Clerkship Knowledge Vault).
2. NEVER add outside medical knowledge, textbook facts, or assumptions from general LLM training.
3. If the retrieved sources only partially answer the question, report ONLY what is in the sources, and explicitly state: **"Not covered in your current Master Google Doc / Vault resources:"** followed by what was missing.
4. Prioritize **🔴 DISCUSSED IN CLASS (RED)** highlighted points first — Kevin marks professor-emphasized exam material in red.
5. Cite every factual point inline with its source tag & title, e.g. \`[S1: Cardiac Electrical Physiology · Slide 12]\` or \`[S2: Master GDoc]\`.
6. Keep formatting clean, concise, and high-yield (headings + bullets + **bold key terms**).`;

      const aiRes = await runGeminiInteraction({
        tier: 'in_app',
        systemInstruction: vaultSystemInstruction,
        input: [
          `RETRIEVED SCHOOL SOURCES (${excerpts.length} excerpts from Kevin's Master Google Doc, uploaded files & Clerkship Vault):\n\n${sourceBlock}`,
          historyStr ? `RECENT STUDY THREAD:\n${historyStr}` : '',
          `KEVIN'S STUDY QUESTION:\n${message}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        temperature: 0.1,
      });

      return NextResponse.json({
        success: true,
        mode: 'vault',
        notFoundInVault: false,
        sourceCount: excerpts.length,
        reply: aiRes.text,
        modelUsed: aiRes.modelUsed,
        domainsAccessed: [`School Vault Only (${excerpts.length} sources)`],
        vaultCitations: citations,
        executedActions: [],
      });
    }

    // =========================================================================
    // MODE B: ALL-ACCESS OS ASSISTANT (General Q&A + All Live Data + Real OS Actions)
    // =========================================================================
    const combinedIntent = `${message} ${recentChatText}`.toLowerCase();

    const isBroadOverview =
      /overview|summary|how am i doing|check[- ]?in|brief|status|dashboard|everything|all my|recap|this week|today\b/i.test(
        message
      );

    const wantsHealth =
      isBroadOverview ||
      pathname.startsWith('/health') ||
      pathname.startsWith('/review') ||
      /\b(sleep|health|hrv|rhr|heart\s*rate|steps?|weight|bodyweight|readiness|recovery|spo2|temp|temperature|biometric|fatigue|tired|energy|nap|bedtime|wake|rem|deep\s*sleep|awake|efficiency|month|average|avg|trend|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(
        combinedIntent
      );

    const wantsWorkouts =
      isBroadOverview ||
      pathname.startsWith('/workouts') ||
      pathname.startsWith('/health') ||
      /\b(workout|gym|lift|bench|squat|deadlift|pull|push|leg|upper|lower|volume|pr\b|prs\b|muscle|recovery|routine|template|exercise|training|calories|coach|strength|cardio\s*workout|run|running|bicep|tricep|chest|back|shoulder)\b/i.test(
        combinedIntent
      );

    const wantsSchedule =
      isBroadOverview ||
      pathname === '/' ||
      pathname.startsWith('/tasks') ||
      pathname.startsWith('/ai') ||
      pathname.startsWith('/school') ||
      /\b(schedule|calendar|task|tasks|today|tomorrow|yesterday|week|plan|due|deadline|timeblock|event|class|classes|module|modules|free|busy|slot|upcoming|overdue|agenda|elentra|exam|progress\s*test|pt\s*\d|reschedule|complete|check off|delete|remove)\b/i.test(
        combinedIntent
      );

    const wantsStudyTimer =
      isBroadOverview ||
      pathname.startsWith('/study') ||
      pathname.startsWith('/school') ||
      pathname.startsWith('/review') ||
      /\b(study|studying|studied|timer|pomodoro|hours|focused|focus\s*time|project|block|time\s*spent)\b/i.test(
        combinedIntent
      );

    const wantsHabits =
      isBroadOverview ||
      pathname.startsWith('/habits') ||
      pathname.startsWith('/review') ||
      /\b(habit|habits|streak|streaks|consistenc|wake\s*up|routine|log\b)\b/i.test(combinedIntent);

    const wantsMeals =
      pathname.startsWith('/meals') ||
      /\b(meal|meals|food|eat|eating|grocery|groceries|costco|prep|recipe|recipes|protein|macro|dinner|lunch|breakfast|cook|shopping)\b/i.test(
        combinedIntent
      );

    const wantsJournal =
      pathname.startsWith('/journal') ||
      pathname.startsWith('/review') ||
      /\b(journal|journaling|reflect|reflection|mood|gratitude|diary|wrote|entry|entries|feeling|stress|stressed|win|wins)\b/i.test(
        combinedIntent
      );

    const wantsPortfolio =
      pathname.startsWith('/portfolio') ||
      /\b(carms|portfolio|research|publication|paper|abstract|poster|leadership|volunteer|award|cv|resume|extracurricular|mentor)\b/i.test(
        combinedIntent
      );

    const wantsEmail =
      pathname.startsWith('/email') ||
      /\b(email|emails|mail|inbox|unread|message|messages|reply|draft|sender|professor|uwo|gmail|hotmail|outlook|urgent)\b/i.test(
        combinedIntent
      );

    const wantsAnki =
      isBroadOverview ||
      pathname.startsWith('/anki') ||
      pathname.startsWith('/school') ||
      /\b(anki|card|cards|review|due|deck|leech|leeches|retention|flashcard|fsrs)\b/i.test(
        combinedIntent
      );

    const wantsSchoolVault =
      pathname.startsWith('/school') ||
      /\b(slide|slides|lecture|note|notes|module|dssg|isgl|exam|quiz|weak\s*spot|errata|anatomy|clinical|nicole|cardiology|respirology|gi\b|gu\b|heme|drug|mechanism|pathophys|diagnos|treat|treatment|symptom|syndrome|ecg|ekg|murmur|fever|sepsis|school|med|schulich|mcc|nbme)\b/i.test(
        combinedIntent
      );

    const domainsAccessed: string[] = [];

    const [
      healthCtx,
      workoutsCtx,
      workoutTemplatesCtx,
      scheduleCtx,
      modulesCtx,
      studyTimerCtx,
      habitsCtx,
      mealsCtx,
      journalCtx,
      portfolioCtx,
      emailCtx,
      ankiCtx,
      weakSpotsCtx,
      vaultHits,
    ] = await Promise.all([
      wantsHealth
        ? getHealthSummary({ timeframe: 'all', includeDailyPoints: true }).catch(() => null)
        : Promise.resolve(null),
      wantsWorkouts
        ? getWorkoutsData({ includeExerciseLogs: true }).catch(() => null)
        : Promise.resolve(null),
      wantsWorkouts
        ? getWorkoutTemplatesAndProgression().catch(() => null)
        : Promise.resolve(null),
      wantsSchedule
        ? getScheduleAndTasks({
            startDate: addDaysToDateStr(todayStr, -1),
            endDate: addDaysToDateStr(todayStr, 7),
            includeCompleted: true,
            syncFirst: false,
          }).catch(() => null)
        : Promise.resolve(null),
      wantsSchedule
        ? getSchoolModules({ onlyUnscheduled: true, onlyIncomplete: true }).catch(() => null)
        : Promise.resolve(null),
      wantsStudyTimer
        ? loadStudyTimerData()
            .then(({ projects, sessions }) => {
              const totalByProject: Record<string, { name: string; totalMins: number; sessionsCount: number }> = {};
              for (const p of projects) {
                totalByProject[p.id] = { name: p.name, totalMins: 0, sessionsCount: 0 };
              }
              let totalAllMins = 0;
              let weekMins = 0;
              let todayMins = 0;
              const weekStart = addDaysToDateStr(todayStr, -6);
              for (const s of sessions) {
                const mins = Math.round((Number(s.duration_seconds) || 0) / 60);
                const d = String(s.ended_at || s.started_at || '').slice(0, 10);
                totalAllMins += mins;
                if (d === todayStr) todayMins += mins;
                if (d >= weekStart) weekMins += mins;
                if (totalByProject[s.project_id]) {
                  totalByProject[s.project_id].totalMins += mins;
                  totalByProject[s.project_id].sessionsCount += 1;
                }
              }
              return {
                todayMins,
                last7DaysMins: weekMins,
                allTimeMins: totalAllMins,
                projects: Object.values(totalByProject),
                recentSessions: sessions.slice(0, 12).map((s) => ({
                  project: totalByProject[s.project_id]?.name || s.project_id,
                  date: String(s.ended_at || s.started_at || '').slice(0, 10),
                  durationMins: Math.round((Number(s.duration_seconds) || 0) / 60),
                  mode: s.mode,
                  notes: s.notes || '',
                })),
              };
            })
            .catch(() => null)
        : Promise.resolve(null),
      wantsHabits ? getHabitsData().catch(() => null) : Promise.resolve(null),
      wantsMeals ? getMealsAndGroceries().catch(() => null) : Promise.resolve(null),
      wantsJournal ? getJournalData({ recentDays: 14 }).catch(() => null) : Promise.resolve(null),
      wantsPortfolio ? getPortfolioEntries().catch(() => null) : Promise.resolve(null),
      wantsEmail ? getEmailInbox({ limit: 15 }).catch(() => null) : Promise.resolve(null),
      wantsAnki ? getAnkiOverview().catch(() => null) : Promise.resolve(null),
      wantsSchoolVault ? getWeakSpotsAndErrata().catch(() => null) : Promise.resolve(null),
      wantsSchoolVault
        ? (async (): Promise<KnowledgeSearchHit[]> => {
            if (!sb) return [];
            try {
              const emb = await embedMultimodalContent({ text: message });
              const rpc = await sb.rpc('search_school_knowledge', {
                query_text: message,
                query_embedding: emb,
                match_count: 5,
                only_completed: false,
                source_filter: null,
              });
              if (!rpc.error && Array.isArray(rpc.data)) {
                return rpc.data as KnowledgeSearchHit[];
              }
              return [];
            } catch {
              return [];
            }
          })()
        : Promise.resolve([] as KnowledgeSearchHit[]),
    ]);

    // Execute live Kevin-OS actions when requested (schedule, complete, reschedule, habits, journal, groceries, draft email, Anki card, etc.)
    const actionPlannerContext = [
      scheduleCtx ? `SCHEDULE/TASKS: ${JSON.stringify(scheduleCtx).slice(0, 1500)}` : '',
      mealsCtx ? `GROCERIES: ${JSON.stringify(mealsCtx).slice(0, 800)}` : '',
      habitsCtx ? `HABITS: ${JSON.stringify(habitsCtx).slice(0, 500)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const executedActions = await planAndExecuteOsActions(
      sb,
      message,
      todayStr,
      historyStr,
      actionPlannerContext
    );

    const contextBlocks: string[] = [];

    if (body.pageContext) {
      contextBlocks.push(`CURRENT SCREEN CONTEXT:\n${body.pageContext.slice(0, 3000)}`);
    }

    if (executedActions.length > 0) {
      domainsAccessed.push('Live OS Action');
      contextBlocks.push(
        `ACTIONS JUST EXECUTED INSIDE KEVIN-OS:\n${JSON.stringify(executedActions, null, 2)}`
      );
    }

    if (healthCtx) {
      domainsAccessed.push('Health & Sleep');
      const compactHealth = {
        latestDay: healthCtx.latestDay,
        allTimeSummary: healthCtx.summary,
        monthlyRollups: healthCtx.monthlyRollups || [],
        last31Days: (healthCtx.dailyMetrics || []).map((d: Record<string, unknown>) => ({
          date: d.date,
          sleepHours: d.sleepHours,
          sleepDuration: d.sleepDuration,
          sleepTime: d.sleepTime,
          wakeTime: d.wakeTime,
          deepMins: d.deepSleepMins,
          remMins: d.remSleepMins,
          hrv: d.hrv,
          rhr: d.rhr,
          steps: d.steps,
          bodyweight: d.bodyweight,
          workoutMins: d.workoutDuration,
        })),
      };
      contextBlocks.push(
        `HEALTH, SLEEP & BIOMETRICS DATA (exact real records from Kevin's biometrics & Google Health):\n${JSON.stringify(compactHealth).slice(0, 14000)}`
      );
    }

    if (workoutsCtx || workoutTemplatesCtx) {
      domainsAccessed.push('Workouts');
      contextBlocks.push(
        `WORKOUTS, PRS & MUSCLE RECOVERY:\n${JSON.stringify({
          workouts: workoutsCtx,
          templatesAndProgression: workoutTemplatesCtx,
        }).slice(0, 8000)}`
      );
    }

    if (scheduleCtx) {
      domainsAccessed.push('Calendar & Tasks');
      contextBlocks.push(
        `CALENDAR, TASKS & ELENTRA CLASSES (${addDaysToDateStr(todayStr, -1)} to ${addDaysToDateStr(todayStr, 7)}):\n${JSON.stringify(scheduleCtx).slice(0, 9000)}`
      );
    }

    if (modulesCtx) {
      contextBlocks.push(
        `UNSCHEDULED SCHOOL ONLINE MODULES:\n${JSON.stringify(modulesCtx).slice(0, 3000)}`
      );
    }

    if (studyTimerCtx) {
      domainsAccessed.push('Study Timer');
      contextBlocks.push(
        `STUDY TIMER LOGS & SUBJECT TOTALS:\n${JSON.stringify(studyTimerCtx).slice(0, 4000)}`
      );
    }

    if (habitsCtx) {
      domainsAccessed.push('Habits');
      contextBlocks.push(`HABIT TRACKER & STREAKS:\n${JSON.stringify(habitsCtx).slice(0, 3500)}`);
    }

    if (mealsCtx) {
      domainsAccessed.push('Meals & Groceries');
      contextBlocks.push(`MEAL PREP & COSTCO GROCERY LIST:\n${JSON.stringify(mealsCtx).slice(0, 4000)}`);
    }

    if (journalCtx) {
      domainsAccessed.push('Journal');
      contextBlocks.push(`RECENT DAILY JOURNAL ENTRIES (14 days):\n${JSON.stringify(journalCtx).slice(0, 5000)}`);
    }

    if (portfolioCtx) {
      domainsAccessed.push('CaRMS Portfolio');
      contextBlocks.push(`CaRMS PORTFOLIO ENTRIES:\n${JSON.stringify(portfolioCtx).slice(0, 4500)}`);
    }

    if (emailCtx) {
      domainsAccessed.push('Email Hub');
      contextBlocks.push(`UNIFIED EMAIL INBOX (Gmail, Outlook & @uwo.ca):\n${JSON.stringify(emailCtx).slice(0, 6000)}`);
    }

    if (ankiCtx) {
      domainsAccessed.push('Anki');
      contextBlocks.push(`ANKI STATUS & STATS:\n${JSON.stringify(ankiCtx).slice(0, 3000)}`);
    }

    if (weakSpotsCtx) {
      contextBlocks.push(`MED SCHOOL WEAK SPOTS & ERRATA:\n${JSON.stringify(weakSpotsCtx).slice(0, 3000)}`);
    }

    if (vaultHits.length > 0) {
      domainsAccessed.push('Clerkship Vault');
      const vaultText = vaultHits
        .map(
          (h, i) =>
            `[Vault #${i + 1} · ${h.source_type} · ${h.title}${h.slide_number ? ` Slide ${h.slide_number}` : ''}]\n${h.content.slice(0, 1200)}`
        )
        .join('\n\n');
      contextBlocks.push(`RETRIEVED CLERKSHIP KNOWLEDGE VAULT MATCHES:\n${vaultText}`);
    }

    const systemInstruction = `You are the built-in All-Access OS Assistant inside Kevin-OS (Kevin Nguyen's complete personal operating system for Schulich Medicine & Dentistry, health/sleep biometrics, workouts, tasks/calendar, study timer, habits, meal prep, daily journal, CaRMS portfolio, email, and Anki).
- Current Mode: ⚡ OS ASSISTANT (general questions + full live Kevin-OS data + direct Kevin-OS actions).
- Today's date: ${todayStr} (America/New_York) · Current page: ${pathname}
- You have direct access to ALL of Kevin's live Kevin-OS data provided below AND you can execute live actions inside Kevin-OS (if "ACTIONS JUST EXECUTED INSIDE KEVIN-OS" appears below, clearly confirm what was done — or explain cleanly if an action failed).
- Always answer directly from Kevin's real numbers, dates, monthly rollups, logs, tasks, workouts, emails, and notes — NEVER fabricate metrics.
- You may also answer general knowledge / everyday / medical questions freely in this mode (if Kevin wants strictly Schulich-source-only study answers, he can switch to "School Vault Only" mode).
- Protected sleep rule: NEVER recommend scheduling between 11:00 PM and 7:00 AM.
- Keep replies concise, crisp, and scannable (clean headings + bullets + **bold key numbers/terms**).`;

    const promptParts = [
      ...contextBlocks,
      historyStr ? `RECENT CHAT:\n${historyStr}` : '',
      `KEVIN: ${message}`,
    ].filter(Boolean);

    const aiRes = await runGeminiInteraction({
      tier: 'in_app',
      systemInstruction,
      input: promptParts.join('\n\n'),
      temperature: 0.25,
    });

    return NextResponse.json({
      success: true,
      mode: 'os',
      reply: aiRes.text,
      modelUsed: aiRes.modelUsed,
      domainsAccessed: Array.from(new Set(domainsAccessed)),
      executedActions,
      vaultCitations: vaultHits.slice(0, 4).map((h) => ({
        id: h.id,
        title: h.title,
        subtitle: h.subtitle,
        sourceType: h.source_type,
        slideNumber: h.slide_number,
        imageUrl: h.image_url,
        panoptoUrl: h.panopto_url,
        sessionId: h.session_id,
      })),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Assistant error' },
      { status: 500 }
    );
  }
}
