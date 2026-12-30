import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { POST as assistantPost } from '@/app/api/ai/assistant/route';
import {
  completeTask,
  draftEmail,
  getAnkiOverview,
  getEmailInbox,
  getHealthSummary,
  getScheduleAndTasks,
  getSchoolModules,
  scheduleItem,
  searchClerkshipVault,
  searchEmails,
} from '@/lib/kevin-os-tools';
import {
  forgetMemory,
  formatMemoriesForPrompt,
  recallMemories,
  saveMemory,
} from '@/lib/memory-bank';
import { addDaysToDateStr, getTodayDateStr } from '@/lib/date-utils';
import { CalendarName } from '@/types/task';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const SYSTEM_MCP_AUTH_UID = '__system_mcp_auth_token__';
const MCP_PROTOCOL_VERSION = '2025-03-26';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
};

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyBearerToken(req: NextRequest): Promise<{ ok: boolean; reason?: string }> {
  const auth = req.headers.get('authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const supplied = match?.[1]?.trim() || '';
  if (!supplied) {
    return { ok: false, reason: 'Missing Authorization: Bearer <token> header.' };
  }

  const envToken = (process.env.KEVIN_OS_MCP_TOKEN || '').trim();
  if (envToken && timingSafeEqualStr(supplied, envToken)) {
    return { ok: true };
  }

  const sb = supabaseAdmin || supabase;
  if (sb) {
    const { data } = await sb
      .from('school_items')
      .select('target_calendar')
      .eq('uid', SYSTEM_MCP_AUTH_UID)
      .maybeSingle();

    if (data?.target_calendar) {
      try {
        const parsed = JSON.parse(data.target_calendar) as { tokenHash?: string };
        if (parsed.tokenHash && timingSafeEqualStr(sha256Hex(supplied), parsed.tokenHash)) {
          return { ok: true };
        }
      } catch {
        // fall through
      }
    }
  }

  return { ok: false, reason: 'Invalid MCP Bearer token.' };
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

const KEVIN_OS_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'kevin_os_ask_assistant',
    description:
      "Ask Kevin-OS's all-access personal assistant ANY question or perform an action across Kevin's Calendar, Google Tasks, Unified Mail, Health/Sleep/HRV/Workouts, Habits, Journal, Groceries, Study Timer, Anki, and Schulich Med School (with 1-click Undo support). Use this for open-ended multi-domain questions or actions not covered by a single fast lookup tool.",
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The exact question or instruction from Kevin.',
        },
        voiceFriendly: {
          type: 'boolean',
          description: 'When true, returns a concise spoken-ready summary without heavy markdown.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'kevin_os_ask_study_vault',
    description:
      "Answer a medical school / Schulich Medicine (Winter 2027 Principles of Medicine: Cardio, Resp, GI, GU) question strictly from Kevin's Master Google Docs, uploaded lecture slides, Panopto transcripts, and Clerkship Knowledge Vault. Zero outside hallucinations — returns verified citations.",
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Medical concept, lecture topic, or study question to check in Kevin-OS Study Vault.',
        },
        voiceFriendly: {
          type: 'boolean',
          description: 'When true, summarizes concisely for spoken audio output.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'kevin_os_search_vault',
    description:
      "Fast direct search across Kevin's Winter 2027 Schulich Study Vault (lecture slides, OCR, Master Google Doc notes, Panopto transcripts, and active Anki cards).",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Medical keyword or concept to search.' },
        limit: { type: 'number', description: 'Max hits to return (default 8).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'kevin_os_get_calendar_and_tasks',
    description:
      "Fast direct lookup of Kevin's Google Calendar schedule, Elentra med school classes, and Google Tasks (no extra AI call).",
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'Start date YYYY-MM-DD (defaults to today).' },
        daysAhead: { type: 'number', description: 'How many days ahead to include (default 3, max 14).' },
        includeCompleted: { type: 'boolean', description: 'Include completed tasks (default false).' },
      },
    },
  },
  {
    name: 'kevin_os_get_health_and_workouts',
    description:
      "Fast direct lookup of Kevin's biometrics & fitness stats: sleep hours, HRV, resting heart rate, steps, daily habit streaks, and recent workouts.",
    inputSchema: {
      type: 'object',
      properties: {
        timeframe: {
          type: 'string',
          enum: ['week', 'month', 'quarter', 'year', 'all'],
          description: 'Aggregation window (default "week").',
        },
      },
    },
  },
  {
    name: 'kevin_os_get_email_inbox',
    description:
      "Fast direct lookup or search across Kevin's Unified Email Hub (Gmail, Hotmail/Outlook, and Western Schulich @uwo.ca mail).",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional search query (sender, subject, keyword).' },
        unreadOnly: { type: 'boolean', description: 'Only show unread emails (default false).' },
        limit: { type: 'number', description: 'Max emails to return (default 10).' },
      },
    },
  },
  {
    name: 'kevin_os_get_anki_status',
    description:
      "Fast direct lookup of Kevin's Anki study status: cards due today, reviewed today, retention %, streak, and indexed Winter 2027 PoM1 deck counts.",
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'kevin_os_get_school_modules',
    description:
      "Fast direct lookup of Kevin's upcoming Winter 2027 Schulich Medicine online modules, lectures, DSSG/ISGL assignments, and completion/scheduling status.",
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['module', 'class', 'assignment', 'all'],
          description: 'Filter by item category (default "all").',
        },
        onlyIncomplete: { type: 'boolean', description: 'Only incomplete items (default true).' },
        daysAhead: { type: 'number', description: 'Lookahead window in days (default 10).' },
      },
    },
  },
  {
    name: 'kevin_os_schedule_or_complete_task',
    description:
      "Schedule a new task/timeblock onto Kevin's Google Calendar & Google Tasks, OR mark an existing task complete.",
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['schedule', 'complete'],
          description: '"schedule" to create a new task/event, or "complete" to check off an existing task.',
        },
        title: { type: 'string', description: 'Task or event title.' },
        date: { type: 'string', description: 'Target date YYYY-MM-DD (defaults to today).' },
        time: { type: 'string', description: 'Optional start time like "14:30" or "2:30 PM". Omit to auto-find an open slot.' },
        durationMins: { type: 'number', description: 'Duration in minutes (default 60).' },
        calendar: {
          type: 'string',
          enum: ['School', 'Kevin Nguyen', 'Volunteering', 'Family'],
          description: 'Target Google Calendar (default "School").',
        },
      },
      required: ['action', 'title'],
    },
  },
  {
    name: 'kevin_os_draft_email',
    description:
      "Safely create an email draft or reply draft in Kevin's Unified Mail Hub (NEVER auto-sends; Kevin reviews & sends it).",
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Recipient email address(es).',
        },
        subject: { type: 'string', description: 'Email subject line.' },
        bodyText: { type: 'string', description: 'Plain-text body of the draft.' },
        account: { type: 'string', description: 'Optional account hint (gmail, hotmail, or uwo).' },
        replyToMessageId: { type: 'string', description: 'Optional messageId if replying to an existing email.' },
      },
      required: ['bodyText'],
    },
  },
  {
    name: 'kevin_os_remember',
    description:
      "Save or update a persistent fact, preference, rule, person, device detail, or project note in Kevin's unified Cross-AI Shared Memory Bank (instantly synced across Kevin-OS, OpenUltron, Vivaldi Co-Pilot, and Antigravity, and visualized as a 3D hex tile in Kevin-OS Memory World). Never store passwords or API keys.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short crisp title for the memory tile.' },
        content: { type: 'string', description: 'The exact atomic fact, rule, preference, or detail to remember.' },
        topic: {
          type: 'string',
          enum: ['med_school', 'projects', 'preferences', 'health', 'schedule_rules', 'people', 'facts_inventory'],
          description: 'Biome/topic category.',
        },
        subtopic: { type: 'string', description: 'Optional subtopic e.g. Cardiology, Hardware, Gym.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional lowercase tags.' },
        importance: { type: 'number', description: '1 = Soft Star, 2 = Clear Star, 3 = Radiant Core Star.' },
        pinned: { type: 'boolean', description: 'Pin as a Core Memory always recalled by every AI.' },
        sourceAi: {
          type: 'string',
          enum: ['kevin_os', 'open_ultron', 'vivaldi_copilot', 'antigravity', 'manual'],
          description: 'Which AI client stored this memory.',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'kevin_os_recall',
    description:
      "Recall persistent memories, preferences, rules, people, device details, or ongoing project facts from Kevin's unified Cross-AI Shared Memory Bank (shared across Kevin-OS, OpenUltron, Vivaldi Co-Pilot, and Antigravity).",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic, keyword, or question to search in the Shared Memory Bank. Leave blank for top pinned/core memories.' },
        topic: {
          type: 'string',
          enum: ['med_school', 'projects', 'preferences', 'health', 'schedule_rules', 'people', 'facts_inventory'],
        },
        limit: { type: 'number', description: 'Max memories to return (default 8).' },
      },
    },
  },
  {
    name: 'kevin_os_forget',
    description:
      "Delete/forget an outdated or unwanted memory from Kevin's unified Cross-AI Shared Memory Bank by id or search query.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Exact memory id (if known).' },
        query: { type: 'string', description: 'Title or keywords matching the memory to forget.' },
      },
    },
  },
];

