/**
 * Real-time event tracking module for st-ledger.
 * Listens strictly to GENERATION_STARTED and MESSAGE_SENT via SillyTavern.getContext().
 */

import { recordGeneration, recordUserMessage } from './storage.js';
import { getSTContext } from './utils.js';

let isBound = false;

/**
 * Classify a GENERATION_STARTED event type.
 * Returns null if the event should be ignored.
 * @param {string|undefined|null} type
 * @param {boolean|undefined} dryRun
 * @returns {'normal'|'swipe'|'regenerate'|'continue'|null}
 */
export function classifyGenerationType(type, dryRun) {
    if (dryRun === true) return null;
    if (type === 'quiet') return null;

    if (!type || type === 'normal') return 'normal';
    if (type === 'swipe') return 'swipe';
    if (type === 'regenerate') return 'regenerate';
    if (type === 'continue') return 'continue';

    // Ignore non-standard/non-reply generation types (e.g. impersonate)
    return null;
}

/**
 * Resolve the active character primary key (character.avatar) and display name
 * from SillyTavern's current context (and optional generation options).
 * @param {object} [context]
 * @param {object} [options]
 * @returns {{ avatar: string, name: string } | null}
 */
export function resolveActiveCharacter(context = getSTContext(), options = null) {
    if (!context) return null;

    const characters = Array.isArray(context.characters) ? context.characters : [];

    // 1. Prefer explicit force_chid in generation options (used in group chats / forced replies)
    if (options && options.force_chid !== undefined && options.force_chid !== null && options.force_chid !== '') {
        const forced = characters[options.force_chid];
        if (forced && forced.avatar) {
            return { avatar: forced.avatar, name: forced.name || forced.avatar };
        }
    }

    // 2. Standard active character via context.characterId (handle index 0 properly)
    const chid = context.characterId;
    if (chid !== undefined && chid !== null && chid !== '') {
        const char = characters[chid];
        if (char && char.avatar) {
            return { avatar: char.avatar, name: char.name || char.avatar };
        }
    }

    // 3. Fallback for group chat user turns where no single characterId is active
    if (context.groupId) {
        const groups = Array.isArray(context.groups) ? context.groups : [];
        const group = groups.find((g) => String(g?.id) === String(context.groupId));
        const groupName = group?.name ? `[群聊] ${group.name}` : `[群聊] ${context.groupId}`;
        return {
            avatar: `group:${context.groupId}`,
            name: groupName,
        };
    }

    return null;
}

/**
 * Handler for event_types.GENERATION_STARTED.
 * Signature: (type, options, dryRun)
 */
export function handleGenerationStarted(type, options, dryRun) {
    const kind = classifyGenerationType(type, dryRun);
    if (!kind) return;

    const target = resolveActiveCharacter(getSTContext(), options);
    if (!target) return;

    recordGeneration(target.avatar, target.name, kind, Date.now());
}

/**
 * Handler for event_types.MESSAGE_SENT.
 */
export function handleMessageSent() {
    const target = resolveActiveCharacter(getSTContext());
    if (!target) return;

    recordUserMessage(target.avatar, target.name, Date.now());
}

/**
 * Bind real-time event listeners to SillyTavern's eventSource.
 * Safe to call multiple times (idempotent).
 * @returns {boolean} true if bound successfully
 */
export function initTracker() {
    if (isBound) return true;

    const context = getSTContext();
    if (!context || !context.eventSource || !context.event_types) {
        console.warn('[st-ledger] SillyTavern eventSource/event_types unavailable; tracker not bound.');
        return false;
    }

    const { eventSource, event_types } = context;

    if (event_types.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, handleGenerationStarted);
    } else {
        console.warn('[st-ledger] event_types.GENERATION_STARTED not found.');
    }

    if (event_types.MESSAGE_SENT) {
        eventSource.on(event_types.MESSAGE_SENT, handleMessageSent);
    } else {
        console.warn('[st-ledger] event_types.MESSAGE_SENT not found.');
    }

    isBound = true;
    return true;
}
