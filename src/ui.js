/**
 * UI module for st-ledger.
 * Renders the Extensions Drawer entry and the centered 4-tab statistics modal.
 * Zero external dependencies; all CSS classes use the .st-ledger- prefix.
 */

import {
    clearLedgerData,
    exportLedgerData,
    getCharacterSummaries,
    getGlobalSummary,
    getStore,
    importLedgerData,
    onStoreChange,
} from './storage.js';
import { escapeHtml, formatDateTime, formatNumber, toLocalDateKey } from './utils.js';

const DRAWER_ID = 'st-ledger-drawer-root';
const MODAL_ID = 'st-ledger-modal-backdrop';

const state = {
    isOpen: false,
    activeTab: 'overview', // 'overview' | 'time' | 'branches' | 'data'
    searchQuery: '',
    sortBy: 'totalGenerations', // 'totalGenerations' | 'userTurns' | 'lastActiveAt' | 'rerollRate'
    statusMessage: null, // { type: 'info' | 'success' | 'error', text: string }
    confirmClearUntil: 0,
    confirmTimer: null,
};

let uiListenersBound = false;
let drawerMounted = false;

/**
 * Mount the Extensions Drawer entry and bind global modal events.
 * Safe to call multiple times (e.g. on DOMContentLoaded and APP_READY).
 */
export function initUI() {
    if (!drawerMounted) {
        drawerMounted = mountDrawerEntry();
    }

    if (!uiListenersBound) {
        onStoreChange(() => {
            updateDrawerSummary();
            if (state.isOpen) {
                renderModalBody();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.isOpen) {
                closeModal();
            }
        });

        uiListenersBound = true;
    }
}

/**
 * Mount the entry block inside SillyTavern's Extensions Drawer.
 * @returns {boolean} true if mounted (or already present)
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
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Ledger · 对话统计</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content st-ledger-drawer-body">
                <div class="st-ledger-drawer-meta" id="st-ledger-drawer-meta"></div>
                <button type="button" class="menu_button st-ledger-btn st-ledger-btn-primary" id="st-ledger-open-btn">
                    <i class="fa-solid fa-chart-simple"></i>
                    <span>打开统计面板</span>
                </button>
            </div>
        </div>
    `;

    container.appendChild(wrapper);

    const openBtn = wrapper.querySelector('#st-ledger-open-btn');
    if (openBtn) {
        openBtn.addEventListener('click', () => openModal());
    }

    updateDrawerSummary();
    return true;
}

/**
 * Refresh the compact summary line inside the Extensions Drawer.
 */
function updateDrawerSummary() {
    const metaEl = document.getElementById('st-ledger-drawer-meta');
    if (!metaEl) return;

    const summary = getGlobalSummary();
    metaEl.innerHTML = `
        <span>角色 <strong>${formatNumber(summary.characterCount)}</strong></span>
        <span class="st-ledger-dot">·</span>
        <span>真实生成 <strong>${formatNumber(summary.totalGenerations)}</strong></span>
        <span class="st-ledger-dot">·</span>
        <span>用户轮次 <strong>${formatNumber(summary.userTurns)}</strong></span>
    `;
}

/**
 * Open the centered statistics modal.
 * @param {string} [tab]
 */
export function openModal(tab) {
    if (tab) state.activeTab = tab;
    state.isOpen = true;
    state.statusMessage = null;
    resetClearConfirmation();

    ensureModalShell();
    const backdrop = document.getElementById(MODAL_ID);
    if (backdrop) {
        backdrop.classList.add('st-ledger-open');
        renderModalTabs();
        renderModalBody();
    }
}

/**
 * Close the statistics modal.
 */
export function closeModal() {
    state.isOpen = false;
    resetClearConfirmation();
    const backdrop = document.getElementById(MODAL_ID);
    if (backdrop) {
        backdrop.classList.remove('st-ledger-open');
    }
}

/**
 * Create the modal DOM skeleton once and attach it to document.body.
 */
function ensureModalShell() {
    if (document.getElementById(MODAL_ID)) return;

    const backdrop = document.createElement('div');
    backdrop.id = MODAL_ID;
    backdrop.className = 'st-ledger-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Ledger 对话统计面板');

    backdrop.innerHTML = `
        <div class="st-ledger-modal">
            <header class="st-ledger-header">
                <div class="st-ledger-title-group">
                    <h2 class="st-ledger-title">Ledger</h2>
                    <span class="st-ledger-subtitle">对话轮次 · 分支拓扑 · 时间分布</span>
                </div>
                <div class="st-ledger-header-actions">
                    <span class="st-ledger-live-pill" title="正在监听实时生成与发言事件">
                        <span class="st-ledger-live-dot"></span>
                        实时计数中
                    </span>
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
        </div>
    `;

    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
            closeModal();
        }
    });

    backdrop.querySelector('#st-ledger-close-btn')?.addEventListener('click', () => closeModal());

    backdrop.querySelector('#st-ledger-tabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.st-ledger-tab');
        if (!btn) return;
        const tab = btn.getAttribute('data-tab');
        if (tab && tab !== state.activeTab) {
            state.activeTab = tab;
            state.statusMessage = null;
            resetClearConfirmation();
            renderModalTabs();
            renderModalBody();
        }
    });

    document.body.appendChild(backdrop);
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
 * Tab 1: Character Overview (角色总览)
 */
