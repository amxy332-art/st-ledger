/**
 * UI module for st-ledger (v0.2.2).
 * Renders the Extensions Drawer entry, global sync badge, custom floating pickers,
 * and 4-tab statistics modal with:
 * 1. 角色总览 (ranking #, clickable linked navigation, dual-track merged metrics, manual calibration)
 * 2. 时间与纪录 (AI-generation-aligned turns KPIs, 26/52-week heatmap, 24h bar chart)
 * 3. 分支图谱 (collapsible compressed Trie branch topology)
 * 4. 数据与扫描 (auto-scan & include-hidden toggles, scan progress, per-file diagnostics, JSON backup/merge)
 *
 * Zero external dependencies; zero native <select>; all CSS classes use the .st-ledger- prefix.
 */

import {
    computeTimeAnalytics,
    getMergedCharacterSummaries,
    getMergedGlobalSummary,
} from './analytics.js';
import {
    cancelScan,
    getScanState,
    onScanProgress,
    resolveCurrentContextCharacter,
    scanAllCharacters,
    scanCharacterWithLock,
} from './scanner.js';
import {
    POSTER_THEME_LIST,
    createDefaultShareOptions,
    generatePosterPng,
    getPosterTheme,
} from './share.js';
import {
    clearLedgerData,
    exportLedgerData,
    getSettings,
    getStore,
    importLedgerData,
    onStoreChange,
    resetCharacterManualAdjust,
    setCharacterManualAdjust,
    updateSettings,
} from './storage.js';
import {
    deriveAdaptiveThemeTokens,
    escapeHtml,
    extractTavernRawPalette,
    formatDateTime,
    formatDuration,
    formatNumber,
    formatRelativeTime,
    getRelativeLuminance,
    getSTContext,
    parseCssColor,
    toLocalDateKey,
} from './utils.js';

export { extractTavernRawPalette };

const DRAWER_ID = 'st-ledger-drawer-root';
const MODAL_ID = 'st-ledger-modal-backdrop';
const WAND_ENTRY_ID = 'st-ledger-wand-entry';
const DRAWER_WAND_TOGGLE_ID = 'st-ledger-drawer-wand-toggle';
const DATA_WAND_TOGGLE_ID = 'st-ledger-wand-toggle';

const SORT_OPTIONS = [
    { value: 'totalGenerations', label: '累计真实生成' },
    { value: 'effectiveFloors', label: '去重有效楼层' },
    { value: 'userTurns', label: '用户轮次' },
    { value: 'lastActiveAt', label: '最近活跃' },
    { value: 'rerollRate', label: '平均重 Roll 率' },
];

const state = {
    isOpen: false,
    activeTab: 'overview', // 'overview' | 'time' | 'branches' | 'data'
    searchQuery: '',
    sortBy: 'totalGenerations',
    timeAvatarFilter: 'all',
    heatmapWeeks: 26, // 26 | 52
    branchAvatar: '',
    collapsedNodes: new Set(),
    adjustAvatar: null,
    shareTarget: null, // null | 'all' | character avatar
    shareOptions: createDefaultShareOptions(),
    shareThemeTouched: false,
    sharePreviewDataUrl: '',
    sharePreviewBlob: null,
    shareFileName: '',
    shareRendering: false,
    shareError: '',
    shareRenderSeq: 0,
    shareDebounceTimer: null,
    openPickerId: null, // 'sort' | 'timeChar' | 'branchChar' | null
    pickerSearch: '',
    statusMessage: null, // { type: 'info' | 'success' | 'error', text: string }
    confirmClearUntil: 0,
    confirmTimer: null,
};

let uiListenersBound = false;
let drawerMounted = false;
let chatChangedBound = false;
let wandButtonBound = false;

let settingsUpdatedBound = false;
let appliedInlineTokenKeys = [];

const UI_THEME_CYCLE = [
    { id: 'auto', label: '随酒馆', title: '实时提取当前酒馆主题原配色' },
    { id: 'parchment', label: '纸本', title: '浅色纸本档案主题' },
    { id: 'obsidian', label: '墨夜', title: '深色墨夜刊物主题' },
    { id: 'slate', label: '雾蓝', title: '深色雾蓝图录主题' },
];

/**
 * Detect SillyTavern's active color scheme ('light' or 'dark') from text luminance.
 * Prioritizes --SmartThemeBodyColor, falling back to getComputedStyle(document.body).color.
 * Text luminance < 0.45 (dark ink) => 'light' theme; otherwise => 'dark' theme.
 *
 * @param {string} [colorOverride] - Optional CSS color string for deterministic testing.
 * @returns {'light' | 'dark'}
 */
export function detectTavernColorScheme(colorOverride) {
    let rgb = colorOverride !== undefined ? parseCssColor(colorOverride) : null;

    if (!rgb && typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
        const raw = extractTavernRawPalette();
        rgb = parseCssColor(raw.bodyColor);
    }

    if (!rgb) return 'dark';
    const lum = getRelativeLuminance(rgb);
    return lum < 0.45 ? 'light' : 'dark';
}

/**
 * Resolve the effective semantic theme ('parchment' | 'obsidian' | 'slate')
 * from a user preference ('auto' | 'parchment' | 'obsidian' | 'slate').
 *
 * @param {string} [preference]
 * @param {string} [colorOverride]
 * @returns {'parchment' | 'obsidian' | 'slate'}
 */
export function resolveEffectiveUiTheme(preference, colorOverride) {
    const pref = preference ?? getSettings().uiTheme ?? 'auto';
    if (pref === 'parchment' || pref === 'obsidian' || pref === 'slate') {
        return pref;
    }
    return detectTavernColorScheme(colorOverride) === 'light' ? 'parchment' : 'obsidian';
}

function clearInlineThemeTokens(el) {
    if (!el || !el.style) return;
    for (const key of appliedInlineTokenKeys) {
        el.style.removeProperty(key);
    }
}

function applyInlineThemeTokens(el, tokens) {
    if (!el || !el.style || !tokens) return;
    for (const [key, value] of Object.entries(tokens)) {
        el.style.setProperty(key, value);
    }
}

/**
 * Apply the active UI theme to drawer and modal containers:
 * - 'auto': extract live SillyTavern palette, derive opaque semantic tokens,
 *   set data-st-ledger-theme="tavern" and write inline CSS variables.
 * - 'parchment' | 'obsidian' | 'slate': clear inline overrides and let style.css preset take over.
 */
function applyUiTheme() {
    if (typeof document === 'undefined') return;
    const pref = getSettings().uiTheme || 'auto';
    const targets = [
        document.getElementById(DRAWER_ID),
        document.querySelector(`#${MODAL_ID} .st-ledger-modal`),
    ].filter(Boolean);

    if (pref === 'auto') {
        const rawPalette = extractTavernRawPalette();
        const derived = deriveAdaptiveThemeTokens(rawPalette);
        appliedInlineTokenKeys = Object.keys(derived.tokens);
        for (const el of targets) {
            el.setAttribute('data-st-ledger-theme', 'tavern');
            applyInlineThemeTokens(el, derived.tokens);
        }
    } else {
        const preset = resolveEffectiveUiTheme(pref);
        for (const el of targets) {
            clearInlineThemeTokens(el);
            el.setAttribute('data-st-ledger-theme', preset);
        }
    }

    const themeBtn = document.getElementById('st-ledger-theme-btn');
    if (themeBtn) {
        const meta = UI_THEME_CYCLE.find((t) => t.id === pref) || UI_THEME_CYCLE[0];
        const labelEl = themeBtn.querySelector('.st-ledger-theme-btn-label');
        if (labelEl) {
            labelEl.textContent = meta.label;
        }
        themeBtn.setAttribute('title', `面板主题：${meta.label}（点击切换 随酒馆 / 纸本 / 墨夜 / 雾蓝）`);
    }
}

function cycleUiTheme() {
    const current = getSettings().uiTheme || 'auto';
    const idx = UI_THEME_CYCLE.findIndex((t) => t.id === current);
    const next = UI_THEME_CYCLE[(idx + 1) % UI_THEME_CYCLE.length];
    updateSettings({ uiTheme: next.id });
    applyUiTheme();
}

/**
 * Collapse SillyTavern's extensions (wand) dropdown menu if open.
 */
function closeExtensionsMenu() {
    if (typeof document === 'undefined') return;
    const menu = document.getElementById('extensionsMenu');
    if (menu) {
        menu.style.display = 'none';
    }
    const wandBtn = document.getElementById('extensionsMenuButton');
    if (wandBtn) {
        wandBtn.classList?.remove('active', 'open');
        wandBtn.setAttribute?.('aria-expanded', 'false');
    }
}

/**
 * Keep both wand-entry visibility checkboxes (drawer & Tab 4) synchronized with persisted settings.
 */
function syncWandEntryToggles() {
    if (typeof document === 'undefined') return;
    const checked = getSettings().showWandEntry !== false;
    const drawerToggle = document.getElementById(DRAWER_WAND_TOGGLE_ID);
    if (drawerToggle) drawerToggle.checked = checked;
    const dataToggle = document.getElementById(DATA_WAND_TOGGLE_ID);
    if (dataToggle) dataToggle.checked = checked;
}

/**
 * Handle toggling showWandEntry from either the drawer or Tab 4.
 * @param {boolean} checked
 */
function handleWandEntryToggleChange(checked) {
    updateSettings({ showWandEntry: Boolean(checked) });
    syncWandMenuEntry();
    syncWandEntryToggles();
}

/**
 * Idempotently mount or remove the Ledger shortcut entry inside SillyTavern's wand menu (#extensionsMenu).
 * Quietly skips if #extensionsMenu is absent.
 * @returns {boolean} true if the entry is currently mounted, false otherwise.
 */
export function syncWandMenuEntry() {
    if (typeof document === 'undefined') return false;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;

    const show = getSettings().showWandEntry !== false;
    const existing = document.getElementById(WAND_ENTRY_ID);

    if (!show) {
        if (existing) existing.remove();
        return false;
    }

    if (existing) {
        if (typeof menu.contains === 'function' && !menu.contains(existing)) {
            menu.appendChild(existing);
        }
        return true;
    }

    const entry = document.createElement('div');
    entry.id = WAND_ENTRY_ID;
    entry.className = 'list-group-item flex-container flexGap5 interactable st-ledger-wand-entry';
    entry.setAttribute('tabindex', '0');
    entry.setAttribute('role', 'button');
    entry.setAttribute('title', '打开 Ledger 聊天统计账本');
    entry.innerHTML = '<i class="fa-solid fa-book-open"></i><span>Ledger 统计</span>';

    const activate = (e) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        closeExtensionsMenu();
        openModal();
    };

    entry.addEventListener('click', activate);
    entry.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            activate(e);
        }
    });

    menu.appendChild(entry);
    return true;
}

/**
 * Mount the Extensions Drawer entry and bind global modal, sync, and CHAT_CHANGED listeners.
 */
