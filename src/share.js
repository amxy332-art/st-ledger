/**
 * Shareable Character Dossier Poster module for st-ledger (v0.2.3).
 * Pure browser Canvas 2D API rendering with zero external dependencies / CDNs.
 * Encapsulates:
 * - Editorial color themes (obsidian / parchment / slate)
 * - Deterministic persona tag derivation
 * - Privacy-first share payload assembly (branch filenames stripped by default)
 * - Dynamic poster layout & CJK/Latin mixed text wrapping
 * - Same-origin taint-free avatar loading with monogram seal fallback
 * - 2x retina PNG poster rendering (750px logical -> 1500px physical)
 */

import {
    computeMergedCharacterSummary,
    computeTimeAnalytics,
    getMergedCharacterSummaries,
    getMergedGlobalSummary,
    mergeCharacterDaily,
} from './analytics.js';
import { getStore } from './storage.js';
import {
    dateKeyToUtcMs,
    formatDuration,
    formatNumber,
    toLocalDateKey,
    toNonNegInt,
} from './utils.js';

export const POSTER_WIDTH = 750;
export const POSTER_SCALE = 2;

const ONE_DAY_MS = 86400000;
const PAD_X = 40;
const CONTENT_W = POSTER_WIDTH - PAD_X * 2; // 670px
const MAX_EPIGRAPH_LEN = 160;
const MAX_BRANCH_LIST = 5;
const MAX_BRANCH_NAME_CHARS = 34;

const FONT_SANS =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", sans-serif';
const FONT_MONO =
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

/**
 * Three restrained editorial magazine palettes.
 */
export const POSTER_THEMES = {
    obsidian: {
        id: 'obsidian',
        name: '暗夜刊物',
        subtitle: 'Obsidian Press',
        bg: '#141416',
        cardBg: '#1C1C20',
        cardAltBg: '#222228',
        border: '#2E2E35',
        divider: '#28282F',
        textPrimary: '#EAEAEA',
        textSecondary: '#A8A8B3',
        textMuted: '#72727E',
        accent: '#7EA894',
        accentSoft: 'rgba(126, 168, 148, 0.14)',
        accentBorder: 'rgba(126, 168, 148, 0.34)',
        barFill: '#5E748C',
        barPeak: '#82B09A',
        barTrack: '#25252B',
        heatmap: ['#24242A', '#30433B', '#426455', '#5B8773', '#7EB098'],
        sealBg: '#23282E',
        sealText: '#D8E2DC',
        sealBorder: '#3B454F',
        tagBg: '#22262B',
        tagBorder: '#353C45',
        tagText: '#C9D3DC',
        quoteBar: '#7EA894',
        swatch: ['#141416', '#1C1C20', '#7EA894'],
    },
    parchment: {
        id: 'parchment',
        name: '纸本档案',
        subtitle: 'Parchment Archive',
        bg: '#EAE2E2',
        cardBg: '#F3EDED',
        cardAltBg: '#EFE7E7',
        border: '#D4C7C7',
        divider: '#D8CCCC',
        textPrimary: '#262324',
        textSecondary: '#5B5254',
        textMuted: '#887D80',
        accent: '#B29595',
        accentSoft: 'rgba(178, 149, 149, 0.16)',
        accentBorder: 'rgba(178, 149, 149, 0.48)',
        barFill: '#BFA7A7',
        barPeak: '#946E72',
        barTrack: '#E3D9D9',
        heatmap: ['#E3DADA', '#D6C3C3', '#C4A6A6', '#AD878A', '#8F6468'],
        sealBg: '#DFD3D3',
        sealText: '#3A3133',
        sealBorder: '#C7B5B5',
        tagBg: '#ECE4E4',
        tagBorder: '#CFC0C0',
        tagText: '#493F41',
        quoteBar: '#B29595',
        swatch: ['#EAE2E2', '#F3EDED', '#B29595'],
    },
    slate: {
        id: 'slate',
        name: '雾蓝极简',
        subtitle: 'Slate Minimal',
        bg: '#171C24',
        cardBg: '#1F2733',
        cardAltBg: '#252F3D',
        border: '#313D4E',
        divider: '#2B3646',
        textPrimary: '#E2E8F0',
        textSecondary: '#9AA8BC',
        textMuted: '#6D7C91',
        accent: '#7D9AB8',
        accentSoft: 'rgba(125, 154, 184, 0.15)',
        accentBorder: 'rgba(125, 154, 184, 0.36)',
        barFill: '#556B84',
        barPeak: '#88ACC9',
        barTrack: '#26303E',
        heatmap: ['#26303E', '#2F4156', '#405B78', '#5B7D9F', '#7FA5C8'],
        sealBg: '#263140',
        sealText: '#D6E2F0',
        sealBorder: '#3B4B61',
        tagBg: '#232D3B',
        tagBorder: '#37465B',
        tagText: '#C5D4E6',
        quoteBar: '#7D9AB8',
        swatch: ['#171C24', '#1F2733', '#7D9AB8'],
    },
};

export const POSTER_THEME_LIST = [
    POSTER_THEMES.obsidian,
    POSTER_THEMES.parchment,
    POSTER_THEMES.slate,
];

/**
 * Retrieve a poster theme by ID with obsidian fallback.
 * @param {string} themeId
 */
export function getPosterTheme(themeId) {
    return POSTER_THEMES[themeId] || POSTER_THEMES.obsidian;
}

/**
 * Default share customization options.
 */
export function createDefaultShareOptions() {
    return {
        theme: 'obsidian',
        showAvatar: true,
        showBranches: true,
        includeBranchNames: false,
        showPersonaTags: true,
        showCharts: true,
        epigraph: '',
    };
}

/**
 * Truncate a string with an ellipsis if it exceeds maxChars.
 * @param {string} text
 * @param {number} [maxChars=34]
 * @returns {string}
 */
export function truncateText(text, maxChars = MAX_BRANCH_NAME_CHARS) {
    const str = String(text ?? '').trim();
    if (!str || maxChars <= 0) return '';
    const chars = Array.from(str);
    if (chars.length <= maxChars) return str;
    if (maxChars <= 1) return '…';
    return `${chars.slice(0, maxChars - 1).join('')}…`;
}

/**
 * Extract the primary peak hour (0..23) from hourly distribution.
 * @param {object} hourly
 * @returns {number|null}
 */
function resolvePeakHour(hourly) {
    if (!hourly || !Array.isArray(hourly.buckets) || hourly.total <= 0) return null;
    const peak = hourly.buckets.find((b) => b.isPeak);
    if (peak) return peak.hour;
    let best = null;
    for (const b of hourly.buckets) {
        if (b.aiCount > 0 && (!best || b.aiCount > best.aiCount)) {
            best = b;
        }
    }
    return best ? best.hour : null;
}