function stripMarkdownForVoice(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>~]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function runAssistantBridge(
  question: string,
  mode: 'os' | 'vault',
  voiceFriendly: boolean
): Promise<string> {
  const promptMsg = voiceFriendly
    ? `${question}\n\n(Voice reply mode: keep the answer concise, direct, and easy to speak aloud in 2-5 crisp sentences unless more detail was explicitly requested.)`
    : question;

  const internalReq = new NextRequest('http://localhost:3000/api/ai/assistant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: promptMsg,
      mode,
      pathname: '/mcp',
      history: [],
    }),
  });

  const res = await assistantPost(internalReq);
  const data = (await res.json()) as {
    success?: boolean;
    reply?: string;
    error?: string;
    vaultCitations?: Array<{ title?: string; slideNumber?: number | null }>;
    executedActions?: Array<{ summary?: string; ok?: boolean }>;
  };

  if (!data.success) {
    throw new Error(data.error || 'Kevin-OS Assistant request failed.');
  }

  let out = String(data.reply || '').trim();
  if (voiceFriendly) out = stripMarkdownForVoice(out);

  if (Array.isArray(data.executedActions) && data.executedActions.length > 0) {
    const acts = data.executedActions
      .map((a) => `${a.ok ? 'Done' : 'Failed'}: ${a.summary}`)
      .join('; ');
    out += `\n\nActions executed: ${acts}`;
  }
  if (Array.isArray(data.vaultCitations) && data.vaultCitations.length > 0) {
    const cites = data.vaultCitations
      .slice(0, 4)
      .map((c) => `${c.title || 'Source'}${c.slideNumber ? ` (Slide ${c.slideNumber})` : ''}`)
      .join(', ');
    out += `\n\nSources: ${cites}`;
  }
  return out;
}

