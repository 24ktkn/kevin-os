export type MemoryTopic =
  | 'med_school'
  | 'projects'
  | 'preferences'
  | 'health'
  | 'people'
  | 'facts_inventory'
  | 'schedule_rules';

export type MemorySourceAi =
  | 'kevin_os'
  | 'open_ultron'
  | 'vivaldi_copilot'
  | 'antigravity'
  | 'gemini_web'
  | 'claude'
  | 'chatgpt'
  | 'manual';

export interface SharedMemoryItem {
  id: string;
  title: string;
  content: string;
  topic: MemoryTopic;
  subtopic?: string;
  tags: string[];
  sourceAi: MemorySourceAi;
  importance: 1 | 2 | 3; // 1 = Soft Star, 2 = Clear Star, 3 = Radiant/Core
  pinned: boolean;
  recallCount: number;
  lastRecalledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryTopicMeta {
  key: MemoryTopic;
  label: string;
  biomeName: string;
  color: string;
  glowColor: string;
  topColor: string;
  leftColor: string;
  rightColor: string;
  accentColor: string;
  description: string;
}

export const MEMORY_TOPICS: MemoryTopicMeta[] = [
  {
    key: 'med_school',
    label: 'Med School & Study',
    biomeName: 'Frost Glacier',
    color: '#67e8f9',
    glowColor: 'rgba(103, 232, 249, 0.55)',
    topColor: '#e0f2fe',
    leftColor: '#93c5fd',
    rightColor: '#38bdf8',
    accentColor: '#0ea5e9',
    description: 'Schulich Medicine blocks, Anki decks, study methods & exam rules',
  },
  {
    key: 'projects',
    label: 'Kevin-OS & Tech',
    biomeName: 'Ember Canyon',
    color: '#fb923c',
    glowColor: 'rgba(251, 146, 60, 0.55)',
    topColor: '#fdba74',
    leftColor: '#ea580c',
    rightColor: '#9a3412',
    accentColor: '#f97316',
    description: 'Kevin-OS stack, OpenUltron, Vivaldi extension, coding & repos',
  },
  {
    key: 'preferences',
    label: 'Preferences & Style',
    biomeName: 'Amethyst Peaks',
    color: '#c084fc',
    glowColor: 'rgba(192, 132, 252, 0.55)',
    topColor: '#d8b4fe',
    leftColor: '#9333ea',
    rightColor: '#581c87',
    accentColor: '#a855f7',
    description: 'AI workflow rules, communication taste, browser & tool choices',
  },
  {
    key: 'health',
    label: 'Health & Fitness',
    biomeName: 'Emerald Grove',
    color: '#34d399',
    glowColor: 'rgba(52, 211, 153, 0.55)',
    topColor: '#6ee7b7',
    leftColor: '#059669',
    rightColor: '#065f46',
    accentColor: '#10b981',
    description: 'Sleep targets, workouts, biometrics, nutrition & habits',
  },
  {
    key: 'schedule_rules',
    label: 'Schedule & Routines',
    biomeName: 'Astral Terrace',
    color: '#818cf8',
    glowColor: 'rgba(129, 140, 248, 0.55)',
    topColor: '#a5b4fc',
    leftColor: '#4f46e5',
    rightColor: '#312e81',
    accentColor: '#6366f1',
    description: 'Calendar colors, sleep protection windows & timeblocking rules',
  },
  {
    key: 'people',
    label: 'People & Network',
    biomeName: 'Lagoon Isles',
    color: '#f472b6',
    glowColor: 'rgba(244, 114, 182, 0.55)',
    topColor: '#f9a8d4',
    leftColor: '#db2777',
    rightColor: '#831843',
    accentColor: '#ec4899',
    description: 'Family, classmates, mentors, supervisors & key contacts',
  },
  {
    key: 'facts_inventory',
    label: 'Facts & Inventory',
    biomeName: 'Solar Dunes',
    color: '#facc15',
    glowColor: 'rgba(250, 204, 21, 0.55)',
    topColor: '#fde047',
    leftColor: '#ca8a04',
    rightColor: '#713f12',
    accentColor: '#eab308',
    description: 'Devices, hardware specs, goals, warranties & reference notes',
  },
];

export const MEMORY_TOPIC_MAP: Record<MemoryTopic, MemoryTopicMeta> = Object.fromEntries(
  MEMORY_TOPICS.map((t) => [t.key, t])
) as Record<MemoryTopic, MemoryTopicMeta>;

export const MEMORY_SOURCE_LABELS: Record<MemorySourceAi, { label: string; color: string }> = {
  kevin_os: { label: 'Kevin-OS', color: '#22d3ee' },
  open_ultron: { label: 'OpenUltron', color: '#f43f5e' },
  vivaldi_copilot: { label: 'Vivaldi', color: '#fb923c' },
  antigravity: { label: 'Antigravity', color: '#a855f7' },
  gemini_web: { label: 'Gemini Web', color: '#60a5fa' },
  claude: { label: 'Claude', color: '#f59e0b' },
  chatgpt: { label: 'ChatGPT', color: '#10b981' },
  manual: { label: 'Manual', color: '#34d399' },
};

export interface MemoryBankStats {
  totalMemories: number;
  pinnedCount: number;
  totalRecalls: number;
  knowledgeScore: number;
  rankName: string;
  rankTier: number;
  nextRankName: string | null;
  pointsToNextRank: number;
  topicDistribution: Array<{
    topic: MemoryTopic;
    label: string;
    biomeName: string;
    color: string;
    count: number;
    pct: number;
    recalls: number;
    starTier: 'RADIANT STAR' | 'BRIGHT STAR' | 'CLEAR STAR' | 'SOFT STAR';
  }>;
  sourceCounts: Record<MemorySourceAi, number>;
}
