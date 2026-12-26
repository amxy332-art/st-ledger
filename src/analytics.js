/**
 * Dual-track anti-overlap merge & time/streak/session/heatmap analytics engine (Phase 2).
 */

import { createEmptyManualAdjust, getStore, hasManualAdjustValues } from './storage.js';
import {
    SESSION_GAP_MS,
    dateKeyToUtcMs,
    toLocalDateKey,
    toNonNegInt,
    toSignedInt,
    utcMsToDateKey,
} from './utils.js';

export const ANALYTICS_PHASE = 2;

const ONE_DAY_MS = 86400000;

export function isAnalyticsAvailable() {
    return true;
}

/**
 * Merge a single character's live daily buckets (char.daily) with
 * scanned daily buckets (char.scannedDaily) using anti-overlap Math.max rules.
 *
 * Rules:
 * - normal = Math.max(live.normal, scanned.normal)
 * - swipe = Math.max(live.swipe, scanned.swipe)
 * - userTurns = Math.max(live.userTurns, scanned.userTurns)
 * - regenerate / continue = live only
 * - hours[h] = Math.max(live.hours[h], scanned.hours[h])
 *
 * @param {object} charEntry
 * @returns {Record<string, { userTurns: number, normal: number, swipe: number, regenerate: number, continue: number, aiGenerations: number, totalTurns: number, hours: Record<string, number> }>}
 */
export function mergeCharacterDaily(charEntry) {
    const merged = {};
    const liveDaily = charEntry?.daily || {};
    const scanDaily = charEntry?.scannedDaily || {};

    const allDates = new Set([...Object.keys(liveDaily), ...Object.keys(scanDaily)]);

    for (const dateKey of allDates) {
        const l = liveDaily[dateKey] || {};
        const s = scanDaily[dateKey] || {};

        const userTurns = Math.max(toNonNegInt(l.userTurns), toNonNegInt(s.userTurns));
        const normal = Math.max(toNonNegInt(l.normal), toNonNegInt(s.normal));
        const swipe = Math.max(toNonNegInt(l.swipe), toNonNegInt(s.swipe));
        const regenerate = toNonNegInt(l.regenerate);
        const cont = toNonNegInt(l.continue);

        const hours = {};
        const aiHours = {};
        const userHours = {};
        const lHours = l.hours || {};
        const sHours = s.hours || {};
        const lAiHours = l.aiHours || {};
        const sAiHours = s.aiHours || {};
        const lUserHours = l.userHours || {};
        const sUserHours = s.userHours || {};

        const aiGenerations = normal + swipe + regenerate + cont;
        const totalTurns = userTurns + aiGenerations;
        const hasSplitHours =
            Object.keys(lAiHours).length > 0 ||
            Object.keys(sAiHours).length > 0 ||
            Object.keys(lUserHours).length > 0 ||
            Object.keys(sUserHours).length > 0;

        for (let h = 0; h < 24; h++) {
            const key = String(h);
            const val = Math.max(toNonNegInt(lHours[key]), toNonNegInt(sHours[key]));
            if (val > 0) hours[key] = val;

            if (hasSplitHours) {
                const aiVal = Math.max(toNonNegInt(lAiHours[key]), toNonNegInt(sAiHours[key]));
                const userVal = Math.max(toNonNegInt(lUserHours[key]), toNonNegInt(sUserHours[key]));
                if (aiVal > 0) aiHours[key] = aiVal;
                if (userVal > 0) userHours[key] = userVal;
            } else if (val > 0) {
                // Backward-compatible estimation for legacy buckets without aiHours/userHours
                const aiRatio = totalTurns > 0 ? aiGenerations / totalTurns : 0;
                const estAi = Math.round(val * aiRatio);
                const estUser = Math.max(0, val - estAi);
                if (estAi > 0) aiHours[key] = estAi;
                if (estUser > 0) userHours[key] = estUser;
            }
        }

        merged[dateKey] = {
            userTurns,
            normal,
            swipe,
            regenerate,
            continue: cont,
            aiGenerations,
            totalTurns,
            hours,
            aiHours,
            userHours,
        };
    }

    return merged;
}

/**
 * Compute the complete anti-overlap merged summary for a single character,
 * including undated scanned floors and persistent manualAdjust calibration deltas.
 * @param {object} charEntry
 */
