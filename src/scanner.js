/**
 * History scanner, cross-file branch deduplication, compressed Trie builder,
 * and rate-limited background incremental sync queue for st-ledger (Phase 2).
 */

import {
    getSettings,
    getStore,
    markFullSyncCompleted,
    saveCharacterScanResult,
    saveScanDiagnostics,
} from './storage.js';
import {
    SESSION_GAP_MS,
    fnv1aHash,
    getSTContext,
    normalizeText,
    parseSTDate,
    sleep,
    stripJsonlExt,
    toLocalDateKey,
    toLocalHourKey,
} from './utils.js';

export const SCANNER_PHASE = 2;
export const SCAN_ALGO_VERSION = 2;

const DEFAULT_LIST_DELAY_MS = 60;
const DEFAULT_CHAT_DELAY_MS = 80;
const AUTO_SCAN_DELAY_MS = 3000;

/** Global scan mutex & progress state */
const scanState = {
    running: false,
    cancelled: false,
    mode: null, // 'auto' | 'incremental' | 'force' | 'single'
    current: 0,
    total: 0,
    currentCharName: '',
    scannedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    lastCompletedAt: 0,
    lastSummary: null,
};

/** @type {Set<Function>} */
const progressListeners = new Set();

let autoScanTimer = null;

export function isScannerAvailable() {
    return true;
}

/**
 * Subscribe to scan state / progress updates.
 * @param {(state: object) => void} listener
 * @returns {() => void}
 */
export function onScanProgress(listener) {
    progressListeners.add(listener);
    return () => progressListeners.delete(listener);
}

/**
 * Return a snapshot of current scan state.
 */
export function getScanState() {
    return { ...scanState };
}

function emitProgress() {
    const snapshot = getScanState();
    for (const listener of progressListeners) {
        try {
            listener(snapshot);
        } catch (err) {
            console.error('[st-ledger] Scan progress listener error:', err);
        }
    }
}

/**
 * Request cancellation of the currently running scan.
 */
export function cancelScan() {
    if (!scanState.running) return;
    scanState.cancelled = true;
    emitProgress();
}

/**
 * Fetch all chat metadata items for a character from SillyTavern backend.
 * @param {string} avatar
 * @param {object} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function fetchCharacterChats(avatar, opts = {}) {
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    const headers = opts.headers || getRequestHeadersSafe();

    const response = await fetchImpl('/api/characters/chats', {
        method: 'POST',
        headers: {
            ...headers,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ avatar_url: avatar }),
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching chats for ${avatar}`);
    }

    const raw = await response.json();
    const list = Array.isArray(raw) ? raw : Object.values(raw || {});
    return list.filter((item) => item && typeof item === 'object' && item.file_name);
}

/**
 * Fetch messages for a single chat file from SillyTavern backend.
 * Automatically strips trailing .jsonl extension from file_name.
 * @param {string} charName
 * @param {string} avatar
 * @param {string} fileName
 * @param {object} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function fetchChatMessages(charName, avatar, fileName, opts = {}) {
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    const headers = opts.headers || getRequestHeadersSafe();
    const cleanFileName = stripJsonlExt(fileName);

    const response = await fetchImpl('/api/chats/get', {
        method: 'POST',
        headers: {
            ...headers,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            ch_name: charName,
            avatar_url: avatar,
            file_name: cleanFileName,
        }),
    });

    if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching chat ${cleanFileName}`);
    }

    const raw = await response.json();
    return Array.isArray(raw) ? raw : [];
}

function getRequestHeadersSafe() {
    const context = getSTContext();
    if (context && typeof context.getRequestHeaders === 'function') {
        return context.getRequestHeaders();
    }
    return {};
}

/**
 * Build normalized fileManifest map from /api/characters/chats response.
 * @param {Array<object>} chatList
 * @param {number} [scannedAt=Date.now()]
 */
export function buildFileManifest(chatList, scannedAt = Date.now()) {
    const manifest = {};
    for (const item of chatList) {
        if (!item?.file_name) continue;
        manifest[String(item.file_name)] = {
            fileSize: Number(item.file_size) || 0,
            lastMes: item.last_mes !== undefined && item.last_mes !== null ? String(item.last_mes) : '',
            scannedAt,
        };
    }
    return manifest;
}