/**
 * Deterministically derive 2-3 restrained persona tags from real analytics data.
 * @param {{ rerollRate: number|null, branchCount?: number|null, chatCount?: number|null }} summary
 * @param {{ hourly?: object, longestDurationSession?: object|null, longestStreak?: { days: number } }} timeAnalytics
 * @param {{ branchPoints?: number, chatCount?: number }} [branchInfo]
 * @returns {string[]}
 */
export function derivePersonaTags(summary, timeAnalytics, branchInfo = null) {
    const tags = [];

    // 1. Schedule tag from 24-hour peak
    const peakHour = resolvePeakHour(timeAnalytics?.hourly);
    if (peakHour !== null) {
        if (peakHour >= 0 && peakHour <= 5) {
            tags.push('深夜守望者');
        } else if (peakHour >= 22 && peakHour <= 23) {
            tags.push('夜色伏案');
        } else {
            tags.push('白昼行者');
        }
    }

    // 2. Style tag from reroll rate
    const rerollRate = summary?.rerollRate;
    if (rerollRate !== null && rerollRate !== undefined && Number.isFinite(rerollRate)) {
        if (rerollRate < 0.15) {
            tags.push('一镜到底');
        } else if (rerollRate >= 0.8) {
            tags.push('精雕细琢');
        } else {
            tags.push('从容推演');
        }
    }

    // 3. Supplementary tag from branching or immersion depth
    const branchMetric = Math.max(
        toNonNegInt(branchInfo?.branchPoints),
        toNonNegInt(summary?.branchCount),
    );
    const chatCountMetric = Math.max(
        toNonNegInt(branchInfo?.chatCount),
        toNonNegInt(summary?.chatCount),
    );
    const longestSessionMin = Math.round(
        toNonNegInt(timeAnalytics?.longestDurationSession?.durationMs) / 60000,
    );
    const longestStreakDays = toNonNegInt(timeAnalytics?.longestStreak?.days);

    if (branchMetric >= 3 || chatCountMetric >= 3) {
        tags.push('多线编织者');
    } else if (longestSessionMin >= 90) {
        tags.push('深度沉浸');
    } else if (longestStreakDays >= 7) {
        tags.push('长情相伴');
    }

    return tags.slice(0, 3);
}

/**
 * Collect top branch entries from a compressed Trie branchTree.
 * Only called when includeBranchNames is explicitly enabled.
 * @param {object|null} branchTree
 * @returns {Array<{ name: string, netDepth: number, totalFloors: number }>}
 */
function extractNamedBranches(branchTree) {
    if (!branchTree || !Array.isArray(branchTree.roots)) return [];
    const byFile = new Map();

    function walk(node) {
        if (!node || typeof node !== 'object') return;
        const files = Array.isArray(node.files) ? node.files : [];
        const totalFloors = toNonNegInt(node.totalFloors || node.endFloor);
        const netDepth = toNonNegInt(node.netDepth);
        for (const rawName of files) {
            const name = String(rawName || '').trim();
            if (!name) continue;
            const prev = byFile.get(name);
            if (!prev || totalFloors > prev.totalFloors || netDepth > prev.netDepth) {
                byFile.set(name, {
                    name: truncateText(name, MAX_BRANCH_NAME_CHARS),
                    netDepth,
                    totalFloors,
                });
            }
        }
        if (Array.isArray(node.children)) {
            for (const child of node.children) {
                walk(child);
            }
        }
    }

    for (const root of branchTree.roots) {
        walk(root);
    }

    return Array.from(byFile.values())
        .sort((a, b) => b.totalFloors - a.totalFloors || b.netDepth - a.netDepth)
        .slice(0, MAX_BRANCH_LIST);
}

/**
 * Compute active date span across one or more character entries.
 * @param {object[]} entries
 */
function computeDateSpan(entries) {
    const activeDates = new Set();
    for (const entry of entries) {
        const merged = mergeCharacterDaily(entry);
        for (const [dateKey, day] of Object.entries(merged)) {
            if (day.totalTurns > 0) {
                activeDates.add(dateKey);
            }
        }
    }
    const sorted = Array.from(activeDates).sort();
    if (sorted.length === 0) {
        return {
            firstDate: null,
            lastDate: null,
            spanDays: 0,
            activeDays: 0,
        };
    }
    const firstDate = sorted[0];
    const lastDate = sorted[sorted.length - 1];
    const spanDays =
        Math.max(0, Math.round((dateKeyToUtcMs(lastDate) - dateKeyToUtcMs(firstDate)) / ONE_DAY_MS)) + 1;
    return {
        firstDate,
        lastDate,
        spanDays,
        activeDays: sorted.length,
    };
}

/**
 * Assemble the complete privacy-aware share poster payload.
 * Reuses computeMergedCharacterSummary / getMergedGlobalSummary & computeTimeAnalytics
 * so all numbers (including manualAdjust) strictly match the main Ledger UI.
 *
 * @param {string} targetAvatar - Character avatar key or 'all'
 * @param {object} [options]
 */