export function computeMergedCharacterSummary(charEntry) {
    const mergedDaily = mergeCharacterDaily(charEntry);
    const undated = charEntry?.scannedUndated || {};
    const live = charEntry?.live || {};
    const scannedSummary = charEntry?.scannedSummary || {};
    const rawAdj = charEntry?.manualAdjust || createEmptyManualAdjust();
    const manualAdjust = {
        userTurns: toSignedInt(rawAdj.userTurns),
        normal: toSignedInt(rawAdj.normal),
        swipe: toSignedInt(rawAdj.swipe),
        regenerate: toSignedInt(rawAdj.regenerate),
        continue: toSignedInt(rawAdj.continue),
        effectiveFloors: toSignedInt(rawAdj.effectiveFloors),
        note: typeof rawAdj.note === 'string' ? rawAdj.note.trim() : '',
    };

    let autoUserTurns = toNonNegInt(undated.userTurns);
    let autoNormal = toNonNegInt(undated.normal);
    let autoSwipe = toNonNegInt(undated.swipe);
    let autoRegenerate = 0;
    let autoContinue = 0;

    let activeDays = 0;
    for (const day of Object.values(mergedDaily)) {
        autoUserTurns += day.userTurns;
        autoNormal += day.normal;
        autoSwipe += day.swipe;
        autoRegenerate += day.regenerate;
        autoContinue += day.continue;
        if (day.totalTurns > 0) activeDays += 1;
    }

    // Reconcile against live counters so undated/legacy live counts are never lost
    autoUserTurns = Math.max(autoUserTurns, toNonNegInt(live.userTurns));
    autoNormal = Math.max(autoNormal, toNonNegInt(live.normal));
    autoSwipe = Math.max(autoSwipe, toNonNegInt(live.swipe));
    autoRegenerate = Math.max(autoRegenerate, toNonNegInt(live.regenerate));
    autoContinue = Math.max(autoContinue, toNonNegInt(live.continue));

    const hasScan = toNonNegInt(scannedSummary.lastScannedAt) > 0;
    const autoEffectiveFloors = hasScan ? toNonNegInt(scannedSummary.effectiveFloors) : null;

    // Apply manual calibration deltas (clamped at 0 so final values are never negative)
    const userTurns = Math.max(0, autoUserTurns + manualAdjust.userTurns);
    const normal = Math.max(0, autoNormal + manualAdjust.normal);
    const swipe = Math.max(0, autoSwipe + manualAdjust.swipe);
    const regenerate = Math.max(0, autoRegenerate + manualAdjust.regenerate);
    const cont = Math.max(0, autoContinue + manualAdjust.continue);
    const effectiveFloors =
        hasScan || manualAdjust.effectiveFloors !== 0
            ? Math.max(0, (autoEffectiveFloors ?? 0) + manualAdjust.effectiveFloors)
            : null;

    const totalGenerations = normal + swipe + regenerate + cont;
    const rerollRate = normal > 0 ? (swipe + regenerate) / normal : null;
    const hasManualAdjust = hasManualAdjustValues(manualAdjust);

    // Determine latest activity timestamp across live and scanned records
    let lastActiveAt = toNonNegInt(live.lastActiveAt);
    if (Array.isArray(charEntry?.scannedSessions) && charEntry.scannedSessions.length > 0) {
        const lastScannedSess = charEntry.scannedSessions[charEntry.scannedSessions.length - 1];
        const endTs = Array.isArray(lastScannedSess) ? lastScannedSess[1] : lastScannedSess?.end;
        if (endTs > lastActiveAt) lastActiveAt = endTs;
    }
    if (charEntry?.branchTree?.roots?.length > 0) {
        for (const rootNode of charEntry.branchTree.roots) {
            if (rootNode?.lastActiveAt > lastActiveAt) {
                lastActiveAt = rootNode.lastActiveAt;
            }
        }
    }

    return {
        avatar: charEntry.avatar,
        name: charEntry.name || charEntry.avatar,
        totalGenerations,
        userTurns,
        normal,
        swipe,
        regenerate,
        continue: cont,
        effectiveFloors,
        effectiveUserFloors: hasScan ? toNonNegInt(scannedSummary.effectiveUserFloors) : null,
        effectiveAiFloors: hasScan ? toNonNegInt(scannedSummary.effectiveAiFloors) : null,
        chatCount: hasScan ? toNonNegInt(scannedSummary.chatCount) : null,
        branchCount: hasScan ? toNonNegInt(scannedSummary.branchCount) : null,
        totalRawFloors: hasScan ? toNonNegInt(scannedSummary.totalRawFloors) : null,
        lastScannedAt: toNonNegInt(scannedSummary.lastScannedAt),
        rerollRate,
        activeDays,
        lastActiveAt,
        autoStats: {
            userTurns: autoUserTurns,
            normal: autoNormal,
            swipe: autoSwipe,
            regenerate: autoRegenerate,
            continue: autoContinue,
            effectiveFloors: autoEffectiveFloors ?? 0,
        },
        manualAdjust,
        hasManualAdjust,
    };
}

