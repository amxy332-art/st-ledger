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
