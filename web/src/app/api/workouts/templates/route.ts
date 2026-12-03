import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  computeExerciseProgression,
  computeRecommendedSplit,
  detectRecentLowerBodySport,
  inferStrengthDefaultsForExercise,
  isMissingWorkoutTableError,
  resolveWorkoutMuscleGroup,
} from '@/lib/workout-progression';
import { EXERCISE_LIBRARY, seedWorkoutTemplatesFromHistory } from '@/lib/workout-seeder';
import {
  computeMuscleRecoveryFromLogs,
  loadBiometricsContext,
  loadRecentCanonicalWorkouts,
  loadWorkoutLogsFromDb,
  mapTemplateRows,
} from '@/lib/workout-server';
import { ExerciseProgressionTarget } from '@/types/workout';

export const dynamic = 'force-dynamic';

/**
 * GET /api/workouts/templates
 * Returns all active routine templates (auto-seeding Push/Pull/Legs from Kevin's
 * existing workout_logs on first run), readiness-aware daily split recommendation,
 * and pre-computed RPE double-progression targets for every exercise.
 */
export async function GET() {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json(
      { success: false, error: 'Supabase not configured.' },
      { status: 500 }
    );
  }

  try {
    // 1. Auto-seed templates from Kevin's 301+ workout_logs rows if table is empty
    let seededNow = 0;
    try {
      seededNow = await seedWorkoutTemplatesFromHistory(sb);
    } catch (seedErr) {
      if (isMissingWorkoutTableError(seedErr)) {
        return NextResponse.json({
          success: true,
          migrationRequired: true,
          migrationPath: 'web/supabase_migrations/add_live_workout_tracker_tables.sql',
          templates: [],
          recommendedSplit: null,
          progressionByExercise: {},
          exerciseLibrary: EXERCISE_LIBRARY,
        });
      }
      throw seedErr;
    }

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

    if (tplRes.error) {
      if (isMissingWorkoutTableError(tplRes.error)) {
        return NextResponse.json({
          success: true,
          migrationRequired: true,
          migrationPath: 'web/supabase_migrations/add_live_workout_tracker_tables.sql',
          templates: [],
          recommendedSplit: null,
          progressionByExercise: {},
          exerciseLibrary: EXERCISE_LIBRARY,
        });
      }
      throw tplRes.error;
    }

    const templates = mapTemplateRows(
      (tplRes.data || []) as Array<Record<string, unknown>>,
      (exRes.data || []) as Array<Record<string, unknown>>
    );

    const muscleRecovery = computeMuscleRecoveryFromLogs(logs);
    const recentSport = detectRecentLowerBodySport(wearableWorkouts);

    const recommendedSplit = computeRecommendedSplit({
      templates,
      muscleRecovery,
      readiness: bioCtx.readiness,
      biometricsToday: bioCtx.biometricsToday,
      recentWearableWorkouts: wearableWorkouts,
    });

    // Compute double-progression targets for every exercise across templates + recent history
    const progressionByExercise: Record<string, ExerciseProgressionTarget> = {};
    const readinessScore = bioCtx.readiness?.score || null;

    for (const tpl of templates) {
      for (const ex of tpl.exercises) {
        const key = ex.exerciseName.trim();
        if (progressionByExercise[key]) continue;
        progressionByExercise[key] = computeExerciseProgression({
          exerciseName: ex.exerciseName,
          muscleGroup: ex.muscleGroup,
          repRangeMin: ex.repRangeMin,
          repRangeMax: ex.repRangeMax,
          targetRpe: ex.targetRpe,
          weightIncrementLbs: ex.weightIncrementLbs,
          progressionStyle: ex.progressionStyle,
          historyLogs: logs,
          readinessScore,
          recentLowerBodySportFatigue: Boolean(recentSport),
        });
      }
    }

    // Also include historical exercises not currently in a template (useful when adding/swapping)
    const seenHistoryExercises = new Set<string>(Object.keys(progressionByExercise));
    for (const log of logs) {
      const name = log.exercise.trim();
      if (!name || seenHistoryExercises.has(name)) continue;
      seenHistoryExercises.add(name);
      progressionByExercise[name] = computeExerciseProgression({
        exerciseName: name,
        historyLogs: logs,
        readinessScore,
        recentLowerBodySportFatigue: Boolean(recentSport),
      });
    }

    return NextResponse.json({
      success: true,
      migrationRequired: false,
      seededNow,
      templates,
      recommendedSplit,
      progressionByExercise,
      exerciseLibrary: EXERCISE_LIBRARY,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

interface IncomingExerciseInput {
  exerciseName: string;
  muscleGroup?: string;
  targetSets?: number;
  repRangeMin?: number;
  repRangeMax?: number;
  targetRpe?: number;
  defaultRestSecs?: number;
  weightIncrementLbs?: number;
  progressionStyle?: string;
  supersetGroup?: string | null;
  notes?: string | null;
}

/**
 * POST /api/workouts/templates
 * Creates a new workout split template with ordered exercises.
 */
export async function POST(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      action?: string;
      name?: string;
      splitDay?: string;
      targetMuscles?: string[];
      defaultRestSecs?: number;
      color?: string;
      notes?: string;
      exercises?: IncomingExerciseInput[];
    };

    if (body.action === 'sync_from_latest') {
      const updatedCount = await seedWorkoutTemplatesFromHistory(sb, { replaceExisting: true });
      return NextResponse.json({
        success: true,
        syncedTemplates: updatedCount,
        message: `Synced ${updatedCount} routine template(s) from your latest workout sessions.`,
      });
    }

    const name = String(body.name || '').trim();
    if (!name) {
      return NextResponse.json({ success: false, error: 'Template name is required.' }, { status: 400 });
    }

    const exercises = Array.isArray(body.exercises) ? body.exercises : [];
    const targetMuscles =
      Array.isArray(body.targetMuscles) && body.targetMuscles.length > 0
        ? body.targetMuscles
        : Array.from(
            new Set(
              exercises.map(
                (e) => e.muscleGroup || resolveWorkoutMuscleGroup(String(e.exerciseName || ''))
              )
            )
          );

    const { data: maxOrderRow } = await sb
      .from('workout_templates')
      .select('sort_order')
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextSortOrder = (Number(maxOrderRow?.sort_order) || 0) + 1;

    const { data: created, error: insErr } = await sb
      .from('workout_templates')
      .insert({
        name,
        split_day: String(body.splitDay || name).trim(),
        target_muscles: targetMuscles,
        default_rest_secs: Math.max(30, Math.min(360, Number(body.defaultRestSecs) || 120)),
        color: body.color || 'cyan',
        sort_order: nextSortOrder,
        notes: body.notes || null,
      })
      .select('*')
      .single();

    if (insErr || !created) {
      throw insErr || new Error('Failed to create template');
    }

    if (exercises.length > 0) {
      const exRows = exercises
        .filter((e) => String(e.exerciseName || '').trim())
        .map((e, idx) => {
          const exName = String(e.exerciseName).trim();
          const d = inferStrengthDefaultsForExercise(exName);
          return {
            template_id: created.id,
            exercise_name: exName,
            muscle_group: e.muscleGroup || d.muscleGroup,
            sort_order: idx,
            target_sets: Math.max(1, Math.min(10, Number(e.targetSets) || d.targetSets)),
            rep_range_min: Math.max(1, Math.min(50, Number(e.repRangeMin) || d.repRangeMin)),
            rep_range_max: Math.max(1, Math.min(60, Number(e.repRangeMax) || d.repRangeMax)),
            target_rpe: Math.max(5, Math.min(10, Number(e.targetRpe) || d.targetRpe)),
            default_rest_secs: Math.max(
              30,
              Math.min(360, Number(e.defaultRestSecs) || d.defaultRestSecs)
            ),
            weight_increment_lbs:
              e.weightIncrementLbs !== undefined
                ? Number(e.weightIncrementLbs)
                : d.weightIncrementLbs,
            progression_style: e.progressionStyle || d.progressionStyle,
            superset_group: e.supersetGroup || null,
            notes: e.notes || null,
          };
        });

      if (exRows.length > 0) {
        const { error: exErr } = await sb.from('workout_template_exercises').insert(exRows);
        if (exErr) throw exErr;
      }
    }

    const { data: exData } = await sb
      .from('workout_template_exercises')
      .select('*')
      .eq('template_id', created.id)
      .order('sort_order', { ascending: true });

    const mapped = mapTemplateRows(
      [created as Record<string, unknown>],
      (exData || []) as Array<Record<string, unknown>>
    )[0];

    return NextResponse.json({ success: true, template: mapped });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/workouts/templates
 * Updates template metadata and/or replaces its ordered exercise list cleanly.
 */
export async function PATCH(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      id?: string;
      name?: string;
      splitDay?: string;
      targetMuscles?: string[];
      defaultRestSecs?: number;
      color?: string;
      sortOrder?: number;
      notes?: string | null;
      exercises?: IncomingExerciseInput[];
    };

    const id = String(body.id || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Template id is required.' }, { status: 400 });
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) updates.name = String(body.name).trim();
    if (body.splitDay !== undefined) updates.split_day = String(body.splitDay).trim();
    if (body.defaultRestSecs !== undefined) {
      updates.default_rest_secs = Math.max(30, Math.min(360, Number(body.defaultRestSecs) || 120));
    }
    if (body.color !== undefined) updates.color = body.color;
    if (body.sortOrder !== undefined) updates.sort_order = Number(body.sortOrder) || 0;
    if (body.notes !== undefined) updates.notes = body.notes;

    if (Array.isArray(body.exercises)) {
      const cleanedExercises = body.exercises.filter((e) => String(e.exerciseName || '').trim());
      if (!body.targetMuscles) {
        updates.target_muscles = Array.from(
          new Set(
            cleanedExercises.map(
              (e) => e.muscleGroup || resolveWorkoutMuscleGroup(String(e.exerciseName))
            )
          )
        );
      }

      const { error: delErr } = await sb
        .from('workout_template_exercises')
        .delete()
        .eq('template_id', id);
      if (delErr) throw delErr;

      if (cleanedExercises.length > 0) {
        const rows = cleanedExercises.map((e, idx) => {
          const exName = String(e.exerciseName).trim();
          const d = inferStrengthDefaultsForExercise(exName);
          return {
            template_id: id,
            exercise_name: exName,
            muscle_group: e.muscleGroup || d.muscleGroup,
            sort_order: idx,
            target_sets: Math.max(1, Math.min(10, Number(e.targetSets) || d.targetSets)),
            rep_range_min: Math.max(1, Math.min(50, Number(e.repRangeMin) || d.repRangeMin)),
            rep_range_max: Math.max(1, Math.min(60, Number(e.repRangeMax) || d.repRangeMax)),
            target_rpe: Math.max(5, Math.min(10, Number(e.targetRpe) || d.targetRpe)),
            default_rest_secs: Math.max(
              30,
              Math.min(360, Number(e.defaultRestSecs) || d.defaultRestSecs)
            ),
            weight_increment_lbs:
              e.weightIncrementLbs !== undefined
                ? Number(e.weightIncrementLbs)
                : d.weightIncrementLbs,
            progression_style: e.progressionStyle || d.progressionStyle,
            superset_group: e.supersetGroup || null,
            notes: e.notes || null,
          };
        });

        const { error: insErr } = await sb.from('workout_template_exercises').insert(rows);
        if (insErr) throw insErr;
      }
    }

    if (Array.isArray(body.targetMuscles)) {
      updates.target_muscles = body.targetMuscles;
    }

    const { data: updatedTpl, error: upErr } = await sb
      .from('workout_templates')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();

    if (upErr || !updatedTpl) throw upErr || new Error('Template not found');

    const { data: exData } = await sb
      .from('workout_template_exercises')
      .select('*')
      .eq('template_id', id)
      .order('sort_order', { ascending: true });

    const mapped = mapTemplateRows(
      [updatedTpl as Record<string, unknown>],
      (exData || []) as Array<Record<string, unknown>>
    )[0];

    return NextResponse.json({ success: true, template: mapped });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/workouts/templates?id=...
 * Soft-archives a template so historical session links stay valid.
 */
export async function DELETE(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ success: false, error: 'Missing template id.' }, { status: 400 });
    }

    const { error } = await sb
      .from('workout_templates')
      .update({ is_archived: true, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (error) throw error;
    return NextResponse.json({ success: true, archivedId: id });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
