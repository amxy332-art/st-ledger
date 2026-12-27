/**
 * Persistence & aggregation store for st-ledger.
 * Stores lightweight aggregated statistics inside extension_settings['st_ledger'].
 * Backward compatible with Phase 1 data and Phase 1 JSON backups.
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
    toSignedInt,
} from './utils.js';

const GENERATION_TYPES = ['normal', 'swipe', 'regenerate', 'continue'];
const MAX_STORED_SESSIONS_PER_CHAR = 2000;
const MAX_DIAGNOSTIC_ERRORS = 50;

/** @type {Set<Function>} */
const changeListeners = new Set();

/** Fallback store when running outside SillyTavern (e.g., unit tests). */
let fallbackStore = null;

export const VALID_UI_THEMES = ['auto', 'parchment', 'obsidian', 'slate'];

/**
 * Default extension settings.
 */
export function createDefaultSettings() {
    return {
        autoScanOnStartup: true,
        includeHiddenMessages: true,
        uiTheme: 'auto',
        showWandEntry: true,
    };
}

/**
 * Create a fresh empty ledger store object.
 */
export function createEmptyStore() {
    return {
        schemaVersion: SCHEMA_VERSION,
        instanceId: generateId(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastFullSyncAt: 0,
        lastScanDiagnostics: null,
        settings: createDefaultSettings(),
        characters: {},
    };
}

/**
 * Create a fresh scanned summary object.
 */
export function createEmptyScannedSummary() {
    return {
        effectiveFloors: 0,
        effectiveUserFloors: 0,
        effectiveAiFloors: 0,
        effectiveSwipes: 0,
        totalRawFloors: 0,
        chatCount: 0,
        branchCount: 0,
        lastScannedAt: 0,
        scanAlgoVersion: 0,
        includeHiddenMessages: true,
    };
}

/**
 * Create a fresh manual calibration adjustment object (all zero deltas).
 */
export function createEmptyManualAdjust() {
    return {
        userTurns: 0,
        normal: 0,
        swipe: 0,
        regenerate: 0,
        continue: 0,
        effectiveFloors: 0,
        note: '',
    };
}

/**
 * Create a fresh character entry keyed by character.avatar.
 * Preserves Phase 1 fields (live, daily, sessions, scanned) and adds Phase 2 parallel fields.
 * @param {string} avatar
 * @param {string} [name]
 */
export function createCharacterEntry(avatar, name = '') {
    return {
        avatar: String(avatar),
        name: String(name || avatar),
        // Phase 1 real-time fields (kept intact for backward compatibility)
        live: {
            normal: 0,
            swipe: 0,
            regenerate: 0,
            continue: 0,
            userTurns: 0,
            lastActiveAt: 0,
        },
        daily: {},
        sessions: [],
        // Legacy Phase 1 scanned snapshot (kept synced with scannedSummary)
        scanned: {
            effectiveFloors: 0,
            effectiveUserFloors: 0,
            effectiveAiFloors: 0,
            effectiveSwipes: 0,
            chatCount: 0,
            lastScannedAt: 0,
            branchTree: null,
        },
        // Phase 2 parallel history scan fields
        scannedSummary: createEmptyScannedSummary(),
        scannedDaily: {},
        scannedUndated: {
            userTurns: 0,
            normal: 0,
            swipe: 0,
        },
        scannedSessions: [],
        branchTree: null,
        fileManifest: {},
        // Manual calibration deltas (immune to rescan / live updates)
        manualAdjust: createEmptyManualAdjust(),
    };
}

/**
 * Create a fresh live daily bucket for YYYY-MM-DD.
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
        aiHours: {},
        userHours: {},
    };
}

/**
 * Normalize an hours map { "0": count, ... }.
 * @param {any} rawHours
 */
function normalizeHoursMap(rawHours) {
    const clean = {};
    if (rawHours && typeof rawHours === 'object' && !Array.isArray(rawHours)) {
        for (const [h, count] of Object.entries(rawHours)) {
            const hNum = Number(h);
            const c = toNonNegInt(count);
            if (Number.isInteger(hNum) && hNum >= 0 && hNum <= 23 && c > 0) {
                clean[String(hNum)] = c;
            }
        }
    }
    return clean;
}

/**
 * Normalize session entries. Supports [start, end, turns, aiTurns?] tuples and { start, end, turns, aiTurns? } objects.
 * Returns normalized tuples for live sessions, or objects for scannedSessions.
 * @param {any[]} rawSessions
 * @param {'tuple'|'object'} format
 */
function normalizeSessions(rawSessions, format = 'tuple') {
    if (!Array.isArray(rawSessions)) return [];
    const valid = [];
    for (const item of rawSessions) {
        let startMs = 0;
        let endMs = 0;
        let turns = 0;
        let aiTurns = null;
        if (Array.isArray(item) && item.length >= 3) {
            startMs = toNonNegInt(item[0]);
            endMs = Math.max(startMs, toNonNegInt(item[1]));
            turns = Math.max(1, toNonNegInt(item[2]));
            if (item.length >= 4 && item[3] !== undefined && item[3] !== null) {
                aiTurns = Math.min(turns, toNonNegInt(item[3]));
            }
        } else if (item && typeof item === 'object') {
            startMs = toNonNegInt(item.start);
            endMs = Math.max(startMs, toNonNegInt(item.end));
            turns = Math.max(1, toNonNegInt(item.turns));
            if (item.aiTurns !== undefined && item.aiTurns !== null) {
                aiTurns = Math.min(turns, toNonNegInt(item.aiTurns));
            }
        }
        if (startMs > 0) {
            valid.push([startMs, endMs, turns, aiTurns]);
        }
    }
    valid.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const sliced = valid.slice(-MAX_STORED_SESSIONS_PER_CHAR);
    if (format === 'object') {
        return sliced.map(([start, end, turns, aiTurns]) =>
            aiTurns !== null ? { start, end, turns, aiTurns } : { start, end, turns },
        );
    }
    return sliced.map(([start, end, turns, aiTurns]) =>
        aiTurns !== null ? [start, end, turns, aiTurns] : [start, end, turns],
    );
}

/**
 * Normalize fileManifest map { [fileName]: { fileSize, lastMes, scannedAt } }.
 * @param {any} rawManifest
 */
function normalizeFileManifest(rawManifest) {
    const clean = {};
    if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
        return clean;
    }
    for (const [fileName, meta] of Object.entries(rawManifest)) {
        if (!fileName || !meta || typeof meta !== 'object') continue;
        clean[String(fileName)] = {
            fileSize: toNonNegInt(meta.fileSize),
            lastMes: meta.lastMes !== undefined && meta.lastMes !== null ? String(meta.lastMes) : '',
            scannedAt: toNonNegInt(meta.scannedAt),
        };
    }
    return clean;
}