/**
 * Determine whether a character's chat file list is completely unchanged
 * compared to the stored fileManifest AND was scanned with the current algorithm version.
 * @param {object} oldManifest
 * @param {object} newManifest
 * @param {number} lastScannedAt
 * @param {number} [storedAlgoVersion=0]
 * @returns {boolean}
 */
export function isManifestUnchanged(
    oldManifest,
    newManifest,
    lastScannedAt = 0,
    storedAlgoVersion = 0,
) {
    if (!lastScannedAt || lastScannedAt <= 0) return false;
    if ((Number(storedAlgoVersion) || 0) < SCAN_ALGO_VERSION) return false;

    const oldKeys = Object.keys(oldManifest || {});
    const newKeys = Object.keys(newManifest || {});
    if (oldKeys.length !== newKeys.length) return false;

    for (const key of newKeys) {
        const prev = oldManifest[key];
        const curr = newManifest[key];
        if (!prev) return false;
        if (Number(prev.fileSize) !== Number(curr.fileSize)) return false;
        if (String(prev.lastMes ?? '') !== String(curr.lastMes ?? '')) return false;
    }
    return true;
}

/**
 * Detect whether the first item of a /api/chats/get array is a SillyTavern metadata header.
 * @param {any} item
 * @returns {boolean}
 */
export function isChatMetadataHeader(item) {
    if (!item || typeof item !== 'object') return false;
    if ('mes' in item && typeof item.mes === 'string') return false;
    return (
        'chat_metadata' in item ||
        'user_name' in item ||
        'character_name' in item ||
        'create_date' in item
    );
}

/**
 * Build deduplicated sessions ({ start, end, turns }) from sorted epoch timestamps.
 * @param {number[]} timestamps
 * @returns {Array<{ start: number, end: number, turns: number }>}
 */
export function compressTimestampsToSessions(timestamps) {
    if (!Array.isArray(timestamps) || timestamps.length === 0) return [];
    const sorted = timestamps.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
    if (sorted.length === 0) return [];

    const sessions = [{ start: sorted[0], end: sorted[0], turns: 1 }];
    for (let i = 1; i < sorted.length; i++) {
        const ts = sorted[i];
        const cur = sessions[sessions.length - 1];
        if (ts - cur.end <= SESSION_GAP_MS) {
            cur.end = ts;
            cur.turns += 1;
        } else {
            sessions.push({ start: ts, end: ts, turns: 1 });
        }
    }
    return sessions;
}

/**
 * Build a collision-resistant full-text fingerprint anchored to floor index and role.
 * Never truncates message text, preventing collisions on shared status bar / template prefixes.
 * @param {number} floor
 * @param {boolean} isUser
 * @param {string} normText
 * @returns {string}
 */
export function buildMessageFingerprint(floor, isUser, normText) {
    const contentSig = `${normText.length}:${fnv1aHash(normText)}`;
    return fnv1aHash(`F${floor}|${isUser ? 'U' : 'A'}|${contentSig}`);
}

/**
 * Pure core analyzer: deduplicates messages & swipes strictly ACROSS branched chat files
 * (never deduplicating distinct floors within the same file), builds daily/hourly buckets,
 * sessions, and a compressed branch Trie.
 * All raw hashes remain strictly in memory and are discarded on return.
 *
 * @param {Array<{ fileName: string, lastMes?: string|number, messages: Array<object> }>} chatRecords
 * @returns {object}
 */
