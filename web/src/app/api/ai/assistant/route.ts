import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  getAnkiOverview,
  getScheduleAndTasks,
  scheduleItem,
} from '@/lib/kevin-os-tools';
import { getTodayDateStr } from '@/lib/date-utils';
import { KnowledgeSearchHit } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/ai/assistant
 * Global page-aware Gemini Assistant powering the persistent ⌘J drawer across
 * Kevin-OS Web, iPhone PWA, and the Electron Desktop App.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    const body = (await req.json().catch(() => ({}))) as {
      message?: string;
      pathname?: string;
      pageContext?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      quickAction?: 'stage_anki_pearl' | 'schedule_study_block';
      actionPayload?: Record<string, unknown>;
    };

    // Optional direct 1-click actions invoked from Assistant reply cards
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

    // Gather live OS & Clerkship Knowledge Vault context in parallel!
    const todayStr = getTodayDateStr();
    const wantsSchedule = /schedule|today|tomorrow|calendar|class|task|module|due|plan|week|slot|exam/i.test(message);
    const wantsAnki = /anki|card|review|due|deck|leech|retention/i.test(message);

    const [vaultHits, scheduleCtx, ankiCtx] = await Promise.all([
      (async (): Promise<KnowledgeSearchHit[]> => {
        if (!sb) return [];
        try {
          const emb = await embedMultimodalContent({ text: message });
          const rpc = await sb.rpc('search_school_knowledge', {
            query_text: message,
            query_embedding: emb,
            match_count: 6,
            only_completed: false,
            source_filter: null,
          });
          if (!rpc.error && Array.isArray(rpc.data)) {
            return rpc.data as KnowledgeSearchHit[];
          }
          const { data: fb } = await sb
            .from('school_knowledge_chunks')
            .select('id, block_id, session_id, source_type, source_id, title, subtitle, content, slide_number, image_url, panopto_url, mcc_tags, is_completed_source')
            .or(`title.ilike.%${message.slice(0, 40)}%,content.ilike.%${message.slice(0, 40)}%`)
            .limit(5);
          return (fb || []).map((r) => ({
            ...(r as Omit<KnowledgeSearchHit, 'keyword_score' | 'semantic_score' | 'combined_score'>),
            keyword_score: 0.5,
            semantic_score: 0,
            combined_score: 0.5,
          }));
        } catch {
          return [];
        }
      })(),
      wantsSchedule
        ? getScheduleAndTasks({ startDate: todayStr, endDate: todayStr, includeCompleted: false }).catch(() => null)
        : Promise.resolve(null),
      wantsAnki ? getAnkiOverview().catch(() => null) : Promise.resolve(null),
    ]);

    const vaultText =
      vaultHits.length > 0
        ? vaultHits
            .map(
              (h, i) =>
                `[Vault #${i + 1} · ${h.source_type} · ${h.title}${h.slide_number ? ` Slide ${h.slide_number}` : ''}]\n${h.content.slice(0, 1200)}`
            )
            .join('\n\n')
        : '';

    const systemInstruction = `You are the built-in Global Gemini Assistant inside Kevin-OS (Kevin Nguyen's Schulich School of Medicine & Dentistry personal operating system).
- Current page: ${body.pathname || '/school'}
- Protected sleep rule: NEVER recommend scheduling between 11:00 PM and 7:00 AM.
- When answering medical school questions, ground strictly in Kevin's retrieved Clerkship Knowledge Vault slides/notes first (citing the lecture & slide number) and flag any general medical knowledge outside his slides with †.
- Keep replies concise, crisp, scannable (headings + bullets + **bold key terms**).`;

    const historyStr = (body.history || [])
      .slice(-10)
      .map((h) => `${h.role === 'user' ? 'Kevin' : 'Assistant'}: ${h.text}`)
      .join('\n\n');

    const promptParts = [
      body.pageContext ? `CURRENT SCREEN CONTEXT:\n${body.pageContext.slice(0, 3000)}` : '',
      vaultText ? `RETRIEVED CLERKSHIP KNOWLEDGE VAULT MATCHES:\n${vaultText}` : '',
      scheduleCtx ? `TODAY'S SCHEDULE & ELENTRA CLASSES (${todayStr}):\n${JSON.stringify(scheduleCtx).slice(0, 3500)}` : '',
      ankiCtx ? `ANKI STATUS TODAY:\n${JSON.stringify(ankiCtx).slice(0, 2000)}` : '',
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
      reply: aiRes.text,
      modelUsed: aiRes.modelUsed,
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