export function buildSharePayload(targetAvatar = 'all', options = {}) {
    const store = options.store || getStore();
    const nowMs = options.nowMs ?? Date.now();
    const isGlobal = !targetAvatar || targetAvatar === 'all';

    const showAvatar = options.showAvatar !== undefined ? Boolean(options.showAvatar) : true;
    const showBranches = options.showBranches !== undefined ? Boolean(options.showBranches) : true;
    const includeBranchNames = Boolean(options.includeBranchNames) && showBranches;
    const showPersonaTags =
        options.showPersonaTags !== undefined ? Boolean(options.showPersonaTags) : true;
    const showCharts = options.showCharts !== undefined ? Boolean(options.showCharts) : true;
    const epigraph =
        typeof options.epigraph === 'string'
            ? options.epigraph.trim().slice(0, MAX_EPIGRAPH_LEN)
            : '';

    const timeAnalytics = computeTimeAnalytics(isGlobal ? 'all' : targetAvatar, {
        weeks: 26,
        nowMs,
        store,
    });

    let title = '全部角色档案';
    let avatar = null;
    let subtitle = '';
    let metrics = null;
    let branchInfo = {
        hasBranchData: false,
        chatCount: 0,
        effectiveFloors: 0,
        branchPoints: 0,
        savedFloors: 0,
        branches: [],
    };
    let span = { firstDate: null, lastDate: null, spanDays: 0, activeDays: 0 };

    if (isGlobal) {
        const globalSummary = getMergedGlobalSummary(store);
        const rows = getMergedCharacterSummaries(store);
        const entries = Object.values(store.characters || {});
        span = computeDateSpan(entries);

        title = '全角色综合档案';
        subtitle = `共收录 ${formatNumber(globalSummary.characterCount)} 位角色`;

        metrics = {
            totalGenerations: globalSummary.totalGenerations,
            userTurns: globalSummary.userTurns,
            effectiveFloors: globalSummary.hasAnyScan ? globalSummary.effectiveFloors : null,
            rerollRate: globalSummary.rerollRate,
            normal: globalSummary.normal,
            swipe: globalSummary.swipe,
            regenerate: globalSummary.regenerate,
            continue: globalSummary.continue,
            hasManualAdjust: rows.some((r) => r.hasManualAdjust),
        };

        let totalChats = 0;
        let totalSaved = 0;
        let totalBranchPoints = 0;
        let anyBranchStats = false;
        const collectedBranches = [];

        for (const entry of entries) {
            const stats = entry?.branchTree?.stats;
            if (stats) {
                anyBranchStats = true;
                totalChats += toNonNegInt(stats.chatCount);
                totalSaved += toNonNegInt(stats.savedFloors);
                totalBranchPoints += toNonNegInt(stats.branchPoints);
                if (includeBranchNames) {
                    const charBranches = extractNamedBranches(entry.branchTree);
                    for (const b of charBranches) {
                        collectedBranches.push({
                            name: truncateText(`${entry.name || entry.avatar} · ${b.name}`, MAX_BRANCH_NAME_CHARS),
                            netDepth: b.netDepth,
                            totalFloors: b.totalFloors,
                        });
                    }
                }
            }
        }

        branchInfo = {
            hasBranchData: anyBranchStats || globalSummary.hasAnyScan,
            chatCount: totalChats,
            effectiveFloors: globalSummary.hasAnyScan ? globalSummary.effectiveFloors : 0,
            branchPoints: totalBranchPoints,
            savedFloors: totalSaved,
            branches: includeBranchNames
                ? collectedBranches
                      .sort((a, b) => b.totalFloors - a.totalFloors || b.netDepth - a.netDepth)
                      .slice(0, MAX_BRANCH_LIST)
                : [],
        };
    } else {
        const entry = store.characters?.[targetAvatar] || {
            avatar: targetAvatar,
            name: targetAvatar,
            live: {},
            daily: {},
            scannedDaily: {},
            scannedSummary: {},
            scannedUndated: {},
            sessions: [],
            scannedSessions: [],
        };
        const summary = computeMergedCharacterSummary(entry);
        span = computeDateSpan([entry]);

        title = summary.name || targetAvatar;
        avatar = summary.avatar;
        subtitle = '';

        metrics = {
            totalGenerations: summary.totalGenerations,
            userTurns: summary.userTurns,
            effectiveFloors: summary.effectiveFloors,
            rerollRate: summary.rerollRate,
            normal: summary.normal,
            swipe: summary.swipe,
            regenerate: summary.regenerate,
            continue: summary.continue,
            hasManualAdjust: summary.hasManualAdjust,
        };

        const stats = entry?.branchTree?.stats || null;
        const hasBranchData = Boolean(stats) || summary.lastScannedAt > 0;
        const chatCount = stats ? toNonNegInt(stats.chatCount) : toNonNegInt(summary.chatCount);
        const branchPoints = stats ? toNonNegInt(stats.branchPoints) : toNonNegInt(summary.branchCount);
        const effectiveFloors =
            summary.effectiveFloors !== null
                ? summary.effectiveFloors
                : stats
                  ? toNonNegInt(stats.effectiveFloors)
                  : 0;
        const savedFloors = stats
            ? toNonNegInt(stats.savedFloors)
            : Math.max(0, toNonNegInt(summary.totalRawFloors) - effectiveFloors);

        branchInfo = {
            hasBranchData,
            chatCount,
            effectiveFloors,
            branchPoints,
            savedFloors,
            branches: includeBranchNames ? extractNamedBranches(entry?.branchTree) : [],
        };
    }

    const peakHour = resolvePeakHour(timeAnalytics.hourly);
    const peakHourDisplay =
        peakHour !== null
            ? `${String(peakHour).padStart(2, '0')}:00–${String(peakHour).padStart(2, '0')}:59`
            : '—';
    const peakHourSub =
        peakHour !== null && timeAnalytics.hourly.buckets[peakHour]
            ? `${formatNumber(timeAnalytics.hourly.buckets[peakHour].aiCount)} 轮 (${timeAnalytics.hourly.buckets[peakHour].pct.toFixed(0)}%)`
            : '暂无时段记录';

    const highlights = {
        peakDayValue: timeAnalytics.peakDay
            ? `${formatNumber(timeAnalytics.peakDay.aiGenerations)} 轮`
            : '—',
        peakDaySub: timeAnalytics.peakDay ? timeAnalytics.peakDay.dateKey : '暂无记录',
        longestStreakValue: `${formatNumber(timeAnalytics.longestStreak.days)} 天`,
        longestStreakSub: timeAnalytics.longestStreak.startDate
            ? `${timeAnalytics.longestStreak.startDate.slice(5)} ~ ${timeAnalytics.longestStreak.endDate.slice(5)}`
            : '暂无连续记录',
        longestSessionValue: timeAnalytics.longestDurationSession
            ? formatDuration(timeAnalytics.longestDurationSession.durationMs)
            : '—',
        longestSessionSub: timeAnalytics.longestDurationSession
            ? timeAnalytics.longestDurationSession.dateKey
            : '暂无连聊记录',
        peakHourValue: peakHourDisplay,
        peakHourSub,
    };

    const personaTags = showPersonaTags
        ? derivePersonaTags(
              {
                  rerollRate: metrics.rerollRate,
                  branchCount: branchInfo.branchPoints,
                  chatCount: branchInfo.chatCount,
              },
              timeAnalytics,
              branchInfo,
          )
        : [];

    const generatedDate = toLocalDateKey(nowMs);

    return {
        isGlobal,
        targetAvatar: isGlobal ? 'all' : targetAvatar,
        avatar,
        title,
        subtitle,
        epigraph,
        generatedDate,
        eyebrow: isGlobal
            ? 'LEDGER ARCHIVE · GLOBAL DOSSIER'
            : 'LEDGER ARCHIVE · CHARACTER DOSSIER',
        span,
        personaTags,
        metrics,
        highlights,
        charts: {
            heatmap: timeAnalytics.heatmap,
            hourly: timeAnalytics.hourly,
        },
        branchInfo,
        options: {
            showAvatar: showAvatar && !isGlobal,
            showBranches,
            includeBranchNames,
            showPersonaTags,
            showCharts,
        },
    };
}

