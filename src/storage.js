/**
 * Persistence & aggregation store for st-ledger.
 * Stores lightweight aggregated statistics inside extension_settings['st_ledger'].
 */

import {
    EXTENSION_KEY,
    SCHEMA_VERSION,
    SESSION_GAP_MS,
    generateId,
    getSTContext,
    toLocalDateKey,
    toLocalHourKey,
    toNonNegInt,
} from './utils.js';

const GENERATION_TYPES = ['normal', 'swipe', 'regenerate', 'continue'];
const MAX_STORED_SESSIONS_PER_CHAR = 2000;

/** @type {Set<Function>} */
const changeListeners = new Set();

/** Fallback store when running outside SillyTavern (e.g., unit tests). */
let fallbackStore = null;

/**
 * Create a fresh empty ledger store object.
 */
export function createEmptyStore() {
    return {
        schemaVersion: SCHEMA_VERSION,
        instanceId: generateId(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        characters: {},
    };
}

/**
 * Create a fresh character entry keyed by character.avatar.
 * @param {string} avatar
 * @param {string} [name]
 */
export function createCharacterEntry(avatar, name = '') {
    return {
        avatar: String(avatar),
        name: String(name || avatar),
        live: {
            normal: 0,
            swipe: 0,
            regenerate: 0,
            continue: 0,
            userTurns: 0,
            lastActiveAt: 0,
        },
        scanned: {
            effectiveFloors: 0,
            effectiveUserFloors: 0,
            effectiveAiFloors: 0,
            effectiveSwipes: 0,
            chatCount: 0,
            lastScannedAt: 0,
            branchTree: null,
        },
        daily: {},
        sessions: [],
    };
}

/**
 * Create a fresh daily bucket for YYYY-MM-DD.
 */
export function createDailyBucket() {
    return {
        normal: 0,
        swipe: 0,
        regenerate: 0,
        continue: 0,
        userTurns: 0,
        scannedTurns: 0,
        hours: {},
    };
}

/**
 * Normalize/sanitize an existing store in place to ensure schema invariants.
 * @param {any} raw
 */
function normalizeStore(raw) {
    const store = raw && typeof raw === 'object' ? raw : createEmptyStore();
    if (!store.schemaVersion) store.schemaVersion = SCHEMA_VERSION;
    if (!store.instanceId || typeof store.instanceId !== 'string') {
        store.instanceId = generateId();
    }
    if (!Number.isFinite(store.createdAt)) store.createdAt = Date.now();
    if (!Number.isFinite(store.updatedAt)) store.updatedAt = Date.now();
    if (!store.characters || typeof store.characters !== 'object' || Array.isArray(store.characters)) {
        store.characters = {};
    }

    for (const [avatar, entry] of Object.entries(store.characters)) {
        if (!entry || typeof entry !== 'object') {
            delete store.characters[avatar];
            continue;
        }
        store.characters[avatar] = normalizeCharacterEntry(avatar, entry);
    }

    return store;
}

/**
 * Normalize a single character entry.
 * @param {string} avatar
 * @param {any} entry
 */
function normalizeCharacterEntry(avatar, entry) {
    const base = createCharacterEntry(avatar, entry?.name || avatar);
    const live = entry?.live && typeof entry.live === 'object' ? entry.live : {};
    base.live = {
        normal: toNonNegInt(live.normal),
        swipe: toNonNegInt(live.swipe),
        regenerate: toNonNegInt(live.regenerate),
        continue: toNonNegInt(live.continue),
        userTurns: toNonNegInt(live.userTurns),
        lastActiveAt: toNonNegInt(live.lastActiveAt),
    };

    const scanned = entry?.scanned && typeof entry.scanned === 'object' ? entry.scanned : {};
    base.scanned = {
        effectiveFloors: toNonNegInt(scanned.effectiveFloors),
        effectiveUserFloors: toNonNegInt(scanned.effectiveUserFloors),
        effectiveAiFloors: toNonNegInt(scanned.effectiveAiFloors),
        effectiveSwipes: toNonNegInt(scanned.effectiveSwipes),
        chatCount: toNonNegInt(scanned.chatCount),
        lastScannedAt: toNonNegInt(scanned.lastScannedAt),
        branchTree: scanned.branchTree && typeof scanned.branchTree === 'object' ? scanned.branchTree : null,
    };

    if (entry?.daily && typeof entry.daily === 'object' && !Array.isArray(entry.daily)) {
        for (const [dateKey, bucket] of Object.entries(entry.daily)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !bucket || typeof bucket !== 'object') {
                continue;
            }
            const cleanHours = {};
            if (bucket.hours && typeof bucket.hours === 'object') {
                for (const [h, count] of Object.entries(bucket.hours)) {
                    const hNum = Number(h);
                    const c = toNonNegInt(count);
                    if (Number.isInteger(hNum) && hNum >= 0 && hNum <= 23 && c > 0) {
                        cleanHours[String(hNum)] = c;
                    }
                }
            }
            base.daily[dateKey] = {
                normal: toNonNegInt(bucket.normal),
                swipe: toNonNegInt(bucket.swipe),
                regenerate: toNonNegInt(bucket.regenerate),
                continue: toNonNegInt(bucket.continue),
                userTurns: toNonNegInt(bucket.userTurns),
                scannedTurns: toNonNegInt(bucket.scannedTurns),
                hours: cleanHours,
            };
        }
    }

    if (Array.isArray(entry?.sessions)) {
        base.sessions = normalizeSessions(entry.sessions);
    }

    return base;
}