/**
 * Return merged character overview rows sorted by totalGenerations desc.
 * @param {object} [storeOverride]
 */
export function getMergedCharacterSummaries(storeOverride = null) {
    const store = storeOverride || getStore();
    const rows = [];

    for (const entry of Object.values(store.characters || {})) {
        rows.push(computeMergedCharacterSummary(entry));
    }

    rows.sort(
        (a, b) =>
            b.totalGenerations - a.totalGenerations ||
            b.userTurns - a.userTurns ||
            b.lastActiveAt - a.lastActiveAt,
    );

    return rows;
}

/**
 * Return merged global summary across all characters.
 * @param {object} [storeOverride]
 */
export function getMergedGlobalSummary(storeOverride = null) {
    const store = storeOverride || getStore();
    const rows = getMergedCharacterSummaries(store);

    const totals = {
        characterCount: rows.length,
        totalGenerations: 0,
        userTurns: 0,
        normal: 0,
        swipe: 0,
        regenerate: 0,
        continue: 0,
        effectiveFloors: 0,
        totalBranches: 0,
        hasAnyScan: false,
        activeDays: 0,
        rerollRate: null,
    };

    const allActiveDays = new Set();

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
        if (row.branchCount !== null) {
            totals.totalBranches += row.branchCount;
        }
    }

    for (const entry of Object.values(store.characters || {})) {
        const merged = mergeCharacterDaily(entry);
        for (const [dateKey, day] of Object.entries(merged)) {
            if (day.totalTurns > 0) allActiveDays.add(dateKey);
        }
    }

    totals.activeDays = allActiveDays.size;
    totals.rerollRate = totals.normal > 0 ? (totals.swipe + totals.regenerate) / totals.normal : null;

    return totals;
}

/**
 * Merge heterogeneous session intervals (live [start, end, turns] tuples and
 * scanned { start, end, turns } objects) with <= 30 min gap merging and
 * anti-overlap turn estimation.
 *
 * @param {Array<[number, number, number] | { start: number, end: number, turns: number }>} rawIntervals
 * @returns {Array<{ start: number, end: number, durationMs: number, turns: number, dateKey: string }>}
 */
export function mergeSessionIntervals(rawIntervals) {
    const normalized = [];
    for (const item of rawIntervals || []) {
        let start = 0;
        let end = 0;
        let turns = 0;
        let aiTurns = 0;
        if (Array.isArray(item) && item.length >= 3) {
            start = toNonNegInt(item[0]);
            end = Math.max(start, toNonNegInt(item[1]));
            turns = Math.max(1, toNonNegInt(item[2]));
            aiTurns =
                item.length >= 4 && item[3] !== undefined && item[3] !== null
                    ? Math.min(turns, toNonNegInt(item[3]))
                    : Math.ceil(turns / 2);
        } else if (item && typeof item === 'object') {
            start = toNonNegInt(item.start);
            end = Math.max(start, toNonNegInt(item.end));
            turns = Math.max(1, toNonNegInt(item.turns));
            aiTurns =
                item.aiTurns !== undefined && item.aiTurns !== null
                    ? Math.min(turns, toNonNegInt(item.aiTurns))
                    : Math.ceil(turns / 2);
        }
        if (start > 0) {
            normalized.push({ start, end, turns, aiTurns });
        }
    }

    if (normalized.length === 0) return [];
    normalized.sort((a, b) => a.start - b.start || a.end - b.end);

    const merged = [{ ...normalized[0] }];
    for (let i = 1; i < normalized.length; i++) {
        const next = normalized[i];
        const cur = merged[merged.length - 1];

        if (next.start <= cur.end) {
            if (next.end <= cur.end) {
                cur.turns = Math.max(cur.turns, next.turns);
                cur.aiTurns = Math.max(cur.aiTurns, next.aiTurns);
            } else {
                const nextDuration = Math.max(1, next.end - next.start);
                const nonOverlapDuration = next.end - cur.end;
                const tailRatio = Math.min(1, Math.max(0, nonOverlapDuration / nextDuration));
                cur.turns = Math.max(cur.turns, next.turns, Math.round(cur.turns + next.turns * tailRatio));
                cur.aiTurns = Math.max(
                    cur.aiTurns,
                    next.aiTurns,
                    Math.round(cur.aiTurns + next.aiTurns * tailRatio),
                );
                cur.end = next.end;
            }
        } else if (next.start - cur.end <= SESSION_GAP_MS) {
            cur.end = next.end;
            cur.turns += next.turns;
            cur.aiTurns += next.aiTurns;
        } else {
            merged.push({ ...next });
        }
    }

    return merged.map((s) => ({
        start: s.start,
        end: s.end,
        durationMs: Math.max(0, s.end - s.start),
        turns: s.turns,
        aiTurns: Math.min(s.turns, s.aiTurns),
        dateKey: toLocalDateKey(s.start),
    }));
}

