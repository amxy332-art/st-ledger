/**
 * Core utility helpers for st-ledger.
 * Zero external dependencies.
 */

export const EXTENSION_KEY = 'st_ledger';
export const SCHEMA_VERSION = 2;
export const SESSION_GAP_MS = 30 * 60 * 1000; // 30 minutes

const MIN_VALID_TS = Date.UTC(1990, 0, 1);
const MAX_VALID_TS = Date.UTC(2100, 0, 1);

const MONTH_MAP = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11,
};

/**
 * Safely retrieve SillyTavern's global context.
 * @returns {object|null}
 */
export function getSTContext() {
    const st = globalThis?.SillyTavern;
    if (st && typeof st.getContext === 'function') {
        return st.getContext();
    }
    return null;
}

/**
 * Robustly parse SillyTavern send_date / last_mes values into epoch milliseconds.
 * Supports:
 * - Unix ms or Unix seconds (number or numeric string)
 * - ISO 8601 strings
 * - SillyTavern localized strings like "December 20, 2026 2:30pm" (missing space before am/pm)
 * - SillyTavern chat timestamp strings like "2026-12-20 @14h 30m 05s 123ms"
 * Returns null if missing or unparseable.
 * @param {unknown} raw
 * @returns {number|null}
 */
export function parseSTDate(raw) {
    if (raw === null || raw === undefined || raw === '') return null;

    if (typeof raw === 'number') {
        return normalizeEpochNumber(raw);
    }

    if (raw instanceof Date) {
        const ms = raw.getTime();
        return isValidTimestamp(ms) ? ms : null;
    }

    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Pure numeric string (Unix ms or seconds)
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
        return normalizeEpochNumber(Number(trimmed));
    }

    // SillyTavern chat file format: "2026-12-20 @14h 30m 05s 123ms" or "2026-12-20@14h30m05s"
    const stAtMatch = trimmed.match(
        /^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m(?:\s*(\d{1,2})s)?(?:\s*(\d{1,3})ms)?$/i,
    );
    if (stAtMatch) {
        const [, y, mo, d, h, mi, s = '0', ms = '0'] = stAtMatch;
        const dt = new Date(
            Number(y),
            Number(mo) - 1,
            Number(d),
            Number(h),
            Number(mi),
            Number(s),
            Number(ms),
        );
        const ts = dt.getTime();
        return isValidTimestamp(ts) ? ts : null;
    }

    // Localized English format: "December 20, 2026 2:30pm" / "Dec 20, 2026 2:30:15 PM"
    const engMatch = trimmed.match(
        /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i,
    );
    if (engMatch) {
        const [, monthStr, dayStr, yearStr, hourStr, minStr, secStr, ampm] = engMatch;
        const monthIdx = MONTH_MAP[monthStr.toLowerCase()];
        if (monthIdx !== undefined) {
            let hour = hourStr !== undefined ? Number(hourStr) : 0;
            const min = minStr !== undefined ? Number(minStr) : 0;
            const sec = secStr !== undefined ? Number(secStr) : 0;
            if (ampm) {
                const lower = ampm.toLowerCase();
                if (lower === 'pm' && hour < 12) hour += 12;
                if (lower === 'am' && hour === 12) hour = 0;
            }
            const dt = new Date(Number(yearStr), monthIdx, Number(dayStr), hour, min, sec, 0);
            const ts = dt.getTime();
            return isValidTimestamp(ts) ? ts : null;
        }
    }

    // Fallback: preprocess missing space before am/pm and let Date.parse handle ISO & standard strings
    const preprocessed = trimmed.replace(/(\d)(am|pm)\b/gi, '$1 $2');
    const parsed = Date.parse(preprocessed);
    if (isValidTimestamp(parsed)) {
        return parsed;
    }

    return null;
}

function normalizeEpochNumber(num) {
    if (!Number.isFinite(num) || num <= 0) return null;
    // Heuristic: values under 1e11 are treated as Unix seconds
    const ms = num < 1e11 ? Math.round(num * 1000) : Math.round(num);
    return isValidTimestamp(ms) ? ms : null;
}

function isValidTimestamp(ms) {
    return Number.isFinite(ms) && ms >= MIN_VALID_TS && ms <= MAX_VALID_TS;
}

