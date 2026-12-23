import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { getTodayDateStr } from '@/lib/date-utils';
import { isMissingAnkiTableError, verifyAnkiBridgeRequest } from '@/lib/anki-utils';
import {
  buildMorningBrief,
  executeMorningBriefPush,
  isCachedBriefStale,
} from '@/lib/morning-brief';
import { MorningBriefPayload } from '@/types/digests';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    const todayStr = getTodayDateStr();
    const refresh = req.nextUrl.searchParams.get('refresh') === 'true';
    const digestId = `morning:${todayStr}`;

    let existingPushed = false;
    let existingPushedAt: string | null = null;

    if (sb) {
      const { data: cached, error } = await sb
        .from('os_digests')
        .select('*')
        .eq('id', digestId)
        .maybeSingle();

      if (!error && cached) {
        existingPushed = Boolean(cached.pushed_via_ntfy);
        existingPushedAt = cached.pushed_at || null;

        if (!refresh && cached.payload_json) {
          const cachedBrief = cached.payload_json as MorningBriefPayload;
          const stale = await isCachedBriefStale(cachedBrief).catch(() => false);
          if (!stale) {
            return NextResponse.json({
              success: true,
              cached: true,
              brief: {
                ...cachedBrief,
                pushedViaNtfy: existingPushed,
                pushedAt: existingPushedAt,
              },
            });
          }
        }
      }
    }

    const brief = await buildMorningBrief({ syncHealthFirst: refresh });
    const nowIso = new Date().toISOString();

    if (sb) {
      const { error: uErr } = await sb.from('os_digests').upsert(
        {
          id: digestId,
          digest_type: 'morning',
          date: todayStr,
          headline: brief.headline,
          summary_text: brief.coachNote,
          payload_json: brief,
          pushed_via_ntfy: existingPushed,
          pushed_at: existingPushedAt,
          updated_at: nowIso,
        },
        { onConflict: 'id' }
      );
      if (uErr && !isMissingAnkiTableError(uErr)) {
        console.warn('os_digests upsert warning:', uErr.message);
      }
    }

    return NextResponse.json({
      success: true,
      cached: false,
      brief: {
        ...brief,
        pushedViaNtfy: existingPushed,
        pushedAt: existingPushedAt,
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Morning brief failed' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const url = req.nextUrl;
    const body = (await req.json().catch(() => ({}))) as {
      push?: boolean;
      testPush?: boolean;
      ntfyTopic?: string;
      ntfyServer?: string;
      force?: boolean;
    };

    const wantsPush = Boolean(body.push || body.testPush || url.searchParams.get('push') === 'true');
    const isCronHeader =
      Boolean(req.headers.get('x-vercel-cron')) ||
      verifyAnkiBridgeRequest(req) ||
      (process.env.CRON_SECRET &&
        req.headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`);

    const result = await executeMorningBriefPush({
      wantsPush,
      skipIfAlreadyPushed: Boolean(isCronHeader && !body.force && !body.testPush),
      ntfyTopicOverride: body.ntfyTopic,
      ntfyServerOverride: body.ntfyServer,
    });

    if (result.skipped) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: result.reason,
      });
    }

    return NextResponse.json({
      success: true,
      brief: result.brief,
      pushResult: result.pushResult,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Morning brief push failed' },
      { status: 500 }
    );
  }
}
