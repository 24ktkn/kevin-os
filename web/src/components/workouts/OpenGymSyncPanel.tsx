'use client';

import React, { useCallback, useEffect, useId, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileJson,
  KeyRound,
  RefreshCw,
  UploadCloud,
  Webhook,
} from 'lucide-react';

interface OpenGymDeliveryRecord {
  deliveryId: string;
  eventType: string;
  receivedAt: string;
  ok: boolean;
  summary: string;
  test?: boolean;
}

interface OpenGymStatusPayload {
  configured: boolean;
  secretMasked: string | null;
  webhookUrl: string;
  totalSyncedWorkouts: number;
  totalSyncedWeighins: number;
  recentDeliveries: OpenGymDeliveryRecord[];
}

interface OpenGymSyncPanelProps {
  onSynced?: () => Promise<void> | void;
}

export default function OpenGymSyncPanel({ onSynced }: OpenGymSyncPanelProps) {
  const [open, setOpen] = useState(true);
  const [status, setStatus] = useState<OpenGymStatusPayload | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [secretInput, setSecretInput] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [secretMsg, setSecretMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [importFile, setImportFile] = useState<File | null>(null);
  const [importText, setImportText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [importMsg, setImportMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fileInputId = useId();

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/workouts/opengym-webhook', { cache: 'no-store' });
      const data = await res.json();
      if (data?.success) {
        setStatus({
          configured: Boolean(data.configured),
          secretMasked: data.secretMasked || null,
          webhookUrl:
            data.webhookUrl || 'https://kevin-os-xr4m.vercel.app/api/workouts/opengym-webhook',
          totalSyncedWorkouts: Number(data.totalSyncedWorkouts) || 0,
          totalSyncedWeighins: Number(data.totalSyncedWeighins) || 0,
          recentDeliveries: Array.isArray(data.recentDeliveries) ? data.recentDeliveries : [],
        });
      }
    } catch {
      // ignore
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleCopyUrl = async () => {
    const url =
      status?.webhookUrl || 'https://kevin-os-xr4m.vercel.app/api/workouts/opengym-webhook';
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secretInput.trim() || savingSecret) return;
    setSavingSecret(true);
    setSecretMsg(null);
    try {
      const res = await fetch('/api/workouts/opengym-webhook', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signingSecret: secretInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSecretMsg({ type: 'err', text: data.error || 'Could not save secret.' });
      } else {
        setSecretInput('');
        setSecretMsg({
          type: 'ok',
          text: 'Signing secret saved! Now click "Send test event" inside openGym to verify live delivery.',
        });
        await loadStatus();
      }
    } catch {
      setSecretMsg({ type: 'err', text: 'Network error saving signing secret.' });
    } finally {
      setSavingSecret(false);
    }
  };

  const loadImportFile = (file: File) => {
    setImportFile(file);
    setImportMsg(null);
    const reader = new FileReader();
    reader.onload = () => setImportText(String(reader.result || ''));
    reader.readAsText(file);
  };

  const handleImportSubmit = async () => {
    if (!importFile || !importText.trim() || uploading) return;
    setUploading(true);
    setImportMsg(null);
    try {
      const isJson =
        importFile.name.toLowerCase().endsWith('.json') || importText.trim().startsWith('{');
      const res = await fetch(isJson ? '/api/workouts/opengym-sync' : '/api/workouts/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isJson ? { jsonContent: importText } : { csvContent: importText }),
      });
      const data = await res.json();
      if (!res.ok || (!data.success && data.error)) {
        setImportMsg({ type: 'err', text: data.error || 'Import failed.' });
      } else {
        setImportMsg({
          type: 'ok',
          text:
            data.message ||
            `Imported ${data.insertedCount ?? data.insertedSets ?? 0} set(s) cleanly!`,
        });
        setImportFile(null);
        setImportText('');
        await onSynced?.();
      }
    } catch {
      setImportMsg({ type: 'err', text: 'Network error importing workout file.' });
    } finally {
      setUploading(false);
    }
  };

  const latestOk = status?.recentDeliveries?.find((d) => d.ok);

  return (
    <div className="rounded-2xl bg-[#121219] border border-emerald-500/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-zinc-900/50 transition cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
            <Webhook className="h-4.5 w-4.5 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-black text-white">
                openGym Live Auto-Sync (Webhook + JSON/CSV)
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  status?.configured
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
                }`}
              >
                {status?.configured
                  ? `Connected · ${status.totalSyncedWorkouts} synced`
                  : 'Ready to Connect'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-400 truncate mt-0.5">
              {latestOk
                ? `Last event: ${latestOk.summary}`
                : 'Auto-sync finished openGym iPhone/Watch workouts, PRs & weigh-ins straight into Kevin-OS + auto-check Gym Habit.'}
            </div>
          </div>
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 text-zinc-400 shrink-0" />
        ) : (
          <ChevronDown className="h-4 w-4 text-zinc-400 shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-5 border-t border-zinc-800/80 space-y-5">
          {/* Row 1: Webhook URL + Secret Setup */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#0D0E15] border border-zinc-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                  1. Paste This URL in openGym Webhooks
                </span>
                <button
                  type="button"
                  onClick={() => void loadStatus()}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                  title="Refresh delivery status"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 truncate px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-cyan-300 font-mono">
                  {status?.webhookUrl ||
                    'https://kevin-os-xr4m.vercel.app/api/workouts/opengym-webhook'}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-semibold text-white shrink-0 cursor-pointer"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                In openGym: <strong className="text-zinc-200">Settings → Integrations → Webhooks → Connect</strong>. Enable{' '}
                <code className="text-emerald-300">workout.finished</code>,{' '}
                <code className="text-emerald-300">workout.pr</code>, and{' '}
                <code className="text-emerald-300">weighin.logged</code>.
              </p>
            </div>

            <form
              onSubmit={handleSaveSecret}
              className="p-4 rounded-xl bg-[#0D0E15] border border-zinc-800 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" />
                  2. Save Signing Secret
                </span>
                {status?.secretMasked && (
                  <span className="text-[10px] font-mono text-emerald-300">
                    Active: {status.secretMasked}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  placeholder="Paste signing secret shown once by openGym..."
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="submit"
                  disabled={!secretInput.trim() || savingSecret}
                  className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-emerald-950 text-xs font-black shrink-0 cursor-pointer"
                >
                  {savingSecret ? 'Saving...' : 'Save'}
                </button>
              </div>
              {secretMsg && (
                <div
                  className={`text-[11px] ${
                    secretMsg.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {secretMsg.text}
                </div>
              )}
              <p className="text-[11px] text-zinc-500">
                Verifies openGym&apos;s HMAC-SHA256 <code className="text-zinc-300">X-OpenGym-Signature</code> header on every incoming workout.
              </p>
            </form>
          </div>

          {/* Row 2: Seed openGym with Kevin-OS History + File Importer */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#0D0E15] border border-zinc-800 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-white flex items-center gap-1.5">
                  <Download className="h-3.5 w-3.5 text-cyan-400" />
                  Move Existing Kevin-OS History Into openGym
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Download all your historical Kevin-OS lifting logs as a Hevy-formatted CSV, then import it in openGym under{' '}
                  <strong className="text-zinc-200">Settings → Integrations → Import a file → Hevy CSV</strong> so openGym starts with all your PRs and weights pre-filled!
                </p>
              </div>
              <a
                href="/api/workouts/opengym-sync?format=hevy_csv"
                download="kevin-os-workouts-for-opengym.csv"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-xs font-bold text-cyan-200 transition"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download Kevin-OS History for openGym (.csv)</span>
              </a>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) loadImportFile(f);
              }}
              className={`p-4 rounded-xl border border-dashed transition flex flex-col items-center justify-center text-center gap-2.5 ${
                isDragging
                  ? 'border-emerald-400 bg-emerald-950/25'
                  : 'border-zinc-700/80 hover:border-cyan-500/60 bg-[#0D0E15]'
              }`}
            >
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                {importFile?.name.endsWith('.json') ? (
                  <FileJson className="h-4 w-4 text-emerald-400" />
                ) : (
                  <UploadCloud className="h-4 w-4 text-cyan-400" />
                )}
                <span>{importFile ? importFile.name : 'Backfill from openGym JSON / CSV or Hevy CSV'}</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id={fileInputId}
                  type="file"
                  accept=".json,.csv"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) loadImportFile(f);
                  }}
                  className="hidden"
                />
                <label
                  htmlFor={fileInputId}
                  className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                >
                  Choose .json / .csv
                </label>
                {importFile && (
                  <button
                    type="button"
                    onClick={() => void handleImportSubmit()}
                    disabled={uploading}
                    className="px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-zinc-950 text-xs font-black cursor-pointer disabled:opacity-50"
                  >
                    {uploading ? 'Syncing...' : 'Import & Sync'}
                  </button>
                )}
              </div>
              {importMsg && (
                <div
                  className={`text-[11px] flex items-center gap-1.5 ${
                    importMsg.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {importMsg.type === 'ok' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{importMsg.text}</span>
                </div>
              )}
            </div>
          </div>

          {/* Row 3: Live Delivery Log */}
          {status && status.recentDeliveries.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                Recent openGym Webhook Deliveries
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {status.recentDeliveries.slice(0, 8).map((d) => (
                  <div
                    key={`${d.deliveryId}_${d.receivedAt}`}
                    className="px-3 py-2 rounded-lg bg-[#0D0E15] border border-zinc-800/90 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {d.ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                      )}
                      <span className="font-mono text-cyan-300 shrink-0">{d.eventType}</span>
                      <span className="text-zinc-200 truncate">{d.summary}</span>
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                      {new Date(d.receivedAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