export function initUI() {
    if (!drawerMounted) {
        drawerMounted = mountDrawerEntry();
    }

    const context = getSTContext();

    if (!chatChangedBound && context?.eventSource && context?.event_types?.CHAT_CHANGED) {
        context.eventSource.on(context.event_types.CHAT_CHANGED, () => {
            syncContextCharacterSelection();
            if (state.isOpen && (state.activeTab === 'time' || state.activeTab === 'branches')) {
                renderModalBody();
            }
        });
        chatChangedBound = true;
    }

    if (!settingsUpdatedBound && context?.eventSource && context?.event_types?.SETTINGS_UPDATED) {
        context.eventSource.on(context.event_types.SETTINGS_UPDATED, () => {
            if ((getSettings().uiTheme || 'auto') === 'auto') {
                setTimeout(() => applyUiTheme(), 0);
            }
        });
        settingsUpdatedBound = true;
    }

    if (!uiListenersBound) {
        onStoreChange(() => {
            applyUiTheme();
            syncWandMenuEntry();
            syncWandEntryToggles();
            updateDrawerSummary();
            updateHeaderSyncStatus();
            if (state.isOpen) {
                renderModalBody();
                if (state.adjustAvatar) {
                    renderAdjustDialog();
                }
            }
        });

        onScanProgress(() => {
            updateDrawerSummary();
            updateHeaderSyncStatus();
            if (state.isOpen && (state.activeTab === 'data' || state.activeTab === 'branches')) {
                renderModalBody();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.isOpen) {
                if (state.openPickerId) {
                    closeActivePicker();
                } else if (state.shareTarget) {
                    closeShareStudio();
                } else if (state.adjustAvatar) {
                    closeAdjustDialog();
                } else {
                    closeModal();
                }
            }
        });

        document.addEventListener('click', (e) => {
            if (!state.openPickerId) return;
            if (!e.target.closest('.st-ledger-picker')) {
                closeActivePicker();
            }
        });

        uiListenersBound = true;
    }

    if (!wandButtonBound && typeof document !== 'undefined') {
        const wandBtn = document.getElementById('extensionsMenuButton');
        if (wandBtn) {
            wandBtn.addEventListener('click', () => {
                syncWandMenuEntry();
            });
            wandButtonBound = true;
        }
    }

    syncWandMenuEntry();
    syncWandEntryToggles();
}

/**
 * Synchronize default character selection for Time & Branch tabs based on current ST chat context.
 * - Inside a character chat: sync both Time & Branch tabs to that character.
 * - On ST welcome/home screen (no active character): reset Time tab to 'all'.
 */
export function syncContextCharacterSelection() {
    const current = resolveCurrentContextCharacter();
    if (current && current.avatar) {
        state.timeAvatarFilter = current.avatar;
        state.branchAvatar = current.avatar;
    } else {
        state.timeAvatarFilter = 'all';
    }
}

/**
 * Mount the entry block inside SillyTavern's Extensions Drawer.
 * @returns {boolean}
 */
function mountDrawerEntry() {
    if (document.getElementById(DRAWER_ID)) return true;

    const container =
        document.getElementById('extensions_settings2') ||
        document.getElementById('extensions_settings');

    if (!container) {
        return false;
    }

    const wrapper = document.createElement('div');
    wrapper.id = DRAWER_ID;
    wrapper.className = 'st-ledger-drawer';
    const showWand = getSettings().showWandEntry !== false;
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Ledger · 对话统计</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content st-ledger-drawer-body">
                <div class="st-ledger-drawer-meta" id="st-ledger-drawer-meta"></div>
                <div class="st-ledger-drawer-sync" id="st-ledger-drawer-sync"></div>
                <button type="button" class="menu_button st-ledger-btn st-ledger-btn-primary" id="st-ledger-open-btn">
                    <i class="fa-solid fa-chart-simple"></i>
                    <span>打开统计面板</span>
                </button>
                <label class="st-ledger-drawer-toggle">
                    <input
                        type="checkbox"
                        id="${DRAWER_WAND_TOGGLE_ID}"
                        class="st-ledger-checkbox"
                        ${showWand ? 'checked' : ''}
                    />
                    <span>在魔法棒菜单显示快捷入口</span>
                </label>
            </div>
        </div>
    `;

    container.appendChild(wrapper);

    wrapper.querySelector('#st-ledger-open-btn')?.addEventListener('click', () => openModal());
    wrapper.querySelector(`#${DRAWER_WAND_TOGGLE_ID}`)?.addEventListener('change', (e) => {
        handleWandEntryToggleChange(e.target.checked);
    });
    wrapper.querySelector('#st-ledger-drawer-sync')?.addEventListener('click', (e) => {
        if (e.target.closest('#st-ledger-drawer-stop')) {
            cancelScan();
        }
    });

    applyUiTheme();
    updateDrawerSummary();
    return true;
}

/**
 * Refresh the compact summary & sync badge inside the Extensions Drawer.
 */
function updateDrawerSummary() {
    const metaEl = document.getElementById('st-ledger-drawer-meta');
    if (metaEl) {
        const summary = getMergedGlobalSummary();
        metaEl.innerHTML = `
            <span>角色 <strong>${formatNumber(summary.characterCount)}</strong></span>
            <span class="st-ledger-dot">·</span>
            <span>真实生成 <strong>${formatNumber(summary.totalGenerations)}</strong></span>
            <span class="st-ledger-dot">·</span>
            <span>用户轮次 <strong>${formatNumber(summary.userTurns)}</strong></span>
        `;
    }

    const syncEl = document.getElementById('st-ledger-drawer-sync');
    if (syncEl) {
        const scan = getScanState();
        const store = getStore();
        if (scan.running) {
            const label = scan.mode === 'auto' ? '后台同步中' : '扫描中';
            const namePart = scan.currentCharName ? ` · ${escapeHtml(scan.currentCharName)}` : '';
            syncEl.innerHTML = `
                <span class="st-ledger-sync-text">
                    <span class="st-ledger-sync-spinner"></span>
                    ${label} ${scan.current}/${scan.total}${namePart}
                </span>
                <button type="button" class="st-ledger-mini-btn" id="st-ledger-drawer-stop">停止</button>
            `;
        } else if (store.lastFullSyncAt > 0) {
            syncEl.innerHTML = `<span class="st-ledger-sync-muted">已同步 · ${formatRelativeTime(store.lastFullSyncAt)}</span>`;
        } else {
            syncEl.innerHTML = '';
        }
    }
}

/**
 * Open the centered statistics modal.
 * Automatically syncs Time & Branch default character with current ST chat context.
 * @param {string} [tab]
 */
export function openModal(tab) {
    if (tab) state.activeTab = tab;
    state.isOpen = true;
    state.adjustAvatar = null;
    state.shareTarget = null;
    state.openPickerId = null;
    state.pickerSearch = '';
    state.statusMessage = null;
    resetClearConfirmation();
    syncContextCharacterSelection();

    ensureModalShell();
    applyUiTheme();
    const backdrop = document.getElementById(MODAL_ID);
    if (backdrop) {
        backdrop.classList.add('st-ledger-open');
        updateHeaderSyncStatus();
        renderModalTabs();
        renderModalBody();
        renderAdjustDialog();
        renderShareStudio();
    }
}

/**
 * Close the statistics modal.
 */
export function closeModal() {
    state.isOpen = false;
    state.adjustAvatar = null;
    state.shareTarget = null;
    if (state.shareDebounceTimer) {
        clearTimeout(state.shareDebounceTimer);
        state.shareDebounceTimer = null;
    }
    state.openPickerId = null;
    state.pickerSearch = '';
    resetClearConfirmation();
    renderAdjustDialog();
    renderShareStudio();
    const backdrop = document.getElementById(MODAL_ID);
    if (backdrop) {
        backdrop.classList.remove('st-ledger-open');
    }
}

/**
 * Create the modal DOM skeleton once and attach it to document.body.
 * Header and tab bar DOM are created once and never overwritten during tab switches or data updates.
 */
function ensureModalShell() {
    if (document.getElementById(MODAL_ID)) return;

    const backdrop = document.createElement('div');
    backdrop.id = MODAL_ID;
    backdrop.className = 'st-ledger-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Ledger 对话统计面板');

    const effectiveTheme = resolveEffectiveUiTheme();
    const pref = getSettings().uiTheme || 'auto';
    const themeMeta = UI_THEME_CYCLE.find((t) => t.id === pref) || UI_THEME_CYCLE[0];

    backdrop.innerHTML = `
        <div class="st-ledger-modal" data-st-ledger-theme="${escapeHtml(effectiveTheme)}">
            <header class="st-ledger-header">
                <div class="st-ledger-title-group">
                    <h2 class="st-ledger-title">Ledger</h2>
                    <span class="st-ledger-subtitle">对话轮次 · 分支拓扑 · 时间分布</span>
                </div>
                <div class="st-ledger-header-actions">
                    <div class="st-ledger-sync-badge-wrap" id="st-ledger-header-sync"></div>
                    <button
                        type="button"
                        class="st-ledger-theme-btn"
                        id="st-ledger-theme-btn"
                        title="面板主题：${escapeHtml(themeMeta.label)}（点击切换 随酒馆 / 纸本 / 墨夜 / 雾蓝）"
                        aria-label="切换面板主题"
                    >
                        <span class="st-ledger-theme-btn-dot"></span>
                        <span class="st-ledger-theme-btn-label">${escapeHtml(themeMeta.label)}</span>
                    </button>
                    <button type="button" class="st-ledger-close-btn" id="st-ledger-close-btn" aria-label="关闭面板">×</button>
                </div>
            </header>

            <nav class="st-ledger-tabs" id="st-ledger-tabs" role="tablist">
                <button type="button" class="st-ledger-tab" data-tab="overview" role="tab">角色总览</button>
                <button type="button" class="st-ledger-tab" data-tab="time" role="tab">时间与纪录</button>
                <button type="button" class="st-ledger-tab" data-tab="branches" role="tab">分支图谱</button>
                <button type="button" class="st-ledger-tab" data-tab="data" role="tab">数据与扫描</button>
            </nav>

            <main class="st-ledger-body" id="st-ledger-body"></main>
            <div id="st-ledger-adjust-slot"></div>
            <div id="st-ledger-share-slot"></div>
        </div>
    `;

    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
            closeModal();
        }
    });

    backdrop.querySelector('#st-ledger-theme-btn')?.addEventListener('click', () => cycleUiTheme());
    backdrop.querySelector('#st-ledger-close-btn')?.addEventListener('click', () => closeModal());
    backdrop.querySelector('#st-ledger-header-sync')?.addEventListener('click', (e) => {
        if (e.target.closest('#st-ledger-header-stop')) {
            cancelScan();
        }
    });

    backdrop.querySelector('#st-ledger-tabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.st-ledger-tab');
        if (!btn) return;
        const tab = btn.getAttribute('data-tab');
        if (tab && tab !== state.activeTab) {
            const prevTab = state.activeTab;
            state.activeTab = tab;
            state.adjustAvatar = null;
            state.shareTarget = null;
            state.openPickerId = null;
            state.pickerSearch = '';
            state.statusMessage = null;
            resetClearConfirmation();

            // When manually returning to Overview from Time or Branches, reset temporary single-character drill-down
            if (tab === 'overview' && (prevTab === 'time' || prevTab === 'branches')) {
                state.timeAvatarFilter = 'all';
            }

            renderModalTabs();
            renderAdjustDialog();
            renderShareStudio();
            const bodyEl = document.getElementById('st-ledger-body');
            if (bodyEl) bodyEl.scrollTop = 0;
            renderModalBody();
        }
    });

    document.body.appendChild(backdrop);
}

/**
 * Update the sync status pill in the modal header.
 */
function updateHeaderSyncStatus() {
    const el = document.getElementById('st-ledger-header-sync');
    if (!el) return;

    const scan = getScanState();
    const store = getStore();

    if (scan.running) {
        const label = scan.mode === 'auto' ? '后台同步中' : '扫描中';
        const namePart = scan.currentCharName ? ` · ${escapeHtml(scan.currentCharName)}` : '';
        el.innerHTML = `
            <span class="st-ledger-live-pill st-ledger-live-pill-active">
                <span class="st-ledger-sync-spinner"></span>
                <span>${label} ${scan.current}/${scan.total}${namePart}</span>
            </span>
            <button type="button" class="st-ledger-mini-btn" id="st-ledger-header-stop">停止</button>
        `;
        return;
    }

    const syncLabel =
        store.lastFullSyncAt > 0
            ? `已同步 · ${formatRelativeTime(store.lastFullSyncAt)}`
            : '实时计数中';

    el.innerHTML = `
        <span class="st-ledger-live-pill" title="正在监听实时生成与发言事件">
            <span class="st-ledger-live-dot"></span>
            <span>${syncLabel}</span>
        </span>
    `;
}

