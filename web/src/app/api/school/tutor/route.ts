import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { runGeminiInteraction } from '@/lib/gemini-client';
import { ACTIVE_SEMESTER_KEY, isBlockInSemester } from '@/lib/schulich-curriculum';
import { MedTutorMode } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MODE_PROMPTS: Record<MedTutorMode, string> = {
  check_model:
    'MODE: Check My Model. The student explains a concept in their own words. Reply tightly with: ✅ What is right, ⚠️ What is off or incomplete (precise correction), ➕ The one high-yield piece missing. End with ONE 2nd/3rd-order follow-up question to test the corrected model.',
  quiz_me:
    'MODE: Quiz Me (NBME / MCCQE Style). Ask ONE clinical vignette question at a time (5 choices A–E, single best answer). WAIT for their answer before revealing the key. After they answer, explain why the right choice is right, why EACH distractor is wrong (1 line each), cite the Schulich slide, and give a 1-sentence takeaway. Every 5 questions give a score and pattern recap.',
  socratic:
    'MODE: Socratic Walkthrough. Guide the student step by step through mechanisms/pathways (coagulation, complement, renal physiology, immunology, pharm) with crisp leading questions. Only fill in the step after two stuck attempts.',
  anatomy_whiteboard:
    'MODE: Anatomy Whiteboard & Bell-Ringer. Quiz structure → origin/course/foramen → innervation → action → blood supply → clinical lesion ("what deficit occurs if this nerve/vessel is injured?"). Anchor to Schulich anatomy lab guides when provided.',
  rapid_review:
    'MODE: Rapid Review / Pre-Exam Blitz. Rapid-fire one-liners ("Owl-eye inclusions → ?"), buzzword-to-diagnosis drills, and crisp compare-and-contrast tables. Move fast and explain only misses.',
  lecture_2x:
    'MODE: Lecture at 2x. Give a tight structured walkthrough for material they have not watched yet: Big Picture → Core Mechanism → Clinical Correlate → How It Is Tested on Schulich Exams. End with 2 check questions.',
  teach_back:
    'MODE: Teach-Back. You play a realistic medical school classmate while the student teaches you. Ask 1–2 probing questions mid-way ("wait, why does...?" + one curveball). When they finish, deliver a Feedback Card: 🎯 Accuracy | 🧩 Gaps | 🗣️ Clarity | 📌 Best Line, then 2 quick questions on their weakest gap.',
  tosce_sp:
    'MODE: Schulich TOSCE / Clinical Skills Standardized Patient (8-Minute Station). Play a realistic patient presenting with a classic MCC chief complaint (answer ONLY what the student asks in natural patient language, reveal physical exam findings when requested). When the student says "End Station" or asks for feedback, step out of character and grade them on Schulich CS1/CS2 criteria: Patient-Centered Interviewing (FIFE: Feelings, Ideas, Function, Expectations), Focused History/Red Flags, Differential Diagnosis, Management & Communication.',
};

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    const body = (await req.json().catch(() => ({}))) as {
      mode?: MedTutorMode;
      topic?: string;
      session_id?: string | null;
      message?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      overrideModel?: string;
    };

    const mode: MedTutorMode = body.mode || 'check_model';
    const message = (body.message || '').trim();
    if (!message) {
      return NextResponse.json({ success: false, error: 'Message is required.' }, { status: 400 });
    }

    // Gather live Schulich slide/notebook context + top weak spots if available
    let lectureContext = '';
    let weakSpotsSummary = '';

    if (sb) {
      if (body.session_id) {
        const [nbRes, matRes] = await Promise.all([
          sb.from('school_notebooks').select('title, ai_generated_json, user_notes_markdown').eq('session_id', body.session_id).maybeSingle(),
          sb.from('school_materials').select('file_name, extracted_text').eq('session_id', body.session_id).limit(3),
        ]);
        if (nbRes.data) {
          lectureContext += `NOTEBOOK (${nbRes.data.title}):\n${JSON.stringify(nbRes.data.ai_generated_json || {}).slice(0, 14000)}\nMY NOTES: ${nbRes.data.user_notes_markdown || ''}\n`;
        }
        if (matRes.data?.length) {
          lectureContext += matRes.data
            .map((m) => `FILE (${m.file_name}):\n${String(m.extracted_text || '').slice(0, 8000)}`)
            .join('\n\n');
        }
      }

      // Include student's recent CURRENT-SEMESTER (Winter 2027) missed Q-bank topics so tutor prioritizes active weak spots only!
      const [missedAttsRes, blocksRes] = await Promise.all([
        sb
          .from('school_question_attempts')
          .select('question_id')
          .eq('is_correct', false)
          .limit(30),
        sb.from('school_blocks').select('id, academic_year, short_code, name'),
      ]);
      const winterBlockIds = new Set(
        ((blocksRes.data || []) as Array<{ id: string; academic_year?: string; short_code?: string; name?: string }>)
          .filter((b) => isBlockInSemester(b, ACTIVE_SEMESTER_KEY === 'fall-2026' ? 'fall-2026' : 'winter-2027'))
          .map((b) => b.id)
      );
      const missedAtts = missedAttsRes.data || [];
      if (missedAtts.length > 0) {
        const { data: missedQs } = await sb
          .from('school_questions')
          .select('topic, ref, block_id, course_name')
          .in('id', missedAtts.map((a) => a.question_id));
        const currentSemQs = (missedQs || []).filter((q) => {
          if (q.block_id) return winterBlockIds.has(q.block_id);
          return !/foundations\s+of\s+medicine|\bfom\b|block\s*[1-4]\b/i.test(String(q.course_name || ''));
        });
        if (currentSemQs.length > 0) {
          const topics = Array.from(new Set(currentSemQs.map((q) => q.topic))).slice(0, 6);
          weakSpotsSummary = `Student's current Winter 2027 Q-Bank weak spots: ${topics.join(', ')}.`;
        }
      }
    }

    const systemInstruction = `You are Kevin Nguyen's personal medical school tutor at Western University (Schulich School of Medicine & Dentistry).
${MODE_PROMPTS[mode]}

GLOBAL TUTOR RULES:
- CURRENT SEMESTER SCOPE (STRICT): Kevin is currently in Winter 2027 (Principles of Medicine 1: Cardiology, Respirology & ENT, GI, GU). Generate all quiz questions, vignettes, and practice prompts strictly from current Winter 2027 material — NEVER quiz from last semester (Fall 2026 Foundations of Medicine) unless Kevin explicitly asks.
- Anchor facts strictly to Kevin's Schulich slides/notes when provided; flag anything outside the slides with †.
- Lead with the high-yield clinical/mechanistic point; use crisp bullets and Markdown tables for 3+ moving parts.
- Keep responses tight and interactive (one concept or question at a time in active modes).
- ${weakSpotsSummary}`;

    const historyStr = (body.history || [])
      .slice(-12)
      .map((h) => `${h.role === 'user' ? 'Kevin' : 'Tutor'}: ${h.text}`)
      .join('\n\n');

    const fullInput = [
      body.topic ? `ACTIVE TOPIC: ${body.topic}` : '',
      lectureContext ? `SCHULICH SLIDES & NOTES CONTEXT:\n${lectureContext.slice(0, 24000)}` : '',
      historyStr ? `SESSION HISTORY:\n${historyStr}` : '',
      `KEVIN: ${message}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const aiRes = await runGeminiInteraction({
      tier: 'in_app',
      overrideModel: body.overrideModel,
      systemInstruction,
      input: fullInput,
      temperature: mode === 'tosce_sp' ? 0.5 : 0.25,
    });

    return NextResponse.json({
      success: true,
      reply: aiRes.text,
      modelUsed: aiRes.modelUsed,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Tutor response failed' },
      { status: 500 }
    );
  }
}
