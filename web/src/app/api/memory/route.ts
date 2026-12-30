import { NextRequest, NextResponse } from 'next/server';
import {
  buildCoreMemoryBrief,
  computeMemoryBankStats,
  forgetMemory,
  loadAllMemories,
  recallMemories,
  saveMemory,
  updateMemory,
} from '@/lib/memory-bank';
import { MemoryTopic } from '@/types/memory';

export const dynamic = 'force-dynamic';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams.get('q')?.trim() || '';
    const topic = req.nextUrl.searchParams.get('topic')?.trim() || '';
    const format = req.nextUrl.searchParams.get('format')?.trim() || '';
    const all = await loadAllMemories();
    const stats = computeMemoryBankStats(all);

    if (format === 'brief') {
      const briefInfo = buildCoreMemoryBrief(all, 12);
      return NextResponse.json(
        { success: true, ...briefInfo, totalMemories: all.length },
        { headers: CORS_HEADERS }
      );
    }

    const memories =
      q || topic
        ? await recallMemories({
            query: q || undefined,
            topic: topic || undefined,
            limit: 60,
          })
        : all;

    return NextResponse.json(
      { success: true, memories, stats },
      { headers: CORS_HEADERS }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load Memory Bank' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      title?: string;
      content?: string;
      topic?: string;
      subtopic?: string;
      tags?: string[];
      sourceAi?: string;
      importance?: number;
      pinned?: boolean;
    };

    if (!body.content?.trim()) {
      return NextResponse.json(
        { success: false, error: 'content is required.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const { memory, updatedExisting } = await saveMemory({
      title: body.title,
      content: body.content,
      topic: body.topic,
      subtopic: body.subtopic,
      tags: body.tags,
      sourceAi: body.sourceAi || 'manual',
      importance: body.importance,
      pinned: body.pinned,
    });

    const all = await loadAllMemories();
    const stats = computeMemoryBankStats(all);
    return NextResponse.json(
      {
        success: true,
        memory,
        updatedExisting,
        memories: all,
        stats,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save memory' },
      { status: 400, headers: CORS_HEADERS }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      id?: string;
      title?: string;
      content?: string;
      topic?: MemoryTopic;
      subtopic?: string;
      tags?: string[];
      importance?: 1 | 2 | 3;
      pinned?: boolean;
    };

    if (!body.id) {
      return NextResponse.json(
        { success: false, error: 'id is required.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const memory = await updateMemory(body.id, {
      title: body.title,
      content: body.content,
      topic: body.topic,
      subtopic: body.subtopic,
      tags: body.tags,
      importance: body.importance,
      pinned: body.pinned,
    });

    const all = await loadAllMemories();
    const stats = computeMemoryBankStats(all);
    return NextResponse.json(
      { success: true, memory, memories: all, stats },
      { headers: CORS_HEADERS }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update memory' },
      { status: 400, headers: CORS_HEADERS }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get('id')?.trim() || '';
    const query = req.nextUrl.searchParams.get('q')?.trim() || '';
    if (!id && !query) {
      return NextResponse.json(
        { success: false, error: 'id or q query param is required.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const result = await forgetMemory({ id: id || undefined, query: query || undefined });
    const all = await loadAllMemories();
    const stats = computeMemoryBankStats(all);
    return NextResponse.json(
      { success: true, ...result, memories: all, stats },
      { headers: CORS_HEADERS }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to delete memory' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
