import { handleSchedule } from '@vercel/schedules';
import { executeMorningBriefPush } from '@/lib/morning-brief';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Private Vercel Schedule target (7:30 AM America/New_York daily).
 * No public HTTP endpoint — invoked directly by Vercel Schedules via schedule/v1beta.
 * Idempotent per Eastern calendar day via os_digests.pushed_via_ntfy.
 */
export const POST = handleSchedule(async (metadata) => {
  console.log(
    `[schedule:${metadata.name}] executionId=${metadata.executionId} scheduledAt=${metadata.scheduledAt.toISOString()}`
  );
  const result = await executeMorningBriefPush({
    wantsPush: true,
    skipIfAlreadyPushed: true,
  });

  if (result.skipped) {
    console.log(`[schedule:${metadata.name}] skipped: ${result.reason}`);
    return;
  }

  if (result.pushResult && !result.pushResult.sent) {
    throw new Error(result.pushResult.error || 'Morning brief ntfy push failed');
  }

  console.log(
    `[schedule:${metadata.name}] sent morning brief for ${result.brief?.date} (${result.brief?.headline})`
  );
});
