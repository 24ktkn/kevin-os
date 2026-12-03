import { NextRequest, NextResponse } from 'next/server';
import { getOsSettings } from '@/lib/habit-automations';

export const dynamic = 'force-dynamic';

function sanitizeSequenceId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return cleaned || `rest_${Date.now()}`;
}

/**
 * POST /api/workouts/rest-alert
 * Schedules (or updates in-place via identical sequenceId) a server-side delayed
 * ntfy.sh push notification so Kevin's iPhone lock screen & Amazfit Balance 2
 * alert him reliably when his rest timer expires — even when iOS Safari suspends JS.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      delaySecs?: number;
      sequenceId?: string;
      exerciseName?: string;
      nextSetLabel?: string;
      clickUrl?: string;
    };

    const settings = await getOsSettings();
    const topic = settings.ntfy_topic?.trim();
    const server = (settings.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, '');

    if (!topic) {
      return NextResponse.json({
        success: false,
        skipped: true,
        reason: 'No ntfy_topic configured in os_settings or NTFY_TOPIC env.',
      });
    }

    const delaySecs = Math.max(10, Math.min(900, Math.round(Number(body.delaySecs) || 90)));
    const sequenceId = sanitizeSequenceId(String(body.sequenceId || 'kevin_rest'));
    const exerciseName = String(body.exerciseName || 'Next Set').trim().slice(0, 80);
    const nextSetLabel = String(body.nextSetLabel || 'Time to start your next set!').trim().slice(0, 120);
    const clickUrl = body.clickUrl || 'https://kevin-os-xr4m.vercel.app/workouts';

    const message = `${exerciseName} • ${nextSetLabel}`;

    const res = await fetch(`${server}/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: 'Rest Done — Start Next Set',
        Priority: 'high',
        Tags: 'muscle,stopwatch',
        Delay: `${delaySecs}s`,
        'Sequence-ID': sequenceId,
        Click: clickUrl,
      },
      body: message,
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return NextResponse.json(
        {
          success: false,
          error: `ntfy.sh responded with ${res.status}: ${errTxt.slice(0, 200)}`,
        },
        { status: 502 }
      );
    }

    const payload = await res.json().catch(() => ({}));
    return NextResponse.json({
      success: true,
      scheduledId: payload?.id || sequenceId,
      sequenceId,
      delaySecs,
      firesAtIso: new Date(Date.now() + delaySecs * 1000).toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/workouts/rest-alert?sequenceId=...
 * Cancels a pending delayed rest notification on ntfy.sh when Kevin taps "Skip Rest",
 * starts the next set early, or finishes his workout.
 */
export async function DELETE(req: NextRequest) {
  try {
    const seqParam =
      req.nextUrl.searchParams.get('sequenceId') ||
      (await req
        .json()
        .then((b: { sequenceId?: string }) => b?.sequenceId || '')
        .catch(() => ''));

    if (!seqParam) {
      return NextResponse.json({ success: true, cancelled: false, reason: 'No sequenceId provided' });
    }

    const settings = await getOsSettings();
    const topic = settings.ntfy_topic?.trim();
    const server = (settings.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, '');

    if (!topic) {
      return NextResponse.json({ success: true, cancelled: false, reason: 'No ntfy_topic configured' });
    }

    const sequenceId = sanitizeSequenceId(seqParam);

    const res = await fetch(
      `${server}/${encodeURIComponent(topic)}/${encodeURIComponent(sequenceId)}`,
      { method: 'DELETE' }
    );

    return NextResponse.json({
      success: res.ok || res.status === 404,
      cancelled: res.ok,
      sequenceId,
      status: res.status,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