function renderOverviewTab(container) {
    const globalSummary = getGlobalSummary();
    let rows = getCharacterSummaries();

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
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">用户发言轮次</div>
                <div class="st-ledger-kpi-value">${formatNumber(globalSummary.userTurns)}</div>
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
                <label class="st-ledger-select-label" for="st-ledger-sort">排序</label>
                <select id="st-ledger-sort" class="st-ledger-select">
                    <option value="totalGenerations" ${state.sortBy === 'totalGenerations' ? 'selected' : ''}>累计真实生成</option>
                    <option value="userTurns" ${state.sortBy === 'userTurns' ? 'selected' : ''}>用户轮次</option>
                    <option value="lastActiveAt" ${state.sortBy === 'lastActiveAt' ? 'selected' : ''}>最近活跃</option>
                    <option value="rerollRate" ${state.sortBy === 'rerollRate' ? 'selected' : ''}>平均重 Roll 率</option>
                </select>
            </div>
        </section>

        ${
            rows.length === 0
                ? `<div class="st-ledger-empty">
                        <div class="st-ledger-empty-title">${
                            query ? '没有匹配的角色记录' : '尚未记录到实时对话数据'
                        }</div>
                        <div class="st-ledger-empty-desc">${
                            query
                                ? '请尝试更换筛选关键词。'
                                : '发送消息或触发 AI 回复（正常生成 / Swipe 新卡 / 刷新重写 / 续写）后，数据将自动记录并在此实时更新。'
                        }</div>
                   </div>`
                : `<div class="st-ledger-table-wrap">
                        <table class="st-ledger-table">
                            <thead>
                                <tr>
                                    <th class="st-ledger-col-char">角色</th>
                                    <th class="st-ledger-col-num">真实生成</th>
                                    <th class="st-ledger-col-num">用户轮次</th>
                                    <th class="st-ledger-col-num">正常</th>
                                    <th class="st-ledger-col-num">Swipe</th>
                                    <th class="st-ledger-col-num">刷新</th>
                                    <th class="st-ledger-col-num">续写</th>
                                    <th class="st-ledger-col-num" title="去重后有效楼层（Phase 2 历史扫描填充）">有效楼层</th>
                                    <th class="st-ledger-col-num" title="(Swipe + 刷新) / 正常生成">重 Roll 率</th>
                                    <th class="st-ledger-col-time">最近活跃</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${rows.map(renderCharacterRow).join('')}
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

    const sortSelect = container.querySelector('#st-ledger-sort');
    if (sortSelect) {
        sortSelect.addEventListener('change', (e) => {
            state.sortBy = e.target.value;
            renderOverviewTab(container);
        });
    }
}

function sortCharacterRows(rows, sortBy) {
    const copy = rows.slice();
    copy.sort((a, b) => {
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

function renderCharacterRow(row) {
    const effectiveDisplay = row.effectiveFloors !== null ? formatNumber(row.effectiveFloors) : '—';
    const rerollDisplay = row.rerollRate !== null ? `${row.rerollRate.toFixed(2)}x` : '—';

    return `
        <tr>
            <td class="st-ledger-col-char">
                <div class="st-ledger-char-name">${escapeHtml(row.name)}</div>
                <div class="st-ledger-char-avatar" title="${escapeHtml(row.avatar)}">${escapeHtml(row.avatar)}</div>
            </td>
            <td class="st-ledger-col-num st-ledger-strong">${formatNumber(row.totalGenerations)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.userTurns)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.normal)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.swipe)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.regenerate)}</td>
            <td class="st-ledger-col-num">${formatNumber(row.continue)}</td>
            <td class="st-ledger-col-num st-ledger-muted">${effectiveDisplay}</td>
            <td class="st-ledger-col-num">${rerollDisplay}</td>
            <td class="st-ledger-col-time st-ledger-muted">${formatDateTime(row.lastActiveAt)}</td>
        </tr>
    `;
}

/**
 * Tab 2: Time & Records (Phase 1 live bucket summary + Phase 2 preview)
 */
function renderTimeTab(container) {
    const store = getStore();
    const todayKey = toLocalDateKey(Date.now());
    let todayGens = 0;
    let todayUser = 0;
    const allDayKeys = new Set();

    for (const entry of Object.values(store.characters)) {
        for (const [dateKey, bucket] of Object.entries(entry.daily)) {
            allDayKeys.add(dateKey);
            if (dateKey === todayKey) {
                todayGens += bucket.normal + bucket.swipe + bucket.regenerate + bucket.continue;
                todayUser += bucket.userTurns;
            }
        }
    }

    container.innerHTML = `
        <section class="st-ledger-kpi-grid">
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">今日日期桶</div>
                <div class="st-ledger-kpi-value st-ledger-kpi-sm">${todayKey}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">今日真实生成</div>
                <div class="st-ledger-kpi-value">${formatNumber(todayGens)}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">今日用户发言</div>
                <div class="st-ledger-kpi-value">${formatNumber(todayUser)}</div>
            </div>
            <div class="st-ledger-kpi-card">
                <div class="st-ledger-kpi-label">已记录活跃天数</div>
                <div class="st-ledger-kpi-value">${formatNumber(allDayKeys.size)}</div>
            </div>
        </section>

        <section class="st-ledger-placeholder-card">
            <div class="st-ledger-badge">Phase 2</div>
            <h3 class="st-ledger-section-title">活跃热力图、24 小时时段分布与连续纪录</h3>
            <p class="st-ledger-section-desc">
                Phase 1 已按日期与小时自动沉淀每日时间桶与 30 分钟连续会话区间。Phase 2 将在此呈现：
            </p>
            <ul class="st-ledger-feature-list">
                <li>单日最高聊天纪录、历史最长连续天数与当前连续天数（Streak）</li>
                <li>单次连续沉浸会话（Session，≤ 30 分钟间隔）最长时长与最高轮次</li>
                <li>纯原生绘制的近半年活跃热力图与 24 小时（00:00–23:00）柱状图，支持全部/单角色切换</li>
            </ul>
        </section>
    `;
}

/**
 * Tab 3: Branch Tree (Phase 2 preview)
 */
function renderBranchesTab(container) {
    container.innerHTML = `
        <section class="st-ledger-placeholder-card">
            <div class="st-ledger-badge">Phase 2</div>
            <h3 class="st-ledger-section-title">分支世界线拓扑图谱（Branch Tree）</h3>
            <p class="st-ledger-section-desc">
                Phase 2 将接入历史聊天扫描器与 FNV-1a 消息指纹前缀树（Trie）算法：
            </p>
            <ul class="st-ledger-feature-list">
                <li>选择角色后一键扫描全部历史聊天文件，自动合并共享父楼层并去重防重算</li>
                <li>压缩无分叉的线性楼层段（如 <code>F1 - F42</code>），清晰呈现每个真实分叉节点</li>
                <li>标注各分支名称、分叉楼层号、分支净深度与最后活跃时间</li>
            </ul>
        </section>
    `;
}

/**
 * Tab 4: Data & Scan (JSON Export / Deduplicated Merge Import / Clear / Phase 2 Scan)
 */
function renderDataTab(container) {
    const store = getStore();
    const charCount = Object.keys(store.characters).length;
    const isConfirmingClear = Date.now() < state.confirmClearUntil;

    const statusBanner = state.statusMessage
        ? `<div class="st-ledger-banner st-ledger-banner-${escapeHtml(state.statusMessage.type)}">
                ${escapeHtml(state.statusMessage.text)}
           </div>`
        : '';

    container.innerHTML = `
        ${statusBanner}

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">历史记录扫描</h3>
                    <p class="st-ledger-section-desc">扫描角色历史聊天文件，计算去重有效楼层并构建分支世界线。</p>
                </div>
                <span class="st-ledger-badge">Phase 2</span>
            </div>
            <div class="st-ledger-actions-row">
                <button type="button" class="st-ledger-btn" disabled title="将在 Phase 2 启用">扫描当前角色</button>
                <button type="button" class="st-ledger-btn" disabled title="将在 Phase 2 启用">扫描全部角色</button>
            </div>
        </section>

        <section class="st-ledger-panel">
            <div class="st-ledger-panel-header">
                <div>
                    <h3 class="st-ledger-section-title">JSON 备份与防重合并</h3>
                    <p class="st-ledger-section-desc">
                        导出轻量化聚合统计 JSON；导入时按角色头像主键与日期桶执行防重合并（重复导入同一份备份不会叠加翻倍）。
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

function resetClearConfirmation() {
    state.confirmClearUntil = 0;
    if (state.confirmTimer) {
        clearTimeout(state.confirmTimer);
        state.confirmTimer = null;
    }
}
