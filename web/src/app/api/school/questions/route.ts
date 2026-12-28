import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  isMissingSchoolEngineTableError,
  parseGeminiJson,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  ACTIVE_COURSE_NAME,
  ACTIVE_SEMESTER_KEY,
  classifySchulichSession,
  isBlockInSemester,
} from '@/lib/schulich-curriculum';
import { QuestionSource, SchoolQuestion, SchoolQuestionAttempt } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({
        success: true,
        needsMigration: false,
        questions: [],
        attempts: {},
        weakSpots: [],
        errataQuestions: [],
      });
    }

    const sp = req.nextUrl.searchParams;
    const source = sp.get('source') || 'all';
    const topic = sp.get('topic') || 'all';
    const sessionId = sp.get('sessionId') || '';
    const semester = (sp.get('semester') || ACTIVE_SEMESTER_KEY).toLowerCase(); // 'winter-2027' (default) | 'fall-2026' | 'all'

    let qQuery = sb
      .from('school_questions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);
    if (source && source !== 'all') qQuery = qQuery.eq('source', source);
    if (topic && topic !== 'all') qQuery = qQuery.eq('topic', topic);
    if (sessionId) qQuery = qQuery.eq('session_id', sessionId);

    const [qRes, aRes, blocksRes, sessionsRes] = await Promise.all([
      qQuery,
      sb.from('school_question_attempts').select('*').limit(1000),
      semester !== 'all'
        ? sb.from('school_blocks').select('id, academic_year, short_code, name')
        : Promise.resolve({ data: [] }),
      semester !== 'all'
        ? sb.from('school_sessions').select('id, session_date, title').limit(1500)
        : Promise.resolve({ data: [] }),
    ]);

    if (qRes.error) {
      if (isMissingSchoolEngineTableError(qRes.error)) {
        return NextResponse.json({
          success: true,
          needsMigration: true,
          questions: [],
          attempts: {},
          weakSpots: [],
          errataQuestions: [],
        });
      }
      return NextResponse.json({ success: false, error: qRes.error.message }, { status: 500 });
    }

    let questions = (qRes.data || []) as SchoolQuestion[];
    if (semester === 'winter-2027' || semester === 'fall-2026') {
      const targetBlockIds = new Set<string>();
      for (const b of (blocksRes.data || []) as Array<{ id: string; academic_year?: string; short_code?: string; name?: string }>) {
        if (isBlockInSemester(b, semester)) targetBlockIds.add(b.id);
      }
      const sessionSemesterMap = new Map<string, string>();
      for (const s of (sessionsRes.data || []) as Array<{ id: string; session_date?: string; title?: string }>) {
        sessionSemesterMap.set(s.id, classifySchulichSession(s.session_date, s.title).semesterKey);
      }
      questions = questions.filter((q) => {
        if (q.session_id && sessionSemesterMap.has(q.session_id)) {
          return sessionSemesterMap.get(q.session_id) === semester;
        }
        if (q.block_id) {
          return targetBlockIds.has(q.block_id);
        }
        const cn = String(q.course_name || '').toLowerCase();
        const isFallName = /foundations\s+of\s+medicine|\bfom\b|block\s*[1-4]\b|heme|i&i/i.test(cn);
        return semester === 'winter-2027' ? !isFallName : isFallName;
      });
    }
    const attemptsById: Record<string, SchoolQuestionAttempt> = {};
    for (const att of (aRes.data || []) as SchoolQuestionAttempt[]) {
      attemptsById[att.question_id] = att;
    }

    // Aggregate topic accuracy for Weak Spots tab
    const topicMap = new Map<
      string,
      { topic: string; total: number; attempted: number; correct: number; missed: number; flagged: number }
    >();
    for (const q of questions) {
      const t = q.topic || 'General';
      const entry = topicMap.get(t) || { topic: t, total: 0, attempted: 0, correct: 0, missed: 0, flagged: 0 };
      entry.total += 1;
      const att = attemptsById[q.id];
      if (att) {
        if (att.picked && att.picked.length > 0) {
          entry.attempted += 1;
          if (att.is_correct) entry.correct += 1;
          else entry.missed += 1;
        }
        if (att.flagged) entry.flagged += 1;
      }
      topicMap.set(t, entry);
    }

    const weakSpots = Array.from(topicMap.values())
      .map((s) => ({
        ...s,
        accuracyPct: s.attempted > 0 ? Math.round((s.correct / s.attempted) * 100) : null,
      }))
      .sort((a, b) => {
        if (a.accuracyPct === null && b.accuracyPct === null) return b.total - a.total;
        if (a.accuracyPct === null) return 1;
        if (b.accuracyPct === null) return -1;
        return a.accuracyPct - b.accuracyPct || b.missed - a.missed;
      });

    const errataQuestions = questions.filter((q) => Boolean(q.errata && q.errata.trim()));

    return NextResponse.json({
      success: true,
      needsMigration: false,
      questions,
      attempts: attemptsById,
      weakSpots,
      errataQuestions,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load questions' },
      { status: 500 }
    );
  }
}

