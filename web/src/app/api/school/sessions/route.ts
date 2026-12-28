import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { isMissingSchoolEngineTableError } from '@/lib/gemini-client';
import { CurriculumSessionCategory, SchoolBlock, SchoolEvent, SchoolSession } from '@/types/school';
import { GET as fetchElentraGet } from '@/app/api/school/fetch/route';
import { POST as completeTaskPost } from '@/app/api/tasks/complete/route';
import {
  SCHULICH_2026_2027_BLOCKS,
  classifySchulichSession,
  extractElentraModuleMinutes,
  isAnatomySession,
  isOnlineModuleSession,
  isTimedAnatomyModule,
  sessionMatchesCategoryFilter,
} from '@/lib/schulich-curriculum';
import {
  loadSemesterGdocStore,
  resolveTargetDocAndTab,
} from '@/lib/google-docs-school';

function sanitizeCustomTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item || '')
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 20);
}

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function inferSchulichCategory(summary: string, baseCategory?: string): CurriculumSessionCategory {
  const s = summary.toLowerCase();
  if (/\bdssg\b|case of the week|\bcotw\b|\bcow\b|small group/i.test(s)) return 'dssg';
  if (/\bisgl\b/i.test(s)) return 'isgl';
  // Timed sessions with minutes in brackets (e.g. "(118 minutes) Anatomy of the Heart and Mediastinum")
  // are Online Modules (and timed Anatomy modules also get auto-tagged #Anatomy so they belong to both!)
  if (baseCategory === 'module' || extractElentraModuleMinutes(summary) !== null) return 'module';
  if (/\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(s)) return 'anatomy';
  if (/clinical skills|\bcs1\b|\bcs2\b|\btosce\b|\bosce\b|interview|pocus/i.test(s)) return 'clinical_skills';
  if (/reading|pre-?read/i.test(s)) return 'reading';
  if (/quiz|practice|jeopardy|review session|consolidation|progress\s*test|summative|integrated\s*assessment|readiness\s*assessment/i.test(s)) {
    return 'practice';
  }
  if (baseCategory === 'assignment' || /\bassignment\b|\bdue:/i.test(s) || /\bdue\b/i.test(s)) return 'assignment';
  return 'lecture';
}

function extractFirstUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s<>"')]+/i);
  return m ? m[0] : '';
}

function extractObjectivesFromDescription(desc: string): string[] {
  const clean = String(desc || '').replace(/\r\n/g, '\n');
  const idx = clean.search(/students will be able to:?/i);
  if (idx === -1) return [];
  const after = clean.slice(idx).replace(/^[^\n]*\n?/, '');
  return after
    .split('\n')
    .map((l) => l.replace(/^[\t\s•\-*]+/, '').trim())
    .filter(
      (l) =>
        l.length >= 12 &&
        l.length <= 240 &&
        !/^click here|^----|^\.\.\./i.test(l)
    )
    .slice(0, 12);
}

