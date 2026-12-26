/**
 * st-ledger — SillyTavern Extension Entry Point (Phase 2)
 * Tracks real-time generation & user turns, incremental history scanning,
 * branch topology, and time distribution.
 */

import { scheduleAutoScan } from './src/scanner.js';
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
            console.log('[st-ledger] Ledger extension initialized (Phase 2).');
        }
    } catch (err) {
        console.error('[st-ledger] Initialization failed:', err);
    }
}

function scheduleBoot() {
    const context = getSTContext();

    if (context && context.eventSource && context.event_types?.APP_READY) {
        initTracker();
        context.eventSource.on(context.event_types.APP_READY, () => {
            boot();
            scheduleAutoScan(3000);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            setTimeout(boot, 0);
        });
    } else {
        setTimeout(boot, 0);
    }
}

scheduleBoot();