export function analyzeCharacterChats(chatRecords) {
    // Only contains fingerprints from PREVIOUSLY processed chat files (guarantees zero intra-file dedup)
    const seenAcrossFiles = new Set();
    const seenSwipesAcrossFiles = new Set();
    const dedupTimestamps = [];
    const scannedDaily = {};
    const scannedUndated = { userTurns: 0, normal: 0, swipe: 0 };

    let effectiveUserFloors = 0;
    let effectiveAiFloors = 0;
    let effectiveSwipes = 0;
    let totalRawFloors = 0;
    let maxLastActiveAt = 0;

    const chatSequences = [];

    function touchDaily(ts, field) {
        const dateKey = toLocalDateKey(ts);
        const hourKey = toLocalHourKey(ts);
        if (!scannedDaily[dateKey]) {
            scannedDaily[dateKey] = { userTurns: 0, normal: 0, swipe: 0, hours: {} };
        }
        scannedDaily[dateKey][field] += 1;
        scannedDaily[dateKey].hours[hourKey] = (scannedDaily[dateKey].hours[hourKey] || 0) + 1;
        dedupTimestamps.push(ts);
        if (ts > maxLastActiveAt) maxLastActiveAt = ts;
    }

    for (const record of chatRecords) {
        const rawMessages = Array.isArray(record.messages) ? record.messages : [];
        if (rawMessages.length === 0) continue;

        let startIdx = 0;
        if (isChatMetadataHeader(rawMessages[0])) {
            startIdx = 1;
        }

        const cleaned = [];
        for (let i = startIdx; i < rawMessages.length; i++) {
            const msg = rawMessages[i];
            if (!msg || typeof msg !== 'object') continue;
            if (msg.is_system === true) continue;
            const hasMes = typeof msg.mes === 'string';
            const hasSwipes = Array.isArray(msg.swipes) && msg.swipes.length > 0;
            if (!hasMes && !hasSwipes) continue;
            cleaned.push(msg);
        }

        if (cleaned.length === 0) continue;

        const hasGreeting = !cleaned[0].is_user;
        const sequence = [];
        const fileMessageFps = [];
        const fileSwipeFps = [];
        let chatLastTs = parseSTDate(record.lastMes) || 0;
        let chatNonGreetingFloors = 0;

        for (let idx = 0; idx < cleaned.length; idx++) {
            const msg = cleaned[idx];
            const isGreeting = hasGreeting && idx === 0;
            const floor = hasGreeting ? idx : idx + 1;
            const isUser = Boolean(msg.is_user);

            const parsedTs = parseSTDate(msg.send_date);
            if (parsedTs && parsedTs > chatLastTs) {
                chatLastTs = parsedTs;
            }

            // Use swipes[0] when available so selecting a different swipe on an ancestor doesn't fracture shared parent fingerprints
            const baseText =
                !isUser && Array.isArray(msg.swipes) && msg.swipes.length > 0 && typeof msg.swipes[0] === 'string'
                    ? msg.swipes[0]
                    : msg.mes || '';
            const normText = normalizeText(baseText);
            const fp = buildMessageFingerprint(floor, isUser, normText);

            const preview = normText.length > 28 ? `${normText.slice(0, 28)}…` : normText;
            sequence.push({
                fp,
                floor,
                isUser,
                isGreeting,
                preview,
                ts: parsedTs || 0,
            });

            if (isGreeting) {
                // Keep F0 as Trie root, but do not count preset greeting as an AI generation
                continue;
            }

            totalRawFloors += 1;
            chatNonGreetingFloors += 1;
            fileMessageFps.push(fp);

            // Strictly cross-file deduplication: only skip if already seen in an EARLIER file
            if (!seenAcrossFiles.has(fp)) {
                if (isUser) {
                    effectiveUserFloors += 1;
                    if (parsedTs) {
                        touchDaily(parsedTs, 'userTurns');
                    } else {
                        scannedUndated.userTurns += 1;
                    }
                } else {
                    effectiveAiFloors += 1;
                    if (parsedTs) {
                        touchDaily(parsedTs, 'normal');
                    } else {
                        scannedUndated.normal += 1;
                    }
                }
            }

            // Deduplicate swipes (index 1..n-1) on non-greeting AI messages using full text + length + floor
            if (!isUser && Array.isArray(msg.swipes) && msg.swipes.length > 1) {
                const seenInThisMsg = new Set();
                for (let sIdx = 1; sIdx < msg.swipes.length; sIdx++) {
                    const swipeText = normalizeText(msg.swipes[sIdx]);
                    if (!swipeText) continue;
                    const swipeSig = `${swipeText.length}:${fnv1aHash(swipeText)}`;
                    const swipeFp = fnv1aHash(`F${floor}|S|${swipeSig}`);
                    if (seenInThisMsg.has(swipeFp) || seenSwipesAcrossFiles.has(swipeFp)) continue;
                    seenInThisMsg.add(swipeFp);
                    fileSwipeFps.push(swipeFp);
                    effectiveSwipes += 1;

                    const swipeInfoTs = parseSTDate(msg.swipe_info?.[sIdx]?.send_date);
                    const effectiveSwipeTs = swipeInfoTs || parsedTs;
                    if (effectiveSwipeTs) {
                        touchDaily(effectiveSwipeTs, 'swipe');
                    } else {
                        scannedUndated.swipe += 1;
                    }
                }
            }
        }

        // Commit this file's fingerprints into cross-file sets AFTER processing the entire file
        for (const fp of fileMessageFps) seenAcrossFiles.add(fp);
        for (const sfp of fileSwipeFps) seenSwipesAcrossFiles.add(sfp);

        if (chatLastTs > maxLastActiveAt) {
            maxLastActiveAt = chatLastTs;
        }

        chatSequences.push({
            fileName: stripJsonlExt(record.fileName),
            lastActiveAt: chatLastTs,
            totalFloors: chatNonGreetingFloors,
            sequence,
        });
    }

    const effectiveFloors = effectiveUserFloors + effectiveAiFloors;
    const branchTree = buildCompressedBranchTree(chatSequences, totalRawFloors, effectiveFloors);
    const scannedSessions = compressTimestampsToSessions(dedupTimestamps);

    return {
        effectiveFloors,
        effectiveUserFloors,
        effectiveAiFloors,
        effectiveSwipes,
        totalRawFloors,
        chatCount: chatRecords.length,
        branchCount: branchTree.stats.branchPoints,
        lastActiveAt: maxLastActiveAt,
        scannedDaily,
        scannedUndated,
        scannedSessions,
        branchTree,
    };
}

