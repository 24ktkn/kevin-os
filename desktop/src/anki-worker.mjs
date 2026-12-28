import fs from 'node:fs';
import path from 'node:path';
import {
  ANKICONNECT_URL,
  BRIDGE_TOKEN,
  BRIDGE_VERSION,
  DESKTOP_ROOT,
  DEVICE_ID,
  KEVIN_OS_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_URL,
  TIMEZONE,
} from './config.mjs';
import {
  acquireSyncLease,
  computeStatsFingerprint,
  createDirectSupabaseClient,
  diffCardsAgainstCache,
  loadCardHashCache,
  releaseSyncLease,
  saveCardHashCache,
} from './supabase-direct.mjs';

const POLL_INTERVAL_MS = 25_000;
const HEARTBEAT_INTERVAL_MS = 3 * 60_000;
const FULL_CARD_SYNC_INTERVAL_MS = 60 * 60_000; // 60 min incremental delta reconciliation (was 3 min full upload!)
const ANKIWEB_SYNC_INTERVAL_MS = 10 * 60_000;

const BACKUPS_DIR = path.join(DESKTOP_ROOT, 'backups');

export class AnkiDesktopWorker {
  constructor(onStatusChange = () => {}) {
    this.onStatusChange = onStatusChange;
    this.connected = false;
    this.timer = null;
    this.running = false;
    this.lastFullCardSyncMs = 0;
    this.lastAnkiWebSyncMs = 0;
    this.lastHeartbeatWriteMs = 0;
    this.lastStatsFingerprint = '';
    this.lastKnownCardCount = null;
    this.lastKnownSuspendedCount = null;
    this.yieldedToOtherProcess = false;
    this.directSb = createDirectSupabaseClient({
      supabaseUrl: SUPABASE_URL,
      serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
    });
  }

  log(msg) {
    const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
    console.log(`[${ts}] [AnkiWorker] ${msg}`);
  }

  getProductivityDateStr(now = new Date()) {
    const shifted = new Date(now.getTime() - 4 * 60 * 60 * 1000);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(shifted);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    return `${y}-${m}-${d}`;
  }

  addDays(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
  }

  stripHtml(html) {
    if (!html) return '';
    return String(html)
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async ankiInvoke(action, params = {}, timeoutMs = 15_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(ANKICONNECT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, version: 6, params }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`AnkiConnect HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(`AnkiConnect ${action}: ${data.error}`);
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async postToKevinOs(body) {
    const res = await fetch(`${KEVIN_OS_URL}/api/anki/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-anki-bridge-token': BRIDGE_TOKEN,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Kevin-OS sync HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    if (!res.ok) {
      throw new Error(`Kevin-OS sync HTTP ${res.status}: ${json.error || text.slice(0, 200)}`);
    }
    return json;
  }

  /**
   * Automatic safety snapshot written locally before any destructive edit or delete.
   */
  async writeSafetyBackup(noteIds, reason) {
    try {
      const cleanIds = noteIds.map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (cleanIds.length === 0) return null;
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
      const notes = await this.ankiInvoke('notesInfo', { notes: cleanIds }, 20_000).catch(() => []);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filePath = path.join(BACKUPS_DIR, `anki-backup-${reason}-${stamp}.json`);
      fs.writeFileSync(
        filePath,
        JSON.stringify({ createdAt: new Date().toISOString(), reason, noteCount: notes.length, notes }, null, 2),
        'utf8'
      );
      this.log(`Safety backup saved: ${path.basename(filePath)} (${notes.length} note(s))`);
      return filePath;
    } catch (err) {
      this.log(`Backup warning: ${err.message}`);
      return null;
    }
  }