/**
 * Estimate width of a string when Canvas 2D measureText is unavailable (e.g. Node unit tests).
 * @param {string} text
 * @param {number} fontSize
 */
function estimateTextWidth(text, fontSize) {
    let w = 0;
    for (const ch of String(text ?? '')) {
        const code = ch.codePointAt(0) || 0;
        if (code === 32) {
            w += fontSize * 0.3;
        } else if (code > 0x2e80) {
            // CJK / fullwidth characters
            w += fontSize * 1.0;
        } else if (code >= 65 && code <= 90) {
            w += fontSize * 0.65;
        } else {
            w += fontSize * 0.56;
        }
    }
    return w;
}

/**
 * Wrap mixed CJK & Latin text into lines fitting within maxWidth.
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} fontSize
 * @param {(str: string) => number} [measureFn]
 * @param {number} [maxLines=0] - 0 means unlimited
 * @returns {string[]}
 */
export function wrapTextLines(text, maxWidth, fontSize, measureFn = null, maxLines = 0) {
    const raw = String(text ?? '').trim();
    if (!raw) return [];
    const measure =
        typeof measureFn === 'function' ? measureFn : (s) => estimateTextWidth(s, fontSize);
    const safeMax = Math.max(fontSize * 2, Number(maxWidth) || 200);

    const lines = [];
    const paragraphs = raw.split(/\r?\n/);

    for (const para of paragraphs) {
        const trimmed = para.trim();
        if (!trimmed) continue;

        // Tokenize into Latin words (with trailing space) or individual CJK/punctuation chars
        const tokens = trimmed.match(/[A-Za-z0-9_'-]+[ \t]*|[\s]+|./gu) || [];
        let current = '';

        for (const token of tokens) {
            const candidate = current + token;
            if (measure(candidate.trimEnd()) <= safeMax) {
                current = candidate;
                continue;
            }

            if (current.trim()) {
                lines.push(current.trimEnd());
                current = '';
            }

            const cleanToken = token.trimStart();
            if (!cleanToken) continue;

            if (measure(cleanToken.trimEnd()) <= safeMax) {
                current = cleanToken;
            } else {
                // Single long token (e.g., long URL/word) -> split character-by-character
                let chunk = '';
                for (const ch of Array.from(cleanToken)) {
                    if (chunk && measure(chunk + ch) > safeMax) {
                        lines.push(chunk);
                        chunk = ch;
                    } else {
                        chunk += ch;
                    }
                }
                current = chunk;
            }
        }

        if (current.trim()) {
            lines.push(current.trimEnd());
        }
    }

    if (maxLines > 0 && lines.length > maxLines) {
        const sliced = lines.slice(0, maxLines);
        let last = sliced[maxLines - 1];
        while (last.length > 1 && measure(`${last}…`) > safeMax) {
            last = Array.from(last).slice(0, -1).join('');
        }
        sliced[maxLines - 1] = `${last}…`;
        return sliced;
    }

    return lines;
}

/**
 * Dynamically compute exact vertical geometry for all poster sections.
 * Pure function: runs cleanly in both browser Canvas 2D and Node.js unit tests.
 *
 * @param {object} payload - Result from buildSharePayload
 * @param {{ measureTitle?: (s: string) => number, measureEpigraph?: (s: string) => number }} [measurers]
 */
export function computePosterLayout(payload, measurers = {}) {
    const titleFontSize = 30;
    const titleLineHeight = 39;
    const epigraphFontSize = 14;
    const epigraphLineHeight = 22;

    const avatarSize = 84;
    const avatarGap = 20;
    const titleMaxWidth = CONTENT_W - avatarSize - avatarGap;

    const titleLines = wrapTextLines(
        payload.title || '未命名角色',
        titleMaxWidth,
        titleFontSize,
        measurers.measureTitle || null,
        3,
    );
    const epigraphLines = payload.epigraph
        ? wrapTextLines(
              payload.epigraph,
              CONTENT_W - 24,
              epigraphFontSize,
              measurers.measureEpigraph || null,
              4,
          )
        : [];

    let y = 36;

    // 1. Masthead
    const mastheadStartY = y;
    const eyebrowY = y;
    y += 30; // Eyebrow + breathing space

    const headerRowY = y;
    const titleBlockH = Math.max(1, titleLines.length) * titleLineHeight;
    const spanLineH = 22;
    const subtitleExtraH = payload.subtitle ? 20 : 0;
    const headerRightH = titleBlockH + 8 + spanLineH + subtitleExtraH;
    const headerRowH = Math.max(avatarSize, headerRightH);
    y += headerRowH;

    let epigraphBox = null;
    if (epigraphLines.length > 0) {
        y += 18;
        const epH = epigraphLines.length * epigraphLineHeight + 16;
        epigraphBox = {
            y,
            height: epH,
            lines: epigraphLines,
            lineHeight: epigraphLineHeight,
        };
        y += epH;
    }

    const masthead = {
        y: mastheadStartY,
        eyebrowY,
        headerRowY,
        headerRowH,
        avatarSize,
        avatarGap,
        titleLines,
        titleFontSize,
        titleLineHeight,
        epigraphBox,
        height: y - mastheadStartY,
    };

    // 2. Persona tags (optional)
    let tagsSection = null;
    if (payload.options?.showPersonaTags && Array.isArray(payload.personaTags) && payload.personaTags.length > 0) {
        y += 18;
        tagsSection = {
            y,
            height: 30,
            tags: payload.personaTags,
        };
        y += 30;
    }

    // 3. Core 2x2 Metrics Matrix + Breakdown
    y += 22;
    const metricsY = y;
    const metricCardH = 92;
    const metricGap = 12;
    const breakdownH = 26;
    const metricsH = metricCardH * 2 + metricGap + 12 + breakdownH;
    const metricsSection = {
        y: metricsY,
        cardW: (CONTENT_W - metricGap) / 2,
        cardH: metricCardH,
        gap: metricGap,
        breakdownY: metricsY + metricCardH * 2 + metricGap + 12,
        height: metricsH,
    };
    y += metricsH;

    // 4. Highlights Bar (4 compact cards)
    y += 16;
    const highlightsY = y;
    const highlightsH = 82;
    const highlightGap = 10;
    const highlightsSection = {
        y: highlightsY,
        cardW: (CONTENT_W - highlightGap * 3) / 4,
        cardH: highlightsH,
        gap: highlightGap,
        height: highlightsH,
    };
    y += highlightsH;

    // 5. Charts (optional: 26-week heatmap + 24h bar chart)
    let heatmapSection = null;
    let hourlySection = null;
    if (payload.options?.showCharts) {
        y += 18;
        const hmH = 224;
        heatmapSection = {
            y,
            height: hmH,
        };
        y += hmH;

        y += 14;
        const hrH = 196;
        hourlySection = {
            y,
            height: hrH,
        };
        y += hrH;
    }

    // 6. Branches Worldline Summary (optional)
    let branchesSection = null;
    if (payload.options?.showBranches && payload.branchInfo?.hasBranchData) {
        y += 18;
        const branchList =
            payload.options.includeBranchNames && Array.isArray(payload.branchInfo.branches)
                ? payload.branchInfo.branches
                : [];
        const baseBranchH = 108;
        const listHeaderH = branchList.length > 0 ? 26 : 0;
        const listRowsH = branchList.length * 26;
        const listBottomPad = branchList.length > 0 ? 10 : 0;
        const brH = baseBranchH + listHeaderH + listRowsH + listBottomPad;

        branchesSection = {
            y,
            height: brH,
            baseHeight: baseBranchH,
            branches: branchList,
        };
        y += brH;
    }

    // 7. Footer
    y += 26;
    const footerSection = {
        y,
        height: 36,
    };
    y += footerSection.height + 24;

    return {
        width: POSTER_WIDTH,
        height: Math.ceil(y),
        scale: POSTER_SCALE,
        padX: PAD_X,
        contentW: CONTENT_W,
        masthead,
        tagsSection,
        metricsSection,
        highlightsSection,
        heatmapSection,
        hourlySection,
        branchesSection,
        footerSection,
    };
}

/* ============================================================================
 * Safe Same-Origin Avatar Loading (Zero Canvas Tainting)
 * ========================================================================== */

/** @type {Map<string, HTMLImageElement|null>} */
const avatarCache = new Map();

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed reading avatar blob'));
        reader.readAsDataURL(blob);
    });
}

