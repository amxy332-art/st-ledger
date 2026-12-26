/**
 * Core utility helpers for st-ledger.
 * Zero external dependencies.
 */

export const EXTENSION_KEY = 'st_ledger';
export const SCHEMA_VERSION = 1;
export const SESSION_GAP_MS = 30 * 60 * 1000; // 30 minutes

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
 * Shared helper ready for Phase 2 message fingerprinting.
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
 * Generate a short random identifier.
 * @returns {string}
 */
export function generateId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