/**
 * Compute longest streak and current active streak from a list of YYYY-MM-DD active date keys.
 * Uses UTC day stepping so cross-month, leap-year, and cross-year transitions are exact.
 *
 * @param {string[]} activeDateKeys
 * @param {number} [nowMs=Date.now()]
 */
export function computeStreaks(activeDateKeys, nowMs = Date.now()) {
    const uniqueSorted = Array.from(new Set(activeDateKeys || []))
        .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k))
        .sort();

    if (uniqueSorted.length === 0) {
        return {
            longestStreak: { days: 0, startDate: null, endDate: null },
            currentStreak: { days: 0, startDate: null, endDate: null },
        };
    }

    let longest = { days: 1, startDate: uniqueSorted[0], endDate: uniqueSorted[0] };
    let runStart = uniqueSorted[0];
    let runDays = 1;
    let prevUtc = dateKeyToUtcMs(uniqueSorted[0]);

    for (let i = 1; i < uniqueSorted.length; i++) {
        const key = uniqueSorted[i];
        const curUtc = dateKeyToUtcMs(key);
        if (curUtc - prevUtc === ONE_DAY_MS) {
            runDays += 1;
        } else {
            if (runDays > longest.days) {
                longest = { days: runDays, startDate: runStart, endDate: uniqueSorted[i - 1] };
            }
            runStart = key;
            runDays = 1;
        }
        prevUtc = curUtc;
    }

    const lastDate = uniqueSorted[uniqueSorted.length - 1];
    if (runDays > longest.days) {
        longest = { days: runDays, startDate: runStart, endDate: lastDate };
    }

    const todayKey = toLocalDateKey(nowMs);
    const todayUtc = dateKeyToUtcMs(todayKey);
    const yesterdayKey = utcMsToDateKey(todayUtc - ONE_DAY_MS);

    let currentStreak = { days: 0, startDate: null, endDate: null };
    if (lastDate === todayKey || lastDate === yesterdayKey) {
        currentStreak = {
            days: runDays,
            startDate: runStart,
            endDate: lastDate,
        };
    }

    return { longestStreak: longest, currentStreak };
}

/**
 * Build a GitHub-style week-aligned heatmap matrix (26 or 52 weeks) with 5 intensity levels (0..4).
 * Graded strictly by AI real generation turns; carries userTurns & totalInteractions for tooltips.
 * @param {Record<string, { totalTurns?: number, userTurns?: number, aiGenerations?: number }>} dailyMap
 * @param {number} [weeks=26]
 * @param {number} [nowMs=Date.now()]
 */