function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed decoding avatar image'));
        img.src = dataUrl;
    });
}

/**
 * Safely load a character's avatar from same-origin SillyTavern endpoints as a DataURL Image.
 * Guarantees canvas.toDataURL() will never throw a SecurityError.
 * Returns null on failure so the renderer gracefully falls back to a geometric monogram seal.
 *
 * @param {string|null} avatar
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<HTMLImageElement|null>}
 */
export async function loadAvatarImageSafely(avatar, fetchImpl = globalThis.fetch) {
    if (!avatar || avatar === 'all' || typeof fetchImpl !== 'function' || typeof Image === 'undefined') {
        return null;
    }

    if (avatarCache.has(avatar)) {
        return avatarCache.get(avatar);
    }

    const encoded = encodeURIComponent(avatar);
    const urls = [
        `/characters/${encoded}`,
        `/thumbnail?type=avatar&file=${encoded}`,
    ];

    for (const url of urls) {
        try {
            const res = await fetchImpl(url, { credentials: 'same-origin' });
            if (!res || !res.ok) continue;
            const blob = await res.blob();
            if (!blob || blob.size === 0) continue;
            const dataUrl = await blobToDataUrl(blob);
            if (!dataUrl.startsWith('data:image/')) continue;
            const img = await loadImageFromDataUrl(dataUrl);
            avatarCache.set(avatar, img);
            return img;
        } catch {
            // Try fallback URL or degrade to monogram seal
        }
    }

    avatarCache.set(avatar, null);
    return null;
}

/* ============================================================================
 * Native Canvas 2D Drawing Primitives & Poster Renderer
 * ========================================================================== */

function traceRoundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
    traceRoundRect(ctx, x, y, w, h, r);
    ctx.fillStyle = fillStyle;
    ctx.fill();
}

function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth = 1) {
    traceRoundRect(ctx, x, y, w, h, r);
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
}

function drawCard(ctx, x, y, w, h, r, theme, bgOverride = null) {
    fillRoundRect(ctx, x, y, w, h, r, bgOverride || theme.cardBg);
    strokeRoundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r, theme.border, 1);
}

/**
 * Draw either the cropped avatar image or a restrained geometric monogram seal.
 */
