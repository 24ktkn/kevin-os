import crypto from 'node:crypto';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  MEMORY_TOPICS,
  MEMORY_TOPIC_MAP,
  MemoryBankStats,
  MemorySourceAi,
  MemoryTopic,
  SharedMemoryItem,
} from '@/types/memory';

export const SYSTEM_SHARED_MEMORY_UID = '__system_shared_memory_bank__';

interface SharedMemoryStorePayload {
  seeded: boolean;
  memories: SharedMemoryItem[];
  updatedAt: string;
}

const VALID_TOPICS = new Set<MemoryTopic>(MEMORY_TOPICS.map((t) => t.key));
const VALID_SOURCES = new Set<MemorySourceAi>([
  'kevin_os',
  'open_ultron',
  'vivaldi_copilot',
  'antigravity',
  'gemini_web',
  'claude',
  'chatgpt',
  'manual',
]);

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'API key', regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|kos_mcp_[A-Za-z0-9]{16,})\b/ },
  { label: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'Credit card number', regex: /\b(?:\d[ -]*?){15,16}\b/ },
];

export function detectSecretInMemory(text: string): string | null {
  const s = String(text || '');
  for (const pat of SECRET_PATTERNS) {
    if (pat.regex.test(s)) return pat.label;
  }
  return null;
}

export function normalizeTopic(raw?: string | null): MemoryTopic {
  const k = String(raw || '').trim().toLowerCase();
  if (VALID_TOPICS.has(k as MemoryTopic)) return k as MemoryTopic;
  if (/med|school|schulich|anki|study|exam|cardio|resp|gi|gu|pom/i.test(k)) return 'med_school';
  if (/project|tech|code|kevin-os|ultron|vivaldi|repo|dev/i.test(k)) return 'projects';
  if (/health|sleep|gym|workout|hrv|diet|meal|habit/i.test(k)) return 'health';
  if (/sched|calendar|routine|time|timer|pomodoro/i.test(k)) return 'schedule_rules';
  if (/person|people|family|friend|mentor|contact/i.test(k)) return 'people';
  if (/pref|style|rule|taste|tone/i.test(k)) return 'preferences';
  return 'facts_inventory';
}

export function normalizeSource(raw?: string | null): MemorySourceAi {
  const k = String(raw || '').trim().toLowerCase();
  if (VALID_SOURCES.has(k as MemorySourceAi)) return k as MemorySourceAi;
  if (k.includes('ultron')) return 'open_ultron';
  if (k.includes('vivaldi') || k.includes('copilot')) return 'vivaldi_copilot';
  if (k.includes('antigravity') || k.includes('agy')) return 'antigravity';
  if (k.includes('gemini')) return 'gemini_web';
  if (k.includes('claude')) return 'claude';
  if (k.includes('chatgpt') || k.includes('openai')) return 'chatgpt';
  if (k.includes('manual') || k.includes('user')) return 'manual';
  return 'kevin_os';
}

export function buildCoreMemoryBrief(memories: SharedMemoryItem[], maxItems = 12): {
  brief: string;
  count: number;
  wordCount: number;
} {
  const sorted = [...memories]
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.importance !== b.importance) return b.importance - a.importance;
      return b.recallCount - a.recallCount;
    })
    .slice(0, maxItems);

  const lines = [
    'Context about me (from my Kevin-OS Shared Memory Bank — apply these rules/preferences directly):',
    ...sorted.map((m) => {
      const label = MEMORY_TOPIC_MAP[m.topic]?.label || m.topic;
      return `- [${label}] ${m.title}: ${m.content}`;
    }),
  ];
  const brief = lines.join('\n');
  return {
    brief,
    count: sorted.length,
    wordCount: brief.split(/\s+/).filter(Boolean).length,
  };
}