  async resolveModelAndFields(requestedModel, payload) {
    const models = await this.ankiInvoke('modelNames').catch(() => ['Cloze', 'Basic']);
    const isCloze =
      String(requestedModel || '').toLowerCase().includes('cloze') ||
      /\{\{c\d+::/.test(String(payload.front || payload.text || ''));

    let chosenModel = models.find((m) => m.toLowerCase() === String(requestedModel || '').toLowerCase());
    if (!chosenModel) {
      chosenModel = isCloze
        ? models.find((m) => m.toLowerCase().includes('cloze')) || 'Cloze'
        : models.find((m) => m.toLowerCase() === 'basic') || models[0] || 'Basic';
    }

    const fieldNames = await this.ankiInvoke('modelFieldNames', { modelName: chosenModel }).catch(() =>
      isCloze ? ['Text', 'Back Extra'] : ['Front', 'Back']
    );

    const fields = {};
    const frontVal = String(payload.front || payload.text || '');
    const backVal = String(payload.back || payload.extra || '');
    const extraVal = String(payload.extra || payload.back || '');

    if (fieldNames.length > 0) {
      if (isCloze) {
        const textField = fieldNames.find((f) => /text|front/i.test(f)) || fieldNames[0];
        const extraField = fieldNames.find((f) => /extra|back/i.test(f) && f !== textField) || fieldNames[1];
        fields[textField] = frontVal;
        if (extraField) fields[extraField] = extraVal;
      } else {
        const frontField = fieldNames.find((f) => /front|question/i.test(f)) || fieldNames[0];
        const backField = fieldNames.find((f) => /back|answer/i.test(f) && f !== frontField) || fieldNames[1];
        const extraField = fieldNames.find((f) => /extra|notes/i.test(f) && f !== frontField && f !== backField);
        fields[frontField] = frontVal;
        if (backField) fields[backField] = backVal;
        if (extraField && payload.extra) fields[extraField] = String(payload.extra);
      }
    }

    return { modelName: chosenModel, fields };
  }

  async executeQueuedAction(action) {
    const { action_type: type, payload = {} } = action;

    // NEW v2: Upload compressed cropped slide JPEG directly to Anki collection.media (syncs via AnkiWeb to iPhone!)
    if (type === 'store_media_file') {
      const filename = String(payload.filename || '').trim();
      if (!filename) throw new Error('filename is required for store_media_file');
      let dataBase64 = String(payload.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!dataBase64 && payload.url) {
        const res = await fetch(String(payload.url));
        if (!res.ok) throw new Error(`Could not fetch slide media URL HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        dataBase64 = buf.toString('base64');
      }
      if (!dataBase64) throw new Error('dataBase64 or url required for store_media_file');
      const storedName = await this.ankiInvoke('storeMediaFile', { filename, data: dataBase64 }, 25_000);
      return { filename: storedName || filename };
    }

    // NEW v2: Full safe in-place note edit (preserves FSRS scheduling + automatic safety backup + optional slide upload)
    if (type === 'edit_note_full') {
      const noteId = Number(payload.noteId);
      if (!Number.isFinite(noteId) || noteId <= 0) throw new Error('Invalid noteId');
      await this.writeSafetyBackup([noteId], 'edit');

      // Optional slide image upload prior to updating fields
      let attachedImgTag = '';
      if (payload.slideImageUrl || payload.slideImageBase64) {
        const safeName =
          String(payload.slideFilename || `kevinos_slide_${noteId}_${Date.now()}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
        let b64 = String(payload.slideImageBase64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!b64 && payload.slideImageUrl) {
          const r = await fetch(String(payload.slideImageUrl));
          if (r.ok) b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
        }
        if (b64) {
          await this.ankiInvoke('storeMediaFile', { filename: safeName, data: b64 }, 25_000);
          const label = payload.slideLabel ? `<div style="font-size:11px;opacity:.75;margin-bottom:4px;">${payload.slideLabel}</div>` : '';
          attachedImgTag = `<div style="margin-top:8px;padding:8px;border-radius:8px;background:rgba(255,255,255,0.06);">${label}<img src="${safeName}" style="max-width:100%;border-radius:6px;" /></div>`;
        }
      }

      const notes = await this.ankiInvoke('notesInfo', { notes: [noteId] });
      const note = Array.isArray(notes) ? notes[0] : null;
      if (!note || !note.fields) throw new Error(`Note ${noteId} not found in Anki`);
      const fieldNames = Object.keys(note.fields);

      const updates = {};
      if (payload.fields && typeof payload.fields === 'object') {
        Object.assign(updates, payload.fields);
      } else {
        const frontField = fieldNames.find((f) => /^(text|front|question)$/i.test(f)) || fieldNames[0];
        const backField = fieldNames.find((f) => /^(back|answer)$/i.test(f) && f !== frontField);
        const extraField =
          fieldNames.find((f) => /back extra|extra|notes|lecture/i.test(f) && f !== frontField) ||
          backField ||
          fieldNames[1] ||
          fieldNames[0];

        if (typeof payload.front === 'string' && payload.front.trim()) {
          updates[frontField] = payload.front;
        }
        if (typeof payload.back === 'string' && backField) {
          updates[backField] = payload.back;
        }
        if (typeof payload.extra === 'string' || attachedImgTag) {
          const baseExtra =
            typeof payload.extra === 'string'
              ? payload.extra
              : String(note.fields[extraField]?.value || '');
          updates[extraField] = attachedImgTag
            ? `${baseExtra}${baseExtra ? '<br>' : ''}${attachedImgTag}`
            : baseExtra;
        }
      }

      if (Object.keys(updates).length > 0) {
        await this.ankiInvoke('updateNoteFields', { note: { id: noteId, fields: updates } });
      }
      if (payload.addTags) {
        await this.ankiInvoke('addTags', { notes: [noteId], tags: String(payload.addTags) });
      }
      if (payload.removeTags) {
        await this.ankiInvoke('removeTags', { notes: [noteId], tags: String(payload.removeTags) });
      }
      return { noteId, updatedFields: Object.keys(updates), attachedSlide: Boolean(attachedImgTag) };
    }

    // NEW v2: Permanent delete approved outdated notes (with mandatory local JSON backup first!)
    if (type === 'delete_notes') {
      const noteIds = (Array.isArray(payload.noteIds) ? payload.noteIds : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      if (noteIds.length === 0) return { deleted: 0 };
      const backupPath = await this.writeSafetyBackup(noteIds, 'delete');
      await this.ankiInvoke('deleteNotes', { notes: noteIds });
      return { deleted: noteIds.length, backupPath };
    }

    // NEW v2: Move cards to target deck
    if (type === 'change_deck') {
      const cardIds = (Array.isArray(payload.cardIds) ? payload.cardIds : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      const deckName = String(payload.deckName || '').trim();
      if (!deckName || cardIds.length === 0) return { moved: 0 };
      await this.ankiInvoke('createDeck', { deck: deckName });
      await this.ankiInvoke('changeDeck', { cards: cardIds, deck: deckName });
      return { moved: cardIds.length, deckName };
    }

    if (type === 'add_note') {
      const deckName = String(payload.deckName || 'Schulich');
      await this.ankiInvoke('createDeck', { deck: deckName });

      // Support optional slide JPEG attachment on newly drafted cards!
      let extraWithSlide = String(payload.extra || '');
      if (payload.slideImageUrl || payload.slideImageBase64) {
        const safeName = String(
          payload.slideFilename || `kevinos_new_${Date.now()}.jpg`
        ).replace(/[^a-zA-Z0-9._-]/g, '_');
        let b64 = String(payload.slideImageBase64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!b64 && payload.slideImageUrl) {
          const r = await fetch(String(payload.slideImageUrl));
          if (r.ok) b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
        }
        if (b64) {
          await this.ankiInvoke('storeMediaFile', { filename: safeName, data: b64 }, 25_000);
          const lbl = payload.slideLabel ? `<div style="font-size:11px;opacity:.75;">${payload.slideLabel}</div>` : '';
          extraWithSlide = `${extraWithSlide}${extraWithSlide ? '<br><br>' : ''}${lbl}<img src="${safeName}" style="max-width:100%;border-radius:6px;" />`;
        }
      }

      const { modelName, fields } = await this.resolveModelAndFields(payload.modelName, {
        ...payload,
        extra: extraWithSlide,
      });
      const tags = Array.isArray(payload.tags) ? payload.tags.map(String) : [];
      const noteId = await this.ankiInvoke('addNote', {
        note: {
          deckName,
          modelName,
          fields,
          options: { allowDuplicate: false, duplicateScope: 'deck' },
          tags,
        },
      });
      return { noteId, deckName, modelName };
    }

    if (type === 'unsuspend_cards') {
      const cardIds = (Array.isArray(payload.cardIds) ? payload.cardIds : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      if (cardIds.length === 0) return { unsuspended: 0 };
      await this.ankiInvoke('unsuspend', { cards: cardIds });
      return { unsuspended: cardIds.length };
    }

    if (type === 'suspend_cards') {
      const cardIds = (Array.isArray(payload.cardIds) ? payload.cardIds : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      if (cardIds.length === 0) return { suspended: 0 };
      await this.ankiInvoke('suspend', { cards: cardIds });
      if (payload.addTags && Array.isArray(payload.noteIds) && payload.noteIds.length > 0) {
        await this.ankiInvoke('addTags', {
          notes: payload.noteIds.map(Number).filter((n) => n > 0),
          tags: String(payload.addTags),
        });
      }
      return { suspended: cardIds.length };
    }

    if (type === 'answer_card') {
      const cardId = Number(payload.cardId);
      const ease = Math.min(4, Math.max(1, Number(payload.ease) || 3));
      await this.ankiInvoke('answerCards', { answers: [{ cardId, ease }] });
      return { cardId, ease };
    }

    if (type === 'update_tags') {
      const noteIds = (Array.isArray(payload.noteIds) ? payload.noteIds : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      if (noteIds.length > 0) {
        if (payload.addTags) await this.ankiInvoke('addTags', { notes: noteIds, tags: String(payload.addTags) });
        if (payload.removeTags) await this.ankiInvoke('removeTags', { notes: noteIds, tags: String(payload.removeTags) });
      }
      return { updatedNotes: noteIds.length };
    }

    if (type === 'edit_note') {
      const noteId = Number(payload.noteId);
      if (payload.appendExtra && String(payload.appendExtra).trim()) {
        const notes = await this.ankiInvoke('notesInfo', { notes: [noteId] });
        const note = Array.isArray(notes) ? notes[0] : null;
        if (!note || !note.fields) throw new Error(`Note ${noteId} not found`);
        const fieldNames = Object.keys(note.fields);
        const extraField = fieldNames.find((f) => /back extra|extra|notes|lecture/i.test(f)) || fieldNames[1] || fieldNames[0];
        const existingVal = String(note.fields[extraField]?.value || '').trim();
        const escaped = String(payload.appendExtra)
          .trim()
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/\n/g, '<br>');
        const appended = existingVal ? `${existingVal}<br><br><b>AI Pearl:</b> ${escaped}` : `<b>AI Pearl:</b> ${escaped}`;
        await this.ankiInvoke('updateNoteFields', { note: { id: noteId, fields: { [extraField]: appended } } });
        return { noteId, field: extraField, appended: true };
      }
      await this.ankiInvoke('updateNoteFields', { note: { id: noteId, fields: payload.fields || {} } });
      return { noteId };
    }

    if (type === 'trigger_sync') {
      await this.ankiInvoke('sync', {}, 30_000);
      return { synced: true };
    }

    throw new Error(`Unsupported action_type: ${type}`);
  }

  async runSyncCycle(forceFull = false) {
    if (this.running) return;
    this.running = true;

    const lease = acquireSyncLease('desktop-anki-worker');
    if (!lease.acquired) {
      if (!this.yieldedToOtherProcess) {
        this.log(
          `Yielding to active ${lease.owner?.source || 'another'} worker (PID ${lease.owner?.pid}) — avoiding duplicate sync.`
        );
        this.yieldedToOtherProcess = true;
      }
      this.running = false;
      return;
    }
    this.yieldedToOtherProcess = false;

    try {
      await this.ankiInvoke('version', {}, 4000);
      if (!this.connected) {
        this.connected = true;
        this.onStatusChange(true);
        this.log('Connected to Anki Desktop (:8765)');
      }
    } catch {
      if (this.connected) {
        this.connected = false;
        this.onStatusChange(false);
        this.log('Anki Desktop offline — waiting quietly');
      }
      this.running = false;
      return;
    }

    try {
      const nowMs = Date.now();
      let didAnkiWebSync = false;
      if (forceFull || nowMs - this.lastAnkiWebSyncMs >= ANKIWEB_SYNC_INTERVAL_MS) {
        try {
          await this.ankiInvoke('sync', {}, 30_000);
          this.lastAnkiWebSyncMs = Date.now();
          didAnkiWebSync = true;
        } catch {
          // non-fatal
        }
      }

      let cardCountChanged = false;
      const [liveIds, suspendedIds] = await Promise.all([
        this.ankiInvoke('findCards', { query: 'deck:*' }, 10_000).catch(() => null),
        this.ankiInvoke('findCards', { query: 'is:suspended' }, 10_000).catch(() => null),
      ]);
      if (Array.isArray(liveIds)) {
        if (this.lastKnownCardCount !== null && liveIds.length !== this.lastKnownCardCount) {
          cardCountChanged = true;
        }
      }
      if (Array.isArray(suspendedIds)) {
        if (this.lastKnownSuspendedCount !== null && suspendedIds.length !== this.lastKnownSuspendedCount) {
          cardCountChanged = true;
          this.log(
            `Detected Anki suspension change (${this.lastKnownSuspendedCount} -> ${suspendedIds.length} suspended) — syncing immediately!`
          );
        }
      }

      const doCardDeltaCheck =
        forceFull || cardCountChanged || nowMs - this.lastFullCardSyncMs >= FULL_CARD_SYNC_INTERVAL_MS;
      const snapshot = await this.collectSnapshot(doCardDeltaCheck);
      const statsFp = computeStatsFingerprint(snapshot.stats);
      const statsChanged = statsFp !== this.lastStatsFingerprint;
      const heartbeatDue = nowMs - this.lastHeartbeatWriteMs >= HEARTBEAT_INTERVAL_MS;

      let pending = [];

      if (this.directSb) {
        // Direct-to-Supabase transport: 0.00 bytes on Vercel Fast Data / Fast Origin Transfer
        if (statsChanged || doCardDeltaCheck) {
          await this.directSb.upsertDailyStats(snapshot.stats, snapshot.historyDays);
          this.lastStatsFingerprint = statsFp;
        }

        if (doCardDeltaCheck && Array.isArray(snapshot.cards)) {
          const cache = loadCardHashCache();
          const { changedCards, deletedCardIds, nextHashes } = diffCardsAgainstCache(
            snapshot.cards,
            cache.hashes
          );
          const allLiveIds = snapshot.cards.map((c) => c.card_id);
          const upserted = await this.directSb.upsertChangedCards(changedCards);
          const pruned = await this.directSb.pruneDeletedCards(
            deletedCardIds,
            allLiveIds,
            !cache.bootstrapped || cardCountChanged || forceFull
          );
          saveCardHashCache(nextHashes);
          this.lastKnownCardCount = snapshot.cards.length;
          this.lastKnownSuspendedCount = snapshot.cards.filter((c) => c.suspended).length;
          this.lastFullCardSyncMs = Date.now();
          await this.directSb.updateSyncState({
            bridgeVersion: BRIDGE_VERSION,
            fullSyncComplete: true,
            ankiWebSynced: didAnkiWebSync,
          });
          this.lastHeartbeatWriteMs = Date.now();
          this.log(
            `Direct Supabase delta sync (0 B Vercel): ${upserted} changed / ${snapshot.cards.length} total cards${pruned > 0 ? `, pruned ${pruned}` : ''}`
          );
        } else if (statsChanged || heartbeatDue || didAnkiWebSync) {
          await this.directSb.updateSyncState({
            bridgeVersion: BRIDGE_VERSION,
            fullSyncComplete: false,
            ankiWebSynced: didAnkiWebSync,
          });
          this.lastHeartbeatWriteMs = Date.now();
        }

        pending = await this.directSb.claimPendingActions(DEVICE_ID);
      } else {
        // Fallback Vercel path (still delta-only & throttled)
        let syncRes = { pendingActions: [] };
        if (statsChanged || heartbeatDue || doCardDeltaCheck || didAnkiWebSync) {
          syncRes = await this.postToKevinOs({
            bridgeVersion: BRIDGE_VERSION,
            deviceId: DEVICE_ID,
            ankiWebSynced: didAnkiWebSync,
            ...(statsChanged || doCardDeltaCheck ? { stats: snapshot.stats } : {}),
            ...(snapshot.historyDays ? { historyDays: snapshot.historyDays } : {}),
          });
          this.lastStatsFingerprint = statsFp;
          this.lastHeartbeatWriteMs = Date.now();
        }

        if (doCardDeltaCheck && Array.isArray(snapshot.cards)) {
          const cache = loadCardHashCache();
          const { changedCards, deletedCardIds, nextHashes } = diffCardsAgainstCache(
            snapshot.cards,
            cache.hashes
          );
          const CHUNK = 400;
          const allIds = snapshot.cards.map((c) => c.card_id);
          if (changedCards.length > 0 || deletedCardIds.length > 0 || !cache.bootstrapped) {
            for (let i = 0; i < changedCards.length; i += CHUNK) {
              const slice = changedCards.slice(i, i + CHUNK);
              const isLast = i + CHUNK >= changedCards.length;
              await this.postToKevinOs({
                bridgeVersion: BRIDGE_VERSION,
                deviceId: DEVICE_ID,
                cards: slice,
                ...(isLast && (deletedCardIds.length > 0 || !cache.bootstrapped)
                  ? { pruneExceptCardIds: allIds, fullSyncComplete: true }
                  : isLast
                  ? { fullSyncComplete: true }
                  : {}),
              });
            }
          }
          saveCardHashCache(nextHashes);
          this.lastKnownCardCount = snapshot.cards.length;
          this.lastKnownSuspendedCount = snapshot.cards.filter((c) => c.suspended).length;
          this.lastFullCardSyncMs = Date.now();
        }
        pending = Array.isArray(syncRes.pendingActions) ? syncRes.pendingActions : [];
      }

      if (pending.length > 0) {
        this.log(`Applying ${pending.length} queued cloud action(s) to Anki...`);
        const results = [];
        for (const act of pending) {
          try {
            const resObj = await this.executeQueuedAction(act);
            results.push({ id: act.id, status: 'applied', result: resObj });
          } catch (err) {
            results.push({ id: act.id, status: 'failed', error: err.message });
          }
        }
        await this.ankiInvoke('sync', {}, 30_000).catch(() => {});
        this.lastAnkiWebSyncMs = Date.now();
        const postSnap = await this.collectSnapshot(false);
        if (this.directSb) {
          await this.directSb.reportActionResults(results);
          await this.directSb.upsertDailyStats(postSnap.stats);
          await this.directSb.updateSyncState({
            bridgeVersion: BRIDGE_VERSION,
            ankiWebSynced: true,
          });
          this.lastStatsFingerprint = computeStatsFingerprint(postSnap.stats);
        } else {
          await this.postToKevinOs({
            bridgeVersion: BRIDGE_VERSION,
            ankiWebSynced: true,
            stats: postSnap.stats,
            actionResults: results,
          });
        }
        this.lastFullCardSyncMs = 0;
      }
    } catch (err) {
      this.log(`Sync error: ${err.message}`);
    } finally {
      this.running = false;
    }
  }

  async collectSnapshot(includeFullCards) {
    const todayStr = this.getProductivityDateStr();
    const [deckMapObj, reviewsTodayRaw, byDayRaw] = await Promise.all([
      this.ankiInvoke('deckNamesAndIds', {}, 15_000),
      this.ankiInvoke('getNumCardsReviewedToday').catch(() => 0),
      this.ankiInvoke('getNumCardsReviewedByDay').catch(() => []),
    ]);

    const deckEntries = Object.entries(deckMapObj || {});
    const topDecks = deckEntries.map(([name]) => name);
    const idToFullDeckName = new Map(deckEntries.map(([n, id]) => [String(id), n]));
    const deckStatsMap = {};
    for (let i = 0; i < topDecks.length; i += 60) {
      const partial = await this.ankiInvoke('getDeckStats', { decks: topDecks.slice(i, i + 60) }, 25_000).catch(() => ({}));
      Object.assign(deckStatsMap, partial || {});
    }

    const leafDecks = new Set(topDecks.filter((d) => !topDecks.some((o) => o !== d && o.startsWith(`${d}::`))));
    const deckRowsByName = new Map();
    let reviewDueRemaining = 0;
    let learningRemaining = 0;
    let newRemaining = 0;

    for (const [keyId, statObj] of Object.entries(deckStatsMap || {})) {
      if (!statObj) continue;
      const fullName = idToFullDeckName.get(String(statObj.deck_id ?? keyId)) || String(statObj.name || '');
      if (!fullName) continue;
      const nr = Number(statObj.new_count) || 0;
      const lr = Number(statObj.learn_count) || 0;
      const rr = Number(statObj.review_count) || 0;
      deckRowsByName.set(fullName, {
        deck: fullName,
        newRemaining: nr,
        learningRemaining: lr,
        reviewRemaining: rr,
        totalCards: Number(statObj.total_in_deck) || 0,
        suspendedCards: 0,
        matureCards: 0,
        leechCards: 0,
      });
      if (!fullName.includes('::')) {
        newRemaining += nr;
        learningRemaining += lr;
        reviewDueRemaining += rr;
      }
    }

    let cards = null;
    let totalCards = 0;
    let activeCards = 0;
    let suspendedCards = 0;
    let matureCards = 0;
    let leechCards = 0;
    const forecastMap = new Map();

    if (includeFullCards) {
      const allCardIds = await this.ankiInvoke('findCards', { query: 'deck:*' }, 25_000);
      const dueIds = await this.ankiInvoke('findCards', { query: 'is:due -is:suspended' }, 15_000).catch(() => []);
      const dueSet = new Set(Array.isArray(dueIds) ? dueIds : []);
      const allCardsInfo = [];
      for (let i = 0; i < allCardIds.length; i += 500) {
        const info = await this.ankiInvoke('cardsInfo', { cards: allCardIds.slice(i, i + 500) }, 30_000);
        if (Array.isArray(info)) allCardsInfo.push(...info);
      }

      let colTodayDay = null;
      for (const c of allCardsInfo) {
        if (c.queue === 2 && dueSet.has(c.cardId) && typeof c.due === 'number') {
          if (colTodayDay === null || c.due > colTodayDay) colTodayDay = c.due;
        }
      }

      const uniqueNoteIds = Array.from(new Set(allCardsInfo.map((c) => c.note).filter(Boolean)));
      const noteTagsMap = new Map();
      for (let i = 0; i < uniqueNoteIds.length; i += 500) {
        const notes = await this.ankiInvoke('notesInfo', { notes: uniqueNoteIds.slice(i, i + 500) }, 30_000).catch(() => []);
        for (const n of notes || []) {
          if (n?.noteId) noteTagsMap.set(n.noteId, Array.isArray(n.tags) ? n.tags : []);
        }
      }

      cards = [];
      for (const c of allCardsInfo) {
        totalCards += 1;
        const isSuspended = c.queue === -1;
        const isBuried = c.queue === -2 || c.queue === -3;
        const ivl = Number(c.interval) || 0;
        const lapses = Number(c.lapses) || 0;
        if (isSuspended) suspendedCards += 1;
        else activeCards += 1;
        if (!isSuspended && ivl >= 21) matureCards += 1;
        if (lapses >= 4) leechCards += 1;

        const dRow = deckRowsByName.get(c.deckName);
        if (dRow) {
          if (isSuspended) dRow.suspendedCards += 1;
          if (!isSuspended && ivl >= 21) dRow.matureCards += 1;
          if (lapses >= 4) dRow.leechCards += 1;
        }

        let dueDate = null;
        if (c.queue === 2 && typeof c.due === 'number' && typeof colTodayDay === 'number') {
          const delta = c.due - colTodayDay;
          if (delta >= -3650 && delta <= 3650) dueDate = this.addDays(todayStr, Math.max(0, delta));
        } else if (c.queue === 1 || c.queue === 3) {
          dueDate = todayStr;
        }

        if (!isSuspended && !isBuried && dueDate) {
          const diffDays = Math.round(
            (new Date(`${dueDate}T12:00:00Z`).getTime() - new Date(`${todayStr}T12:00:00Z`).getTime()) / 86_400_000
          );
          if (diffDays >= 0 && diffDays < 30) forecastMap.set(diffDays, (forecastMap.get(diffDays) || 0) + 1);
        }

        const fieldsMap = {};
        for (const [k, v] of Object.entries(c.fields || {})) {
          fieldsMap[k] = typeof v === 'object' && v !== null && 'value' in v ? String(v.value || '') : String(v || '');
        }
        const vals = Object.values(fieldsMap);
        const primaryFront = fieldsMap.Text || fieldsMap.Front || vals[0] || c.question || '';
        const primaryBack = fieldsMap.Back || fieldsMap['Back Extra'] || fieldsMap.Extra || vals[1] || c.answer || '';
        const extraRaw = fieldsMap['Back Extra'] || fieldsMap.Extra || fieldsMap.Notes || '';

        cards.push({
          card_id: Number(c.cardId),
          note_id: Number(c.note),
          deck_name: String(c.deckName || 'Default'),
          model_name: String(c.modelName || 'Cloze'),
          ord: Number(c.ord) || 0,
          front_html: String(primaryFront),
          back_html: String(primaryBack),
          front_text: this.stripHtml(primaryFront),
          back_text: this.stripHtml(primaryBack),
          extra_text: this.stripHtml(extraRaw),
          fields_json: fieldsMap,
          tags: noteTagsMap.get(c.note) || [],
          suspended: isSuspended,
          buried: isBuried,
          queue: Number(c.queue) || 0,
          card_type: Number(c.type) || 0,
          due_value: Number(c.due) || 0,
          due_date: dueDate,
          interval_days: ivl,
          ease_factor: Number(c.factor) || 2500,
          reps: Number(c.reps) || 0,
          lapses,
        });
      }
    } else {
      for (const [fullName, row] of deckRowsByName.entries()) {
        if (leafDecks.has(fullName)) totalCards += row.totalCards;
      }
    }

    const forecast30d = Array.from({ length: 30 }, (_, offset) => ({
      dayOffset: offset,
      date: this.addDays(todayStr, offset),
      dueCount: offset === 0 ? reviewDueRemaining + learningRemaining : forecastMap.get(offset) || 0,
    }));

    const deckBreakdown = Array.from(leafDecks)
      .map((name) => deckRowsByName.get(name))
      .filter((d) => d && (d.totalCards > 0 || d.reviewRemaining > 0 || d.learningRemaining > 0))
      .sort((a, b) => b.reviewRemaining + b.learningRemaining - (a.reviewRemaining + a.learningRemaining));

    const activeDates = new Set(
      (Array.isArray(byDayRaw) ? byDayRaw : [])
        .filter((r) => Array.isArray(r) && r[0] && Number(r[1]) > 0)
        .map((r) => String(r[0]).slice(0, 10))
    );
    let streakDays = 0;
    let cursor = activeDates.has(todayStr) ? todayStr : this.addDays(todayStr, -1);
    while (activeDates.has(cursor)) {
      streakDays += 1;
      cursor = this.addDays(cursor, -1);
    }

    return {
      stats: {
        date: todayStr,
        reviews_today: Number(reviewsTodayRaw) || 0,
        new_done_today: 0,
        review_due_remaining: reviewDueRemaining,
        learning_remaining: learningRemaining,
        new_remaining: newRemaining,
        total_due_remaining: reviewDueRemaining + learningRemaining,
        study_time_secs: 0,
        avg_secs_per_card: 8.5,
        retention_pct: 0,
        mature_retention_pct: 0,
        again_count: 0,
        hard_count: 0,
        good_count: 0,
        easy_count: 0,
        streak_days: streakDays,
        total_cards: totalCards,
        active_cards: activeCards,
        suspended_cards: suspendedCards,
        mature_cards: matureCards,
        leech_cards: leechCards,
        deck_breakdown: deckBreakdown,
        forecast_30d: includeFullCards ? forecast30d : undefined,
      },
      historyDays: includeFullCards
        ? (Array.isArray(byDayRaw) ? byDayRaw : [])
            .filter((r) => Array.isArray(r) && r[0] && String(r[0]).slice(0, 10) >= this.addDays(todayStr, -95))
            .map((r) => ({ date: String(r[0]).slice(0, 10), reviews_today: Number(r[1]) || 0 }))
        : undefined,
      cards,
    };
  }

  start() {
    if (this.timer) return;
    void this.runSyncCycle(true);
    this.timer = setInterval(() => {
      void this.runSyncCycle(false);
    }, POLL_INTERVAL_MS);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    releaseSyncLease();
  }
}