function drawAvatarOrSeal(ctx, x, y, size, title, avatarImage, showAvatar, theme) {
    const radius = 14;
    if (showAvatar && avatarImage && avatarImage.width > 0 && avatarImage.height > 0) {
        ctx.save();
        traceRoundRect(ctx, x, y, size, size, radius);
        ctx.clip();

        // Object-fit: cover crop
        const srcRatio = avatarImage.width / avatarImage.height;
        let sx = 0;
        let sy = 0;
        let sw = avatarImage.width;
        let sh = avatarImage.height;
        if (srcRatio > 1) {
            sw = avatarImage.height;
            sx = (avatarImage.width - sw) / 2;
        } else if (srcRatio < 1) {
            sh = avatarImage.width;
            sy = (avatarImage.height - sh) / 2;
        }
        ctx.drawImage(avatarImage, sx, sy, sw, sh, x, y, size, size);
        ctx.restore();
        strokeRoundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, radius, theme.border, 1);
        return;
    }

    // Geometric monogram seal
    fillRoundRect(ctx, x, y, size, size, radius, theme.sealBg);
    strokeRoundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, radius, theme.sealBorder, 1);
    strokeRoundRect(ctx, x + 6.5, y + 6.5, size - 13, size - 13, radius - 4, theme.border, 1);

    // Subtle corner accent ticks
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 12, y + 12);
    ctx.lineTo(x + 19, y + 12);
    ctx.moveTo(x + 12, y + 12);
    ctx.lineTo(x + 12, y + 19);
    ctx.moveTo(x + size - 12, y + size - 12);
    ctx.lineTo(x + size - 19, y + size - 12);
    ctx.moveTo(x + size - 12, y + size - 12);
    ctx.lineTo(x + size - 12, y + size - 19);
    ctx.stroke();

    const firstChar = Array.from(String(title || 'L').trim())[0] || 'L';
    ctx.fillStyle = theme.sealText;
    ctx.font = `600 34px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(firstChar.toUpperCase(), x + size / 2, y + size / 2 + 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
}

/**
 * Draw the 26-week activity heatmap inside its card.
 */
function drawHeatmapCard(ctx, section, heatmap, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;
    const h = section.height;

    drawCard(ctx, x, y, w, h, 10, theme);

    // Card title
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `600 13.5px ${FONT_SANS}`;
    ctx.fillText('近 26 周活跃热力图', x + 20, y + 28);

    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 11.5px ${FONT_SANS}`;
    ctx.fillText(`共 ${formatNumber(heatmap.totalActiveDays)} 个活跃日`, x + 150, y + 28);

    // Top-right 5-level legend
    const legendCell = 10;
    const legendGap = 3;
    const legendRight = x + w - 20;
    ctx.font = `400 10.5px ${FONT_SANS}`;
    ctx.fillStyle = theme.textMuted;
    ctx.textAlign = 'right';
    ctx.fillText('多', legendRight, y + 27);
    let lx = legendRight - 18 - legendCell;
    for (let lvl = 4; lvl >= 0; lvl--) {
        fillRoundRect(ctx, lx, y + 18, legendCell, legendCell, 2.5, theme.heatmap[lvl]);
        lx -= legendCell + legendGap;
    }
    ctx.fillText('少', lx + legendCell - 2, y + 27);
    ctx.textAlign = 'left';

    // Grid geometry: 26 cols x 7 rows
    const cols = Array.isArray(heatmap.columns) ? heatmap.columns.slice(-26) : [];
    const weekCount = Math.max(1, cols.length);
    const cellSize = 18;
    const cellGap = 4;
    const weekdayW = 22;
    const gridW = weekCount * cellSize + (weekCount - 1) * cellGap;
    const gridStartX = x + Math.max(20 + weekdayW, Math.floor((w - (gridW + weekdayW)) / 2) + weekdayW);
    const monthY = y + 54;
    const gridStartY = y + 64;

    // Month labels
    const monthByWeek = new Map();
    for (const m of heatmap.monthLabels || []) {
        monthByWeek.set(m.weekIndex, m.label);
    }
    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 10.5px ${FONT_SANS}`;
    let lastLabelRight = -1;
    for (let wIdx = 0; wIdx < cols.length; wIdx++) {
        const label = monthByWeek.get(wIdx);
        if (!label) continue;
        const cx = gridStartX + wIdx * (cellSize + cellGap);
        if (cx > lastLabelRight + 6) {
            ctx.fillText(label, cx, monthY);
            lastLabelRight = cx + ctx.measureText(label).width;
        }
    }

    // Weekday labels (一 / 三 / 五)
    const weekdayLabels = { 1: '一', 3: '三', 5: '五' };
    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 10px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    for (const [rowIdxStr, txt] of Object.entries(weekdayLabels)) {
        const rowIdx = Number(rowIdxStr);
        const cy = gridStartY + rowIdx * (cellSize + cellGap) + cellSize * 0.72;
        ctx.fillText(txt, gridStartX - 7, cy);
    }
    ctx.textAlign = 'left';

    // Cells
    for (let wIdx = 0; wIdx < cols.length; wIdx++) {
        const col = cols[wIdx];
        const cx = gridStartX + wIdx * (cellSize + cellGap);
        for (let dIdx = 0; dIdx < col.length; dIdx++) {
            const cell = col[dIdx];
            if (cell.isFuture) continue;
            const cy = gridStartY + dIdx * (cellSize + cellGap);
            const color = theme.heatmap[Math.min(4, Math.max(0, cell.level || 0))];
            fillRoundRect(ctx, cx, cy, cellSize, cellSize, 3.5, color);
        }
    }
}

/**
 * Draw the 24-hour rhythm bar chart inside its card.
 */
function drawHourlyCard(ctx, section, hourly, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;
    const h = section.height;

    drawCard(ctx, x, y, w, h, 10, theme);

    ctx.fillStyle = theme.textPrimary;
    ctx.font = `600 13.5px ${FONT_SANS}`;
    ctx.fillText('24 小时作息节律', x + 20, y + 28);

    const peakText =
        hourly.total > 0 && hourly.peakHours?.length > 0
            ? `峰值时段 ${hourly.peakHours.slice(0, 2).join('、')}`
            : '暂无带时间戳记录';
    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 11.5px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(peakText, x + w - 20, y + 28);
    ctx.textAlign = 'left';

    const chartX = x + 22;
    const chartW = w - 44;
    const chartTop = y + 58;
    const chartH = 98;
    const chartBottom = chartTop + chartH;

    // Subtle baseline
    ctx.strokeStyle = theme.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(chartX, chartBottom + 0.5);
    ctx.lineTo(chartX + chartW, chartBottom + 0.5);
    ctx.stroke();

    const buckets = Array.isArray(hourly.buckets) ? hourly.buckets : [];
    const barGap = 6;
    const barW = (chartW - barGap * 23) / 24;
    const majorTicks = new Set([0, 6, 12, 18, 23]);

    for (let i = 0; i < 24; i++) {
        const b = buckets[i] || { hour: i, shortLabel: String(i).padStart(2, '0'), aiCount: 0, heightPct: 0, isPeak: false };
        const bx = chartX + i * (barW + barGap);

        // Background track
        fillRoundRect(ctx, bx, chartTop, barW, chartH, 3.5, theme.barTrack);

        if (b.aiCount > 0) {
            const fillH = Math.max(5, Math.round((b.heightPct / 100) * chartH));
            const by = chartBottom - fillH;
            fillRoundRect(ctx, bx, by, barW, fillH, 3.5, b.isPeak ? theme.barPeak : theme.barFill);

            if (b.isPeak) {
                ctx.fillStyle = theme.accent;
                ctx.font = `600 10.5px ${FONT_MONO}`;
                ctx.textAlign = 'center';
                ctx.fillText(formatNumber(b.aiCount), bx + barW / 2, Math.max(y + 49, by - 5));
            }
        }

        if (majorTicks.has(i)) {
            ctx.fillStyle = theme.textSecondary;
            ctx.font = `500 10.5px ${FONT_MONO}`;
            ctx.textAlign = 'center';
            ctx.fillText(b.shortLabel, bx + barW / 2, chartBottom + 18);
        }
    }
    ctx.textAlign = 'left';
}

/**
 * Draw the worldline/branch overview card.
 */
function drawBranchesCard(ctx, section, branchInfo, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;
    const h = section.height;

    drawCard(ctx, x, y, w, h, 10, theme);

    ctx.fillStyle = theme.textPrimary;
    ctx.font = `600 13.5px ${FONT_SANS}`;
    ctx.fillText('世界线分支概览', x + 20, y + 28);

    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 11px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(
        section.branches.length > 0 ? '已附带主要分支档案名' : '已隐去具体分支文件名',
        x + w - 20,
        y + 28,
    );
    ctx.textAlign = 'left';

    const cols = [
        { label: '世界线文件', value: formatNumber(branchInfo.chatCount) },
        { label: '去重有效楼层', value: formatNumber(branchInfo.effectiveFloors) },
        { label: '分叉节点', value: formatNumber(branchInfo.branchPoints) },
        { label: '重叠节省楼层', value: formatNumber(branchInfo.savedFloors) },
    ];
    const statY = y + 48;
    const statW = (w - 40) / cols.length;

    cols.forEach((col, idx) => {
        const cx = x + 20 + idx * statW;
        if (idx > 0) {
            ctx.strokeStyle = theme.divider;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx - 10, statY + 4);
            ctx.lineTo(cx - 10, statY + 42);
            ctx.stroke();
        }
        ctx.fillStyle = theme.textMuted;
        ctx.font = `400 11px ${FONT_SANS}`;
        ctx.fillText(col.label, cx, statY + 14);

        ctx.fillStyle = theme.textPrimary;
        ctx.font = `600 20px ${FONT_SANS}`;
        ctx.fillText(col.value, cx, statY + 40);
    });

    if (section.branches.length > 0) {
        const listTop = y + section.baseHeight;
        ctx.strokeStyle = theme.divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 20, listTop + 0.5);
        ctx.lineTo(x + w - 20, listTop + 0.5);
        ctx.stroke();

        ctx.fillStyle = theme.textMuted;
        ctx.font = `500 11px ${FONT_SANS}`;
        ctx.fillText('主要分支档案（前 5 条）', x + 20, listTop + 20);

        section.branches.forEach((br, idx) => {
            const ry = listTop + 44 + idx * 26;
            // Subtle dot
            ctx.fillStyle = theme.accent;
            ctx.beginPath();
            ctx.arc(x + 25, ry - 4, 2.5, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = theme.textSecondary;
            ctx.font = `400 12px ${FONT_SANS}`;
            ctx.fillText(br.name, x + 36, ry);

            ctx.fillStyle = theme.textMuted;
            ctx.font = `400 11.5px ${FONT_MONO}`;
            ctx.textAlign = 'right';
            ctx.fillText(`净延伸 ${formatNumber(br.netDepth)} 层 · 总 ${formatNumber(br.totalFloors)} 层`, x + w - 20, ry);
            ctx.textAlign = 'left';
        });
    }
}

/**
 * Render a share payload onto a newly created 2x HTMLCanvasElement.
 * @param {object} payload
 * @param {string} [themeId='obsidian']
 * @param {HTMLImageElement|null} [avatarImage=null]
 * @returns {{ canvas: HTMLCanvasElement, layout: object }}
 */
export function renderPosterToCanvas(payload, themeId = 'obsidian', avatarImage = null) {
    const theme = getPosterTheme(themeId);
    const canvas = document.createElement('canvas');
    const measureCtx = canvas.getContext('2d');

    const measurers = {};
    if (measureCtx) {
        measurers.measureTitle = (s) => {
            measureCtx.font = `700 30px ${FONT_SANS}`;
            return measureCtx.measureText(s).width;
        };
        measurers.measureEpigraph = (s) => {
            measureCtx.font = `400 14px ${FONT_SANS}`;
            return measureCtx.measureText(s).width;
        };
    }

    const layout = computePosterLayout(payload, measurers);
    canvas.width = layout.width * POSTER_SCALE;
    canvas.height = layout.height * POSTER_SCALE;

    const ctx = canvas.getContext('2d');
    ctx.scale(POSTER_SCALE, POSTER_SCALE);

    // Background
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, layout.width, layout.height);

    // Subtle editorial outer frame
    strokeRoundRect(ctx, 14.5, 14.5, layout.width - 29, layout.height - 29, 14, theme.divider, 1);

    // 1. Masthead
    const mh = layout.masthead;
    ctx.fillStyle = theme.textMuted;
    ctx.font = `600 10.5px ${FONT_MONO}`;
    ctx.fillText(payload.eyebrow, PAD_X, mh.eyebrowY + 10);

    ctx.textAlign = 'right';
    ctx.fillText(payload.generatedDate, POSTER_WIDTH - PAD_X, mh.eyebrowY + 10);
    ctx.textAlign = 'left';

    // Thin eyebrow rule
    ctx.strokeStyle = theme.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_X, mh.eyebrowY + 18.5);
    ctx.lineTo(POSTER_WIDTH - PAD_X, mh.eyebrowY + 18.5);
    ctx.stroke();

    // Avatar or geometric seal
    drawAvatarOrSeal(
        ctx,
        PAD_X,
        mh.headerRowY,
        mh.avatarSize,
        payload.title,
        avatarImage,
        payload.options.showAvatar,
        theme,
    );

    // Character title & active span
    const titleX = PAD_X + mh.avatarSize + mh.avatarGap;
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `700 ${mh.titleFontSize}px ${FONT_SANS}`;
    mh.titleLines.forEach((line, idx) => {
        ctx.fillText(line, titleX, mh.headerRowY + 30 + idx * mh.titleLineHeight);
    });

    const spanY = mh.headerRowY + mh.titleLines.length * mh.titleLineHeight + 14;
    const spanText =
        payload.span.firstDate && payload.span.lastDate
            ? `${payload.span.firstDate}  →  ${payload.span.lastDate}  ·  跨越 ${formatNumber(payload.span.spanDays)} 天 · 活跃 ${formatNumber(payload.span.activeDays)} 天`
            : '尚无带日期活跃记录';
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `400 12.5px ${FONT_SANS}`;
    ctx.fillText(spanText, titleX, spanY);

    if (payload.subtitle) {
        ctx.fillStyle = theme.textMuted;
        ctx.font = `400 12px ${FONT_SANS}`;
        ctx.fillText(payload.subtitle, titleX, spanY + 20);
    }

    // Optional epigraph quote block
    if (mh.epigraphBox) {
        const eb = mh.epigraphBox;
        fillRoundRect(ctx, PAD_X, eb.y, CONTENT_W, eb.height, 8, theme.cardBg);
        fillRoundRect(ctx, PAD_X, eb.y + 8, 3, eb.height - 16, 1.5, theme.quoteBar);

        ctx.fillStyle = theme.textSecondary;
        ctx.font = `400 14px ${FONT_SANS}`;
        eb.lines.forEach((line, idx) => {
            ctx.fillText(line, PAD_X + 16, eb.y + 21 + idx * eb.lineHeight);
        });
    }

    // 2. Persona Tags
    if (layout.tagsSection) {
        let tx = PAD_X;
        const ty = layout.tagsSection.y;
        ctx.font = `500 12px ${FONT_SANS}`;
        for (const tag of layout.tagsSection.tags) {
            const tw = ctx.measureText(tag).width;
            const pillW = Math.ceil(tw + 24);
            const pillH = 28;
            fillRoundRect(ctx, tx, ty, pillW, pillH, 14, theme.tagBg);
            strokeRoundRect(ctx, tx + 0.5, ty + 0.5, pillW - 1, pillH - 1, 14, theme.tagBorder, 1);

            // Subtle accent dot inside pill
            ctx.fillStyle = theme.accent;
            ctx.beginPath();
            ctx.arc(tx + 11, ty + pillH / 2, 2.5, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = theme.tagText;
            ctx.fillText(tag, tx + 19, ty + 18.5);
            tx += pillW + 9;
        }
    }

    // 3. Core 2x2 Metrics Matrix
    const ms = layout.metricsSection;
    const m = payload.metrics;
    const metricCards = [
        {
            label: '真实生成轮次 (AI)',
            value: formatNumber(m.totalGenerations),
            accent: true,
        },
        {
            label: '用户发言轮次',
            value: formatNumber(m.userTurns),
            accent: false,
        },
        {
            label: '去重有效楼层',
            value: m.effectiveFloors !== null ? formatNumber(m.effectiveFloors) : '—',
            accent: false,
        },
        {
            label: '平均重 Roll 率',
            value: m.rerollRate !== null ? `${m.rerollRate.toFixed(2)}x` : '—',
            accent: false,
        },
    ];

    metricCards.forEach((card, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const cx = PAD_X + col * (ms.cardW + ms.gap);
        const cy = ms.y + row * (ms.cardH + ms.gap);
        drawCard(ctx, cx, cy, ms.cardW, ms.cardH, 10, theme);

        ctx.fillStyle = theme.textMuted;
        ctx.font = `500 12px ${FONT_SANS}`;
        ctx.fillText(card.label, cx + 20, cy + 28);

        ctx.fillStyle = card.accent ? theme.accent : theme.textPrimary;
        ctx.font = `700 32px ${FONT_SANS}`;
        ctx.fillText(card.value, cx + 20, cy + 70);
    });

    // Breakdown line
    const breakdownText = `正常 ${formatNumber(m.normal)}  ·  Swipe ${formatNumber(m.swipe)}  ·  刷新 ${formatNumber(m.regenerate)}  ·  续写 ${formatNumber(m.continue)}${m.hasManualAdjust ? '  ·  含手动校准' : ''}`;
    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillText(breakdownText, PAD_X + 4, ms.breakdownY + 14);

    // 4. Highlights Bar (4 compact cells)
    const hs = layout.highlightsSection;
    const hl = payload.highlights;
    const highlightItems = [
        { label: '单日最高', value: hl.peakDayValue, sub: hl.peakDaySub },
        { label: '最长连续', value: hl.longestStreakValue, sub: hl.longestStreakSub },
        { label: '最长连聊', value: hl.longestSessionValue, sub: hl.longestSessionSub },
        { label: '最常相见', value: hl.peakHourValue, sub: hl.peakHourSub },
    ];

    highlightItems.forEach((item, idx) => {
        const cx = PAD_X + idx * (hs.cardW + hs.gap);
        const cy = hs.y;
        drawCard(ctx, cx, cy, hs.cardW, hs.cardH, 9, theme);

        ctx.fillStyle = theme.textMuted;
        ctx.font = `500 10.5px ${FONT_SANS}`;
        ctx.fillText(item.label, cx + 13, cy + 23);

        ctx.fillStyle = theme.textPrimary;
        ctx.font = `600 15.5px ${FONT_SANS}`;
        ctx.fillText(truncateText(item.value, 13), cx + 13, cy + 48);

        ctx.fillStyle = theme.textMuted;
        ctx.font = `400 10.5px ${FONT_SANS}`;
        ctx.fillText(truncateText(item.sub, 18), cx + 13, cy + 68);
    });

    // 5. Charts
    if (layout.heatmapSection) {
        drawHeatmapCard(ctx, layout.heatmapSection, payload.charts.heatmap, theme);
    }
    if (layout.hourlySection) {
        drawHourlyCard(ctx, layout.hourlySection, payload.charts.hourly, theme);
    }

    // 6. Branches Worldline Summary
    if (layout.branchesSection) {
        drawBranchesCard(ctx, layout.branchesSection, payload.branchInfo, theme);
    }

    // 7. Footer
    const ft = layout.footerSection;
    ctx.strokeStyle = theme.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_X, ft.y + 0.5);
    ctx.lineTo(POSTER_WIDTH - PAD_X, ft.y + 0.5);
    ctx.stroke();

    ctx.fillStyle = theme.textMuted;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillText('Generated locally by st-ledger · Zero cloud upload', PAD_X, ft.y + 24);

    ctx.textAlign = 'right';
    ctx.fillText(theme.subtitle, POSTER_WIDTH - PAD_X, ft.y + 24);
    ctx.textAlign = 'left';

    return { canvas, layout };
}

/**
 * Sanitize a character title for safe cross-platform PNG download filename.
 * @param {string} title
 * @param {string} dateKey
 */
export function buildPosterFileName(title, dateKey) {
    const cleanName =
        String(title || 'ledger')
            .trim()
            .replace(/[\\/:*?"<>|\s]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 36) || 'archive';
    const compactDate = String(dateKey || toLocalDateKey(Date.now())).replace(/-/g, '');
    return `ledger-${cleanName}-${compactDate}.png`;
}

/**
 * End-to-end async poster generator returning PNG DataURL + Blob + filename.
 * @param {string} targetAvatar
 * @param {object} [options]
 */
export async function generatePosterPng(targetAvatar, options = {}) {
    const payload = buildSharePayload(targetAvatar, options);
    const avatarImage =
        payload.options.showAvatar && payload.avatar
            ? await loadAvatarImageSafely(payload.avatar)
            : null;

    const { canvas, layout } = renderPosterToCanvas(payload, options.theme || 'obsidian', avatarImage);
    const dataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise((resolve) => {
        if (typeof canvas.toBlob === 'function') {
            canvas.toBlob((b) => resolve(b), 'image/png');
        } else {
            resolve(null);
        }
    });

    return {
        dataUrl,
        blob,
        width: layout.width * POSTER_SCALE,
        height: layout.height * POSTER_SCALE,
        fileName: buildPosterFileName(payload.title, payload.generatedDate),
        payload,
        layout,
    };
}