/**
 * Build a Prefix Tree (Trie) from chat fingerprint sequences and compress
 * unbranched linear paths into compact floor-range nodes.
 * @param {Array<{ fileName: string, lastActiveAt: number, totalFloors: number, sequence: Array<object> }>} chatSequences
 * @param {number} totalRawFloors
 * @param {number} effectiveFloors
 */
export function buildCompressedBranchTree(chatSequences, totalRawFloors = 0, effectiveFloors = 0) {
    const root = {
        children: new Map(),
        files: new Set(),
    };

    const fileMeta = new Map();

    for (const chat of chatSequences) {
        if (!chat.sequence || chat.sequence.length === 0) continue;
        fileMeta.set(chat.fileName, {
            fileName: chat.fileName,
            lastActiveAt: chat.lastActiveAt || 0,
            totalFloors: chat.totalFloors || 0,
        });

        let cursor = root;
        cursor.files.add(chat.fileName);

        for (const step of chat.sequence) {
            let child = cursor.children.get(step.fp);
            if (!child) {
                child = {
                    fp: step.fp,
                    floor: step.floor,
                    isUser: step.isUser,
                    isGreeting: step.isGreeting,
                    preview: step.preview,
                    ts: step.ts,
                    files: new Set(),
                    endedFiles: [],
                    children: new Map(),
                };
                cursor.children.set(step.fp, child);
            }
            child.files.add(chat.fileName);
            if (step.ts > child.ts) child.ts = step.ts;
            cursor = child;
        }
        cursor.endedFiles.push(chat.fileName);
    }

    let branchPoints = 0;

    function compressNode(startNode) {
        let cur = startNode;
        let nonGreetingCount = startNode.isGreeting ? 0 : 1;

        // Compress while there is exactly 1 child with the exact same file set and no chat ends here
        while (
            cur.children.size === 1 &&
            cur.endedFiles.length === 0
        ) {
            const next = cur.children.values().next().value;
            if (next.files.size !== cur.files.size) break;
            cur = next;
            if (!cur.isGreeting) nonGreetingCount += 1;
        }

        const childSegments = [];
        for (const child of cur.children.values()) {
            childSegments.push(compressNode(child));
        }

        // Sort children: deepest / most recently active first so main trunk surfaces naturally
        childSegments.sort(
            (a, b) =>
                b.fileCount - a.fileCount ||
                b.totalFloors - a.totalFloors ||
                b.lastActiveAt - a.lastActiveAt,
        );

        const isBranchPoint =
            childSegments.length > 1 || (childSegments.length === 1 && cur.endedFiles.length > 0);
        if (isBranchPoint) {
            branchPoints += 1;
        }

        // Compute subtree lastActiveAt & max totalFloors from participating files
        let lastActiveAt = cur.ts || 0;
        let maxTotalFloors = cur.floor;
        for (const fName of startNode.files) {
            const meta = fileMeta.get(fName);
            if (!meta) continue;
            if (meta.lastActiveAt > lastActiveAt) lastActiveAt = meta.lastActiveAt;
            if (meta.totalFloors > maxTotalFloors) maxTotalFloors = meta.totalFloors;
        }

        const isLeaf = childSegments.length === 0;
        const segmentFiles = isLeaf
            ? Array.from(cur.files)
            : cur.endedFiles.length > 0
              ? cur.endedFiles.slice()
              : [];

        return {
            startFloor: startNode.floor,
            endFloor: cur.floor,
            netDepth: nonGreetingCount,
            isGreetingOnly: startNode.isGreeting && cur.isGreeting,
            preview: cur.preview || startNode.preview || '',
            fileCount: startNode.files.size,
            files: segmentFiles,
            endedFiles: cur.endedFiles.slice(),
            totalFloors: maxTotalFloors,
            lastActiveAt,
            isBranchPoint,
            children: childSegments,
        };
    }

    const roots = [];
    for (const child of root.children.values()) {
        roots.push(compressNode(child));
    }

    roots.sort(
        (a, b) =>
            b.fileCount - a.fileCount ||
            b.totalFloors - a.totalFloors ||
            b.lastActiveAt - a.lastActiveAt,
    );

    if (roots.length > 1) {
        branchPoints += 1;
    }

    return {
        roots,
        stats: {
            chatCount: chatSequences.length,
            effectiveFloors,
            totalRawFloors,
            savedFloors: Math.max(0, totalRawFloors - effectiveFloors),
            branchPoints,
        },
    };
}