/**
 * Normalize/sanitize an existing store in place to ensure Phase 1 -> Phase 2 schema invariants.
 * @param {any} raw
 */
function normalizeStore(raw) {
    const store = raw && typeof raw === 'object' ? raw : createEmptyStore();
    store.schemaVersion = SCHEMA_VERSION;
    if (!store.instanceId || typeof store.instanceId !== 'string') {
        store.instanceId = generateId();
    }
    if (!Number.isFinite(store.createdAt)) store.createdAt = Date.now();
    if (!Number.isFinite(store.updatedAt)) store.updatedAt = Date.now();
    store.lastFullSyncAt = toNonNegInt(store.lastFullSyncAt);

    const defaults = createDefaultSettings();
    const rawSettings = store.settings && typeof store.settings === 'object' ? store.settings : {};
    store.settings = {
        autoScanOnStartup:
            typeof rawSettings.autoScanOnStartup === 'boolean'
                ? rawSettings.autoScanOnStartup
                : defaults.autoScanOnStartup,
        includeHiddenMessages:
            typeof rawSettings.includeHiddenMessages === 'boolean'
                ? rawSettings.includeHiddenMessages
                : defaults.includeHiddenMessages,
        uiTheme: VALID_UI_THEMES.includes(rawSettings.uiTheme)
            ? rawSettings.uiTheme
            : defaults.uiTheme,
        showWandEntry:
            typeof rawSettings.showWandEntry === 'boolean'
                ? rawSettings.showWandEntry
                : defaults.showWandEntry,
    };

    if (store.lastScanDiagnostics && typeof store.lastScanDiagnostics === 'object') {
        const d = store.lastScanDiagnostics;
        store.lastScanDiagnostics = {
            scannedAt: toNonNegInt(d.scannedAt),
            totalFiles: toNonNegInt(d.totalFiles),
            succeededFiles: toNonNegInt(d.succeededFiles),
            failedFiles: Array.isArray(d.failedFiles)
                ? d.failedFiles.slice(0, MAX_DIAGNOSTIC_ERRORS).map((f) => ({
                      avatar: String(f?.avatar || ''),
                      charName: String(f?.charName || ''),
                      fileName: String(f?.fileName || ''),
                      error: String(f?.error || ''),
                  }))
                : [],
            fileDetails: Array.isArray(d.fileDetails)
                ? d.fileDetails.slice(0, 200).map((f) => ({
                      avatar: String(f?.avatar || ''),
                      charName: String(f?.charName || ''),
                      fileName: String(f?.fileName || ''),
                      rawCount: toNonNegInt(f?.rawCount),
                      hiddenCount: toNonNegInt(f?.hiddenCount),
                      effectiveCount: toNonNegInt(f?.effectiveCount),
                      status: f?.status === 'error' ? 'error' : 'ok',
                      error: String(f?.error || ''),
                  }))
                : [],
        };
    } else {
        store.lastScanDiagnostics = null;
    }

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
 * Normalize manualAdjust object (signed deltas + optional short note).
 * @param {any} rawAdjust
 */
function normalizeManualAdjust(rawAdjust) {
    const base = createEmptyManualAdjust();
    if (!rawAdjust || typeof rawAdjust !== 'object') return base;
    return {
        userTurns: toSignedInt(rawAdjust.userTurns),
        normal: toSignedInt(rawAdjust.normal),
        swipe: toSignedInt(rawAdjust.swipe),
        regenerate: toSignedInt(rawAdjust.regenerate),
        continue: toSignedInt(rawAdjust.continue),
        effectiveFloors: toSignedInt(rawAdjust.effectiveFloors),
        note: typeof rawAdjust.note === 'string' ? rawAdjust.note.trim().slice(0, 120) : '',
    };
}

/**
 * Check whether a manualAdjust object has any non-zero calibration or note.
 * @param {object} adj
 */
export function hasManualAdjustValues(adj) {
    if (!adj || typeof adj !== 'object') return false;
    return (
        adj.userTurns !== 0 ||
        adj.normal !== 0 ||
        adj.swipe !== 0 ||
        adj.regenerate !== 0 ||
        adj.continue !== 0 ||
        adj.effectiveFloors !== 0 ||
        Boolean(adj.note && adj.note.trim())
    );
}

/**
 * Normalize a single character entry (seamlessly upgrading Phase 1 entries).
 * @param {string} avatar
 * @param {any} entry
 */
function normalizeCharacterEntry(avatar, entry) {
    const base = createCharacterEntry(avatar, entry?.name || avatar);

    // 1. Live stats
    const live = entry?.live && typeof entry.live === 'object' ? entry.live : {};
    base.live = {
        normal: toNonNegInt(live.normal),
        swipe: toNonNegInt(live.swipe),
        regenerate: toNonNegInt(live.regenerate),
        continue: toNonNegInt(live.continue),
        userTurns: toNonNegInt(live.userTurns),
        lastActiveAt: toNonNegInt(live.lastActiveAt),
    };

    // 2. Live daily buckets
    if (entry?.daily && typeof entry.daily === 'object' && !Array.isArray(entry.daily)) {
        for (const [dateKey, bucket] of Object.entries(entry.daily)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !bucket || typeof bucket !== 'object') {
                continue;
            }
            base.daily[dateKey] = {
                normal: toNonNegInt(bucket.normal),
                swipe: toNonNegInt(bucket.swipe),
                regenerate: toNonNegInt(bucket.regenerate),
                continue: toNonNegInt(bucket.continue),
                userTurns: toNonNegInt(bucket.userTurns),
                scannedTurns: toNonNegInt(bucket.scannedTurns),
                hours: normalizeHoursMap(bucket.hours),
                aiHours: normalizeHoursMap(bucket.aiHours),
                userHours: normalizeHoursMap(bucket.userHours),
            };
        }
    }

    // 3. Live sessions
    if (Array.isArray(entry?.sessions)) {
        base.sessions = normalizeSessions(entry.sessions, 'tuple');
    }

    // 4. Phase 2 scannedSummary (fallback to Phase 1 scanned if upgrading)
    const legacyScanned = entry?.scanned && typeof entry.scanned === 'object' ? entry.scanned : {};
    const rawSummary =
        entry?.scannedSummary && typeof entry.scannedSummary === 'object'
            ? entry.scannedSummary
            : legacyScanned;

    base.scannedSummary = {
        effectiveFloors: toNonNegInt(rawSummary.effectiveFloors),
        effectiveUserFloors: toNonNegInt(rawSummary.effectiveUserFloors),
        effectiveAiFloors: toNonNegInt(rawSummary.effectiveAiFloors),
        effectiveSwipes: toNonNegInt(rawSummary.effectiveSwipes),
        totalRawFloors: toNonNegInt(rawSummary.totalRawFloors),
        chatCount: toNonNegInt(rawSummary.chatCount),
        branchCount: toNonNegInt(rawSummary.branchCount),
        lastScannedAt: toNonNegInt(rawSummary.lastScannedAt),
        scanAlgoVersion: toNonNegInt(rawSummary.scanAlgoVersion),
        includeHiddenMessages:
            typeof rawSummary.includeHiddenMessages === 'boolean'
                ? rawSummary.includeHiddenMessages
                : true,
    };

    // 5. Phase 2 scannedDaily
    if (entry?.scannedDaily && typeof entry.scannedDaily === 'object' && !Array.isArray(entry.scannedDaily)) {
        for (const [dateKey, bucket] of Object.entries(entry.scannedDaily)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !bucket || typeof bucket !== 'object') {
                continue;
            }
            base.scannedDaily[dateKey] = {
                userTurns: toNonNegInt(bucket.userTurns),
                normal: toNonNegInt(bucket.normal),
                swipe: toNonNegInt(bucket.swipe),
                hours: normalizeHoursMap(bucket.hours),
                aiHours: normalizeHoursMap(bucket.aiHours),
                userHours: normalizeHoursMap(bucket.userHours),
            };
        }
    }

    // 6. Phase 2 scannedUndated
    const rawUndated = entry?.scannedUndated && typeof entry.scannedUndated === 'object' ? entry.scannedUndated : {};
    base.scannedUndated = {
        userTurns: toNonNegInt(rawUndated.userTurns),
        normal: toNonNegInt(rawUndated.normal),
        swipe: toNonNegInt(rawUndated.swipe),
    };

    // 7. Phase 2 scannedSessions
    if (Array.isArray(entry?.scannedSessions)) {
        base.scannedSessions = normalizeSessions(entry.scannedSessions, 'object');
    }

    // 8. Phase 2 branchTree & fileManifest
    const rawTree =
        entry?.branchTree && typeof entry.branchTree === 'object'
            ? entry.branchTree
            : legacyScanned.branchTree && typeof legacyScanned.branchTree === 'object'
              ? legacyScanned.branchTree
              : null;
    base.branchTree = rawTree;
    base.fileManifest = normalizeFileManifest(entry?.fileManifest);

    // 9. Manual calibration adjustments
    base.manualAdjust = normalizeManualAdjust(entry?.manualAdjust);

    // Keep legacy scanned synced
    base.scanned = {
        effectiveFloors: base.scannedSummary.effectiveFloors,
        effectiveUserFloors: base.scannedSummary.effectiveUserFloors,
        effectiveAiFloors: base.scannedSummary.effectiveAiFloors,
        effectiveSwipes: base.scannedSummary.effectiveSwipes,
        chatCount: base.scannedSummary.chatCount,
        lastScannedAt: base.scannedSummary.lastScannedAt,
        branchTree: base.branchTree,
    };

    return base;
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
    } else {
        fallbackStore = normalizeStore(fallbackStore);
    }
    return fallbackStore;
}