async function executeMcpTool(
  name: string,
  args: Record<string, unknown>
): Promise<{ text: string; isError?: boolean }> {
  try {
    if (name === 'kevin_os_ask_assistant') {
      const q = String(args.question || '').trim();
      if (!q) return { text: 'question is required.', isError: true };
      const text = await runAssistantBridge(q, 'os', args.voiceFriendly !== false);
      return { text };
    }

    if (name === 'kevin_os_ask_study_vault') {
      const q = String(args.question || '').trim();
      if (!q) return { text: 'question is required.', isError: true };
      const text = await runAssistantBridge(q, 'vault', args.voiceFriendly !== false);
      return { text };
    }

    if (name === 'kevin_os_search_vault') {
      const q = String(args.query || '').trim();
      if (!q) return { text: 'query is required.', isError: true };
      const limit = Math.min(15, Math.max(1, Number(args.limit) || 8));
      const res = await searchClerkshipVault({ query: q, limit });
      return { text: JSON.stringify(res, null, 2).slice(0, 12000) };
    }

    if (name === 'kevin_os_get_calendar_and_tasks') {
      const startDate = String(args.startDate || getTodayDateStr());
      const daysAhead = Math.min(14, Math.max(0, Number(args.daysAhead ?? 3)));
      const endDate = addDaysToDateStr(startDate, daysAhead);
      const res = await getScheduleAndTasks({
        startDate,
        endDate,
        includeCompleted: Boolean(args.includeCompleted),
      });
      return { text: JSON.stringify(res, null, 2).slice(0, 12000) };
    }

    if (name === 'kevin_os_get_health_and_workouts') {
      const rawTf = String(args.timeframe || 'week');
      const timeframe = (
        ['week', 'month', 'quarter', 'year', 'all'].includes(rawTf) ? rawTf : 'week'
      ) as 'week' | 'month' | 'quarter' | 'year' | 'all';
      const res = await getHealthSummary({ timeframe, includeDailyPoints: false });
      return { text: JSON.stringify(res, null, 2).slice(0, 12000) };
    }

    if (name === 'kevin_os_get_email_inbox') {
      const query = String(args.query || '').trim();
      const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
      const res = query
        ? await searchEmails({ query, unreadOnly: Boolean(args.unreadOnly), limit })
        : await getEmailInbox({ unreadOnly: Boolean(args.unreadOnly), limit });
      return { text: JSON.stringify(res, null, 2).slice(0, 12000) };
    }

    if (name === 'kevin_os_get_anki_status') {
      const res = await getAnkiOverview();
      return { text: JSON.stringify(res, null, 2).slice(0, 10000) };
    }

    if (name === 'kevin_os_get_school_modules') {
      const today = getTodayDateStr();
      const daysAhead = Math.min(30, Math.max(1, Number(args.daysAhead) || 10));
      const rawCat = String(args.category || 'all');
      const category = (
        ['module', 'class', 'assignment', 'all'].includes(rawCat) ? rawCat : 'all'
      ) as 'module' | 'class' | 'assignment' | 'all';
      const res = await getSchoolModules({
        startDate: addDaysToDateStr(today, -3),
        endDate: addDaysToDateStr(today, daysAhead),
        category,
        onlyIncomplete: args.onlyIncomplete !== false,
      });
      return { text: JSON.stringify(res, null, 2).slice(0, 12000) };
    }

    if (name === 'kevin_os_schedule_or_complete_task') {
      const action = String(args.action || '');
      const title = String(args.title || '').trim();
      if (!title) return { text: 'title is required.', isError: true };
      const calendar = (['School', 'Kevin Nguyen', 'Volunteering', 'Family'].includes(
        String(args.calendar || '')
      )
        ? String(args.calendar)
        : 'School') as CalendarName;

      if (action === 'complete') {
        const res = await completeTask({ title, calendarName: calendar, completed: true });
        return { text: JSON.stringify(res, null, 2) };
      }

      const res = await scheduleItem({
        title,
        date: args.date ? String(args.date) : getTodayDateStr(),
        time: args.time ? String(args.time) : undefined,
        durationMins: args.durationMins ? Number(args.durationMins) : 60,
        calendar,
        autoFindEmptySlot: !args.time,
      });
      return { text: JSON.stringify(res, null, 2) };
    }

    if (name === 'kevin_os_draft_email') {
      const bodyText = String(args.bodyText || '').trim();
      if (!bodyText) return { text: 'bodyText is required.', isError: true };
      const to = Array.isArray(args.to) ? args.to.map(String) : undefined;
      const res = await draftEmail({
        to,
        subject: args.subject ? String(args.subject) : undefined,
        bodyText,
        account: args.account ? String(args.account) : undefined,
        replyToMessageId: args.replyToMessageId ? String(args.replyToMessageId) : undefined,
        rationale: 'Drafted via OpenUltron / Kevin-OS MCP voice assistant',
      });
      return { text: JSON.stringify(res, null, 2) };
    }

    if (name === 'kevin_os_remember') {
      const content = String(args.content || '').trim();
      if (!content) return { text: 'content is required.', isError: true };
      const { memory, updatedExisting } = await saveMemory({
        title: args.title ? String(args.title) : undefined,
        content,
        topic: args.topic ? String(args.topic) : undefined,
        subtopic: args.subtopic ? String(args.subtopic) : undefined,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        importance: args.importance ? Number(args.importance) : undefined,
        pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
        sourceAi: args.sourceAi ? String(args.sourceAi) : 'open_ultron',
      });
      return {
        text: `${updatedExisting ? 'Updated existing' : 'Saved new'} shared memory tile "${memory.title}" (${memory.topic}) — now synced across Kevin-OS, OpenUltron, Vivaldi, and Antigravity. (id: ${memory.id})`,
      };
    }

    if (name === 'kevin_os_recall') {
      const hits = await recallMemories({
        query: args.query ? String(args.query) : undefined,
        topic: args.topic ? String(args.topic) : undefined,
        includePinned: true,
        limit: args.limit ? Number(args.limit) : 8,
        bumpRecallCount: true,
      });
      if (hits.length === 0) {
        return { text: 'No matching memories found in Kevin-OS Shared Memory Bank.' };
      }
      return {
        text: `Recalled ${hits.length} shared memories:\n${formatMemoriesForPrompt(hits)}`,
      };
    }

    if (name === 'kevin_os_forget') {
      const res = await forgetMemory({
        id: args.id ? String(args.id) : undefined,
        query: args.query ? String(args.query) : undefined,
      });
      if (res.deleted.length === 0) {
        return { text: 'No matching memory found to forget.' };
      }
      return {
        text: `Forgot ${res.deleted.map((d) => `"${d.title}"`).join(', ')} across all AIs (${res.remainingCount} memories remaining).`,
      };
    }

    return { text: `Unknown tool: ${name}`, isError: true };
  } catch (err: unknown) {
    return {
      text: `Tool "${name}" failed: ${err instanceof Error ? err.message : String(err)}`,
      isError: true,
    };
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req: NextRequest) {
  const auth = await verifyBearerToken(req);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.reason || 'Unauthorized' },
      { status: 401, headers: CORS_HEADERS }
    );
  }
  return NextResponse.json(
    {
      ok: true,
      name: 'kevin-os-mcp',
      version: '1.0.0',
      protocolVersion: MCP_PROTOCOL_VERSION,
      toolsCount: KEVIN_OS_MCP_TOOLS.length,
    },
    { headers: CORS_HEADERS }
  );
}