/**
 * Scan a single character with optional incremental manifest skip and per-file error diagnostics.
 * @param {{ avatar: string, name: string }} character
 * @param {object} [opts]
 * @returns {Promise<{ skipped: boolean, avatar: string, totalFiles?: number, succeededFiles?: number, failedFiles?: Array<object>, result?: object }>}
 */
export async function scanSingleCharacter(character, opts = {}) {
    const {
        force = false,
        chatDelayMs = DEFAULT_CHAT_DELAY_MS,
        fetchImpl = globalThis.fetch,
        headers = getRequestHeadersSafe(),
        checkCancelled = () => false,
    } = opts;

    const avatar = character?.avatar;
    const name = character?.name || avatar;
    if (!avatar) return { skipped: true, avatar: '', totalFiles: 0, succeededFiles: 0, failedFiles: [] };

    const chatList = await fetchCharacterChats(avatar, { fetchImpl, headers });
    const now = Date.now();
    const nextManifest = buildFileManifest(chatList, now);

    const store = getStore();
    const existing = store.characters[avatar];
    const oldManifest = existing?.fileManifest || {};
    const lastScannedAt = existing?.scannedSummary?.lastScannedAt || 0;
    const storedAlgoVersion = existing?.scannedSummary?.scanAlgoVersion || 0;

    if (!force && isManifestUnchanged(oldManifest, nextManifest, lastScannedAt, storedAlgoVersion)) {
        return {
            skipped: true,
            avatar,
            totalFiles: chatList.length,
            succeededFiles: chatList.length,
            failedFiles: [],
        };
    }

    const chatRecords = [];
    const failedFiles = [];
    const succeededManifest = {};

    for (let i = 0; i < chatList.length; i++) {
        if (checkCancelled()) {
            return {
                skipped: true,
                cancelled: true,
                avatar,
                totalFiles: chatList.length,
                succeededFiles: chatRecords.length,
                failedFiles,
            };
        }
        const item = chatList[i];
        try {
            const messages = await fetchChatMessages(name, avatar, item.file_name, {
                fetchImpl,
                headers,
            });
            chatRecords.push({
                fileName: item.file_name,
                lastMes: item.last_mes,
                messages,
            });
            succeededManifest[String(item.file_name)] = nextManifest[String(item.file_name)];
        } catch (err) {
            const reason = err?.message || String(err);
            console.warn(`[st-ledger] Failed fetching chat "${item.file_name}" for ${avatar}:`, reason);
            failedFiles.push({
                avatar,
                charName: name,
                fileName: String(item.file_name),
                error: reason,
            });
        }

        if (chatDelayMs > 0 && i < chatList.length - 1) {
            await sleep(chatDelayMs);
        }
    }

    if (checkCancelled()) {
        return {
            skipped: true,
            cancelled: true,
            avatar,
            totalFiles: chatList.length,
            succeededFiles: chatRecords.length,
            failedFiles,
        };
    }

    const analyzed = analyzeCharacterChats(chatRecords);
    const payload = {
        ...analyzed,
        scannedAt: now,
        scanAlgoVersion: SCAN_ALGO_VERSION,
        // Only record successfully fetched files in manifest so failed files retry on next incremental scan
        fileManifest: succeededManifest,
    };

    saveCharacterScanResult(avatar, name, payload);
    return {
        skipped: false,
        avatar,
        totalFiles: chatList.length,
        succeededFiles: chatRecords.length,
        failedFiles,
        result: payload,
    };
}