/**
 * Sync active state on top tab buttons.
 */
function renderModalTabs() {
    const tabsEl = document.getElementById('st-ledger-tabs');
    if (!tabsEl) return;
    const buttons = tabsEl.querySelectorAll('.st-ledger-tab');
    buttons.forEach((btn) => {
        const isActive = btn.getAttribute('data-tab') === state.activeTab;
        btn.classList.toggle('st-ledger-tab-active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
}

/**
 * Render the active tab content inside the modal body.
 */
function renderModalBody() {
    const bodyEl = document.getElementById('st-ledger-body');
    if (!bodyEl) return;

    if (state.activeTab === 'overview') {
        renderOverviewTab(bodyEl);
    } else if (state.activeTab === 'time') {
        renderTimeTab(bodyEl);
    } else if (state.activeTab === 'branches') {
        renderBranchesTab(bodyEl);
    } else if (state.activeTab === 'data') {
        renderDataTab(bodyEl);
    }
}

/**
 * Collect selectable characters merging SillyTavern's loaded character list and ledger store.
 */
function getSelectableCharacters() {
    const store = getStore();
    const context = getSTContext();
    const map = new Map();

    for (const entry of Object.values(store.characters || {})) {
        map.set(entry.avatar, {
            avatar: entry.avatar,
            name: entry.name || entry.avatar,
            hasScan: (entry.scannedSummary?.lastScannedAt || 0) > 0,
            lastActiveAt: Math.max(entry.live?.lastActiveAt || 0, entry.scannedSummary?.lastScannedAt || 0),
        });
    }

    if (Array.isArray(context?.characters)) {
        for (const char of context.characters) {
            if (!char?.avatar) continue;
            if (!map.has(char.avatar)) {
                map.set(char.avatar, {
                    avatar: char.avatar,
                    name: char.name || char.avatar,
                    hasScan: false,
                    lastActiveAt: 0,
                });
            } else if (char.name) {
                map.get(char.avatar).name = char.name;
            }
        }
    }

    return Array.from(map.values()).sort(
        (a, b) => Number(b.hasScan) - Number(a.hasScan) || b.lastActiveAt - a.lastActiveAt || a.name.localeCompare(b.name),
    );
}

/* ============================================================================
 * Custom Floating Scrollable Picker Component (.st-ledger-picker)
 * Replaces all native <select> elements for consistent desktop & mobile UI.
 * ========================================================================== */

function closeActivePicker() {
    if (!state.openPickerId) return;
    state.openPickerId = null;
    state.pickerSearch = '';
    if (state.isOpen) {
        renderModalBody();
    }
}

/**
 * Build HTML for a custom floating picker.
 * @param {{ id: string, options: Array<{ value: string, label: string, sub?: string, pinned?: boolean }>, value: string, placeholder?: string, disabled?: boolean, alignRight?: boolean }} cfg
 */
function renderPickerHtml(cfg) {
    const {
        id,
        options = [],
        value,
        placeholder = '请选择',
        disabled = false,
        alignRight = false,
    } = cfg;
    const isOpen = !disabled && state.openPickerId === id;
    const current = options.find((o) => o.value === value) || options[0] || null;
    const currentLabel = current ? current.label : placeholder;
    const showSearch = options.length > 6;

    let filtered = options;
    if (isOpen && showSearch && state.pickerSearch.trim()) {
        const q = state.pickerSearch.trim().toLowerCase();
        filtered = options.filter(
            (o) =>
                o.pinned ||
                o.label.toLowerCase().includes(q) ||
                (o.sub && o.sub.toLowerCase().includes(q)),
        );
    }

    return `
        <div class="st-ledger-picker ${isOpen ? 'st-ledger-picker-open' : ''}" data-picker-id="${escapeHtml(id)}">
            <button
                type="button"
                class="st-ledger-picker-trigger"
                data-picker-trigger="${escapeHtml(id)}"
                aria-haspopup="listbox"
                aria-expanded="${isOpen ? 'true' : 'false'}"
                ${disabled ? 'disabled' : ''}
            >
                <span class="st-ledger-picker-label">${escapeHtml(currentLabel)}</span>
                <span class="st-ledger-picker-chevron">▾</span>
            </button>
            ${
                isOpen
                    ? `<div class="st-ledger-picker-menu ${alignRight ? 'st-ledger-picker-menu-right' : ''}" role="listbox">
                           ${
                               showSearch
                                   ? `<div class="st-ledger-picker-search-wrap">
                                          <input
                                              type="search"
                                              class="st-ledger-picker-search"
                                              data-picker-search="${escapeHtml(id)}"
                                              placeholder="筛选角色…"
                                              value="${escapeHtml(state.pickerSearch)}"
                                          />
                                      </div>`
                                   : ''
                           }
                           <div class="st-ledger-picker-list">
                               ${
                                   filtered.length === 0
                                       ? '<div class="st-ledger-picker-empty">无匹配项</div>'
                                       : filtered
                                             .map((opt) => {
                                                 const selected = opt.value === value;
                                                 return `
                                                     <div
                                                         class="st-ledger-picker-option ${selected ? 'st-ledger-picker-option-selected' : ''} ${opt.pinned ? 'st-ledger-picker-option-pinned' : ''}"
                                                         data-picker-option="${escapeHtml(id)}"
                                                         data-picker-value="${escapeHtml(opt.value)}"
                                                         role="option"
                                                         tabindex="0"
                                                         aria-selected="${selected ? 'true' : 'false'}"
                                                     >
                                                         <span class="st-ledger-picker-option-main">
                                                             <span class="st-ledger-picker-option-label">${escapeHtml(opt.label)}</span>
                                                             ${opt.sub ? `<span class="st-ledger-picker-option-sub">${escapeHtml(opt.sub)}</span>` : ''}
                                                         </span>
                                                         <span class="st-ledger-picker-check">${selected ? '✓' : ''}</span>
                                                     </div>
                                                 `;
                                             })
                                             .join('')
                               }
                           </div>
                       </div>`
                    : ''
            }
        </div>
    `;
}

/**
 * Bind interactive listeners for a custom picker inside a tab container.
 * @param {HTMLElement} container
 * @param {string} id
 * @param {(newValue: string) => void} onSelect
 */
function bindPickerEvents(container, id, onSelect) {
    const pickerEl = container.querySelector(`.st-ledger-picker[data-picker-id="${id}"]`);
    if (!pickerEl) return;

    pickerEl.querySelector(`[data-picker-trigger="${id}"]`)?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.openPickerId === id) {
            state.openPickerId = null;
            state.pickerSearch = '';
        } else {
            state.openPickerId = id;
            state.pickerSearch = '';
        }
        renderModalBody();
        // Auto-focus search only on desktop fine-pointer devices so mobile keyboards don't cover options
        const isDesktopFinePointer =
            typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(pointer: fine)').matches;
        if (state.openPickerId === id && isDesktopFinePointer) {
            const searchEl = document.querySelector(`[data-picker-search="${id}"]`);
            if (searchEl) searchEl.focus();
        }
    });

    const searchInput = pickerEl.querySelector(`[data-picker-search="${id}"]`);
    if (searchInput) {
        searchInput.addEventListener('click', (e) => e.stopPropagation());
        searchInput.addEventListener('input', (e) => {
            state.pickerSearch = e.target.value;
            renderModalBody();
            const restored = document.querySelector(`[data-picker-search="${id}"]`);
            if (restored) {
                restored.focus();
                restored.setSelectionRange(restored.value.length, restored.value.length);
            }
        });
    }

    const commitOption = (optEl) => {
        const val = optEl.getAttribute('data-picker-value');
        state.openPickerId = null;
        state.pickerSearch = '';
        onSelect(val ?? '');
    };

    pickerEl.querySelectorAll(`[data-picker-option="${id}"]`).forEach((optEl) => {
        optEl.addEventListener('click', (e) => {
            e.stopPropagation();
            commitOption(optEl);
        });
        optEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                commitOption(optEl);
            }
        });
    });
}

/* ============================================================================
 * Tab 1: 角色总览 (Overview with Ranking #, Click-to-Jump & Calibration)
 * ========================================================================== */

function renderOverviewTab(container) {
    const globalSummary = getMergedGlobalSummary();
    let rows = getMergedCharacterSummaries();

    const query = state.searchQuery.trim().toLowerCase();
    if (query) {
        rows = rows.filter(
            (r) =>
                r.name.toLowerCase().includes(query) ||
                r.avatar.toLowerCase().includes(query),
        );
    }

    rows = sortCharacterRows(rows, state.sortBy);

    const rerollDisplay =
        globalSummary.rerollRate !== null ? `${globalSummary.rerollRate.toFixed(2)}x` : '—';
    const effectiveTotalDisplay = globalSummary.hasAnyScan
        ? formatNumber(globalSummary.effectiveFloors)
        : '—';

    container.innerHTML = `
        <section class="st-ledger-kpi-grid">
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">已记录角色</div>
                <div class="st-ledger-kpi-value">${formatNumber(globalSummary.characterCount)}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">累计真实生成</div>
                <div class="st-ledger-kpi-value">${formatNumber(globalSummary.totalGenerations)}</div>
            </div>
            <div class="st-ledger-kpi-card" title="去重后的历史有效楼层总计">
                <div class="st-ledger-kpi-label">去重有效楼层</div>
                <div class="st-ledger-kpi-value">${effectiveTotalDisplay}</div>
            </div>
            <div class="st-ledger-kpi-card" title="(Swipe + 刷新) / 正常生成">
                <div class="st-ledger-kpi-label">平均重 Roll 率</div>
                <div class="st-ledger-kpi-value">${rerollDisplay}</div>
            </div>
        </section>

        <section class="st-ledger-toolbar">
            <input
                type="search"
                id="st-ledger-search"
                class="st-ledger-input"
                placeholder="筛选角色名称或头像文件名…"
                value="${escapeHtml(state.searchQuery)}"
            />
            <div class="st-ledger-toolbar-right">
                <span class="st-ledger-select-label">排序</span>
                ${renderPickerHtml({
                    id: 'sort',
                    options: SORT_OPTIONS,
                    value: state.sortBy,
                    alignRight: true,
                })}
            </div>
        </section>

        ${
            rows.length === 0
                ? `<div class="st-ledger-empty">
                        <div class="st-ledger-empty-title">${
                            query ? '没有匹配的角色记录' : '尚未记录到对话数据'
                        }</div>
                        <div class="st-ledger-empty-desc">${
                            query
                                ? '请尝试更换筛选关键词。'
                                : '发送消息、触发 AI 回复，或前往「数据与扫描」执行历史扫描，数据将在此呈现。'
                        }</div>
                   </div>`
                : `<div class="st-ledger-table-wrap">
                        <table class="st-ledger-table">
                            <thead>
                                <tr>
                                    <th class="st-ledger-col-rank">#</th>
                                    <th class="st-ledger-col-char">角色</th>
                                    <th class="st-ledger-col-num">真实生成</th>
                                    <th class="st-ledger-col-num">用户轮次</th>
                                    <th class="st-ledger-col-num">正常</th>
                                    <th class="st-ledger-col-num">Swipe</th>
                                    <th class="st-ledger-col-num">刷新</th>
                                    <th class="st-ledger-col-num">续写</th>
                                    <th class="st-ledger-col-num" title="跨文件指纹去重后的有效楼层数">有效楼层</th>
                                    <th class="st-ledger-col-num" title="历史聊天中的真实分叉点数">分支数</th>
                                    <th class="st-ledger-col-num" title="(Swipe + 刷新) / 正常生成">重 Roll 率</th>
                                    <th class="st-ledger-col-time">最近活跃</th>
                                    <th class="st-ledger-col-action">操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${rows.map((row, idx) => renderCharacterRow(row, idx + 1)).join('')}
                            </tbody>
                        </table>
                   </div>`
        }
    `;

    const searchInput = container.querySelector('#st-ledger-search');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            state.searchQuery = e.target.value;
            renderOverviewTab(container);
            const restored = container.querySelector('#st-ledger-search');
            if (restored) {
                restored.focus();
                restored.setSelectionRange(restored.value.length, restored.value.length);
            }
        });
    }

    bindPickerEvents(container, 'sort', (newSort) => {
        state.sortBy = newSort;
        renderOverviewTab(container);
    });

    container.querySelector('.st-ledger-table')?.addEventListener('click', (e) => {
        const shareBtn = e.target.closest('[data-share-avatar]');
        if (shareBtn) {
            const avatar = shareBtn.getAttribute('data-share-avatar');
            if (avatar) openShareStudio(avatar);
            return;
        }

        const adjustBtn = e.target.closest('[data-adjust-avatar]');
        if (adjustBtn) {
            const avatar = adjustBtn.getAttribute('data-adjust-avatar');
            if (avatar) openAdjustDialog(avatar);
            return;
        }

        const charLink = e.target.closest('.st-ledger-char-link');
        if (charLink) {
            const avatar = charLink.getAttribute('data-jump-avatar');
            if (avatar) jumpToCharacterTimeView(avatar);
        }
    });
}

