import { handleSchedule } from '@vercel/schedules';
import { syncAndReconcileGoogleHealth } from '@/lib/health-reconciler';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Private Vercel Schedule target (7:15 AM and 10:30 PM America/New_York daily).
 * Runs the 3-day rolling dual-wearable reconciliation before Morning Brief & after evening workouts.
 */
export const POST = handleSchedule(async (metadata) => {
  console.log(
    `[schedule:${metadata.name}] executionId=${metadata.executionId} scheduledAt=${metadata.scheduledAt.toISOString()}`
  );
  const res = await syncAndReconcileGoogleHealth(3);
  console.log(
    `[schedule:${metadata.name}] reconciled days=${res.syncedCount} workouts=${res.reconciled.canonicalWorkouts}`
  );
});