function buildStarterMemories(): SharedMemoryItem[] {
  const now = new Date().toISOString();
  const seeds: Array<Omit<SharedMemoryItem, 'id' | 'createdAt' | 'updatedAt' | 'lastRecalledAt'>> = [
    {
      title: 'Schulich Winter 2027 (PoM1) Blocks',
      content: 'Currently in Schulich Medicine Year 1, Winter 2027 Principles of Medicine (PoM1): Cardiology, Respirology, Gastroenterology (GI), and Genitourinary (GU). All quizzes and study Q&A should stay scoped strictly to Winter 2027 unless Fall 2026 is explicitly asked.',
      topic: 'med_school',
      subtopic: 'Curriculum',
      tags: ['schulich', 'winter-2027', 'pom1'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: true,
      recallCount: 12,
    },
    {
      title: 'Active Winter 2027 Anki Decks',
      content: 'Active Anki decks are PoM1 (4,477 cards), PoM1_CLim (1,392 cards), and PoM1 Anatomy Lab Notes Bolded (808 suspended cards). Fall 2026 FoM decks (7,215 cards) are archived/suspended and excluded from new card generation and quizzing.',
      topic: 'med_school',
      subtopic: 'Anki',
      tags: ['anki', 'pom1', 'decks'],
      sourceAi: 'kevin_os',
      importance: 3,
      pinned: true,
      recallCount: 9,
    },
    {
      title: 'Notes → Anki Priority Calibration',
      content: 'Kevin often writes important lecture notes in black text and does not always highlight every discussed concept in red. Weight Anki card importance primarily by cross-content recurrence across notes, slides, transcripts, and block sessions; treat red highlights as a gentle optional boost only.',
      topic: 'med_school',
      subtopic: 'Anki',
      tags: ['anki', 'notes', 'recurrence'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: true,
      recallCount: 6,
    },
    {
      title: 'Timed Anatomy Online Modules Tagging',
      content: 'Anatomy sessions with bracketed minutes (e.g. "(118 minutes) Anatomy of the Heart") are treated as BOTH Online Modules and #Anatomy. Their lecture slides route to Lecture Slides and Mini-Text PDF Notes route to Anatomy.',
      topic: 'med_school',
      subtopic: 'Anatomy',
      tags: ['anatomy', 'modules', 'filing'],
      sourceAi: 'kevin_os',
      importance: 2,
      pinned: false,
      recallCount: 5,
    },
    {
      title: 'Pre-Written Note Styling (Maggie’s Notes + Template)',
      content: 'Pre-written lecture notes should emulate Maggie’s Med Notes structure (detailed slide/transcript synthesis with inline slide diagrams, clean visual hierarchy, bolded key terms, tables, and take-home summary). For DSSG/ISGL question sheets, answer every question thoroughly with numbered headings and reputable sources.',
      topic: 'med_school',
      subtopic: 'Notes',
      tags: ['gdocs', 'notes', 'dssg', 'isgl'],
      sourceAi: 'kevin_os',
      importance: 2,
      pinned: false,
      recallCount: 4,
    },
    {
      title: 'Protected Sleep Window (11 PM – 7 AM ET)',
      content: 'Never schedule study blocks, online modules, or tasks between 11:00 PM and 7:00 AM Eastern Time (America/New_York). Protect sleep consistency first.',
      topic: 'schedule_rules',
      subtopic: 'Sleep',
      tags: ['sleep', 'calendar', 'scheduling'],
      sourceAi: 'kevin_os',
      importance: 3,
      pinned: true,
      recallCount: 14,
    },
    {
      title: 'Online Module Duration & Calendar Colors',
      content: 'For online modules with bracketed durations, add 20 minutes and round UP to the nearest 30 minutes (e.g. 45m → 90m). Scheduled online modules start in Tomato color and flip to Sage when completed; Study Timer retroactive blocks use Basil on the School calendar.',
      topic: 'schedule_rules',
      subtopic: 'Calendar',
      tags: ['calendar', 'colors', 'modules'],
      sourceAi: 'kevin_os',
      importance: 2,
      pinned: true,
      recallCount: 8,
    },
    {
      title: 'Study Timer Paused Time Rule',
      content: 'Paused time during Study Timer / Pomodoro sessions must be excluded from total studied time statistics and charts.',
      topic: 'schedule_rules',
      subtopic: 'Study Timer',
      tags: ['pomodoro', 'timer'],
      sourceAi: 'kevin_os',
      importance: 2,
      pinned: false,
      recallCount: 3,
    },
    {
      title: 'Primary Devices & Browser Stack',
      content: 'Primary workstation: Windows 11 desktop (AMD 12-core, 32 GB RAM, NVIDIA RTX 3070 8 GB VRAM) using Vivaldi browser. Secondary devices: MacBook (Vivaldi + Co-Pilot extension) and iPhone (Kevin-OS PWA + AnkiMobile).',
      topic: 'facts_inventory',
      subtopic: 'Hardware',
      tags: ['windows', 'rtx3070', 'vivaldi', 'macbook', 'iphone'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: true,
      recallCount: 10,
    },
    {
      title: 'Kevin-OS Architecture & Deployment',
      content: 'Kevin-OS runs on Next.js App Router + Supabase + Vercel (https://kevin-os-xr4m.vercel.app), paired with Electron Desktop Companion (:43127), Vivaldi MV3 Co-Pilot extension (v1.5.0), and secured /api/mcp bridge.',
      topic: 'projects',
      subtopic: 'Kevin-OS',
      tags: ['nextjs', 'supabase', 'vercel', 'mcp'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: false,
      recallCount: 7,
    },
    {
      title: 'OpenUltron Voice & Live Pilot Setup',
      content: 'OpenUltron is installed locally at C:\\Users\\Kevin\\Desktop\\OpenUltron (isolated Python 3.12 via uv + Ollama qwen3.5:2b on RTX 3070 + faster-whisper) and natively wired to Kevin-OS via /api/mcp for hands-free voice and live Windows Pilot control.',
      topic: 'projects',
      subtopic: 'OpenUltron',
      tags: ['openultron', 'voice', 'ollama', 'pilot'],
      sourceAi: 'open_ultron',
      importance: 2,
      pinned: false,
      recallCount: 4,
    },
    {
      title: 'Quota & Efficiency Preference',
      content: 'Conserve Gemini API quota: prefer deterministic local scripts, DOM extraction, or free NVIDIA NIM / local Ollama models over unnecessary heavy cloud LLM calls.',
      topic: 'preferences',
      subtopic: 'AI Budget',
      tags: ['quota', 'gemini', 'efficiency'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: true,
      recallCount: 8,
    },
    {
      title: 'Safety & Approval Before Mutations',
      content: 'Always keep safety approvals and backups before destructive changes (1-click Anki Approval Inbox with local JSON backups, 1-click Undo on Kevin-OS actions, draft-only emails by default, ask before installing third-party repos).',
      topic: 'preferences',
      subtopic: 'Safety',
      tags: ['safety', 'undo', 'approvals'],
      sourceAi: 'antigravity',
      importance: 3,
      pinned: true,
      recallCount: 9,
    },
    {
      title: 'Daily Habits & Health Tracking',
      content: 'Tracks Wake Up On Time, Gym Workout (auto-checked via Hevy workouts), Journaling, and Anki (auto-checked at 0 review+learning due), plus sleep hours, HRV, resting heart rate, and steps in Supabase.',
      topic: 'health',
      subtopic: 'Habits',
      tags: ['habits', 'sleep', 'hrv', 'hevy'],
      sourceAi: 'kevin_os',
      importance: 2,
      pinned: false,
      recallCount: 5,
    },
    {
      title: 'Schulich Medicine / UWO Identity',
      content: 'Medical student at Schulich School of Medicine & Dentistry, Western University (London, ON, Canada). Shopping/pricing research should default to Canadian retailers and CAD pricing.',
      topic: 'people',
      subtopic: 'Profile',
      tags: ['western', 'uwo', 'canada', 'cad'],
      sourceAi: 'vivaldi_copilot',
      importance: 2,
      pinned: false,
      recallCount: 6,
    },
    {
      title: 'Reel Workflow Intake Cue',
      content: 'Sending "Reel <URL>" in Antigravity runs the automated AI Workflow Lab audit (ingest_video.py + native mp4 video/audio inspection + 5-step Anti-Hype Filter against STACK.md/CONTEXT.md) before installing anything.',
      topic: 'projects',
      subtopic: 'Workflow Lab',
      tags: ['reel', 'workflow-lab', 'antigravity'],
      sourceAi: 'antigravity',
      importance: 2,
      pinned: false,
      recallCount: 3,
    },
  ];

  return seeds.map((s) => ({
    ...s,
    id: crypto.randomUUID(),
    lastRecalledAt: now,
    createdAt: now,
    updatedAt: now,
  }));
}

function normalizeMemoryItem(raw: Record<string, unknown>): SharedMemoryItem {
  const now = new Date().toISOString();
  const imp = Number(raw.importance);
  const importance: 1 | 2 | 3 = imp >= 3 ? 3 : imp <= 1 ? 1 : 2;
  return {
    id: String(raw.id || crypto.randomUUID()),
    title: String(raw.title || 'Untitled Memory').trim().slice(0, 120),
    content: String(raw.content || '').trim().slice(0, 2000),
    topic: normalizeTopic(raw.topic as string),
    subtopic: raw.subtopic ? String(raw.subtopic).trim().slice(0, 48) : undefined,
    tags: Array.isArray(raw.tags)
      ? Array.from(
          new Set(
            raw.tags
              .map((t) => String(t || '').trim().toLowerCase().replace(/^#/, ''))
              .filter(Boolean)
          )
        ).slice(0, 10)
      : [],
    sourceAi: normalizeSource(raw.sourceAi as string),
    importance,
    pinned: Boolean(raw.pinned),
    recallCount: Math.max(0, Math.round(Number(raw.recallCount) || 0)),
    lastRecalledAt: raw.lastRecalledAt ? String(raw.lastRecalledAt) : null,
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now),
  };
}

function getSb() {
  return supabaseAdmin || supabase;
}

async function writeMemoryStore(payload: SharedMemoryStorePayload): Promise<void> {
  const sb = getSb();
  if (!sb) throw new Error('Supabase is not configured');
  const { error } = await sb.from('school_items').upsert({
    uid: SYSTEM_SHARED_MEMORY_UID,
    title: 'System Shared AI Memory Bank',
    category: 'system',
    is_completed: false,
    is_scheduled: false,
    target_calendar: JSON.stringify(payload),
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function loadAllMemories(): Promise<SharedMemoryItem[]> {
  const sb = getSb();
  if (!sb) return buildStarterMemories();

  const { data } = await sb
    .from('school_items')
    .select('target_calendar')
    .eq('uid', SYSTEM_SHARED_MEMORY_UID)
    .maybeSingle();

  if (data?.target_calendar) {
    try {
      const parsed = JSON.parse(data.target_calendar) as Partial<SharedMemoryStorePayload>;
      if (parsed && Array.isArray(parsed.memories)) {
        return parsed.memories.map((m) =>
          normalizeMemoryItem(m as unknown as Record<string, unknown>)
        );
      }
    } catch {
      // fall through to seed
    }
  }

  const seeded = buildStarterMemories();
  await writeMemoryStore({
    seeded: true,
    memories: seeded,
    updatedAt: new Date().toISOString(),
  });
  return seeded;
}

export async function saveMemory(params: {
  title?: string;
  content: string;
  topic?: string;
  subtopic?: string;
  tags?: string[];
  sourceAi?: string;
  importance?: number;
  pinned?: boolean;
}): Promise<{ memory: SharedMemoryItem; updatedExisting: boolean }> {
  const content = String(params.content || '').trim();
  if (!content) throw new Error('Memory content is required.');

  const secretHit = detectSecretInMemory(`${params.title || ''} ${content}`);
  if (secretHit) {
    throw new Error(
      `Blocked for security: looks like a ${secretHit}. Keep credentials and secrets out of the Shared Memory Bank.`
    );
  }

  const memories = await loadAllMemories();
  const now = new Date().toISOString();
  const topic = normalizeTopic(params.topic || `${params.title || ''} ${content}`);
  const title =
    (params.title || '').trim().slice(0, 120) ||
    content.split(/[.!?\n]/)[0].trim().slice(0, 72) ||
    'Saved Memory';

  // Smart dedup: if an existing memory shares the exact same normalized title, update it cleanly!
  const titleNorm = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const existingIdx = memories.findIndex(
    (m) => m.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === titleNorm
  );

  const normalizedTags = Array.isArray(params.tags)
    ? Array.from(
        new Set(
          params.tags
            .map((t) => String(t || '').trim().toLowerCase().replace(/^#/, ''))
            .filter(Boolean)
        )
      ).slice(0, 10)
    : [];

  if (existingIdx !== -1) {
    const prev = memories[existingIdx];
    const updated: SharedMemoryItem = {
      ...prev,
      title,
      content,
      topic: params.topic ? topic : prev.topic,
      subtopic: params.subtopic !== undefined ? params.subtopic.trim() || undefined : prev.subtopic,
      tags: normalizedTags.length > 0 ? Array.from(new Set([...prev.tags, ...normalizedTags])).slice(0, 10) : prev.tags,
      sourceAi: normalizeSource(params.sourceAi || prev.sourceAi),
      importance: params.importance ? (params.importance >= 3 ? 3 : params.importance <= 1 ? 1 : 2) : prev.importance,
      pinned: typeof params.pinned === 'boolean' ? params.pinned : prev.pinned,
      updatedAt: now,
    };
    memories[existingIdx] = updated;
    await writeMemoryStore({ seeded: true, memories, updatedAt: now });
    return { memory: updated, updatedExisting: true };
  }

  const created: SharedMemoryItem = {
    id: crypto.randomUUID(),
    title,
    content,
    topic,
    subtopic: params.subtopic?.trim() || undefined,
    tags: normalizedTags,
    sourceAi: normalizeSource(params.sourceAi),
    importance: params.importance ? (params.importance >= 3 ? 3 : params.importance <= 1 ? 1 : 2) : 2,
    pinned: Boolean(params.pinned),
    recallCount: 0,
    lastRecalledAt: null,
    createdAt: now,
    updatedAt: now,
  };

  memories.unshift(created);
  await writeMemoryStore({ seeded: true, memories, updatedAt: now });
  return { memory: created, updatedExisting: false };
}

export async function updateMemory(
  id: string,
  patch: Partial<Pick<SharedMemoryItem, 'title' | 'content' | 'topic' | 'subtopic' | 'tags' | 'importance' | 'pinned'>>
): Promise<SharedMemoryItem> {
  const secretHit = detectSecretInMemory(`${patch.title || ''} ${patch.content || ''}`);
  if (secretHit) {
    throw new Error(`Blocked for security: looks like a ${secretHit}.`);
  }

  const memories = await loadAllMemories();
  const idx = memories.findIndex((m) => m.id === id);
  if (idx === -1) throw new Error('Memory not found.');

  const prev = memories[idx];
  const now = new Date().toISOString();
  const next: SharedMemoryItem = {
    ...prev,
    ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim().slice(0, 120) } : {}),
    ...(typeof patch.content === 'string' && patch.content.trim() ? { content: patch.content.trim().slice(0, 2000) } : {}),
    ...(patch.topic ? { topic: normalizeTopic(patch.topic) } : {}),
    ...(patch.subtopic !== undefined ? { subtopic: patch.subtopic?.trim() || undefined } : {}),
    ...(Array.isArray(patch.tags)
      ? {
          tags: Array.from(
            new Set(patch.tags.map((t) => String(t || '').trim().toLowerCase().replace(/^#/, '')).filter(Boolean))
          ).slice(0, 10),
        }
      : {}),
    ...(patch.importance ? { importance: patch.importance >= 3 ? 3 : patch.importance <= 1 ? 1 : 2 } : {}),
    ...(typeof patch.pinned === 'boolean' ? { pinned: patch.pinned } : {}),
    updatedAt: now,
  };

  memories[idx] = next;
  await writeMemoryStore({ seeded: true, memories, updatedAt: now });
  return next;
}

export async function forgetMemory(params: {
  id?: string;
  query?: string;
}): Promise<{ deleted: SharedMemoryItem[]; remainingCount: number }> {
  const memories = await loadAllMemories();
  let deleted: SharedMemoryItem[] = [];

  if (params.id) {
    deleted = memories.filter((m) => m.id === params.id);
  } else if (params.query && params.query.trim()) {
    const q = params.query.trim().toLowerCase();
    const exact = memories.filter(
      (m) => m.title.toLowerCase() === q || m.content.toLowerCase() === q
    );
    if (exact.length > 0) {
      deleted = exact;
    } else {
      const words = q.split(/\s+/).filter((w) => w.length >= 3);
      const scored = memories
        .map((m) => {
          const hay = `${m.title} ${m.content} ${m.tags.join(' ')}`.toLowerCase();
          const hits = words.filter((w) => hay.includes(w)).length;
          return { m, hits, ratio: words.length > 0 ? hits / words.length : 0 };
        })
        .filter((x) => x.hits >= 1 && x.ratio >= 0.5)
        .sort((a, b) => b.hits - a.hits);
      if (scored[0]) deleted = [scored[0].m];
    }
  }

  if (deleted.length === 0) {
    return { deleted: [], remainingCount: memories.length };
  }

  const delIds = new Set(deleted.map((d) => d.id));
  const next = memories.filter((m) => !delIds.has(m.id));
  await writeMemoryStore({ seeded: true, memories: next, updatedAt: new Date().toISOString() });
  return { deleted, remainingCount: next.length };
}

export async function recallMemories(params: {
  query?: string;
  topic?: string;
  includePinned?: boolean;
  limit?: number;
  bumpRecallCount?: boolean;
}): Promise<SharedMemoryItem[]> {
  const memories = await loadAllMemories();
  const limit = Math.min(30, Math.max(1, params.limit || 10));
  const q = String(params.query || '').trim().toLowerCase();
  const topicFilter = params.topic ? normalizeTopic(params.topic) : null;

  const pool = topicFilter ? memories.filter((m) => m.topic === topicFilter) : memories;

  let picked: SharedMemoryItem[];
  if (!q) {
    picked = [...pool]
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.importance !== b.importance) return b.importance - a.importance;
        return b.recallCount - a.recallCount;
      })
      .slice(0, limit);
  } else {
    const terms = Array.from(
      new Set(
        q
          .replace(/[^a-z0-9\s-]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 3)
      )
    );
    const scored = pool.map((m) => {
      const titleLow = m.title.toLowerCase();
      const contentLow = m.content.toLowerCase();
      const tagStr = `${m.tags.join(' ')} ${m.subtopic || ''} ${MEMORY_TOPIC_MAP[m.topic]?.label || ''}`.toLowerCase();
      let score = 0;
      if (titleLow.includes(q) || contentLow.includes(q)) score += 6;
      for (const t of terms) {
        if (titleLow.includes(t)) score += 3;
        if (tagStr.includes(t)) score += 2.2;
        if (contentLow.includes(t)) score += 1.2;
      }
      if (params.includePinned && m.pinned) score += 1.8;
      if (score > 0) score += m.importance * 0.25;
      return { m, score };
    });

    const matched = scored
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.m);

    if (params.includePinned) {
      const ids = new Set(matched.map((m) => m.id));
      for (const pm of pool.filter((m) => m.pinned && !ids.has(m.id)).slice(0, 6)) {
        matched.push(pm);
      }
    }
    picked = matched.slice(0, limit);
  }

  if (params.bumpRecallCount && picked.length > 0) {
    const now = new Date().toISOString();
    const hitIds = new Set(picked.map((p) => p.id));
    const updatedAll = memories.map((m) =>
      hitIds.has(m.id) ? { ...m, recallCount: m.recallCount + 1, lastRecalledAt: now } : m
    );
    writeMemoryStore({ seeded: true, memories: updatedAll, updatedAt: now }).catch(() => {});
  }

  return picked;
}

export function formatMemoriesForPrompt(memories: SharedMemoryItem[]): string {
  if (memories.length === 0) return '';
  return memories
    .map(
      (m) =>
        `- [${MEMORY_TOPIC_MAP[m.topic]?.label || m.topic}${m.pinned ? ' · CORE' : ''}] ${m.title}: ${m.content}`
    )
    .join('\n');
}

export function computeMemoryBankStats(memories: SharedMemoryItem[]): MemoryBankStats {
  const totalMemories = memories.length;
  const pinnedCount = memories.filter((m) => m.pinned).length;
  const totalRecalls = memories.reduce((sum, m) => sum + (m.recallCount || 0), 0);
  const knowledgeScore =
    totalMemories * 150 +
    pinnedCount * 220 +
    totalRecalls * 35 +
    memories.reduce((sum, m) => sum + m.importance * 60, 0);

  const RANKS = [
    { tier: 1, name: 'SPARK', min: 0 },
    { tier: 2, name: 'ORBIT', min: 1500 },
    { tier: 3, name: 'PULSAR', min: 3500 },
    { tier: 4, name: 'CONSTELLATION', min: 6500 },
    { tier: 5, name: 'NEBULA', min: 11000 },
    { tier: 6, name: 'QUASAR', min: 18000 },
    { tier: 7, name: 'SUPERNOVA', min: 28000 },
  ];
  let currentRank = RANKS[0];
  let nextRank: (typeof RANKS)[number] | null = RANKS[1];
  for (let i = 0; i < RANKS.length; i += 1) {
    if (knowledgeScore >= RANKS[i].min) {
      currentRank = RANKS[i];
      nextRank = RANKS[i + 1] || null;
    }
  }

  const byTopic = new Map<MemoryTopic, { count: number; recalls: number }>();
  for (const t of MEMORY_TOPICS) byTopic.set(t.key, { count: 0, recalls: 0 });
  const sourceCounts: Record<MemorySourceAi, number> = {
    kevin_os: 0,
    open_ultron: 0,
    vivaldi_copilot: 0,
    antigravity: 0,
    gemini_web: 0,
    claude: 0,
    chatgpt: 0,
    manual: 0,
  };

  for (const m of memories) {
    const entry = byTopic.get(m.topic);
    if (entry) {
      entry.count += 1;
      entry.recalls += m.recallCount || 0;
    }
    sourceCounts[m.sourceAi] = (sourceCounts[m.sourceAi] || 0) + 1;
  }

  const topicDistribution = MEMORY_TOPICS.map((meta) => {
    const entry = byTopic.get(meta.key) || { count: 0, recalls: 0 };
    const pct = totalMemories > 0 ? Math.round((entry.count / totalMemories) * 100) : 0;
    const starTier: 'RADIANT STAR' | 'BRIGHT STAR' | 'CLEAR STAR' | 'SOFT STAR' =
      entry.count >= 5 || entry.recalls >= 25
        ? 'RADIANT STAR'
        : entry.count >= 3 || entry.recalls >= 12
        ? 'BRIGHT STAR'
        : entry.count >= 2
        ? 'CLEAR STAR'
        : 'SOFT STAR';
    return {
      topic: meta.key,
      label: meta.label,
      biomeName: meta.biomeName,
      color: meta.color,
      count: entry.count,
      pct,
      recalls: entry.recalls,
      starTier,
    };
  }).sort((a, b) => b.count - a.count);

  return {
    totalMemories,
    pinnedCount,
    totalRecalls,
    knowledgeScore,
    rankName: currentRank.name,
    rankTier: currentRank.tier,
    nextRankName: nextRank?.name || null,
    pointsToNextRank: nextRank ? Math.max(0, nextRank.min - knowledgeScore) : 0,
    topicDistribution,
    sourceCounts,
  };
}