function jumpToCharacterTimeView(avatar) {
    state.timeAvatarFilter = avatar;
    state.branchAvatar = avatar;
    state.activeTab = 'time';
    state.adjustAvatar = null;
    state.openPickerId = null;
    state.pickerSearch = '';
    state.statusMessage = null;
    renderModalTabs();
    renderAdjustDialog();
    const bodyEl = document.getElementById('st-ledger-body');
    if (bodyEl) bodyEl.scrollTop = 0;
    renderModalBody();
}

function sortCharacterRows(rows, sortBy) {
    const copy = rows.slice();
    copy.sort((a, b) => {
        if (sortBy === 'effectiveFloors') {
            return (b.effectiveFloors ?? -1) - (a.effectiveFloors ?? -1) || b.totalGenerations - a.totalGenerations;
        }
        if (sortBy === 'userTurns') {
            return b.userTurns - a.userTurns || b.totalGenerations - a.totalGenerations;
        }
        if (sortBy === 'lastActiveAt') {
            return b.lastActiveAt - a.lastActiveAt || b.totalGenerations - a.totalGenerations;
        }
        if (sortBy === 'rerollRate') {
            const ra = a.rerollRate ?? -1;
            const rb = b.rerollRate ?? -1;
            return rb - ra || b.totalGenerations - a.totalGenerations;
        }
        return b.totalGenerations - a.totalGenerations || b.userTurns - a.userTurns;
    });
    return copy;
}

function buildAdjustTooltip(adj) {
    if (!adj) return '';
    const labels = [
        ['userTurns', '用户'],
        ['normal', '正常'],
        ['swipe', 'Swipe'],
        ['regenerate', '刷新'],
        ['continue', '续写'],
        ['effectiveFloors', '有效楼层'],
    ];
    const parts = [];
    for (const [key, label] of labels) {
        const delta = Number(adj[key]) || 0;
        if (delta !== 0) {
            parts.push(`${label} ${delta > 0 ? '+' : ''}${delta}`);
        }
    }
    if (adj.note) {
        parts.push(`备注：${adj.note}`);
    }
    return parts.join(' · ') || '已手动校准';
}

function renderCharacterRow(row, rank) {
    const effectiveDisplay = row.effectiveFloors !== null ? formatNumber(row.effectiveFloors) : '—';
    const branchDisplay = row.branchCount !== null ? formatNumber(row.branchCount) : '—';
    const rerollDisplay = row.rerollRate !== null ? `${row.rerollRate.toFixed(2)}x` : '—';
    const calibratedBadge = row.hasManualAdjust
        ? `<span class="st-ledger-calibrated-tag" title="${escapeHtml(buildAdjustTooltip(row.manualAdjust))}">已校准</span>`
        : '';
    const rankClass =
        rank === 1
            ? 'st-ledger-rank-badge st-ledger-rank-1'
            : rank === 2
              ? 'st-ledger-rank-badge st-ledger-rank-2'
              : rank === 3
                ? 'st-ledger-rank-badge st-ledger-rank-3'
                : 'st-ledger-rank-num';

    return `
        <tr>
            <td class="st-ledger-col-rank">
                <span class="${rankClass}">${rank}</span>
            </td>
            <td class="st-ledger-col-char">
                <div class="st-ledger-char-title-row">
                    <button
                        type="button"
                        class="st-ledger-char-link"
                        data-jump-avatar="${escapeHtml(row.avatar)}"
                        title="点击查看「${escapeHtml(row.name)}」的时间纪录与分支图谱"
                    >${escapeHtml(row.name)}</button>
                    ${calibratedBadge}
                </div>
                <div class="st-ledger-char-avatar" title="${escapeHtml(row.avatar)}">${escapeHtml(row.avatar)}</div>
            </td>
            <td class="st-ledger-col-num st-ledger-strong">${formatNumber(row.totalGenerations)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.userTurns)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.normal)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.swipe)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.regenerate)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.continue)}</td>
            <td class="st-ledger-col-num ${row.effectiveFloors === null ? 'st-ledger-muted' : ''}">${effectiveDisplay}</td>
            <td class="st-ledger-col-num ${row.branchCount === null ? 'st-ledger-muted' : ''}">${branchDisplay}</td>
            <td class="st-ledger-col-num">${rerollDisplay}</td>
            <td class="st-ledger-col-time st-ledger-muted">${formatDateTime(row.lastActiveAt)}</td>
            <td class="st-ledger-col-action">
                <div class="st-ledger-row-actions">
                    <button
                        type="button"
                        class="st-ledger-row-action-btn"
                        data-share-avatar="${escapeHtml(row.avatar)}"
                        title="生成该角色的聊天数据分享海报"
                    >海报</button>
                    <button
                        type="button"
                        class="st-ledger-row-action-btn"
                        data-adjust-avatar="${escapeHtml(row.avatar)}"
                        title="手动校准该角色的统计数值"
                    >校准</button>
                </div>
            </td>
        </tr>
    `;
}

function openAdjustDialog(avatar) {
    state.adjustAvatar = avatar;
    state.openPickerId = null;
    renderAdjustDialog();
}

function closeAdjustDialog() {
    state.adjustAvatar = null;
    renderAdjustDialog();
}