export function buildHeatmapMatrix(dailyMap, weeks = 26, nowMs = Date.now()) {
    const weekCount = weeks === 52 ? 52 : 26;
    const todayKey = toLocalDateKey(nowMs);
    const todayUtc = dateKeyToUtcMs(todayKey);
    const todayDow = new Date(todayUtc).getUTCDay(); // 0=Sun..6=Sat

    const currentWeekSundayUtc = todayUtc - todayDow * ONE_DAY_MS;
    const startUtc = currentWeekSundayUtc - (weekCount - 1) * 7 * ONE_DAY_MS;

    const rawCells = [];
    const nonZeroCounts = [];

    for (let w = 0; w < weekCount; w++) {
        const col = [];
        for (let d = 0; d < 7; d++) {
            const cellUtc = startUtc + (w * 7 + d) * ONE_DAY_MS;
            const dateKey = utcMsToDateKey(cellUtc);
            const isFuture = cellUtc > todayUtc;
            const info = !isFuture && dailyMap[dateKey] ? dailyMap[dateKey] : null;
            const aiGenerations = info ? toNonNegInt(info.aiGenerations) : 0;
            const userTurns = info ? toNonNegInt(info.userTurns) : 0;
            const totalInteractions = userTurns + aiGenerations;
            if (!isFuture && aiGenerations > 0) {
                nonZeroCounts.push(aiGenerations);
            }
            col.push({
                dateKey,
                isFuture,
                count: aiGenerations,
                userTurns,
                aiGenerations,
                totalInteractions,
                level: 0,
            });
        }
        rawCells.push(col);
    }

    let q1 = 1;
    let q2 = 2;
    let q3 = 3;
    if (nonZeroCounts.length > 0) {
        const sorted = nonZeroCounts.slice().sort((a, b) => a - b);
        q1 = sorted[Math.floor(sorted.length * 0.25)] || 1;
        q2 = sorted[Math.floor(sorted.length * 0.5)] || q1 + 1;
        q3 = sorted[Math.floor(sorted.length * 0.75)] || q2 + 1;
    }

    for (const col of rawCells) {
        for (const cell of col) {
            if (cell.isFuture || cell.count <= 0) {
                cell.level = 0;
            } else if (cell.count <= q1) {
                cell.level = 1;
            } else if (cell.count <= q2) {
                cell.level = 2;
            } else if (cell.count <= q3) {
                cell.level = 3;
            } else {
                cell.level = 4;
            }
        }
    }

    const monthLabels = [];
    let lastMonth = -1;
    for (let w = 0; w < weekCount; w++) {
        const firstDayKey = rawCells[w][0].dateKey;
        const monthNum = Number(firstDayKey.slice(5, 7));
        if (monthNum !== lastMonth) {
            monthLabels.push({ weekIndex: w, label: `${monthNum}月` });
            lastMonth = monthNum;
        }
    }

    return {
        weeks: weekCount,
        columns: rawCells,
        monthLabels,
        totalActiveDays: nonZeroCounts.length,
    };
}

/**
 * Build 24-hour (00:00 - 23:00) activity distribution dataset graded strictly by AI generation turns.
 * Accepts either length-24 AI counts array OR { aiTotals, userTotals }.
 * @param {number[] | { aiTotals: number[], userTotals?: number[] }} hourlyInput
 */
export function buildHourlyDistribution(hourlyInput) {
    const rawAi = Array.isArray(hourlyInput) ? hourlyInput : hourlyInput?.aiTotals || [];
    const rawUser = Array.isArray(hourlyInput) ? [] : hourlyInput?.userTotals || [];

    const aiCounts = Array.from({ length: 24 }, (_, h) => toNonNegInt(rawAi[h]));
    const userCounts = Array.from({ length: 24 }, (_, h) => toNonNegInt(rawUser[h]));
    const sum = aiCounts.reduce((acc, v) => acc + v, 0);
    const maxCount = Math.max(0, ...aiCounts);

    const buckets = aiCounts.map((aiCount, hour) => {
        const userCount = userCounts[hour];
        const shortLabel = String(hour).padStart(2, '0');
        return {
            hour,
            shortLabel,
            label: `${shortLabel}:00`,
            count: aiCount,
            aiCount,
            userCount,
            totalCount: aiCount + userCount,
            pct: sum > 0 ? (aiCount / sum) * 100 : 0,
            heightPct: maxCount > 0 ? (aiCount / maxCount) * 100 : 0,
            isPeak: maxCount > 0 && aiCount === maxCount,
        };
    });

    const peakHours = buckets.filter((b) => b.isPeak).map((b) => b.label);

    return {
        buckets,
        total: sum,
        maxCount,
        peakHours,
    };
}

/**
 * Compute full Time & Records analytics for all characters or a single character.
 * Unified turns metric: all "轮" primary values strictly reflect AI real generations.
 * @param {string} [avatarFilter='all']
 * @param {{ weeks?: number, nowMs?: number, store?: object }} [options]
 */
