/**
 * Editorial Dossier Share Poster module for st-ledger (v0.2.5).
 * Pure browser Canvas 2D API rendering with zero external dependencies / CDNs.
 *
 * Visual Language:
 * - "Editorial Magazine / Archival Dossier" — pure paper/ink canvas with procedural paper grain,
 *   razor-thin 1px hairline rules, generous 56px margins, and zero rounded gray dashboard boxes.
 * - Typographic contrast across Serif (titles, hero numerals, epigraph),
 *   Monospace (catalog indices, date spans, ticks), and restrained Sans (micro labels).
 * - Adaptive flush-grid heatmap (20w for <= 16w histories; 26w for longer histories; exact 638px width).
 * - Architectural stem + smooth Bezier area curve for 24h rhythm with nonlinear scaling (pow 0.58).
 * - Same-origin taint-free avatar loading with 76x76 archival geometric crosshair frame fallback.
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
    deriveAdaptiveThemeTokens,
    extractTavernRawPalette,
    formatDuration,
    formatNumber,
    getRelativeLuminance,
    parseCssColor,
    toLocalDateKey,
    toNonNegInt,
} from './utils.js';

export const POSTER_WIDTH = 750;
export const POSTER_SCALE = 2;

const ONE_DAY_MS = 86400000;
const PAD_X = 56;
const CONTENT_W = POSTER_WIDTH - PAD_X * 2; // 638px
const MAX_EPIGRAPH_LEN = 160;
const MAX_BRANCH_LIST = 5;
const MAX_BRANCH_NAME_CHARS = 32;

const FONT_SERIF =
    'Georgia, "Times New Roman", "Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", serif';
const FONT_MONO =
    '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';
const FONT_SANS =
    '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif';

/**
 * Three restrained editorial publication palettes (no clinical mint green).
 */
export const POSTER_THEMES = {
    obsidian: {
        id: 'obsidian',
        name: '墨夜刊物',
        subtitle: 'OBSIDIAN PRESS',
        bg: '#111112',
        cardBg: '#161618',
        border: 'rgba(237, 233, 225, 0.13)',
        divider: 'rgba(237, 233, 225, 0.13)',
        dividerStrong: 'rgba(237, 233, 225, 0.26)',
        rule: 'rgba(237, 233, 225, 0.13)',
        ruleStrong: 'rgba(237, 233, 225, 0.28)',
        frameBorder: 'rgba(237, 233, 225, 0.08)',
        textPrimary: '#EDE9E1',
        textSecondary: '#969087',
        textMuted: '#8A857D',
        inkMuted: '#969087',
        accent: '#C4A982',
        accentSoft: 'rgba(196, 169, 130, 0.14)',
        accentStroke: 'rgba(196, 169, 130, 0.45)',
        barFill: 'rgba(237, 233, 225, 0.34)',
        barPeak: '#C4A982',
        curveFill: 'rgba(196, 169, 130, 0.11)',
        curveStroke: 'rgba(196, 169, 130, 0.38)',
        heatmap: ['rgba(237, 233, 225, 0.03)', '#3E362B', '#685945', '#967F61', '#C4A982'],
        heatmapEmptyBorder: 'rgba(237, 233, 225, 0.09)',
        mixColors: ['#C4A982', '#8F7A5E', '#6E6962', '#4F4C47'],
        sealBorder: 'rgba(196, 169, 130, 0.48)',
        sealText: '#C4A982',
        quoteBar: '#C4A982',
        grainLight: true,
        swatch: ['#111112', '#EDE9E1', '#C4A982'],
    },
    parchment: {
        id: 'parchment',
        name: '纸本档案',
        subtitle: 'PARCHMENT ARCHIVE',
        bg: '#EAE2E2',
        cardBg: '#EFE8E8',
        border: 'rgba(35, 31, 32, 0.14)',
        divider: 'rgba(35, 31, 32, 0.14)',
        dividerStrong: 'rgba(35, 31, 32, 0.28)',
        rule: 'rgba(35, 31, 32, 0.14)',
        ruleStrong: 'rgba(35, 31, 32, 0.28)',
        frameBorder: 'rgba(35, 31, 32, 0.09)',
        textPrimary: '#231F20',
        textSecondary: '#665A5C',
        textMuted: '#6E6163',
        inkMuted: '#665A5C',
        accent: '#8F6A6C',
        accentSoft: 'rgba(143, 106, 108, 0.14)',
        accentStroke: 'rgba(143, 106, 108, 0.46)',
        barFill: 'rgba(35, 31, 32, 0.28)',
        barPeak: '#8F6A6C',
        curveFill: 'rgba(178, 149, 149, 0.22)',
        curveStroke: 'rgba(143, 106, 108, 0.48)',
        heatmap: ['rgba(35, 31, 32, 0.032)', '#CCB6B7', '#B69597', '#9F777A', '#83595D'],
        heatmapEmptyBorder: 'rgba(35, 31, 32, 0.10)',
        mixColors: ['#8F6A6C', '#B29595', '#8C7E80', '#B8ACAC'],
        sealBorder: 'rgba(143, 106, 108, 0.54)',
        sealText: '#8F6A6C',
        quoteBar: '#B29595',
        grainLight: false,
        swatch: ['#EAE2E2', '#231F20', '#8F6A6C'],
    },
    slate: {
        id: 'slate',
        name: '雾蓝图录',
        subtitle: 'SLATE CATALOGUE',
        bg: '#131820',
        cardBg: '#19202B',
        border: 'rgba(226, 232, 240, 0.13)',
        divider: 'rgba(226, 232, 240, 0.13)',
        dividerStrong: 'rgba(226, 232, 240, 0.25)',
        rule: 'rgba(226, 232, 240, 0.13)',
        ruleStrong: 'rgba(226, 232, 240, 0.28)',
        frameBorder: 'rgba(226, 232, 240, 0.08)',
        textPrimary: '#E2E8F0',
        textSecondary: '#8B9BB0',
        textMuted: '#7C8C9E',
        inkMuted: '#8B9BB0',
        accent: '#8EA7C2',
        accentSoft: 'rgba(142, 167, 194, 0.14)',
        accentStroke: 'rgba(142, 167, 194, 0.45)',
        barFill: 'rgba(226, 232, 240, 0.30)',
        barPeak: '#8EA7C2',
        curveFill: 'rgba(142, 167, 194, 0.11)',
        curveStroke: 'rgba(142, 167, 194, 0.40)',
        heatmap: ['rgba(226, 232, 240, 0.032)', '#2D3C4E', '#475E77', '#69839F', '#8EA7C2'],
        heatmapEmptyBorder: 'rgba(226, 232, 240, 0.09)',
        mixColors: ['#8EA7C2', '#647C96', '#4E5D70', '#384454'],
        sealBorder: 'rgba(142, 167, 194, 0.48)',
        sealText: '#8EA7C2',
        quoteBar: '#8EA7C2',
        grainLight: true,
        swatch: ['#131820', '#E2E8F0', '#8EA7C2'],
    },
};

/**
 * Helper: format an { r, g, b } object as rgba(r, g, b, alpha).
 */
