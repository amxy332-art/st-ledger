import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import {
    buildHeatmapMatrix,
    buildHourlyDistribution,
    computeMergedCharacterSummary,
    computeStreaks,
    computeTimeAnalytics,
    getMergedCharacterSummaries,
    mergeSessionIntervals,
} from '../src/analytics.js';
import {
    SCAN_ALGO_VERSION,
    analyzeCharacterChats,
    scanAllCharacters,
    scanSingleCharacter,
} from '../src/scanner.js';
import {
    POSTER_SCALE,
    POSTER_THEMES,
    POSTER_THEME_LIST,
    POSTER_WIDTH,
    buildPosterFileName,
    buildSharePayload,
    buildTavernPosterTheme,
    computePosterLayout,
    derivePersonaTags,
    getPosterTheme,
    renderSharePoster,
    scaleHourlyValue,
    selectAdaptiveHeatmapWindow,
    wrapTextLines,
} from '../src/share.js';
import {
    _resetFallbackStoreForTest,
    clearLedgerData,
    exportLedgerData,
    getSettings,
    getStore,
    importLedgerData,
    recordGeneration,
    recordUserMessage,
    resetCharacterManualAdjust,
    saveCharacterScanResult,
    setCharacterManualAdjust,
    updateSettings,
} from '../src/storage.js';
import {
    detectTavernColorScheme,
    resolveEffectiveUiTheme,
    syncWandMenuEntry,
} from '../src/ui.js';
import {
    deriveAdaptiveThemeTokens,
    getContrastRatio,
    parseCssColor,
    parseSTDate,
    rgbToHsl,
    stripJsonlExt,
    toLocalDateKey,
} from '../src/utils.js';

function setupMockSTContext(characters = []) {
    let saveCount = 0;
    const mockContext = {
        extensionSettings: {},
        saveSettingsDebounced: () => {
            saveCount += 1;
        },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'test-token' }),
        characters,
        characterId: 0,
    };
    globalThis.SillyTavern = { getContext: () => mockContext };
    _resetFallbackStoreForTest();
    return { mockContext, getSaveCount: () => saveCount };
}

test('1. SillyTavern date parser handles timestamps, ISO, no-space am/pm, ST @-format, and invalid dates', () => {
    // Unix ms
    const tsMs = Date.UTC(2026, 11, 20, 14, 30, 0);
    assert.equal(parseSTDate(tsMs), tsMs);
    assert.equal(parseSTDate(String(tsMs)), tsMs);

    // Unix seconds
    const tsSec = Math.floor(tsMs / 1000);
    assert.equal(parseSTDate(tsSec), tsSec * 1000);

    // ISO 8601
    assert.equal(parseSTDate('2026-12-20T14:30:00.000Z'), tsMs);

    // SillyTavern localized format without space before am/pm
    const pmTs = parseSTDate('December 20, 2026 2:30pm');
    assert.ok(pmTs !== null, 'Should parse "December 20, 2026 2:30pm"');
    const pmDate = new Date(pmTs);
    assert.equal(pmDate.getFullYear(), 2026);
    assert.equal(pmDate.getMonth(), 11);
    assert.equal(pmDate.getDate(), 20);
    assert.equal(pmDate.getHours(), 14);
    assert.equal(pmDate.getMinutes(), 30);

    const amTs = parseSTDate('January 1, 2026 12:05am');
    assert.ok(amTs !== null, 'Should parse midnight 12:05am');
    assert.equal(new Date(amTs).getHours(), 0);
    assert.equal(new Date(amTs).getMinutes(), 5);

    // SillyTavern @ format
    const atTs = parseSTDate('2026-12-20 @14h 30m 05s 123ms');
    assert.ok(atTs !== null);
    assert.equal(new Date(atTs).getHours(), 14);
    assert.equal(new Date(atTs).getSeconds(), 5);

    // Invalid / empty dates return null
    assert.equal(parseSTDate(''), null);
    assert.equal(parseSTDate(null), null);
    assert.equal(parseSTDate(undefined), null);
    assert.equal(parseSTDate('not-a-date'), null);
    assert.equal(parseSTDate(0), null);

    // .jsonl stripper
    assert.equal(stripJsonlExt('Alice - 2026-12-20.jsonl'), 'Alice - 2026-12-20');
    assert.equal(stripJsonlExt('Alice - 2026-12-20.JSONL'), 'Alice - 2026-12-20');
    assert.equal(stripJsonlExt('Alice - 2026-12-20'), 'Alice - 2026-12-20');
});

test('2. Cross-file branch deduplication, swipe dedup, undated routing, and compressed Trie', () => {
    const baseMs = new Date(2026, 11, 20, 10, 0, 0).getTime();

    const makeHeader = () => ({
        user_name: 'User',
        character_name: 'Alice',
        chat_metadata: { integrity: 'abc' },
    });

    const greeting = {
        is_user: false,
        send_date: 'December 20, 2026 10:00am',
        mes: 'Hello traveler, welcome to the tavern!',
        swipes: ['Hello traveler, welcome to the tavern!', 'Alternate preset greeting'],
    };

    const systemMsg = {
        is_user: false,
        is_system: true,
        extra: { type: 'system' },
        send_date: 'December 20, 2026 10:01am',
        mes: '[System note]',
    };

    // Build 20 main floors (F1..F20): odd = user, even = AI
    const mainFloors = [];
    for (let f = 1; f <= 20; f++) {
        const isUser = f % 2 === 1;
        const ts = baseMs + f * 60_000;
        const msg = {
            is_user: isUser,
            send_date: f === 19 ? 'invalid-date' : ts, // F19 intentionally undated
            mes: `${isUser ? 'User' : 'AI'} main floor ${f}`,
        };
        // F6 (AI) has 2 extra swipes shared across all 3 files
        if (f === 6) {
            msg.swipes = [
                'AI main floor 6',
                'AI main floor 6 swipe alt 1',
                'AI main floor 6 swipe alt 2',
            ];
            msg.swipe_info = [
                { send_date: ts },
                { send_date: ts + 10_000 },
                { send_date: ts + 20_000 },
            ];
        }
        mainFloors.push(msg);
    }

    // Branch A forks after F10 (shares F1..F10, adds 1 new swipe on F10, plus 4 new floors F11..F14)
    const branchAFloors = mainFloors.slice(0, 10).map((m) => structuredClone(m));
    branchAFloors[9].swipes = ['AI main floor 10', 'Branch A unique swipe on F10'];
    branchAFloors[9].swipe_info = [
        { send_date: baseMs + 10 * 60_000 },
        { send_date: baseMs + 10 * 60_000 + 15_000 },
    ];
    for (let f = 11; f <= 14; f++) {
        const isUser = f % 2 === 1;
        branchAFloors.push({
            is_user: isUser,
            send_date: baseMs + (100 + f) * 60_000,
            mes: `Branch A floor ${f}`,
        });
    }

    // Branch B forks after F15 (shares F1..F15, plus 3 new floors F16..F18 with 1 swipe on F16)
    const branchBFloors = mainFloors.slice(0, 15).map((m) => structuredClone(m));
    for (let f = 16; f <= 18; f++) {
        const isUser = f % 2 === 1;
        const ts = baseMs + (200 + f) * 60_000;
        const msg = {
            is_user: isUser,
            send_date: ts,
            mes: `Branch B floor ${f}`,
        };
        if (f === 16) {
            msg.swipes = ['Branch B floor 16', 'Branch B unique swipe on F16'];
            msg.swipe_info = [{ send_date: ts }, { send_date: ts + 5_000 }];
        }
        branchBFloors.push(msg);
    }

    const result = analyzeCharacterChats([
        { fileName: 'main.jsonl', messages: [makeHeader(), greeting, systemMsg, ...mainFloors] },
        { fileName: 'branch_a.jsonl', messages: [makeHeader(), greeting, ...branchAFloors] },
        { fileName: 'branch_b.jsonl', messages: [makeHeader(), greeting, ...branchBFloors] },
    ]);

    // Total raw non-greeting floors = 20 + 14 + 18 = 52
    assert.equal(result.totalRawFloors, 52);
    // Deduplicated effective floors = 20 + 4 + 3 = 27 (greeting F0 & system msg excluded)
    assert.equal(result.effectiveFloors, 27);
    assert.equal(result.effectiveUserFloors, 13); // 10 (main) + 2 (F11,F13) + 1 (F17)
    assert.equal(result.effectiveAiFloors, 14); // 10 (main) + 2 (F12,F14) + 2 (F16,F18)

    // Swipes: 2 shared on F6 (counted once!) + 1 on F10 (Branch A) + 1 on F16 (Branch B) = 4
    // Preset alternate greeting swipe on F0 must NOT be counted
    assert.equal(result.effectiveSwipes, 4);

    // Undated F19 (user) goes to scannedUndated, not daily buckets
    assert.equal(result.scannedUndated.userTurns, 1);
    assert.equal(result.scannedUndated.normal, 0);

    // Compressed Branch Trie checks
    const tree = result.branchTree;
    assert.equal(tree.stats.chatCount, 3);
    assert.equal(tree.stats.effectiveFloors, 27);
    assert.equal(tree.stats.savedFloors, 25);
    assert.equal(tree.stats.branchPoints, 2); // Fork at F10 and fork at F15

    // Root compressed segment: F0..F10 shared by all 3 files
    assert.equal(tree.roots.length, 1);
    const rootSeg = tree.roots[0];
    assert.equal(rootSeg.startFloor, 0);
    assert.equal(rootSeg.endFloor, 10);
    assert.equal(rootSeg.fileCount, 3);
    assert.equal(rootSeg.children.length, 2);

    // Child 1: F11..F15 shared by main & branch_b
    const midSeg = rootSeg.children.find((c) => c.fileCount === 2);
    assert.ok(midSeg);
    assert.equal(midSeg.startFloor, 11);
    assert.equal(midSeg.endFloor, 15);
    assert.equal(midSeg.netDepth, 5);
    assert.equal(midSeg.children.length, 2);

    // Child 2: F11..F14 leaf for branch_a
    const branchASeg = rootSeg.children.find((c) => c.fileCount === 1);
    assert.ok(branchASeg);
    assert.equal(branchASeg.startFloor, 11);
    assert.equal(branchASeg.endFloor, 14);
    assert.equal(branchASeg.netDepth, 4);
    assert.deepEqual(branchASeg.files, ['branch_a']);
});

