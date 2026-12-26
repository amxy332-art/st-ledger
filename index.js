/**
 * st-ledger — SillyTavern Extension Entry Point
 * Tracks real-time generation & user turns, branch topology, and time distribution.
 */

import { getStore } from './src/storage.js';
import { initTracker } from './src/tracker.js';
import { initUI } from './src/ui.js';
import { getSTContext } from './src/utils.js';

let loggedBoot = false;

function boot() {
    try {
        getStore();
        const tracked = initTracker();
        initUI();
        if (tracked && !loggedBoot) {
            loggedBoot = true;
            console.log('[st-ledger] Ledger extension initialized (Phase 1).');
        }
    } catch (err) {
        console.error('[st-ledger] Initialization failed:', err);
    }
}

function scheduleBoot() {
    const context = getSTContext();

    // Bind tracker early if eventSource is already available, then mount UI on APP_READY / DOM ready
    if (context && context.eventSource && context.event_types?.APP_READY) {
        initTracker();
        context.eventSource.on(context.event_types.APP_READY, () => {
            boot();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            // Delay slightly so SillyTavern finishes populating #extensions_settings2 if APP_READY already fired
            setTimeout(boot, 0);
        });
    } else {
        setTimeout(boot, 0);
    }
}

scheduleBoot();