/**
 * Retrieve extension settings.
 */
export function getSettings() {
    return getStore().settings;
}

/**
 * Update extension settings and persist.
 * @param {Partial<{ autoScanOnStartup: boolean, includeHiddenMessages: boolean, uiTheme: 'auto'|'parchment'|'obsidian'|'slate', showWandEntry: boolean }>} partial
 */
export function updateSettings(partial) {
    const store = getStore();
    if (typeof partial?.autoScanOnStartup === 'boolean') {
        store.settings.autoScanOnStartup = partial.autoScanOnStartup;
    }
    if (typeof partial?.includeHiddenMessages === 'boolean') {
        store.settings.includeHiddenMessages = partial.includeHiddenMessages;
    }
    if (typeof partial?.uiTheme === 'string' && VALID_UI_THEMES.includes(partial.uiTheme)) {
        store.settings.uiTheme = partial.uiTheme;
    }
    if (typeof partial?.showWandEntry === 'boolean') {
        store.settings.showWandEntry = partial.showWandEntry;
    }
    saveStore();
    return store.settings;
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
export function ensureCharacter(avatar, name) {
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
 * Ensure a live daily bucket exists for the given character and date key.
 * @param {object} charEntry
 * @param {string} dateKey
 */
function ensureDailyBucket(charEntry, dateKey) {
    if (!charEntry.daily[dateKey]) {
        charEntry.daily[dateKey] = createDailyBucket();
    } else {
        if (!charEntry.daily[dateKey].aiHours) charEntry.daily[dateKey].aiHours = {};
        if (!charEntry.daily[dateKey].userHours) charEntry.daily[dateKey].userHours = {};
    }
    return charEntry.daily[dateKey];
}

/**
 * Incrementally update the character's continuous live session list (<= 30 min gap).
 * Tuple format: [startMs, endMs, totalInteractions, aiTurns]
 * @param {object} charEntry
 * @param {number} ts
 * @param {boolean} isAi
 */
function touchSession(charEntry, ts, isAi) {
    if (!Number.isFinite(ts) || ts <= 0) return;
    const sessions = charEntry.sessions;
    const last = sessions.length > 0 ? sessions[sessions.length - 1] : null;

    if (last && ts >= last[0] && ts - last[1] <= SESSION_GAP_MS) {
        last[1] = Math.max(last[1], ts);
        last[2] += 1;
        if (last.length < 4) {
            last[3] = isAi ? 1 : 0;
        } else if (isAi) {
            last[3] += 1;
        }
    } else if (!last || ts > last[1]) {
        sessions.push([ts, ts, 1, isAi ? 1 : 0]);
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
    bucket.aiHours[hourKey] = (bucket.aiHours[hourKey] || 0) + 1;

    touchSession(charEntry, ts, true);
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
    bucket.userHours[hourKey] = (bucket.userHours[hourKey] || 0) + 1;

    touchSession(charEntry, ts, false);
    saveStore();
}

/**
 * Persist aggregated history scan results for a character into Phase 2 parallel fields.
 * Never mutates Phase 1 live/daily/sessions data.
 * @param {string} avatar
 * @param {string} name
 * @param {object} scanResult
 */
export function saveCharacterScanResult(avatar, name, scanResult) {
    if (!avatar || !scanResult) return;

    const charEntry = ensureCharacter(avatar, name);
    const now = scanResult.scannedAt || Date.now();

    charEntry.scannedSummary = {
        effectiveFloors: toNonNegInt(scanResult.effectiveFloors),
        effectiveUserFloors: toNonNegInt(scanResult.effectiveUserFloors),
        effectiveAiFloors: toNonNegInt(scanResult.effectiveAiFloors),
        effectiveSwipes: toNonNegInt(scanResult.effectiveSwipes),
        totalRawFloors: toNonNegInt(scanResult.totalRawFloors),
        chatCount: toNonNegInt(scanResult.chatCount),
        branchCount: toNonNegInt(scanResult.branchCount),
        lastScannedAt: now,
        scanAlgoVersion: toNonNegInt(scanResult.scanAlgoVersion),
        includeHiddenMessages:
            typeof scanResult.includeHiddenMessages === 'boolean'
                ? scanResult.includeHiddenMessages
                : true,
    };

    charEntry.scannedDaily = scanResult.scannedDaily || {};
    charEntry.scannedUndated = {
        userTurns: toNonNegInt(scanResult.scannedUndated?.userTurns),
        normal: toNonNegInt(scanResult.scannedUndated?.normal),
        swipe: toNonNegInt(scanResult.scannedUndated?.swipe),
    };
    charEntry.scannedSessions = normalizeSessions(scanResult.scannedSessions || [], 'object');
    charEntry.branchTree = scanResult.branchTree || null;
    charEntry.fileManifest = normalizeFileManifest(scanResult.fileManifest || {});

    // Keep legacy scanned field synced
    charEntry.scanned = {
        effectiveFloors: charEntry.scannedSummary.effectiveFloors,
        effectiveUserFloors: charEntry.scannedSummary.effectiveUserFloors,
        effectiveAiFloors: charEntry.scannedSummary.effectiveAiFloors,
        effectiveSwipes: charEntry.scannedSummary.effectiveSwipes,
        chatCount: charEntry.scannedSummary.chatCount,
        lastScannedAt: now,
        branchTree: charEntry.branchTree,
    };

    saveStore();
}

/**
 * Update a character's manual calibration deltas (never overwritten by rescans or live events).
 * @param {string} avatar
 * @param {object} adjust
 */
export function setCharacterManualAdjust(avatar, adjust) {
    if (!avatar) return null;
    const charEntry = ensureCharacter(avatar);
    charEntry.manualAdjust = normalizeManualAdjust(adjust);
    saveStore();
    return charEntry.manualAdjust;
}

/**
 * Reset a character's manual calibration deltas back to 0.
 * @param {string} avatar
 */
export function resetCharacterManualAdjust(avatar) {
    if (!avatar) return null;
    const store = getStore();
    if (!store.characters[avatar]) return null;
    store.characters[avatar].manualAdjust = createEmptyManualAdjust();
    saveStore();
    return store.characters[avatar].manualAdjust;
}

/**
 * Persist lightweight diagnostics from the most recent scan run.
 * @param {{ scannedAt?: number, totalFiles: number, succeededFiles: number, failedFiles: Array<object>, fileDetails?: Array<object> }} diag
 */
export function saveScanDiagnostics(diag) {
    const store = getStore();
    store.lastScanDiagnostics = {
        scannedAt: toNonNegInt(diag?.scannedAt || Date.now()),
        totalFiles: toNonNegInt(diag?.totalFiles),
        succeededFiles: toNonNegInt(diag?.succeededFiles),
        failedFiles: Array.isArray(diag?.failedFiles)
            ? diag.failedFiles.slice(0, MAX_DIAGNOSTIC_ERRORS).map((f) => ({
                  avatar: String(f?.avatar || ''),
                  charName: String(f?.charName || ''),
                  fileName: String(f?.fileName || ''),
                  error: String(f?.error || ''),
              }))
            : [],
        fileDetails: Array.isArray(diag?.fileDetails)
            ? diag.fileDetails.slice(0, 200).map((f) => ({
                  avatar: String(f?.avatar || ''),
                  charName: String(f?.charName || ''),
                  fileName: String(f?.fileName || ''),
                  rawCount: toNonNegInt(f?.rawCount),
                  hiddenCount: toNonNegInt(f?.hiddenCount),
                  effectiveCount: toNonNegInt(f?.effectiveCount),
                  status: f?.status === 'error' ? 'error' : 'ok',
                  error: String(f?.error || ''),
              }))
            : [],
    };
    saveStore();
}

/**
 * Mark global full/incremental sync completion timestamp.
 * @param {number} [ts=Date.now()]
 */
export function markFullSyncCompleted(ts = Date.now()) {
    const store = getStore();
    store.lastFullSyncAt = ts;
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
 * Merge two sorted live session tuple arrays without double-counting overlapping intervals.
 * @param {Array<[number, number, number]>} localSessions
 * @param {Array<[number, number, number]>} incomingSessions
 */
function mergeLiveSessions(localSessions, incomingSessions) {
    const combined = normalizeSessions([...localSessions, ...incomingSessions], 'tuple');
    if (combined.length <= 1) return combined;

    const merged = [combined[0].slice()];
    for (let i = 1; i < combined.length; i++) {
        const [start, end, turns] = combined[i];
        const prev = merged[merged.length - 1];

        if (start <= prev[1]) {
            prev[1] = Math.max(prev[1], end);
            prev[2] = Math.max(prev[2], turns);
        } else if (start - prev[1] <= SESSION_GAP_MS) {
            prev[1] = end;
            prev[2] += turns;
        } else {
            merged.push([start, end, turns]);
        }
    }

    return merged.slice(-MAX_STORED_SESSIONS_PER_CHAR);
}

/**
 * Recompute sum of live daily buckets for a character to keep live counters consistent.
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
 * Backward compatible with Phase 1 and Phase 2 backups.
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

    const rawData = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    if (!rawData.characters || typeof rawData.characters !== 'object' || Array.isArray(rawData.characters)) {
        throw new Error('JSON 缺少有效的 characters 字段');
    }

    const incomingStore = normalizeStore(structuredClone(rawData));
    const store = getStore();

    let addedCharacters = 0;
    let mergedCharacters = 0;
    let mergedDays = 0;

    if (incomingStore.lastFullSyncAt > store.lastFullSyncAt) {
        store.lastFullSyncAt = incomingStore.lastFullSyncAt;
    }

    if (
        rawData.settings &&
        VALID_UI_THEMES.includes(rawData.settings.uiTheme) &&
        store.settings.uiTheme === 'auto'
    ) {
        store.settings.uiTheme = rawData.settings.uiTheme;
    }

    if (
        rawData.settings &&
        typeof rawData.settings.showWandEntry === 'boolean' &&
        store.settings.showWandEntry === true
    ) {
        store.settings.showWandEntry = rawData.settings.showWandEntry;
    }

    for (const [avatar, incoming] of Object.entries(incomingStore.characters)) {
        const existing = store.characters[avatar];
        if (!existing) {
            store.characters[avatar] = incoming;
            addedCharacters += 1;
            const daySet = new Set([
                ...Object.keys(incoming.daily),
                ...Object.keys(incoming.scannedDaily),
            ]);
            mergedDays += daySet.size;
            continue;
        }

        mergedCharacters += 1;

        // Keep newer display name
        const incomingLatest = Math.max(incoming.live.lastActiveAt, incoming.scannedSummary.lastScannedAt);
        const existingLatest = Math.max(existing.live.lastActiveAt, existing.scannedSummary.lastScannedAt);
        if (incoming.name && incomingLatest >= existingLatest) {
            existing.name = incoming.name;
        }

        // 1. Deduplicated live daily bucket merge (Math.max ensures idempotency)
        const touchedDays = new Set();
        for (const [dateKey, inBucket] of Object.entries(incoming.daily)) {
            touchedDays.add(dateKey);
            const locBucket = existing.daily[dateKey];
            if (!locBucket) {
                existing.daily[dateKey] = inBucket;
                continue;
            }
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

        // 2. Merge live sessions idempotently
        existing.sessions = mergeLiveSessions(existing.sessions, incoming.sessions);

        // 3. Reconcile live counters
        const dailySums = sumDailyBuckets(existing.daily);
        existing.live.normal = Math.max(existing.live.normal, incoming.live.normal, dailySums.normal);
        existing.live.swipe = Math.max(existing.live.swipe, incoming.live.swipe, dailySums.swipe);
        existing.live.regenerate = Math.max(existing.live.regenerate, incoming.live.regenerate, dailySums.regenerate);
        existing.live.continue = Math.max(existing.live.continue, incoming.live.continue, dailySums.continue);
        existing.live.userTurns = Math.max(existing.live.userTurns, incoming.live.userTurns, dailySums.userTurns);
        existing.live.lastActiveAt = Math.max(existing.live.lastActiveAt, incoming.live.lastActiveAt);

        // 4. Merge Phase 2 scan snapshot (prefer higher algo version, then fresher scan, then higher floors)
        const takeIncomingScan =
            incoming.scannedSummary.scanAlgoVersion > existing.scannedSummary.scanAlgoVersion ||
            (incoming.scannedSummary.scanAlgoVersion === existing.scannedSummary.scanAlgoVersion &&
                (incoming.scannedSummary.lastScannedAt > existing.scannedSummary.lastScannedAt ||
                    (incoming.scannedSummary.lastScannedAt === existing.scannedSummary.lastScannedAt &&
                        incoming.scannedSummary.effectiveFloors > existing.scannedSummary.effectiveFloors)));

        if (takeIncomingScan) {
            existing.scannedSummary = incoming.scannedSummary;
            existing.scannedDaily = incoming.scannedDaily;
            existing.scannedUndated = incoming.scannedUndated;
            existing.scannedSessions = incoming.scannedSessions;
            existing.branchTree = incoming.branchTree;
            existing.fileManifest = incoming.fileManifest;
            existing.scanned = incoming.scanned;
        }

        // 5. Preserve manual calibration adjustments (adopt incoming if local has none, or if incoming store is newer and has calibration)
        const incomingHasAdj = hasManualAdjustValues(incoming.manualAdjust);
        const existingHasAdj = hasManualAdjustValues(existing.manualAdjust);
        if (incomingHasAdj && (!existingHasAdj || incomingStore.updatedAt > store.updatedAt)) {
            existing.manualAdjust = normalizeManualAdjust(incoming.manualAdjust);
        }

        for (const dateKey of Object.keys(incoming.scannedDaily)) {
            touchedDays.add(dateKey);
        }
        mergedDays += touchedDays.size;
    }

    saveStore();
    return { addedCharacters, mergedCharacters, mergedDays };
}

/**
 * Clear all recorded ledger data (preserves user settings).
 */
export function clearLedgerData() {
    const store = getStore();
    store.characters = {};
    store.lastFullSyncAt = 0;
    store.lastScanDiagnostics = null;
    saveStore();
}

/**
 * Reset fallback store (for tests only).
 */
export function _resetFallbackStoreForTest() {
    fallbackStore = null;
}