test('3. Dual-track anti-overlap merge, deletion protection, idempotency, and Phase 1 backup compatibility', () => {
    setupMockSTContext([{ avatar: 'Alice.png', name: 'Alice' }]);

    const todayTs = new Date(2026, 11, 26, 15, 0, 0).getTime();
    const todayKey = toLocalDateKey(todayTs);

    // Record live events: 5 normal, 2 swipe, 1 regenerate, 1 continue, 5 userTurns
    for (let i = 0; i < 5; i++) {
        recordUserMessage('Alice.png', 'Alice', todayTs + i * 60_000);
        recordGeneration('Alice.png', 'Alice', 'normal', todayTs + i * 60_000 + 5_000);
    }
    recordGeneration('Alice.png', 'Alice', 'swipe', todayTs + 30_000);
    recordGeneration('Alice.png', 'Alice', 'swipe', todayTs + 40_000);
    recordGeneration('Alice.png', 'Alice', 'regenerate', todayTs + 50_000);
    recordGeneration('Alice.png', 'Alice', 'continue', todayTs + 60_000);

    // Simulate user deleted 2 turns in ST before scan (scanned only sees 3 normal, 3 userTurns today, plus 4 older turns yesterday)
    const scanResult = {
        effectiveFloors: 14,
        effectiveUserFloors: 7,
        effectiveAiFloors: 7,
        effectiveSwipes: 1,
        totalRawFloors: 14,
        chatCount: 1,
        branchCount: 0,
        scannedAt: todayTs + 120_000,
        scannedDaily: {
            [todayKey]: { userTurns: 3, normal: 3, swipe: 1, hours: { '15': 7 } },
            '2026-12-25': { userTurns: 4, normal: 4, swipe: 0, hours: { '20': 8 } },
        },
        scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
        scannedSessions: [{ start: todayTs, end: todayTs + 180_000, turns: 7 }],
        branchTree: { roots: [], stats: { chatCount: 1, effectiveFloors: 14, totalRawFloors: 14, savedFloors: 0, branchPoints: 0 } },
        fileManifest: { 'chat1.jsonl': { fileSize: 1000, lastMes: '2026-12-26', scannedAt: todayTs } },
    };

    // Save scan multiple times to verify idempotency
    saveCharacterScanResult('Alice.png', 'Alice', scanResult);
    saveCharacterScanResult('Alice.png', 'Alice', scanResult);
    saveCharacterScanResult('Alice.png', 'Alice', scanResult);

    const summaries = getMergedCharacterSummaries();
    assert.equal(summaries.length, 1);
    const alice = summaries[0];

    // Today keeps live 5 normal & 5 userTurns (deletion protected!), plus yesterday's 4 normal & 4 userTurns = 9
    assert.equal(alice.normal, 9);
    assert.equal(alice.userTurns, 9);
    assert.equal(alice.swipe, 2); // Math.max(live 2, scan 1) = 2
    assert.equal(alice.regenerate, 1);
    assert.equal(alice.continue, 1);
    assert.equal(alice.totalGenerations, 13);
    assert.equal(alice.effectiveFloors, 14);

    // Verify safe rerollRate when normal === 0
    const zeroNormalChar = computeMergedCharacterSummary({
        avatar: 'Zero.png',
        name: 'Zero',
        live: { normal: 0, swipe: 3, regenerate: 1, continue: 0, userTurns: 1, lastActiveAt: todayTs },
        daily: {},
        scannedDaily: {},
        scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
        scannedSummary: { lastScannedAt: 0 },
    });
    assert.equal(zeroNormalChar.rerollRate, null);

    // Verify Phase 1 JSON backup imports cleanly into Phase 2 store without duplication
    const phase1Backup = {
        meta: { app: 'st-ledger', schemaVersion: 1, exportedAt: todayTs },
        data: {
            schemaVersion: 1,
            characters: {
                'Bob.png': {
                    avatar: 'Bob.png',
                    name: 'Bob',
                    live: { normal: 2, swipe: 1, regenerate: 0, continue: 0, userTurns: 2, lastActiveAt: todayTs },
                    daily: {
                        '2026-12-24': { normal: 2, swipe: 1, regenerate: 0, continue: 0, userTurns: 2, scannedTurns: 0, hours: { '11': 5 } },
                    },
                    sessions: [[todayTs - 10000, todayTs, 5]],
                },
            },
        },
    };
    const importRes = importLedgerData(JSON.stringify(phase1Backup));
    assert.equal(importRes.addedCharacters, 1);
    const exported = exportLedgerData();
    assert.equal(exported.meta.schemaVersion, 2);
    // Re-importing our own export is idempotent
    importLedgerData(exported);
    const aliceAfter = getMergedCharacterSummaries().find((r) => r.avatar === 'Alice.png');
    assert.equal(aliceAfter.totalGenerations, 13);

    clearLedgerData();
    assert.equal(Object.keys(getStore().characters).length, 0);
});