/**
 * Validate and sort session tuples [startMs, endMs, turns].
 * @param {any[]} rawSessions
 * @returns {Array<[number, number, number]>}
 */
function normalizeSessions(rawSessions) {
    const valid = [];
    for (const item of rawSessions) {
        if (!Array.isArray(item) || item.length < 3) continue;
        const startMs = toNonNegInt(item[0]);
        const endMs = Math.max(startMs, toNonNegInt(item[1]));
        const turns = Math.max(1, toNonNegInt(item[2]));
        if (startMs > 0) {
            valid.push([startMs, endMs, turns]);
        }
    }
    valid.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return valid.slice(-MAX_STORED_SESSIONS_PER_CHAR);
}

/**
 * Retrieve (and lazily initialize) the persistent ledger store.
 */
export function getStore() {
    const context = getSTContext();
    if (context && context.extensionSettings) {
        if (!context.extensionSettings[EXTENSION_KEY]) {
            context.extensionSettings[EXTENSION_KEY] = createEmptyStore();
        } else {
            context.extensionSettings[EXTENSION_KEY] = normalizeStore(context.extensionSettings[EXTENSION_KEY]);
        }
        return context.extensionSettings[EXTENSION_KEY];
    }

    if (!fallbackStore) {
        fallbackStore = createEmptyStore();
    }
    return fallbackStore;
}

/**
 * Trigger SillyTavern's debounced settings persistence and notify UI listeners.
 */
export function saveStore() {
    const store = getStore();
    store.updatedAt = Date.now();

    const context = getSTContext();
    if (context && typeof context.saveSettingsDebounced === 'function') {
        context.saveSettingsDebounced();
    }

    notifyListeners();
}

/**
 * Register a callback fired whenever the store mutates.
 * @param {Function} listener
 * @returns {() => void} unsubscribe function
 */