export async function POST(req: NextRequest) {
  const auth = await verifyBearerToken(req);
  if (!auth.ok) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: auth.reason || 'Unauthorized' },
      },
      { status: 401, headers: CORS_HEADERS }
    );
  }

  let body: {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Invalid JSON payload' },
      },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const id = body.id ?? null;
  const method = String(body.method || '');
  const params = (body.params || {}) as Record<string, unknown>;

  // JSON-RPC notifications (no id) get 202 Accepted cleanly per MCP Streamable HTTP spec
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return new NextResponse(null, { status: 202, headers: CORS_HEADERS });
  }

  if (method === 'initialize') {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion:
            typeof params.protocolVersion === 'string' && params.protocolVersion
              ? params.protocolVersion
              : MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'kevin-os-mcp',
            version: '1.0.0',
          },
          instructions:
            "Kevin-OS MCP Server gives full live access to Kevin Nguyen's Schulich Med School Study Vault (Winter 2027), Google Calendar & Tasks, Unified Email Hub, Health/Sleep/HRV/Workouts, and Anki. Always prefer kevin_os_ask_study_vault for medical school questions so answers are grounded strictly in Kevin's notes/slides.",
        },
      },
      { headers: CORS_HEADERS }
    );
  }

  if (method === 'ping') {
    return NextResponse.json({ jsonrpc: '2.0', id, result: {} }, { headers: CORS_HEADERS });
  }

  if (method === 'tools/list') {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id,
        result: {
          tools: KEVIN_OS_MCP_TOOLS,
        },
      },
      { headers: CORS_HEADERS }
    );
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '').trim();
    const toolArgs = (
      params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    ) as Record<string, unknown>;

    const result = await executeMcpTool(toolName, toolArgs);
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: result.text }],
          isError: Boolean(result.isError),
        },
      },
      { headers: CORS_HEADERS }
    );
  }

  return NextResponse.json(
    {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
    { status: 200, headers: CORS_HEADERS }
  );
}