test('4. Incremental manifest skip avoids /api/chats/get until file_size or last_mes changes', async () => {
    const chars = [{ avatar: 'Alice.png', name: 'Alice' }];
    setupMockSTContext(chars);

    let listCalls = 0;
    let getChatCalls = 0;
    let receivedFileNames = [];
    let currentFileSize = 1024;

    const mockFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        if (url === '/api/characters/chats') {
            listCalls += 1;
            // Return object-keyed map (testing non-array compatibility!)
            return {
                ok: true,
                json: async () => ({
                    '0': {
                        file_name: 'Alice - 2026-12-20.jsonl',
                        file_size: currentFileSize,
                        last_mes: 'December 20, 2026 2:30pm',
                    },
                }),
            };
        }
        if (url === '/api/chats/get') {
            getChatCalls += 1;
            receivedFileNames.push(body.file_name);
            return {
                ok: true,
                json: async () => [
                    { user_name: 'User', character_name: 'Alice', chat_metadata: {} },
                    { is_user: false, mes: 'Greeting', send_date: 'December 20, 2026 2:00pm' },
                    { is_user: true, mes: 'Hi', send_date: 'December 20, 2026 2:10pm' },
                    { is_user: false, mes: 'Hello!', send_date: 'December 20, 2026 2:30pm' },
                ],
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    // 1st scan: fetches chat list + chat content
    const first = await scanSingleCharacter(chars[0], {
        force: false,
        chatDelayMs: 0,
        fetchImpl: mockFetch,
    });
    assert.equal(first.skipped, false);
    assert.equal(listCalls, 1);
    assert.equal(getChatCalls, 1);
    assert.equal(receivedFileNames[0], 'Alice - 2026-12-20', 'Must strip .jsonl suffix');

    // 2nd incremental scan (unchanged manifest): skips /api/chats/get completely
    const second = await scanAllCharacters({
        force: false,
        listDelayMs: 0,
        chatDelayMs: 0,
        fetchImpl: mockFetch,
        characters: chars,
    });
    assert.equal(second.skippedCount, 1);
    assert.equal(second.scannedCount, 0);
    assert.equal(listCalls, 2);
    assert.equal(getChatCalls, 1, 'Unchanged manifest must issue 0 /api/chats/get calls');

    // 3rd incremental scan after file_size changes: rescans
    currentFileSize = 2048;
    const third = await scanAllCharacters({
        force: false,
        listDelayMs: 0,
        chatDelayMs: 0,
        fetchImpl: mockFetch,
        characters: chars,
    });
    assert.equal(third.scannedCount, 1);
    assert.equal(getChatCalls, 2);
});

test('5. Time analytics: peak day, cross-month/cross-year streaks, 30-min session merge, heatmap & 24h', () => {
    // Cross-month + cross-year streak
    const dates = [
        '2025-11-29',
        '2025-11-30',
        '2025-12-01', // 3-day cross-month streak
        '2025-12-30',
        '2025-12-31',
        '2026-01-01',
        '2026-01-02', // 4-day cross-year streak
    ];
    // Test when "now" is 2026-01-03 (yesterday was active -> current streak = 4)
    const nowYesterdayActive = new Date(2026, 0, 3, 12, 0, 0).getTime();
    const s1 = computeStreaks(dates, nowYesterdayActive);
    assert.equal(s1.longestStreak.days, 4);
    assert.equal(s1.longestStreak.startDate, '2025-12-30');
    assert.equal(s1.longestStreak.endDate, '2026-01-02');
    assert.equal(s1.currentStreak.days, 4);

    // Test when "now" is 2026-01-05 (2+ days gap -> current streak = 0)
    const nowBroken = new Date(2026, 0, 5, 12, 0, 0).getTime();
    const s2 = computeStreaks(dates, nowBroken);
    assert.equal(s2.longestStreak.days, 4);
    assert.equal(s2.currentStreak.days, 0);

    // 30-minute Session interval merging (overlapping + adjacent <= 30m + split > 30m)
    const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
    const mergedSessions = mergeSessionIntervals([
        [t0, t0 + 20 * 60_000, 10], // live 10:00..10:20 (10 turns)
        { start: t0, end: t0 + 20 * 60_000, turns: 10 }, // identical scanned (must NOT become 20!)
        { start: t0 + 40 * 60_000, end: t0 + 55 * 60_000, turns: 6 }, // 20m gap (<= 30m) -> merges!
        { start: t0 + 120 * 60_000, end: t0 + 130 * 60_000, turns: 4 }, // 65m gap (> 30m) -> separate
    ]);
    assert.equal(mergedSessions.length, 2);
    assert.equal(mergedSessions[0].durationMs, 55 * 60_000);
    assert.equal(mergedSessions[0].turns, 16);
    assert.equal(mergedSessions[1].turns, 4);

    // Heatmap 26 & 52 weeks + 24h peak
    const hm26 = buildHeatmapMatrix({ '2026-12-26': { totalTurns: 12, userTurns: 5, aiGenerations: 7 } }, 26, new Date(2026, 11, 26, 12, 0, 0).getTime());
    assert.equal(hm26.columns.length, 26);
    assert.equal(hm26.totalActiveDays, 1);

    const hm52 = buildHeatmapMatrix({}, 52, new Date(2026, 11, 26, 12, 0, 0).getTime());
    assert.equal(hm52.columns.length, 52);

    const hourlyArr = new Array(24).fill(0);
    hourlyArr[22] = 15;
    hourlyArr[23] = 5;
    const hourly = buildHourlyDistribution(hourlyArr);
    assert.equal(hourly.total, 20);
    assert.deepEqual(hourly.peakHours, ['22:00']);
    assert.equal(hourly.buckets[22].pct, 75);

    // End-to-end computeTimeAnalytics on store
    const mockStore = {
        characters: {
            'Alice.png': {
                avatar: 'Alice.png',
                name: 'Alice',
                live: { normal: 0, swipe: 0, regenerate: 0, continue: 0, userTurns: 0, lastActiveAt: 0 },
                daily: { '2026-12-26': { userTurns: 5, normal: 5, swipe: 2, regenerate: 0, continue: 0, hours: { '22': 12 } } },
                scannedDaily: { '2026-12-25': { userTurns: 10, normal: 10, swipe: 5, hours: { '21': 25 } } },
                scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
                sessions: [[t0, t0 + 30 * 60_000, 12]],
                scannedSessions: [],
            },
        },
    };
    const analytics = computeTimeAnalytics('all', {
        weeks: 26,
        nowMs: new Date(2026, 11, 26, 23, 0, 0).getTime(),
        store: mockStore,
    });
    assert.equal(analytics.peakDay.dateKey, '2026-12-25');
    assert.equal(analytics.peakDay.aiGenerations, 15);
    assert.equal(analytics.peakDay.totalTurns, 15);
    assert.equal(analytics.peakDay.totalInteractions, 25);
    assert.equal(analytics.currentStreak.days, 2);
});

test('6. Static checks: manifest.json and strict .st-ledger- CSS class isolation', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
    assert.equal(manifest.display_name, 'Ledger');
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');

    const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    // Strip comments and numeric decimals (like 0.5px or 2.5px) before extracting class selectors
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const classMatches = cssWithoutComments.match(/\.[a-zA-Z_-][a-zA-Z0-9_-]*/g) || [];
    const nonPrefixed = classMatches.filter((c) => !c.startsWith('.st-ledger-'));
    assert.deepEqual(nonPrefixed, [], `Found non-prefixed CSS classes: ${nonPrefixed.join(', ')}`);
});

test('7. Long common prefix anti-collision: 35 undated floors with identical 100+ char prefix count as exactly 35', () => {
    setupMockSTContext([{ avatar: 'TemplateChar.png', name: 'TemplateChar' }]);

    const sharedPrefix =
        '<div class="status-bar"><span class="hp">HP: 100/100</span><span class="loc">Location: Old Tavern Main Hall</span></div><thinking>Thinking about the scene carefully...</thinking> ';
    assert.ok(sharedPrefix.length > 100);

    const messages = [
        { user_name: 'User', character_name: 'TemplateChar', chat_metadata: {} },
        { is_user: false, mes: `${sharedPrefix}Opening greeting F0` },
    ];

    // 35 conversation floors (F1..F35), ALL without send_date, ALL sharing identical >100-char prefix
    for (let f = 1; f <= 35; f++) {
        messages.push({
            is_user: f % 2 === 1,
            // No send_date at all
            mes: `${sharedPrefix}Unique body content for floor number ${f}.`,
        });
    }

    const analyzed = analyzeCharacterChats([
        { fileName: 'long_template_chat.jsonl', messages },
    ]);

    assert.equal(analyzed.effectiveFloors, 35, 'All 35 floors must be preserved without collapsing');
    assert.equal(analyzed.effectiveUserFloors, 18);
    assert.equal(analyzed.effectiveAiFloors, 17);
    assert.equal(analyzed.scannedUndated.userTurns, 18);
    assert.equal(analyzed.scannedUndated.normal, 17);

    // Save into store and verify Overview summary includes all 35 undated floors
    saveCharacterScanResult('TemplateChar.png', 'TemplateChar', {
        ...analyzed,
        scannedAt: Date.now(),
        scanAlgoVersion: SCAN_ALGO_VERSION,
        fileManifest: { 'long_template_chat.jsonl': { fileSize: 9999, lastMes: '', scannedAt: Date.now() } },
    });

    const summary = getMergedCharacterSummaries().find((r) => r.avatar === 'TemplateChar.png');
    assert.ok(summary);
    assert.equal(summary.effectiveFloors, 35);
    assert.equal(summary.userTurns, 18);
    assert.equal(summary.normal, 17);
    assert.equal(summary.totalGenerations, 17);
});

test('8. Manual calibration survives rescan + live updates, clamps at 0, resets, and round-trips via JSON backup', () => {
    setupMockSTContext([{ avatar: 'Calib.png', name: 'Calib' }]);
    const now = new Date(2026, 11, 26, 16, 0, 0).getTime();

    // Initial live: 2 user, 2 normal
    recordUserMessage('Calib.png', 'Calib', now);
    recordGeneration('Calib.png', 'Calib', 'normal', now + 1000);
    recordUserMessage('Calib.png', 'Calib', now + 2000);
    recordGeneration('Calib.png', 'Calib', 'normal', now + 3000);

    // User calibrates: wants normal = 12 (+10), swipe = 5 (+5), userTurns = 0 (-2, or even -10 clamps at 0), effectiveFloors = 20 (+20)
    setCharacterManualAdjust('Calib.png', {
        userTurns: -10,
        normal: 10,
        swipe: 5,
        regenerate: 0,
        continue: 0,
        effectiveFloors: 20,
        note: '补录旧设备记录',
    });

    let row = getMergedCharacterSummaries().find((r) => r.avatar === 'Calib.png');
    assert.equal(row.hasManualAdjust, true);
    assert.equal(row.userTurns, 0, 'Clamped at 0 instead of negative');
    assert.equal(row.normal, 12);
    assert.equal(row.swipe, 5);
    assert.equal(row.totalGenerations, 17);
    assert.equal(row.effectiveFloors, 20);
    assert.equal(row.manualAdjust.note, '补录旧设备记录');

    // Now simulate a history rescan (adds 3 normal, 3 userTurns from yesterday) + 1 new live normal today
    saveCharacterScanResult('Calib.png', 'Calib', {
        effectiveFloors: 6,
        effectiveUserFloors: 3,
        effectiveAiFloors: 3,
        effectiveSwipes: 0,
        totalRawFloors: 6,
        chatCount: 1,
        branchCount: 0,
        scannedAt: now + 5000,
        scanAlgoVersion: SCAN_ALGO_VERSION,
        scannedDaily: {
            '2026-12-25': { userTurns: 3, normal: 3, swipe: 0, hours: { '12': 6 } },
        },
        scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
        scannedSessions: [],
        branchTree: { roots: [], stats: { chatCount: 1, effectiveFloors: 6, totalRawFloors: 6, savedFloors: 0, branchPoints: 0 } },
        fileManifest: { 'c.jsonl': { fileSize: 500, lastMes: '2026-12-25', scannedAt: now + 5000 } },
    });
    recordGeneration('Calib.png', 'Calib', 'normal', now + 6000);

    row = getMergedCharacterSummaries().find((r) => r.avatar === 'Calib.png');
    // Auto normal = 3 (live today) + 3 (scanned yesterday) = 6 -> +10 delta = 16
    assert.equal(row.autoStats.normal, 6);
    assert.equal(row.normal, 16, 'Manual delta must survive rescan and stack with new live events');
    // Auto effectiveFloors = 6 -> +20 delta = 26
    assert.equal(row.effectiveFloors, 26);

    // Export -> clear -> import: manualAdjust must be preserved
    const backup = JSON.stringify(exportLedgerData());
    clearLedgerData();
    importLedgerData(backup);
    row = getMergedCharacterSummaries().find((r) => r.avatar === 'Calib.png');
    assert.equal(row.hasManualAdjust, true);
    assert.equal(row.normal, 16);
    assert.equal(row.manualAdjust.note, '补录旧设备记录');

    // Reset calibration restores auto stats
    resetCharacterManualAdjust('Calib.png');
    row = getMergedCharacterSummaries().find((r) => r.avatar === 'Calib.png');
    assert.equal(row.hasManualAdjust, false);
    assert.equal(row.normal, 6);
    assert.equal(row.effectiveFloors, 6);
});

test('9. SCAN_ALGO_VERSION bump forces automatic rescan on old manifest and records per-file failure diagnostics', async () => {
    const chars = [{ avatar: 'Upgrade.png', name: 'Upgrade' }];
    setupMockSTContext(chars);

    // Seed an old v1 cached scan with identical manifest
    const oldManifest = {
        'ok_chat.jsonl': { fileSize: 1000, lastMes: '2026-12-20', scannedAt: 1700000000000 },
        'broken_chat.jsonl': { fileSize: 500, lastMes: '2026-12-20', scannedAt: 1700000000000 },
    };
    saveCharacterScanResult('Upgrade.png', 'Upgrade', {
        effectiveFloors: 2, // Old buggy v1 count
        effectiveUserFloors: 1,
        effectiveAiFloors: 1,
        effectiveSwipes: 0,
        totalRawFloors: 2,
        chatCount: 2,
        branchCount: 0,
        scannedAt: 1700000000000,
        scanAlgoVersion: 1, // Outdated version (< SCAN_ALGO_VERSION)
        scannedDaily: {},
        scannedUndated: { userTurns: 1, normal: 1, swipe: 0 },
        scannedSessions: [],
        branchTree: null,
        fileManifest: oldManifest,
    });

    let getChatCalls = 0;
    const mockFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        if (url === '/api/characters/chats') {
            return {
                ok: true,
                json: async () => [
                    { file_name: 'ok_chat.jsonl', file_size: 1000, last_mes: '2026-12-20' },
                    { file_name: 'broken_chat.jsonl', file_size: 500, last_mes: '2026-12-20' },
                ],
            };
        }
        if (url === '/api/chats/get') {
            getChatCalls += 1;
            if (body.file_name === 'broken_chat') {
                return { ok: false, status: 500 };
            }
            return {
                ok: true,
                json: async () => [
                    { user_name: 'User', character_name: 'Upgrade', chat_metadata: {} },
                    { is_user: true, mes: 'Msg 1' },
                    { is_user: false, mes: 'Reply 1' },
                    { is_user: true, mes: 'Msg 2' },
                    { is_user: false, mes: 'Reply 2' },
                ],
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    // Incremental scan (force: false) MUST rescan because scanAlgoVersion (1) < SCAN_ALGO_VERSION (2)
    const run = await scanAllCharacters({
        force: false,
        listDelayMs: 0,
        chatDelayMs: 0,
        fetchImpl: mockFetch,
        characters: chars,
    });

    assert.equal(run.scannedCount, 1, 'Outdated algo version must trigger automatic rescan');
    assert.equal(getChatCalls, 2);
    assert.equal(run.totalFiles, 2);
    assert.equal(run.succeededFiles, 1);
    assert.equal(run.failedFiles.length, 1);
    assert.equal(run.failedFiles[0].fileName, 'broken_chat.jsonl');

    // Diagnostics persisted in store
    const diag = getStore().lastScanDiagnostics;
    assert.ok(diag);
    assert.equal(diag.succeededFiles, 1);
    assert.equal(diag.failedFiles.length, 1);

    // Character updated to new algo version and accurate count (4 floors from ok_chat)
    const entry = getStore().characters['Upgrade.png'];
    assert.equal(entry.scannedSummary.scanAlgoVersion, SCAN_ALGO_VERSION);
    assert.equal(entry.scannedSummary.effectiveFloors, 4);
});

test('10. Hidden floors (is_system:true) counted when includeHiddenMessages=true, pure narrator prompt excluded', () => {
    setupMockSTContext([{ avatar: 'HiddenChar.png', name: 'HiddenChar' }]);

    const messages = [
        { user_name: 'User', character_name: 'HiddenChar', chat_metadata: {} },
        { is_user: false, mes: 'Greeting F0' },
        { is_user: false, is_system: true, extra: { type: 'narrator' }, mes: 'Pure narrator system prompt' },
    ];

    // 35 dialogue floors: first 31 hidden (is_system: true), last 4 visible
    for (let f = 1; f <= 35; f++) {
        messages.push({
            is_user: f % 2 === 1,
            is_system: f <= 31,
            mes: `Floor ${f} dialogue message`,
        });
    }

    const withHidden = analyzeCharacterChats([{ fileName: 'hidden_chat.jsonl', messages }], {
        includeHiddenMessages: true,
    });
    assert.equal(withHidden.effectiveFloors, 35, 'All 35 floors (31 hidden + 4 visible) must be counted');
    assert.equal(withHidden.fileDetails.length, 1);
    assert.equal(withHidden.fileDetails[0].hiddenCount, 31);
    assert.equal(withHidden.fileDetails[0].effectiveCount, 35);

    const withoutHidden = analyzeCharacterChats([{ fileName: 'hidden_chat.jsonl', messages }], {
        includeHiddenMessages: false,
    });
    assert.equal(withoutHidden.effectiveFloors, 4, 'Only the 4 unhidden floors should count when disabled');
    assert.equal(withoutHidden.fileDetails[0].hiddenCount, 31);
    assert.equal(withoutHidden.fileDetails[0].effectiveCount, 4);
});

test('11. Unified AI turns metric: peakDay turns strictly equals AI generations <= overview totalGenerations & zero native <select>', () => {
    setupMockSTContext([{ avatar: 'Unified.png', name: 'Unified' }]);
    const day1Ts = new Date(2026, 11, 24, 14, 0, 0).getTime();
    const day2Ts = new Date(2026, 11, 25, 20, 0, 0).getTime();

    // Day 1: 10 user turns, 3 AI normal -> 3 AI turns (13 interactions)
    for (let i = 0; i < 10; i++) recordUserMessage('Unified.png', 'Unified', day1Ts + i * 1000);
    for (let i = 0; i < 3; i++) recordGeneration('Unified.png', 'Unified', 'normal', day1Ts + 20_000 + i * 1000);

    // Day 2: 2 user turns, 6 AI generations (4 normal + 2 swipe) -> 6 AI turns (8 interactions)
    for (let i = 0; i < 2; i++) recordUserMessage('Unified.png', 'Unified', day2Ts + i * 1000);
    for (let i = 0; i < 4; i++) recordGeneration('Unified.png', 'Unified', 'normal', day2Ts + 10_000 + i * 1000);
    for (let i = 0; i < 2; i++) recordGeneration('Unified.png', 'Unified', 'swipe', day2Ts + 20_000 + i * 1000);

    const overview = getMergedCharacterSummaries().find((r) => r.avatar === 'Unified.png');
    const timeStats = computeTimeAnalytics('Unified.png', { nowMs: day2Ts + 3600_000 });

    assert.equal(overview.totalGenerations, 9); // 3 + 6
    assert.equal(timeStats.peakDay.dateKey, '2026-12-25', 'Peak day must rank by AI generations (6 > 3), not total interactions');
    assert.equal(timeStats.peakDay.aiGenerations, 6);
    assert.equal(timeStats.peakDay.totalTurns, 6);
    assert.equal(timeStats.peakDay.userTurns, 2);
    assert.equal(timeStats.peakDay.totalInteractions, 8);
    assert.ok(timeStats.peakDay.aiGenerations <= overview.totalGenerations);

    // Verify no native <select> elements remain in src/ui.js markup
    const uiSrc = fs
        .readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
    assert.equal(/<select\b/i.test(uiSrc), false, 'src/ui.js must not contain native <select> elements');
});

test('12. SCAN_ALGO_VERSION === 3 triggers automatic rescan for v2 cached manifest', async () => {
    assert.equal(SCAN_ALGO_VERSION, 3);
    const chars = [{ avatar: 'V2Char.png', name: 'V2Char' }];
    setupMockSTContext(chars);

    saveCharacterScanResult('V2Char.png', 'V2Char', {
        effectiveFloors: 2,
        effectiveUserFloors: 1,
        effectiveAiFloors: 1,
        effectiveSwipes: 0,
        totalRawFloors: 2,
        chatCount: 1,
        branchCount: 0,
        scannedAt: 1700000000000,
        scanAlgoVersion: 2, // Old v2 cache
        includeHiddenMessages: true,
        scannedDaily: {},
        scannedUndated: { userTurns: 1, normal: 1, swipe: 0 },
        scannedSessions: [],
        branchTree: null,
        fileManifest: { 'chat.jsonl': { fileSize: 500, lastMes: '2026-12-20', scannedAt: 1700000000000 } },
    });

    let getChatCalls = 0;
    const mockFetch = async (url) => {
        if (url === '/api/characters/chats') {
            return {
                ok: true,
                json: async () => [{ file_name: 'chat.jsonl', file_size: 500, last_mes: '2026-12-20' }],
            };
        }
        if (url === '/api/chats/get') {
            getChatCalls += 1;
            return {
                ok: true,
                json: async () => [
                    { user_name: 'User', character_name: 'V2Char', chat_metadata: {} },
                    { is_user: true, is_system: true, mes: 'Hidden user 1' },
                    { is_user: false, is_system: true, mes: 'Hidden AI 1' },
                    { is_user: true, mes: 'Visible user 2' },
                    { is_user: false, mes: 'Visible AI 2' },
                ],
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await scanSingleCharacter(chars[0], {
        force: false,
        chatDelayMs: 0,
        fetchImpl: mockFetch,
    });
    assert.equal(res.skipped, false, 'v2 cache must auto-rescan when SCAN_ALGO_VERSION is 3');
    assert.equal(getChatCalls, 1);
    assert.equal(getStore().characters['V2Char.png'].scannedSummary.scanAlgoVersion, 3);
    assert.equal(getStore().characters['V2Char.png'].scannedSummary.effectiveFloors, 4);
});

test('13. Share poster payload assembly (with manualAdjust), persona tags, and strict branch filename privacy sanitization', () => {
    setupMockSTContext([{ avatar: 'Noctis.png', name: 'Noctis' }]);

    const d1 = new Date(2026, 11, 20, 2, 15, 0).getTime(); // 02:15 (late night)
    const d2 = new Date(2026, 11, 26, 2, 30, 0).getTime();

    // Live: 10 normal, 9 swipe (reroll = 0.9 >= 0.8 -> 精雕细琢), 10 userTurns
    for (let i = 0; i < 10; i++) {
        recordUserMessage('Noctis.png', 'Noctis', d2 + i * 30_000);
        recordGeneration('Noctis.png', 'Noctis', 'normal', d2 + i * 30_000 + 5_000);
    }
    for (let i = 0; i < 9; i++) {
        recordGeneration('Noctis.png', 'Noctis', 'swipe', d2 + 400_000 + i * 5_000);
    }

    const secretBranchA = 'SUPER_SECRET_PRIVATE_DIARY_WORLDLINE_ALPHA_VERY_LONG_FILENAME_12345';
    const secretBranchB = 'PRIVATE_CONFESSION_BRANCH_BETA';

    saveCharacterScanResult('Noctis.png', 'Noctis', {
        effectiveFloors: 42,
        effectiveUserFloors: 20,
        effectiveAiFloors: 22,
        effectiveSwipes: 5,
        totalRawFloors: 70,
        chatCount: 4,
        branchCount: 3,
        scannedAt: d2 + 500_000,
        scanAlgoVersion: SCAN_ALGO_VERSION,
        scannedDaily: {
            '2026-12-20': { userTurns: 4, normal: 4, swipe: 2, hours: { '2': 10 }, aiHours: { '2': 6 }, userHours: { '2': 4 } },
        },
        scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
        scannedSessions: [{ start: d1, end: d1 + 105 * 60_000, turns: 16, aiTurns: 8 }],
        branchTree: {
            stats: { chatCount: 4, effectiveFloors: 42, totalRawFloors: 70, savedFloors: 28, branchPoints: 3 },
            roots: [
                {
                    startFloor: 0,
                    endFloor: 10,
                    netDepth: 10,
                    totalFloors: 10,
                    fileCount: 4,
                    files: [],
                    children: [
                        { startFloor: 11, endFloor: 30, netDepth: 20, totalFloors: 30, fileCount: 1, files: [secretBranchA], children: [] },
                        { startFloor: 11, endFloor: 24, netDepth: 14, totalFloors: 24, fileCount: 1, files: [secretBranchB], children: [] },
                    ],
                },
            ],
        },
        fileManifest: {},
    });

    // Apply manualAdjust (+5 normal, +2 regenerate, +8 effectiveFloors)
    setCharacterManualAdjust('Noctis.png', {
        userTurns: 0,
        normal: 5,
        swipe: 0,
        regenerate: 2,
        continue: 0,
        effectiveFloors: 8,
        note: '补录旧记录',
    });

    // Default payload: includeBranchNames is false by default -> zero branch filename leakage!
    const defaultPayload = buildSharePayload('Noctis.png', { nowMs: d2 + 600_000 });
    assert.equal(defaultPayload.metrics.normal, 19); // 10 live + 4 scanned + 5 manualAdjust
    assert.equal(defaultPayload.metrics.swipe, 11); // 9 live + 2 scanned
    assert.equal(defaultPayload.metrics.regenerate, 2);
    assert.equal(defaultPayload.metrics.totalGenerations, 32);
    assert.equal(defaultPayload.metrics.effectiveFloors, 50); // 42 + 8 manualAdjust
    assert.equal(defaultPayload.metrics.hasManualAdjust, true);
    assert.equal(defaultPayload.span.firstDate, '2026-12-20');
    assert.equal(defaultPayload.span.lastDate, '2026-12-26');
    assert.equal(defaultPayload.span.spanDays, 7);
    assert.equal(defaultPayload.span.activeDays, 2);

    // Deterministic persona tags: peak 02:00 -> 深夜守望者; reroll (11+2)/19 = 0.68 -> 从容推演; branches 3 -> 多线编织者
    assert.ok(defaultPayload.personaTags.includes('深夜守望者'));
    assert.ok(defaultPayload.personaTags.includes('从容推演'));
    assert.ok(defaultPayload.personaTags.includes('多线编织者'));

    // Privacy check: serialized default payload MUST NOT contain any branch filenames
    assert.deepEqual(defaultPayload.branchInfo.branches, []);
    const serialized = JSON.stringify(defaultPayload);
    assert.equal(serialized.includes(secretBranchA), false, 'Default payload must strip secret branch A');
    assert.equal(serialized.includes(secretBranchB), false, 'Default payload must strip secret branch B');

    // Explicit opt-in includeBranchNames: true includes truncated branch names
    const namedPayload = buildSharePayload('Noctis.png', {
        nowMs: d2 + 600_000,
        includeBranchNames: true,
    });
    assert.equal(namedPayload.branchInfo.branches.length, 2);
    assert.ok(namedPayload.branchInfo.branches[0].name.endsWith('…'), 'Long branch filename must be truncated with ellipsis');
    assert.equal(namedPayload.branchInfo.branches[1].name, secretBranchB);

    // Global 'all' dossier payload works cleanly
    const globalPayload = buildSharePayload('all', { nowMs: d2 + 600_000 });
    assert.equal(globalPayload.isGlobal, true);
    assert.equal(globalPayload.metrics.totalGenerations, 32);
    assert.equal(globalPayload.options.showAvatar, false);

    // Additional persona tag derivation checks
    const tagsNight = derivePersonaTags(
        { rerollRate: 0.05 },
        { hourly: { total: 10, buckets: [{ hour: 23, aiCount: 10, isPeak: true }] }, longestDurationSession: { durationMs: 100 * 60_000 } },
        { branchPoints: 1, chatCount: 1 },
    );
    assert.deepEqual(tagsNight, ['夜色伏案', '一镜到底', '深度沉浸']);

    const tagsDay = derivePersonaTags(
        { rerollRate: 1.2 },
        { hourly: { total: 10, buckets: [{ hour: 14, aiCount: 10, isPeak: true }] }, longestDurationSession: null },
        { branchPoints: 0, chatCount: 1 },
    );
    assert.deepEqual(tagsDay, ['白昼行者', '精雕细琢']);

    assert.equal(buildPosterFileName('Alice / Wonderland', '2026-12-26'), 'ledger-Alice_Wonderland-20261226.png');
});

test('14. Share poster themes palette completeness & dynamic computePosterLayout height bounds', () => {
    // 1. Verify all 3 editorial themes exist and are complete
    for (const id of ['obsidian', 'parchment', 'slate']) {
        const theme = POSTER_THEMES[id];
        assert.ok(theme, `Theme ${id} must exist`);
        assert.equal(theme.id, id);
        assert.ok(theme.bg && theme.cardBg && theme.border && theme.textPrimary && theme.accent);
        assert.ok(theme.barFill && theme.barPeak && theme.quoteBar);
        assert.equal(Array.isArray(theme.heatmap), true);
        assert.equal(theme.heatmap.length, 5);
    }
    assert.equal(getPosterTheme('unknown-id').id, 'obsidian');

    // 2. Dynamic height layout tests across toggle combinations & long epigraph
    const mockStore = {
        characters: {
            'LayoutChar.png': {
                avatar: 'LayoutChar.png',
                name: 'An Extraordinarily Long Character Title 跨越中英文换行的测试角色名',
                live: { normal: 20, swipe: 5, regenerate: 1, continue: 0, userTurns: 20, lastActiveAt: Date.now() },
                daily: { '2026-12-26': { userTurns: 20, normal: 20, swipe: 5, regenerate: 1, continue: 0, hours: { '22': 46 }, aiHours: { '22': 26 }, userHours: { '22': 20 } } },
                scannedDaily: {},
                scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
                scannedSummary: { effectiveFloors: 40, chatCount: 3, branchCount: 2, totalRawFloors: 55, lastScannedAt: Date.now() },
                branchTree: {
                    stats: { chatCount: 3, effectiveFloors: 40, totalRawFloors: 55, savedFloors: 15, branchPoints: 2 },
                    roots: [
                        { startFloor: 0, endFloor: 10, netDepth: 10, totalFloors: 10, fileCount: 3, files: ['main_line', 'alt_line_1', 'alt_line_2'], children: [] },
                    ],
                },
                sessions: [],
                scannedSessions: [],
            },
        },
    };

    const minimalPayload = buildSharePayload('LayoutChar.png', {
        store: mockStore,
        showCharts: false,
        showBranches: false,
        showPersonaTags: false,
        epigraph: '',
    });
    const fullPayload = buildSharePayload('LayoutChar.png', {
        store: mockStore,
        showCharts: true,
        showBranches: true,
        includeBranchNames: true,
        showPersonaTags: true,
        epigraph: '这是一段用于测试中英文混合自动换行的长卷首语，包含 English words and punctuation，确保画布动态高度精确扩展且绝不截断或重叠。',
    });

    const minLayout = computePosterLayout(minimalPayload);
    const fullLayout = computePosterLayout(fullPayload);

    assert.equal(minLayout.width, POSTER_WIDTH);
    assert.equal(minLayout.scale, POSTER_SCALE);
    assert.ok(Number.isFinite(minLayout.height) && minLayout.height > 200);
    assert.ok(Number.isFinite(fullLayout.height) && fullLayout.height > minLayout.height);
    assert.equal(minLayout.masthead.epigraphBox, null, 'Empty epigraph should collapse without taking space');
    assert.ok(fullLayout.masthead.epigraphBox && fullLayout.masthead.epigraphBox.lines.length >= 2);
    assert.equal(minLayout.heatmapSection, null);
    assert.equal(minLayout.branchesSection, null);
    assert.ok(fullLayout.heatmapSection && fullLayout.hourlySection && fullLayout.branchesSection);
    assert.ok(fullLayout.branchesSection.branches.length === 3);

    // Mixed CJK/Latin text wrapping sanity check
    const wrapped = wrapTextLines('Hello world 你好世界这是一段很长的测试文本', 160, 16);
    assert.ok(wrapped.length >= 2);
    assert.ok(wrapped.every((line) => line.length > 0));
});

test('15. Editorial v0.2.5: 20w/26w exact 638px flush heatmap, 76x76 geometric seal, tightened masthead & nonlinear 24h scaling', () => {
    const nowMs = new Date(2026, 11, 26, 14, 0, 0).getTime();

    // 1. Editorial palettes (no mint green) & compatibility export alias
    assert.equal(typeof renderSharePoster, 'function');
    assert.equal(POSTER_THEMES.obsidian.bg, '#111112');
    assert.equal(POSTER_THEMES.obsidian.accent, '#C4A982');
    assert.equal(POSTER_THEMES.parchment.bg, '#EAE2E2');
    assert.equal(POSTER_THEMES.slate.bg, '#131820');
    assert.equal(POSTER_THEMES.slate.accent, '#8EA7C2');

    // 2. Short history (<= 16 weeks) auto-selects exact 20-week flush grid: 25 + 20*24 + 19*7 === 638
    const shortStore = {
        characters: {
            'Short.png': {
                avatar: 'Short.png',
                name: 'ShortSpan',
                live: { normal: 6, swipe: 2, regenerate: 0, continue: 0, userTurns: 6, lastActiveAt: nowMs },
                daily: {
                    '2026-12-01': { userTurns: 2, normal: 2, swipe: 1, regenerate: 0, continue: 0, hours: { '22': 5 }, aiHours: { '22': 3 }, userHours: { '22': 2 } },
                    '2026-12-15': { userTurns: 2, normal: 2, swipe: 1, regenerate: 0, continue: 0, hours: { '22': 5 }, aiHours: { '22': 3 }, userHours: { '22': 2 } },
                    '2026-12-25': { userTurns: 2, normal: 2, swipe: 0, regenerate: 0, continue: 0, hours: { '23': 4 }, aiHours: { '23': 2 }, userHours: { '23': 2 } },
                },
                scannedDaily: {},
                scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
                scannedSummary: { lastScannedAt: 0 },
                sessions: [],
                scannedSessions: [],
            },
        },
    };
    const shortPayload = buildSharePayload('Short.png', { store: shortStore, nowMs });
    assert.equal(shortPayload.charts.heatmap.isCompactWindow, true);
    assert.equal(shortPayload.charts.heatmap.weeks, 20);
    assert.equal(shortPayload.charts.heatmap.windowActiveDays, shortPayload.span.activeDays);
    assert.equal(shortPayload.charts.heatmap.totalActiveDays, 3);

    const shortLayout = computePosterLayout(shortPayload, { hasAvatarImage: false });
    assert.equal(shortLayout.padX, 56, 'Editorial layout must maintain 56px horizontal margins');
    assert.equal(shortLayout.contentW, 638);
    assert.equal(shortLayout.masthead.sealSize, 76, 'Archival geometric seal must be 76x76');
    assert.equal(shortLayout.masthead.showPortrait, false);
    assert.equal(shortLayout.heatmapSection.cellSize, 24);
    assert.equal(shortLayout.heatmapSection.cellGap, 7);
    assert.equal(shortLayout.heatmapSection.weekdayW, 25);
    assert.equal(
        shortLayout.heatmapSection.weekdayW + 20 * shortLayout.heatmapSection.cellSize + 19 * shortLayout.heatmapSection.cellGap,
        shortLayout.contentW,
        '20-week heatmap must align flush to 638px content width',
    );

    // Tightened masthead spacing when epigraph is empty vs present
    const quotedPayload = buildSharePayload('Short.png', { store: shortStore, nowMs, epigraph: '纸页留痕，岁月生香。' });
    const quotedLayout = computePosterLayout(quotedPayload, { hasAvatarImage: false });
    assert.ok(quotedLayout.metricsSection.y > shortLayout.metricsSection.y + 30);

    // 3. Long history (> 16 weeks) keeps exact 26-week flush grid: 19 + 26*19 + 25*5 === 638
    const longStore = {
        characters: {
            'Long.png': {
                avatar: 'Long.png',
                name: 'LongSpan',
                live: { normal: 4, swipe: 0, regenerate: 0, continue: 0, userTurns: 4, lastActiveAt: nowMs },
                daily: {
                    '2026-08-01': { userTurns: 2, normal: 2, swipe: 0, regenerate: 0, continue: 0, hours: { '14': 4 }, aiHours: { '14': 2 }, userHours: { '14': 2 } },
                    '2026-12-25': { userTurns: 2, normal: 2, swipe: 0, regenerate: 0, continue: 0, hours: { '20': 4 }, aiHours: { '20': 2 }, userHours: { '20': 2 } },
                },
                scannedDaily: {},
                scannedUndated: { userTurns: 0, normal: 0, swipe: 0 },
                scannedSummary: { lastScannedAt: 0 },
                sessions: [],
                scannedSessions: [],
            },
        },
    };
    const longPayload = buildSharePayload('Long.png', { store: longStore, nowMs });
    assert.equal(longPayload.charts.heatmap.isCompactWindow, false);
    assert.equal(longPayload.charts.heatmap.weeks, 26);
    assert.equal(longPayload.charts.heatmap.windowActiveDays, 2);

    const longLayout = computePosterLayout(longPayload, { hasAvatarImage: true });
    assert.equal(longLayout.masthead.showPortrait, true);
    assert.equal(longLayout.heatmapSection.cellSize, 19);
    assert.equal(longLayout.heatmapSection.cellGap, 5);
    assert.equal(longLayout.heatmapSection.weekdayW, 19);
    assert.equal(
        longLayout.heatmapSection.weekdayW + 26 * longLayout.heatmapSection.cellSize + 25 * longLayout.heatmapSection.cellGap,
        longLayout.contentW,
        '26-week heatmap must align flush to 638px content width',
    );

    // 4. Adaptive heatmap helper handles empty columns cleanly (defaults to 20w)
    const emptyHm = selectAdaptiveHeatmapWindow({ columns: [] }, { firstDate: null, lastDate: null, spanDays: 0, activeDays: 0 }, nowMs);
    assert.equal(emptyHm.weeks, 20);
    assert.equal(emptyHm.isCompactWindow, true);

    // 5. Nonlinear 24h scaling lifts low non-zero hours so a single huge peak never crushes them
    assert.equal(scaleHourlyValue(0, 200), 0);
    assert.equal(scaleHourlyValue(200, 200), 1);
    const smallScaled = scaleHourlyValue(5, 200);
    assert.ok(smallScaled > 0.1 && smallScaled < 0.2, `Expected gentle nonlinear boost (got ${smallScaled})`);
});

test('16. UI theme system v0.2.6: detectTavernColorScheme, uiTheme persistence/import-export & CSS regression checks', () => {
    setupMockSTContext([]);

    // 1. Light tavern theme detection (dark ink -> luminance < 0.45 -> 'light' -> 'parchment')
    assert.equal(detectTavernColorScheme('#231F20'), 'light');
    assert.equal(detectTavernColorScheme('rgb(35, 31, 32)'), 'light');
    assert.equal(detectTavernColorScheme('#333'), 'light');
    assert.equal(resolveEffectiveUiTheme('auto', '#231F20'), 'parchment');

    // 2. Dark tavern theme detection (light ink -> luminance >= 0.45 -> 'dark' -> 'obsidian')
    assert.equal(detectTavernColorScheme('#EDE9E1'), 'dark');
    assert.equal(detectTavernColorScheme('rgb(230, 232, 238)'), 'dark');
    assert.equal(detectTavernColorScheme('#ffffff'), 'dark');
    assert.equal(resolveEffectiveUiTheme('auto', '#EDE9E1'), 'obsidian');

    // 3. Explicit theme overrides bypass auto-detection
    assert.equal(resolveEffectiveUiTheme('slate', '#231F20'), 'slate');
    assert.equal(resolveEffectiveUiTheme('parchment', '#EDE9E1'), 'parchment');
    assert.equal(resolveEffectiveUiTheme('obsidian', '#231F20'), 'obsidian');

    // 4. uiTheme setting default, persistence, invalid-value rejection & JSON import/export
    assert.equal(getSettings().uiTheme, 'auto');
    updateSettings({ uiTheme: 'parchment' });
    assert.equal(getSettings().uiTheme, 'parchment');
    updateSettings({ uiTheme: 'invalid-theme-id' });
    assert.equal(getSettings().uiTheme, 'parchment', 'Invalid uiTheme must be ignored');

    const exported = JSON.stringify(exportLedgerData());
    setupMockSTContext([]);
    assert.equal(getSettings().uiTheme, 'auto');
    importLedgerData(exported);
    assert.equal(getSettings().uiTheme, 'parchment', 'Imported backup should restore uiTheme when local is auto');

    // Legacy backup without uiTheme defaults cleanly to 'auto'
    setupMockSTContext([]);
    importLedgerData(JSON.stringify({ meta: { app: 'st-ledger', schemaVersion: 2 }, data: { characters: {} } }));
    assert.equal(getSettings().uiTheme, 'auto');

    // 5. CSS static regression checks: semantic tokens present, zero hardcoded black popover bg
    const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    assert.equal(css.includes('rgba(24, 24, 26'), false, 'style.css must not contain hardcoded black popover background');
    assert.ok(css.includes('data-st-ledger-theme="parchment"'), 'style.css must define parchment theme tokens');
    assert.ok(css.includes('data-st-ledger-theme="obsidian"'), 'style.css must define obsidian theme tokens');
    assert.ok(css.includes('data-st-ledger-theme="slate"'), 'style.css must define slate theme tokens');
    assert.ok(css.includes('--st-ledger-popover-bg'), 'style.css must define semantic popover surface token');
});

test('17. Dynamic tavern color engine v0.2.7: translucent light/dark derivation, contrast >= 4.5, accent hue & non-button picker options', () => {
    // 1. Simulated translucent warm light tavern theme (rose/peach aesthetic)
    const warmLight = deriveAdaptiveThemeTokens({
        blurTint: 'rgba(246, 224, 222, 0.72)',
        bodyColor: '#2B2324',
        quoteColor: '#C46E78',
        emColor: '#A85C66',
        borderColor: 'rgba(120, 80, 84, 0.25)',
    });
    assert.equal(warmLight.isLight, true);
    assert.equal(warmLight.scheme, 'light');

    const lightBg = parseCssColor(warmLight.tokens['--st-ledger-bg']);
    const lightPopover = parseCssColor(warmLight.tokens['--st-ledger-popover-bg']);
    const lightText = parseCssColor(warmLight.tokens['--st-ledger-text']);
    const lightAccent = parseCssColor(warmLight.tokens['--st-ledger-accent']);
    const lightAccentText = parseCssColor(warmLight.tokens['--st-ledger-accent-text']);

    assert.ok(lightBg && lightBg.a === 1, 'Light modal bg must be 100% opaque');
    assert.ok(lightPopover && lightPopover.a === 1, 'Light popover bg must be 100% opaque');
    assert.ok(getContrastRatio(lightText, lightBg) >= 4.5, 'Main text contrast must be >= 4.5');
    assert.ok(getContrastRatio(lightAccent, lightBg) >= 3.8, 'Graphic accent contrast must be >= 3.8');
    assert.ok(getContrastRatio(lightAccentText, lightBg) >= 4.5, 'Accent text contrast must be >= 4.5');

    // Accent must inherit the rose hue (~353deg) from quoteColor
    const srcLightHue = rgbToHsl(parseCssColor('#C46E78')).h;
    const derivedLightHue = rgbToHsl(lightAccent).h;
    const lightHueDiff = Math.min(Math.abs(srcLightHue - derivedLightHue), 360 - Math.abs(srcLightHue - derivedLightHue));
    assert.ok(lightHueDiff <= 15, `Accent hue should preserve source hue (diff=${lightHueDiff.toFixed(1)}°)`);

    // 5-step heatmap scale must be complete opaque hex colors
    for (let i = 0; i <= 4; i++) {
        const hm = parseCssColor(warmLight.tokens[`--st-ledger-hm-${i}`]);
        assert.ok(hm && hm.a === 1, `Heatmap level ${i} must be opaque`);
    }

    // 2. Simulated translucent cool dark tavern theme (deep navy/ice-blue aesthetic)
    const coolDark = deriveAdaptiveThemeTokens({
        blurTint: 'rgba(18, 28, 44, 0.75)',
        bodyColor: '#DCE4F2',
        quoteColor: '#6BA3D6',
        borderColor: 'rgba(130, 160, 200, 0.25)',
    });
    assert.equal(coolDark.isLight, false);
    assert.equal(coolDark.scheme, 'dark');

    const darkBg = parseCssColor(coolDark.tokens['--st-ledger-bg']);
    const darkText = parseCssColor(coolDark.tokens['--st-ledger-text']);
    const darkAccent = parseCssColor(coolDark.tokens['--st-ledger-accent']);
    const darkAccentText = parseCssColor(coolDark.tokens['--st-ledger-accent-text']);

    assert.ok(darkBg && darkBg.a === 1, 'Dark modal bg must be 100% opaque');
    assert.ok(getContrastRatio(darkText, darkBg) >= 4.5, 'Dark main text contrast must be >= 4.5');
    assert.ok(getContrastRatio(darkAccent, darkBg) >= 3.8, 'Dark graphic accent contrast must be >= 3.8');
    assert.ok(getContrastRatio(darkAccentText, darkBg) >= 4.5, 'Dark accent text contrast must be >= 4.5');

    const srcDarkHue = rgbToHsl(parseCssColor('#6BA3D6')).h;
    const derivedDarkHue = rgbToHsl(darkAccent).h;
    const darkHueDiff = Math.min(Math.abs(srcDarkHue - derivedDarkHue), 360 - Math.abs(srcDarkHue - derivedDarkHue));
    assert.ok(darkHueDiff <= 15, `Dark accent hue should preserve source blue hue (diff=${darkHueDiff.toFixed(1)}°)`);

    // 3. Anti-hijack regression check: picker options use <div role="option" tabindex="0">, never <button>
    const uiSrc = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
    assert.equal(/<button[^>]*st-ledger-picker-option/i.test(uiSrc), false, 'Picker options must NOT use <button>');
    assert.ok(/<div[\s\S]*?st-ledger-picker-option[\s\S]*?role="option"/i.test(uiSrc), 'Picker options must use <div role="option">');
    assert.ok(uiSrc.includes('(pointer: fine)'), 'Picker search autofocus must be guarded by (pointer: fine)');
});

test('18. Dynamic tavern poster theme v0.2.8: light/dark derivation, 100% key parity, grain polarity & graceful fallback', () => {
    const requiredKeys = Object.keys(POSTER_THEMES.obsidian);
    assert.equal(POSTER_THEME_LIST.length, 4);
    assert.ok(POSTER_THEME_LIST.some((t) => t.id === 'tavern'));
    assert.equal(POSTER_THEMES.tavern.name, '随酒馆');
    assert.equal(POSTER_THEMES.tavern.subtitle, 'TAVERN EDITION');

    // 1. Translucent warm light tavern skin
    const rawLight = {
        blurTint: 'rgba(246, 224, 222, 0.72)',
        bodyColor: '#2B2324',
        quoteColor: '#C46E78',
        borderColor: 'rgba(120, 80, 84, 0.25)',
    };
    const lightPosterTheme = getPosterTheme('tavern', rawLight);
    assert.equal(lightPosterTheme.id, 'tavern');
    assert.equal(lightPosterTheme.subtitle, 'TAVERN EDITION');
    assert.equal(lightPosterTheme.grainLight, false, 'Light theme must use dark paper grain speckles');

    for (const key of requiredKeys) {
        assert.notEqual(lightPosterTheme[key], undefined, `Light tavern theme missing key: ${key}`);
    }
    const lightBg = parseCssColor(lightPosterTheme.bg);
    const lightInk = parseCssColor(lightPosterTheme.textPrimary);
    const lightAccent = parseCssColor(lightPosterTheme.accent);
    assert.ok(lightBg && lightBg.a === 1, 'Light tavern poster bg must be 100% opaque');
    assert.ok(getContrastRatio(lightInk, lightBg) >= 4.5, 'Light tavern poster ink contrast must be >= 4.5');
    assert.ok(getContrastRatio(lightAccent, lightBg) >= 4.5, 'Light tavern poster accent contrast must be >= 4.5');
    assert.equal(lightPosterTheme.heatmap.length, 5);
    for (const step of lightPosterTheme.heatmap) {
        assert.ok(parseCssColor(step), `Invalid heatmap step color: ${step}`);
    }

    // 2. Translucent cool dark tavern skin
    const rawDark = {
        blurTint: 'rgba(18, 28, 44, 0.75)',
        bodyColor: '#DCE4F2',
        quoteColor: '#6BA3D6',
        borderColor: 'rgba(130, 160, 200, 0.25)',
    };
    const darkPosterTheme = buildTavernPosterTheme(rawDark);
    assert.equal(darkPosterTheme.id, 'tavern');
    assert.equal(darkPosterTheme.subtitle, 'TAVERN EDITION');
    assert.equal(darkPosterTheme.grainLight, true, 'Dark theme must use light film grain speckles');

    for (const key of requiredKeys) {
        assert.notEqual(darkPosterTheme[key], undefined, `Dark tavern theme missing key: ${key}`);
    }
    const darkBg = parseCssColor(darkPosterTheme.bg);
    const darkInk = parseCssColor(darkPosterTheme.textPrimary);
    assert.ok(darkBg && darkBg.a === 1, 'Dark tavern poster bg must be 100% opaque');
    assert.ok(getContrastRatio(darkInk, darkBg) >= 4.5, 'Dark tavern poster ink contrast must be >= 4.5');
    assert.equal(darkPosterTheme.heatmap.length, 5);

    // 3. Pre-derived token payload works directly
    const preDerived = deriveAdaptiveThemeTokens(rawLight);
    const fromTokens = buildTavernPosterTheme(preDerived);
    assert.equal(fromTokens.bg, lightPosterTheme.bg);
    assert.equal(fromTokens.grainLight, false);

    // 4. Graceful fallback when called with no args / empty object in headless Node environment
    const fallbackNoArg = getPosterTheme('tavern');
    assert.equal(fallbackNoArg.id, 'tavern');
    assert.equal(fallbackNoArg.subtitle, 'TAVERN EDITION');
    for (const key of requiredKeys) {
        assert.notEqual(fallbackNoArg[key], undefined, `Fallback tavern theme missing key: ${key}`);
    }
    const fallbackLight = buildTavernPosterTheme({ isLight: true });
    assert.equal(fallbackLight.bg, POSTER_THEMES.parchment.bg);
    assert.equal(fallbackLight.grainLight, false);
});

test('19. Wand menu entry v0.2.10: showWandEntry persistence, JSON import/export & idempotent mount/remove', () => {
    // 1. Version bump check
    const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
    assert.equal(manifest.version, '0.2.10');

    // 2. Default value, updateSettings toggling & invalid type rejection
    setupMockSTContext([]);
    assert.equal(getSettings().showWandEntry, true);

    updateSettings({ showWandEntry: false });
    assert.equal(getSettings().showWandEntry, false);

    updateSettings({ showWandEntry: 'invalid' });
    assert.equal(getSettings().showWandEntry, false, 'Non-boolean showWandEntry must be ignored');

    // 3. JSON export/import round-trip preserves showWandEntry: false into a fresh store
    const exported = JSON.stringify(exportLedgerData());
    setupMockSTContext([]);
    assert.equal(getSettings().showWandEntry, true);
    importLedgerData(exported);
    assert.equal(getSettings().showWandEntry, false, 'Imported backup must restore showWandEntry: false');

    // 4. Legacy backup without showWandEntry defaults cleanly to true
    setupMockSTContext([]);
    importLedgerData(JSON.stringify({ meta: { app: 'st-ledger', schemaVersion: 2 }, data: { characters: {} } }));
    assert.equal(getSettings().showWandEntry, true);

    // 5. Importing legacy backup without showWandEntry keeps explicit local false
    updateSettings({ showWandEntry: false });
    importLedgerData(JSON.stringify({ meta: { app: 'st-ledger', schemaVersion: 2 }, data: { characters: {} } }));
    assert.equal(getSettings().showWandEntry, false);

    // 6. Runtime DOM test of syncWandMenuEntry() idempotency and removal
    const prevDocument = globalThis.document;
    try {
        const makeElement = (tagName) => {
            const attrs = new Map();
            const listeners = new Map();
            const children = [];
            const el = {
                tagName: tagName.toUpperCase(),
                id: '',
                className: '',
                innerHTML: '',
                style: {},
                children,
                parentNode: null,
                setAttribute(name, val) {
                    attrs.set(name, String(val));
                },
                getAttribute(name) {
                    return attrs.get(name) ?? null;
                },
                addEventListener(type, fn) {
                    if (!listeners.has(type)) listeners.set(type, []);
                    listeners.get(type).push(fn);
                },
                appendChild(child) {
                    if (child.parentNode) child.parentNode.removeChild(child);
                    child.parentNode = el;
                    children.push(child);
                    return child;
                },
                removeChild(child) {
                    const idx = children.indexOf(child);
                    if (idx !== -1) {
                        children.splice(idx, 1);
                        child.parentNode = null;
                    }
                    return child;
                },
                remove() {
                    if (el.parentNode) el.parentNode.removeChild(el);
                },
                contains(target) {
                    return children.includes(target);
                },
            };
            return el;
        };

        let menuEl = null;
        globalThis.document = {
            createElement: makeElement,
            getElementById(id) {
                if (id === 'extensionsMenu') return menuEl;
                if (menuEl) {
                    return menuEl.children.find((c) => c.id === id) || null;
                }
                return null;
            },
        };

        // Missing #extensionsMenu skips quietly without throwing
        setupMockSTContext([]);
        assert.equal(syncWandMenuEntry(), false);

        // When showWandEntry is true, mounts once and stays idempotent on repeat calls
        menuEl = makeElement('div');
        menuEl.id = 'extensionsMenu';
        assert.equal(syncWandMenuEntry(), true);
        assert.equal(menuEl.children.length, 1);
        const mounted = menuEl.children[0];
        assert.equal(mounted.id, 'st-ledger-wand-entry');
        assert.ok(mounted.className.includes('list-group-item'));
        assert.ok(mounted.className.includes('st-ledger-wand-entry'));
        assert.equal(mounted.getAttribute('role'), 'button');
        assert.equal(mounted.getAttribute('tabindex'), '0');
        assert.ok(mounted.innerHTML.includes('fa-book-open'));
        assert.ok(mounted.innerHTML.includes('Ledger 统计'));

        assert.equal(syncWandMenuEntry(), true);
        assert.equal(menuEl.children.length, 1, 'syncWandMenuEntry must not duplicate entry');

        // When showWandEntry is false, removes entry from DOM
        updateSettings({ showWandEntry: false });
        assert.equal(syncWandMenuEntry(), false);
        assert.equal(menuEl.children.length, 0);

        // Re-enabling mounts again cleanly
        updateSettings({ showWandEntry: true });
        assert.equal(syncWandMenuEntry(), true);
        assert.equal(menuEl.children.length, 1);
    } finally {
        if (prevDocument === undefined) {
            delete globalThis.document;
        } else {
            globalThis.document = prevDocument;
        }
    }

    // 7. Static checks on src/ui.js for wand menu container, entry ID, button listener & dual toggles
    const uiSrc = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
    assert.ok(uiSrc.includes('#extensionsMenu') || uiSrc.includes("'extensionsMenu'"));
    assert.ok(uiSrc.includes('st-ledger-wand-entry'));
    assert.ok(uiSrc.includes('extensionsMenuButton'));
    assert.ok(uiSrc.includes('st-ledger-drawer-wand-toggle'));
    assert.ok(uiSrc.includes('st-ledger-wand-toggle'));
    assert.ok(uiSrc.includes('export function syncWandMenuEntry()'));
});





