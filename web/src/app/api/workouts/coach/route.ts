import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { parseGeminiJson, runGeminiInteraction } from '@/lib/gemini-client';
import {
  computeExerciseProgression,
  computeRecommendedSplit,
  detectRecentLowerBodySport,
  inferStrengthDefaultsForExercise,
  isMissingWorkoutTableError,
  resolveWorkoutMuscleGroup,
} from '@/lib/workout-progression';
import {
  computeMuscleRecoveryFromLogs,
  loadBiometricsContext,
  loadRecentCanonicalWorkouts,
  loadWorkoutLogsFromDb,
  mapSessionRow,
  mapTemplateRows,
} from '@/lib/workout-server';
import {
  PreSessionCoachBrief,
  WorkoutAiDebrief,
  WorkoutCoachProposal,
  WorkoutCoachProposalDiff,
} from '@/types/workout';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function mapProposalRow(r: Record<string, unknown>): WorkoutCoachProposal {
  const scopeRaw = String(r.scope || 'routine_update');
  const scope: WorkoutCoachProposal['scope'] =
    scopeRaw === 'deload' ||
    scopeRaw === 'exercise_swap' ||
    scopeRaw === 'volume_tweak' ||
    scopeRaw === 'rest_tweak'
      ? scopeRaw
      : 'routine_update';

  const statusRaw = String(r.status || 'pending');
  const status: WorkoutCoachProposal['status'] =
    statusRaw === 'applied' || statusRaw === 'dismissed' ? statusRaw : 'pending';

  return {
    id: String(r.id),
    scope,
    templateId: r.template_id ? String(r.template_id) : null,
    title: String(r.title || 'Routine Recommendation'),
    rationale: String(r.rationale || ''),
    evidenceSummary: r.evidence_summary ? String(r.evidence_summary) : null,
    proposedDiff: (r.proposed_diff || {}) as WorkoutCoachProposalDiff,
    status,
    createdAt: String(r.created_at || new Date().toISOString()),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
  };
}

/**
 * GET /api/workouts/coach
 * Returns pending & recent AI Coach routine proposals.
 */