function renderAdjustDialog() {
    const slot = document.getElementById('st-ledger-adjust-slot');
    if (!slot) return;

    if (!state.adjustAvatar) {
        slot.innerHTML = '';
        return;
    }

    const row = getMergedCharacterSummaries().find((r) => r.avatar === state.adjustAvatar);
    if (!row) {
        state.adjustAvatar = null;
        slot.innerHTML = '';
        return;
    }

    const fields = [
        { key: 'userTurns', label: '用户轮次', auto: row.autoStats.userTurns, current: row.userTurns },
        { key: 'normal', label: '正常回复', auto: row.autoStats.normal, current: row.normal },
        { key: 'swipe', label: 'Swipe 生成', auto: row.autoStats.swipe, current: row.swipe },
        { key: 'regenerate', label: '刷新重写', auto: row.autoStats.regenerate, current: row.regenerate },
        { key: 'continue', label: '续写生成', auto: row.autoStats.continue, current: row.continue },
        {
            key: 'effectiveFloors',
            label: '去重有效楼层',
            auto: row.autoStats.effectiveFloors,
            current: row.effectiveFloors ?? 0,
        },
    ];

    slot.innerHTML = `
        <div class="st-ledger-adjust-backdrop" id="st-ledger-adjust-backdrop">
            <div class="st-ledger-adjust-dialog" role="dialog" aria-modal="true" aria-label="手动校准数据">
                <div class="st-ledger-adjust-header">
                    <div>
                        <h3 class="st-ledger-section-title">校准角色数据 · ${escapeHtml(row.name)}</h3>
                        <p class="st-ledger-section-desc">修改期望最终值后自动保存差值，未来新聊天与历史重扫不会覆盖校准结果。</p>
                    </div>
                    <button type="button" class="st-ledger-close-btn" id="st-ledger-adjust-close" aria-label="关闭校准">×</button>
                </div>

                <div class="st-ledger-adjust-body">
                    <table class="st-ledger-adjust-grid">
                        <thead>
                            <tr>
                                <th>统计维度</th>
                                <th class="st-ledger-col-num">自动统计原值</th>
                                <th class="st-ledger-col-num">当前最终值</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${fields
                                .map(
                                    (f) => `
                                <tr>
                                    <td>${f.label}</td>
                                    <td class="st-ledger-col-num st-ledger-muted">${formatNumber(f.auto)}</td>
                                    <td class="st-ledger-col-num">
                                        <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            class="st-ledger-adjust-num-input"
                                            data-adjust-key="${f.key}"
                                            data-adjust-auto="${f.auto}"
                                            value="${f.current}"
                                        />
                                    </td>
                                </tr>
                            `,
                                )
                                .join('')}
                        </tbody>
                    </table>

                    <div class="st-ledger-adjust-note-wrap">
                        <label class="st-ledger-select-label" for="st-ledger-adjust-note">校准备注（可选）</label>
                        <input
                            type="text"
                            id="st-ledger-adjust-note"
                            class="st-ledger-input st-ledger-adjust-note-input"
                            maxlength="120"
                            placeholder="例如：补录旧设备删除的聊天轮次"
                            value="${escapeHtml(row.manualAdjust?.note || '')}"
                        />
                    </div>
                </div>

                <div class="st-ledger-adjust-footer">
                    <button type="button" class="st-ledger-btn st-ledger-btn-danger" id="st-ledger-adjust-reset">
                        重置为自动统计
                    </button>
                    <div class="st-ledger-actions-row">
                        <button type="button" class="st-ledger-btn" id="st-ledger-adjust-cancel">取消</button>
                        <button type="button" class="st-ledger-btn st-ledger-btn-primary" id="st-ledger-adjust-save">保存校准</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    slot.querySelector('#st-ledger-adjust-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'st-ledger-adjust-backdrop') {
            closeAdjustDialog();
        }
    });
    slot.querySelector('#st-ledger-adjust-close')?.addEventListener('click', closeAdjustDialog);
    slot.querySelector('#st-ledger-adjust-cancel')?.addEventListener('click', closeAdjustDialog);

    slot.querySelector('#st-ledger-adjust-reset')?.addEventListener('click', () => {
        const avatar = state.adjustAvatar;
        state.adjustAvatar = null;
        resetCharacterManualAdjust(avatar);
        renderAdjustDialog();
    });

    slot.querySelector('#st-ledger-adjust-save')?.addEventListener('click', () => {
        const avatar = state.adjustAvatar;
        const deltas = {};
        slot.querySelectorAll('.st-ledger-adjust-num-input').forEach((input) => {
            const key = input.getAttribute('data-adjust-key');
            const autoVal = Number(input.getAttribute('data-adjust-auto')) || 0;
            const rawVal = Number(input.value);
            const targetVal = Number.isFinite(rawVal) && rawVal >= 0 ? Math.floor(rawVal) : autoVal;
            deltas[key] = targetVal - autoVal;
        });
        const noteInput = slot.querySelector('#st-ledger-adjust-note');
        deltas.note = noteInput ? noteInput.value.trim() : '';

        state.adjustAvatar = null;
        setCharacterManualAdjust(avatar, deltas);
        renderAdjustDialog();
    });
}

/* ============================================================================
 * Tab 2: 时间与纪录 (Unified AI Turns Metric, Heatmap & 24h Distribution)
 * ========================================================================== */

function renderTimeTab(container) {
    const store = getStore();
    const recordedChars = Object.values(store.characters || {}).sort(
        (a, b) =>
            Math.max(b.live?.lastActiveAt || 0, b.scannedSummary?.lastScannedAt || 0) -
            Math.max(a.live?.lastActiveAt || 0, a.scannedSummary?.lastScannedAt || 0),
    );

    if (
        state.timeAvatarFilter !== 'all' &&
        !store.characters?.[state.timeAvatarFilter]
    ) {
        state.timeAvatarFilter = 'all';
    }

    const nameCounts = new Map();
    for (const c of recordedChars) {
        const displayName = c.name || c.avatar;
        nameCounts.set(displayName, (nameCounts.get(displayName) || 0) + 1);
    }

    const pickerOptions = [
        { value: 'all', label: '全部角色', pinned: true },
        ...recordedChars.map((c) => {
            const displayName = c.name || c.avatar;
            const isDup = (nameCounts.get(displayName) || 0) > 1;
            return {
                value: c.avatar,
                label: displayName,
                sub: isDup && c.avatar !== displayName ? c.avatar : '',
            };
        }),
    ];

    const analytics = computeTimeAnalytics(state.timeAvatarFilter, {
        weeks: state.heatmapWeeks,
    });

    const peakVal = analytics.peakDay ? `${formatNumber(analytics.peakDay.aiGenerations)} 轮` : '—';
    const peakSub = analytics.peakDay
        ? `${analytics.peakDay.dateKey} · 用户 ${formatNumber(analytics.peakDay.userTurns)} / AI ${formatNumber(analytics.peakDay.aiGenerations)}（共 ${formatNumber(analytics.peakDay.totalInteractions)} 条交互）`
        : '暂无记录';

    const longestStreakVal = `${formatNumber(analytics.longestStreak.days)} 天`;
    const longestStreakSub = analytics.longestStreak.startDate
        ? `${analytics.longestStreak.startDate} ~ ${analytics.longestStreak.endDate}`
        : '暂无连续记录';

    const currentStreakVal = `${formatNumber(analytics.currentStreak.days)} 天`;
    const currentStreakSub = analytics.currentStreak.startDate
        ? `自 ${analytics.currentStreak.startDate} 起延续`
        : '今日/昨日暂无活跃';

    const sessionVal = analytics.longestDurationSession
        ? formatDuration(analytics.longestDurationSession.durationMs)
        : '—';
    const sessionSub = analytics.longestDurationSession
        ? `${analytics.longestDurationSession.dateKey} · AI ${formatNumber(analytics.longestDurationSession.aiTurns)} 轮 / 共 ${formatNumber(analytics.longestDurationSession.turns)} 条交互`
        : '间隔 ≤ 30 分钟视为连聊';

    container.innerHTML = `
        <section class="st-ledger-toolbar">
            <div class="st-ledger-toolbar-left">
                <span class="st-ledger-select-label">统计范围</span>
                ${renderPickerHtml({
                    id: 'timeChar',
                    options: pickerOptions,
                    value: state.timeAvatarFilter,
                })}
                <button
                    type="button"
                    class="st-ledger-btn"
                    id="st-ledger-time-share"
                    title="${state.timeAvatarFilter === 'all' ? '生成全角色综合档案海报' : '生成当前角色的聊天数据分享海报'}"
                >生成海报</button>
            </div>
            <div class="st-ledger-toolbar-right">
                <div class="st-ledger-segmented" role="group" aria-label="热力图时间范围">
                    <button type="button" class="st-ledger-seg-btn ${state.heatmapWeeks === 26 ? 'st-ledger-seg-active' : ''}" data-weeks="26">近半年</button>
                    <button type="button" class="st-ledger-seg-btn ${state.heatmapWeeks === 52 ? 'st-ledger-seg-active' : ''}" data-weeks="52">近一年</button>
                </div>
            </div>
        </section>

        <section class="st-ledger-kpi-grid">
            <div class="st-ledger-kpi-card" title="${escapeHtml(peakSub)}">
                <div class="st-ledger-kpi-label">单日最高聊天</div>
                <div class="st-ledger-kpi-value">${peakVal}</div>
                <div class="st-ledger-kpi-sub">${escapeHtml(peakSub)}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">历史最长连续天数</div>
                <div class="st-ledger-kpi-value">${longestStreakVal}</div>
                <div class="st-ledger-kpi-sub">${escapeHtml(longestStreakSub)}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">当前连续天数</div>
                <div class="st-ledger-kpi-value">${currentStreakVal}</div>
                <div class="st-ledger-kpi-sub">${escapeHtml(currentStreakSub)}</div>
            </div>
            <div class="st-ledger-kpi-card" title="${escapeHtml(sessionSub)}">
                <div class="st-ledger-kpi-label">最长单次沉浸连聊</div>
                <div class="st-ledger-kpi-value st-ledger-kpi-sm">${escapeHtml(sessionVal)}</div>
                <div class="st-ledger-kpi-sub">${escapeHtml(sessionSub)}</div>
            </div>
        </section>

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">活跃热力图（近 ${analytics.heatmap.weeks} 周）</h3>
                    <p class="st-ledger-section-desc">按 AI 真实生成轮次分级 · 共 ${formatNumber(analytics.heatmap.totalActiveDays)} 个活跃日 · 悬浮查看明细</p>
                </div>
                <div class="st-ledger-heatmap-legend">
                    <span>少</span>
                    <span class="st-ledger-hm-cell st-ledger-hm-l0"></span>
                    <span class="st-ledger-hm-cell st-ledger-hm-l1"></span>
                    <span class="st-ledger-hm-cell st-ledger-hm-l2"></span>
                    <span class="st-ledger-hm-cell st-ledger-hm-l3"></span>
                    <span class="st-ledger-hm-cell st-ledger-hm-l4"></span>
                    <span>多</span>
                </div>
            </div>
            ${renderHeatmapHtml(analytics.heatmap)}
        </section>

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">24 小时活跃时段分布</h3>
                    <p class="st-ledger-section-desc">
                        ${
                            analytics.hourly.total > 0
                                ? `累计 ${formatNumber(analytics.hourly.total)} 轮带时间戳 AI 生成 · 峰值时段：${analytics.hourly.peakHours.join('、')}`
                                : '暂无带有效时间戳的 AI 生成记录'
                        }
                    </p>
                </div>
            </div>
            ${renderHourlyChartHtml(analytics.hourly)}
        </section>
    `;

    bindPickerEvents(container, 'timeChar', (val) => {
        state.timeAvatarFilter = val || 'all';
        if (val && val !== 'all') {
            state.branchAvatar = val;
        }
        renderTimeTab(container);
    });

    container.querySelector('#st-ledger-time-share')?.addEventListener('click', () => {
        openShareStudio(state.timeAvatarFilter || 'all');
    });

    container.querySelectorAll('.st-ledger-seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const w = Number(btn.getAttribute('data-weeks'));
            if (w === 26 || w === 52) {
                state.heatmapWeeks = w;
                renderTimeTab(container);
            }
        });
    });
}

function renderHeatmapHtml(heatmap) {
    const monthLabelByWeek = new Map();
    for (const m of heatmap.monthLabels) {
        monthLabelByWeek.set(m.weekIndex, m.label);
    }

    const colsHtml = heatmap.columns
        .map((col, wIdx) => {
            const monthText = monthLabelByWeek.get(wIdx) || '';
            const cellsHtml = col
                .map((cell) => {
                    if (cell.isFuture) {
                        return '<span class="st-ledger-hm-cell st-ledger-hm-future"></span>';
                    }
                    const tip =
                        cell.totalInteractions > 0
                            ? `${cell.dateKey}：AI ${cell.aiGenerations} 轮 · 用户 ${cell.userTurns} 条（共 ${cell.totalInteractions} 条交互）`
                            : `${cell.dateKey}：无记录`;
                    return `<span class="st-ledger-hm-cell st-ledger-hm-l${cell.level}" title="${escapeHtml(tip)}"></span>`;
                })
                .join('');

            return `
                <div class="st-ledger-hm-col">
                    <div class="st-ledger-hm-month">${escapeHtml(monthText)}</div>
                    <div class="st-ledger-hm-days">${cellsHtml}</div>
                </div>
            `;
        })
        .join('');

    return `
        <div class="st-ledger-hm-scroll">
            <div class="st-ledger-hm-wrap">
                <div class="st-ledger-hm-weekdays">
                    <span></span>
                    <span>一</span>
                    <span></span>
                    <span>三</span>
                    <span></span>
                    <span>五</span>
                    <span></span>
                </div>
                <div class="st-ledger-hm-grid">${colsHtml}</div>
            </div>
        </div>
    `;
}

function renderHourlyChartHtml(hourly) {
    const barsHtml = hourly.buckets
        .map((b) => {
            const height = b.aiCount > 0 ? Math.max(4, Math.round(b.heightPct)) : 0;
            const tip = `${b.label}–${b.shortLabel}:59 · AI ${formatNumber(b.aiCount)} 轮 (${b.pct.toFixed(1)}%) · 用户 ${formatNumber(b.userCount)} 条`;
            const peakClass = b.isPeak ? 'st-ledger-bar-peak' : '';
            return `
                <div class="st-ledger-bar-col" title="${escapeHtml(tip)}">
                    <div class="st-ledger-bar-track">
                        <div class="st-ledger-bar-fill ${peakClass}" style="height: ${height}%"></div>
                    </div>
                    <div class="st-ledger-bar-label ${b.hour % 3 === 0 ? 'st-ledger-bar-label-major' : ''}">${b.shortLabel}</div>
                </div>
            `;
        })
        .join('');

    return `<div class="st-ledger-bar-chart">${barsHtml}</div>`;
}

/* ============================================================================
 * Tab 3: 分支图谱 (Branch Tree Topology)
 * ========================================================================== */

function renderBranchesTab(container) {
    const selectable = getSelectableCharacters();
    const store = getStore();
    const scan = getScanState();

    if (!state.branchAvatar || !selectable.some((c) => c.avatar === state.branchAvatar)) {
        const current = resolveCurrentContextCharacter();
        if (current && selectable.some((c) => c.avatar === current.avatar)) {
            state.branchAvatar = current.avatar;
        } else if (selectable.length > 0) {
            state.branchAvatar = selectable[0].avatar;
        } else {
            state.branchAvatar = '';
        }
    }

    const selectedMeta = selectable.find((c) => c.avatar === state.branchAvatar) || null;
    const entry = state.branchAvatar ? store.characters?.[state.branchAvatar] : null;
    const tree = entry?.branchTree || null;
    const stats = tree?.stats || null;

    const branchNameCounts = new Map();
    for (const c of selectable) {
        branchNameCounts.set(c.name, (branchNameCounts.get(c.name) || 0) + 1);
    }

    const pickerOptions = selectable.map((c) => {
        const isDup = (branchNameCounts.get(c.name) || 0) > 1;
        return {
            value: c.avatar,
            label: `${c.name}${c.hasScan ? '' : ' (未扫描)'}`,
            sub: isDup && c.avatar !== c.name ? c.avatar : '',
        };
    });

    const statusBanner = state.statusMessage
        ? `<div class="st-ledger-banner st-ledger-banner-${escapeHtml(state.statusMessage.type)}">
                ${escapeHtml(state.statusMessage.text)}
           </div>`
        : '';

    container.innerHTML = `
        ${statusBanner}
        <section class="st-ledger-toolbar">
            <div class="st-ledger-toolbar-left">
                <span class="st-ledger-select-label">选择角色</span>
                ${renderPickerHtml({
                    id: 'branchChar',
                    options: pickerOptions,
                    value: state.branchAvatar,
                    placeholder: '暂无可用角色',
                    disabled: selectable.length === 0,
                })}
                <button
                    type="button"
                    class="st-ledger-btn"
                    id="st-ledger-branch-share"
                    ${!selectedMeta ? 'disabled' : ''}
                    title="生成当前角色的聊天数据分享海报"
                >生成海报</button>
            </div>
            <div class="st-ledger-toolbar-right">
                <button
                    type="button"
                    class="st-ledger-btn st-ledger-btn-primary"
                    id="st-ledger-branch-refresh"
                    ${!selectedMeta || scan.running ? 'disabled' : ''}
                >
                    ${scan.running ? '扫描中…' : '刷新当前角色分支'}
                </button>
            </div>
        </section>

        ${
            !stats
                ? `<div class="st-ledger-empty">
                        <div class="st-ledger-empty-title">该角色尚未生成分支图谱</div>
                        <div class="st-ledger-empty-desc">
                            点击上方「刷新当前角色分支」，或前往「数据与扫描」执行扫描，即可还原该角色所有聊天文件的世界线分叉拓扑。
                        </div>
                   </div>`
                : `
                    <section class="st-ledger-kpi-grid">
                        <div class="st-ledger-kpi-card">
                            <div class="st-ledger-kpi-label">聊天文件数</div>
                            <div class="st-ledger-kpi-value">${formatNumber(stats.chatCount)}</div>
                        </div>
                        <div class="st-ledger-kpi-card">
                            <div class="st-ledger-kpi-label">去重有效楼层</div>
                            <div class="st-ledger-kpi-value">${formatNumber(stats.effectiveFloors)}</div>
                        </div>
                        <div class="st-ledger-kpi-card">
                            <div class="st-ledger-kpi-label">分叉点数</div>
                            <div class="st-ledger-kpi-value">${formatNumber(stats.branchPoints)}</div>
                        </div>
                        <div class="st-ledger-kpi-card" title="总原始楼层 ${formatNumber(stats.totalRawFloors)} - 去重有效楼层 ${formatNumber(stats.effectiveFloors)}">
                            <div class="st-ledger-kpi-label">重叠节省楼层</div>
                            <div class="st-ledger-kpi-value">${formatNumber(stats.savedFloors)}</div>
                        </div>
                    </section>

                    <section class="st-ledger-panel">
                        <div class="st-ledger-panel-header">
                            <div>
                                <h3 class="st-ledger-section-title">分支世界线拓扑</h3>
                                <p class="st-ledger-section-desc">
                                    已压缩无分叉的连续线性楼层 · 点击节点左侧箭头可折叠或展开子树
                                </p>
                            </div>
                        </div>
                        <div class="st-ledger-tree-root" id="st-ledger-tree-root">
                            ${
                                tree.roots && tree.roots.length > 0
                                    ? tree.roots.map((node, i) => renderBranchNodeHtml(node, `${state.branchAvatar}:${i}`, 0)).join('')
                                    : '<div class="st-ledger-empty-desc">该角色暂无有效聊天消息。</div>'
                            }
                        </div>
                    </section>
                  `
        }
    `;

    bindPickerEvents(container, 'branchChar', (val) => {
        state.branchAvatar = val;
        if (val) state.timeAvatarFilter = val;
        state.statusMessage = null;
        renderBranchesTab(container);
    });

    container.querySelector('#st-ledger-branch-share')?.addEventListener('click', () => {
        if (state.branchAvatar) {
            openShareStudio(state.branchAvatar);
        }
    });

    container.querySelector('#st-ledger-branch-refresh')?.addEventListener('click', async () => {
        if (!selectedMeta) return;
        state.statusMessage = null;
        try {
            await scanCharacterWithLock(
                { avatar: selectedMeta.avatar, name: selectedMeta.name },
                { force: true },
            );
            state.statusMessage = {
                type: 'success',
                text: `已完成「${selectedMeta.name}」的历史扫描与分支图谱更新。`,
            };
        } catch (err) {
            state.statusMessage = {
                type: 'error',
                text: `扫描失败：${err?.message || '未知错误'}`,
            };
        }
        if (state.isOpen && state.activeTab === 'branches') {
            renderBranchesTab(container);
        }
    });

    container.querySelector('#st-ledger-tree-root')?.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('.st-ledger-tree-toggle');
        if (!toggleBtn) return;
        const nodeId = toggleBtn.getAttribute('data-node-id');
        if (!nodeId) return;
        if (state.collapsedNodes.has(nodeId)) {
            state.collapsedNodes.delete(nodeId);
        } else {
            state.collapsedNodes.add(nodeId);
        }
        renderBranchesTab(container);
    });
}

function renderBranchNodeHtml(node, nodeId, depth) {
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const isCollapsed = state.collapsedNodes.has(nodeId);

    const floorRange =
        node.startFloor === node.endFloor
            ? `F${node.startFloor}`
            : `F${node.startFloor} – F${node.endFloor}`;

    const depthLabel = node.isGreetingOnly
        ? '开场白'
        : `净延伸 ${formatNumber(node.netDepth)} 层`;

    const fileBadges = (node.files || [])
        .map((f) => `<span class="st-ledger-tree-file" title="${escapeHtml(f)}">${escapeHtml(f)}</span>`)
        .join('');

    const branchBadge =
        hasChildren && node.children.length > 1
            ? `<span class="st-ledger-tree-fork-badge">${node.children.length} 条分支</span>`
            : '';

    const sharedBadge =
        hasChildren && node.fileCount > 1
            ? `<span class="st-ledger-tree-meta">共享 ${node.fileCount} 档</span>`
            : '';

    const totalBadge =
        !hasChildren
            ? `<span class="st-ledger-tree-meta">总 ${formatNumber(node.totalFloors)} 层</span>`
            : '';

    const timeText = node.lastActiveAt ? formatDateTime(node.lastActiveAt) : '';

    return `
        <div class="st-ledger-tree-item ${depth > 0 ? 'st-ledger-tree-child' : ''}">
            <div class="st-ledger-tree-card ${node.isBranchPoint ? 'st-ledger-tree-card-fork' : ''}">
                <div class="st-ledger-tree-main">
                    ${
                        hasChildren
                            ? `<button type="button" class="st-ledger-tree-toggle" data-node-id="${escapeHtml(nodeId)}" aria-label="折叠或展开">
                                   ${isCollapsed ? '▸' : '▾'}
                               </button>`
                            : '<span class="st-ledger-tree-leaf-dot"></span>'
                    }
                    <span class="st-ledger-tree-range">${floorRange}</span>
                    <span class="st-ledger-tree-depth">${depthLabel}</span>
                    ${branchBadge}
                    ${sharedBadge}
                    ${totalBadge}
                    ${timeText ? `<span class="st-ledger-tree-time">${escapeHtml(timeText)}</span>` : ''}
                </div>
                ${
                    node.preview
                        ? `<div class="st-ledger-tree-preview">${escapeHtml(node.preview)}</div>`
                        : ''
                }
                ${fileBadges ? `<div class="st-ledger-tree-files">${fileBadges}</div>` : ''}
            </div>
            ${
                hasChildren && !isCollapsed
                    ? `<div class="st-ledger-tree-children">
                           ${node.children
                               .map((child, idx) => renderBranchNodeHtml(child, `${nodeId}.${idx}`, depth + 1))
                               .join('')}
                       </div>`
                    : ''
            }
        </div>
    `;
}

/* ============================================================================
 * Tab 4: 数据与扫描 (Toggles, Manual Scans, Per-File Diagnostics, JSON Backup)
 * ========================================================================== */

function renderDataTab(container) {
    const store = getStore();
    const settings = getSettings();
    const scan = getScanState();
    const charCount = Object.keys(store.characters).length;
    const isConfirmingClear = Date.now() < state.confirmClearUntil;

    const statusBanner = state.statusMessage
        ? `<div class="st-ledger-banner st-ledger-banner-${escapeHtml(state.statusMessage.type)}">
                ${escapeHtml(state.statusMessage.text)}
           </div>`
        : '';

    const pct = scan.total > 0 ? Math.min(100, Math.round((scan.current / scan.total) * 100)) : 0;

    container.innerHTML = `
        ${statusBanner}

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">历史记录扫描与后台同步</h3>
                    <p class="st-ledger-section-desc">
                        按文件大小与最后消息时间增量比对，仅扫描有变动的角色，跨文件全正文指纹去重防止开分支重算。
                    </p>
                </div>
            </div>

            <label class="st-ledger-toggle-row">
                <input
                    type="checkbox"
                    id="st-ledger-autoscan-toggle"
                    class="st-ledger-checkbox"
                    ${settings.autoScanOnStartup ? 'checked' : ''}
                />
                <span>酒馆启动时自动后台增量同步（延迟 3 秒限速执行）</span>
            </label>

            <label class="st-ledger-toggle-row">
                <input
                    type="checkbox"
                    id="st-ledger-hidden-toggle"
                    class="st-ledger-checkbox"
                    ${settings.includeHiddenMessages ? 'checked' : ''}
                />
                <span>计入已隐藏楼层（兼容 <code>/hide</code> 与记忆总结扩展自动隐藏的旧章节）</span>
            </label>

            <label class="st-ledger-toggle-row">
                <input
                    type="checkbox"
                    id="${DATA_WAND_TOGGLE_ID}"
                    class="st-ledger-checkbox"
                    ${settings.showWandEntry !== false ? 'checked' : ''}
                />
                <span>在魔法棒菜单显示快捷入口</span>
            </label>

            <div class="st-ledger-actions-row">
                <button type="button" class="st-ledger-btn st-ledger-btn-primary" id="st-ledger-scan-current" ${scan.running ? 'disabled' : ''}>
                    扫描当前角色
                </button>
                <button type="button" class="st-ledger-btn" id="st-ledger-scan-incremental" ${scan.running ? 'disabled' : ''}>
                    全角色增量同步
                </button>
                <button type="button" class="st-ledger-btn" id="st-ledger-scan-force" ${scan.running ? 'disabled' : ''}>
                    强制全量重扫
                </button>
                ${
                    scan.running
                        ? '<button type="button" class="st-ledger-btn st-ledger-btn-danger" id="st-ledger-scan-cancel">停止扫描</button>'
                        : ''
                }
            </div>

            ${
                scan.running
                    ? `<div class="st-ledger-progress-wrap">
                           <div class="st-ledger-progress-head">
                               <span>正在同步 ${scan.current}/${scan.total}${scan.currentCharName ? ` · ${escapeHtml(scan.currentCharName)}` : ''}</span>
                               <span>${pct}%</span>
                           </div>
                           <div class="st-ledger-progress-bar">
                               <div class="st-ledger-progress-fill" style="width: ${pct}%"></div>
                           </div>
                       </div>`
                    : `<div class="st-ledger-footnote">
                           最近全量/增量同步：${store.lastFullSyncAt > 0 ? formatDateTime(store.lastFullSyncAt) : '尚未执行'}
                       </div>
                       ${renderScanDiagnosticsHtml(store.lastScanDiagnostics)}`
            }
        </section>

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">JSON 备份与防重合并</h3>
                    <p class="st-ledger-section-desc">
                        导出轻量化聚合统计 JSON；导入时按角色头像主键与日期桶执行防重合并（兼容 Phase 1 与 Phase 2 备份）。
                    </p>
                </div>
            </div>
            <div class="st-ledger-actions-row">
                <button type="button" class="st-ledger-btn st-ledger-btn-primary" id="st-ledger-export-btn">
                    导出 JSON 备份
                </button>
                <button type="button" class="st-ledger-btn" id="st-ledger-import-btn">
                    导入并合并 JSON
                </button>
                <input type="file" id="st-ledger-import-file" accept=".json,application/json" hidden />
            </div>
            <div class="st-ledger-footnote">
                当前已保存 ${formatNumber(charCount)} 个角色 · 最近更新：${formatDateTime(store.updatedAt)}
            </div>
        </section>

        <section class="st-ledger-panel st-ledger-panel-danger">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">清空统计数据</h3>
                    <p class="st-ledger-section-desc">
                        清空本地 <code>extension_settings['st_ledger']</code> 中的所有统计记录，不会影响酒馆聊天文件。建议先导出备份。
                    </p>
                </div>
            </div>
            <div class="st-ledger-actions-row">
                <button type="button" class="st-ledger-btn st-ledger-btn-danger" id="st-ledger-clear-btn">
                    ${isConfirmingClear ? '再次点击确认清空全部数据' : '清空全部统计数据'}
                </button>
                ${
                    isConfirmingClear
                        ? '<button type="button" class="st-ledger-btn" id="st-ledger-clear-cancel">取消</button>'
                        : ''
                }
            </div>
        </section>
    `;

    container.querySelector('#st-ledger-autoscan-toggle')?.addEventListener('change', (e) => {
        updateSettings({ autoScanOnStartup: Boolean(e.target.checked) });
    });

    container.querySelector('#st-ledger-hidden-toggle')?.addEventListener('change', (e) => {
        updateSettings({ includeHiddenMessages: Boolean(e.target.checked) });
        state.statusMessage = {
            type: 'info',
            text: '已更新隐藏楼层统计设置，点击「全角色增量同步」或「扫描当前角色」即可按新口径重新计算。',
        };
        renderModalBody();
    });

    container.querySelector(`#${DATA_WAND_TOGGLE_ID}`)?.addEventListener('change', (e) => {
        handleWandEntryToggleChange(e.target.checked);
    });

    container.querySelector('#st-ledger-scan-current')?.addEventListener('click', async () => {
        state.statusMessage = null;
        try {
            const current = resolveCurrentContextCharacter();
            if (!current) {
                state.statusMessage = { type: 'error', text: '请先在酒馆中打开一个角色对话，再扫描当前角色。' };
                renderModalBody();
                return;
            }
            await scanCharacterWithLock(current, { force: true });
            state.statusMessage = {
                type: 'success',
                text: `已完成当前角色「${current.name}」的历史扫描与分支去重。`,
            };
        } catch (err) {
            state.statusMessage = {
                type: 'error',
                text: `扫描失败：${err?.message || '未知错误'}`,
            };
        }
        if (state.isOpen && state.activeTab === 'data') renderModalBody();
    });

    container.querySelector('#st-ledger-scan-incremental')?.addEventListener('click', () => runBatchScan(false));
    container.querySelector('#st-ledger-scan-force')?.addEventListener('click', () => runBatchScan(true));
    container.querySelector('#st-ledger-scan-cancel')?.addEventListener('click', () => cancelScan());

    container.querySelector('#st-ledger-export-btn')?.addEventListener('click', handleExportJson);

    const importBtn = container.querySelector('#st-ledger-import-btn');
    const fileInput = container.querySelector('#st-ledger-import-file');
    if (importBtn && fileInput) {
        importBtn.addEventListener('click', () => {
            fileInput.value = '';
            fileInput.click();
        });
        fileInput.addEventListener('change', handleImportFile);
    }

    container.querySelector('#st-ledger-clear-btn')?.addEventListener('click', handleClearClick);
    container.querySelector('#st-ledger-clear-cancel')?.addEventListener('click', () => {
        resetClearConfirmation();
        renderModalBody();
    });
}