/**
 * Scan the currently active character (or a specified character object) with global mutex protection.
 * @param {{ avatar: string, name: string } | null} [targetCharacter]
 * @param {object} [opts]
 */
export async function scanCharacterWithLock(targetCharacter = null, opts = {}) {
    if (scanState.running) {
        return { busy: true };
    }

    const char = targetCharacter || resolveCurrentContextCharacter();
    if (!char || !char.avatar) {
        throw new Error('未找到当前选中的角色');
    }

    scanState.running = true;
    scanState.cancelled = false;
    scanState.mode = 'single';
    scanState.current = 1;
    scanState.total = 1;
    scanState.currentCharName = char.name || char.avatar;
    scanState.scannedCount = 0;
    scanState.skippedCount = 0;
    scanState.errorCount = 0;
    emitProgress();

    try {
        const res = await scanSingleCharacter(char, {
            force: opts.force ?? true,
            chatDelayMs: opts.chatDelayMs ?? DEFAULT_CHAT_DELAY_MS,
            fetchImpl: opts.fetchImpl,
            headers: opts.headers,
            checkCancelled: () => scanState.cancelled,
        });
        if (res.skipped) {
            scanState.skippedCount = 1;
        } else {
            scanState.scannedCount = 1;
        }
        const failedFiles = res.failedFiles || [];
        scanState.errorCount = failedFiles.length;
        saveScanDiagnostics({
            scannedAt: Date.now(),
            totalFiles: res.totalFiles || 0,
            succeededFiles: res.succeededFiles || 0,
            failedFiles,
        });
        scanState.lastCompletedAt = Date.now();
        scanState.lastSummary = res;
        return res;
    } catch (err) {
        scanState.errorCount = 1;
        saveScanDiagnostics({
            scannedAt: Date.now(),
            totalFiles: 0,
            succeededFiles: 0,
            failedFiles: [
                {
                    avatar: char.avatar,
                    charName: char.name || char.avatar,
                    fileName: '(聊天列表)',
                    error: err?.message || String(err),
                },
            ],
        });
        throw err;
    } finally {
        scanState.running = false;
        scanState.currentCharName = '';
        emitProgress();
    }
}

/**
 * Scan all characters serially with polite rate limiting, incremental manifest skip,
 * global mutex protection, per-file diagnostics, and cancellation support.
 * @param {object} [opts]
 */
