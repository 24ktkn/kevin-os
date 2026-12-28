'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SchoolSession } from '@/types/school';

export interface GrabberProgressMetrics {
  lessonsDone?: number;
  lessonsTotal?: number;
  filesFound?: number;
  filesSaved?: number;
  filesSynced?: number;
  textChars?: number;
  textSaved?: boolean;
  panoptoFound?: number;
  panoptoSaved?: number;
  isBatch?: boolean;
}

export interface GrabberProgressState {
  phase: number;
  totalPhases: number;
  phaseLabel: string;
  percent: number;
  metrics?: GrabberProgressMetrics;
}

export interface GrabberBatchQueueItem {
  id: string;
  title: string;
  category?: string;
  elentraUrl?: string;
  status: 'queued' | 'running' | 'done' | 'empty' | 'auth' | 'error' | 'skipped';
  detail?: string;
}

export interface GrabberFiledDownload {
  jobId?: string | null;
  fileName: string;
  destPath?: string;
  folderLabel?: string;
  sizeLabel?: string;
  gdriveLinked?: boolean;
  ingested?: boolean;
  slideCount?: number;
  syncStage?: string;
  status?: string;
  error?: string;
  ts?: number;
}

export interface GrabberHistoryStep {
  step: number;
  intent: string;
  actionSummary?: string;
  result?: string;
  ts?: number;
}

export interface VivaldiGrabberState {
  status: 'idle' | 'running' | 'paused' | 'confirm' | 'need_human' | 'done' | 'error';
  stepCount: number;
  elapsedSec: number;
  lastIntent: string;
  lastThought: string;
  lastModel: string;
  lastEngine: string;
  errorMessage: string;
  summary: string;
  needHumanReason: string;
  grabProgress: GrabberProgressState | null;
  batchQueue: GrabberBatchQueueItem[];
  filedDownloads: GrabberFiledDownload[];
  history: GrabberHistoryStep[];
}

export interface UseVivaldiGrabberBridgeOptions {
  onCompleted?: (state: VivaldiGrabberState) => void;
}

function postToExtension(type: string, payload: Record<string, unknown> = {}) {
  if (typeof window === 'undefined') return;
  window.postMessage({ source: 'kevin-os-web', type, ...payload }, '*');
}

export function useVivaldiGrabberBridge(options?: UseVivaldiGrabberBridgeOptions) {
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState('');
  const [grabState, setGrabState] = useState<VivaldiGrabberState | null>(null);
  const [trackerVisible, setTrackerVisible] = useState(false);

  const prevStatusRef = useRef<string>('idle');
  const onCompletedRef = useRef(options?.onCompleted);
  onCompletedRef.current = options?.onCompleted;

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const initialVer = document.documentElement.dataset.kevinOsExtensionVersion || '';
    if (initialVer) {
      setExtensionConnected(true);
      setExtensionVersion(initialVer);
    }

    const handleMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== 'kevin-os-extension') return;

      if (data.version) {
        setExtensionVersion(String(data.version));
      }

      if (data.type === 'BRIDGE_DISCONNECTED') {
        setExtensionConnected(false);
        return;
      }

      if (data.type === 'BRIDGE_READY') {
        setExtensionConnected(true);
        if (data.state) {
          const st = data.state as VivaldiGrabberState;
          setGrabState(st);
          prevStatusRef.current = st.status || 'idle';
          if (
            ['running', 'paused', 'need_human', 'error'].includes(st.status) &&
            (st.lastEngine === 'zero_quota_grabber' || st.lastEngine === 'zero_quota_week_batch')
          ) {
            setTrackerVisible(true);
          }
        }
        return;
      }

      if (data.type === 'COPILOT_STATE' && data.state) {
        setExtensionConnected(true);
        const st = data.state as VivaldiGrabberState;
        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = st.status || 'idle';
        setGrabState(st);

        const isGrabEngine =
          st.lastEngine === 'zero_quota_grabber' || st.lastEngine === 'zero_quota_week_batch';
        if (isGrabEngine && ['running', 'paused', 'need_human', 'error', 'done'].includes(st.status)) {
          setTrackerVisible(true);
        }

        if (prevStatus === 'running' && st.status === 'done' && isGrabEngine) {
          onCompletedRef.current?.(st);
        }
        return;
      }

      if (data.type === 'COPILOT_TICK' && typeof data.elapsedSec === 'number') {
        setGrabState((prev) => (prev ? { ...prev, elapsedSec: data.elapsedSec } : prev));
      }
    };

    window.addEventListener('message', handleMessage);
    postToExtension('PING');
    // Retry handshake once after short delay in case content script loaded right after React mount
    const retryTimer = window.setTimeout(() => {
      const ver = document.documentElement.dataset.kevinOsExtensionVersion || '';
      if (ver) {
        setExtensionConnected(true);
        setExtensionVersion(ver);
      }
      postToExtension('PING');
    }, 600);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.clearTimeout(retryTimer);
    };
  }, []);

  const grabSession = useCallback(
    (session: Pick<SchoolSession, 'id' | 'title' | 'category' | 'elentra_url' | 'semester_key'>) => {
      if (!session?.elentra_url) return false;
      setTrackerVisible(true);
      postToExtension('GRAB_SESSION', {
        session: {
          id: session.id,
          title: session.title,
          category: session.category || 'lecture',
          elentra_url: session.elentra_url,
        },
        semesterTerm: session.semester_key || 'winter-2027',
      });
      return true;
    },
    []
  );

  const grabWeek = useCallback(
    (
      sessions: Array<Pick<SchoolSession, 'id' | 'title' | 'category' | 'elentra_url'>>,
      weekLabel: string,
      semesterTerm = 'winter-2027'
    ) => {
      const valid = sessions.filter((s) => Boolean(s.elentra_url));
      if (valid.length === 0) return false;
      setTrackerVisible(true);
      postToExtension('GRAB_WEEK', {
        sessions: valid.map((s) => ({
          id: s.id,
          title: s.title,
          category: s.category || 'lecture',
          elentra_url: s.elentra_url,
        })),
        weekLabel,
        semesterTerm,
      });
      return true;
    },
    []
  );

  const pauseGrab = useCallback(() => postToExtension('PAUSE'), []);
  const resumeGrab = useCallback(() => postToExtension('RESUME'), []);
  const stopGrab = useCallback(() => postToExtension('STOP'), []);
  const openFolder = useCallback((folderPath: string) => {
    if (folderPath) postToExtension('OPEN_FOLDER', { folderPath });
  }, []);
  const dismissTracker = useCallback(() => setTrackerVisible(false), []);
  const showTracker = useCallback(() => setTrackerVisible(true), []);

  return {
    extensionConnected,
    extensionVersion,
    grabState,
    isRunning: grabState?.status === 'running',
    trackerVisible,
    grabSession,
    grabWeek,
    pauseGrab,
    resumeGrab,
    stopGrab,
    openFolder,
    dismissTracker,
    showTracker,
  };
}