export function onStoreChange(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

function notifyListeners() {
    for (const listener of changeListeners) {
        try {
            listener();
        } catch (err) {
            console.error('[st-ledger] Store listener error:', err);
        }
    }
}

/**
 * Ensure a character entry exists in the store and keep its display name fresh.
 * @param {string} avatar
 * @param {string} [name]
 */
function ensureCharacter(avatar, name) {
    const store = getStore();
    const key = String(avatar);
    if (!store.characters[key]) {
        store.characters[key] = createCharacterEntry(key, name || key);
    } else if (name && typeof name === 'string') {
        store.characters[key].name = name;
    }
    return store.characters[key];
}

/**
 * Ensure a daily bucket exists for the given character and date key.
 * @param {object} charEntry
 * @param {string} dateKey
 */
function ensureDailyBucket(charEntry, dateKey) {
    if (!charEntry.daily[dateKey]) {
        charEntry.daily[dateKey] = createDailyBucket();
    }
    return charEntry.daily[dateKey];
}

/**
 * Incrementally update the character's continuous session list (<= 30 min gap).
 * @param {object} charEntry
 * @param {number} ts
 */
function touchSession(charEntry, ts) {
    if (!Number.isFinite(ts) || ts <= 0) return;
    const sessions = charEntry.sessions;
    const last = sessions.length > 0 ? sessions[sessions.length - 1] : null;

    if (last && ts >= last[0] && ts - last[1] <= SESSION_GAP_MS) {
        last[1] = Math.max(last[1], ts);
        last[2] += 1;
    } else if (!last || ts > last[1]) {
        sessions.push([ts, ts, 1]);
        if (sessions.length > MAX_STORED_SESSIONS_PER_CHAR) {
            sessions.splice(0, sessions.length - MAX_STORED_SESSIONS_PER_CHAR);
        }
    }
}

/**
 * Record a real-time AI generation event.
 * @param {string} avatar - character.avatar primary key
 * @param {string} name - character display name
 * @param {'normal'|'swipe'|'regenerate'|'continue'} kind
 * @param {number} [ts=Date.now()]
 */
export function recordGeneration(avatar, name, kind, ts = Date.now()) {
    if (!avatar || !GENERATION_TYPES.includes(kind)) return;

    const charEntry = ensureCharacter(avatar, name);
    charEntry.live[kind] += 1;
    charEntry.live.lastActiveAt = Math.max(charEntry.live.lastActiveAt, ts);

    const dateKey = toLocalDateKey(ts);
    const hourKey = toLocalHourKey(ts);
    const bucket = ensureDailyBucket(charEntry, dateKey);
    bucket[kind] += 1;
    bucket.hours[hourKey] = (bucket.hours[hourKey] || 0) + 1;

    touchSession(charEntry, ts);
    saveStore();
}

/**
 * Record a real-time user message event.
 * @param {string} avatar - character.avatar primary key
 * @param {string} name - character display name
 * @param {number} [ts=Date.now()]
 */
export function recordUserMessage(avatar, name, ts = Date.now()) {
    if (!avatar) return;

    const charEntry = ensureCharacter(avatar, name);
    charEntry.live.userTurns += 1;
    charEntry.live.lastActiveAt = Math.max(charEntry.live.lastActiveAt, ts);

    const dateKey = toLocalDateKey(ts);
    const hourKey = toLocalHourKey(ts);
    const bucket = ensureDailyBucket(charEntry, dateKey);
    bucket.userTurns += 1;
    bucket.hours[hourKey] = (bucket.hours[hourKey] || 0) + 1;

    touchSession(charEntry, ts);
    saveStore();
}

/**
 * Export the current ledger store as a JSON-serializable backup payload.
 */
export function exportLedgerData() {
    const store = getStore();
    return {
        meta: {
            app: 'st-ledger',
            schemaVersion: SCHEMA_VERSION,
            exportedAt: Date.now(),
            instanceId: store.instanceId,
        },
        data: structuredClone(store),
    };
}

/**
 * Merge two sorted session arrays without double-counting overlapping intervals.
 * - Overlapping intervals (b.start <= a.end): take max(end) and max(turns) (idempotent).
 * - Adjacent intervals within SESSION_GAP_MS (b.start > a.end && b.start - a.end <= SESSION_GAP_MS):
 *   merge into a single continuous session summing turns.
 * @param {Array<[number, number, number]>} localSessions
 * @param {Array<[number, number, number]>} incomingSessions
 */
function mergeSessions(localSessions, incomingSessions) {
    const combined = normalizeSessions([...localSessions, ...incomingSessions]);
    if (combined.length <= 1) return combined;

    const merged = [combined[0].slice()];
    for (let i = 1; i < combined.length; i++) {
        const [start, end, turns] = combined[i];
        const prev = merged[merged.length - 1];

        if (start <= prev[1]) {
            // Overlapping or duplicate interval -> idempotent merge
            prev[1] = Math.max(prev[1], end);
            prev[2] = Math.max(prev[2], turns);
        } else if (start - prev[1] <= SESSION_GAP_MS) {
            // Disjoint but within continuous session threshold
            prev[1] = end;
            prev[2] += turns;
        } else {
            merged.push([start, end, turns]);
        }
    }

    return merged.slice(-MAX_STORED_SESSIONS_PER_CHAR);
}

/**
 * Recompute sum of daily buckets for a character to keep live counters consistent.
 * @param {object} daily
 */
function sumDailyBuckets(daily) {
    const sums = {
        normal: 0,
        swipe: 0,
        regenerate: 0,
        continue: 0,
        userTurns: 0,
    };
    for (const bucket of Object.values(daily)) {
        sums.normal += toNonNegInt(bucket.normal);
        sums.swipe += toNonNegInt(bucket.swipe);
        sums.regenerate += toNonNegInt(bucket.regenerate);
        sums.continue += toNonNegInt(bucket.continue);
        sums.userTurns += toNonNegInt(bucket.userTurns);
    }
    return sums;
}

/**
 * Import and deduplicated-merge a JSON backup string or object into the current store.
 * Re-importing the exact same backup is idempotent (no duplicate inflation).
 * @param {string|object} input
 * @returns {{ addedCharacters: number, mergedCharacters: number, mergedDays: number }}
 */
export function importLedgerData(input) {
    let parsed = input;
    if (typeof input === 'string') {
        parsed = JSON.parse(input);
    }
    if (!parsed || typeof parsed !== 'object') {
        throw new Error('无效的 JSON 数据格式');
    }

    // Support both { meta, data } export wrapper and bare store object
    const rawData = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    if (!rawData.characters || typeof rawData.characters !== 'object' || Array.isArray(rawData.characters)) {
        throw new Error('JSON 缺少有效的 characters 字段');
    }

    const incomingStore = normalizeStore(structuredClone(rawData));
    const store = getStore();

    let addedCharacters = 0;
    let mergedCharacters = 0;
    let mergedDays = 0;

    for (const [avatar, incoming] of Object.entries(incomingStore.characters)) {
        const existing = store.characters[avatar];
        if (!existing) {
            store.characters[avatar] = incoming;
            addedCharacters += 1;
            mergedDays += Object.keys(incoming.daily).length;
            continue;
        }

        mergedCharacters += 1;

        // Keep newer display name
        if (incoming.name && incoming.live.lastActiveAt >= existing.live.lastActiveAt) {
            existing.name = incoming.name;
        }

        // Deduplicated daily bucket merge (Math.max per metric & hour ensures idempotency)
        for (const [dateKey, inBucket] of Object.entries(incoming.daily)) {
            const locBucket = existing.daily[dateKey];
            if (!locBucket) {
                existing.daily[dateKey] = inBucket;
                mergedDays += 1;
                continue;
            }
            mergedDays += 1;
            locBucket.normal = Math.max(locBucket.normal, inBucket.normal);
            locBucket.swipe = Math.max(locBucket.swipe, inBucket.swipe);
            locBucket.regenerate = Math.max(locBucket.regenerate, inBucket.regenerate);
            locBucket.continue = Math.max(locBucket.continue, inBucket.continue);
            locBucket.userTurns = Math.max(locBucket.userTurns, inBucket.userTurns);
            locBucket.scannedTurns = Math.max(locBucket.scannedTurns, inBucket.scannedTurns);

            for (const [hourKey, count] of Object.entries(inBucket.hours)) {
                locBucket.hours[hourKey] = Math.max(locBucket.hours[hourKey] || 0, count);
            }
        }

        // Merge sessions idempotently
        existing.sessions = mergeSessions(existing.sessions, incoming.sessions);

        // Reconcile live counters against both existing, incoming, and merged daily sums
        const dailySums = sumDailyBuckets(existing.daily);
        existing.live.normal = Math.max(existing.live.normal, incoming.live.normal, dailySums.normal);
        existing.live.swipe = Math.max(existing.live.swipe, incoming.live.swipe, dailySums.swipe);
        existing.live.regenerate = Math.max(existing.live.regenerate, incoming.live.regenerate, dailySums.regenerate);
        existing.live.continue = Math.max(existing.live.continue, incoming.live.continue, dailySums.continue);
        existing.live.userTurns = Math.max(existing.live.userTurns, incoming.live.userTurns, dailySums.userTurns);
        existing.live.lastActiveAt = Math.max(existing.live.lastActiveAt, incoming.live.lastActiveAt);

        // Merge scanned snapshot (keep fresher scan)
        if (incoming.scanned.lastScannedAt > existing.scanned.lastScannedAt) {
            existing.scanned = incoming.scanned;
        } else if (
            incoming.scanned.lastScannedAt === existing.scanned.lastScannedAt &&
            incoming.scanned.effectiveFloors > existing.scanned.effectiveFloors
        ) {
            existing.scanned = incoming.scanned;
        }
    }

    saveStore();
    return { addedCharacters, mergedCharacters, mergedDays };
}

/**
 * Clear all recorded ledger data.
 */
export function clearLedgerData() {
    const store = getStore();
    store.characters = {};
    saveStore();
}

/**
 * Compute character overview rows for UI display.
 * @returns {Array<object>}
 */
export function getCharacterSummaries() {
    const store = getStore();
    const rows = [];

    for (const entry of Object.values(store.characters)) {
        const normal = entry.live.normal;
        const swipe = entry.live.swipe;
        const regenerate = entry.live.regenerate;
        const cont = entry.live.continue;
        const totalGenerations = normal + swipe + regenerate + cont;
        const userTurns = entry.live.userTurns;
        const rerolls = swipe + regenerate;
        const rerollRate = normal > 0 ? rerolls / normal : null;
        const hasScan = entry.scanned.lastScannedAt > 0;

        rows.push({
            avatar: entry.avatar,
            name: entry.name || entry.avatar,
            totalGenerations,
            userTurns,
            normal,
            swipe,
            regenerate,
            continue: cont,
            effectiveFloors: hasScan ? entry.scanned.effectiveFloors : null,
            rerollRate,
            activeDays: Object.keys(entry.daily).length,
            lastActiveAt: entry.live.lastActiveAt,
        });
    }

    // Sort by total generations desc, then userTurns desc, then lastActiveAt desc
    rows.sort(
        (a, b) =>
            b.totalGenerations - a.totalGenerations ||
            b.userTurns - a.userTurns ||
            b.lastActiveAt - a.lastActiveAt,
    );

    return rows;
}

/**
 * Compute aggregate totals across all characters.
 */
export function getGlobalSummary() {
    const rows = getCharacterSummaries();
    const totals = {
        characterCount: rows.length,
        totalGenerations: 0,
        userTurns: 0,
        normal: 0,
        swipe: 0,
        regenerate: 0,
        continue: 0,
        effectiveFloors: 0,
        hasAnyScan: false,
        activeDays: 0,
    };

    const allDays = new Set();
    const store = getStore();

    for (const row of rows) {
        totals.totalGenerations += row.totalGenerations;
        totals.userTurns += row.userTurns;
        totals.normal += row.normal;
        totals.swipe += row.swipe;
        totals.regenerate += row.regenerate;
        totals.continue += row.continue;
        if (row.effectiveFloors !== null) {
            totals.effectiveFloors += row.effectiveFloors;
            totals.hasAnyScan = true;
        }
    }

    for (const entry of Object.values(store.characters)) {
        for (const dateKey of Object.keys(entry.daily)) {
            allDays.add(dateKey);
        }
    }
    totals.activeDays = allDays.size;
    totals.rerollRate = totals.normal > 0 ? (totals.swipe + totals.regenerate) / totals.normal : null;

    return totals;
}

/**
 * Reset fallback store (for tests only).
 */
export function _resetFallbackStoreForTest() {
    fallbackStore = null;
}
