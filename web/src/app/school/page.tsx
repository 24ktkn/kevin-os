'use client';

import React, { Suspense, useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  BookOpen,
  Bot,
  Brain,
  Calendar,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Database,
  FileText,
  GraduationCap,
  KeyRound,
  Laptop,
  Layers,
  PanelLeft,
  Search,
  Settings,
  Sparkles,
  Target,
  Timer,
} from 'lucide-react';
import { SchoolCommandTab, SchoolStudyProfile } from '@/types/school';
import SchoolPlannerTab from '@/components/school/SchoolPlannerTab';
import SchoolSettingsModal from '@/components/school/SchoolSettingsModal';
import NotebooksTab from '@/components/school/NotebooksTab';
import NotebookWorkspaceTab from '@/components/school/NotebookWorkspaceTab';
import StudyStudioTab from '@/components/school/StudyStudioTab';
import AssignmentsTab from '@/components/school/AssignmentsTab';
import QuestionBankTab from '@/components/school/QuestionBankTab';
import WeakSpotsTab from '@/components/school/WeakSpotsTab';
import KnowledgeVaultTab from '@/components/school/KnowledgeVaultTab';
import MedTutorTab from '@/components/school/MedTutorTab';
import StudyTimerTab from '@/components/school/StudyTimerTab';
import WeeklyPrepWizardModal from '@/components/school/WeeklyPrepWizardModal';
import AnkiCommandCenter from '@/components/anki/AnkiCommandCenter';

const VALID_TABS: SchoolCommandTab[] = [
  'planner',
  'workspace',
  'studio',
  'study',
  'notebooks',
  'assignments',
  'qbank',
  'weakspots',
  'anki',
  'vault',
  'tutor',
];

const DEFAULT_PROFILE: SchoolStudyProfile = {
  id: 'default',
  student_name: 'Kevin Nguyen',
  school_name: 'Schulich School of Medicine & Dentistry (UWO)',
  program_year: 'M1',
  sleep_start: '23:00',
  sleep_end: '07:00',
  onedrive_root_path: 'C:\\Users\\Kevin\\OneDrive - The University of Western Ontario\\Schulich Medicine',
  gdrive_folder_id: '1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw',
  in_app_model: 'gemini-4-hydrogen',
  heavy_model: 'gemini-4-hydrogen',
  ocr_model: 'gemini-4-hydrogen',
  paid_api_enabled: false,
  use_google_search_grounding: false,
  notes_mirror_enabled: true,
  anki_active_cap: 65,
  dssg_style_exemplar: '',
  isgl_style_exemplar: '',
  never_do_rules: [],
  elentra_sso_status: 'disconnected',
};

interface AvailableModelOption {
  id: string;
  label: string;
  tier: string;
  description: string;
}

function MedSchoolCommandCenterInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = (searchParams.get('tab') || 'planner').toLowerCase() as SchoolCommandTab;
  const activeTab: SchoolCommandTab = VALID_TABS.includes(rawTab) ? rawTab : 'planner';
  const urlSessionId = searchParams.get('sessionId') || '';

  const [profile, setProfile] = useState<SchoolStudyProfile>(DEFAULT_PROFILE);
  const [availableModels, setAvailableModels] = useState<AvailableModelOption[]>([
    {
      id: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen (Free Tier · Default)',
      tier: 'free',
      description: '1M context, fast multimodal reasoning.',
    },
  ]);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [headerCompact, setHeaderCompact] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem('kevin_os_school_header_compact_v1') === 'true') {
        setHeaderCompact(true);
      }
    } catch {
      // ignore
    }
  }, []);

  const toggleHeaderCompact = () => {
    setHeaderCompact((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('kevin_os_school_header_compact_v1', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [desktopStatus, setDesktopStatus] = useState<{
    isDesktop: boolean;
    ankiConnected?: boolean;
    elentraSsoStatus?: string;
    watcherActive?: boolean;
  }>({ isDesktop: false });

  // Cross-tab focus handoff state
  const [focusedNotebookSearch, setFocusedNotebookSearch] = useState('');
  const [focusedNotebookSessionId, setFocusedNotebookSessionId] = useState(urlSessionId);

  useEffect(() => {
    if (urlSessionId) {
      setFocusedNotebookSessionId(urlSessionId);
    }
  }, [urlSessionId]);
  const [qbankStatusFilter, setQbankStatusFilter] = useState<'all' | 'unseen' | 'done' | 'missed' | 'flagged'>('all');
  const [qbankTopicFilter, setQbankTopicFilter] = useState('all');
  const [ankiInitialSubTab, setAnkiInitialSubTab] = useState<'overview' | 'review' | 'browser' | 'ai' | 'leeches'>('overview');

  const loadProfile = useCallback(async () => {
    try {
      const res = await fetch('/api/school/profile');
      const data = await res.json();
      if (data.success) {
        if (data.profile) setProfile(data.profile);
        if (Array.isArray(data.availableModels)) setAvailableModels(data.availableModels);
        setNeedsMigration(Boolean(data.needsMigration));
      }
    } catch {
      // non-fatal
    }
  }, []);

  const refreshDesktopStatus = useCallback(() => {
    if (typeof window !== 'undefined' && window.kevinDesktop?.isDesktop) {
      window.kevinDesktop
        .getStatus()
        .then((st) =>
          setDesktopStatus({
            isDesktop: true,
            ankiConnected: st.ankiConnected,
            elentraSsoStatus: st.elentraSsoStatus,
            watcherActive: st.watcherActive,
          })
        )
        .catch(() => setDesktopStatus({ isDesktop: true }));
    }
  }, []);

  useEffect(() => {
    void loadProfile();
    refreshDesktopStatus();
  }, [loadProfile, refreshDesktopStatus]);

  const setTab = (nextTab: SchoolCommandTab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', nextTab);
    router.replace(`/school?${params.toString()}`, { scroll: false });
  };

  const handleDesktopElentraLogin = async () => {
    if (!window.kevinDesktop?.openElentraLogin) return;
    await window.kevinDesktop.openElentraLogin();
    refreshDesktopStatus();
  };

  const navTabs: Array<{
    key: SchoolCommandTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { key: 'planner', label: 'Planner & Elentra', shortLabel: 'Planner', icon: Calendar },
    { key: 'workspace', label: 'Notebook Workspace', shortLabel: 'Workspace', icon: PanelLeft },
    { key: 'studio', label: 'Study Studio', shortLabel: 'Studio', icon: Layers },
    { key: 'study', label: 'Study Timer', shortLabel: 'Timer', icon: Timer },
    { key: 'notebooks', label: 'Lectures & Files', shortLabel: 'Lectures', icon: BookOpen },
    { key: 'assignments', label: 'DSSG & ISGL Prep', shortLabel: 'DSSG/ISGL', icon: FileText },
    { key: 'qbank', label: 'Question Bank', shortLabel: 'Q-Bank', icon: ClipboardCheck },
    { key: 'weakspots', label: 'Weak Spots & Errata', shortLabel: 'Weak Spots', icon: Target },
    { key: 'anki', label: 'Anki Studio', shortLabel: 'Anki', icon: Brain },
    { key: 'vault', label: 'Clerkship Vault', shortLabel: 'Vault', icon: Search },
    { key: 'tutor', label: 'AI Tutor', shortLabel: 'Tutor', icon: Bot },
  ];

  return (
    <div className="min-h-screen bg-[#0A0A0D] text-white">
      {/* Unified Med School Command Center Header (Collapsible top banner for max vertical space!) */}
      <header
        className={`sticky top-0 z-30 border-b border-zinc-800/80 bg-[#0F0F14]/95 backdrop-blur-md px-4 sm:px-6 ${
          headerCompact ? 'py-2' : 'pt-3.5 pb-2.5 space-y-3'
        }`}
      >
        {!headerCompact && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-cyan-500 via-blue-600 to-indigo-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
                <GraduationCap className="h-5 w-5 text-white" />
              </div>
              <div>
                <h1 className="text-base font-semibold tracking-tight text-white flex items-center gap-2 flex-wrap">
                  <span>Med School Command Center</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/25 font-mono">
                    Schulich {profile.program_year || 'M1'}
                  </span>
                </h1>
                <p className="text-xs text-zinc-400">
                  Elentra · Split-Screen Workspace · Study Studio · Timer · DSSG/ISGL · Q-Bank · Anki Studio · Clerkship Vault
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {desktopStatus.isDesktop && (
                <button
                  onClick={handleDesktopElentraLogin}
                  className={`inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border transition cursor-pointer ${
                    desktopStatus.elentraSsoStatus === 'connected'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-200 hover:bg-amber-500/25'
                  }`}
                  title="Persistent Western SSO Session in Kevin-OS Desktop"
                >
                  {desktopStatus.elentraSsoStatus === 'connected' ? (
                    <Laptop className="h-3.5 w-3.5" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {desktopStatus.elentraSsoStatus === 'connected'
                      ? 'Desktop · Elentra SSO ✓'
                      : 'Sign in Elentra SSO'}
                  </span>
                </button>
              )}

              <button
                onClick={() => setWizardOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 transition shadow-sm shadow-indigo-500/20 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Plan My Week</span>
              </button>

              <button
                onClick={() => setSettingsOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition cursor-pointer"
                title="Study Profile, Gemini Model Picker & DSSG/ISGL Style Settings"
              >
                <Settings className="h-3.5 w-3.5 text-cyan-400" />
                <span className="hidden sm:inline">Settings</span>
              </button>
            </div>
          </div>
        )}

        {/* Command Bar + Compact Header Toggle */}
        <div className="flex items-center gap-2">
          <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none flex-1 min-w-0">
            {navTabs.map((t) => {
              const Icon = t.icon;
              const isActive = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                    isActive
                      ? 'bg-gradient-to-r from-cyan-500/20 to-indigo-500/20 text-white border border-cyan-500/40 shadow-sm'
                      : 'bg-[#121218] text-zinc-400 hover:text-zinc-200 border border-zinc-800/70 hover:border-zinc-700'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-cyan-300' : 'text-zinc-400'}`} />
                  <span className="hidden sm:inline">{t.label}</span>
                  <span className="sm:hidden">{t.shortLabel}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={toggleHeaderCompact}
            className="p-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-white transition shrink-0 cursor-pointer"
            title={headerCompact ? 'Expand Med School Command Center header' : 'Collapse top banner for more screen height'}
          >
            {headerCompact ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* Main Container (expands 100% edge-to-edge on ultrawide monitors for Split-Screen Workspace, Studio & Lectures!) */}
      <main
        className={
          activeTab === 'workspace' || activeTab === 'studio'
            ? 'w-full max-w-none px-2 sm:px-3 py-2 space-y-2'
            : activeTab === 'notebooks'
            ? 'w-full max-w-none px-3 sm:px-5 py-4 space-y-5'
            : 'max-w-7xl mx-auto px-4 sm:px-8 py-6 space-y-6'
        }
      >
        {needsMigration && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 text-xs space-y-1.5">
            <div className="font-semibold text-amber-200 flex items-center gap-2">
              <Database className="h-4 w-4 text-amber-400" />
              One-Time Supabase Migration Required for Med School Study Engine
            </div>
            <p className="text-zinc-300 leading-relaxed">
              Run{' '}
              <code className="text-cyan-300 bg-zinc-900 px-1.5 py-0.5 rounded">
                web/supabase_migrations/add_med_school_study_engine.sql
              </code>{' '}
              in your{' '}
              <a
                href="https://supabase.com/dashboard/project/lqjdolzbzxrqlpykospy/sql/new"
                target="_blank"
                rel="noreferrer"
                className="text-cyan-300 underline hover:text-cyan-200"
              >
                Supabase SQL Editor
              </a>{' '}
              to unlock Editable Lecture Notebooks, DSSG/ISGL Prep, Question Bank, Weak Spots, and the Multimodal Clerkship Knowledge Vault.
            </p>
          </div>
        )}

        {activeTab === 'planner' && (
          <SchoolPlannerTab
            onOpenWeeklyWizard={() => setWizardOpen(true)}
            onOpenNotebookForTitle={(title) => {
              setFocusedNotebookSearch(title);
              setTab('notebooks');
            }}
          />
        )}

        {activeTab === 'workspace' && (
          <NotebookWorkspaceTab
            initialSessionId={focusedNotebookSessionId}
            headerCompact={headerCompact}
            onJumpToAnkiInbox={() => {
              setAnkiInitialSubTab('ai');
              setTab('anki');
            }}
          />
        )}

        {activeTab === 'studio' && (
          <StudyStudioTab
            headerCompact={headerCompact}
            onOpenInWorkspace={(sessionId) => {
              setFocusedNotebookSessionId(sessionId);
              setTab('workspace');
            }}
            onOpenAnkiInbox={() => {
              setAnkiInitialSubTab('ai');
              setTab('anki');
            }}
            onOpenQbank={() => setTab('qbank')}
          />
        )}

        {activeTab === 'study' && <StudyTimerTab />}

        {activeTab === 'notebooks' && (
          <NotebooksTab
            initialSearch={focusedNotebookSearch}
            initialSessionId={focusedNotebookSessionId}
            onJumpToSessionAnkiAudit={() => {
              setAnkiInitialSubTab('ai');
              setTab('anki');
            }}
          />
        )}

        {activeTab === 'assignments' && <AssignmentsTab />}

        {activeTab === 'qbank' && (
          <QuestionBankTab
            initialStatusFilter={qbankStatusFilter}
            initialTopicFilter={qbankTopicFilter}
          />
        )}

        {activeTab === 'weakspots' && (
          <WeakSpotsTab
            onRetryMisses={(topic) => {
              setQbankStatusFilter(topic ? 'all' : 'missed');
              setQbankTopicFilter(topic || 'all');
              setTab('qbank');
            }}
            onOpenAnkiInbox={() => {
              setAnkiInitialSubTab('ai');
              setTab('anki');
            }}
          />
        )}

        {activeTab === 'anki' && (
          <AnkiCommandCenter embedded initialSubTab={ankiInitialSubTab} />
        )}

        {activeTab === 'vault' && (
          <KnowledgeVaultTab
            onOpenSessionNotebook={(sessionId) => {
              setFocusedNotebookSessionId(sessionId);
              setTab('workspace');
            }}
          />
        )}

        {activeTab === 'tutor' && <MedTutorTab />}
      </main>

      <WeeklyPrepWizardModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
      />

      <SchoolSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={profile}
        availableModels={availableModels}
        onSaved={(nextProfile) => {
          setProfile(nextProfile);
          setNeedsMigration(false);
        }}
      />
    </div>
  );
}

export default function MedSchoolCommandCenterPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#0A0A0D] text-zinc-400 flex items-center justify-center text-sm">
          Loading Med School Command Center...
        </div>
      }
    >
      <MedSchoolCommandCenterInner />
    </Suspense>
  );
}
