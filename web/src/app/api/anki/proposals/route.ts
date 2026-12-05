import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { isMissingAnkiTableError, stripHtml } from '@/lib/anki-utils';
import { AnkiProposal, StagedNewCardDraft } from '@/types/anki';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const status = req.nextUrl.searchParams.get('status') || 'all';
    let q = sb
      .from('anki_staged_proposals')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(60);

    if (status !== 'all') {
      q = q.eq('status', status);
    }

    const { data, error } = await q;
    if (error) {
      if (isMissingAnkiTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, proposals: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      needsMigration: false,
      proposals: (data || []) as AnkiProposal[],
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to load proposals';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      id?: string;
      decision?: 'approve' | 'reject';
      selectedCardIds?: number[];
      editedCards?: StagedNewCardDraft[];
      // Granular deck_audit approval controls:
      approvedEditNoteIds?: number[];
      unsuspendCardIds?: number[];
      suspendCardIds?: number[];
      suspendNoteTags?: Record<string, string>;
      deleteNoteIds?: number[];
      approvedNewCardIndices?: number[];
    };

    if (!body.id || !body.decision) {
      return NextResponse.json(
        { success: false, error: 'id and decision (approve|reject) are required.' },
        { status: 400 }
      );
    }

    const { data: proposal, error: pErr } = await sb
      .from('anki_staged_proposals')
      .select('*')
      .eq('id', body.id)
      .single();

    if (pErr || !proposal) {
      return NextResponse.json({ success: false, error: 'Proposal not found.' }, { status: 404 });
    }

    const typed = proposal as AnkiProposal;
    const nowIso = new Date().toISOString();

    if (body.decision === 'reject') {
      await sb
        .from('anki_staged_proposals')
        .update({ status: 'rejected', reviewed_at: nowIso })
        .eq('id', typed.id);
      return NextResponse.json({ success: true, status: 'rejected' });
    }

    // APPROVE -> Enqueue into anki_action_queue + optimistically update anki_cards
    let queuedCount = 0;

    if (typed.proposal_type === 'new_cards') {
      const cardsToAdd =
        Array.isArray(body.editedCards) && body.editedCards.length > 0
          ? body.editedCards
          : typed.payload?.cards || [];

      for (const card of cardsToAdd) {
        if (!card.front?.trim()) continue;
        const deckName = card.deckName || typed.deck_name || 'Schulich';
        const modelName = card.modelName || (/\{\{c\d+::/.test(card.front) ? 'Cloze' : 'Basic');
        const tags = Array.isArray(card.tags) ? card.tags : [];

        await sb.from('anki_action_queue').insert({
          action_type: 'add_note',
          payload: {
            deckName,
            modelName,
            front: card.front,
            back: card.back || '',
            extra: card.extra || '',
            tags,
            ...(card.slideImageUrl ? { slideImageUrl: card.slideImageUrl, slideLabel: card.slideLabel } : {}),
          },
          status: 'pending',
          source: 'approval_inbox',
        });

        const tempId = -(Math.floor(Date.now() % 1_000_000_000) + queuedCount + 1);
        await sb.from('anki_cards').upsert(
          {
            card_id: tempId,
            note_id: tempId,
            deck_name: deckName,
            model_name: modelName,
            ord: 0,
            front_html: card.front,
            back_html: card.back || card.extra || '',
            front_text: stripHtml(card.front),
            back_text: stripHtml(card.back || card.extra || ''),
            extra_text: stripHtml(card.extra || ''),
            fields_json: {
              Text: card.front,
              Front: card.front,
              Back: card.back || '',
              Extra: card.extra || '',
            },
            tags: [...tags, 'pending_anki_sync'],
            suspended: false,
            buried: false,
            queue: 0,
            card_type: 0,
            updated_at: nowIso,
          },
          { onConflict: 'card_id' }
        );
        queuedCount += 1;
      }
    } else if (
      typed.proposal_type === 'unsuspend_cards' ||
      typed.proposal_type === 'suspend_cards'
    ) {
      const ids =
        Array.isArray(body.selectedCardIds) && body.selectedCardIds.length > 0
          ? body.selectedCardIds
          : typed.payload?.cardIds ||
            (typed.payload?.matches || []).map((m) => m.cardId);
      const validIds = ids.map(Number).filter((n) => Number.isFinite(n) && n > 0);

      if (validIds.length > 0) {
        const isSuspending = typed.proposal_type === 'suspend_cards';
        await sb.from('anki_action_queue').insert({
          action_type: typed.proposal_type,
          payload: { cardIds: validIds },
          status: 'pending',
          source: 'approval_inbox',
        });

        await sb
          .from('anki_cards')
          .update({
            suspended: isSuspending,
            queue: isSuspending ? -1 : 0,
            updated_at: nowIso,
          })
          .in('card_id', validIds);

        queuedCount = validIds.length;
      }
    } else if (
      typed.proposal_type === 'deck_audit' ||
      typed.proposal_type === 'edit_cards' ||
      typed.proposal_type === 'delete_cards'
    ) {
      // 1. Apply approved card edits (with optional cropped slide JPEG upload via AnkiConnect storeMediaFile!)
      const allEdits = typed.payload?.edits || [];
      const approvedEditSet = Array.isArray(body.approvedEditNoteIds)
        ? new Set(body.approvedEditNoteIds.map(Number))
        : new Set(allEdits.map((e) => Number(e.noteId)));

      for (const ed of allEdits) {
        if (!approvedEditSet.has(Number(ed.noteId))) continue;
        await sb.from('anki_action_queue').insert({
          action_type: 'edit_note_full',
          payload: {
            noteId: ed.noteId,
            front: ed.afterFront,
            extra: ed.afterExtra,
            addTags: ed.addTags || 'edited',
            ...(ed.slideImageUrl
              ? {
                  slideImageUrl: ed.slideImageUrl,
                  slideLabel: ed.slideLabel || (ed.slideNumber ? `Slide ${ed.slideNumber}` : 'Lecture Slide'),
                }
              : {}),
          },
          status: 'pending',
          source: 'approval_inbox_audit',
        });
        await sb
          .from('anki_cards')
          .update({
            front_html: ed.afterFront,
            front_text: stripHtml(ed.afterFront),
            ...(ed.afterExtra ? { extra_text: stripHtml(ed.afterExtra) } : {}),
            updated_at: nowIso,
          })
          .eq('note_id', ed.noteId);
        queuedCount += 1;
      }

      // 1b. Apply approved matching suspended in-house cards to Unsuspend!
      const matchList = typed.payload?.matches || [];
      const unsuspendIds = Array.isArray(body.unsuspendCardIds)
        ? body.unsuspendCardIds.map(Number).filter((n) => n > 0)
        : matchList.map((m) => Number(m.cardId)).filter((n) => n > 0);

      if (unsuspendIds.length > 0) {
        await sb.from('anki_action_queue').insert({
          action_type: 'unsuspend_cards',
          payload: { cardIds: unsuspendIds },
          status: 'pending',
          source: 'approval_inbox_audit',
        });
        await sb
          .from('anki_cards')
          .update({ suspended: false, queue: 0, updated_at: nowIso })
          .in('card_id', unsuspendIds);
        queuedCount += unsuspendIds.length;
      }

      // 2. Apply outdated cards chosen for Tag + Suspend
      const outdatedList = typed.payload?.outdated || [];
      const suspendIds = Array.isArray(body.suspendCardIds)
        ? body.suspendCardIds.map(Number).filter((n) => n > 0)
        : outdatedList.filter((o) => o.defaultAction === 'suspend').map((o) => Number(o.cardId));

      if (suspendIds.length > 0) {
        const suspendNoteIds = outdatedList
          .filter((o) => suspendIds.includes(Number(o.cardId)))
          .map((o) => Number(o.noteId));
        const primaryTag =
          outdatedList.find((o) => suspendIds.includes(Number(o.cardId)))?.suggestedTag || 'not_this_year';
        await sb.from('anki_action_queue').insert({
          action_type: 'suspend_cards',
          payload: { cardIds: suspendIds, noteIds: suspendNoteIds, addTags: primaryTag },
          status: 'pending',
          source: 'approval_inbox_audit',
        });
        await sb
          .from('anki_cards')
          .update({ suspended: true, queue: -1, updated_at: nowIso })
          .in('card_id', suspendIds);
        queuedCount += suspendIds.length;
      }

      // 3. Apply outdated cards explicitly chosen for Permanent Deletion (backed up locally before delete!)
      const deleteIds = Array.isArray(body.deleteNoteIds)
        ? body.deleteNoteIds.map(Number).filter((n) => n > 0)
        : outdatedList.filter((o) => o.defaultAction === 'delete').map((o) => Number(o.noteId));

      if (deleteIds.length > 0) {
        await sb.from('anki_action_queue').insert({
          action_type: 'delete_notes',
          payload: { noteIds: deleteIds },
          status: 'pending',
          source: 'approval_inbox_audit',
        });
        await sb.from('anki_cards').delete().in('note_id', deleteIds);
        queuedCount += deleteIds.length;
      }

      // 4. Apply approved new missing gap cards (with optional slide JPEG attachment!)
      const allNew = typed.payload?.cards || [];
      const allowedNewIdx = Array.isArray(body.approvedNewCardIndices)
        ? new Set(body.approvedNewCardIndices.map(Number))
        : new Set(allNew.map((_, idx) => idx));

      for (let i = 0; i < allNew.length; i += 1) {
        if (!allowedNewIdx.has(i)) continue;
        const card = allNew[i];
        if (!card?.front?.trim()) continue;
        const deckName = card.deckName || typed.deck_name || 'Schulich';
        const modelName = card.modelName || (/\{\{c\d+::/.test(card.front) ? 'Cloze' : 'Basic');
        await sb.from('anki_action_queue').insert({
          action_type: 'add_note',
          payload: {
            deckName,
            modelName,
            front: card.front,
            back: card.back || '',
            extra: card.extra || '',
            tags: card.tags || ['new', 'gapfill'],
            ...(card.slideImageUrl
              ? { slideImageUrl: card.slideImageUrl, slideLabel: card.slideLabel }
              : {}),
          },
          status: 'pending',
          source: 'approval_inbox_audit',
        });
        queuedCount += 1;
      }
    }

    await sb
      .from('anki_staged_proposals')
      .update({ status: 'approved', reviewed_at: nowIso })
      .eq('id', typed.id);

    return NextResponse.json({
      success: true,
      status: 'approved',
      queuedCount,
      message: `Approved and queued ${queuedCount} item(s) to sync to Anki Desktop & AnkiWeb.`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Proposal review error';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
