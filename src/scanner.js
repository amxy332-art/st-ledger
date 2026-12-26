/**
 * History scanner & branch deduplication module (Phase 2).
 *
 * Planned responsibilities:
 * - Fetch character chat lists via /api/characters/chats
 * - Fetch chat logs via /api/chats/get using getRequestHeaders()
 * - Fingerprint messages and swipes via FNV-1a to prevent branch double-counting
 * - Build compressed Prefix Tree (Trie) branch topology per character
 */

export const SCANNER_PHASE = 2;

export function isScannerAvailable() {
    return false;
}