export async function GET() {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const { data, error } = await sb
      .from('workout_coach_proposals')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) {
      if (isMissingWorkoutTableError(error)) {
        return NextResponse.json({ success: true, migrationRequired: true, proposals: [] });
      }
      throw error;
    }

    return NextResponse.json({
      success: true,
      proposals: ((data || []) as Array<Record<string, unknown>>).map(mapProposalRow),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * POST /api/workouts/coach
 * Runs Gemini AI Strength & Biometrics Coach in one of 3 modes:
 * - 'pre_session': Today's optimal split + readiness/soccer/hockey auto-regulation cues
 * - 'post_workout': Debriefs a finished session with PRs, RPE, volume delta & Balance 2/Fitbit Air HR
 * - 'audit_routines': Audits 8-week lifting trends + biometrics & creates 1-click Apply proposals
 */
export async function POST(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      mode?: 'pre_session' | 'post_workout' | 'audit_routines';
      sessionId?: string;
    };
    const mode = body.mode || 'pre_session';

    const [tplRes, exRes, logs, bioCtx, wearableWorkouts] = await Promise.all([
      sb
        .from('workout_templates')
        .select('*')
        .eq('is_archived', false)
        .order('sort_order', { ascending: true }),
      sb
        .from('workout_template_exercises')
        .select('*')
        .order('sort_order', { ascending: true }),
      loadWorkoutLogsFromDb(sb, 1500),
      loadBiometricsContext(sb),
      loadRecentCanonicalWorkouts(sb, 14),
    ]);

    const templates =
      !tplRes.error && tplRes.data
        ? mapTemplateRows(
            tplRes.data as Array<Record<string, unknown>>,
            (exRes.data || []) as Array<Record<string, unknown>>
          )
        : [];
    const muscleRecovery = computeMuscleRecoveryFromLogs(logs);
    const recentSport = detectRecentLowerBodySport(wearableWorkouts);
    const recommendedSplit = computeRecommendedSplit({
      templates,
      muscleRecovery,
      readiness: bioCtx.readiness,
      biometricsToday: bioCtx.biometricsToday,
      recentWearableWorkouts: wearableWorkouts,
    });

    // Build compact exercise progression + plateau summary
    const progressionSummary = templates.flatMap((tpl) =>
      tpl.exercises.map((ex) => {
        const p = computeExerciseProgression({
          exerciseName: ex.exerciseName,
          muscleGroup: ex.muscleGroup,
          repRangeMin: ex.repRangeMin,
          repRangeMax: ex.repRangeMax,
          targetRpe: ex.targetRpe,
          weightIncrementLbs: ex.weightIncrementLbs,
          progressionStyle: ex.progressionStyle,
          historyLogs: logs,
          readinessScore: bioCtx.readiness?.score || null,
          recentLowerBodySportFatigue: Boolean(recentSport),
        });
        return {
          templateId: tpl.id,
          templateName: tpl.name,
          exercise: ex.exerciseName,
          muscleGroup: ex.muscleGroup,
          targetSets: ex.targetSets,
          repRange: `${ex.repRangeMin}-${ex.repRangeMax}`,
          restSecs: ex.defaultRestSecs,
          last: p.lastWeightLbs !== null ? `${p.lastWeightLbs}x${p.lastReps}${p.lastRpe ? ` @RPE${p.lastRpe}` : ''}` : 'no history',
          nextTarget: `${p.recommendedWeightLbs}x${p.recommendedReps} (${p.action})`,
          bestE1RM: p.bestE1RM,
          isStalled: p.isStalled,
          plateauSessions: p.plateauSessions,
        };
      })
    );

    const wearableSummary = wearableWorkouts.slice(0, 10).map((w) => ({
      date: w.localDate,
      activity: w.displayName || w.activityType,
      mins: w.durationMins,
      avgHr: w.avgHr,
      maxHr: w.maxHr,
      kcal: w.activeKcal,
      source: w.primarySource,
    }));

    const bio14dSummary = bioCtx.recentBiometricsRows.slice(0, 10).map((r) => ({
      date: r.date,
      sleepHrs: r.sleep_hours,
      deepMins: r.deep_sleep_mins,
      remMins: r.rem_sleep_mins,
      hrv: r.hrv,
      rhr: r.rhr,
      steps: r.steps,
    }));

    // === MODE 1: PRE-SESSION BRIEF ===
    if (mode === 'pre_session') {
      const prompt = `You are Kevin Nguyen's personal Strength & Conditioning Coach integrated inside Kevin-OS.
Kevin is a medical student who lifts on a Push / Pull / Legs & Abs split, wears a Fitbit Air (bicep: sleep, HRV, RHR, hockey/soccer) and Amazfit Balance 2 (wrist: gym workouts, steps).
Goal: Optimal strength & hypertrophy with RPE-based double progression, protecting recovery around hockey/soccer and sleep.

DATA SNAPSHOT:
- Deterministic Split Pick: ${JSON.stringify(recommendedSplit)}
- Muscle Recovery Matrix: ${JSON.stringify(muscleRecovery.map((m) => ({ muscle: m.muscleGroup, status: m.status, hrsAgo: m.hoursElapsed })))}
- 10-Day Biometrics (Fitbit Air): ${JSON.stringify(bio14dSummary)}
- Recent Wearable Workouts (Balance 2 / Fitbit Air): ${JSON.stringify(wearableSummary)}
- Current Exercise Targets & Plateaus: ${JSON.stringify(progressionSummary)}

Return ONLY valid JSON matching this exact shape:
{
  "recommendedSplit": "Push" | "Pull" | "Legs & Abs" | "Active Recovery",
  "readinessTakeaway": "1 concise sentence interpreting today's Fitbit Air sleep/HRV/RHR + sport load.",
  "adjustments": ["1 to 3 concrete today-only adjustments, e.g. specific lift targets or RPE caps"],
  "focusCues": ["2 concise strength execution cues for today's top lifts"]
}`;

      const result = await runGeminiInteraction({
        tier: 'in_app',
        input: prompt,
        jsonMode: true,
        temperature: 0.35,
      });

      const parsed = parseGeminiJson<Omit<PreSessionCoachBrief, 'generatedAt' | 'modelUsed'>>(
        result.text
      );

      const brief: PreSessionCoachBrief = {
        recommendedSplit: parsed.recommendedSplit || recommendedSplit.recommendedSplitName,
        readinessTakeaway: parsed.readinessTakeaway || recommendedSplit.rationale,
        adjustments: Array.isArray(parsed.adjustments) ? parsed.adjustments.slice(0, 4) : [],
        focusCues: Array.isArray(parsed.focusCues) ? parsed.focusCues.slice(0, 3) : [],
        generatedAt: new Date().toISOString(),
        modelUsed: result.modelUsed,
      };

      return NextResponse.json({ success: true, brief });
    }

    // === MODE 2: POST-WORKOUT DEBRIEF ===
    if (mode === 'post_workout') {
      const sessionId = String(body.sessionId || '').trim();
      if (!sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }

      const { data: sessionRow, error: sErr } = await sb
        .from('workout_sessions')
        .select('*')
        .eq('id', sessionId)
        .single();

      if (sErr || !sessionRow) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }

      const session = mapSessionRow(sessionRow as Record<string, unknown>);
      const sessionSets = logs.filter((l) => l.sessionId === sessionId);

      // Compare against previous session of same split_day
      const prevSameSplit = logs
        .filter(
          (l) =>
            l.sessionId !== sessionId &&
            l.date < session.date &&
            l.splitDay.toLowerCase().includes(session.splitDay.toLowerCase().slice(0, 4))
        )
        .slice(0, 40);

      const prompt = `You are Kevin Nguyen's AI Strength Coach inside Kevin-OS. Generate a sharp, actionable post-workout debrief.

FINISHED SESSION:
${JSON.stringify({
  date: session.date,
  splitDay: session.splitDay,
  title: session.title,
  durationMins: session.durationMins,
  totalVolumeLbs: session.totalVolumeLbs,
  totalSets: session.totalSets,
  avgRpe: session.avgRpe,
  prCount: session.prCount,
  readinessAtStart: session.readinessScoreAtStart,
  wearableTelemetry: session.wearableSnapshot,
  notes: session.notes,
})}

SETS LOGGED TODAY:
${JSON.stringify(
  sessionSets.map((s) => ({
    exercise: s.exercise,
    set: s.setNumber,
    type: s.setType,
    weight: s.weightLbs,
    reps: s.reps,
    rpe: s.rpe,
    e1rm: s.estimated1RM,
    isPr: s.isPr,
  }))
)}

PREVIOUS SAME-SPLIT SETS (FOR COMPARISON):
${JSON.stringify(
  prevSameSplit.slice(0, 20).map((s) => ({
    date: s.date,
    exercise: s.exercise,
    weight: s.weightLbs,
    reps: s.reps,
    rpe: s.rpe,
    e1rm: s.estimated1RM,
  }))
)}

TODAY'S BIOMETRICS:
${JSON.stringify(bioCtx.biometricsToday)}

Return ONLY valid JSON:
{
  "headline": "Short punchy 4-8 word summary of the session",
  "summary": "2 concise sentences covering strength progression, RPE management, and wearable HR/readiness synergy.",
  "highlights": ["2 to 4 crisp bullet strings with real numbers"],
  "nextSessionFocus": "1 specific target or tweak for next time this split comes up",
  "recoveryEstimateHours": 48,
  "wearableNote": "1 short note comparing lifting output vs Balance 2 / Fitbit Air HR & readiness (or note waiting for watch sync)"
}`;

      const result = await runGeminiInteraction({
        tier: 'in_app',
        input: prompt,
        jsonMode: true,
        temperature: 0.35,
      });

      const parsed = parseGeminiJson<Omit<WorkoutAiDebrief, 'generatedAt' | 'modelUsed'>>(
        result.text
      );

      const debrief: WorkoutAiDebrief = {
        headline: parsed.headline || `${session.splitDay} Session Complete`,
        summary: parsed.summary || 'Solid training stimulus logged and synced to Kevin-OS.',
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights.slice(0, 5) : [],
        nextSessionFocus:
          parsed.nextSessionFocus || 'Stay consistent on RPE 8 working sets next session.',
        recoveryEstimateHours: Math.max(
          24,
          Math.min(96, Number(parsed.recoveryEstimateHours) || 48)
        ),
        wearableNote: parsed.wearableNote || undefined,
        generatedAt: new Date().toISOString(),
        modelUsed: result.modelUsed,
      };

      await sb
        .from('workout_sessions')
        .update({ ai_debrief: debrief, updated_at: new Date().toISOString() })
        .eq('id', sessionId);

      return NextResponse.json({ success: true, debrief });
    }

    // === MODE 3: ROUTINE AUDIT -> STRUCTURED 1-CLICK APPLY PROPOSALS ===
    const prompt = `You are an elite evidence-based Strength & Hypertrophy Coach auditing Kevin Nguyen's Push / Pull / Legs & Abs program inside Kevin-OS.
Cross-reference his lifting progression, stalled lifts, RPE, volume balance, Fitbit Air sleep/HRV/RHR trends, and watch-off hockey/soccer volume from canonical_workouts.

CURRENT TEMPLATES (use exact templateId and exact targetExerciseName when proposing edits):
${JSON.stringify(
  templates.map((t) => ({
    templateId: t.id,
    name: t.name,
    splitDay: t.splitDay,
    exercises: t.exercises.map((e) => ({
      exerciseName: e.exerciseName,
      muscleGroup: e.muscleGroup,
      targetSets: e.targetSets,
      repRangeMin: e.repRangeMin,
      repRangeMax: e.repRangeMax,
      targetRpe: e.targetRpe,
      defaultRestSecs: e.defaultRestSecs,
      weightIncrementLbs: e.weightIncrementLbs,
    })),
  }))
)}

PROGRESSION & STALL TELEMETRY:
${JSON.stringify(progressionSummary)}

10-DAY FITBIT AIR BIOMETRICS:
${JSON.stringify(bio14dSummary)}

RECENT WEARABLE WORKOUTS (BALANCE 2 / FITBIT AIR):
${JSON.stringify(wearableSummary)}

Propose 2 to 4 HIGH-IMPACT, CONCRETE changes Kevin can apply with 1 click.
Each proposal MUST specify a valid "proposedDiff.operation" from:
- "swap_exercise": requires templateId, targetExerciseName, newExerciseName, optional targetSets/repRangeMin/repRangeMax/defaultRestSecs
- "update_exercise_params": requires templateId, targetExerciseName, and any changed fields among targetSets, repRangeMin, repRangeMax, targetRpe, defaultRestSecs, weightIncrementLbs, notes
- "add_exercise": requires templateId, newExerciseName, muscleGroup, targetSets, repRangeMin, repRangeMax, defaultRestSecs
- "remove_exercise": requires templateId, targetExerciseName
- "deload_template": requires templateId (reduces targetSets by 1 and caps targetRpe at 7.0 across that template)

Return ONLY valid JSON:
{
  "proposals": [
    {
      "scope": "exercise_swap" | "volume_tweak" | "rest_tweak" | "deload" | "routine_update",
      "templateId": "<exact uuid from CURRENT TEMPLATES>",
      "title": "Short imperative change title (e.g. Shift Smith Bench to 5–8 Strength Range + 180s Rest)",
      "rationale": "2 concise sentences explaining WHY based on strength science + Kevin's lifting/biometric data.",
      "evidenceSummary": "1 compact data line (e.g. 'Avg e1RM flat x3 sessions; 2 soccer games/wk; HRV 64ms')",
      "proposedDiff": {
        "operation": "update_exercise_params",
        "templateId": "<exact uuid>",
        "templateName": "Push",
        "targetExerciseName": "<exact existing name>",
        "targetSets": 4,
        "repRangeMin": 5,
        "repRangeMax": 8,
        "targetRpe": 8.0,
        "defaultRestSecs": 180,
        "weightIncrementLbs": 5
      }
    }
  ]
}`;

    const result = await runGeminiInteraction({
      tier: 'in_app',
      input: prompt,
      jsonMode: true,
      temperature: 0.4,
    });

    const parsed = parseGeminiJson<{
      proposals?: Array<{
        scope?: string;
        templateId?: string;
        title?: string;
        rationale?: string;
        evidenceSummary?: string;
        proposedDiff?: WorkoutCoachProposalDiff;
      }>;
    }>(result.text);

    const validTemplateIds = new Set(templates.map((t) => t.id));
    const incoming = Array.isArray(parsed.proposals) ? parsed.proposals.slice(0, 4) : [];

    const rowsToInsert = incoming
      .filter((p) => p.title && p.rationale && p.proposedDiff?.operation)
      .map((p) => {
        const tplId =
          p.templateId && validTemplateIds.has(p.templateId)
            ? p.templateId
            : p.proposedDiff?.templateId && validTemplateIds.has(p.proposedDiff.templateId)
            ? p.proposedDiff.templateId
            : null;
        const scope =
          p.scope === 'deload' ||
          p.scope === 'exercise_swap' ||
          p.scope === 'volume_tweak' ||
          p.scope === 'rest_tweak'
            ? p.scope
            : 'routine_update';
        return {
          scope,
          template_id: tplId,
          title: String(p.title).slice(0, 140),
          rationale: String(p.rationale).slice(0, 600),
          evidence_summary: p.evidenceSummary ? String(p.evidenceSummary).slice(0, 260) : null,
          proposed_diff: { ...(p.proposedDiff || {}), templateId: tplId || undefined },
          status: 'pending',
        };
      });

    let insertedProposals: WorkoutCoachProposal[] = [];
    if (rowsToInsert.length > 0) {
      const { data: ins, error: insErr } = await sb
        .from('workout_coach_proposals')
        .insert(rowsToInsert)
        .select('*');
      if (insErr) throw insErr;
      insertedProposals = ((ins || []) as Array<Record<string, unknown>>).map(mapProposalRow);
    }

    return NextResponse.json({
      success: true,
      modelUsed: result.modelUsed,
      proposals: insertedProposals,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/workouts/coach
 * 1-Click Approve & Apply or Dismiss an AI Coach proposal.
 */
export async function PATCH(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      proposalId?: string;
      decision?: 'apply' | 'dismiss';
    };

    const proposalId = String(body.proposalId || '').trim();
    const decision = body.decision;
    if (!proposalId || (decision !== 'apply' && decision !== 'dismiss')) {
      return NextResponse.json(
        { success: false, error: 'proposalId and decision (apply|dismiss) are required.' },
        { status: 400 }
      );
    }

    const { data: propRow, error: pErr } = await sb
      .from('workout_coach_proposals')
      .select('*')
      .eq('id', proposalId)
      .single();

    if (pErr || !propRow) {
      return NextResponse.json({ success: false, error: 'Proposal not found.' }, { status: 404 });
    }

    const proposal = mapProposalRow(propRow as Record<string, unknown>);
    const nowIso = new Date().toISOString();

    if (decision === 'dismiss') {
      await sb
        .from('workout_coach_proposals')
        .update({ status: 'dismissed', resolved_at: nowIso })
        .eq('id', proposalId);
      return NextResponse.json({ success: true, status: 'dismissed', proposalId });
    }

    // Apply proposedDiff directly to workout_template_exercises
    const diff = proposal.proposedDiff;
    const templateId = diff.templateId || proposal.templateId;
    let mutationNote = 'Proposal marked applied.';

    if (templateId) {
      const { data: exRows } = await sb
        .from('workout_template_exercises')
        .select('*')
        .eq('template_id', templateId)
        .order('sort_order', { ascending: true });

      const currentExercises = (exRows || []) as Array<Record<string, unknown>>;
      const findMatch = (name?: string) => {
        if (!name) return null;
        const target = name.trim().toLowerCase();
        return (
          currentExercises.find((e) => String(e.exercise_name).trim().toLowerCase() === target) ||
          currentExercises.find((e) =>
            String(e.exercise_name).trim().toLowerCase().includes(target)
          ) ||
          null
        );
      };

      if (diff.operation === 'swap_exercise' && diff.newExerciseName) {
        const matched = findMatch(diff.targetExerciseName);
        const defaults = inferStrengthDefaultsForExercise(diff.newExerciseName);
        if (matched) {
          await sb
            .from('workout_template_exercises')
            .update({
              exercise_name: diff.newExerciseName.trim(),
              muscle_group: diff.muscleGroup || defaults.muscleGroup,
              target_sets: diff.targetSets ?? Number(matched.target_sets),
              rep_range_min: diff.repRangeMin ?? defaults.repRangeMin,
              rep_range_max: diff.repRangeMax ?? defaults.repRangeMax,
              default_rest_secs: diff.defaultRestSecs ?? defaults.defaultRestSecs,
              target_rpe: diff.targetRpe ?? defaults.targetRpe,
              weight_increment_lbs: diff.weightIncrementLbs ?? defaults.weightIncrementLbs,
              notes: diff.notes ?? `AI Coach swap from ${String(matched.exercise_name)}`,
              updated_at: nowIso,
            })
            .eq('id', matched.id);
          mutationNote = `Swapped ${String(matched.exercise_name)} → ${diff.newExerciseName}.`;
        }
      } else if (diff.operation === 'update_exercise_params') {
        const matched = findMatch(diff.targetExerciseName);
        if (matched) {
          const patch: Record<string, unknown> = { updated_at: nowIso };
          if (diff.targetSets !== undefined) patch.target_sets = Math.max(1, Math.min(8, Number(diff.targetSets)));
          if (diff.repRangeMin !== undefined) patch.rep_range_min = Math.max(1, Math.min(30, Number(diff.repRangeMin)));
          if (diff.repRangeMax !== undefined) patch.rep_range_max = Math.max(2, Math.min(40, Number(diff.repRangeMax)));
          if (diff.targetRpe !== undefined) patch.target_rpe = Math.max(5, Math.min(10, Number(diff.targetRpe)));
          if (diff.defaultRestSecs !== undefined) patch.default_rest_secs = Math.max(30, Math.min(360, Number(diff.defaultRestSecs)));
          if (diff.weightIncrementLbs !== undefined) patch.weight_increment_lbs = Number(diff.weightIncrementLbs);
          if (diff.notes !== undefined) patch.notes = diff.notes;
          await sb.from('workout_template_exercises').update(patch).eq('id', matched.id);
          mutationNote = `Updated parameters for ${String(matched.exercise_name)}.`;
        }
      } else if (diff.operation === 'add_exercise' && diff.newExerciseName) {
        const defaults = inferStrengthDefaultsForExercise(diff.newExerciseName);
        await sb.from('workout_template_exercises').insert({
          template_id: templateId,
          exercise_name: diff.newExerciseName.trim(),
          muscle_group: diff.muscleGroup || resolveWorkoutMuscleGroup(diff.newExerciseName),
          sort_order: currentExercises.length,
          target_sets: diff.targetSets ?? defaults.targetSets,
          rep_range_min: diff.repRangeMin ?? defaults.repRangeMin,
          rep_range_max: diff.repRangeMax ?? defaults.repRangeMax,
          target_rpe: diff.targetRpe ?? defaults.targetRpe,
          default_rest_secs: diff.defaultRestSecs ?? defaults.defaultRestSecs,
          weight_increment_lbs: diff.weightIncrementLbs ?? defaults.weightIncrementLbs,
          progression_style: defaults.progressionStyle,
          notes: diff.notes ?? 'Added via AI Gym Coach',
        });
        mutationNote = `Added ${diff.newExerciseName} to template.`;
      } else if (diff.operation === 'remove_exercise') {
        const matched = findMatch(diff.targetExerciseName);
        if (matched) {
          await sb.from('workout_template_exercises').delete().eq('id', matched.id);
          mutationNote = `Removed ${String(matched.exercise_name)} from template.`;
        }
      } else if (diff.operation === 'deload_template') {
        for (const ex of currentExercises) {
          const reducedSets = Math.max(2, (Number(ex.target_sets) || 3) - 1);
          await sb
            .from('workout_template_exercises')
            .update({
              target_sets: reducedSets,
              target_rpe: 7.0,
              notes: 'Deload week active (RPE 7 cap)',
              updated_at: nowIso,
            })
            .eq('id', ex.id);
        }
        mutationNote = 'Applied deload reduction (-1 set, RPE 7 cap) across template.';
      }
    }

    await sb
      .from('workout_coach_proposals')
      .update({ status: 'applied', resolved_at: nowIso })
      .eq('id', proposalId);

    return NextResponse.json({
      success: true,
      status: 'applied',
      proposalId,
      message: mutationNote,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
