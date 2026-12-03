import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SHARED_CACHE_PATH = path.join(os.homedir(), '.kevin-os-anki-card-hashes.json');
const SHARED_LOCK_PATH = path.join(os.homedir(), '.kevin-os-anki-sync.lock');
const LOCK_STALE_MS = 90_000;

function isProcessAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    // EPERM means process exists under another privilege context; ESRCH means dead
    return err && err.code === 'EPERM';
  }
}

/**
 * Shared cross-process lease so `anki-bridge/sync.mjs` and `desktop/src/anki-worker.mjs`
 * never run overlapping sync loops at the same time.
 */
export function acquireSyncLease(sourceName) {
  const now = Date.now();
  try {
    if (fs.existsSync(SHARED_LOCK_PATH)) {
      const raw = JSON.parse(fs.readFileSync(SHARED_LOCK_PATH, 'utf8'));
      const ownerPid = Number(raw?.pid);
      const updatedAtMs = Number(raw?.updatedAtMs) || 0;
      if (
        ownerPid &&
        ownerPid !== process.pid &&
        now - updatedAtMs < LOCK_STALE_MS &&
        isProcessAlive(ownerPid)
      ) {
        return { acquired: false, owner: raw };
      }
    }
  } catch {
    // corrupt or transient lock file — safe to reclaim
  }

  try {
    fs.writeFileSync(
      SHARED_LOCK_PATH,
      JSON.stringify({ pid: process.pid, source: sourceName, updatedAtMs: now }),
      'utf8'
    );
    return { acquired: true, owner: null };
  } catch {
    // If lock file cannot be written, don't block sync
    return { acquired: true, owner: null };
  }
}