export async function scanAllCharacters(opts = {}) {
    if (scanState.running) {
        return { busy: true };
    }

    const {
        force = false,
        isAuto = false,
        listDelayMs = DEFAULT_LIST_DELAY_MS,
        chatDelayMs = DEFAULT_CHAT_DELAY_MS,
        fetchImpl = globalThis.fetch,
        headers = getRequestHeadersSafe(),
        characters: explicitCharacters = null,
    } = opts;

    const context = getSTContext();
    const rawChars = Array.isArray(explicitCharacters)
        ? explicitCharacters
        : Array.isArray(context?.characters)
          ? context.characters
          : [];

    const validChars = rawChars.filter((c) => c && c.avatar);

    scanState.running = true;
    scanState.cancelled = false;
    scanState.mode = isAuto ? 'auto' : force ? 'force' : 'incremental';
    scanState.current = 0;
    scanState.total = validChars.length;
    scanState.currentCharName = '';
    scanState.scannedCount = 0;
    scanState.skippedCount = 0;
    scanState.errorCount = 0;
    emitProgress();

    let totalFiles = 0;
    let succeededFiles = 0;
    const allFailedFiles = [];

    try {
        for (let i = 0; i < validChars.length; i++) {
            if (scanState.cancelled) break;

            const char = validChars[i];
            scanState.current = i + 1;
            scanState.currentCharName = char.name || char.avatar;
            emitProgress();

            try {
                const res = await scanSingleCharacter(char, {
                    force,
                    chatDelayMs,
                    fetchImpl,
                    headers,
                    checkCancelled: () => scanState.cancelled,
                });
                if (res.cancelled) break;
                totalFiles += res.totalFiles || 0;
                succeededFiles += res.succeededFiles || 0;
                if (Array.isArray(res.failedFiles) && res.failedFiles.length > 0) {
                    allFailedFiles.push(...res.failedFiles);
                    scanState.errorCount += res.failedFiles.length;
                }
                if (res.skipped) {
                    scanState.skippedCount += 1;
                } else {
                    scanState.scannedCount += 1;
                }
            } catch (err) {
                const reason = err?.message || String(err);
                scanState.errorCount += 1;
                allFailedFiles.push({
                    avatar: char.avatar,
                    charName: char.name || char.avatar,
                    fileName: '(聊天列表)',
                    error: reason,
                });
                console.warn(`[st-ledger] Failed scanning ${char.avatar}:`, reason);
            }

            if (listDelayMs > 0 && i < validChars.length - 1 && !scanState.cancelled) {
                await sleep(listDelayMs);
            }
        }

        const completedAt = Date.now();
        saveScanDiagnostics({
            scannedAt: completedAt,
            totalFiles,
            succeededFiles,
            failedFiles: allFailedFiles,
        });

        if (!scanState.cancelled) {
            scanState.lastCompletedAt = completedAt;
            markFullSyncCompleted(completedAt);
        }

        const summary = {
            cancelled: scanState.cancelled,
            total: validChars.length,
            scannedCount: scanState.scannedCount,
            skippedCount: scanState.skippedCount,
            errorCount: scanState.errorCount,
            totalFiles,
            succeededFiles,
            failedFiles: allFailedFiles,
            completedAt,
        };
        scanState.lastSummary = summary;
        return summary;
    } finally {
        scanState.running = false;
        scanState.currentCharName = '';
        emitProgress();
    }
}

/**
 * Schedule automatic background incremental sync after APP_READY (default 3000ms delay).
 * @param {number} [delayMs=AUTO_SCAN_DELAY_MS]
 */
export function scheduleAutoScan(delayMs = AUTO_SCAN_DELAY_MS) {
    if (autoScanTimer) return;
    const settings = getSettings();
    if (!settings.autoScanOnStartup) return;

    autoScanTimer = setTimeout(() => {
        autoScanTimer = null;
        if (!getSettings().autoScanOnStartup) return;
        scanAllCharacters({ force: false, isAuto: true }).catch((err) => {
            console.warn('[st-ledger] Background auto-scan error:', err);
        });
    }, delayMs);
}

/**
 * Resolve the currently active character from SillyTavern context.
 */
export function resolveCurrentContextCharacter() {
    const context = getSTContext();
    if (!context || !Array.isArray(context.characters)) return null;
    const chid = context.characterId;
    if (chid === undefined || chid === null || chid === '') return null;
    const char = context.characters[chid];
    if (char && char.avatar) {
        return { avatar: char.avatar, name: char.name || char.avatar };
    }
    return null;
}