function toRgba(rgb, alpha) {
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

/**
 * Check whether a raw palette object contains at least one non-empty color string.
 */
function hasRawPaletteValues(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const keys = ['blurTint', 'chatTint', 'bodyColor', 'emColor', 'quoteColor', 'borderColor', 'pageBg'];
    return keys.some((k) => typeof obj[k] === 'string' && obj[k].trim().length > 0);
}

/**
 * Build a full Canvas 2D poster theme object from live SillyTavern raw palette
 * or pre-derived `deriveAdaptiveThemeTokens` output.
 * Reuses `deriveAdaptiveThemeTokens` from `src/utils.js` (zero duplicated color math)
 * and guarantees 100% key parity with `POSTER_THEMES.obsidian` / `parchment`.
 *
 * @param {object|null} [rawPaletteOrTokens]
 */
export function buildTavernPosterTheme(rawPaletteOrTokens = null) {
    let derived = null;

    if (rawPaletteOrTokens && typeof rawPaletteOrTokens === 'object') {
        if (rawPaletteOrTokens.tokens && typeof rawPaletteOrTokens.tokens === 'object') {
            derived = rawPaletteOrTokens;
        } else if (typeof rawPaletteOrTokens['--st-ledger-bg'] === 'string') {
            const bgRgb = parseCssColor(rawPaletteOrTokens['--st-ledger-bg']);
            const isLight = bgRgb ? getRelativeLuminance(bgRgb) >= 0.45 : false;
            derived = { isLight, tokens: rawPaletteOrTokens };
        } else if (hasRawPaletteValues(rawPaletteOrTokens)) {
            derived = deriveAdaptiveThemeTokens(rawPaletteOrTokens);
        }
    }

    if (!derived) {
        const fallbackBase =
            rawPaletteOrTokens && rawPaletteOrTokens.isLight === true
                ? POSTER_THEMES.parchment
                : POSTER_THEMES.obsidian;
        return {
            ...fallbackBase,
            id: 'tavern',
            name: '随酒馆',
            subtitle: 'TAVERN EDITION',
            heatmap: fallbackBase.heatmap.slice(),
            mixColors: fallbackBase.mixColors.slice(),
            swatch: fallbackBase.swatch.slice(),
        };
    }

    const t = derived.tokens || {};
    const isLight = Boolean(derived.isLight);
    const fallbackBase = isLight ? POSTER_THEMES.parchment : POSTER_THEMES.obsidian;

    const bg = t['--st-ledger-bg'] || fallbackBase.bg;
    const cardBg = t['--st-ledger-surface'] || fallbackBase.cardBg;
    const textPrimary = t['--st-ledger-text'] || t['--st-ledger-ink'] || fallbackBase.textPrimary;
    const textSecondary = t['--st-ledger-ink-secondary'] || fallbackBase.textSecondary;
    const textMuted = t['--st-ledger-text-muted'] || t['--st-ledger-ink-muted'] || fallbackBase.textMuted;
    const accent =
        (isLight ? t['--st-ledger-accent-text'] || t['--st-ledger-accent-ink'] : t['--st-ledger-accent']) ||
        fallbackBase.accent;

    const inkRgb = parseCssColor(textPrimary) || (isLight ? { r: 35, g: 31, b: 32 } : { r: 237, g: 233, b: 225 });
    const accentRgb = parseCssColor(accent) || (isLight ? { r: 143, g: 106, b: 108 } : { r: 196, g: 169, b: 130 });

    const rule = t['--st-ledger-border'] || fallbackBase.rule;
    const ruleStrong = t['--st-ledger-border-strong'] || fallbackBase.ruleStrong;
    const frameBorder = t['--st-ledger-border-subtle'] || fallbackBase.frameBorder;

    const hm0 = toRgba(inkRgb, isLight ? 0.032 : 0.03);
    const hm1 = t['--st-ledger-hm-1'] || fallbackBase.heatmap[1];
    const hm2 = t['--st-ledger-hm-2'] || fallbackBase.heatmap[2];
    const hm3 = t['--st-ledger-hm-3'] || fallbackBase.heatmap[3];
    const hm4 = t['--st-ledger-hm-4'] || accent;

    return {
        id: 'tavern',
        name: '随酒馆',
        subtitle: 'TAVERN EDITION',
        bg,
        cardBg,
        border: rule,
        divider: rule,
        dividerStrong: ruleStrong,
        rule,
        ruleStrong,
        frameBorder,
        textPrimary,
        textSecondary,
        textMuted,
        inkMuted: textMuted,
        accent,
        accentSoft: t['--st-ledger-accent-soft'] || toRgba(accentRgb, 0.14),
        accentStroke: t['--st-ledger-accent-border'] || toRgba(accentRgb, 0.45),
        barFill: toRgba(inkRgb, isLight ? 0.28 : 0.34),
        barPeak: accent,
        curveFill: toRgba(accentRgb, isLight ? 0.13 : 0.14),
        curveStroke: toRgba(accentRgb, isLight ? 0.46 : 0.42),
        heatmap: [hm0, hm1, hm2, hm3, hm4],
        heatmapEmptyBorder: toRgba(inkRgb, isLight ? 0.10 : 0.09),
        mixColors: [accent, hm3, hm2, hm1],
        sealBorder: toRgba(accentRgb, isLight ? 0.54 : 0.48),
        sealText: accent,
        quoteBar: accent,
        grainLight: !isLight,
        swatch: [bg, textPrimary, accent],
    };
}

// Register static fallback metadata for the 4th dynamic 'tavern' theme
POSTER_THEMES.tavern = buildTavernPosterTheme(null);

export const POSTER_THEME_LIST = [
    POSTER_THEMES.tavern,
    POSTER_THEMES.obsidian,
    POSTER_THEMES.parchment,
    POSTER_THEMES.slate,
];

/**
 * Retrieve a poster theme by ID with obsidian fallback.
 * When themeId === 'tavern', dynamically builds the theme from dynamicSource
 * (or live SillyTavern DOM variables if running in a browser).
 *
 * @param {string} themeId
 * @param {object|null} [dynamicSource]
 */
export function getPosterTheme(themeId, dynamicSource = null) {
    if (themeId === 'tavern') {
        const source =
            dynamicSource !== null && dynamicSource !== undefined
                ? dynamicSource
                : extractTavernRawPalette();
        return buildTavernPosterTheme(source);
    }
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
 * @param {number} [maxChars=32]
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
 * Format YYYY-MM-DD as editorial dotted date YYYY.MM.DD.
 * @param {string|null} dateKey
 */
function toDottedDate(dateKey) {
    if (!dateKey) return '';
    return String(dateKey).replace(/-/g, '.');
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
 * Nonlinear height scaling for the 24-hour rhythm chart so extreme peaks
 * do not crush the remaining 23 hours flat against the baseline.
 * @param {number} value
 * @param {number} maxCount
 * @returns {number} ratio in [0, 1]
 */
export function scaleHourlyValue(value, maxCount) {
    const v = Number(value) || 0;
    const m = Number(maxCount) || 0;
    if (v <= 0 || m <= 0) return 0;
    const raw = Math.min(1, v / m);
    return Math.pow(raw, 0.58);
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
 * Adaptively choose heatmap window width aligned strictly to the 638px editorial grid:
 * - If all activity is within the most recent <= 16 weeks (or empty), use a 20-week view (cell 24px, gap 7px, weekday 25px -> 638px).
 * - Otherwise use the full 26-week panorama (cell 19px, gap 5px, weekday 19px -> 638px).
 * Also recalculates clean month labels and window active-day count aligned with masthead activeDays.
 *
 * @param {object} heatmap - 26-week heatmap matrix from computeTimeAnalytics
 * @param {{ firstDate: string|null, lastDate: string|null, spanDays: number, activeDays: number }} span
 * @param {number} [nowMs=Date.now()]
 */
export function selectAdaptiveHeatmapWindow(heatmap, span, nowMs = Date.now()) {
    const allCols = Array.isArray(heatmap?.columns) ? heatmap.columns : [];
    const totalCols = allCols.length;
    if (totalCols === 0) {
        return {
            weeks: 20,
            isCompactWindow: true,
            columns: [],
            monthLabels: [],
            windowActiveDays: 0,
            totalActiveDays: toNonNegInt(span?.activeDays),
        };
    }

    // Find earliest active column inside the 26-week matrix
    let earliestActiveCol = -1;
    for (let w = 0; w < totalCols; w++) {
        if (allCols[w].some((c) => !c.isFuture && (c.count > 0 || c.totalInteractions > 0))) {
            earliestActiveCol = w;
            break;
        }
    }

    // Check if the character has history older than 16 weeks (112 days) from now
    const todayUtc = dateKeyToUtcMs(toLocalDateKey(nowMs));
    const firstDateAgeDays =
        span?.firstDate ? Math.max(0, Math.round((todayUtc - dateKeyToUtcMs(span.firstDate)) / ONE_DAY_MS)) : 0;
    const activeWeeksFromEnd = earliestActiveCol >= 0 ? totalCols - earliestActiveCol : 0;

    let targetWeeks = 26;
    if (
        (span?.activeDays || 0) === 0 ||
        (firstDateAgeDays <= 112 && activeWeeksFromEnd <= 16)
    ) {
        targetWeeks = 20;
    }

    const displayCols = allCols.slice(-Math.min(targetWeeks, totalCols));

    // Recompute clean month labels anchored to the first week each month appears in displayCols
    const monthLabels = [];
    let lastMonth = -1;
    for (let w = 0; w < displayCols.length; w++) {
        const col = displayCols[w];
        if (!col || col.length === 0) continue;
        // Prefer the week containing the 1st of a month, or column 0 for the starting month
        let monthNum = Number(col[0].dateKey.slice(5, 7));
        if (w > 0) {
            const firstOfMonthCell = col.find((c) => !c.isFuture && c.dateKey.endsWith('-01'));
            if (firstOfMonthCell) {
                monthNum = Number(firstOfMonthCell.dateKey.slice(5, 7));
            }
        }
        if (monthNum !== lastMonth) {
            monthLabels.push({ weekIndex: w, label: `${monthNum}月` });
            lastMonth = monthNum;
        }
    }

    // Count active days in the displayed window consistently with masthead (totalInteractions > 0)
    let windowActiveDays = 0;
    for (const col of displayCols) {
        for (const cell of col) {
            if (!cell.isFuture && (cell.totalInteractions > 0 || cell.count > 0)) {
                windowActiveDays += 1;
            }
        }
    }

    return {
        weeks: displayCols.length,
        isCompactWindow: displayCols.length < 26,
        columns: displayCols,
        monthLabels,
        windowActiveDays,
        totalActiveDays: Math.max(windowActiveDays, toNonNegInt(span?.activeDays)),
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

    let title = '全角色综合档案';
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
        subtitle = `INDEXED ${formatNumber(globalSummary.characterCount)} CHARACTERS`;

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
            ? `${formatNumber(timeAnalytics.hourly.buckets[peakHour].aiCount)} 轮 · ${timeAnalytics.hourly.buckets[peakHour].pct.toFixed(0)}%`
            : '暂无记录';

    const highlights = {
        peakDayValue: timeAnalytics.peakDay
            ? `${formatNumber(timeAnalytics.peakDay.aiGenerations)} 轮`
            : '—',
        peakDaySub: timeAnalytics.peakDay ? toDottedDate(timeAnalytics.peakDay.dateKey) : '—',
        longestStreakValue: `${formatNumber(timeAnalytics.longestStreak.days)} 天`,
        longestStreakSub: timeAnalytics.longestStreak.startDate
            ? `${toDottedDate(timeAnalytics.longestStreak.startDate).slice(5)} — ${toDottedDate(timeAnalytics.longestStreak.endDate).slice(5)}`
            : '—',
        longestSessionValue: timeAnalytics.longestDurationSession
            ? formatDuration(timeAnalytics.longestDurationSession.durationMs)
            : '—',
        longestSessionSub: timeAnalytics.longestDurationSession
            ? toDottedDate(timeAnalytics.longestDurationSession.dateKey)
            : '—',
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

    const adaptiveHeatmap = selectAdaptiveHeatmapWindow(timeAnalytics.heatmap, span, nowMs);
    const generatedDate = toLocalDateKey(nowMs);

    return {
        isGlobal,
        targetAvatar: isGlobal ? 'all' : targetAvatar,
        avatar,
        title,
        subtitle,
        epigraph,
        generatedDate,
        generatedDateDotted: toDottedDate(generatedDate),
        generatedYear: generatedDate.slice(0, 4),
        eyebrow: isGlobal
            ? 'ARCHIVE // GLOBAL DOSSIER'
            : 'ARCHIVE // CHARACTER DOSSIER',
        span,
        personaTags,
        metrics,
        highlights,
        charts: {
            heatmap: adaptiveHeatmap,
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
            w += fontSize * 1.0;
        } else if (code >= 65 && code <= 90) {
            w += fontSize * 0.68;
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
 * Dynamically compute exact vertical geometry for the Editorial Dossier layout.
 * Pure function: runs identically in browser Canvas 2D and Node.js unit tests.
 *
 * @param {object} payload - Result from buildSharePayload
 * @param {{ measureTitle?: (s: string, fontSize: number) => number, measureEpigraph?: (s: string) => number, hasAvatarImage?: boolean }} [measurers]
 */
export function computePosterLayout(payload, measurers = {}) {
    const titleStr = payload.title || '未命名角色';
    const titleLen = Array.from(titleStr).length;
    const titleFontSize = titleLen > 14 ? 42 : 50;
    const titleLineHeight = Math.round(titleFontSize * 1.24);
    const epigraphFontSize = 18;
    const epigraphLineHeight = 30;

    const showPortrait = Boolean(payload.options?.showAvatar && measurers.hasAvatarImage);
    const portraitSize = 92;
    const sealSize = 76;
    const rightReserve = showPortrait ? portraitSize + 24 : sealSize + 24;
    const titleMaxWidth = CONTENT_W - rightReserve;

    const titleMeasureFn = measurers.measureTitle
        ? (s) => measurers.measureTitle(s, titleFontSize)
        : null;
    const titleLines = wrapTextLines(titleStr, titleMaxWidth, titleFontSize, titleMeasureFn, 3);
    const epigraphLines = payload.epigraph
        ? wrapTextLines(
              payload.epigraph,
              CONTENT_W - 28,
              epigraphFontSize,
              measurers.measureEpigraph || null,
              4,
          )
        : [];
    const hasEpigraph = epigraphLines.length > 0;

    let y = 46;

    // 1. Masthead (Eyebrow + double rule + Serif Title / Portrait or Archival Seal + Span + Index Tags + Epigraph)
    const mastheadStartY = y;
    const eyebrowY = y;
    y += 28; // Eyebrow baseline + double rule spacing

    const headerRowY = y + 18;
    const titleBlockH = Math.max(1, titleLines.length) * titleLineHeight;
    const spanLineH = 22;
    const subtitleH = payload.subtitle ? 20 : 0;
    const leftBlockH = titleBlockH + 12 + spanLineH + subtitleH;
    const rightBlockH = showPortrait ? portraitSize : sealSize;
    const headerRowH = Math.max(leftBlockH, rightBlockH);
    y = headerRowY + headerRowH;

    // Editorial index line for persona tags (slash-separated, no pill boxes)
    let tagsSection = null;
    if (payload.options?.showPersonaTags && Array.isArray(payload.personaTags) && payload.personaTags.length > 0) {
        y += hasEpigraph ? 16 : 10;
        tagsSection = {
            y,
            height: 20,
            tags: payload.personaTags,
        };
        y += 20;
    }

    // Open-air serif epigraph quote (no background box)
    let epigraphBox = null;
    if (hasEpigraph) {
        y += 22;
        const epH = epigraphLines.length * epigraphLineHeight + 6;
        epigraphBox = {
            y,
            height: epH,
            lines: epigraphLines,
            fontSize: epigraphFontSize,
            lineHeight: epigraphLineHeight,
        };
        y += epH;
    }

    const masthead = {
        y: mastheadStartY,
        eyebrowY,
        doubleRuleY: eyebrowY + 18,
        headerRowY,
        headerRowH,
        leftBlockH,
        showPortrait,
        portraitSize,
        sealSize,
        titleLines,
        titleFontSize,
        titleLineHeight,
        epigraphBox,
        height: y - mastheadStartY,
    };

    // 2. Hero Typographic Band (3-column serif big numbers + breakdown bar + 4-column highlights)
    y += hasEpigraph ? 30 : 22;
    const heroTopY = y;
    const heroNumbersH = 104;
    const breakdownY = heroTopY + heroNumbersH + 8;
    const breakdownH = 38;
    const highlightsY = breakdownY + breakdownH + 16;
    const highlightsH = 74;
    const heroBottomY = highlightsY + highlightsH;

    const metricsSection = {
        y: heroTopY,
        numbersY: heroTopY + 18,
        numbersH: heroNumbersH,
        colW: CONTENT_W / 3,
        breakdownY,
        breakdownH,
        height: breakdownY + breakdownH - heroTopY,
    };

    const highlightsSection = {
        y: highlightsY,
        colW: CONTENT_W / 4,
        height: highlightsH,
    };

    y = heroBottomY;

    // 3. Adaptive Flush-Grid Heatmap (20w: 25 + 20*24 + 19*7 = 638px; 26w: 19 + 26*19 + 25*5 = 638px)
    let heatmapSection = null;
    let hourlySection = null;
    if (payload.options?.showCharts) {
        const hmWeeks = Math.max(1, payload.charts?.heatmap?.weeks || 26);
        const isCompact = hmWeeks <= 20;
        const weekdayW = isCompact ? 25 : 19;
        const cellSize = isCompact ? 24 : 19;
        const cellGap = isCompact ? 7 : 5;
        const gridH = 7 * cellSize + 6 * cellGap;

        y += 32;
        const hmH = 54 + gridH + 10;
        heatmapSection = {
            y,
            height: hmH,
            weeks: hmWeeks,
            weekdayW,
            cellSize,
            cellGap,
            gridH,
        };
        y += hmH;

        y += 30;
        const hrH = 186;
        hourlySection = {
            y,
            height: hrH,
        };
        y += hrH;
    }

    // 5. Worldline Brief (open hairline 4-column band + optional clean index list)
    let branchesSection = null;
    if (payload.options?.showBranches && payload.branchInfo?.hasBranchData) {
        y += 30;
        const branchList =
            payload.options.includeBranchNames && Array.isArray(payload.branchInfo.branches)
                ? payload.branchInfo.branches
                : [];
        const baseBranchH = 98;
        const listGap = branchList.length > 0 ? 16 : 0;
        const listRowsH = branchList.length * 26;
        const brH = baseBranchH + listGap + listRowsH;

        branchesSection = {
            y,
            height: brH,
            baseHeight: baseBranchH,
            branches: branchList,
        };
        y += brH;
    }

    // 6. Editorial Footer (double hairline rule + catalog line)
    y += 38;
    const footerSection = {
        y,
        height: 40,
    };
    y += footerSection.height + 28;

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
            // Try fallback URL or degrade to serif seal
        }
    }

    avatarCache.set(avatar, null);
    return null;
}

/* ============================================================================
 * Procedural Film / Paper Grain Texture (Zero External Assets)
 * ========================================================================== */

/** @type {Map<string, HTMLCanvasElement>} */
const grainTileCache = new Map();

/**
 * Create a deterministic 128x128 monochrome noise tile for subtle paper/film grain.
 * @param {boolean} lightNoise - true for dark themes (light speckles), false for parchment (dark speckles)
 */
function getGrainTile(lightNoise) {
    const key = lightNoise ? 'light' : 'dark';
    if (grainTileCache.has(key)) return grainTileCache.get(key);
    if (typeof document === 'undefined') return null;

    const tile = document.createElement('canvas');
    tile.width = 128;
    tile.height = 128;
    const tctx = tile.getContext('2d');
    if (!tctx || typeof tctx.createImageData !== 'function') return null;

    const imgData = tctx.createImageData(128, 128);
    const data = imgData.data;
    // Fast deterministic LCG PRNG so every render has refined consistent grain
    let seed = lightNoise ? 133742 : 918273;
    const tone = lightNoise ? 245 : 28;

    for (let i = 0; i < data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const rnd = (seed >>> 24) / 255;
        // Subtle 0.025 max alpha paper texture
        const alpha = Math.round(rnd * 255 * 0.028);
        data[i] = tone;
        data[i + 1] = tone;
        data[i + 2] = tone;
        data[i + 3] = alpha;
    }

    tctx.putImageData(imgData, 0, 0);
    grainTileCache.set(key, tile);
    return tile;
}

/* ============================================================================
 * Native Canvas 2D Editorial Primitives & Poster Renderer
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

function drawHairlineH(ctx, x1, x2, y, color, lineWidth = 1) {
    const snapped = Math.round(y) + 0.5;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(x1, snapped);
    ctx.lineTo(x2, snapped);
    ctx.stroke();
}

function drawHairlineV(ctx, x, y1, y2, color, lineWidth = 1) {
    const snapped = Math.round(x) + 0.5;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(snapped, y1);
    ctx.lineTo(snapped, y2);
    ctx.stroke();
}

function drawDoubleRule(ctx, x1, x2, y, primaryColor, secondaryColor, flip = false) {
    if (!flip) {
        drawHairlineH(ctx, x1, x2, y, primaryColor, 1);
        drawHairlineH(ctx, x1, x2, y + 3, secondaryColor, 0.5);
    } else {
        drawHairlineH(ctx, x1, x2, y, secondaryColor, 0.5);
        drawHairlineH(ctx, x1, x2, y + 3, primaryColor, 1);
    }
}

/**
 * Draw a refined portrait (92x92, subtle 4px corners + hairline inset) when avatar is enabled & loaded.
 */
function drawEditorialPortrait(ctx, x, y, size, avatarImage, theme) {
    const radius = 4;
    ctx.save();
    traceRoundRect(ctx, x, y, size, size, radius);
    ctx.clip();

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

    // Outer hairline + delicate inner inset border
    traceRoundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, radius);
    ctx.strokeStyle = theme.dividerStrong;
    ctx.lineWidth = 1;
    ctx.stroke();

    traceRoundRect(ctx, x + 3.5, y + 3.5, size - 7, size - 7, Math.max(1, radius - 2));
    ctx.strokeStyle = theme.frameBorder;
    ctx.lineWidth = 0.75;
    ctx.stroke();
}

/**
 * Draw an archival geometric crosshair emblem (76x76 sharp gallery frame, zero Chinese characters):
 * 1. Crisp 1px 0-radius outer square (76x76)
 * 2. 5px-inset 0.6px inner square (66x66)
 * 3. Four 0.75px diagonal arms from inner corners stopping cleanly at a 10px center clearance radius
 * 4. Central 4.5px hollow diamond (0.9px accent stroke) with a 1.2px solid accent center dot
 */
function drawEditorialSeal(ctx, x, y, size, _title, theme) {
    const px = Math.round(x);
    const py = Math.round(y);
    const cx = px + size / 2;
    const cy = py + size / 2;

    // 1. Outer sharp frame (1px)
    ctx.strokeStyle = theme.ruleStrong || theme.dividerStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);

    // 2. Inner frame inset by 5px (66x66, 0.6px)
    const inset = 5;
    const ix1 = px + inset + 0.5;
    const iy1 = py + inset + 0.5;
    const iw = size - inset * 2 - 1;
    const ih = size - inset * 2 - 1;
    const ix2 = ix1 + iw;
    const iy2 = iy1 + ih;
    ctx.strokeStyle = theme.rule || theme.divider;
    ctx.lineWidth = 0.6;
    ctx.strokeRect(ix1, iy1, iw, ih);

    // 3. Broken diagonal cross lines (0.75px, 0.45 opacity, 10px center clearance radius)
    const clearOffset = 10 / Math.SQRT2;
    ctx.save();
    ctx.strokeStyle = theme.inkMuted || theme.textSecondary;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    // Top-left arm
    ctx.moveTo(ix1, iy1);
    ctx.lineTo(cx - clearOffset, cy - clearOffset);
    // Top-right arm
    ctx.moveTo(ix2, iy1);
    ctx.lineTo(cx + clearOffset, cy - clearOffset);
    // Bottom-left arm
    ctx.moveTo(ix1, iy2);
    ctx.lineTo(cx - clearOffset, cy + clearOffset);
    // Bottom-right arm
    ctx.moveTo(ix2, iy2);
    ctx.lineTo(cx + clearOffset, cy + clearOffset);
    ctx.stroke();
    ctx.restore();

    // 4. Center hollow micro-diamond (radius 4.5px, 0.9px accent) + 1.2px solid dot
    const r = 4.5;
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.arc(cx, cy, 1.2, 0, Math.PI * 2);
    ctx.fill();
}

/**
 * Draw the borderless editorial adaptive heatmap section strictly flush to 638px (PAD_X..750-PAD_X).
 */
function drawEditorialHeatmap(ctx, section, heatmap, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;
    const mutedInk = theme.inkMuted || theme.textSecondary;

    // Top section rule
    drawHairlineH(ctx, x, x + w, y, theme.divider, 1);

    // Header row
    const titleY = y + 24;
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `500 13px ${FONT_SANS}`;
    ctx.fillText('活跃热力图', x, titleY);

    const windowSummary =
        heatmap.totalActiveDays > heatmap.windowActiveDays
            ? `近 ${heatmap.weeks} 周 · 窗口内活跃 ${formatNumber(heatmap.windowActiveDays)} 天 / 累计 ${formatNumber(heatmap.totalActiveDays)} 天`
            : `近 ${heatmap.weeks} 周 · 活跃 ${formatNumber(heatmap.windowActiveDays)} 天`;
    ctx.fillStyle = mutedInk;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillText(windowSummary, x + 78, titleY);

    // High-contrast top-right legend (explicitly re-applying mutedInk for both '多' and '少')
    const legendCell = 10;
    const legendGap = 3;
    const legendRight = x + w;
    ctx.font = `400 11px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = mutedInk;
    ctx.fillText('多', legendRight, titleY);

    let lx = legendRight - 18 - legendCell;
    for (let lvl = 4; lvl >= 0; lvl--) {
        fillRoundRect(ctx, lx, titleY - 9, legendCell, legendCell, 2, theme.heatmap[lvl]);
        if (lvl === 0 && theme.heatmapEmptyBorder) {
            traceRoundRect(ctx, lx + 0.25, titleY - 8.75, legendCell - 0.5, legendCell - 0.5, 2);
            ctx.strokeStyle = theme.heatmapEmptyBorder;
            ctx.lineWidth = 0.5;
            ctx.stroke();
        }
        lx -= legendCell + legendGap;
    }

    // Explicitly restore inkMuted before drawing '少' (fixes invisible '少' bug)
    ctx.fillStyle = mutedInk;
    ctx.fillText('少', lx + legendCell - 3, titleY);
    ctx.textAlign = 'left';

    // Exact flush-grid geometry: weekdayW + weeks*cellSize + (weeks-1)*cellGap === 638px
    const cols = Array.isArray(heatmap.columns) ? heatmap.columns : [];
    const cellSize = section.cellSize;
    const cellGap = section.cellGap;
    const weekdayW = section.weekdayW || (cols.length <= 20 ? 25 : 19);
    const gridStartX = x + weekdayW;
    const monthY = y + 48;
    const gridStartY = y + 58;

    // Month labels aligned directly above column starts
    const monthByWeek = new Map();
    for (const m of heatmap.monthLabels || []) {
        monthByWeek.set(m.weekIndex, m.label);
    }
    ctx.fillStyle = mutedInk;
    ctx.font = `400 10.5px ${FONT_MONO}`;
    let lastLabelRight = -1;
    for (let wIdx = 0; wIdx < cols.length; wIdx++) {
        const label = monthByWeek.get(wIdx);
        if (!label) continue;
        const cx = gridStartX + wIdx * (cellSize + cellGap);
        if (cx > lastLabelRight + 8) {
            ctx.fillText(label, cx, monthY);
            lastLabelRight = cx + ctx.measureText(label).width;
        }
    }

    // Weekday ticks flush with left 56px margin
    const weekdayLabels = { 1: '一', 3: '三', 5: '五' };
    ctx.fillStyle = mutedInk;
    ctx.font = `400 10px ${FONT_SANS}`;
    ctx.textAlign = 'left';
    for (const [rowIdxStr, txt] of Object.entries(weekdayLabels)) {
        const rowIdx = Number(rowIdxStr);
        const cy = gridStartY + rowIdx * (cellSize + cellGap) + cellSize * 0.72;
        ctx.fillText(txt, x, cy);
    }

    // Swiss-grid cells: whisper-thin 0.5px framed empty cells + rich filled levels 1..4
    const cellRadius = 2;
    for (let wIdx = 0; wIdx < cols.length; wIdx++) {
        const col = cols[wIdx];
        const cx = gridStartX + wIdx * (cellSize + cellGap);
        for (let dIdx = 0; dIdx < col.length; dIdx++) {
            const cell = col[dIdx];
            if (cell.isFuture) continue;
            const cy = gridStartY + dIdx * (cellSize + cellGap);
            const lvl = Math.min(4, Math.max(0, cell.level || 0));
            fillRoundRect(ctx, cx, cy, cellSize, cellSize, cellRadius, theme.heatmap[lvl]);
            if (lvl === 0 && theme.heatmapEmptyBorder) {
                traceRoundRect(ctx, cx + 0.25, cy + 0.25, cellSize - 0.5, cellSize - 0.5, cellRadius);
                ctx.strokeStyle = theme.heatmapEmptyBorder;
                ctx.lineWidth = 0.5;
                ctx.stroke();
            }
        }
    }
}

/**
 * Draw the borderless 24-hour rhythm chart using an architectural stem plot
 * layered over a whisper-soft smooth Bezier area curve with nonlinear height scaling.
 */
function drawEditorialHourly(ctx, section, hourly, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;

    drawHairlineH(ctx, x, x + w, y, theme.divider, 1);

    // Header
    const titleY = y + 24;
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `500 13px ${FONT_SANS}`;
    ctx.fillText('24 小时作息节律', x, titleY);

    const peakText =
        hourly.total > 0 && hourly.peakHours?.length > 0
            ? `PEAK ${hourly.peakHours.slice(0, 2).join(' / ')}  ·  ${formatNumber(hourly.total)} TURNS`
            : 'NO TIMESTAMPS YET';
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(peakText, x + w, titleY);
    ctx.textAlign = 'left';

    // Plot area (zero background battery slots!)
    const plotX = x + 10;
    const plotW = w - 20;
    const plotTop = y + 58;
    const plotH = 98;
    const baselineY = plotTop + plotH;

    // Subtle mid-height reference hairline
    ctx.save();
    ctx.setLineDash([2, 4]);
    drawHairlineH(ctx, plotX, plotX + plotW, plotTop + plotH * 0.5, theme.frameBorder, 1);
    ctx.restore();

    const buckets = Array.isArray(hourly.buckets) ? hourly.buckets : [];
    const maxCount = hourly.maxCount || 0;
    const stepX = plotW / 23;

    const points = [];
    for (let i = 0; i < 24; i++) {
        const b = buckets[i] || {
            hour: i,
            shortLabel: String(i).padStart(2, '0'),
            aiCount: 0,
            isPeak: false,
        };
        const scaled = scaleHourlyValue(b.aiCount, maxCount);
        const hPx = b.aiCount > 0 ? Math.max(6, scaled * (plotH - 6)) : 0;
        points.push({
            x: plotX + i * stepX,
            y: baselineY - hPx,
            bucket: b,
            active: b.aiCount > 0,
        });
    }

    // Layer 1: Smooth Bezier area ribbon & whisper-thin curve stroke
    if (maxCount > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(points[0].x, baselineY);
        ctx.lineTo(points[0].x, points[0].y);
        for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i];
            const p1 = points[i + 1];
            const midX = (p0.x + p1.x) / 2;
            ctx.bezierCurveTo(midX, p0.y, midX, p1.y, p1.x, p1.y);
        }
        ctx.lineTo(points[points.length - 1].x, baselineY);
        ctx.closePath();
        ctx.fillStyle = theme.curveFill;
        ctx.fill();

        // Top curve hairline
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i];
            const p1 = points[i + 1];
            const midX = (p0.x + p1.x) / 2;
            ctx.bezierCurveTo(midX, p0.y, midX, p1.y, p1.x, p1.y);
        }
        ctx.strokeStyle = theme.curveStroke;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();
    }

    // Layer 2: Crisp baseline
    drawHairlineH(ctx, plotX - 4, plotX + plotW + 4, baselineY, theme.dividerStrong, 1);

    // Layer 3: Architectural vertical stems + top micro dots + peak annotations
    const majorTicks = new Set([0, 6, 12, 18, 23]);
    let lastPeakLabelX = -100;

    for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const b = pt.bucket;

        if (pt.active) {
            // Vertical stem
            ctx.strokeStyle = b.isPeak ? theme.barPeak : theme.barFill;
            ctx.lineWidth = b.isPeak ? 2 : 1.25;
            ctx.beginPath();
            ctx.moveTo(pt.x, baselineY);
            ctx.lineTo(pt.x, pt.y);
            ctx.stroke();

            // Micro top dot
            ctx.fillStyle = b.isPeak ? theme.barPeak : theme.textSecondary;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, b.isPeak ? 3.5 : 2.2, 0, Math.PI * 2);
            ctx.fill();

            if (b.isPeak) {
                // Subtle editorial halo ring around peak point
                ctx.strokeStyle = theme.accentStroke;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 6.5, 0, Math.PI * 2);
                ctx.stroke();

                if (pt.x - lastPeakLabelX > 28) {
                    ctx.fillStyle = theme.accent;
                    ctx.font = `600 11px ${FONT_MONO}`;
                    ctx.textAlign = 'center';
                    ctx.fillText(formatNumber(b.aiCount), pt.x, Math.max(y + 47, pt.y - 11));
                    lastPeakLabelX = pt.x;
                }
            }
        } else {
            // Minimal tick mark on baseline for quiet hours
            ctx.fillStyle = theme.divider;
            ctx.fillRect(pt.x - 0.5, baselineY - 2, 1, 2);
        }

        if (majorTicks.has(i)) {
            ctx.fillStyle = theme.textSecondary;
            ctx.font = `400 10.5px ${FONT_MONO}`;
            ctx.textAlign = 'center';
            ctx.fillText(b.shortLabel, pt.x, baselineY + 18);
        }
    }
    ctx.textAlign = 'left';
}

/**
 * Draw the borderless 3-column Worldline Brief section (mirroring the 3-column hero metrics grid)
 * with optional indexed branch list.
 */
function drawEditorialBranches(ctx, section, branchInfo, theme) {
    const x = PAD_X;
    const y = section.y;
    const w = CONTENT_W;

    drawHairlineH(ctx, x, x + w, y, theme.divider, 1);

    const titleY = y + 24;
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `500 13px ${FONT_SANS}`;
    ctx.fillText('世界线简报', x, titleY);

    ctx.fillStyle = theme.inkMuted || theme.textSecondary;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(
        section.branches.length > 0 ? '附带主要分支档案名' : '分支名已隐去',
        x + w,
        titleY,
    );
    ctx.textAlign = 'left';

    const cols = [
        { label: '世界线文件', value: formatNumber(branchInfo.chatCount) },
        { label: '分叉节点', value: formatNumber(branchInfo.branchPoints) },
        { label: '重叠节省', value: formatNumber(branchInfo.savedFloors) },
    ];
    const colW = w / cols.length;
    const rowY = y + 46;

    cols.forEach((col, idx) => {
        const cx = x + idx * colW;
        if (idx > 0) {
            drawHairlineV(ctx, cx, rowY + 2, rowY + 42, theme.divider, 1);
        }
        const padLeft = idx === 0 ? 0 : 20;
        ctx.fillStyle = theme.inkMuted || theme.textSecondary;
        ctx.font = `400 11.5px ${FONT_SANS}`;
        ctx.fillText(col.label, cx + padLeft, rowY + 13);

        ctx.fillStyle = theme.textPrimary;
        ctx.font = `600 22px ${FONT_SERIF}`;
        ctx.fillText(col.value, cx + padLeft, rowY + 41);
    });

    if (section.branches.length > 0) {
        const listTop = y + section.baseHeight;
        drawHairlineH(ctx, x, x + w, listTop, theme.frameBorder, 1);

        section.branches.forEach((br, idx) => {
            const ry = listTop + 22 + idx * 26;
            const indexLabel = String(idx + 1).padStart(2, '0');

            ctx.fillStyle = theme.accent;
            ctx.font = `500 11px ${FONT_MONO}`;
            ctx.fillText(indexLabel, x, ry);

            ctx.fillStyle = theme.textPrimary;
            ctx.font = `400 12.5px ${FONT_SANS}`;
            ctx.fillText(br.name, x + 26, ry);

            ctx.fillStyle = theme.textSecondary;
            ctx.font = `400 11px ${FONT_MONO}`;
            ctx.textAlign = 'right';
            ctx.fillText(`净延伸 ${formatNumber(br.netDepth)} 层 · 总 ${formatNumber(br.totalFloors)} 层`, x + w, ry);
            ctx.textAlign = 'left';
        });
    }
}

/**
 * Pick responsive serif numeral font size so huge numbers never overflow column width.
 */
function pickHeroNumFontSize(text, maxColW) {
    const len = String(text || '').length;
    if (len >= 9 || maxColW < 180) return 38;
    if (len >= 7) return 44;
    return 54;
}

/**
 * Render an Editorial Dossier poster onto a 2x HTMLCanvasElement.
 * @param {object} payload
 * @param {string} [themeId='obsidian']
 * @param {HTMLImageElement|null} [avatarImage=null]
 * @param {object|null} [dynamicThemeSource=null]
 * @returns {{ canvas: HTMLCanvasElement, layout: object }}
 */
export function renderPosterToCanvas(payload, themeId = 'obsidian', avatarImage = null, dynamicThemeSource = null) {
    const theme = getPosterTheme(themeId, dynamicThemeSource);
    const canvas = document.createElement('canvas');
    const measureCtx = canvas.getContext('2d');

    const hasAvatarImage = Boolean(
        payload.options?.showAvatar &&
            avatarImage &&
            avatarImage.width > 0 &&
            avatarImage.height > 0,
    );

    const measurers = { hasAvatarImage };
    if (measureCtx) {
        measurers.measureTitle = (s, fontSize) => {
            measureCtx.font = `600 ${fontSize}px ${FONT_SERIF}`;
            return measureCtx.measureText(s).width;
        };
        measurers.measureEpigraph = (s) => {
            measureCtx.font = `400 18px ${FONT_SERIF}`;
            return measureCtx.measureText(s).width;
        };
    }

    const layout = computePosterLayout(payload, measurers);
    canvas.width = layout.width * POSTER_SCALE;
    canvas.height = layout.height * POSTER_SCALE;

    const ctx = canvas.getContext('2d');
    ctx.scale(POSTER_SCALE, POSTER_SCALE);

    // 0. Pure Editorial Canvas + Procedural Film/Paper Grain
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, layout.width, layout.height);

    const grainTile = getGrainTile(Boolean(theme.grainLight));
    if (grainTile && typeof ctx.createPattern === 'function') {
        const pattern = ctx.createPattern(grainTile, 'repeat');
        if (pattern) {
            ctx.fillStyle = pattern;
            ctx.fillRect(0, 0, layout.width, layout.height);
        }
    }

    // Whisper-thin editorial outer page border
    ctx.strokeStyle = theme.frameBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(18.5, 18.5, layout.width - 37, layout.height - 37);

    // 1. Masthead (Book Cover / Archival Title Page)
    const mh = layout.masthead;
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillText(payload.eyebrow, PAD_X, mh.eyebrowY + 9);

    ctx.textAlign = 'right';
    ctx.fillText(payload.generatedDateDotted || payload.generatedDate, POSTER_WIDTH - PAD_X, mh.eyebrowY + 9);
    ctx.textAlign = 'left';

    // Top double hairline rule
    drawDoubleRule(ctx, PAD_X, POSTER_WIDTH - PAD_X, mh.doubleRuleY, theme.dividerStrong, theme.divider, false);

    // Right side: Portrait (when enabled & loaded) OR 76x76 archival geometric crosshair emblem
    if (hasAvatarImage) {
        drawEditorialPortrait(
            ctx,
            POSTER_WIDTH - PAD_X - mh.portraitSize,
            mh.headerRowY + Math.max(2, Math.round((mh.headerRowH - mh.portraitSize) / 2)),
            mh.portraitSize,
            avatarImage,
            theme,
        );
    } else {
        drawEditorialSeal(
            ctx,
            POSTER_WIDTH - PAD_X - mh.sealSize,
            mh.headerRowY + Math.max(2, Math.round((mh.headerRowH - mh.sealSize) / 2)),
            mh.sealSize,
            payload.title,
            theme,
        );
    }

    // Left side: Large Serif Title
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `600 ${mh.titleFontSize}px ${FONT_SERIF}`;
    mh.titleLines.forEach((line, idx) => {
        ctx.fillText(line, PAD_X, mh.headerRowY + mh.titleFontSize * 0.92 + idx * mh.titleLineHeight);
    });

    // Active span in monospace
    const spanY = mh.headerRowY + mh.titleLines.length * mh.titleLineHeight + 16;
    const spanText =
        payload.span.firstDate && payload.span.lastDate
            ? `${toDottedDate(payload.span.firstDate)} — ${toDottedDate(payload.span.lastDate)}  ·  ${formatNumber(payload.span.spanDays)} DAYS  ·  ${formatNumber(payload.span.activeDays)} ACTIVE`
            : 'NO DATED ACTIVITY RECORDED';
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillText(spanText, PAD_X, spanY);

    if (payload.subtitle) {
        ctx.fillStyle = theme.textMuted;
        ctx.font = `400 11px ${FONT_MONO}`;
        ctx.fillText(payload.subtitle, PAD_X, spanY + 20);
    }

    // Persona tags as a restrained slash-separated typographic index line (zero capsules!)
    if (layout.tagsSection) {
        const indexLine = layout.tagsSection.tags.join('   /   ');
        ctx.fillStyle = theme.textSecondary;
        ctx.font = `400 12.5px ${FONT_SANS}`;
        ctx.fillText(indexLine, PAD_X, layout.tagsSection.y + 14);
    }

    // Open-air Serif Epigraph Quote (zero gray card background!)
    if (mh.epigraphBox) {
        const eb = mh.epigraphBox;
        // Delicate accent vertical bar on left
        ctx.fillStyle = theme.quoteBar;
        ctx.fillRect(PAD_X, eb.y + 4, 2, eb.height - 10);

        // Faint serif opening quotation mark accent
        ctx.fillStyle = theme.accentSoft;
        ctx.font = `600 32px ${FONT_SERIF}`;
        ctx.fillText('“', PAD_X + 10, eb.y + 22);

        ctx.fillStyle = theme.textPrimary;
        ctx.font = `400 ${eb.fontSize}px ${FONT_SERIF}`;
        eb.lines.forEach((line, idx) => {
            ctx.fillText(line, PAD_X + 20, eb.y + 22 + idx * eb.lineHeight);
        });
    }

    // 2. Hero Typographic Band (Borderless 3-column big serif metrics + mix bar + 4-column highlights)
    const ms = layout.metricsSection;
    const m = payload.metrics;

    // Band top hairline
    drawHairlineH(ctx, PAD_X, POSTER_WIDTH - PAD_X, ms.y, theme.dividerStrong, 1);

    const heroCols = [
        {
            label: '真实生成 (AI)',
            value: formatNumber(m.totalGenerations),
            accent: true,
        },
        {
            label: '用户发言',
            value: formatNumber(m.userTurns),
            accent: false,
        },
        {
            label: '去重有效楼层',
            value: m.effectiveFloors !== null ? formatNumber(m.effectiveFloors) : '—',
            accent: false,
        },
    ];

    heroCols.forEach((col, idx) => {
        const cx = PAD_X + idx * ms.colW;
        if (idx > 0) {
            drawHairlineV(ctx, cx, ms.numbersY + 2, ms.numbersY + 78, theme.divider, 1);
        }
        const padLeft = idx === 0 ? 0 : 20;

        ctx.fillStyle = theme.textSecondary;
        ctx.font = `400 12px ${FONT_SANS}`;
        ctx.fillText(col.label, cx + padLeft, ms.numbersY + 14);

        const numSize = pickHeroNumFontSize(col.value, ms.colW - padLeft - 8);
        ctx.fillStyle = col.accent ? theme.accent : theme.textPrimary;
        ctx.font = `600 ${numSize}px ${FONT_SERIF}`;
        ctx.fillText(col.value, cx + padLeft, ms.numbersY + 72);
    });

    // Composition ratio micro-bar + mono breakdown line
    const totalMix = m.normal + m.swipe + m.regenerate + m.continue;
    const barY = ms.breakdownY + 4;
    if (totalMix > 0) {
        const segs = [m.normal, m.swipe, m.regenerate, m.continue];
        let bx = PAD_X;
        segs.forEach((val, idx) => {
            if (val <= 0) return;
            const sw = Math.max(2, (val / totalMix) * CONTENT_W);
            ctx.fillStyle = theme.mixColors[idx] || theme.accent;
            ctx.fillRect(bx, barY, Math.min(sw, PAD_X + CONTENT_W - bx), 2.5);
            bx += sw + 1.5;
        });
    } else {
        drawHairlineH(ctx, PAD_X, POSTER_WIDTH - PAD_X, barY + 1, theme.divider, 1);
    }

    const rerollText = m.rerollRate !== null ? `${m.rerollRate.toFixed(2)}x` : '—';
    const breakdownText = `正常 ${formatNumber(m.normal)}  ·  Swipe ${formatNumber(m.swipe)}  ·  刷新 ${formatNumber(m.regenerate)}  ·  续写 ${formatNumber(m.continue)}  ·  重 Roll ${rerollText}${m.hasManualAdjust ? '  ·  已校准' : ''}`;
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillText(breakdownText, PAD_X, ms.breakdownY + 26);

    // Light separator between hero numbers & highlights
    const hs = layout.highlightsSection;
    drawHairlineH(ctx, PAD_X, POSTER_WIDTH - PAD_X, hs.y - 6, theme.divider, 1);

    const hl = payload.highlights;
    const highlightItems = [
        { label: '单日最高', value: hl.peakDayValue, sub: hl.peakDaySub },
        { label: '最长连续', value: hl.longestStreakValue, sub: hl.longestStreakSub },
        { label: '最长连聊', value: hl.longestSessionValue, sub: hl.longestSessionSub },
        { label: '最常相见', value: hl.peakHourValue, sub: hl.peakHourSub },
    ];

    highlightItems.forEach((item, idx) => {
        const cx = PAD_X + idx * hs.colW;
        if (idx > 0) {
            drawHairlineV(ctx, cx, hs.y + 8, hs.y + 62, theme.divider, 1);
        }
        const padLeft = idx === 0 ? 0 : 14;

        ctx.fillStyle = theme.textSecondary;
        ctx.font = `400 11.5px ${FONT_SANS}`;
        ctx.fillText(item.label, cx + padLeft, hs.y + 20);

        ctx.fillStyle = theme.textPrimary;
        ctx.font = `700 17px ${FONT_SERIF}`;
        ctx.fillText(truncateText(item.value, 14), cx + padLeft, hs.y + 44);

        ctx.fillStyle = theme.textMuted;
        ctx.font = `400 10.5px ${FONT_MONO}`;
        ctx.fillText(truncateText(item.sub, 18), cx + padLeft, hs.y + 62);
    });

    // 3. Adaptive Activity Heatmap
    if (layout.heatmapSection) {
        drawEditorialHeatmap(ctx, layout.heatmapSection, payload.charts.heatmap, theme);
    }

    // 4. 24-Hour Architectural Rhythm
    if (layout.hourlySection) {
        drawEditorialHourly(ctx, layout.hourlySection, payload.charts.hourly, theme);
    }

    // 5. Worldline Brief
    if (layout.branchesSection) {
        drawEditorialBranches(ctx, layout.branchesSection, payload.branchInfo, theme);
    }

    // 6. Editorial Footer (double hairline rule + catalog colophon)
    const ft = layout.footerSection;
    drawDoubleRule(ctx, PAD_X, POSTER_WIDTH - PAD_X, ft.y, theme.dividerStrong, theme.divider, true);

    ctx.fillStyle = theme.textSecondary;
    ctx.font = `400 10.5px ${FONT_MONO}`;
    ctx.fillText('ST-LEDGER · LOCAL ARCHIVE · ZERO CLOUD', PAD_X, ft.y + 24);

    ctx.textAlign = 'right';
    ctx.fillText(`${theme.subtitle} · ${payload.generatedYear || ''}`, POSTER_WIDTH - PAD_X, ft.y + 24);
    ctx.textAlign = 'left';

    return { canvas, layout };
}

/**
 * Compatibility alias for renderPosterToCanvas.
 */
export const renderSharePoster = renderPosterToCanvas;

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

    const { canvas, layout } = renderPosterToCanvas(
        payload,
        options.theme || 'obsidian',
        avatarImage,
        options.tavernPalette ?? null,
    );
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