export function releaseSyncLease() {
  try {
    if (!fs.existsSync(SHARED_LOCK_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(SHARED_LOCK_PATH, 'utf8'));
    if (Number(raw?.pid) === process.pid) {
      fs.unlinkSync(SHARED_LOCK_PATH);
    }
  } catch {
    // ignore
  }
}

export function computeCardSyncHash(card) {
  const payload = JSON.stringify([
    card.note_id || 0,
    card.deck_name || '',
    card.model_name || '',
    card.ord || 0,
    card.front_html || '',
    card.back_html || '',
    card.extra_text || '',
    card.fields_json || {},
    Array.isArray(card.tags) ? card.tags : [],
    Boolean(card.suspended),
    Boolean(card.buried),
    card.queue || 0,
    card.card_type || 0,
    card.due_value || 0,
    card.due_date || null,
    card.interval_days || 0,
    card.ease_factor || 2500,
    card.reps || 0,
    card.lapses || 0,
  ]);
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
}

export function loadCardHashCache() {
  try {
    if (!fs.existsSync(SHARED_CACHE_PATH)) return { version: 1, hashes: {}, bootstrapped: false };
    const parsed = JSON.parse(fs.readFileSync(SHARED_CACHE_PATH, 'utf8'));
    if (parsed && typeof parsed.hashes === 'object' && parsed.hashes !== null) {
      return {
        version: 1,
        hashes: parsed.hashes,
        bootstrapped: Object.keys(parsed.hashes).length > 0,
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return { version: 1, hashes: {}, bootstrapped: false };
}

export function saveCardHashCache(hashesObj) {
  try {
    const tmpPath = `${SHARED_CACHE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), hashes: hashesObj }),
      'utf8'
    );
    fs.renameSync(tmpPath, SHARED_CACHE_PATH);
  } catch {
    // non-fatal
  }
}

export function diffCardsAgainstCache(cards, existingHashes) {
  const nextHashes = {};
  const changedCards = [];
  const liveIdSet = new Set();

  for (const card of cards) {
    const idKey = String(card.card_id);
    liveIdSet.add(idKey);
    const h = computeCardSyncHash(card);
    nextHashes[idKey] = h;
    if (existingHashes[idKey] !== h) {
      changedCards.push(card);
    }
  }

  const deletedCardIds = [];
  for (const oldKey of Object.keys(existingHashes)) {
    if (!liveIdSet.has(oldKey)) {
      const n = Number(oldKey);
      if (Number.isFinite(n) && n > 0) deletedCardIds.push(n);
    }
  }

  return { changedCards, deletedCardIds, nextHashes };
}

export function computeStatsFingerprint(stats) {
  if (!stats) return '';
  return [
    stats.date || '',
    stats.reviews_today ?? 0,
    stats.new_done_today ?? 0,
    stats.review_due_remaining ?? 0,
    stats.learning_remaining ?? 0,
    stats.new_remaining ?? 0,
    stats.total_cards ?? 0,
    stats.active_cards ?? 0,
    stats.suspended_cards ?? 0,
    stats.mature_cards ?? 0,
    stats.leech_cards ?? 0,
    stats.retention_pct ?? 0,
    stats.streak_days ?? 0,
  ].join('|');
}

/**
 * Lightweight zero-dependency Supabase PostgREST + Storage client for local desktop/bridge sync.
 * Writes directly from Kevin's PC to Supabase so bulk Anki syncs & slide JPEGs consume
 * 0.00 bytes of Vercel Fast Data Transfer and 0.00 bytes of Vercel Fast Origin Transfer.
 */
export function createDirectSupabaseClient({ supabaseUrl, serviceRoleKey }) {
  const baseUrl = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(serviceRoleKey || '').trim();
  if (!baseUrl || !apiKey) return null;

  const baseHeaders = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };

  async function rest(pathAndQuery, { method = 'GET', body, prefer, headers = {} } = {}) {
    const reqHeaders = { ...baseHeaders, ...headers };
    if (prefer) reqHeaders.Prefer = prefer;
    const res = await fetch(`${baseUrl}/rest/v1/${pathAndQuery}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const msg =
        (json && typeof json === 'object' && (json.message || json.error || json.details)) ||
        text.slice(0, 200);
      throw new Error(`Supabase REST ${method} ${pathAndQuery.split('?')[0]} HTTP ${res.status}: ${msg}`);
    }
    return json;
  }

  async function fetchAllRemoteCardIds() {
    const ids = [];
    const PAGE = 1000;
    let offset = 0;
    while (true) {
      const rows = await rest(`anki_cards?select=card_id&order=card_id.asc`, {
        headers: { Range: `${offset}-${offset + PAGE - 1}` },
      });
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const r of rows) {
        const n = Number(r.card_id);
        if (Number.isFinite(n)) ids.push(n);
      }
      if (rows.length < PAGE) break;
      offset += PAGE;
    }
    return ids;
  }

  async function maybeAutoCompleteAnkiHabitDirect({
    date,
    reviews_today,
    review_due_remaining,
    learning_remaining,
  }) {
    try {
      const states = await rest('anki_sync_state?select=auto_habit_rule,auto_habit_min_reviews&id=eq.default&limit=1');
      const state = Array.isArray(states) ? states[0] : null;
      const rule = state?.auto_habit_rule || 'zero_review_learning';
      const minReviews = Number(state?.auto_habit_min_reviews) || 50;

      let met = false;
      let reason = '';
      if (rule === 'disabled') return { checkedOff: false, reason: 'disabled' };
      if (rule === 'min_reviews') {
        met = reviews_today >= minReviews;
        reason = met ? `Completed ${reviews_today}/${minReviews} Anki reviews` : '';
      } else {
        met = reviews_today >= 1 && review_due_remaining === 0 && learning_remaining === 0;
        reason = met ? `Zero review & learning cards remaining (${reviews_today} reviewed)` : '';
      }
      if (!met) return { checkedOff: false, reason: '' };

      const existingHabits = await rest(
        `habits?select=date,wake_up_on_time,gym_workout,journaling,anki&date=eq.${encodeURIComponent(date)}&limit=1`
      );
      const existing = Array.isArray(existingHabits) ? existingHabits[0] : null;
      if (existing?.anki) {
        return { checkedOff: false, reason: 'already_checked' };
      }

      const nowIso = new Date().toISOString();
      await rest('habits?on_conflict=date', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: {
          date,
          wake_up_on_time: Boolean(existing?.wake_up_on_time),
          gym_workout: Boolean(existing?.gym_workout),
          journaling: Boolean(existing?.journaling),
          anki: true,
          updated_at: nowIso,
        },
      });
      return { checkedOff: true, reason };
    } catch {
      return { checkedOff: false, reason: '' };
    }
  }

  return {
    async upsertDailyStats(stats, historyDays) {
      if (!stats || !stats.date) return { habitAutoChecked: false, habitNote: '' };
      const nowIso = new Date().toISOString();
      const todayStr = stats.date;

      const existingRows = await rest(
        `anki_daily_stats?select=*&date=eq.${encodeURIComponent(todayStr)}&limit=1`
      );
      const existingToday = Array.isArray(existingRows) ? existingRows[0] : null;

      const mergedStats = {
        date: todayStr,
        reviews_today: stats.reviews_today ?? existingToday?.reviews_today ?? 0,
        new_done_today: stats.new_done_today ?? existingToday?.new_done_today ?? 0,
        review_due_remaining: stats.review_due_remaining ?? existingToday?.review_due_remaining ?? 0,
        learning_remaining: stats.learning_remaining ?? existingToday?.learning_remaining ?? 0,
        new_remaining: stats.new_remaining ?? existingToday?.new_remaining ?? 0,
        total_due_remaining:
          stats.total_due_remaining ??
          (stats.review_due_remaining ?? 0) + (stats.learning_remaining ?? 0),
        study_time_secs: stats.study_time_secs ?? existingToday?.study_time_secs ?? 0,
        avg_secs_per_card: stats.avg_secs_per_card ?? existingToday?.avg_secs_per_card ?? 8.5,
        retention_pct: stats.retention_pct ?? existingToday?.retention_pct ?? 0,
        mature_retention_pct: stats.mature_retention_pct ?? existingToday?.mature_retention_pct ?? 0,
        again_count: stats.again_count ?? existingToday?.again_count ?? 0,
        hard_count: stats.hard_count ?? existingToday?.hard_count ?? 0,
        good_count: stats.good_count ?? existingToday?.good_count ?? 0,
        easy_count: stats.easy_count ?? existingToday?.easy_count ?? 0,
        streak_days: stats.streak_days ?? existingToday?.streak_days ?? 0,
        total_cards:
          stats.total_cards && stats.total_cards > 0
            ? stats.total_cards
            : existingToday?.total_cards ?? 0,
        active_cards:
          stats.active_cards && stats.active_cards > 0
            ? stats.active_cards
            : existingToday?.active_cards ?? 0,
        suspended_cards:
          typeof stats.suspended_cards === 'number' && (stats.active_cards || stats.suspended_cards)
            ? stats.suspended_cards
            : existingToday?.suspended_cards ?? 0,
        mature_cards:
          typeof stats.mature_cards === 'number' && (stats.active_cards || stats.mature_cards)
            ? stats.mature_cards
            : existingToday?.mature_cards ?? 0,
        leech_cards:
          typeof stats.leech_cards === 'number' && (stats.active_cards || stats.leech_cards)
            ? stats.leech_cards
            : existingToday?.leech_cards ?? 0,
        deck_breakdown:
          Array.isArray(stats.deck_breakdown) && stats.deck_breakdown.length > 0
            ? stats.deck_breakdown
            : existingToday?.deck_breakdown ?? [],
        forecast_30d:
          Array.isArray(stats.forecast_30d) && stats.forecast_30d.length > 0
            ? stats.forecast_30d
            : existingToday?.forecast_30d ?? [],
        synced_at: nowIso,
        updated_at: nowIso,
      };

      await rest('anki_daily_stats?on_conflict=date', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: mergedStats,
      });

      if (Array.isArray(historyDays) && historyDays.length > 0) {
        const validHistory = historyDays.filter(
          (h) => h && typeof h.date === 'string' && h.date.length === 10 && h.date < todayStr
        );
        if (validHistory.length > 0) {
          const inList = validHistory.map((h) => h.date).join(',');
          const existingHist = await rest(
            `anki_daily_stats?select=date,reviews_today&date=in.(${inList})`
          ).catch(() => []);
          const existingMap = new Map(
            (Array.isArray(existingHist) ? existingHist : []).map((r) => [
              String(r.date),
              Number(r.reviews_today) || 0,
            ])
          );
          const toInsert = validHistory
            .filter((h) => !existingMap.has(h.date) || existingMap.get(h.date) < h.reviews_today)
            .map((h) => ({
              date: h.date,
              reviews_today: h.reviews_today,
              updated_at: nowIso,
            }));
          if (toInsert.length > 0) {
            await rest('anki_daily_stats?on_conflict=date', {
              method: 'POST',
              prefer: 'resolution=merge-duplicates,return=minimal',
              body: toInsert,
            });
          }
        }
      }

      const habitRes = await maybeAutoCompleteAnkiHabitDirect({
        date: todayStr,
        reviews_today: mergedStats.reviews_today,
        review_due_remaining: mergedStats.review_due_remaining,
        learning_remaining: mergedStats.learning_remaining,
      });

      return {
        habitAutoChecked: habitRes.checkedOff,
        habitNote: habitRes.reason,
      };
    },

    async upsertChangedCards(changedCards) {
      if (!Array.isArray(changedCards) || changedCards.length === 0) return 0;
      const nowIso = new Date().toISOString();
      const CHUNK = 250;
      let total = 0;

      for (let i = 0; i < changedCards.length; i += CHUNK) {
        const slice = changedCards
          .slice(i, i + CHUNK)
          .filter((c) => c && typeof c.card_id === 'number' && c.card_id > 0)
          .map((c) => ({
            card_id: c.card_id,
            note_id: c.note_id || c.card_id,
            deck_name: c.deck_name || 'Default',
            model_name: c.model_name || 'Cloze',
            ord: c.ord || 0,
            front_html: c.front_html || '',
            back_html: c.back_html || '',
            front_text: c.front_text || '',
            back_text: c.back_text || '',
            extra_text: c.extra_text || '',
            fields_json: c.fields_json || {},
            tags: Array.isArray(c.tags) ? c.tags : [],
            suspended: Boolean(c.suspended),
            buried: Boolean(c.buried),
            queue: typeof c.queue === 'number' ? c.queue : 0,
            card_type: typeof c.card_type === 'number' ? c.card_type : 0,
            due_value: typeof c.due_value === 'number' ? c.due_value : 0,
            due_date: c.due_date || null,
            interval_days: typeof c.interval_days === 'number' ? c.interval_days : 0,
            ease_factor: typeof c.ease_factor === 'number' ? c.ease_factor : 2500,
            reps: typeof c.reps === 'number' ? c.reps : 0,
            lapses: typeof c.lapses === 'number' ? c.lapses : 0,
            updated_at: nowIso,
          }));

        if (slice.length > 0) {
          await rest('anki_cards?on_conflict=card_id', {
            method: 'POST',
            prefer: 'resolution=merge-duplicates,return=minimal',
            body: slice,
          });
          total += slice.length;
        }
      }
      return total;
    },

    async pruneDeletedCards(deletedCardIds, allLiveCardIds, checkRemoteOrphans = false) {
      const toDeleteSet = new Set(
        (Array.isArray(deletedCardIds) ? deletedCardIds : [])
          .map(Number)
          .filter((n) => Number.isFinite(n))
      );

      if (checkRemoteOrphans && Array.isArray(allLiveCardIds)) {
        const keepSet = new Set(allLiveCardIds.map(Number));
        const remoteIds = await fetchAllRemoteCardIds();
        for (const id of remoteIds) {
          if (!keepSet.has(id)) toDeleteSet.add(id);
        }
      }

      const toDelete = Array.from(toDeleteSet);
      if (toDelete.length === 0) return 0;

      for (let i = 0; i < toDelete.length; i += 200) {
        const batch = toDelete.slice(i, i + 200);
        await rest(`anki_cards?card_id=in.(${batch.join(',')})`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
      }

      // Also clean pending Approval Inbox proposals referencing deleted cards
      try {
        const nowIso = new Date().toISOString();
        const pendingProps = await rest(
          'anki_staged_proposals?select=id,proposal_type,payload&status=eq.pending&proposal_type=in.(unsuspend_cards,suspend_cards)'
        );
        for (const prop of Array.isArray(pendingProps) ? pendingProps : []) {
          const payload = prop.payload || {};
          const origIds = Array.isArray(payload.cardIds) ? payload.cardIds : [];
          const origMatches = Array.isArray(payload.matches) ? payload.matches : [];
          const nextIds = origIds.filter((id) => !toDeleteSet.has(Number(id)));
          const nextMatches = origMatches.filter((m) => !toDeleteSet.has(Number(m.cardId)));
          if (nextIds.length !== origIds.length || nextMatches.length !== origMatches.length) {
            if (nextIds.length === 0 && nextMatches.length === 0) {
              await rest(`anki_staged_proposals?id=eq.${encodeURIComponent(prop.id)}`, {
                method: 'PATCH',
                prefer: 'return=minimal',
                body: { status: 'rejected', reviewed_at: nowIso },
              });
            } else {
              await rest(`anki_staged_proposals?id=eq.${encodeURIComponent(prop.id)}`, {
                method: 'PATCH',
                prefer: 'return=minimal',
                body: { payload: { ...payload, cardIds: nextIds, matches: nextMatches } },
              });
            }
          }
        }
      } catch {
        // non-fatal
      }

      return toDelete.length;
    },

    async updateSyncState({ bridgeVersion, fullSyncComplete = false, ankiWebSynced = false }) {
      const nowIso = new Date().toISOString();
      const patch = {
        id: 'default',
        last_heartbeat_at: nowIso,
        bridge_version: bridgeVersion || '2.0.0-direct',
        updated_at: nowIso,
      };
      if (fullSyncComplete) patch.last_full_sync_at = nowIso;
      if (ankiWebSynced) patch.last_ankiweb_sync_at = nowIso;
      await rest('anki_sync_state?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: patch,
      });
    },

    async claimPendingActions(deviceId) {
      const nowIso = new Date().toISOString();
      // Release stale processing leases > 2 min old
      const stuck = await rest(
        'anki_action_queue?select=id,result_json&status=eq.processing&limit=30'
      ).catch(() => []);
      const staleCutoffMs = Date.now() - 2 * 60_000;
      const staleIds = (Array.isArray(stuck) ? stuck : [])
        .filter((r) => {
          const t = r?.result_json?.claimedAt ? new Date(r.result_json.claimedAt).getTime() : 0;
          return !t || t < staleCutoffMs;
        })
        .map((r) => r.id);
      if (staleIds.length > 0) {
        await rest(`anki_action_queue?id=in.(${staleIds.join(',')})&status=eq.processing`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { status: 'pending', result_json: null },
        }).catch(() => {});
      }

      const candidates = await rest(
        'anki_action_queue?select=id&status=eq.pending&order=created_at.asc&limit=30'
      );
      if (!Array.isArray(candidates) || candidates.length === 0) return [];

      const claimed = [];
      for (const cand of candidates) {
        const rows = await rest(
          `anki_action_queue?id=eq.${encodeURIComponent(cand.id)}&status=eq.pending`,
          {
            method: 'PATCH',
            prefer: 'return=representation',
            body: {
              status: 'processing',
              result_json: { claimedBy: deviceId, claimedAt: nowIso },
            },
          }
        ).catch(() => []);
        if (Array.isArray(rows) && rows.length > 0) {
          claimed.push(rows[0]);
        }
      }
      return claimed;
    },

    async reportActionResults(results) {
      if (!Array.isArray(results) || results.length === 0) return;
      const nowIso = new Date().toISOString();
      for (const r of results) {
        if (!r?.id) continue;
        await rest(`anki_action_queue?id=eq.${encodeURIComponent(r.id)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: {
            status: r.status,
            result_json: r.result || null,
            error_message: r.error || null,
            applied_at: nowIso,
          },
        });
      }
    },

    async uploadSlideJpegDirect(storagePath, base64Jpeg) {
      const cleanB64 = String(base64Jpeg || '').replace(/^data:[^;]+;base64,/, '');
      if (!cleanB64) return '';
      const buf = Buffer.from(cleanB64, 'base64');
      const encodedPath = storagePath
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const res = await fetch(`${baseUrl}/storage/v1/object/school-slides/${encodedPath}`, {
        method: 'POST',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'image/jpeg',
          'x-upsert': 'true',
        },
        body: buf,
      });
      if (!res.ok) return '';
      return `${baseUrl}/storage/v1/object/public/school-slides/${encodedPath}`;
    },
  };
}