async function fetchAllSchoolSessions(sb: NonNullable<typeof supabaseAdmin>) {
  const allRows: SchoolSession[] = [];
  const pageSize = 500;
  for (let from = 0; from < 3000; from += pageSize) {
    const { data, error } = await sb
      .from('school_sessions')
      .select('*')
      .order('session_date', { ascending: true })
      .order('title', { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      return { data: null as SchoolSession[] | null, error };
    }
    const batch = (data || []) as SchoolSession[];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: allRows, error: null };
}

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({
        success: true,
        needsMigration: false,
        sessions: [],
        blocks: [],
        semesterCounts: { 'winter-2027': 0, 'fall-2026': 0, other: 0, all: 0 },
      });
    }

    const sp = req.nextUrl.searchParams;
    const semesterFilter = (sp.get('semester') || 'all').toLowerCase(); // winter-2027 | fall-2026 | all
    const blockIdFilter = sp.get('blockId') || '';
    const blockCodeFilter = (sp.get('blockCode') || '').toLowerCase();
    const categoryFilter = sp.get('category') || '';
    const weekFilter = sp.get('week') ? parseInt(sp.get('week')!, 10) : null;
    const startDate = sp.get('startDate') || '';
    const endDate = sp.get('endDate') || '';
    const q = (sp.get('q') || '').trim().toLowerCase();

    const [sessionsRes, blocksRes, matsRes, nbRes, gdocStore] = await Promise.all([
      fetchAllSchoolSessions(sb),
      sb
        .from('school_blocks')
        .select('*')
        .order('start_date', { ascending: true }),
      sb
        .from('school_materials')
        .select('session_id')
        .not('session_id', 'is', null)
        .limit(2500),
      sb
        .from('school_notebooks')
        .select('session_id, md_mirror_path')
        .not('session_id', 'is', null)
        .limit(2000),
      loadSemesterGdocStore().catch(() => ({ bySemester: {} as Record<string, never> })),
    ]);

    if (sessionsRes.error) {
      if (isMissingSchoolEngineTableError(sessionsRes.error)) {
        return NextResponse.json({
          success: true,
          needsMigration: true,
          sessions: [],
          blocks: [],
          semesterCounts: { 'winter-2027': 0, 'fall-2026': 0, other: 0, all: 0 },
        });
      }
      return NextResponse.json({ success: false, error: sessionsRes.error.message }, { status: 500 });
    }

    const blocks = (blocksRes.data || []) as SchoolBlock[];
    const blockById = new Map<string, SchoolBlock>();
    for (const b of blocks) blockById.set(b.id, b);

    const materialCounts = new Map<string, number>();
    for (const m of (matsRes.data || []) as Array<{ session_id?: string | null }>) {
      if (m.session_id) {
        materialCounts.set(m.session_id, (materialCounts.get(m.session_id) || 0) + 1);
      }
    }

    const gdocUrlBySession = new Map<string, string>();
    for (const nb of (nbRes.data || []) as Array<{ session_id?: string | null; md_mirror_path?: string | null }>) {
      if (nb.session_id && nb.md_mirror_path && /^https?:\/\//i.test(nb.md_mirror_path)) {
        gdocUrlBySession.set(nb.session_id, nb.md_mirror_path);
      }
    }

    const semesterCounts = { 'winter-2027': 0, 'fall-2026': 0, other: 0, all: 0 };

    const hydrated: SchoolSession[] = (sessionsRes.data || []).map((s) => {
      const placement = classifySchulichSession(s.session_date, s.title);
      const dbBlock = s.block_id ? blockById.get(s.block_id) : undefined;

      // Prefer canonical curriculum placement for consistent Semester -> Block -> Week grouping
      const effectiveSemesterKey = placement.semesterKey;
      semesterCounts[effectiveSemesterKey] += 1;
      semesterCounts.all += 1;

      const uidStr = String(s.elentra_uid || '');
      const isSpecialHub = uidStr.startsWith('dedicated:') || uidStr.startsWith('ptreview:');
      const effectiveWeek = isSpecialHub
        ? 0
        : typeof s.week_number === 'number' && s.week_number > 0
        ? s.week_number
        : placement.semesterWeekNumber;

      let customTags = sanitizeCustomTags(
        (s.status_flags as { custom_tags?: unknown } | null)?.custom_tags
      );
      if (
        isTimedAnatomyModule({ title: s.title, category: s.category, tags: customTags, elentra_uid: s.elentra_uid }) &&
        !customTags.some((t) => t.toLowerCase() === 'anatomy')
      ) {
        customTags = sanitizeCustomTags([...customTags, 'Anatomy']);
      }

      let gdocUrl = gdocUrlBySession.get(s.id) || '';
      if (!gdocUrl && (effectiveSemesterKey === 'winter-2027' || effectiveSemesterKey === 'fall-2026')) {
        const semCfg = gdocStore?.bySemester?.[effectiveSemesterKey];
        if (semCfg) {
          const resolved = resolveTargetDocAndTab(
            semCfg,
            dbBlock?.short_code || placement.blockShortCode,
            effectiveWeek,
            s
          );
          if (resolved?.tabUrl) gdocUrl = resolved.tabUrl;
        }
      }

      return {
        ...s,
        week_number: effectiveWeek,
        semester_key: effectiveSemesterKey,
        academic_year: dbBlock?.academic_year || placement.academicYearLabel,
        block_name: dbBlock?.name || placement.blockName,
        block_short_code: dbBlock?.short_code || placement.blockShortCode,
        block_week_number: placement.blockWeekNumber,
        week_monday: placement.weekMonday,
        week_range_label: placement.weekRangeLabel,
        material_count: materialCounts.get(s.id) || 0,
        tags: customTags,
        gdoc_url: gdocUrl,
      };
    });

    let filtered = hydrated;
    if (semesterFilter && semesterFilter !== 'all') {
      filtered = filtered.filter((s) => s.semester_key === semesterFilter);
    }
    if (blockIdFilter) {
      filtered = filtered.filter((s) => s.block_id === blockIdFilter);
    }
    if (blockCodeFilter && blockCodeFilter !== 'all') {
      filtered = filtered.filter(
        (s) => (s.block_short_code || '').toLowerCase() === blockCodeFilter
      );
    }
    if (categoryFilter && categoryFilter !== 'all') {
      filtered = filtered.filter((s) => sessionMatchesCategoryFilter(s, categoryFilter));
    }
    if (weekFilter && Number.isFinite(weekFilter)) {
      filtered = filtered.filter((s) => s.week_number === weekFilter);
    }
    if (startDate) {
      filtered = filtered.filter((s) => (s.session_date || '') >= startDate);
    }
    if (endDate) {
      filtered = filtered.filter((s) => (s.session_date || '') <= endDate);
    }
    if (q) {
      filtered = filtered.filter((s) =>
        `${s.title} ${s.session_code} ${s.lecturer} ${s.category} ${s.block_name || ''} week ${s.week_number || ''} ${(s.tags || []).join(' ')}`
          .toLowerCase()
          .includes(q)
      );
    }

    return NextResponse.json({
      success: true,
      needsMigration: false,
      totalCount: filtered.length,
      semesterCounts,
      blocks,
      sessions: filtered,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load sessions' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?: 'sync_from_elentra' | 'upsert';
      block_id?: string | null;
      startDate?: string;
      endDate?: string;
      session?: {
        id?: string;
        block_id?: string | null;
        elentra_uid?: string | null;
        session_code?: string;
        week_number?: number | null;
        title: string;
        category?: CurriculumSessionCategory;
        lecturer?: string;
        session_date?: string | null;
        duration_mins?: number;
        elentra_url?: string;
        panopto_url?: string;
        panopto_delivery_id?: string;
        objectives?: string[];
        mcc_presentations?: string[];
        anki_deck_name?: string;
        status_flags?: Record<string, unknown>;
        tags?: string[];
      };
    };

    if (body.action === 'sync_from_elentra') {
      const icsRes = await fetchElentraGet(new NextRequest('http://localhost:3000/api/school/fetch'));
      const icsData = await icsRes.json();
      const events: SchoolEvent[] = Array.isArray(icsData?.events) ? icsData.events : [];

      // 1. Ensure all canonical Fall 2026 + Winter 2027 Schulich blocks exist in school_blocks
      const blockUpsertPayload = SCHULICH_2026_2027_BLOCKS.map((b) => ({
        academic_year: b.academicYearLabel,
        name: b.name,
        short_code: b.shortCode,
        folder_subpath: b.folderSubpath,
        start_date: b.startDate,
        end_date: b.endDate,
        is_active: b.isActiveDefault,
        anki_base_deck: b.ankiBaseDeck,
        exam_dates: b.examDates.map((ex) => ({ name: ex.label, date: ex.date })),
        updated_at: new Date().toISOString(),
      }));

      const { data: upsertedBlocks, error: blkErr } = await sb
        .from('school_blocks')
        .upsert(blockUpsertPayload, { onConflict: 'academic_year,name' })
        .select('*');

      if (blkErr) {
        if (isMissingSchoolEngineTableError(blkErr)) {
          return NextResponse.json({
            success: false,
            needsMigration: true,
            error: 'Run add_med_school_study_engine.sql migration first.',
          });
        }
        return NextResponse.json({ success: false, error: blkErr.message }, { status: 500 });
      }

      const blockIdByKey = new Map<string, string>();
      for (const b of (upsertedBlocks || []) as SchoolBlock[]) {
        blockIdByKey.set(`${b.academic_year}|${b.name}`, b.id);
      }

      const filtered = events.filter((ev) => {
        const dStr = String(ev.dateObj || '').slice(0, 10);
        if (body.startDate && dStr < body.startDate) return false;
        if (body.endDate && dStr > body.endDate) return false;
        return true;
      });

      // Track sequential numbering per block+week so session codes look crisp (e.g. CARDIO-W01-01)
      const seqByBlockWeek = new Map<string, number>();
      let fallCount = 0;
      let winterCount = 0;

      // Fetch existing custom elentra_url / panopto_url / status_flags values so syncing the iCal feed NEVER clobbers
      // a manually linked Rise 360 /object/ URL, discovered Panopto Viewer.aspx URL, or custom tags/completion!
      const existingUrlMap = new Map<
        string,
        { elentra_url: string; panopto_url: string; status_flags: Record<string, unknown> }
      >();
      let exOffset = 0;
      while (true) {
        const { data: exRows } = await sb
          .from('school_sessions')
          .select('elentra_uid, elentra_url, panopto_url, status_flags')
          .not('elentra_uid', 'is', null)
          .range(exOffset, exOffset + 999);
        if (!exRows || exRows.length === 0) break;
        for (const r of exRows) {
          if (r.elentra_uid) {
            existingUrlMap.set(String(r.elentra_uid), {
              elentra_url: String(r.elentra_url || ''),
              panopto_url: String(r.panopto_url || ''),
              status_flags:
                r.status_flags && typeof r.status_flags === 'object'
                  ? (r.status_flags as Record<string, unknown>)
                  : {},
            });
          }
        }
        if (exRows.length < 1000) break;
        exOffset += 1000;
      }

      const rows = filtered.map((ev) => {
        const cleanDate = String(ev.dateObj || '').slice(0, 10);
        const placement = classifySchulichSession(cleanDate, ev.summary);
        const matchedBlockId =
          blockIdByKey.get(`${placement.academicYearLabel}|${placement.blockName}`) ||
          body.block_id ||
          null;

        if (placement.semesterKey === 'fall-2026') fallCount += 1;
        else if (placement.semesterKey === 'winter-2027') winterCount += 1;

        const seqKey = `${placement.blockShortCode}-W${placement.semesterWeekNumber}`;
        const seqNum = (seqByBlockWeek.get(seqKey) || 0) + 1;
        seqByBlockWeek.set(seqKey, seqNum);

        const descUrl = extractFirstUrl(ev.description || '');
        const directEventUrl = (ev.url || '').trim();
        const isPanopto = /panopto/i.test(descUrl);
        const modMins = extractElentraModuleMinutes(ev.summary);
        const objectives = extractObjectivesFromDescription(ev.description || '');
        const prev = existingUrlMap.get(String(ev.uid || ''));
        const hasCustomElentra = Boolean(
          prev?.elentra_url && /\/object\/|resource_files|rise\.articulate/i.test(prev.elentra_url)
        );
        const cleanTitle = ev.summary.replace(/\\,/g, ',').trim();
        const inferredCategory = inferSchulichCategory(ev.summary, ev.category);
        const prevTags = sanitizeCustomTags(prev?.status_flags?.custom_tags);
        const needsAnatomyTag =
          modMins !== null &&
          isAnatomySession({ title: cleanTitle, category: inferredCategory, tags: prevTags }) &&
          !prevTags.some((t) => t.toLowerCase() === 'anatomy');

        return {
          block_id: matchedBlockId,
          elentra_uid: ev.uid,
          session_code: `${placement.blockShortCode.toUpperCase()}-W${String(placement.semesterWeekNumber).padStart(2, '0')}-${String(seqNum).padStart(2, '0')}`,
          week_number: placement.semesterWeekNumber,
          title: cleanTitle,
          category: inferredCategory,
          session_date: cleanDate,
          duration_mins: modMins ?? ev.duration ?? 60,
          elentra_url: hasCustomElentra
            ? prev!.elentra_url
            : directEventUrl || (!isPanopto ? descUrl : '') || prev?.elentra_url || '',
          panopto_url: prev?.panopto_url || (isPanopto ? descUrl : ''),
          ...(objectives.length > 0 ? { objectives } : {}),
          ...(needsAnatomyTag
            ? {
                status_flags: {
                  ...(prev?.status_flags || {}),
                  custom_tags: sanitizeCustomTags([...prevTags, 'Anatomy']),
                },
              }
            : {}),
          updated_at: new Date().toISOString(),
        };
      });

      let upserted = 0;
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        const { error } = await sb
          .from('school_sessions')
          .upsert(chunk, { onConflict: 'elentra_uid' });
        if (error) {
          if (isMissingSchoolEngineTableError(error)) {
            return NextResponse.json({
              success: false,
              needsMigration: true,
              error: 'Run add_med_school_study_engine.sql migration first.',
            });
          }
          return NextResponse.json({ success: false, error: error.message }, { status: 500 });
        }
        upserted += chunk.length;
      }

      return NextResponse.json({
        success: true,
        syncedCount: upserted,
        fallCount,
        winterCount,
        blocksCount: (upsertedBlocks || []).length,
        message: `Synced all ${upserted} Schulich sessions (${winterCount} Winter 2027 across Cardio/Resp/GI/GU + ${fallCount} Fall 2026 across FoM/Heme/I&I) with full Block & Week labels!`,
      });
    }

    const s = body.session;
    if (!s?.title?.trim()) {
      return NextResponse.json({ success: false, error: 'Session title is required.' }, { status: 400 });
    }

    const placement = classifySchulichSession(s.session_date, s.title);
    const modMins = extractElentraModuleMinutes(s.title);

    const resolvedCat = s.category || inferSchulichCategory(s.title);
    const baseTags = s.tags !== undefined ? sanitizeCustomTags(s.tags) : [];
    const autoAnatomyTag =
      modMins !== null &&
      isAnatomySession({ title: s.title, category: resolvedCat, tags: baseTags }) &&
      !baseTags.some((t) => t.toLowerCase() === 'anatomy');
    const cleanTags =
      s.tags !== undefined || autoAnatomyTag
        ? sanitizeCustomTags([...baseTags, ...(autoAnatomyTag ? ['Anatomy'] : [])])
        : undefined;
    const mergedStatusFlags =
      s.status_flags || cleanTags !== undefined
        ? {
            ...(s.status_flags || {}),
            ...(cleanTags !== undefined ? { custom_tags: cleanTags } : {}),
          }
        : undefined;

    const payload = {
      ...(s.id ? { id: s.id } : {}),
      block_id: s.block_id ?? body.block_id ?? null,
      elentra_uid: s.elentra_uid || null,
      session_code: s.session_code || `${placement.blockShortCode.toUpperCase()}-W${String(placement.semesterWeekNumber).padStart(2, '0')}`,
      week_number: s.week_number ?? placement.semesterWeekNumber,
      title: s.title.trim(),
      category: resolvedCat,
      lecturer: s.lecturer || '',
      session_date: s.session_date || null,
      duration_mins: s.duration_mins || modMins || 60,
      elentra_url: s.elentra_url || '',
      panopto_url: s.panopto_url || '',
      panopto_delivery_id: s.panopto_delivery_id || '',
      objectives: s.objectives || [],
      mcc_presentations: s.mcc_presentations || [],
      anki_deck_name: s.anki_deck_name || '',
      ...(mergedStatusFlags ? { status_flags: mergedStatusFlags } : {}),
      updated_at: new Date().toISOString(),
    };

    const query = s.elentra_uid
      ? sb.from('school_sessions').upsert(payload, { onConflict: 'elentra_uid' })
      : s.id
      ? sb.from('school_sessions').upsert(payload, { onConflict: 'id' })
      : sb.from('school_sessions').insert(payload);

    const { data, error } = await query.select('*').single();

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      session: {
        ...data,
        tags: sanitizeCustomTags((data?.status_flags as { custom_tags?: unknown } | null)?.custom_tags),
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save session' },
      { status: 500 }
    );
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
      title?: string;
      category?: CurriculumSessionCategory;
      block_id?: string | null;
      week_number?: number | null;
      session_date?: string | null;
      status_flags?: Record<string, unknown>;
      tags?: string[];
      syncGoogleTask?: boolean;
      panopto_url?: string;
      panopto_delivery_id?: string;
      elentra_url?: string;
      objectives?: string[];
      mcc_presentations?: string[];
      anki_deck_name?: string;
    };

    if (!body.id) {
      return NextResponse.json({ success: false, error: 'Session id is required.' }, { status: 400 });
    }

    const { data: existing } = await sb
      .from('school_sessions')
      .select('status_flags, title, elentra_uid, category')
      .eq('id', body.id)
      .maybeSingle();

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.status_flags || body.tags !== undefined) {
      const nextTags =
        body.tags !== undefined ? sanitizeCustomTags(body.tags) : undefined;
      patch.status_flags = {
        ...(existing?.status_flags || {}),
        ...(body.status_flags || {}),
        ...(nextTags !== undefined ? { custom_tags: nextTags } : {}),
      };
    }
    if (body.title !== undefined && body.title.trim()) patch.title = body.title.trim();
    if (body.category !== undefined) patch.category = body.category;
    if (body.block_id !== undefined) patch.block_id = body.block_id;
    if (body.week_number !== undefined) patch.week_number = body.week_number;
    if (body.session_date !== undefined) patch.session_date = body.session_date;
    if (body.panopto_url !== undefined) patch.panopto_url = body.panopto_url;
    if (body.panopto_delivery_id !== undefined) patch.panopto_delivery_id = body.panopto_delivery_id;
    if (body.elentra_url !== undefined) patch.elentra_url = body.elentra_url;
    if (body.objectives !== undefined) patch.objectives = body.objectives;
    if (body.mcc_presentations !== undefined) patch.mcc_presentations = body.mcc_presentations;
    if (body.anki_deck_name !== undefined) patch.anki_deck_name = body.anki_deck_name;

    const { data, error } = await sb
      .from('school_sessions')
      .update(patch)
      .eq('id', body.id)
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    // Auto-complete linked Google Task + Google Calendar [Task] timeblock + Kevin-OS Homepage tasks + school_items!
    let taskSync: {
      synced: boolean;
      googleTaskPatched: boolean;
      calendarPatched: boolean;
    } | null = null;

    if (
      body.syncGoogleTask !== false &&
      body.status_flags &&
      typeof body.status_flags.completed === 'boolean' &&
      data?.title
    ) {
      const isDone = Boolean(body.status_flags.completed);
      try {
        // 1. Update school_items directly by elentra_uid (preserving existing scheduled_date/time!)
        if (data.elentra_uid) {
          const { data: existingItem } = await sb
            .from('school_items')
            .select('uid')
            .eq('uid', data.elentra_uid)
            .maybeSingle();
          if (existingItem?.uid) {
            await sb
              .from('school_items')
              .update({ is_completed: isDone, updated_at: new Date().toISOString() })
              .eq('uid', data.elentra_uid);
          } else {
            await sb.from('school_items').insert({
              uid: data.elentra_uid,
              title: data.title,
              category:
                isOnlineModuleSession(data)
                  ? 'module'
                  : data.category === 'assignment' || data.category === 'dssg' || data.category === 'isgl'
                  ? 'assignment'
                  : 'class',
              is_completed: isDone,
              is_scheduled: false,
              updated_at: new Date().toISOString(),
            });
          }
        }

        // 2. Invoke /api/tasks/complete to check off the Google Task, Google Calendar [Task] timeblock, & Kevin-OS Homepage tasks!
        const completeReq = new NextRequest('http://localhost:3000/api/tasks/complete', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: data.title,
            calendar_name: 'School',
            completed: isDone,
            skipSessionMirror: true,
          }),
        });
        const tcRes = await completeTaskPost(completeReq);
        const tcJson = await tcRes.json().catch(() => null);
        taskSync = {
          synced: Boolean(tcRes.ok && tcJson?.success),
          googleTaskPatched: Boolean(tcJson?.patched),
          calendarPatched: Boolean(tcJson?.calendarPatched),
        };
      } catch {
        taskSync = { synced: false, googleTaskPatched: false, calendarPatched: false };
      }
    }

    return NextResponse.json({
      success: true,
      session: {
        ...data,
        tags: sanitizeCustomTags((data?.status_flags as { custom_tags?: unknown } | null)?.custom_tags),
      },
      taskSync,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update session' },
      { status: 500 }
    );
  }
}