async function runBatchScan(force) {
    state.statusMessage = null;
    try {
        const res = await scanAllCharacters({ force, isAuto: false });
        if (res?.busy) {
            state.statusMessage = { type: 'info', text: '已有扫描任务正在运行，请等待完成或先点击停止。' };
        } else if (res?.cancelled) {
            state.statusMessage = {
                type: 'info',
                text: `已停止扫描：已完成 ${res.scannedCount} 个角色，跳过 ${res.skippedCount} 个未变动角色。`,
            };
        } else {
            state.statusMessage = {
                type: 'success',
                text: `${force ? '强制全量重扫' : '增量同步'}完成：更新 ${res.scannedCount} 个角色，跳过 ${res.skippedCount} 个未变动角色${
                    res.errorCount > 0 ? `，失败 ${res.errorCount} 个` : ''
                }。`,
            };
        }
    } catch (err) {
        state.statusMessage = {
            type: 'error',
            text: `扫描失败：${err?.message || '未知错误'}`,
        };
    }
    if (state.isOpen && state.activeTab === 'data') {
        renderModalBody();
    }
}

function handleExportJson() {
    try {
        const payload = exportLedgerData();
        const json = JSON.stringify(payload, null, 2);
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const dateStr = toLocalDateKey(Date.now());

        const a = document.createElement('a');
        a.href = url;
        a.download = `st-ledger-backup-${dateStr}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        state.statusMessage = {
            type: 'success',
            text: `已导出备份文件 st-ledger-backup-${dateStr}.json`,
        };
        renderModalBody();
    } catch (err) {
        console.error('[st-ledger] Export failed:', err);
        state.statusMessage = {
            type: 'error',
            text: `导出失败：${err?.message || '未知错误'}`,
        };
        renderModalBody();
    }
}

async function handleImportFile(event) {
    const file = event.target?.files?.[0];
    if (!file) return;

    try {
        const text = await file.text();
        const result = importLedgerData(text);
        state.statusMessage = {
            type: 'success',
            text: `导入合并完成：新增 ${result.addedCharacters} 个角色，防重合并 ${result.mergedCharacters} 个角色，处理 ${result.mergedDays} 个日期桶。`,
        };
        renderModalBody();
    } catch (err) {
        console.error('[st-ledger] Import failed:', err);
        state.statusMessage = {
            type: 'error',
            text: `导入失败：${err?.message || '请检查是否为有效的 st-ledger JSON 文件'}`,
        };
        renderModalBody();
    }
}

function handleClearClick() {
    const now = Date.now();
    if (now < state.confirmClearUntil) {
        resetClearConfirmation();
        clearLedgerData();
        state.statusMessage = {
            type: 'info',
            text: '已清空所有 Ledger 统计数据。',
        };
        renderModalBody();
        return;
    }

    state.confirmClearUntil = now + 6000;
    if (state.confirmTimer) clearTimeout(state.confirmTimer);
    state.confirmTimer = setTimeout(() => {
        state.confirmClearUntil = 0;
        if (state.isOpen && state.activeTab === 'data') {
            renderModalBody();
        }
    }, 6000);

    renderModalBody();
}

function renderScanDiagnosticsHtml(diag) {
    if (!diag) return '';
    const failed = Array.isArray(diag.failedFiles) ? diag.failedFiles : [];
    const details = Array.isArray(diag.fileDetails) ? diag.fileDetails : [];

    const failedHtml =
        failed.length > 0
            ? `<ul class="st-ledger-diag-list">
                   ${failed
                       .map(
                           (f) =>
                               `<li><strong>${escapeHtml(f.charName || f.avatar)}</strong> · ${escapeHtml(f.fileName)}：${escapeHtml(f.error)}</li>`,
                       )
                       .join('')}
               </ul>`
            : '';

    const detailsHtml =
        details.length > 0
            ? `<details class="st-ledger-diag-details">
                   <summary class="st-ledger-diag-details-toggle">查看角色文件明细诊断（${formatNumber(details.length)} 项）</summary>
                   <div class="st-ledger-diag-table-wrap">
                       <table class="st-ledger-diag-table">
                           <thead>
                               <tr>
                                   <th>角色</th>
                                   <th>聊天文件</th>
                                   <th class="st-ledger-col-num">原始行</th>
                                   <th class="st-ledger-col-num">隐藏楼层</th>
                                   <th class="st-ledger-col-num">计入有效</th>
                                   <th>状态</th>
                               </tr>
                           </thead>
                           <tbody>
                               ${details
                                   .map(
                                       (d) => `
                                   <tr>
                                       <td>${escapeHtml(d.charName || d.avatar)}</td>
                                       <td title="${escapeHtml(d.fileName)}">${escapeHtml(d.fileName)}</td>
                                       <td class="st-ledger-col-num">${formatNumber(d.rawCount)}</td>
                                       <td class="st-ledger-col-num">${formatNumber(d.hiddenCount)}</td>
                                       <td class="st-ledger-col-num">${formatNumber(d.effectiveCount)}</td>
                                       <td class="${d.status === 'error' ? 'st-ledger-diag-error-count' : 'st-ledger-muted'}" title="${escapeHtml(d.error || '')}">
                                           ${d.status === 'error' ? '失败' : '正常'}
                                       </td>
                                   </tr>
                               `,
                                   )
                                   .join('')}
                           </tbody>
                       </table>
                   </div>
               </details>`
            : '';

    return `
        <div class="st-ledger-diag-box">
            <div class="st-ledger-diag-summary">
                <span>扫描诊断（${formatDateTime(diag.scannedAt)}）</span>
                <span>成功 <strong>${formatNumber(diag.succeededFiles)}</strong> / ${formatNumber(diag.totalFiles)} 个文件</span>
                ${
                    failed.length > 0
                        ? `<span class="st-ledger-diag-error-count">失败 ${formatNumber(failed.length)} 个</span>`
                        : '<span class="st-ledger-muted">全部读取正常</span>'
                }
            </div>
            ${failedHtml}
            ${detailsHtml}
        </div>
    `;
}

function resetClearConfirmation() {
    state.confirmClearUntil = 0;
    if (state.confirmTimer) {
        clearTimeout(state.confirmTimer);
        state.confirmTimer = null;
    }
}

/* ============================================================================
 * Share Poster Preview Studio Sub-Panel (Modal Overlay)
 * ========================================================================== */

function resolveShareTargetLabel(targetAvatar) {
    if (!targetAvatar || targetAvatar === 'all') return '全角色综合档案';
    const store = getStore();
    const entry = store.characters?.[targetAvatar];
    if (entry?.name) return entry.name;
    const context = getSTContext();
    const found = Array.isArray(context?.characters)
        ? context.characters.find((c) => c?.avatar === targetAvatar)
        : null;
    return found?.name || targetAvatar;
}

function openShareStudio(targetAvatar) {
    const nextTarget = targetAvatar || 'all';
    if (state.shareTarget !== nextTarget) {
        state.sharePreviewDataUrl = '';
        state.sharePreviewBlob = null;
        state.shareFileName = '';
    }
    // Smart default: when UI is in 'auto' (随酒馆) and user hasn't manually picked a poster theme this session, default to 'tavern'
    if (!state.shareThemeTouched && (getSettings().uiTheme || 'auto') === 'auto') {
        state.shareOptions.theme = 'tavern';
    }
    state.shareTarget = nextTarget;
    state.shareError = '';
    state.openPickerId = null;
    state.adjustAvatar = null;
    renderAdjustDialog();
    renderShareStudio();
    triggerShareRender();
}

function closeShareStudio() {
    if (state.shareDebounceTimer) {
        clearTimeout(state.shareDebounceTimer);
        state.shareDebounceTimer = null;
    }
    state.shareTarget = null;
    state.shareRendering = false;
    state.shareError = '';
    renderShareStudio();
}

function scheduleShareRenderDebounced() {
    if (state.shareDebounceTimer) {
        clearTimeout(state.shareDebounceTimer);
    }
    updateSharePreviewStatus(true);
    state.shareDebounceTimer = setTimeout(() => {
        state.shareDebounceTimer = null;
        triggerShareRender();
    }, 250);
}

function updateSharePreviewStatus(isRendering, errorText = '') {
    const statusEl = document.getElementById('st-ledger-share-status');
    if (statusEl) {
        if (errorText) {
            statusEl.textContent = errorText;
            statusEl.className = 'st-ledger-share-status st-ledger-share-status-error';
            statusEl.hidden = false;
        } else if (isRendering) {
            statusEl.textContent = '正在更新预览…';
            statusEl.className = 'st-ledger-share-status';
            statusEl.hidden = false;
        } else {
            statusEl.hidden = true;
        }
    }

    const downloadBtn = document.getElementById('st-ledger-share-download');
    if (downloadBtn) {
        downloadBtn.disabled = !state.sharePreviewDataUrl || Boolean(errorText);
    }
}

async function triggerShareRender() {
    if (!state.shareTarget) return;
    const seq = ++state.shareRenderSeq;
    const target = state.shareTarget;
    state.shareRendering = true;
    state.shareError = '';
    updateSharePreviewStatus(true);

    try {
        const result = await generatePosterPng(target, { ...state.shareOptions });
        if (seq !== state.shareRenderSeq || state.shareTarget !== target) return;

        state.sharePreviewDataUrl = result.dataUrl;
        state.sharePreviewBlob = result.blob;
        state.shareFileName = result.fileName;
        state.shareRendering = false;

        const imgEl = document.getElementById('st-ledger-share-img');
        const placeholderEl = document.getElementById('st-ledger-share-placeholder');
        if (imgEl) {
            imgEl.src = result.dataUrl;
            imgEl.hidden = false;
        }
        if (placeholderEl) {
            placeholderEl.hidden = true;
        }
        updateSharePreviewStatus(false);
    } catch (err) {
        if (seq !== state.shareRenderSeq) return;
        console.error('[st-ledger] Poster generation failed:', err);
        state.shareRendering = false;
        state.shareError = `生成失败：${err?.message || '未知错误'}`;
        updateSharePreviewStatus(false, state.shareError);
    }
}

function downloadSharePoster() {
    if (!state.sharePreviewDataUrl && !state.sharePreviewBlob) return;
    const fileName = state.shareFileName || `ledger-poster-${toLocalDateKey(Date.now()).replace(/-/g, '')}.png`;

    let href = state.sharePreviewDataUrl;
    let revokeLater = false;
    if (state.sharePreviewBlob) {
        href = URL.createObjectURL(state.sharePreviewBlob);
        revokeLater = true;
    }

    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();

    if (revokeLater) {
        setTimeout(() => URL.revokeObjectURL(href), 1500);
    }
}

function renderShareStudio() {
    const slot = document.getElementById('st-ledger-share-slot');
    if (!slot) return;

    if (!state.shareTarget) {
        slot.innerHTML = '';
        return;
    }

    const isGlobal = state.shareTarget === 'all';
    const targetLabel = resolveShareTargetLabel(state.shareTarget);
    const opts = state.shareOptions;

    const liveTavernTheme = getPosterTheme('tavern');
    const shortThemeLabels = {
        tavern: '随酒馆',
        obsidian: '墨夜',
        parchment: '纸本',
        slate: '雾蓝',
    };

    const themeCardsHtml = POSTER_THEME_LIST.map((t) => {
        const active = opts.theme === t.id;
        const resolved = t.id === 'tavern' ? liveTavernTheme : t;
        const swatchesHtml =
            t.id === 'tavern'
                ? `<span class="st-ledger-share-swatch" style="background: ${resolved.bg}"></span>
                   <span class="st-ledger-share-swatch" style="background: ${resolved.accent}"></span>`
                : `<span class="st-ledger-share-swatch" style="background: ${resolved.swatch[0]}"></span>
                   <span class="st-ledger-share-swatch" style="background: ${resolved.swatch[2]}"></span>`;
        const shortLabel = shortThemeLabels[t.id] || t.name;
        return `
            <button
                type="button"
                class="st-ledger-share-theme-card ${active ? 'st-ledger-share-theme-active' : ''}"
                data-share-theme="${escapeHtml(t.id)}"
                title="${escapeHtml(t.name)}"
                aria-pressed="${active ? 'true' : 'false'}"
            >
                <span class="st-ledger-share-theme-swatches">${swatchesHtml}</span>
                <span class="st-ledger-share-theme-name">${escapeHtml(shortLabel)}</span>
            </button>
        `;
    }).join('');

    slot.innerHTML = `
        <div class="st-ledger-share-backdrop" id="st-ledger-share-backdrop">
            <div class="st-ledger-share-dialog" role="dialog" aria-modal="true" aria-label="海报预览工坊">
                <div class="st-ledger-share-header">
                    <div class="st-ledger-share-title-wrap">
                        <h3 class="st-ledger-section-title">海报预览工坊 · ${escapeHtml(targetLabel)}</h3>
                        <p class="st-ledger-section-desc">纯本地 Canvas 2x 高清绘制 · 零云端上传</p>
                    </div>
                    <button type="button" class="st-ledger-close-btn" id="st-ledger-share-close" aria-label="关闭海报工坊">×</button>
                </div>

                <div class="st-ledger-share-layout">
                    <div class="st-ledger-share-stage">
                        <div class="st-ledger-share-preview-scroll">
                            <div
                                class="st-ledger-share-status"
                                id="st-ledger-share-status"
                                ${state.shareRendering || state.shareError ? '' : 'hidden'}
                            >${escapeHtml(state.shareError || '正在更新预览…')}</div>
                            <div
                                class="st-ledger-share-placeholder"
                                id="st-ledger-share-placeholder"
                                ${state.sharePreviewDataUrl ? 'hidden' : ''}
                            >正在绘制高清海报…</div>
                            <img
                                id="st-ledger-share-img"
                                class="st-ledger-share-preview-img"
                                alt="聊天数据分享海报预览"
                                ${state.sharePreviewDataUrl ? `src="${state.sharePreviewDataUrl}"` : 'hidden'}
                            />
                        </div>
                        <div class="st-ledger-share-mobile-hint">
                            手机端可直接长按上方海报保存至相册
                        </div>
                    </div>

                    <aside class="st-ledger-share-controls">
                        <div class="st-ledger-share-group">
                            <div class="st-ledger-share-group-label">主题风格</div>
                            <div class="st-ledger-share-themes">${themeCardsHtml}</div>
                        </div>

                        <div class="st-ledger-share-group">
                            <div class="st-ledger-share-group-label">隐私与展示内容</div>

                            <label class="st-ledger-share-toggle ${isGlobal ? 'st-ledger-share-toggle-disabled' : ''}">
                                <input
                                    type="checkbox"
                                    class="st-ledger-checkbox"
                                    data-share-opt="showAvatar"
                                    ${opts.showAvatar && !isGlobal ? 'checked' : ''}
                                    ${isGlobal ? 'disabled' : ''}
                                />
                                <span>显示角色头像${isGlobal ? '（综合档案使用印章）' : ''}</span>
                            </label>

                            <label class="st-ledger-share-toggle">
                                <input
                                    type="checkbox"
                                    class="st-ledger-checkbox"
                                    data-share-opt="showBranches"
                                    ${opts.showBranches ? 'checked' : ''}
                                />
                                <span>展示分支世界线概览</span>
                            </label>

                            <label class="st-ledger-share-toggle st-ledger-share-toggle-sub ${!opts.showBranches ? 'st-ledger-share-toggle-disabled' : ''}" id="st-ledger-share-branch-names-row">
                                <input
                                    type="checkbox"
                                    class="st-ledger-checkbox"
                                    id="st-ledger-share-branch-names"
                                    data-share-opt="includeBranchNames"
                                    ${opts.includeBranchNames && opts.showBranches ? 'checked' : ''}
                                    ${!opts.showBranches ? 'disabled' : ''}
                                />
                                <span>附带分支文件名（默认隐藏防泄隐私）</span>
                            </label>

                            <label class="st-ledger-share-toggle">
                                <input
                                    type="checkbox"
                                    class="st-ledger-checkbox"
                                    data-share-opt="showPersonaTags"
                                    ${opts.showPersonaTags ? 'checked' : ''}
                                />
                                <span>显示自动画像标签</span>
                            </label>

                            <label class="st-ledger-share-toggle">
                                <input
                                    type="checkbox"
                                    class="st-ledger-checkbox"
                                    data-share-opt="showCharts"
                                    ${opts.showCharts ? 'checked' : ''}
                                />
                                <span>包含热力图与 24 小时作息图</span>
                            </label>
                        </div>

                        <div class="st-ledger-share-group">
                            <label class="st-ledger-share-group-label" for="st-ledger-share-epigraph">自定义卷首语 / 寄语（可选）</label>
                            <input
                                type="text"
                                id="st-ledger-share-epigraph"
                                class="st-ledger-input st-ledger-share-epigraph-input"
                                maxlength="160"
                                placeholder="不填则自动收起，不占留白…"
                                value="${escapeHtml(opts.epigraph || '')}"
                            />
                        </div>

                        <div class="st-ledger-share-actions">
                            <button
                                type="button"
                                class="st-ledger-btn st-ledger-btn-primary st-ledger-share-download-btn"
                                id="st-ledger-share-download"
                                ${!state.sharePreviewDataUrl ? 'disabled' : ''}
                            >保存 PNG 海报</button>
                            <button type="button" class="st-ledger-btn" id="st-ledger-share-back">返回</button>
                        </div>
                    </aside>
                </div>
            </div>
        </div>
    `;

    slot.querySelector('#st-ledger-share-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'st-ledger-share-backdrop') {
            closeShareStudio();
        }
    });
    slot.querySelector('#st-ledger-share-close')?.addEventListener('click', closeShareStudio);
    slot.querySelector('#st-ledger-share-back')?.addEventListener('click', closeShareStudio);
    slot.querySelector('#st-ledger-share-download')?.addEventListener('click', downloadSharePoster);

    slot.querySelectorAll('[data-share-theme]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const themeId = btn.getAttribute('data-share-theme');
            if (!themeId || state.shareOptions.theme === themeId) return;
            state.shareThemeTouched = true;
            state.shareOptions.theme = themeId;
            slot.querySelectorAll('[data-share-theme]').forEach((b) => {
                const isAct = b.getAttribute('data-share-theme') === themeId;
                b.classList.toggle('st-ledger-share-theme-active', isAct);
                b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            });
            triggerShareRender();
        });
    });

    slot.querySelectorAll('[data-share-opt]').forEach((input) => {
        input.addEventListener('change', () => {
            const key = input.getAttribute('data-share-opt');
            if (!key) return;
            state.shareOptions[key] = Boolean(input.checked);

            if (key === 'showBranches') {
                const subInput = slot.querySelector('#st-ledger-share-branch-names');
                const subRow = slot.querySelector('#st-ledger-share-branch-names-row');
                if (!state.shareOptions.showBranches) {
                    state.shareOptions.includeBranchNames = false;
                    if (subInput) {
                        subInput.checked = false;
                        subInput.disabled = true;
                    }
                    subRow?.classList.add('st-ledger-share-toggle-disabled');
                } else {
                    if (subInput) subInput.disabled = false;
                    subRow?.classList.remove('st-ledger-share-toggle-disabled');
                }
            }

            triggerShareRender();
        });
    });

    slot.querySelector('#st-ledger-share-epigraph')?.addEventListener('input', (e) => {
        state.shareOptions.epigraph = e.target.value;
        scheduleShareRenderDebounced();
    });
}

