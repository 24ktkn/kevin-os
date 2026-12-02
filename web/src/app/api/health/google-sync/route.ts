import { NextRequest, NextResponse } from 'next/server';
import { getGoogleHealthAccessTokenAsync } from '@/lib/google-health';
import { syncAndReconcileGoogleHealth } from '@/lib/health-reconciler';
import { mirrorBiometricsToSheets } from '@/app/api/health/sync/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function handleGoogleHealthSync(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const daysParam = parseInt(searchParams.get('days') || '7', 10);
    const daysBack = Math.min(90, Math.max(1, isNaN(daysParam) ? 7 : daysParam));

    const { accessToken, authUrl, error } = await getGoogleHealthAccessTokenAsync();
    if (!accessToken) {
      return NextResponse.json({
        success: false,
        connected: false,
        authUrl,
        error: error || 'Google Health is not connected yet.',
      });
    }

    const result = await syncAndReconcileGoogleHealth(daysBack);

    // Non-blocking Google Sheets mirror of the newest synced day
    if (result.metrics.length > 0) {
      const latest = result.metrics[result.metrics.length - 1];
      const sheetsRow = [
        latest.date,
        String(latest.steps),
        String(Math.round(latest.hrv)),
        String(latest.sleep_hours.toFixed(1)),
        String(Math.round(latest.rhr)),
        String(latest.bodyweight.toFixed(1)),
        latest.wake_time,
        latest.sleep_time,
        String(Math.round(latest.workout_calories)),
        String(Math.round(latest.workout_duration)),
      ];
      mirrorBiometricsToSheets(sheetsRow, latest.date).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      connected: true,
      daysBack,
      needsMigration: result.needsMigration,
      syncedCount: result.syncedCount,
      droppedEchoes: result.droppedEchoes,
      rawIngested: result.rawIngested,
      reconciled: result.reconciled,
      bicepAudit: result.bicepAudit,
      metrics: result.metrics,
      workouts: result.workouts,
      dataSourcesSeen: result.dataSourcesSeen,
      diagnostics: result.diagnostics,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('Error in Google Health sync:', msg);
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: msg,
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleGoogleHealthSync(req);
}

export async function POST(req: NextRequest) {
  return handleGoogleHealthSync(req);
}