export function computeTimeAnalytics(avatarFilter = 'all', options = {}) {
    const store = options.store || getStore();
    const nowMs = options.nowMs ?? Date.now();
    const weeks = options.weeks === 52 ? 52 : 26;

    const entries =
        avatarFilter && avatarFilter !== 'all'
            ? store.characters?.[avatarFilter]
                ? [store.characters[avatarFilter]]
                : []
            : Object.values(store.characters || {});

    const combinedDaily = {};
    const hourlyAiTotals = new Array(24).fill(0);
    const hourlyUserTotals = new Array(24).fill(0);
    const allRawSessions = [];

    for (const entry of entries) {
        const charDaily = mergeCharacterDaily(entry);
        for (const [dateKey, day] of Object.entries(charDaily)) {
            if (!combinedDaily[dateKey]) {
                combinedDaily[dateKey] = {
                    userTurns: 0,
                    normal: 0,
                    swipe: 0,
                    regenerate: 0,
                    continue: 0,
                    aiGenerations: 0,
                    totalTurns: 0,
                };
            }
            const target = combinedDaily[dateKey];
            target.userTurns += day.userTurns;
            target.normal += day.normal;
            target.swipe += day.swipe;
            target.regenerate += day.regenerate;
            target.continue += day.continue;
            target.aiGenerations += day.aiGenerations;
            target.totalTurns += day.totalTurns;

            for (const [hKey, hCount] of Object.entries(day.aiHours || {})) {
                const h = Number(hKey);
                if (h >= 0 && h < 24) {
                    hourlyAiTotals[h] += hCount;
                }
            }
            for (const [hKey, hCount] of Object.entries(day.userHours || {})) {
                const h = Number(hKey);
                if (h >= 0 && h < 24) {
                    hourlyUserTotals[h] += hCount;
                }
            }
        }

        if (Array.isArray(entry.sessions)) {
            allRawSessions.push(...entry.sessions);
        }
        if (Array.isArray(entry.scannedSessions)) {
            allRawSessions.push(...entry.scannedSessions);
        }
    }

    // Peak day ranked strictly by AI real generation turns
    let peakDay = null;
    const activeDateKeys = [];
    for (const [dateKey, day] of Object.entries(combinedDaily)) {
        if (day.totalTurns <= 0) continue;
        activeDateKeys.push(dateKey);
        if (day.aiGenerations <= 0) continue;

        const isBetter =
            !peakDay ||
            day.aiGenerations > peakDay.aiGenerations ||
            (day.aiGenerations === peakDay.aiGenerations && day.totalTurns > peakDay.totalInteractions) ||
            (day.aiGenerations === peakDay.aiGenerations &&
                day.totalTurns === peakDay.totalInteractions &&
                dateKey > peakDay.dateKey);

        if (isBetter) {
            peakDay = {
                dateKey,
                aiGenerations: day.aiGenerations,
                userTurns: day.userTurns,
                totalInteractions: day.totalTurns,
                // Alias strictly aligned to AI real generation turns
                totalTurns: day.aiGenerations,
            };
        }
    }

    const { longestStreak, currentStreak } = computeStreaks(activeDateKeys, nowMs);
    const sessions = mergeSessionIntervals(allRawSessions);

    let longestDurationSession = null;
    let maxTurnsSession = null;
    for (const s of sessions) {
        if (
            !longestDurationSession ||
            s.durationMs > longestDurationSession.durationMs ||
            (s.durationMs === longestDurationSession.durationMs && s.aiTurns > longestDurationSession.aiTurns)
        ) {
            longestDurationSession = s;
        }
        if (
            !maxTurnsSession ||
            s.aiTurns > maxTurnsSession.aiTurns ||
            (s.aiTurns === maxTurnsSession.aiTurns && s.durationMs > maxTurnsSession.durationMs)
        ) {
            maxTurnsSession = s;
        }
    }

    const heatmap = buildHeatmapMatrix(combinedDaily, weeks, nowMs);
    const hourly = buildHourlyDistribution({
        aiTotals: hourlyAiTotals,
        userTotals: hourlyUserTotals,
    });

    return {
        avatarFilter,
        activeDaysCount: activeDateKeys.length,
        peakDay,
        longestStreak,
        currentStreak,
        longestDurationSession,
        maxTurnsSession,
        totalSessions: sessions.length,
        heatmap,
        hourly,
    };
}