/**
 * Normalize text for deterministic fingerprinting (collapse whitespace & trim).
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Strip trailing .jsonl extension (case-insensitive) for /api/chats/get.
 * @param {string} fileName
 * @returns {string}
 */
export function stripJsonlExt(fileName) {
    return String(fileName ?? '').replace(/\.jsonl$/i, '');
}

/**
 * Format a timestamp (ms) into local YYYY-MM-DD date key.
 * @param {number} [ts=Date.now()]
 * @returns {string}
 */
export function toLocalDateKey(ts = Date.now()) {
    const d = new Date(ts);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * Get local hour string ("0".."23") from a timestamp (ms).
 * @param {number} [ts=Date.now()]
 * @returns {string}
 */
export function toLocalHourKey(ts = Date.now()) {
    return String(new Date(ts).getHours());
}

/**
 * Convert a YYYY-MM-DD date key to UTC midnight ms for DST-safe calendar arithmetic.
 * @param {string} dateKey
 * @returns {number}
 */
export function dateKeyToUtcMs(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
}

/**
 * Convert UTC midnight ms back to YYYY-MM-DD.
 * @param {number} utcMs
 * @returns {string}
 */
export function utcMsToDateKey(utcMs) {
    const d = new Date(utcMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/**
 * Format a timestamp (ms) into a concise local date-time string.
 * @param {number} ts
 * @returns {string}
 */
export function formatDateTime(ts) {
    if (!ts || !Number.isFinite(ts) || ts <= 0) return '—';
    const d = new Date(ts);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

/**
 * Format a duration in milliseconds into human-readable Chinese text.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '< 1 分钟';
    const totalMinutes = Math.round(ms / 60000);
    if (totalMinutes < 1) return '< 1 分钟';
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours === 0) return `${mins} 分钟`;
    if (mins === 0) return `${hours} 小时`;
    return `${hours} 小时 ${mins} 分钟`;
}

/**
 * Format relative elapsed time since a past timestamp.
 * @param {number} ts
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function formatRelativeTime(ts, now = Date.now()) {
    if (!ts || !Number.isFinite(ts) || ts <= 0) return '尚未同步';
    const diffMin = Math.max(0, Math.floor((now - ts) / 60000));
    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay} 天前`;
}

/**
 * Escape HTML special characters for safe template interpolation.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Lightweight 32-bit FNV-1a hash returning an 8-char hex string.
 * @param {string} str
 * @returns {string}
 */
export function fnv1aHash(str) {
    let hash = 0x811c9dc5;
    const input = String(str ?? '');
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Format a non-negative integer with locale grouping.
 * @param {number} n
 * @returns {string}
 */
export function formatNumber(n) {
    const num = Number(n) || 0;
    return num.toLocaleString();
}

/**
 * Ensure a value is a non-negative integer.
 * @param {unknown} v
 * @returns {number}
 */
export function toNonNegInt(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.floor(n);
}

/**
 * Ensure a value is a finite signed integer (for manual calibration deltas).
 * @param {unknown} v
 * @returns {number}
 */
export function toSignedInt(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.trunc(n);
}

/**
 * Generate a short random identifier.
 * @returns {string}
 */
export function generateId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Sleep helper for polite API throttling.
 * @param {number} ms
 */
export function sleep(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ============================================================================
 * Native Adaptive Color Engine (Zero External Dependencies)
 * Extracts SillyTavern theme variables and derives opaque semantic UI tokens.
 * ========================================================================== */

function clamp01(v) {
    return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

function clamp255(v) {
    return Math.min(255, Math.max(0, Math.round(Number.isFinite(v) ? v : 0)));
}

/**
 * Parse a CSS color string (#RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(), rgba())
 * into { r, g, b, a } with r/g/b in 0..255 and a in 0..1.
 * @param {unknown} str
 * @returns {{ r: number, g: number, b: number, a: number } | null}
 */
export function parseCssColor(str) {
    if (typeof str !== 'string') return null;
    const raw = str.trim().toLowerCase();
    if (!raw || raw === 'transparent' || raw === 'none') return null;

    const hexMatch = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hexMatch) {
        const hex = hexMatch[1];
        if (hex.length === 3 || hex.length === 4) {
            const r = parseInt(hex[0] + hex[0], 16);
            const g = parseInt(hex[1] + hex[1], 16);
            const b = parseInt(hex[2] + hex[2], 16);
            const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
            return { r, g, b, a: clamp01(a) };
        }
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        return { r, g, b, a: clamp01(a) };
    }

    const rgbMatch = raw.match(
        /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$/,
    );
    if (rgbMatch) {
        const r = clamp255(Number(rgbMatch[1]));
        const g = clamp255(Number(rgbMatch[2]));
        const b = clamp255(Number(rgbMatch[3]));
        let a = 1;
        if (rgbMatch[4] !== undefined) {
            a = rgbMatch[4].endsWith('%')
                ? Number(rgbMatch[4].slice(0, -1)) / 100
                : Number(rgbMatch[4]);
        }
        return { r, g, b, a: clamp01(a) };
    }

    return null;
}

/**
 * Convert sRGB { r, g, b } (0..255) to HSL { h (0..360), s (0..1), l (0..1) }.
 * @param {{ r: number, g: number, b: number }} rgb
 */
export function rgbToHsl(rgb) {
    const r = clamp255(rgb.r) / 255;
    const g = clamp255(rgb.g) / 255;
    const b = clamp255(rgb.b) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;

    if (d === 0) {
        return { h: 0, s: 0, l };
    }

    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) {
        h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
        h = ((b - r) / d + 2) * 60;
    } else {
        h = ((r - g) / d + 4) * 60;
    }
    return { h, s, l };
}

/**
 * Convert HSL { h (0..360), s (0..1), l (0..1) } to sRGB { r, g, b, a }.
 * @param {{ h: number, s: number, l: number, a?: number }} hsl
 */
export function hslToRgb(hsl) {
    const h = (((Number(hsl.h) || 0) % 360) + 360) % 360;
    const s = clamp01(hsl.s);
    const l = clamp01(hsl.l);
    const a = hsl.a !== undefined ? clamp01(hsl.a) : 1;

    if (s === 0) {
        const v = clamp255(l * 255);
        return { r: v, g: v, b: v, a };
    }

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hueToChannel = (t) => {
        let u = t;
        if (u < 0) u += 1;
        if (u > 1) u -= 1;
        if (u < 1 / 6) return p + (q - p) * 6 * u;
        if (u < 1 / 2) return q;
        if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
        return p;
    };

    const hk = h / 360;
    return {
        r: clamp255(hueToChannel(hk + 1 / 3) * 255),
        g: clamp255(hueToChannel(hk) * 255),
        b: clamp255(hueToChannel(hk - 1 / 3) * 255),
        a,
    };
}

/**
 * Linearly mix two RGB colors: ratio = 0 returns c1, ratio = 1 returns c2.
 * @param {{ r: number, g: number, b: number }} c1
 * @param {{ r: number, g: number, b: number }} c2
 * @param {number} ratio
 */
export function mixRgb(c1, c2, ratio) {
    const t = clamp01(ratio);
    return {
        r: clamp255(c1.r + (c2.r - c1.r) * t),
        g: clamp255(c1.g + (c2.g - c1.g) * t),
        b: clamp255(c1.b + (c2.b - c1.b) * t),
        a: 1,
    };
}

/**
 * Alpha-composite foreground color over an opaque background color.
 * @param {{ r: number, g: number, b: number, a?: number }} fg
 * @param {{ r: number, g: number, b: number }} bg
 */
function compositeOver(fg, bg) {
    const alpha = fg.a !== undefined ? clamp01(fg.a) : 1;
    if (alpha >= 0.999) return { r: clamp255(fg.r), g: clamp255(fg.g), b: clamp255(fg.b), a: 1 };
    return mixRgb(bg, fg, alpha);
}

/**
 * Format an RGB color as #RRGGBB.
 * @param {{ r: number, g: number, b: number }} rgb
 */
export function rgbToHex(rgb) {
    const toHex = (n) => clamp255(n).toString(16).padStart(2, '0');
    return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

/**
 * Format an RGB color as rgba(r, g, b, alpha).
 * @param {{ r: number, g: number, b: number }} rgb
 * @param {number} alpha
 */
function rgbToRgba(rgb, alpha) {
    const a = Math.round(clamp01(alpha) * 1000) / 1000;
    return `rgba(${clamp255(rgb.r)}, ${clamp255(rgb.g)}, ${clamp255(rgb.b)}, ${a})`;
}

/**
 * Compute WCAG 2.x relative luminance (0..1) of an RGB color.
 * @param {{ r: number, g: number, b: number }} rgb
 */
export function getRelativeLuminance(rgb) {
    const toLinear = (c) => {
        const s = clamp255(c) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

/**
 * Compute WCAG 2.x contrast ratio (1..21) between two RGB colors.
 * @param {{ r: number, g: number, b: number }} c1
 * @param {{ r: number, g: number, b: number }} c2
 */
export function getContrastRatio(c1, c2) {
    const l1 = getRelativeLuminance(c1);
    const l2 = getRelativeLuminance(c2);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Adjust a color's lightness in HSL until it reaches minContrast against bg.
 * Preserves the original hue and saturation as much as possible.
 */
function ensureContrastAgainst(color, bg, minContrast, isLightBg) {
    if (getContrastRatio(color, bg) >= minContrast) {
        return { r: clamp255(color.r), g: clamp255(color.g), b: clamp255(color.b), a: 1 };
    }
    const hsl = rgbToHsl(color);
    const step = isLightBg ? -0.025 : 0.025;
    let best = color;
    let bestRatio = getContrastRatio(color, bg);

    for (let i = 1; i <= 40; i++) {
        const nextL = clamp01(hsl.l + step * i);
        const candidate = hslToRgb({ h: hsl.h, s: hsl.s, l: nextL });
        const ratio = getContrastRatio(candidate, bg);
        if (ratio > bestRatio) {
            best = candidate;
            bestRatio = ratio;
        }
        if (ratio >= minContrast) {
            return candidate;
        }
        if (nextL <= 0 || nextL >= 1) break;
    }
    return best;
}

/**
 * Dynamically derive a complete, opaque, high-contrast semantic UI token map
 * from SillyTavern's raw active theme variables.
 *
 * @param {{
 *   blurTint?: string,
 *   chatTint?: string,
 *   bodyColor?: string,
 *   emColor?: string,
 *   quoteColor?: string,
 *   borderColor?: string,
 *   pageBg?: string,
 * }} [rawPalette]
 */
export function deriveAdaptiveThemeTokens(rawPalette = {}) {
    const bodyParsed = parseCssColor(rawPalette.bodyColor);
    const isLight = bodyParsed ? getRelativeLuminance(bodyParsed) < 0.45 : false;

    const baseBackdrop = isLight
        ? { r: 242, g: 238, b: 235, a: 1 } // #F2EEEB
        : { r: 20, g: 20, b: 22, a: 1 }; // #141416

    // 1. De-translucent modal background preserving tavern hue
    const rawBgCandidate =
        parseCssColor(rawPalette.blurTint) ||
        parseCssColor(rawPalette.chatTint) ||
        parseCssColor(rawPalette.pageBg);

    let bgRgb = rawBgCandidate ? compositeOver(rawBgCandidate, baseBackdrop) : baseBackdrop;

    // Guard against inverted polarity (e.g., dark blurTint paired with dark ink or vice versa)
    const bgLum = getRelativeLuminance(bgRgb);
    if (isLight && bgLum < 0.48) {
        bgRgb = mixRgb(bgRgb, baseBackdrop, 0.78);
    } else if (!isLight && bgLum > 0.35) {
        bgRgb = mixRgb(bgRgb, baseBackdrop, 0.78);
    }

    // 2. Surface elevation ladder derived from bg HSL
    const bgHsl = rgbToHsl(bgRgb);
    const surfaceRgb = hslToRgb({
        h: bgHsl.h,
        s: bgHsl.s,
        l: clamp01(bgHsl.l + (isLight ? 0.03 : 0.04)),
    });
    const surfaceSubtleRgb = hslToRgb({
        h: bgHsl.h,
        s: bgHsl.s,
        l: clamp01(bgHsl.l + (isLight ? -0.025 : 0.018)),
    });
    const popoverRgb = hslToRgb({
        h: bgHsl.h,
        s: bgHsl.s,
        l: clamp01(bgHsl.l + (isLight ? 0.05 : 0.07)),
    });

    // 3. Main ink, secondary/muted ink & hairline borders
    const rawTextRgb = bodyParsed
        ? { r: bodyParsed.r, g: bodyParsed.g, b: bodyParsed.b, a: 1 }
        : isLight
          ? { r: 35, g: 31, b: 32, a: 1 }
          : { r: 237, g: 233, b: 225, a: 1 };
    const textRgb = ensureContrastAgainst(rawTextRgb, bgRgb, 4.5, isLight);
    const textSecondaryRgb = mixRgb(bgRgb, textRgb, 0.78);
    const textMutedRgb = mixRgb(bgRgb, textRgb, 0.62);

    // 4. Accent extraction (quoteColor -> emColor -> borderColor) with saturation & contrast guards
    const accentSources = [rawPalette.quoteColor, rawPalette.emColor, rawPalette.borderColor];
    let rawAccent = null;
    for (const src of accentSources) {
        const parsed = parseCssColor(src);
        if (!parsed || parsed.a < 0.15) continue;
        const solid = compositeOver(parsed, bgRgb);
        const hsl = rgbToHsl(solid);
        if (hsl.s > 0.08 && getContrastRatio(solid, bgRgb) > 1.15) {
            rawAccent = solid;
            break;
        }
    }
    if (!rawAccent) {
        rawAccent = isLight
            ? { r: 143, g: 106, b: 108, a: 1 } // low-saturation dusty rose
            : { r: 196, g: 169, b: 130, a: 1 }; // low-saturation warm bronze
    }

    const accentRgb = ensureContrastAgainst(rawAccent, bgRgb, 3.8, isLight);
    const accentTextRgb = ensureContrastAgainst(rawAccent, bgRgb, 4.5, isLight);

    // 5. 5-step heatmap & 24h bar chart derived seamlessly from surface + accent
    const hm0Rgb = mixRgb(surfaceRgb, textRgb, isLight ? 0.07 : 0.06);
    const hm1Rgb = mixRgb(surfaceRgb, accentRgb, 0.25);
    const hm2Rgb = mixRgb(surfaceRgb, accentRgb, 0.50);
    const hm3Rgb = mixRgb(surfaceRgb, accentRgb, 0.75);
    const hm4Rgb = accentRgb;

    // 6. Semantic status & rank badges
    const dangerBase = isLight ? { r: 140, g: 56, b: 59, a: 1 } : { r: 214, g: 142, b: 140, a: 1 };
    const dangerInk = ensureContrastAgainst(dangerBase, bgRgb, 4.5, isLight);
    const successBase = isLight ? { r: 71, g: 102, b: 84, a: 1 } : { r: 175, g: 204, b: 178, a: 1 };
    const successInk = ensureContrastAgainst(successBase, bgRgb, 4.5, isLight);

    const bgHex = rgbToHex(bgRgb);
    const surfaceHex = rgbToHex(surfaceRgb);
    const surfaceSubtleHex = rgbToHex(surfaceSubtleRgb);
    const popoverHex = rgbToHex(popoverRgb);
    const textHex = rgbToHex(textRgb);
    const textSecondaryHex = rgbToHex(textSecondaryRgb);
    const textMutedHex = rgbToHex(textMutedRgb);
    const accentHex = rgbToHex(accentRgb);
    const accentTextHex = rgbToHex(accentTextRgb);
    const hoverRgba = rgbToRgba(textRgb, isLight ? 0.06 : 0.08);

    const tokens = {
        '--st-ledger-bg': bgHex,
        '--st-ledger-surface': surfaceHex,
        '--st-ledger-surface-subtle': surfaceSubtleHex,
        '--st-ledger-surface-hover': hoverRgba,
        '--st-ledger-hover-bg': hoverRgba,
        '--st-ledger-popover-bg': popoverHex,
        '--st-ledger-input-bg': popoverHex,
        '--st-ledger-ink': textHex,
        '--st-ledger-text': textHex,
        '--st-ledger-ink-secondary': textSecondaryHex,
        '--st-ledger-ink-muted': textMutedHex,
        '--st-ledger-text-muted': textMutedHex,
        '--st-ledger-border': rgbToRgba(textRgb, 0.13),
        '--st-ledger-border-strong': rgbToRgba(textRgb, 0.24),
        '--st-ledger-border-subtle': rgbToRgba(textRgb, 0.075),
        '--st-ledger-accent': accentHex,
        '--st-ledger-accent-ink': accentTextHex,
        '--st-ledger-accent-text': accentTextHex,
        '--st-ledger-accent-soft': rgbToRgba(accentRgb, isLight ? 0.13 : 0.16),
        '--st-ledger-accent-soft-hover': rgbToRgba(accentRgb, isLight ? 0.21 : 0.24),
        '--st-ledger-accent-border': rgbToRgba(accentRgb, 0.38),
        '--st-ledger-danger-ink': rgbToHex(dangerInk),
        '--st-ledger-danger-bg': rgbToRgba(dangerBase, isLight ? 0.10 : 0.16),
        '--st-ledger-danger-bg-hover': rgbToRgba(dangerBase, isLight ? 0.18 : 0.25),
        '--st-ledger-danger-border': rgbToRgba(dangerBase, 0.36),
        '--st-ledger-success-ink': rgbToHex(successInk),
        '--st-ledger-success-bg': rgbToRgba(successBase, isLight ? 0.10 : 0.14),
        '--st-ledger-success-border': rgbToRgba(successBase, 0.35),
        '--st-ledger-shadow': isLight ? 'rgba(28, 24, 24, 0.18)' : 'rgba(0, 0, 0, 0.56)',
        '--st-ledger-popover-shadow': isLight ? 'rgba(28, 24, 24, 0.16)' : 'rgba(0, 0, 0, 0.52)',
        '--st-ledger-overlay-scrim': isLight ? 'rgba(28, 24, 24, 0.42)' : 'rgba(10, 10, 12, 0.74)',
        '--st-ledger-hm-0': rgbToHex(hm0Rgb),
        '--st-ledger-hm-1': rgbToHex(hm1Rgb),
        '--st-ledger-hm-2': rgbToHex(hm2Rgb),
        '--st-ledger-hm-3': rgbToHex(hm3Rgb),
        '--st-ledger-hm-4': rgbToHex(hm4Rgb),
        '--st-ledger-bar-fill': rgbToRgba(accentRgb, 0.46),
        '--st-ledger-bar-hover': rgbToRgba(accentRgb, 0.74),
        '--st-ledger-bar-peak': accentHex,
        '--st-ledger-rank-1-bg': rgbToRgba(accentRgb, isLight ? 0.16 : 0.18),
        '--st-ledger-rank-1-border': rgbToRgba(accentRgb, 0.42),
        '--st-ledger-rank-1-ink': accentTextHex,
        '--st-ledger-rank-2-bg': rgbToRgba(textRgb, 0.09),
        '--st-ledger-rank-2-border': rgbToRgba(textRgb, 0.22),
        '--st-ledger-rank-2-ink': textSecondaryHex,
        '--st-ledger-rank-3-bg': rgbToRgba(accentRgb, isLight ? 0.10 : 0.12),
        '--st-ledger-rank-3-border': rgbToRgba(accentRgb, 0.28),
        '--st-ledger-rank-3-ink': accentTextHex,
        '--st-ledger-scroll-thumb': rgbToRgba(textRgb, 0.20),
    };

    return {
        isLight,
        scheme: isLight ? 'light' : 'dark',
        accentHue: Math.round(rgbToHsl(accentRgb).h),
        tokens,
    };
}

/**
 * Extract SillyTavern's raw computed theme variables from the live DOM.
 * Shared by both the control panel UI and the Canvas 2D share poster module.
 * @returns {{ blurTint?: string, chatTint?: string, bodyColor?: string, emColor?: string, quoteColor?: string, borderColor?: string, pageBg?: string }}
 */
export function extractTavernRawPalette() {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
        return {};
    }
    try {
        const rootStyle = getComputedStyle(document.documentElement);
        const bodyStyle = document.body ? getComputedStyle(document.body) : null;
        const readVar = (name) => rootStyle.getPropertyValue(name).trim();

        return {
            blurTint: readVar('--SmartThemeBlurTintColor'),
            chatTint: readVar('--SmartThemeChatTintColor'),
            bodyColor: readVar('--SmartThemeBodyColor') || bodyStyle?.color || '',
            emColor: readVar('--SmartThemeEmColor'),
            quoteColor: readVar('--SmartThemeQuoteColor'),
            borderColor: readVar('--SmartThemeBorderColor'),
            pageBg: bodyStyle?.backgroundColor || '',
        };
    } catch {
        return {};
    }
}