interface GeneratedQuestionRaw {
  topic?: string;
  objective?: string;
  num?: number;
  stem: string;
  intro_html?: string;
  opts: string[] | Array<[string, string]>;
  ans: string | string[];
  keyed?: boolean;
  why?: Record<string, string>;
  exp?: string;
  hint?: string;
  ref?: string;
  errata?: string;
  note?: string;
}

function normalizeOptions(opts: GeneratedQuestionRaw['opts']): Array<[string, string]> {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  if (!Array.isArray(opts)) return [];
  return opts.map((o, idx) => {
    if (Array.isArray(o) && o.length >= 2) {
      return [String(o[0]).trim().toUpperCase(), String(o[1]).trim()];
    }
    const str = String(o || '').trim();
    const m = str.match(/^([A-F])[.)]\s+([\s\S]+)$/);
    if (m) return [m[1].toUpperCase(), m[2].trim()];
    return [letters[idx] || String(idx + 1), str];
  });
}

function normalizeAnswerKeys(ans: GeneratedQuestionRaw['ans']): string[] {
  if (Array.isArray(ans)) return ans.map((a) => String(a).trim().toUpperCase()).filter(Boolean);
  if (typeof ans === 'string' && ans.trim()) {
    return ans
      .split(/[,\s]+/)
      .map((a) => a.trim().toUpperCase())
      .filter(Boolean);
  }
  return [];
}

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?:
        | 'attempt'
        | 'generate_oc'
        | 'generate_nbme'
        | 'parse_faculty_qbank'
        | 'ask_question_ai'
        | 'send_misses_to_anki';
      // attempt
      question_id?: string;
      picked?: string[];
      flagged?: boolean;
      strikethroughs?: string[];
      reset?: boolean;
      // generation / parsing
      session_id?: string | null;
      block_id?: string | null;
      course_name?: string;
      week_label?: string;
      topic?: string;
      source?: QuestionSource;
      raw_text?: string;
      count?: number;
      overrideModel?: string;
      allowArchive?: boolean;
      // ask_question_ai
      user_prompt?: string;
      submitted?: boolean;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      // send_misses_to_anki
      question_ids?: string[];
      target_deck?: string;
    };

    if (body.action === 'attempt') {
      if (!body.question_id) {
        return NextResponse.json({ success: false, error: 'question_id is required.' }, { status: 400 });
      }

      const [qRes, existingRes] = await Promise.all([
        sb.from('school_questions').select('answer_keys').eq('id', body.question_id).maybeSingle(),
        sb.from('school_question_attempts').select('*').eq('question_id', body.question_id).maybeSingle(),
      ]);

      const existing = existingRes.data as SchoolQuestionAttempt | null;
      if (body.reset) {
        await sb
          .from('school_question_attempts')
          .upsert(
            {
              question_id: body.question_id,
              picked: [],
              is_correct: false,
              tries: existing?.tries || 0,
              flagged: existing?.flagged || false,
              strikethroughs: [],
              last_attempted_at: new Date().toISOString(),
            },
            { onConflict: 'question_id' }
          );
        return NextResponse.json({ success: true, reset: true });
      }

      const nextPicked = body.picked !== undefined ? body.picked : existing?.picked || [];
      const ansKeys = ((qRes.data?.answer_keys as string[]) || []).map((k) => k.toUpperCase()).sort();
      const sortedPicked = [...nextPicked].map((k) => k.toUpperCase()).sort();
      const isCorrect =
        sortedPicked.length > 0 &&
        sortedPicked.length === ansKeys.length &&
        sortedPicked.every((k, i) => k === ansKeys[i]);

      const incrementTries = body.picked !== undefined && body.picked.length > 0;
      const { data: savedAtt, error: aErr } = await sb
        .from('school_question_attempts')
        .upsert(
          {
            question_id: body.question_id,
            picked: nextPicked,
            is_correct: sortedPicked.length > 0 ? isCorrect : Boolean(existing?.is_correct),
            tries: (existing?.tries || 0) + (incrementTries ? 1 : 0),
            flagged: body.flagged !== undefined ? body.flagged : Boolean(existing?.flagged),
            strikethroughs:
              body.strikethroughs !== undefined ? body.strikethroughs : existing?.strikethroughs || [],
            last_attempted_at: new Date().toISOString(),
          },
          { onConflict: 'question_id' }
        )
        .select('*')
        .single();

      if (aErr) {
        return NextResponse.json({ success: false, error: aErr.message }, { status: 500 });
      }
      return NextResponse.json({ success: true, attempt: savedAtt });
    }

    if (body.action === 'ask_question_ai') {
      if (!body.question_id || !body.user_prompt?.trim()) {
        return NextResponse.json({ success: false, error: 'question_id and user_prompt required.' }, { status: 400 });
      }
      const { data: q } = await sb.from('school_questions').select('*').eq('id', body.question_id).maybeSingle();
      if (!q) return NextResponse.json({ success: false, error: 'Question not found.' }, { status: 404 });

      const submitted = Boolean(body.submitted);
      const optsText = ((q.options_json as Array<[string, string]>) || [])
        .map(([l, t]) => `${l}. ${t}`)
        .join('\n');

      const sysInstruction = submitted
        ? `You are Kevin's Schulich Medicine tutor. The student has ALREADY submitted their answer. You may freely discuss the correct answer (${(q.answer_keys || []).join(', ')}), distractors, mechanism, and slide citation (${q.ref}). Keep answers crisp, high-yield, and medical-school accurate.`
        : `You are Kevin's Schulich Medicine tutor. CRITICAL SPOILER RULE: The student has NOT submitted their answer yet. NEVER reveal or leak which option letter is correct unless they explicitly ask you to spoil it! Give conceptual nudges, narrow down clinical reasoning, and guide them Socratically.`;

      const historyText = (body.history || [])
        .slice(-8)
        .map((h) => `${h.role === 'user' ? 'Student' : 'Tutor'}: ${h.text}`)
        .join('\n');

      const prompt = `QUESTION STEM:\n${q.stem}\n\nOPTIONS:\n${optsText}\n${
        submitted
          ? `\nCORRECT ANSWER: ${(q.answer_keys || []).join(', ')}\nEXPLANATION: ${q.explanation}\nOPTION RATIONALES: ${JSON.stringify(q.why_json)}\nERRATA: ${q.errata || 'None'}\nREF: ${q.ref}`
          : ''
      }\n\n${historyText ? `CONVERSATION SO FAR:\n${historyText}\n\n` : ''}STUDENT ASKS: ${body.user_prompt.trim()}`;

      const aiRes = await runGeminiInteraction({
        tier: 'in_app',
        systemInstruction: sysInstruction,
        input: prompt,
        temperature: 0.25,
      });

      return NextResponse.json({ success: true, reply: aiRes.text, modelUsed: aiRes.modelUsed });
    }

    if (body.action === 'send_misses_to_anki') {
      const qIds = Array.isArray(body.question_ids) ? body.question_ids : [];
      if (qIds.length === 0) {
        return NextResponse.json({ success: false, error: 'Provide question_ids to turn into Anki cards.' }, { status: 400 });
      }
      const { data: qs } = await sb.from('school_questions').select('*').in('id', qIds.slice(0, 15));
      if (!qs || qs.length === 0) {
        return NextResponse.json({ success: false, error: 'No matching questions found.' }, { status: 404 });
      }

      const summaryText = qs
        .map(
          (q, i) =>
            `${i + 1}. Topic: ${q.topic} | Ref: ${q.ref}\nStem: ${q.stem}\nCorrect: ${(q.answer_keys || []).join(', ')}\nRule: ${q.explanation}`
        )
        .join('\n\n');

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        input: `Turn these missed medical school practice questions into atomic high-yield Anki Cloze cards (1-2 cards per miss).
Rules:
- Use Cloze with a non-leaking question-style cue on EVERY cloze: {{c1::answer::cue?}} (<= 3 words hidden).
- Standalone fronts that make sense shuffled among thousands of cards.
- Put concise **Why** + **ELI5** + slide reference in "extra".
- Return ONLY raw JSON array: [{"front":"...","back":"","extra":"...","tags":["missed_qbank","..."]}]

MISSED QUESTIONS:
${summaryText}`,
        temperature: 0.2,
        jsonMode: true,
      });

      const cards = parseGeminiJson<Array<{ front: string; back?: string; extra?: string; tags?: string[] }>>(aiRes.text);
      const deckName = body.target_deck?.trim() || 'PoM1::Weak Spots';

      const { data: proposal, error: pErr } = await sb
        .from('anki_staged_proposals')
        .insert({
          proposal_type: 'new_cards',
          title: `Weak-Spot Anki Cards (${cards.length} cards from ${qs.length} missed Qs)`,
          source_label: 'Kevin-OS Weak Spots Engine',
          deck_name: deckName,
          reasoning: `Generated from missed Q-bank items: ${qs.map((q) => q.topic).slice(0, 4).join(', ')}`,
          payload: {
            cards: cards.map((c) => ({
              deckName,
              modelName: 'Cloze',
              front: c.front,
              back: c.back || '',
              extra: c.extra || '',
              tags: Array.from(new Set(['source::qbank_miss', 'new', ...(c.tags || [])])),
            })),
          },
          status: 'pending',
        })
        .select('*')
        .single();

      if (pErr) return NextResponse.json({ success: false, error: pErr.message }, { status: 500 });
      return NextResponse.json({
        success: true,
        proposal,
        cardCount: cards.length,
        message: `Staged ${cards.length} Weak-Spot Anki card(s) into your Anki Studio 1-Click Approval Inbox!`,
      });
    }

    // Question generation & faculty Q-bank parsing
    if (
      body.action === 'generate_oc' ||
      body.action === 'generate_nbme' ||
      body.action === 'parse_faculty_qbank'
    ) {
      let contextText = (body.raw_text || '').trim();
      let sessionTitle = body.topic || 'Schulich Session';
      let sessionCode = 'S00';
      let weekLabel = body.week_label || 'Week 1';
      let courseName = body.course_name || ACTIVE_COURSE_NAME;
      let resolvedBlockId = body.block_id || null;

      if (body.session_id) {
        const [sessRes, nbRes, matRes] = await Promise.all([
          sb.from('school_sessions').select('*').eq('id', body.session_id).maybeSingle(),
          sb.from('school_notebooks').select('ai_generated_json, user_notes_markdown').eq('session_id', body.session_id).maybeSingle(),
          sb.from('school_materials').select('extracted_text, file_name').eq('session_id', body.session_id),
        ]);
        if (sessRes.data) {
          const placement = classifySchulichSession(sessRes.data.session_date, sessRes.data.title);
          if (!body.allowArchive && placement.semesterKey === 'fall-2026') {
            return NextResponse.json(
              {
                success: false,
                error:
                  'This session belongs to Fall 2026 Archive. Practice question generation is scoped strictly to your current semester (Winter 2027 — Principles of Medicine).',
              },
              { status: 400 }
            );
          }
          sessionTitle = sessRes.data.title;
          sessionCode = sessRes.data.session_code || 'S01';
          if (sessRes.data.week_number) weekLabel = `Week ${sessRes.data.week_number}`;
          if (!resolvedBlockId && sessRes.data.block_id) resolvedBlockId = sessRes.data.block_id;
          if (!body.course_name || body.course_name === 'Foundations of Medicine') {
            courseName = ACTIVE_COURSE_NAME;
          }
        }
        if (!contextText) {
          const nbStr = nbRes.data?.user_notes_markdown
            ? String(nbRes.data.user_notes_markdown)
            : nbRes.data?.ai_generated_json
            ? JSON.stringify(nbRes.data.ai_generated_json)
            : '';
          const matStr = (matRes.data || []).map((m) => `${m.file_name}:\n${m.extracted_text || ''}`).join('\n\n');
          contextText = `${nbStr}\n\n${matStr}`.trim();
        }
      }

      if (!contextText) {
        return NextResponse.json(
          { success: false, error: 'Provide lecture materials, a session with notes/slides, or paste Q-bank text.' },
          { status: 400 }
        );
      }

      const desiredCount = Math.min(20, Math.max(3, body.count || (body.action === 'generate_oc' ? 12 : 10)));
      const qSource: QuestionSource =
        body.source ||
        (body.action === 'generate_oc'
          ? 'oc'
          : body.action === 'parse_faculty_qbank'
          ? 'prof'
          : 'nbme');

      let prompt = '';
      if (body.action === 'parse_faculty_qbank') {
        prompt = `Parse these Schulich / faculty practice questions VERBATIM and INDEPENDENTLY VERIFY every single answer key for accuracy.
RULES:
1. Keep stems and options verbatim (fix only PDF line-break artifacts). Keep original option order.
2. SOLVE every question independently yourself. If the provided key contradicts its own rationale, medical facts, or Schulich slides, set "ans" to the medically defensible letter AND write a clear explanation in "errata" (e.g. "Key says B, but rationale/slides confirm C because..."). NEVER silently alter a key without populating "errata"!
3. Write a crisp 1-line "why" for EVERY option starting with "Correct." or "Wrong.", plus a 2-sentence "exp" rule and spoiler-free "hint".
4. Return ONLY a raw JSON array:
[
  {
    "num": 1,
    "topic": "Short reused topic name",
    "stem": "Verbatim stem",
    "opts": [["A", "..."], ["B", "..."], ["C", "..."], ["D", "..."], ["E", "..."]],
    "ans": ["C"],
    "keyed": true,
    "why": {"A": "Wrong. ...", "B": "Wrong. ...", "C": "Correct. ...", "D": "Wrong. ...", "E": "Wrong. ..."},
    "exp": "2-sentence core clinical/mechanism rule",
    "hint": "Short nudge without leaking answer",
    "ref": "Lecture / slide reference if mentioned",
    "errata": ""
  }
]

SOURCE PRACTICE QUESTIONS:
${contextText.slice(0, 38000)}`;
      } else {
        const modeDesc =
          body.action === 'generate_oc'
            ? `Write ${desiredCount} Objective-Check multiple-choice questions (hard cap 20) directly testing EVERY verbatim learning objective and spoken Panopto exam signal (SKIP anything marked "not tested").`
            : `Write ${desiredCount} high-yield 2nd–4th order NBME / MCCQE-style clinical vignette questions testing diagnosis, pathophysiology, pharmacology, lab interpretation, and clinical next step.`;

        prompt = `${modeDesc}
SESSION: ${sessionTitle} (${weekLabel})
RULES:
1. Exactly 5 options A–E, one best answer, same-category distractors, NO "all/none of the above", spread correct letters evenly across A–E.
2. Strictly anchored to the Schulich slides/notes below. Cite the exact slide number in "ref" and inside "why".
3. Every option MUST have an entry in "why" starting with "Correct." or "Wrong.".
4. Return ONLY a raw JSON array:
[
  {
    "topic": "Short reused topic name",
    "objective": "Specific learning objective or exam signal tested",
    "stem": "Clinical vignette or application question",
    "opts": [["A", "..."], ["B", "..."], ["C", "..."], ["D", "..."], ["E", "..."]],
    "ans": ["B"],
    "why": {"A": "Wrong. ...", "B": "Correct. ...", "C": "Wrong. ...", "D": "Wrong. ...", "E": "Wrong. ..."},
    "exp": "2-sentence takeaway rule",
    "hint": "1-line spoiler-free nudge",
    "ref": "${sessionCode} Slide X"
  }
]

SCHULICH SOURCE CONTENT:
${contextText.slice(0, 38000)}`;
      }

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.25,
        jsonMode: true,
      });

      const parsed = parseGeminiJson<GeneratedQuestionRaw[]>(aiRes.text);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return NextResponse.json({ success: false, error: 'Model returned no valid questions.' }, { status: 500 });
      }

      const prefix = `${courseName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'MED'}-${qSource.toUpperCase()}-${sessionCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'GEN'}`;
      const rows = parsed
        .filter((q) => q && typeof q.stem === 'string' && q.stem.trim().length > 10)
        .map((q, idx) => {
          const opts = normalizeOptions(q.opts);
          const ansKeys = normalizeAnswerKeys(q.ans);
          const stableHash = crypto
            .createHash('sha1')
            .update(`${prefix}|${q.num || idx + 1}|${q.stem.slice(0, 120)}`)
            .digest('hex')
            .slice(0, 6)
            .toUpperCase();
          return {
            id: `${prefix}-${q.num || idx + 1}-${stableHash}`,
            block_id: resolvedBlockId,
            session_id: body.session_id || null,
            course_name: courseName,
            week_label: weekLabel,
            source: qSource,
            question_num: q.num || idx + 1,
            topic: (q.topic || body.topic || sessionTitle).slice(0, 80),
            objective: q.objective || '',
            stem: q.stem.trim(),
            intro_html: q.intro_html || '',
            options_json: opts,
            answer_keys: ansKeys.length > 0 ? ansKeys : ['A'],
            keyed: q.keyed !== false,
            why_json: q.why || {},
            explanation: q.exp || '',
            hint: q.hint || '',
            ref: q.ref || `${sessionCode}`,
            images_json: [],
            errata: q.errata || '',
            note: q.note || '',
            updated_at: new Date().toISOString(),
          };
        });

      const { data: inserted, error: insErr } = await sb
        .from('school_questions')
        .upsert(rows, { onConflict: 'id' })
        .select('*');

      if (insErr) {
        return NextResponse.json({ success: false, error: insErr.message }, { status: 500 });
      }

      if (body.session_id && body.action === 'generate_oc') {
        const { data: sRow } = await sb.from('school_sessions').select('status_flags').eq('id', body.session_id).maybeSingle();
        await sb
          .from('school_sessions')
          .update({
            status_flags: { ...(sRow?.status_flags || {}), oc_ready: true },
            updated_at: new Date().toISOString(),
          })
          .eq('id', body.session_id);
      }

      const errataCount = rows.filter((r) => Boolean(r.errata)).length;

      return NextResponse.json({
        success: true,
        count: inserted?.length || rows.length,
        errataCount,
        modelUsed: aiRes.modelUsed,
        questions: inserted || rows,
      });
    }

    return NextResponse.json({ success: false, error: 'Unsupported action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Question API failed' },
      { status: 500 }
    );
  }
}
