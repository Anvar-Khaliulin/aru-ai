/*
---ARU-LAB.SPACE---ALMATY---2026---
Chat operations controller managing message routing, news discussions, and LLM communication flow.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState as state } from './aruState.js';
import { UI } from './ui.js';
import { DB } from './db.js';
import { Search } from './search.js';
import { Heuristics } from './heuristics.js';
import { Triggers } from './triggers.js';
import { CanvasManager } from './canvas.js';
import { PluginManager } from './pluginManager.js';
import { Chapters } from './chapters.js';
import { Safety } from './safety.js';
import { TokenUtils } from './tokenUtils.js';

export const ChatController = {
    app: null,
    init(appInstance) {
        ChatController.app = appInstance;
        window.addEventListener('resize', () => ChatController.updateTabNavigation());
        ChatController.initCanvasResizer();
    },

    // Desktop-only split handle: drag left/right to resize the canvas pane.
    initCanvasResizer() {
        const divider = document.getElementById('canvas-resizer');
        const panel = document.getElementById('canvas-panel');
        const screen = document.getElementById('screen-chat');
        if (!divider || !panel || !screen || divider.dataset.bound === '1') return;
        divider.dataset.bound = '1';

        const STORAGE_KEY = 'aru_canvas_width';
        const MIN_WIDTH = 280;
        const MIN_CHAT_WIDTH = 320;
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
        const maxWidth = () => {
            const sidebar = document.getElementById('sidebar');
            const sidebarW = sidebar && getComputedStyle(sidebar).display !== 'none'
                ? sidebar.getBoundingClientRect().width
                : 0;
            const gap = parseFloat(getComputedStyle(screen).columnGap) || 0;
            const limit = screen.getBoundingClientRect().width - sidebarW - MIN_CHAT_WIDTH - gap * 2;
            return Math.max(MIN_WIDTH, Math.round(Math.min(screen.getBoundingClientRect().width * 0.7, limit)));
        };

        let desired = Number(localStorage.getItem(STORAGE_KEY)) || 0;

        const apply = (width, persist = false) => {
            const hidden = screen.getBoundingClientRect().width === 0;
            const next = Math.round(hidden ? Math.max(MIN_WIDTH, width) : clamp(width, MIN_WIDTH, maxWidth()));
            desired = next;
            panel.style.setProperty('--aru-canvas-width', `${next}px`);
            if (persist) localStorage.setItem(STORAGE_KEY, String(next));
        };

        // Screen-chat starts hidden on the auth screen; re-apply once it has a width.
        const syncLayout = () => {
            if (window.innerWidth < 768 || !desired) return;
            if (screen.getBoundingClientRect().width === 0) return;
            apply(desired);
        };
        if (desired > 0) apply(desired);
        if (typeof ResizeObserver === 'function') new ResizeObserver(syncLayout).observe(screen);

        let startX = 0;
        let startWidth = 0;
        let dragging = false;

        divider.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            startX = event.clientX;
            startWidth = panel.getBoundingClientRect().width;
            dragging = true;
            divider.setPointerCapture(event.pointerId);
            document.body.classList.add('aru-resizing-canvas');
        });

        divider.addEventListener('pointermove', (event) => {
            if (!dragging || !divider.hasPointerCapture(event.pointerId)) return;
            apply(startWidth + (startX - event.clientX));
        });

        const finish = () => {
            if (!dragging) return;
            dragging = false;
            document.body.classList.remove('aru-resizing-canvas');
            const current = parseFloat(panel.style.getPropertyValue('--aru-canvas-width'));
            if (current) localStorage.setItem(STORAGE_KEY, String(Math.round(current)));
        };

        divider.addEventListener('lostpointercapture', finish);
        divider.addEventListener('pointerup', (event) => {
            if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
        });

        divider.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            const current = panel.getBoundingClientRect().width;
            apply(current + (event.key === 'ArrowLeft' ? 24 : -24), true);
        });

        window.addEventListener('resize', syncLayout);
    },

    syncCanvasChrome: (open) => {
        const panel = document.getElementById('canvas-panel');
        if (panel) {
            panel.classList.toggle('hidden', !open);
            if (!open && panel.classList.contains('canvas-fullscreen')) {
                panel.classList.remove('canvas-fullscreen');
                document.getElementById('aru-desktop')?.classList.remove('wd-has-fullscreen-canvas');
                const icon = document.getElementById('canvas-maximize-icon');
                if (icon) {
                    icon.setAttribute('data-lucide', 'maximize-2');
                    if (window.lucide) window.lucide.createIcons();
                }
            }
        }
        const divider = document.getElementById('canvas-resizer');
        if (divider) divider.classList.toggle('hidden', !open);
    },

    loadChatsList: async () => {
        const foldersList = document.getElementById('folders-list');
        const list = document.getElementById('chat-list');
        if (!list) return;

        const folders = DB.getFolders();
        const chats = DB.getChats();

        const folderChats = {};
        const looseChats = [];
        chats.forEach(chat => {
            const inFolder = chat.folder_id !== null && chat.folder_id !== undefined && folders.some(f => f.id == chat.folder_id);
            if (inFolder) {
                (folderChats[chat.folder_id] = folderChats[chat.folder_id] || []).push(chat);
            } else {
                looseChats.push(chat);
            }
        });

        const favFirst = arr => arr.slice().sort((a, b) => (b.is_favorite ? 1 : 0) - (a.is_favorite ? 1 : 0));

        if (foldersList) {
            foldersList.innerHTML = folders.map(folder =>
                ChatController.folderBlockHTML(folder, favFirst(folderChats[folder.id] || []))
            ).join('');
        }

        list.innerHTML = favFirst(looseChats).map(chat => ChatController.chatItemHTML(chat)).join('');

        lucide.createIcons();
        ChatController.app.initChatSorting();
        ChatController.renderTabs();
        ChatController._applyChatSearchFilter();
    },

    chatItemHTML: (chat) => {
        const t = state.translations || {};
        const isFav = !!chat.is_favorite;
        const title = UI.escapeHTML(chat.title) || (t.sidebar_new_chat || 'Новый чат');
        const favTitle = isFav ? (t.chat_favorite_remove || 'Убрать из избранного') : (t.chat_favorite_add || 'В избранное');
        return `
            <div data-id="${chat.id}" data-fav="${isFav ? 1 : 0}" onclick="app.loadChat(${chat.id})" class="chat-item p-3 mb-1 rounded-xl cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-800 transition flex items-center justify-between group ${state.currentChatId == chat.id ? 'bg-aru-50 dark:bg-aru-900/30 border border-aru-100 dark:border-aru-800' : ''}">
                <div class="flex items-center gap-3 overflow-hidden">
                    <i data-lucide="${isFav ? 'star' : 'message-circle'}" class="w-4 h-4 shrink-0 ${isFav ? 'text-amber-400 fill-current' : 'text-gray-400'}"></i>
                    <span class="text-sm truncate select-none">${title}</span>
                </div>
                <div class="chat-actions flex items-center gap-1 transition-opacity ${isFav ? '' : 'opacity-0 group-hover:opacity-100'}">
                    <button onclick="event.stopPropagation(); app.toggleChatFavorite(${chat.id})" class="p-1 ${isFav ? 'text-amber-400' : 'text-gray-400'} hover:text-amber-400 transition" title="${favTitle}">
                        <i data-lucide="star" class="w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}"></i>
                    </button>
                    <button onclick="event.stopPropagation(); app.renameChat(${chat.id})" class="p-1 text-gray-400 hover:text-aru-500 transition" title="${t.btn_rename || 'Rename'}">
                        <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
                    </button>
                    <button onclick="event.stopPropagation(); app.deleteChat(${chat.id})" class="p-1 text-gray-400 hover:text-red-500 transition" title="${t.btn_delete || 'Delete'}">
                        <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                    </button>
                </div>
            </div>`;
    },

    folderBlockHTML: (folder, chats) => {
        const t = state.translations || {};
        const collapsed = ChatController.isFolderCollapsed(folder.id);
        const title = UI.escapeHTML(folder.title) || (t.default_folder_name || 'Папка');
        return `
            <div class="folder-block" data-id="${folder.id}">
                <div class="folder-header p-3 mb-1 rounded-xl cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-800 transition flex items-center justify-between group" onclick="app.toggleFolder(${folder.id})">
                    <div class="flex items-center gap-2.5 overflow-hidden">
                        <i data-lucide="${collapsed ? 'chevron-right' : 'chevron-down'}" class="w-3.5 h-3.5 shrink-0 text-gray-400"></i>
                        <i data-lucide="${collapsed ? 'folder' : 'folder-open'}" class="w-4 h-4 shrink-0 text-amber-500"></i>
                        <span class="folder-title text-sm font-medium truncate select-none">${title}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-400 shrink-0">${chats.length}</span>
                    </div>
                    <div class="chat-actions flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button onclick="event.stopPropagation(); app.renameFolder(${folder.id})" class="p-1 text-gray-400 hover:text-aru-500 transition" title="${t.prompt_rename_folder || 'Переименовать'}">
                            <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
                        </button>
                        <button onclick="event.stopPropagation(); app.deleteFolder(${folder.id})" class="p-1 text-gray-400 hover:text-red-500 transition" title="${t.btn_delete || 'Delete'}">
                            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                        </button>
                    </div>
                </div>
                <div class="folder-children space-y-1 pl-2 mb-2 ${collapsed ? 'hidden' : ''}" data-folder-id="${folder.id}">
                    ${chats.length ? chats.map(c => ChatController.chatItemHTML(c)).join('') : `<div class="folder-empty text-xs text-gray-400 px-3 py-2 select-none">${t.folder_empty_hint || 'Перетащите чаты сюда'}</div>`}
                </div>
                ${collapsed ? `<div class="folder-dropzone" data-folder-id="${folder.id}">${t.folder_empty_hint || 'Перетащите чаты сюда'}</div>` : ''}
            </div>`;
    },

    isFolderCollapsed: (folderId) => {
        try {
            const map = JSON.parse(localStorage.getItem('aru_folder_collapsed') || '{}');
            return !!map[folderId];
        } catch (e) {
            return false;
        }
    },

    toggleFolder: (folderId) => {
        try {
            const map = JSON.parse(localStorage.getItem('aru_folder_collapsed') || '{}');
            if (map[folderId]) delete map[folderId];
            else map[folderId] = true;
            localStorage.setItem('aru_folder_collapsed', JSON.stringify(map));
        } catch (e) { }
        ChatController.loadChatsList();
    },

    renderTabs: () => {
        window.dispatchEvent(new CustomEvent('aru-tabs-changed'));
        const bar = document.getElementById('tabs-bar');
        const navigation = document.getElementById('tabs-navigation');
        if (!bar) return;

        if (state.tabs.length === 0) {
            bar.innerHTML = '';
            if (navigation) navigation.classList.add('hidden');
            return;
        }
        if (navigation) navigation.classList.remove('hidden');

        const dashOpen = !!window.Dashboard?.isOpen?.();
        bar.innerHTML = state.tabs.map((tab, index) => {
            const isPrivate = tab.isPrivate;
            const activeClass = (!dashOpen && state.activeTabIndex === index) ? 'active bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-800 pb-2.5' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 pb-2';

            let tabClass = '';
            if (tab.type === 'plugin') {
                tabClass = 'text-purple-600 dark:text-purple-400 border-purple-200/50 dark:border-purple-800/50 bg-purple-50/10';
            } else if (isPrivate) {
                tabClass = 'text-blue-600 dark:text-blue-400 border-blue-200/50 dark:border-blue-800/50 bg-blue-50/10';
            }

            return `
            <div onclick="app.switchTab(${index})" class="tab-item shrink-0 px-4 py-2 text-xs font-medium rounded-t-xl border-x border-t border-transparent cursor-pointer flex items-center gap-2 group ${activeClass} ${tabClass}">
                ${tab.type === 'plugin' ? '<i data-lucide="app-window" class="w-3 h-3"></i>' : (isPrivate ? '<i data-lucide="shield-check" class="w-3 h-3"></i>' : '')}
                ${tab.isSending ? '<i data-lucide="loader-2" class="w-3 h-3 animate-spin text-aru-500"></i>' : ''}
                <span class="truncate max-w-[120px]">${UI.escapeHTML(tab.title)}</span>
                <button onclick="app.closeTab(${index}, event)" class="p-0.5 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 opacity-0 group-hover:opacity-100 transition-opacity">
                    <i data-lucide="x" class="w-3 h-3"></i>
                </button>
            </div>
        `}).join('');

        lucide.createIcons();
        ChatController.updateTabBadge();
        bar.onscroll = () => ChatController.updateTabNavigation();
        requestAnimationFrame(() => {
            const activeTab = bar.querySelector('.tab-item.active');
            activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            ChatController.updateTabNavigation();
        });
    },

    scrollTabs: (direction) => {
        const bar = document.getElementById('tabs-bar');
        if (!bar) return;

        const distance = Math.max(Math.round(bar.clientWidth * 0.7), 180);
        bar.scrollBy({ left: direction * distance, behavior: 'smooth' });
        window.setTimeout(() => ChatController.updateTabNavigation(), 250);
    },

    updateTabNavigation: () => {
        const bar = document.getElementById('tabs-bar');
        const navigation = document.getElementById('tabs-navigation');
        const left = document.getElementById('tabs-scroll-left');
        const right = document.getElementById('tabs-scroll-right');
        if (!bar || !navigation || !left || !right) return;

        const hasOverflow = bar.scrollWidth > bar.clientWidth + 2;
        navigation.classList.toggle('has-overflow', hasOverflow);
        left.disabled = !hasOverflow || bar.scrollLeft <= 1;
        right.disabled = !hasOverflow || bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 1;
    },

    updateTabBadge: () => {
        const badge = document.getElementById('mobile-tabs-count');
        if (!badge) return;
        const count = state.tabs.length;
        badge.textContent = count;
        badge.classList.toggle('hidden', count === 0);
    },

    toggleCanvas: (force) => {
        const panel = document.getElementById('canvas-panel');
        if (!panel) return;

        const open = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
        ChatController.syncCanvasChrome(open);

        const activeTab = state.tabs[state.activeTabIndex];
        if (activeTab) {
            activeTab.isCanvasOpen = open;
            if (open && activeTab.artifact) {
                activeTab.canvasSessionActive = true;
                if (activeTab.includeCanvasInPrompt === undefined) {
                    activeTab.includeCanvasInPrompt = true;
                }
            }
        }
        ChatController.syncComposerContextBar();
    },

    toggleCanvasPromptContext: () => {
        const activeTab = state.tabs[state.activeTabIndex];
        if (!activeTab || !activeTab.artifact) return;
        activeTab.canvasSessionActive = true;
        activeTab.includeCanvasInPrompt = activeTab.includeCanvasInPrompt === false;
        ChatController.syncComposerContextBar();

        const t = state.translations || {};
        const inPrompt = activeTab.includeCanvasInPrompt !== false;
        const hintText = inPrompt
            ? (t.canvas_ctx_hint_on || 'Содержимое холста в контексте чата')
            : (t.canvas_ctx_hint_off || 'Холст работает, содержимое не в контексте чата');
        UI.showToast(hintText, inPrompt ? 'palette' : 'eye-off');
    },

    _tokenPopoverOpen: false,
    _tokenOutsideBound: false,

    closeTokenPopover: () => {
        ChatController._tokenPopoverOpen = false;
        const pop = document.getElementById('token-usage-popover');
        if (pop) pop.classList.add('hidden');
        const btn = document.getElementById('composer-tokens-btn');
        if (btn) btn.setAttribute('aria-expanded', 'false');
    },

    toggleTokenPopover: (event) => {
        if (event) event.stopPropagation();
        const nextOpen = !ChatController._tokenPopoverOpen;
        if (nextOpen) {
            Chapters.close?.(true);
        }
        ChatController._tokenPopoverOpen = nextOpen;
        ChatController.syncComposerContextBar();

        if (nextOpen && !ChatController._tokenOutsideBound) {
            ChatController._tokenOutsideBound = true;
            document.addEventListener('click', (e) => {
                if (!ChatController._tokenPopoverOpen) return;
                const slot = document.getElementById('composer-tokens-slot');
                if (slot && slot.contains(e.target)) return;
                ChatController.closeTokenPopover();
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && ChatController._tokenPopoverOpen) {
                    ChatController.closeTokenPopover();
                }
            });
        }
    },

    _computeLiveTokenBreakdown: (tab) => {
        const TU = window.TokenUtils;
        const s = state.userSettings || {};
        const limits = TU ? TU.resolveEffectiveLimits(s) : { llmType: s.llm_type || 'gemini', tokenLimit: parseInt(s.token_limit, 10) || 32768, maxOutputTokens: 8192, sharedWindow: false };
        const configuredModelRaw = limits.llmType === 'gemini'
            ? (s.gemini_model || 'gemini-2.5-flash')
            : (limits.llmType === 'openrouter' ? (s.openrouter_model || 'OpenRouter') : (s.custom_model || 'Local API'));
        const configuredQueue = (() => {
            try {
                const q = ChatController.app?.llm?.getModelQueue?.();
                if (Array.isArray(q) && q.length > 0 && ChatController.app.llm.llmType === limits.llmType) {
                    return q;
                }
            } catch (_) {}
            return configuredModelRaw ? [configuredModelRaw] : [];
        })();
        const lastReq = state.tokenTelemetry?.lastRequest || null;
        let activeModelRaw = configuredModelRaw;
        if (tab && tab.lastAnsweredModel && tab.lastAnsweredProvider === limits.llmType && configuredQueue.includes(tab.lastAnsweredModel)) {
            activeModelRaw = tab.lastAnsweredModel;
        } else if (lastReq && lastReq.model && lastReq.provider === limits.llmType && configuredQueue.includes(lastReq.model)) {
            activeModelRaw = lastReq.model;
        }
        const modelRaw = activeModelRaw;
        const modelShort = String(modelRaw).split('/').pop() || modelRaw;
        const configuredModelShort = String(configuredModelRaw).split('/').pop() || configuredModelRaw;
        const isFallbackActive = Boolean(activeModelRaw && configuredModelRaw && activeModelRaw !== configuredModelRaw);
        const modelKey = modelRaw ? `${limits.llmType}:${modelRaw}` : '';

        const est = (txt) => TU
            ? TU.estimateTokens(txt, modelKey)
            : (ChatController.app.tokenEstimator ? ChatController.app.tokenEstimator(txt) : Math.ceil(String(txt || '').length / 3.5));

        const draftInput = document.getElementById('prompt-input');
        const draftText = draftInput && draftInput.value ? draftInput.value : '';
        const draftLow = draftText.toLowerCase();
        const intentSig = `${/(задач|проект|дедлайн|канбан|task|todo|тапсырма)/i.test(draftLow) ? 1 : 0}|${/(ед|поел|съел|калор|вода|сон|тренир|вес|лекар|meal|food|water|sleep|workout|weight|тамақ|су|ұйқы)/i.test(draftLow) ? 1 : 0}|${/(новост|rss|news|жаңалық)/i.test(draftLow) ? 1 : 0}`;
        const cacheKey = `${tab.chatId || ''}|${tab.pluginId || ''}|${tab.isPrivate ? 1 : 0}|${limits.llmType}|${limits.tokenLimit}|${state.userSettings.user_mode || 'adult'}|${intentSig}`;
        const nowTs = Date.now();
        let sysTokens = 0;
        if (ChatController._sysPromptCache && ChatController._sysPromptCache.key === cacheKey && (nowTs - ChatController._sysPromptCache.ts) < 5000) {
            sysTokens = ChatController._sysPromptCache.tokens;
        } else {
            try {
                const sysRes = ChatController.app.updateSystemPrompt
                    ? ChatController.app.updateSystemPrompt(tab, { userText: draftText, skipSetLLM: true })
                    : null;
                sysTokens = sysRes && sysRes.prompt ? est(sysRes.prompt) : 0;
                ChatController._sysPromptCache = { key: cacheKey, tokens: sysTokens, ts: nowTs };
            } catch (_) {
                sysTokens = 0;
            }
        }

        let draftTokens = draftText ? est(draftText) : 0;
        if (Array.isArray(tab.attachments) && tab.attachments.length > 0) {
            tab.attachments.forEach(f => {
                draftTokens += est(f && f.content ? f.content : '');
            });
        }

        const canvasActive = !!(tab.artifact && (tab.isCanvasOpen || tab.canvasSessionActive || tab.includeCanvasInPrompt === true));
        const canvasIncluded = canvasActive && tab.includeCanvasInPrompt !== false;
        const canvasTokens = tab.artifact ? est(tab.artifact.code || '') : 0;

        const budget = TU
            ? TU.computeContextBudget({
                llmType: limits.llmType,
                tokenLimit: limits.tokenLimit,
                maxOutputTokens: limits.maxOutputTokens,
                systemTokens: sysTokens,
                currentMsgTokens: draftTokens + (canvasIncluded ? canvasTokens : 0),
                canvasTokens: canvasIncluded ? canvasTokens : 0
            })
            : {
                availableInput: limits.tokenLimit,
                historyBudget: Math.max(512, limits.tokenLimit - sysTokens),
                outputReserve: 0
            };

        const rawMessages = tab.isPrivate
            ? (Array.isArray(tab.messages) ? tab.messages : [])
            : (tab.chatId ? DB.getMessages(tab.chatId) : []);

        let historyTokens = 0;
        let historyCount = 0;
        for (let i = rawMessages.length - 1; i >= 0; i--) {
            const m = rawMessages[i];
            let txt = String((m && m.content) || '');
            if (m && (m.is_html || m.isHTML)) {
                txt = txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            }
            const tks = est(txt);
            if (historyTokens + tks > budget.historyBudget) {
                const room = budget.historyBudget - historyTokens;
                if (room >= 60) {
                    historyTokens += room;
                    historyCount++;
                }
                break;
            }
            historyTokens += tks;
            historyCount++;
        }

        const usedTotal = sysTokens + historyTokens + (canvasIncluded ? canvasTokens : 0) + draftTokens;
        const availableInput = Math.max(1, budget.availableInput || limits.tokenLimit);
        const remaining = Math.max(0, availableInput - usedTotal);
        const pct = Math.min(100, Math.round((usedTotal / availableInput) * 100));

        return {
            llmType: limits.llmType,
            modelShort,
            configuredModelShort,
            isFallbackActive,
            tokenLimit: limits.tokenLimit,
            maxOutputTokens: limits.maxOutputTokens,
            sharedWindow: !!limits.sharedWindow,
            outputReserve: budget.outputReserve || 0,
            availableInput,
            sysTokens,
            historyTokens,
            historyCount,
            totalMessages: rawMessages.length,
            canvasActive,
            canvasIncluded,
            canvasTokens,
            draftTokens,
            usedTotal,
            remaining,
            pct,
            lastReq: state.tokenTelemetry?.lastRequest || null
        };
    },

    updateTokenBadgeCount: () => {
        const countEl = document.getElementById('composer-tokens-count');
        const tab = state.tabs[state.activeTabIndex];
        if (!countEl || !tab || tab.type === 'plugin') return;
        if (ChatController._tokenPopoverOpen) {
            ChatController.syncComposerContextBar();
            return;
        }
        const info = ChatController._computeLiveTokenBreakdown(tab);
        const TU = window.TokenUtils;
        countEl.textContent = TU ? TU.formatCompactTokens(info.usedTotal) : String(info.usedTotal);
    },

    _renderTokenPopoverHTML: (info) => {
        const t = state.translations || {};
        const TU = window.TokenUtils;
        const fmt = (n) => TU ? TU.formatCompactTokens(n) : String(n);
        const usedStr = fmt(info.usedTotal);
        const availStr = fmt(info.availableInput);
        const fillColor = info.pct >= 90 ? 'bg-rose-500' : (info.pct >= 75 ? 'bg-amber-500' : 'bg-aru-500');

        const row = (label, value, muted = false) => `
            <div class="flex items-center justify-between gap-2 text-[11px] ${muted ? 'text-gray-400 dark:text-gray-500' : 'text-gray-600 dark:text-gray-300'}">
                <span class="truncate">${UI.escapeHTML(label)}</span>
                <span class="font-mono font-semibold shrink-0">${UI.escapeHTML(value)}</span>
            </div>`;

        const canvasRow = info.canvasActive
            ? row(
                t.token_popover_canvas || 'Холст (артефакт)',
                info.canvasIncluded ? fmt(info.canvasTokens) : (t.token_popover_canvas_off || 'не в контексте'),
                !info.canvasIncluded
            )
            : '';

        const draftRow = info.draftTokens > 0
            ? row(t.token_popover_draft || 'Черновик и файлы', fmt(info.draftTokens))
            : '';

        const outRow = info.sharedWindow
            ? row(t.token_popover_output_reserve || 'Резерв под ответ', fmt(info.outputReserve), true)
            : row(t.token_popover_output_separate || 'Лимит ответа (отдельно)', fmt(info.maxOutputTokens), true);

        const lastApiRow = info.lastReq && info.lastReq.promptTokens > 0
            ? `<div class="pt-2 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between gap-2 text-[10px] text-gray-400 dark:text-gray-500">
                    <span>${UI.escapeHTML(t.token_popover_last_api || 'Последний запрос API')}</span>
                    <span class="font-mono">${fmt(info.lastReq.promptTokens)} / ${fmt(info.lastReq.completionTokens)}</span>
               </div>`
            : '';

        return `
            <div id="token-usage-popover" class="token-usage-popover ${ChatController._tokenPopoverOpen ? '' : 'hidden'} p-3.5 space-y-2.5" onclick="event.stopPropagation()">
                <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <div class="text-xs font-bold text-gray-800 dark:text-gray-100 truncate">${UI.escapeHTML(t.token_popover_title || 'Контекст и токены')}</div>
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="text-[10px] text-gray-400 truncate">${UI.escapeHTML(info.modelShort)}</span>
                            ${info.isFallbackActive ? `<span class="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 shrink-0" title="${UI.escapeHTML(info.configuredModelShort || '')}">${UI.escapeHTML(t.token_popover_fallback_badge || 'резерв')}</span>` : ''}
                        </div>
                    </div>
                    <button type="button" onclick="window.ChatController?.closeTokenPopover(); app.openSettings('general')" class="p-1.5 rounded-lg text-gray-400 hover:text-aru-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition shrink-0" title="${UI.escapeHTML(t.token_popover_settings || 'Настройки лимитов')}">
                        <i data-lucide="settings-2" class="w-3.5 h-3.5"></i>
                    </button>
                </div>

                <div class="space-y-1">
                    <div class="flex items-center justify-between text-[11px]">
                        <span class="text-gray-500 dark:text-gray-400">${UI.escapeHTML(t.token_popover_used || 'Текущее потребление')}</span>
                        <span class="font-mono font-bold text-gray-800 dark:text-gray-100">${usedStr} / ${availStr} (${info.pct}%)</span>
                    </div>
                    <div class="h-1.5 w-full bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                        <div class="h-full ${fillColor} transition-all duration-200" style="width: ${info.pct}%"></div>
                    </div>
                </div>

                <div class="space-y-1.5 pt-1 border-t border-gray-100 dark:border-gray-800">
                    <div class="text-[10px] font-bold uppercase tracking-wider text-gray-400">${UI.escapeHTML(t.token_popover_purpose || 'На что используется контекст')}</div>
                    ${row(t.token_popover_system || 'Система и личность Ару', fmt(info.sysTokens))}
                    ${row(`${t.token_popover_history || 'История диалога'} (${info.historyCount}/${info.totalMessages})`, fmt(info.historyTokens))}
                    ${canvasRow}
                    ${draftRow}
                    ${outRow}
                    ${row(t.token_popover_remaining || 'Свободно в окне', fmt(info.remaining), true)}
                </div>
                ${lastApiRow}
            </div>`;
    },

    syncComposerContextBar: () => {
        const bar = document.getElementById('composer-context-bar');
        const tokensSlot = document.getElementById('composer-tokens-slot');
        const canvasSlot = document.getElementById('composer-canvas-slot');
        const searchSlot = document.getElementById('composer-search-slot');
        if (!bar || !tokensSlot || !canvasSlot) return;

        const tab = state.tabs[state.activeTabIndex];
        if (!tab || tab.type === 'plugin' || window.Dashboard?.isOpen?.()) {
            bar.classList.add('hidden');
            ChatController.closeTokenPopover();
            tokensSlot.replaceChildren();
            canvasSlot.replaceChildren();
            if (searchSlot) searchSlot.replaceChildren();
            return;
        }

        const t = state.translations || {};
        const TU = window.TokenUtils;
        const info = ChatController._computeLiveTokenBreakdown(tab);
        const usedCompact = TU ? TU.formatCompactTokens(info.usedTotal) : String(info.usedTotal);
        const cpuTone = info.pct >= 90
            ? 'text-rose-500'
            : (info.pct >= 75 ? 'text-amber-500' : 'text-aru-500');

        tokensSlot.innerHTML = `
            <button type="button" id="composer-tokens-btn"
                onclick="window.ChatController?.toggleTokenPopover(event)"
                aria-expanded="${ChatController._tokenPopoverOpen ? 'true' : 'false'}"
                title="${UI.escapeHTML(t.token_popover_title || 'Контекст и токены')}"
                class="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-full bg-gray-100/90 dark:bg-gray-800/90 text-gray-700 dark:text-gray-200 border border-gray-200/80 dark:border-gray-700/80 hover:border-aru-300 dark:hover:border-aru-700 transition">
                <i data-lucide="cpu" class="w-3.5 h-3.5 shrink-0 ${cpuTone}"></i>
                <span id="composer-tokens-count" class="font-mono font-semibold text-[11px]">${UI.escapeHTML(usedCompact)}</span>
            </button>
            ${ChatController._renderTokenPopoverHTML(info)}`;

        if (info.canvasActive) {
            const inPrompt = info.canvasIncluded;
            const switchCls = inPrompt
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300';
            const trackCls = inPrompt
                ? 'bg-emerald-500 justify-end'
                : 'bg-rose-300 dark:bg-rose-800/80 justify-start';
            const hintText = inPrompt
                ? (t.canvas_ctx_hint_on || 'Содержимое холста в контексте чата')
                : (t.canvas_ctx_hint_off || 'Холст работает, содержимое не в контексте чата');

            canvasSlot.innerHTML = `
                <button type="button" role="switch" aria-checked="${inPrompt ? 'true' : 'false'}"
                    onclick="window.ChatController?.toggleCanvasPromptContext()"
                    title="${UI.escapeHTML(hintText)}"
                    aria-label="${UI.escapeHTML(hintText)}"
                    class="h-7 inline-flex items-center gap-2 px-2.5 rounded-full border transition ${switchCls}">
                    <i data-lucide="palette" class="w-3.5 h-3.5 shrink-0"></i>
                    <span class="w-7 h-4 rounded-full p-0.5 inline-flex items-center transition-colors ${trackCls}">
                        <span class="w-3 h-3 rounded-full bg-white shadow-sm"></span>
                    </span>
                </button>`;
        } else {
            canvasSlot.replaceChildren();
        }

        if (searchSlot) {
            const searchAvailable = !Safety.isChildMode() && (state.userSettings.search_provider || 'none') !== 'none';
            const showSearchSwitch = searchAvailable && state.userSettings.search_always === 'true';
            if (showSearchSwitch) {
                const searchOn = !!tab.isSearchEnabled;
                const searchSwitchCls = searchOn
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300';
                const searchTrackCls = searchOn
                    ? 'bg-emerald-500 justify-end'
                    : 'bg-rose-300 dark:bg-rose-800/80 justify-start';
                const searchHint = searchOn
                    ? (t.search_ctx_hint_on || 'Веб-поиск включен для каждого ответа')
                    : (t.search_ctx_hint_off || 'Веб-поиск выключен');

                searchSlot.innerHTML = `
                    <button type="button" role="switch" aria-checked="${searchOn ? 'true' : 'false'}"
                        onclick="window.app?.toggleSearchMode(true)"
                        title="${UI.escapeHTML(searchHint)}"
                        aria-label="${UI.escapeHTML(searchHint)}"
                        class="h-7 inline-flex items-center gap-2 px-2.5 rounded-full border transition ${searchSwitchCls}">
                        <i data-lucide="search" class="w-3.5 h-3.5 shrink-0"></i>
                        <span class="w-7 h-4 rounded-full p-0.5 inline-flex items-center transition-colors ${searchTrackCls}">
                            <span class="w-3 h-3 rounded-full bg-white shadow-sm"></span>
                        </span>
                    </button>`;
            } else {
                searchSlot.replaceChildren();
            }
        }

        bar.classList.remove('hidden');
        if (window.lucide) lucide.createIcons();
    },

    _previewRenderer: null,
    _tabCardsBound: false,
    _suppressTabCardClickUntil: 0,

    getTabCardTheme: (tab) => {
        if (!tab) {
            return { kind: 'chat', themeClass: 'tab-theme-chat', icon: 'message-square', isPlugin: false, badgeIcon: '', subtitle: '' };
        }
        if (tab.type === 'plugin') {
            const def = window.PluginManager?.getPluginDefinition ? window.PluginManager.getPluginDefinition(tab.pluginId) : null;
            const byPlugin = {
                task: { themeClass: 'tab-theme-task', icon: 'clipboard-check' },
                skills: { themeClass: 'tab-theme-skills', icon: 'blocks' },
                'fit-care': { themeClass: 'tab-theme-fit', icon: 'heart-pulse' }
            };
            const matched = byPlugin[tab.pluginId] || {
                themeClass: 'tab-theme-plugin',
                icon: tab.icon || def?.icon || 'app-window'
            };
            let subtitle = '';
            if (def?.descKey && window.PluginManager?.getTranslation) {
                const tr = window.PluginManager.getTranslation(def.descKey);
                if (tr && tr !== def.descKey) subtitle = tr;
            }
            return {
                kind: 'plugin',
                themeClass: matched.themeClass,
                icon: matched.icon,
                isPlugin: true,
                badgeIcon: 'puzzle',
                subtitle
            };
        }
        if (tab.isPrivate) {
            return {
                kind: 'private',
                themeClass: 'tab-theme-private',
                icon: 'shield-check',
                isPlugin: false,
                badgeIcon: '',
                subtitle: ''
            };
        }
        return {
            kind: 'chat',
            themeClass: 'tab-theme-chat',
            icon: 'message-square',
            isPlugin: false,
            badgeIcon: '',
            subtitle: ''
        };
    },

    _getPreviewMarkedRenderer: () => {
        if (ChatController._previewRenderer) return ChatController._previewRenderer;
        if (typeof marked === 'undefined') return null;

        const renderer = new marked.Renderer();
        const renderInline = (ctx, tokenOrText, extraTokens) => {
            if (typeof tokenOrText === 'object' && tokenOrText !== null) {
                if (ctx && ctx.parser && Array.isArray(tokenOrText.tokens)) {
                    return ctx.parser.parseInline(tokenOrText.tokens);
                }
                return UI.escapeHTML(tokenOrText.text || '');
            }
            if (ctx && ctx.parser && Array.isArray(extraTokens)) {
                return ctx.parser.parseInline(extraTokens);
            }
            return String(tokenOrText || '');
        };

        renderer.heading = function (tokenOrText) {
            const inner = renderInline(this, tokenOrText);
            return `<p class="tab-preview-heading"><strong>${inner}</strong></p>\n`;
        };
        renderer.link = function (tokenOrHref, _title, text) {
            const inner = (typeof tokenOrHref === 'object' && tokenOrHref !== null)
                ? renderInline(this, tokenOrHref)
                : String(text || tokenOrHref || '');
            return `<span class="tab-preview-link">${inner}</span>`;
        };
        renderer.image = function (tokenOrHref, _title, text) {
            const alt = (typeof tokenOrHref === 'object' && tokenOrHref !== null)
                ? (tokenOrHref.text || '')
                : (text || '');
            return `<span class="tab-preview-img">[${UI.escapeHTML(alt || 'img')}]</span>`;
        };
        renderer.html = (tokenOrHtml) => {
            const raw = (typeof tokenOrHtml === 'object' && tokenOrHtml !== null)
                ? String(tokenOrHtml.text || tokenOrHtml.raw || '')
                : String(tokenOrHtml || '');
            const stripped = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
            return UI.escapeHTML(stripped);
        };
        renderer.code = (tokenOrCode, language) => {
            let lang = language;
            if (typeof tokenOrCode === 'object' && tokenOrCode !== null) {
                lang = tokenOrCode.lang || language;
            }
            const safeLang = UI.escapeHTML(String(lang || 'code').replace(/[^a-z0-9_+#.-]/gi, '').slice(0, 14) || 'code');
            return `<span class="tab-preview-code-pill">${safeLang}</span>`;
        };
        renderer.codespan = (tokenOrText) => {
            const raw = (typeof tokenOrText === 'object' && tokenOrText !== null)
                ? String(tokenOrText.text || '')
                : String(tokenOrText || '');
            return `<code>${UI.escapeHTML(raw)}</code>`;
        };

        ChatController._previewRenderer = renderer;
        return renderer;
    },

    formatTabPreview: (rawContent, isHTML = false) => {
        if (!rawContent) return '';
        let text = String(rawContent);

        const hadArtifact = /\[\[ARU_ARTIFACT\b/i.test(text);
        text = text.replace(/\[\[ARU_ARTIFACT[^\]]*\]\][\s\S]*?(?:\[\[\/ARU_ARTIFACT\]\]|$)/gi, '');
        text = text.replace(/\[\[(?:MEMORY|TASK|FIT|TOOL|MOOD|REACTION|ARU_SUGGESTIONS):[\s\S]*?\]\]/gi, '');
        text = text.replace(/<!--[\s\S]*?-->/g, '');
        text = text.trim();

        if (!text) {
            return hadArtifact
                ? '<p><span class="tab-preview-code-pill">artifact</span></p>'
                : '';
        }

        const looksHtml = isHTML || /^\s*<(?:div|section|article|table|ul|ol|p|h[1-6]|pre|code|header|main|style|script)\b/i.test(text);
        if (looksHtml) {
            let plain = '';
            if (typeof DOMParser !== 'undefined') {
                try {
                    const doc = new DOMParser().parseFromString(text, 'text/html');
                    doc.body.querySelectorAll('script, style, svg, button').forEach(n => n.remove());
                    plain = (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
                } catch (_) {}
            }
            if (!plain) {
                plain = text
                    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
                    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
                    .replace(/<[^>]+>/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
            }
            if (!plain) return '';
            const clipped = plain.length > 180 ? plain.slice(0, 180).trimEnd() + '...' : plain;
            return `<p>${UI.escapeHTML(clipped)}</p>`;
        }

        const codeBlocks = [];
        const tokenPrefix = 'ARUTABCODE';
        text = text.replace(/```([a-zA-Z0-9_+#.-]*)[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g, (_m, lang, body) => {
            const safeLang = String(lang || '').replace(/[^a-z0-9_+#.-]/gi, '').slice(0, 14) || 'code';
            const firstLine = String(body || '')
                .split(/\r?\n/)
                .map(line => line.trim())
                .find(line => line.length > 0) || '';
            const idx = codeBlocks.length;
            codeBlocks.push({
                lang: safeLang,
                firstLine: firstLine.length > 56 ? firstLine.slice(0, 56).trimEnd() + '...' : firstLine
            });
            return ` ${tokenPrefix}${idx}TOKEN `;
        });

        const hasProse = text.replace(new RegExp(`${tokenPrefix}\\d+TOKEN`, 'g'), '').replace(/\s+/g, '').length > 0;

        let working = text.trim();
        if (working.length > 240) {
            let cut = working.slice(0, 240);
            const lastTok = cut.lastIndexOf(tokenPrefix);
            if (lastTok !== -1 && !/TOKEN$/.test(cut.slice(lastTok)) && working.indexOf('TOKEN', lastTok) !== -1) {
                cut = working.slice(0, working.indexOf('TOKEN', lastTok) + 5);
            }
            const backtickCount = (cut.match(/`/g) || []).length;
            if (backtickCount % 2 === 1) {
                cut = cut.slice(0, cut.lastIndexOf('`'));
            }
            working = cut.trimEnd() + '...';
        }

        let html = '';
        const renderer = ChatController._getPreviewMarkedRenderer();
        if (typeof marked !== 'undefined' && renderer) {
            try {
                html = marked.parse(working, { renderer, breaks: true, gfm: true });
            } catch (_) {
                html = `<p>${UI.escapeHTML(working)}</p>`;
            }
        } else {
            html = `<p>${UI.escapeHTML(working)
                .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
                .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
                .replace(/`([^`\n]+)`/g, '<code>$1</code>')}</p>`;
        }

        html = html.replace(new RegExp(`${tokenPrefix}(\\d+)TOKEN`, 'g'), (_m, idxStr) => {
            const blk = codeBlocks[Number(idxStr)];
            if (!blk) return '';
            const pill = `<span class="tab-preview-code-pill">${UI.escapeHTML(blk.lang)}</span>`;
            if (!hasProse && blk.firstLine) {
                return `${pill} <code class="tab-preview-code-snippet">${UI.escapeHTML(blk.firstLine)}</code>`;
            }
            return pill;
        });

        if (typeof DOMPurify !== 'undefined') {
            return DOMPurify.sanitize(html, {
                ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'code', 'del', 'ul', 'ol', 'li', 'blockquote', 'span'],
                ALLOWED_ATTR: ['class']
            });
        }
        return html;
    },

    bindTabCardInteractions: () => {
        if (ChatController._tabCardsBound) return;
        const container = document.getElementById('tab-cards-container');
        if (!container) return;
        ChatController._tabCardsBound = true;

        container.addEventListener('click', (e) => {
            if (Date.now() < ChatController._suppressTabCardClickUntil) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            const closeBtn = e.target.closest('[data-tab-close]');
            if (closeBtn) {
                const idx = parseInt(closeBtn.dataset.tabClose, 10);
                if (!Number.isNaN(idx)) ChatController.closeTab(idx, e);
                return;
            }
            const card = e.target.closest('.tab-card');
            if (card) {
                const idx = parseInt(card.dataset.tabIndex, 10);
                if (!Number.isNaN(idx)) {
                    ChatController.switchTab(idx);
                    ChatController.closeTabSwitcher();
                }
            }
        });

        let swipe = null;

        container.addEventListener('touchstart', (e) => {
            if (!e.touches || e.touches.length !== 1) {
                swipe = null;
                return;
            }
            if (e.target.closest('[data-tab-close]')) {
                swipe = null;
                return;
            }
            const card = e.target.closest('.tab-card');
            if (!card) {
                swipe = null;
                return;
            }
            const slot = card.closest('.tab-card-slot');
            const idx = parseInt(card.dataset.tabIndex, 10);
            if (!slot || slot.classList.contains('is-dismissing') || Number.isNaN(idx)) return;

            const touch = e.touches[0];
            swipe = {
                startX: touch.clientX,
                startY: touch.clientY,
                lastX: touch.clientX,
                startTime: Date.now(),
                slot,
                card,
                cardW: card.offsetWidth || 320,
                tabIndex: idx,
                locked: false,
                armed: false
            };
        }, { passive: true });

        container.addEventListener('touchmove', (e) => {
            if (!swipe || !e.touches || e.touches.length !== 1) return;
            const touch = e.touches[0];
            const dx = touch.clientX - swipe.startX;
            const dy = touch.clientY - swipe.startY;
            swipe.lastX = touch.clientX;

            if (!swipe.locked) {
                const absX = Math.abs(dx);
                const absY = Math.abs(dy);
                if (absX < 10 && absY < 10) return;
                if (dx > 6 || absX <= absY * 1.25 || dx >= 0) {
                    swipe = null;
                    return;
                }
                swipe.locked = true;
                swipe.slot.classList.add('is-swiping');
                swipe.card.classList.add('is-swiping');
            }

            e.preventDefault();
            const clampedDx = Math.min(0, dx);
            const armDist = Math.min(Math.max(swipe.cardW * 0.32, 88), 130);
            swipe.card.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
            swipe.card.style.opacity = String(Math.max(0.45, 1 - Math.abs(clampedDx) / (swipe.cardW * 1.5)));

            const nextArmed = Math.abs(clampedDx) >= armDist;
            if (nextArmed !== swipe.armed) {
                swipe.armed = nextArmed;
                swipe.slot.classList.toggle('is-armed', nextArmed);
                if (nextArmed) {
                    try { navigator.vibrate?.(10); } catch (_) {}
                }
            }
        }, { passive: false });

        const finishSwipe = () => {
            if (!swipe) return;
            const s = swipe;
            swipe = null;

            const dx = s.lastX - s.startX;
            if (!s.locked) return;

            ChatController._suppressTabCardClickUntil = Date.now() + 300;
            const armDist = Math.min(Math.max(s.cardW * 0.32, 88), 130);
            const dt = Math.max(Date.now() - s.startTime, 1);
            const vx = dx / dt;
            const shouldDismiss = Math.abs(dx) >= armDist || (dx < -48 && vx < -0.45);

            s.slot.classList.remove('is-swiping');
            s.card.classList.remove('is-swiping');
            if (shouldDismiss) {
                s.slot.classList.add('is-armed', 'is-dismissing');
                s.card.classList.add('is-dismissing');
                const idxToClose = s.tabIndex;
                window.setTimeout(() => {
                    ChatController.closeTab(idxToClose);
                }, 190);
            } else {
                s.slot.classList.remove('is-armed');
                s.card.style.transform = '';
                s.card.style.opacity = '';
            }
        };

        container.addEventListener('touchend', finishSwipe, { passive: true });
        container.addEventListener('touchcancel', finishSwipe, { passive: true });
    },

    renderTabCards: () => {
        const container = document.getElementById('tab-cards-container');
        if (!container) return;

        ChatController.bindTabCardInteractions();

        const countEl = document.getElementById('tab-switcher-count');
        if (countEl) {
            countEl.textContent = String(state.tabs.length);
            countEl.classList.toggle('hidden', state.tabs.length === 0);
        }

        const t = state.translations || {};
        if (state.tabs.length === 0) {
            container.innerHTML = `<div class="col-span-full py-12 text-center text-sm text-gray-400">${UI.escapeHTML(t.empty_conversation || 'Пустой диалог')}</div>`;
            ChatController.updateTabBadge();
            return;
        }

        container.innerHTML = state.tabs.map((tab, index) => {
            const theme = ChatController.getTabCardTheme(tab);
            const isActive = state.activeTabIndex === index;

            let messages = [];
            if (tab.type === 'chat') {
                messages = (tab.messages && tab.messages.length > 0) ? tab.messages : (tab.chatId ? DB.getMessages(tab.chatId) : []);
            }
            const lastMsgObj = messages && messages.length > 0 ? messages[messages.length - 1] : null;
            const previewHtml = theme.isPlugin
                ? ''
                : (lastMsgObj ? ChatController.formatTabPreview(lastMsgObj.content, !!lastMsgObj.isHTML) : '');

            const artifactChip = (!theme.isPlugin && tab.artifact && tab.artifact.title)
                ? `<div class="tab-card-artifact-chip"><i data-lucide="palette" class="w-3 h-3 shrink-0"></i><span class="truncate">${UI.escapeHTML(tab.artifact.title)}</span></div>`
                : '';

            const bodyHtml = theme.isPlugin
                ? `${theme.subtitle ? `<p class="tab-card-plugin-desc">${UI.escapeHTML(theme.subtitle)}</p>` : ''}<i data-lucide="${theme.icon}" class="tab-card-watermark" aria-hidden="true"></i>`
                : `<div class="tab-card-preview"><div class="tab-card-preview-inner">${previewHtml || `<p class="tab-card-empty">${UI.escapeHTML(t.empty_conversation || 'Empty conversation')}</p>`}</div></div>${artifactChip}`;

            return `
            <div class="tab-card-slot" data-tab-index="${index}">
                <div class="tab-card-dismiss-bg" aria-hidden="true">
                    <i data-lucide="trash-2" class="w-5 h-5"></i>
                </div>
                <div class="tab-card ${theme.themeClass} ${isActive ? 'is-active' : ''}" data-tab-index="${index}">
                    <div class="tab-card-header">
                        <div class="tab-card-title-group">
                            <div class="tab-card-icon">
                                <i data-lucide="${theme.icon}" class="w-4 h-4"></i>
                            </div>
                            <span class="tab-card-title">${UI.escapeHTML(tab.title)}</span>
                            ${theme.isPlugin ? `<span class="tab-plugin-badge" aria-label="Plugin"><i data-lucide="${theme.badgeIcon}" class="w-3 h-3"></i></span>` : ''}
                            ${tab.isSending ? '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin shrink-0 text-aru-500"></i>' : ''}
                            ${isActive ? '<span class="tab-card-active-dot" aria-hidden="true"></span>' : ''}
                        </div>
                        <button type="button" class="tab-card-close" data-tab-close="${index}" aria-label="${UI.escapeHTML(t.btn_close || 'Close')}">
                            <i data-lucide="trash-2" class="w-4 h-4"></i>
                        </button>
                    </div>
                    ${bodyHtml}
                </div>
            </div>`;
        }).join('');

        lucide.createIcons();
        ChatController.updateTabBadge();
    },

    switchTab: async (index) => {
        if (index < 0 || index >= state.tabs.length) return;

        if (window.Dashboard?.isOpen?.()) {
            window.Dashboard.close({ silent: true });
        }

        const previousIndex = state.activeTabIndex;
        const previousTab = previousIndex >= 0 && previousIndex < state.tabs.length ? state.tabs[previousIndex] : null;

        if (state.activeTabIndex >= 0 && state.activeTabIndex < state.tabs.length) {
            const prev = state.tabs[state.activeTabIndex];
            if (prev.type !== 'plugin') {
                if (CanvasManager.currentArtifact) {
                    prev.artifact = { ...CanvasManager.currentArtifact };
                } else if (!prev.artifact) {
                    prev.artifact = null;
                }
            }
        }

        if (previousTab && previousTab.type === 'plugin' && previousIndex !== index) {
            PluginManager.handleLifecycle(previousTab.pluginId, 'deactivate', { tab: previousTab });
        }
        window.dispatchEvent(new CustomEvent('aru-tab-activating', { detail: { tab: state.tabs[index] } }));

        state.activeTabIndex = index;
        const tab = state.tabs[index];
        if (tab.type === 'chat' && tab.chatId !== null && tab.chatId !== undefined) {
            state.currentChatId = tab.chatId;
            if (!tab.isPrivate) localStorage.setItem('aru_last_chat', tab.chatId);
        } else {
            state.currentChatId = null;
        }

        UI.clearChat();
        ChatController.app.loadChatsList();

        const placeholder = document.getElementById('chat-placeholder');
        const msgContainer = document.getElementById('messages-container');

        if (tab.type === 'plugin') {
            CanvasManager.clearCanvas();
            ChatController.syncCanvasChrome(false);
            if (msgContainer) msgContainer.classList.add('hidden');
            if (placeholder) placeholder.classList.add('hidden');
            if (document.getElementById('chat-input-area')) document.getElementById('chat-input-area').classList.add('hidden');
            if (document.getElementById('btn-tools-trigger')) document.getElementById('btn-tools-trigger').classList.add('hidden');
            const pluginViewport = PluginManager.ensureViewport();
            pluginViewport.classList.remove('hidden');
            const plugin = PluginManager.getPluginDefinition(tab.pluginId);
            const mountRes = plugin ? await PluginManager.mountPlugin(plugin, pluginViewport, tab) : { ok: false };
            if (!mountRes || !mountRes.ok) return;
            if (state.tabs[state.activeTabIndex] !== tab) return;
            PluginManager.handleLifecycle(tab.pluginId, 'activate', { tab, container: mountRes.container, firstMount: mountRes.firstMount });
            if (window.innerWidth < 768) {
                const sidebar = document.getElementById('sidebar');
                const backdrop = document.getElementById('sidebar-backdrop');
                if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
                    sidebar.classList.add('-translate-x-full');
                    if (backdrop) backdrop.classList.add('hidden');
                }
            }
            Chapters.refreshVisibility();
            window.dispatchEvent(new CustomEvent('aru-tab-activated', { detail: { tab } }));
            return; // Exit early for plugins
        } else {
            const pluginViewport = document.getElementById('plugin-viewport');
            if (msgContainer) msgContainer.classList.remove('hidden');
            if (pluginViewport) pluginViewport.classList.add('hidden');
            if (document.getElementById('chat-input-area')) document.getElementById('chat-input-area').classList.remove('hidden');
            if (document.getElementById('btn-tools-trigger')) document.getElementById('btn-tools-trigger').classList.remove('hidden');
        }

        if (placeholder) placeholder.classList.add('hidden');

        const messages = tab.isPrivate ? tab.messages : DB.getMessages(tab.chatId);
        messages.forEach(msg => {
            const m = { ...msg };
            m.isHTML = !!m.is_html || !!m.isHTML;
            UI.appendMessage(m);
        });

        if (!tab.artifact && !tab.canvasDetached && !tab.isPrivate && DB.getLatestChatArtifact) {
            const latest = DB.getLatestChatArtifact(tab.chatId);
            if (latest) {
                const storageScope = DB.getArtifactScopeKey
                    ? DB.getArtifactScopeKey({ source: 'chat', type: latest.type, title: latest.title, chatId: tab.chatId, isPrivate: false })
                    : null;
                tab.artifact = { type: latest.type, title: latest.title, code: latest.code, source: 'chat', storageScope };
                if (tab.includeCanvasInPrompt === undefined) {
                    tab.includeCanvasInPrompt = !!tab.isCanvasOpen;
                }
            }
        }

        const tabKey = CanvasManager.getTabKey(tab);
        if (tab.artifact) {
            CanvasManager.currentArtifact = { ...tab.artifact };
            if (!CanvasManager.containers[tabKey]) {
                CanvasManager.renderPreview(); // Rebuilds the per-chat iframe after reload
            }
            CanvasManager.switchChat(tabKey);
            CanvasManager.updateResetStorageButton?.();
            // Optionally update UI for artifact view (tabs, title)
            const tabsEl = document.getElementById('canvas-tabs');
            const showTabs = ['app', 'game', 'analytics', 'doc'].includes(tab.artifact.type);
            if (tabsEl) tabsEl.classList.toggle('hidden', !showTabs);
            document.getElementById('btn-canvas-edit').classList.toggle('hidden', tab.artifact.type !== 'doc');
            document.getElementById('canvas-title-text').textContent = tab.artifact.title;
        } else {
            CanvasManager.switchChat(tabKey); // This will clear/hide if no container exists
        }

        // Sync Canvas visibility & context chip
        ChatController.syncCanvasChrome(!!tab.isCanvasOpen);
        ChatController.syncComposerContextBar();

        // Sync Attachments UI
        UI.renderAttachments(tab.attachments || []);

        // A tab can still be generating in the background after a switch
        UI.setComposerSending(!!tab.isSending);
        if (tab.isSending) {
            if (tab._liveStream && tab._liveStream.text) {
                const sv = UI.createStreamingMessage();
                const displaySlice = Safety.isChildMode()
                    ? tab._liveStream.text.slice(0, Math.max(0, tab._liveStream.text.length - 140))
                    : tab._liveStream.text;
                sv.update(ChatController._formatStreamingPreview(displaySlice));
                tab._liveStream.streamView = sv;
            } else {
                UI.showTyping();
            }
        }

        UI.scrollToBottom();

        if (window.innerWidth < 768) {
            const sidebar = document.getElementById('sidebar');
            const backdrop = document.getElementById('sidebar-backdrop');
            if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
                sidebar.classList.add('-translate-x-full');
                if (backdrop) backdrop.classList.add('hidden');
            }
        }

        Chapters.refreshVisibility();
        window.dispatchEvent(new CustomEvent('aru-tab-activated', { detail: { tab } }));
    },

    closeTab: (index, event) => {
        if (event) event.stopPropagation();
        const closedTab = state.tabs[index];
        const wasActive = index === state.activeTabIndex;
        if (closedTab?.abortController) closedTab.abortController.abort();
        if (closedTab) {
            CanvasManager.destroyContainer(CanvasManager.getTabKey(closedTab));
            if (closedTab.isPrivate && window.aruArtifactsCache) {
                const prefix = `${closedTab.chatId}:`;
                for (const key of Object.keys(window.aruArtifactsCache)) {
                    if (key.startsWith(prefix)) delete window.aruArtifactsCache[key];
                }
            }
        }
        if (index === state.activeTabIndex) CanvasManager.currentArtifact = null;
        if (closedTab && closedTab.type === 'plugin') {
            PluginManager.handleLifecycle(closedTab.pluginId, 'close', { tab: closedTab, isActive: index === state.activeTabIndex });
            PluginManager.unmountPlugin(closedTab.pluginId);
        }

        state.tabs.splice(index, 1);
        if (state.tabs.length === 0) {
            state.activeTabIndex = -1;
            state.currentChatId = null;
            ChatController.app.loadChatsList();
            UI.clearChat();
            const placeholder = document.getElementById('chat-placeholder');
            if (placeholder) placeholder.classList.remove('hidden');
            CanvasManager.clearCanvas();
            const pluginViewport = document.getElementById('plugin-viewport');
            if (pluginViewport) {
                pluginViewport.replaceChildren();
                pluginViewport.classList.add('hidden');
                delete pluginViewport.dataset.pluginId;
            }
            document.getElementById('messages-container').classList.remove('hidden');
            document.getElementById('chat-input-area').classList.remove('hidden');
            document.getElementById('btn-tools-trigger').classList.remove('hidden');
            ChatController.renderTabs();
            Chapters.refreshVisibility();
            window.Dashboard?.syncEmptyState?.();
        } else {
            const nextIndex = state.activeTabIndex >= index ? Math.max(0, state.activeTabIndex - 1) : state.activeTabIndex;
            state.activeTabIndex = wasActive ? -1 : nextIndex;
            ChatController.switchTab(nextIndex);
        }
        if (!document.getElementById('tab-switcher').classList.contains('hidden')) {
            ChatController.renderTabCards();
        }
    },

    openTabSwitcher: () => {
        ChatController.renderTabCards();
        document.getElementById('tab-switcher').classList.remove('hidden');
    },

    closeTabSwitcher: () => {
        document.getElementById('tab-switcher').classList.add('hidden');
    },

    initChatSorting: () => {
        if (typeof Sortable === 'undefined') return;
        const foldersList = document.getElementById('folders-list');
        const list = document.getElementById('chat-list');
        if (!list) return;

        (ChatController._sortables || []).forEach(s => {
            try { s.destroy(); } catch (e) { }
        });
        const sortables = [];

        const chatSortableOptions = () => ({
            animation: 150,
            ghostClass: 'bg-aru-100',
            draggable: '.chat-item',
            filter: 'button',
            preventOnFilter: false,
            delay: 500, // 500ms delay to allow scrolling
            delayOnTouchOnly: true,
            touchStartThreshold: 5,
            group: { name: 'aru-chats', pull: true, put: true },
            onMove: (evt) => {
                const related = evt.related;
                if (!related || !related.classList || !related.classList.contains('chat-item')) return true;
                const draggedFav = evt.dragged.getAttribute('data-fav') === '1';
                const relatedFav = related.getAttribute('data-fav') === '1';
                const willInsertAfter = !!evt.willInsertAfter;
                const siblings = Array.from(related.parentNode.children)
                    .filter(el => el.classList.contains('chat-item') && el !== evt.dragged);

                if (draggedFav) {
                    // Избранный нельзя опустить ниже обычного
                    if (willInsertAfter) return relatedFav;
                    if (relatedFav) return true;
                    const idx = siblings.indexOf(related);
                    return siblings.slice(0, idx).every(el => el.getAttribute('data-fav') === '1');
                }
                // Обычный нельзя поднять выше избранных
                if (!willInsertAfter) return !relatedFav;
                if (!relatedFav) return true;
                const idx = siblings.indexOf(related);
                return siblings.slice(idx + 1).every(el => el.getAttribute('data-fav') !== '1');
            },
            onStart: () => document.body.classList.add('chats-dragging'),
            onEnd: (evt) => {
                document.body.classList.remove('chats-dragging');
                const to = evt && evt.to;
                // Dropped on a collapsed folder: move the chat there without
                // expanding the folder, so long folder lists stay reachable.
                if (to && to.classList && to.classList.contains('folder-dropzone')) {
                    const folderId = parseInt(to.dataset.folderId, 10);
                    const chatId = evt.item.getAttribute('data-id');
                    if (chatId && !Number.isNaN(folderId)) {
                        const order = DB.getChats().filter(c => c.folder_id == folderId && String(c.id) !== String(chatId)).length;
                        DB.setChatFolder(chatId, folderId, false);
                        DB.updateChatOrder(chatId, order, false);
                        DB.save().then(() => ChatController.loadChatsList());
                    }
                    return;
                }
                ChatController.persistChatOrder();
            },
        });

        if (foldersList && foldersList.querySelector('.folder-block')) {
            sortables.push(Sortable.create(foldersList, {
                animation: 150,
                ghostClass: 'bg-aru-100',
                draggable: '.folder-block',
                handle: '.folder-header',
                delay: 500,
                delayOnTouchOnly: true,
                touchStartThreshold: 5,
                onEnd: () => {
                    foldersList.querySelectorAll(':scope > .folder-block').forEach((el, index) => {
                        DB.updateFolderOrder(el.getAttribute('data-id'), index, false);
                    });
                    DB.save();
                },
            }));
        }

        const containers = [list, ...document.querySelectorAll('.folder-children'), ...document.querySelectorAll('.folder-dropzone')];
        containers.forEach(container => sortables.push(Sortable.create(container, chatSortableOptions())));

        ChatController._sortables = sortables;
    },

    persistChatOrder: () => {
        const containers = [document.getElementById('chat-list'), ...document.querySelectorAll('.folder-children')].filter(Boolean);
        containers.forEach(container => {
            const folderId = container.dataset.folderId ? parseInt(container.dataset.folderId, 10) : null;
            container.querySelectorAll(':scope > .chat-item').forEach((el, index) => {
                const id = el.getAttribute('data-id');
                DB.updateChatOrder(id, index, false);
                DB.setChatFolder(id, folderId, false);
            });
        });
        DB.save().then(() => ChatController.loadChatsList());
    },

    createFolder: async () => {
        const t = state.translations || {};
        const name = await UI.prompt(t.prompt_folder_name || 'Введите название папки:');
        if (name === null) return;
        DB.createFolder((name || '').trim() || (t.default_folder_name || 'Папка'));
        ChatController.loadChatsList();
    },

    renameFolder: async (id) => {
        const t = state.translations || {};
        const folder = DB.getFolders().find(f => f.id == id);
        if (!folder) return;
        const name = await UI.prompt(t.prompt_rename_folder || 'Новое название папки:', folder.title);
        if (name && name.trim()) {
            DB.renameFolder(id, name.trim());
            ChatController.loadChatsList();
        }
    },

    deleteFolder: async (id) => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.confirm_delete_folder || 'Удалить папку? Чаты вернутся в общий список.'))) return;
        DB.deleteFolder(id);
        ChatController.loadChatsList();
    },

    toggleChatFavorite: (id) => {
        const chat = DB.getChats().find(c => c.id == id);
        if (!chat) return;
        DB.setChatFavorite(id, chat.is_favorite ? 0 : 1);
        ChatController.loadChatsList();
    },

    renameChat: async (id) => {
        const chats = DB.getChats();
        const chat = chats.find(c => c.id == id);
        if (!chat) return;
        const t = state.translations || {};
        const newTitle = await UI.prompt(t.prompt_rename_chat || 'Enter new chat title:', chat.title);
        if (newTitle && newTitle.trim()) {
            DB.updateChatTitle(id, newTitle.trim());
            const tab = state.tabs.find(t => t.chatId == id);
            if (tab) tab.title = newTitle.trim();
            ChatController.app.loadChatsList();
            Promise.resolve().then(() => DB.indexChatAndChapters?.(id, ChatController.app?.semanticCore || window.semanticCore, { force: true })).catch(() => {});
        }
    },

    newChat: async (isPrivate = false) => {
        const t = state.translations || {};
        if (isPrivate && Safety.isChildMode()) {
            UI.showToast(t.child_private_chat_disabled || 'Приватные чаты отключены в Детском режиме.', 'shield-alert');
            return;
        }
        let title = t.sidebar_new_chat || 'Новый чат';
        let id;

        if (isPrivate) {
            id = 'ephemeral-' + Date.now();
            title = t.private_chat_title || 'Приватный чат';
            state.tabs.push({
                chatId: id,
                type: 'chat',
                title: title,
                artifact: null,
                isSending: false,
                isCanvasOpen: false,
                attachments: [],
                isSearchEnabled: false,
                isPrivate: true,
                messages: []
            });
        } else {
            id = DB.createChat(title);
            state.tabs.push({
                chatId: id,
                type: 'chat',
                title: title,
                artifact: null,
                isSending: false,
                isCanvasOpen: false,
                attachments: [],
                isSearchEnabled: false,
                isPrivate: false,
                messages: null
            });
        }

        await ChatController.switchTab(state.tabs.length - 1);
        if (ChatController.app.updateSearchUI) ChatController.app.updateSearchUI();
    },

    loadChat: async (id) => {
        if (id === null || id === undefined) return;
        const existingTabIndex = state.tabs.findIndex(t => t.chatId == id);
        if (existingTabIndex !== -1) {
            await ChatController.switchTab(existingTabIndex);
            return;
        }
        const chat = DB.getChats().find(c => c.id == id);
        if (!chat) return;
        state.tabs.push({ chatId: id, type: 'chat', title: chat.title || 'Chat', artifact: null, isSending: false, isCanvasOpen: false, attachments: [], isSearchEnabled: false });
        await ChatController.switchTab(state.tabs.length - 1);
    },

    deleteChat: async (id) => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.confirm_delete_chat || 'Удалить этот чат?'))) return;
        const tabIndex = state.tabs.findIndex(t => t.chatId == id);
        const tabToDelete = tabIndex !== -1 ? state.tabs[tabIndex] : null;
        if (tabToDelete && tabToDelete.abortController) {
            try { tabToDelete.abortController.abort(); } catch (_) {}
        }
        CanvasManager.destroyContainer(id);
        const wasActive = (state.currentChatId == id);

        if (tabIndex !== -1) {
            state.tabs.splice(tabIndex, 1);
            if (!wasActive && state.activeTabIndex > tabIndex) {
                state.activeTabIndex = Math.max(0, state.activeTabIndex - 1);
            }
        }
        if (id && !id.toString().startsWith('ephemeral-')) {
            DB.deleteChat(id);
        }
        if (wasActive) {
            state.currentChatId = null;
            state.activeTabIndex = -1;
            localStorage.removeItem('aru_last_chat');
            UI.clearChat();
            CanvasManager.clearCanvas();
            if (state.tabs.length > 0) {
                const nextIdx = Math.max(0, Math.min(tabIndex !== -1 ? tabIndex : 0, state.tabs.length - 1));
                await ChatController.switchTab(nextIdx);
            } else {
                CanvasManager.close();
                if (window.Dashboard?.syncEmptyState) {
                    window.Dashboard.syncEmptyState();
                } else {
                    const placeholder = document.getElementById('chat-placeholder');
                    if (placeholder) placeholder.classList.remove('hidden');
                }
            }
        }
        ChatController.app.loadChatsList();
        ChatController.renderTabs(); // Sync tab bar UI after deletion
        Chapters.refreshVisibility();
    },

    sendMessage: async (e) => {
        if (e) e.preventDefault();

        const draftInput = document.getElementById('prompt-input');
        if (window.Dashboard?.isOpen?.()) {
            if (!draftInput || !draftInput.value.trim()) return;
            window.Dashboard.close({ silent: true });
            await ChatController.newChat();
        } else if (state.currentChatId === null || state.tabs.length === 0) {
            // Auto-create chat if none exists
            await ChatController.newChat();
        }

        const targetChatId = state.currentChatId;
        const activeTab = state.tabs.find(t => t.chatId == targetChatId);

        if (!activeTab) return;

        // Clicking the send button during generation stops it instead of sending.
        if (activeTab.isSending) {
            ChatController.stopGeneration();
            return;
        }

        const input = document.getElementById('prompt-input');
        const text = input.value.trim();
        const attachments = [...(activeTab.attachments || [])];

        if (!text && attachments.length === 0) return;

        const controller = new AbortController();
        activeTab.abortController = controller;
        activeTab.isSending = true;
        UI.setComposerSending(true);
        ChatController.renderTabs(); // Show loading in tab

        // Clear input and tab attachments
        input.value = ''; input.style.height = '';
        activeTab.attachments = [];
        UI.renderAttachments([]);

        try {
            if (!activeTab.isPrivate) {
                Heuristics.adjustMood(text);
            }
            const { prompt: sysPrompt, mode: sysMode } = ChatController.app.updateSystemPrompt(activeTab, { userText: text });

            const placeholder = document.getElementById('chat-placeholder');
            if (placeholder && targetChatId === state.currentChatId) placeholder.classList.add('hidden');

            let userMsgId = null;
            const fileNames = attachments.map(f => f.name);
            if (!activeTab.isPrivate) {
                userMsgId = DB.saveMessage(targetChatId, 'user', text, '', 0, fileNames);
            } else {
                activeTab.messages.push({ role: 'user', content: text, fileNames: fileNames });
            }

            if (targetChatId === state.currentChatId) {
                UI.appendMessage({ role: 'user', content: text, id: userMsgId, fileNames: fileNames });
            }

            // Age-mode guard: deterministic local screening in child profiles (covers text + attachments).
            // The refusal is produced without any LLM call, so it holds on every provider.
            const safetyText = [text, ...attachments.map(f => f.content || '')].filter(Boolean).join('\n');
            const safetyHit = Safety.checkInput(safetyText);
            if (safetyHit) {
                const refusal = Safety.getRefusal(safetyHit);
                let refusalMsgId = null;
                if (!activeTab.isPrivate) {
                    refusalMsgId = DB.saveMessage(targetChatId, 'model', refusal, '', 1);
                } else {
                    activeTab.messages.push({ role: 'model', content: refusal, emotion: '', isHTML: true });
                }
                if (targetChatId === state.currentChatId) {
                    UI.appendMessage({ role: 'model', content: refusal, emotion: '', isHTML: true, id: refusalMsgId });
                }
                console.info(`Safety: local refusal (${safetyHit}) in child mode`);
                return;
            }

            await ChatController._generateAndAppendReply({
                targetChatId,
                activeTab,
                text,
                attachments,
                sysPrompt,
                sysMode,
                controller,
                userMsgId
            });

            const titleSource = text || (fileNames[0] || state.translations?.sidebar_new_chat || 'Chat');
            if (!activeTab.isPrivate) {
                const count = DB.query("SELECT COUNT(*) as c FROM messages WHERE chat_id = ?", [targetChatId])[0].c;
                if (count <= 2) {
                    const title = titleSource.slice(0, 30) + (titleSource.length > 30 ? '...' : '');
                    DB.updateChatTitle(targetChatId, title);
                    activeTab.title = title;
                    ChatController.app.loadChatsList();
                    Promise.resolve().then(() => DB.indexChatAndChapters?.(targetChatId, ChatController.app?.semanticCore || window.semanticCore, { force: true })).catch(() => {});
                }
            } else {
                if (activeTab.messages.length <= 2) {
                    const title = titleSource.slice(0, 30) + (titleSource.length > 30 ? '...' : '');
                    activeTab.title = title;
                    ChatController.renderTabs();
                }
            }
        } catch (err) {
            const aborted = controller.signal.aborted;
            if (targetChatId === state.currentChatId) {
                UI.hideTyping();
                if (aborted) {
                    UI.showToast(state.translations?.btn_stop || 'Generation stopped', 'square');
                } else {
                    ChatController._renderChatError(err);
                }
            }
            if (aborted) console.info('Generation stopped by the user');
            else console.error(err);
        } finally {
            activeTab.isSending = false;
            activeTab.abortController = null;
            // Another tab may still be generating; mirror the active tab only.
            const currentTab = state.tabs.find(t => t.chatId == state.currentChatId);
            UI.setComposerSending(!!(currentTab && currentTab.isSending));
            ChatController.renderTabs();
            ChatController.syncComposerContextBar();
        }
    },

    _generateAndAppendReply: async ({ targetChatId, activeTab, text, attachments = [], sysPrompt, sysMode, controller, userMsgId = null }) => {
        if (targetChatId === state.currentChatId) UI.showTyping();

        let searchContext = '';
        if (activeTab.isSearchEnabled && !Safety.isChildMode() && (state.userSettings.search_provider || 'none') !== 'none') {
            console.log("Grounding: Web Search active, querying...");
            try {
                const snippets = await Search.query(text, { signal: controller.signal });
                if (snippets) {
                    const smartMode = (state.userSettings.search_smart ?? 'true') !== 'false';
                    if (smartMode) {
                        console.log("Grounding: Smart mode - enriching the answer with search results");
                        searchContext = `\n\n[SYSTEM: WEB SEARCH RESULTS]\n${snippets}\n\nINSTRUCTION: Fresh web search results are attached above. Combine them with your own knowledge and your memory about the user to produce a complete, natural and engaging answer. Give priority to the search results for time-sensitive facts (news, dates, prices, versions). If the results are irrelevant, disregard them and answer normally. Do not mention the search or these instructions unless the user asks.`;
                    } else {
                        console.log("Grounding: Strict mode - answering from search results only");
                        const prefix = state.translations.search_prefix || "According to search results:";
                        searchContext = `\n\n[SYSTEM: WEB SEARCH RESULTS]\n${snippets}\n\nINSTRUCTION: Using ONLY the search results provided above, generate a helpful answer. MUST start your response with "${prefix}". If results are completely irrelevant, still use the prefix but explain you found nothing specifically matching.`;
                    }
                    console.log("Grounding: Results injected into context");
                }
            } catch (e) {
                if (controller.signal.aborted) throw e;
                console.error("Grounding: Search failed", e);
                UI.showToast(`${state.translations.search_error_toast || 'Web search failed, answering from knowledge'}: ${e.message}`, 'cloud-off');
            }
        }

        const context = await Triggers.getRelevantContext(text, activeTab.isPrivate ? null : targetChatId);
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const recall = await Triggers.processRecallModules(text, activeTab);
        let toSend = text;
        if (context) toSend = `[SYSTEM_MEMORY_CONTEXT]\n${context}\n[/SYSTEM_MEMORY_CONTEXT]\n\n${text}`;
        if (searchContext) toSend = `${searchContext}\n\n${toSend}`;
        if (recall) toSend = `[RECALL: ${recall}]\n\n${toSend}`;

        const limits = TokenUtils.resolveEffectiveLimits(state.userSettings);
        const modelRaw = limits.llmType === 'gemini'
            ? (state.userSettings.gemini_model || '')
            : (limits.llmType === 'openrouter' ? (state.userSettings.openrouter_model || '') : (state.userSettings.custom_model || ''));
        const modelKey = modelRaw ? `${limits.llmType}:${modelRaw}` : '';
        const sysTokens = ChatController.app.tokenEstimator(sysPrompt);

        // Per-tab artifact context (aligned with _computeLiveTokenBreakdown and truncated under budget)
        const canvasActive = !!(activeTab.artifact && (activeTab.isCanvasOpen || activeTab.canvasSessionActive || activeTab.includeCanvasInPrompt === true));
        if (canvasActive && activeTab.includeCanvasInPrompt !== false) {
            const art = activeTab.artifact;
            let artCode = String(art.code || '');
            const preCanvasBudget = TokenUtils.computeContextBudget({
                llmType: limits.llmType,
                tokenLimit: limits.tokenLimit,
                maxOutputTokens: limits.maxOutputTokens,
                systemTokens: sysTokens,
                currentMsgTokens: ChatController.app.tokenEstimator(toSend)
            }).availableInput;
            const maxCanvasTokens = Math.max(512, preCanvasBudget - sysTokens - ChatController.app.tokenEstimator(toSend) - 512);
            if (ChatController.app.tokenEstimator(artCode) > maxCanvasTokens) {
                artCode = TokenUtils.truncateToTokenBudget(artCode, maxCanvasTokens, modelKey);
            }
            toSend = `[CURRENT_CANVAS_ARTIFACT type="${art.type}" title="${art.title}"]\n${artCode}\n[/CURRENT_CANVAS_ARTIFACT]\n\nUser request:\n${toSend}`;
        }

        if (attachments && attachments.length > 0) {
            let attachmentPayload = "";
            attachments.forEach(file => {
                attachmentPayload += `[ATTACHED_FILE: ${file.name}]\n${file.content}\n[/ATTACHED_FILE]\n`;
            });
            const preFilesBudget = TokenUtils.computeContextBudget({
                llmType: limits.llmType,
                tokenLimit: limits.tokenLimit,
                maxOutputTokens: limits.maxOutputTokens,
                systemTokens: sysTokens,
                currentMsgTokens: ChatController.app.tokenEstimator(toSend)
            }).availableInput;
            const availForFiles = Math.max(
                256,
                preFilesBudget - sysTokens - ChatController.app.tokenEstimator(toSend) - 256
            );
            if (ChatController.app.tokenEstimator(attachmentPayload) > availForFiles) {
                attachmentPayload = TokenUtils.truncateToTokenBudget(attachmentPayload, availForFiles, modelKey);
                const t = state.translations || {};
                UI.showToast(t.toast_file_clipped_context || 'Вложения обрезаны под текущий лимит контекста. Для больших файлов выберите пресет 128K / 1M+ в Настройках.', 'scissors');
            }
            toSend = `${attachmentPayload}\n${toSend}`;
        }

        const allMessages = activeTab.isPrivate ? activeTab.messages : DB.getMessages(targetChatId);
        const history = ChatController.app.buildContextHistory(
            allMessages.slice(0, -1),
            sysTokens,
            ChatController.app.tokenEstimator(toSend),
            limits.tokenLimit,
            limits.maxOutputTokens
        );

        const { raw, isRefusal, truncated, partialOnStop } = await ChatController._executeStreamingCall({
            targetChatId,
            activeTab,
            history,
            toSend,
            sysPrompt,
            sysMode,
            controller
        });

        if (raw === null) return;

        if (partialOnStop) {
            // Stopped mid-stream: never run mutating side-effect triggers on half-generated output
            const cleanedPartial = Triggers.withShieldedBlocks(String(raw), (s) => {
                const ex = Triggers.extractSuggestions(s);
                const mt = Triggers.extractMoodAndReaction ? Triggers.extractMoodAndReaction(ex.cleanResponse) : { cleanResponse: ex.cleanResponse };
                return mt.cleanResponse
                    .replace(/\[\[\s*(?:MEMORY|TASK|FIT|TOOL)\s*:[\s\S]*?(?:\]\]|$)/gi, '')
                    .replace(/\[\[\s*ARU_ARTIFACT[\s\S]*$/gi, '')
                    .replace(/\[\[[^\]]*$/g, '')
                    .trim();
            });
            const finalHtml = UI.parseMarkdownWithMath(cleanedPartial || '…');
            let modelMsgId = null;
            if (!activeTab.isPrivate) {
                modelMsgId = DB.saveMessage(targetChatId, 'model', finalHtml, '', 1);
            } else {
                activeTab.messages.push({ role: 'model', content: finalHtml, emotion: '', isHTML: true });
            }
            if (targetChatId === state.currentChatId) {
                UI.hideTyping();
                UI.showToast(state.translations?.btn_stop || 'Generation stopped', 'square');
                UI.appendMessage({
                    role: 'model',
                    content: finalHtml,
                    emotion: '',
                    isHTML: true,
                    id: modelMsgId,
                    truncated: true
                });
            }
            return;
        }

        let extracted = { cleanResponse: raw, suggestions: [] };
        let metaTags = { cleanResponse: raw, llmMood: '', llmReaction: '' };
        const triggerOpts = activeTab.isSearchEnabled ? { untrustedExternal: true } : {};
        const afterSideEffects = await Triggers.withShieldedBlocks(raw, async (shielded) => {
            extracted = Triggers.extractSuggestions(shielded);
            metaTags = Triggers.extractMoodAndReaction ? Triggers.extractMoodAndReaction(extracted.cleanResponse) : { cleanResponse: extracted.cleanResponse, llmMood: '', llmReaction: '' };
            const rMem = await Triggers.processResponseForMemory(metaTags.cleanResponse, activeTab.isPrivate, triggerOpts);
            const rTask = await Triggers.processResponseForTasks(rMem, activeTab.isPrivate, triggerOpts);
            return await Triggers.processResponseForFitCare(rTask, activeTab.isPrivate, null, triggerOpts);
        });
        const emotion = Heuristics.determineEmotion(afterSideEffects, { userText: text, llmMood: metaTags.llmMood });

        // Validate optional messenger reaction on the user's message
        const prevUserMsgs = allMessages.filter(m => m.role === 'user');
        const prevUserMsg = prevUserMsgs.length >= 2 ? prevUserMsgs[prevUserMsgs.length - 2] : null;
        const lastUserHadReaction = Boolean(prevUserMsg && prevUserMsg.reaction);
        const validReaction = (!isRefusal && Heuristics.validateReaction)
            ? Heuristics.validateReaction(metaTags.llmReaction, afterSideEffects, text, { lastUserHadReaction })
            : '';

        if (validReaction) {
            if (!activeTab.isPrivate && userMsgId) {
                DB.setMessageReaction?.(userMsgId, validReaction);
            } else if (activeTab.isPrivate) {
                const lastU = prevUserMsgs[prevUserMsgs.length - 1];
                if (lastU) lastU.reaction = validReaction;
            }
            if (targetChatId === state.currentChatId) {
                UI.setUserMessageReaction?.(userMsgId, validReaction, { isPrivateLast: activeTab.isPrivate });
            }
        }

        const artifactsProcessed = await Triggers.processResponseForArtifacts(afterSideEffects, targetChatId, activeTab.isPrivate, text);
        const finalHtml = await Triggers.processResponseForTools(UI.parseMarkdownWithMath(artifactsProcessed), { skipFallback: isRefusal, userText: text });
        if (controller.signal.aborted && !partialOnStop) throw new DOMException('Aborted', 'AbortError');

        let modelMsgId = null;
        if (!activeTab.isPrivate) {
            modelMsgId = DB.saveMessage(targetChatId, 'model', finalHtml, emotion, 1);
            if (Heuristics._lifeState) Heuristics._lifeState.absenceAnnounced = true;
            try { Heuristics.touchActivity?.(); } catch (_) {}
            Promise.resolve().then(() => DB.indexChatAndChapters?.(targetChatId, ChatController.app?.semanticCore || window.semanticCore)).catch(() => {});
        } else {
            activeTab.messages.push({ role: 'model', content: finalHtml, emotion: emotion, isHTML: true });
            if (Heuristics._lifeState) Heuristics._lifeState.absenceAnnounced = true;
            try { Heuristics.touchActivity?.(); } catch (_) {}
        }

        if (targetChatId === state.currentChatId) {
            UI.hideTyping();
            UI.appendMessage({
                role: 'model',
                content: finalHtml,
                emotion: emotion,
                isHTML: true,
                id: modelMsgId,
                suggestions: extracted.suggestions,
                truncated: !!truncated
            });
        }
    },

    regenerateLastMessage: async () => {
        const targetChatId = state.currentChatId;
        const activeTab = state.tabs.find(t => t.chatId == targetChatId);
        if (!activeTab || activeTab.type === 'plugin' || activeTab.isSending) return;

        const allMessages = activeTab.isPrivate
            ? [...(activeTab.messages || [])]
            : DB.getMessages(targetChatId);

        const container = UI.container || document.getElementById('messages-container');
        let lastUserMsg = null;

        if (allMessages.length >= 2 && allMessages[allMessages.length - 1].role === 'model' && allMessages[allMessages.length - 2].role === 'user') {
            const lastModelMsg = allMessages[allMessages.length - 1];
            lastUserMsg = allMessages[allMessages.length - 2];

            if (!activeTab.isPrivate) {
                DB.deleteMessage(lastModelMsg.id);
                if (Chapters._open) Chapters.render();
            } else {
                activeTab.messages.pop();
            }

            if (container) {
                container.querySelectorAll(':scope > [data-msg-error="1"]').forEach(el => el.remove());
                if (lastModelMsg.id !== undefined && lastModelMsg.id !== null) {
                    const targetEl = container.querySelector(`:scope > [data-msg-id="${lastModelMsg.id}"]`);
                    if (targetEl) targetEl.remove();
                } else {
                    const modelEls = container.querySelectorAll(':scope > [data-msg-role="model"]');
                    if (modelEls.length > 0) modelEls[modelEls.length - 1].remove();
                }
            }
        } else if (allMessages.length >= 1 && allMessages[allMessages.length - 1].role === 'user' && container && container.querySelector(':scope > [data-msg-error="1"]')) {
            lastUserMsg = allMessages[allMessages.length - 1];
            container.querySelectorAll(':scope > [data-msg-error="1"]').forEach(el => el.remove());
        } else {
            return;
        }

        UI.syncLastRegenerateButton();
        ChatController.syncComposerContextBar();

        let text = String(lastUserMsg.content || '');
        if (lastUserMsg.is_html || lastUserMsg.isHTML) {
            try {
                const tmp = document.createElement('div');
                tmp.innerHTML = text;
                text = (tmp.innerText || tmp.textContent || '').trim();
            } catch (_) {}
        }

        const controller = new AbortController();
        activeTab.abortController = controller;
        activeTab.isSending = true;
        UI.setComposerSending(true);
        ChatController.renderTabs();

        try {
            const { prompt: sysPrompt, mode: sysMode } = ChatController.app.updateSystemPrompt(activeTab, { userText: text });

            const safetyHit = Safety.checkInput(text);
            if (safetyHit) {
                const refusal = Safety.getRefusal(safetyHit);
                let refusalMsgId = null;
                if (!activeTab.isPrivate) {
                    refusalMsgId = DB.saveMessage(targetChatId, 'model', refusal, '', 1);
                } else {
                    activeTab.messages.push({ role: 'model', content: refusal, emotion: '', isHTML: true });
                }
                if (targetChatId === state.currentChatId) {
                    UI.appendMessage({ role: 'model', content: refusal, emotion: '', isHTML: true, id: refusalMsgId });
                }
                return;
            }

            if (!activeTab.isPrivate && lastUserMsg && lastUserMsg.id) {
                DB.setMessageReaction?.(lastUserMsg.id, '');
            } else if (activeTab.isPrivate && lastUserMsg) {
                lastUserMsg.reaction = '';
            }
            if (lastUserMsg) UI.setUserMessageReaction?.(lastUserMsg.id, '', { isPrivateLast: activeTab.isPrivate });

            await ChatController._generateAndAppendReply({
                targetChatId,
                activeTab,
                text,
                attachments: [],
                sysPrompt,
                sysMode,
                controller,
                userMsgId: lastUserMsg ? lastUserMsg.id : null
            });
        } catch (err) {
            const aborted = controller.signal.aborted;
            if (targetChatId === state.currentChatId) {
                UI.hideTyping();
                if (aborted) {
                    UI.showToast(state.translations?.btn_stop || 'Generation stopped', 'square');
                } else {
                    ChatController._renderChatError(err);
                }
            }
            if (aborted) console.info('Generation stopped by the user');
            else console.error(err);
        } finally {
            activeTab.isSending = false;
            activeTab.abortController = null;
            const currentTab = state.tabs.find(t => t.chatId == state.currentChatId);
            UI.setComposerSending(!!(currentTab && currentTab.isSending));
            ChatController.renderTabs();
            ChatController.syncComposerContextBar();
        }
    },

    _formatStreamingPreview: (rawText) => {
        let preview = String(rawText || '');
        const t = state.translations || {};
        const artBanner = (title) => {
            const label = UI.escapeHTML((t.streaming_artifact_building || 'Создаю артефакт для Холста: {title}…').replace('{title}', title || 'Canvas'));
            return `\n\n> 🎨 **${label}**\n\n`;
        };
        preview = preview.replace(
            /\[\[\s*ARU_ARTIFACT([^\]]*)\]\]([\s\S]*?)(?:\[\[?\s*\/ARU_ARTIFACT\s*\]?\]|$)/gi,
            (_, attrs) => {
                const m = /title\s*=\s*(?:"([^"]*)"|'([^']*)'|&quot;([\s\S]*?)&quot;|([^\s\]]+))/i.exec(attrs || '');
                const title = m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? 'Canvas') : 'Canvas';
                return artBanner(title);
            }
        );
        preview = preview
            .replace(/\[\[\s*MEMORY:[\s\S]*?(?:\]\]|$)/gi, '')
            .replace(/\[\[\s*(?:MOOD|REACT)\s*:[\s\S]*?(?:\]\]|$)/gi, '')
            .replace(/\[\[\s*(?:TASK|FIT|TOOL)\s*:[\s\S]*?(?:\]\]|$)/gi, '')
            .replace(/\[\[\s*ARU_SUGGESTIONS[\s\S]*?(?:\/\s*ARU_SUGGESTIONS\s*\]\]|$)/gi, '')
            .replace(/\[\[[^\]]*$/g, '');
        return UI.parseMarkdownWithMath(preview.trim() || '…');
    },

    _executeStreamingCall: async ({ targetChatId, activeTab = null, history, toSend, sysPrompt, sysMode, controller }) => {
        const liveState = { text: '', streamView: targetChatId === state.currentChatId ? UI.createStreamingMessage() : null };
        if (activeTab) activeTab._liveStream = liveState;
        let streamedText = '';
        let safetyTripped = false;
        let lastPaintAt = 0;
        let paintTimer = null;
        let lastMeta = null;

        const paint = (force = false) => {
            if (targetChatId !== state.currentChatId) return;
            if (!liveState.streamView || (liveState.streamView.root.parentNode && !liveState.streamView.bodyEl.isConnected)) {
                liveState.streamView = UI.createStreamingMessage();
            }
            const now = Date.now();
            if (!force && now - lastPaintAt < 90) {
                if (!paintTimer) {
                    paintTimer = setTimeout(() => {
                        paintTimer = null;
                        paint(true);
                    }, 95);
                }
                return;
            }
            lastPaintAt = now;
            if (paintTimer) {
                clearTimeout(paintTimer);
                paintTimer = null;
            }
            const displayText = Safety.isChildMode()
                ? streamedText.slice(0, Math.max(0, streamedText.length - 140))
                : streamedText;
            liveState.streamView.update(ChatController._formatStreamingPreview(displayText));
        };

        try {
            let raw = await ChatController.app.llm.sendMessage(history, toSend, {
                signal: controller.signal,
                systemInstruction: sysPrompt,
                ageMode: sysMode,
                onMeta: (meta) => {
                    lastMeta = meta;
                    if (activeTab && meta && meta.model) {
                        activeTab.lastAnsweredModel = meta.model;
                        activeTab.lastAnsweredProvider = meta.provider || '';
                        activeTab.lastFallbackFrom = meta.fallbackFrom || '';
                    }
                    if (targetChatId === state.currentChatId) {
                        ChatController.syncComposerContextBar();
                    }
                },
                onFallback: ({ failedModel, nextModel }) => {
                    if (targetChatId !== state.currentChatId) return;
                    const t = state.translations || {};
                    const shortName = (m) => String(m || '').split('/').pop() || String(m || '');
                    const msg = (t.toast_model_fallback || 'Модель {from} недоступна, переключаюсь на {to}')
                        .replace('{from}', shortName(failedModel))
                        .replace('{to}', shortName(nextModel));
                    UI.showToast(msg, 'shuffle');
                },
                onStream: (accumulated) => {
                    streamedText = accumulated;
                    liveState.text = accumulated;
                    if (Safety.isChildMode() && Safety.checkOutput(streamedText)) {
                        safetyTripped = true;
                        try { controller.abort('safety_refusal'); } catch (_) {}
                        return;
                    }
                    paint(false);
                }
            });

            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            if (liveState.streamView) liveState.streamView.remove();
            if (activeTab) activeTab._liveStream = null;

            if (safetyTripped) {
                return { raw: Safety.getRefusal('output'), isRefusal: true, truncated: false, partialOnStop: false };
            }
            if (controller.signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }

            let isRefusal = false;
            if (raw == null) {
                if (Safety.isChildMode()) {
                    raw = Safety.getRefusal('output');
                    isRefusal = true;
                } else {
                    throw new Error('Empty response from LLM');
                }
            } else if (Safety.isChildMode() && Safety.checkOutput(raw)) {
                console.warn('Safety: model output filtered in child mode');
                raw = Safety.getRefusal('output');
                isRefusal = true;
            }

            const truncated = !!lastMeta?.truncated;
            return { raw, isRefusal, truncated, partialOnStop: false };
        } catch (err) {
            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            if (liveState.streamView) liveState.streamView.remove();
            if (activeTab) activeTab._liveStream = null;

            if (safetyTripped) {
                return { raw: Safety.getRefusal('output'), isRefusal: true, truncated: false, partialOnStop: false };
            }
            if (controller.signal.aborted && streamedText && streamedText.trim().length > 0) {
                if (Safety.isChildMode() && Safety.checkOutput(streamedText)) {
                    return { raw: Safety.getRefusal('output'), isRefusal: true, truncated: false, partialOnStop: true };
                }
                return { raw: streamedText, isRefusal: false, truncated: false, partialOnStop: true };
            }
            throw err;
        }
    },

    _renderChatError: (err) => {
        if (err && err.code === 'MISSING_API_KEY') {
            const notice = state.translations?.chat_no_ai_key_notice
                || 'ИИ-провайдер пока не настроен. Откройте Настройки - Общие, выберите провайдера и укажите API-ключ (или адрес локального сервера), чтобы начать общение.';
            UI.appendMessage({ role: 'model', content: notice, emotion: 'normal', isError: true });
            return;
        }
        UI.appendMessage({ role: 'model', content: `**Error:** ${err.message}`, emotion: 'sad', isError: true });
    },

    stopGeneration: () => {
        const tab = state.tabs.find(t => t.chatId == state.currentChatId)
            || state.tabs.find(t => t.isSending);
        if (tab && tab.abortController) tab.abortController.abort();
    },

    discussNewsFromEl: (el) => {
        try {
            const parent = el.closest('[data-news-title]');
            if (!parent) return;
            const title = parent.dataset.newsTitle || '';
            const link = parent.dataset.newsLink ? decodeURIComponent(parent.dataset.newsLink) : '';
            const desc = parent.dataset.newsDesc || '';
            const full = parent.dataset.newsFull ? decodeURIComponent(parent.dataset.newsFull) : '';
            ChatController.discussNews(title, link, desc, full);
        } catch (e) {
            console.error('discussNewsFromEl failed', e);
        }
    },

    /**
     * Prepare prompt for discussing a news item and send it as a user message.
     */
    discussNews: async (title, link, desc, fullText, options = {}) => {
        if (window.Dashboard?.isOpen?.()) {
            window.Dashboard.close({ silent: true });
        }
        let targetChatId = (options && options.forceNewChat) ? null : state.currentChatId;
        if (!targetChatId) {
            const initialTitle = String(title || '').trim().slice(0, 40) || (state.translations?.sidebar_new_chat || 'New Chat');
            const id = DB.createChat(initialTitle);
            state.tabs.push({
                chatId: id,
                type: 'chat',
                title: String(title || '').slice(0, 20) || initialTitle,
                artifact: null,
                isSending: false,
                isPrivate: false,
                isCanvasOpen: false,
                attachments: [],
                isSearchEnabled: false
            });
            ChatController.app.loadChatsList?.();
            await ChatController.switchTab(state.tabs.length - 1);
            targetChatId = id;
        }

        const activeTab = state.tabs.find(t => t.chatId == targetChatId);
        if (!activeTab || activeTab.isSending) return;
        const controller = new AbortController();
        activeTab.abortController = controller;

        const cleanFull = (fullText || desc || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const visibleText = `#### [${title}](${link})\n\n${cleanFull}`;
        const payload = `[[NEWS_FULL]]\n${cleanFull}\n[[/NEWS_FULL]]\n${title}`;
        const isPrivate = !!activeTab.isPrivate;
        try { Heuristics.evaluateLifeEvents?.({ skipPersist: true }); } catch (_) {}
        let newsMsgId = null;
        if (isPrivate) {
            activeTab.messages.push({ role: 'user', content: visibleText });
        } else {
            newsMsgId = DB.saveMessage(targetChatId, 'user', visibleText);
        }
        if (targetChatId === state.currentChatId) UI.appendMessage({ role: 'user', content: visibleText, id: newsMsgId });

        activeTab.isSending = true;
        UI.setComposerSending(true);
        ChatController.renderTabs();

        try {
            const safetyHit = Safety.checkInput(`${title}\n${cleanFull}`);
            if (safetyHit) {
                const refusal = Safety.getRefusal(safetyHit);
                let refusalMsgId = null;
                if (isPrivate) {
                    activeTab.messages.push({ role: 'model', content: refusal, emotion: '', isHTML: true });
                } else {
                    refusalMsgId = DB.saveMessage(targetChatId, 'model', refusal, '', 1);
                }
                if (targetChatId === state.currentChatId) {
                    UI.appendMessage({ role: 'model', content: refusal, emotion: '', isHTML: true, id: refusalMsgId });
                }
                return;
            }

            const { prompt: sysPrompt, mode: sysMode } = ChatController.app.updateSystemPrompt(activeTab, { userText: text });

            if (targetChatId === state.currentChatId) UI.showTyping();
            const langNames = { ru: 'Russian', kk: 'Kazakh', en: 'English' };
            const replyLang = langNames[state.lang] || 'Russian';
            const discussNote = `[SYSTEM: The user wants to DISCUSS this news item with you. Give YOUR OWN take: what stands out, why it matters, your opinion and mood. Do NOT just retell or summarize the article. Reply in ${replyLang}.]`;
            let toSend = `${discussNote}\n\n${payload}`;
            const context = await Triggers.getRelevantContext(title, isPrivate ? null : targetChatId);
            if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            if (context) toSend = `[SYSTEM_MEMORY_CONTEXT]\n${context}\n[/SYSTEM_MEMORY_CONTEXT]\n\nUser: ${toSend}`;

            const allMessages = isPrivate ? activeTab.messages : DB.getMessages(targetChatId);
            const limits = TokenUtils.resolveEffectiveLimits(state.userSettings);
            const history = ChatController.app.buildContextHistory(
                allMessages.slice(0, -1),
                ChatController.app.tokenEstimator(sysPrompt),
                ChatController.app.tokenEstimator(toSend),
                limits.tokenLimit,
                limits.maxOutputTokens
            );
            const { raw, isRefusal, truncated, partialOnStop } = await ChatController._executeStreamingCall({
                targetChatId,
                activeTab,
                history,
                toSend,
                sysPrompt,
                sysMode,
                controller
            });

            if (raw === null) return;

            if (partialOnStop) {
                const cleanedPartial = Triggers.withShieldedBlocks(String(raw), (s) => {
                    const ex = Triggers.extractSuggestions(s);
                    const mt = Triggers.extractMoodAndReaction ? Triggers.extractMoodAndReaction(ex.cleanResponse) : { cleanResponse: ex.cleanResponse };
                    return mt.cleanResponse
                        .replace(/\[\[\s*(?:MEMORY|TASK|FIT|TOOL)\s*:[\s\S]*?(?:\]\]|$)/gi, '')
                        .replace(/\[\[\s*ARU_ARTIFACT[\s\S]*$/gi, '')
                        .replace(/\[\[[^\]]*$/g, '')
                        .trim();
                });
                const finalHtml = UI.parseMarkdownWithMath(cleanedPartial || '…');
                let newsModelMsgId = null;
                if (isPrivate) activeTab.messages.push({ role: 'model', content: finalHtml, emotion: '', isHTML: true });
                else newsModelMsgId = DB.saveMessage(targetChatId, 'model', finalHtml, '', 1);
                if (targetChatId === state.currentChatId) {
                    UI.hideTyping();
                    UI.showToast(state.translations?.btn_stop || 'Generation stopped', 'square');
                    UI.appendMessage({ role: 'model', content: finalHtml, emotion: '', isHTML: true, id: newsModelMsgId, truncated: true });
                }
                return;
            }

            let extracted = { cleanResponse: raw, suggestions: [] };
            let metaTags = { cleanResponse: raw, llmMood: '', llmReaction: '' };
            const triggerOpts = { untrustedExternal: true };
            const afterSideEffects = await Triggers.withShieldedBlocks(raw, async (shielded) => {
                extracted = Triggers.extractSuggestions(shielded);
                metaTags = Triggers.extractMoodAndReaction ? Triggers.extractMoodAndReaction(extracted.cleanResponse) : { cleanResponse: extracted.cleanResponse, llmMood: '', llmReaction: '' };
                const rMem = await Triggers.processResponseForMemory(metaTags.cleanResponse, isPrivate, triggerOpts);
                const rTask = await Triggers.processResponseForTasks(rMem, isPrivate, triggerOpts);
                return await Triggers.processResponseForFitCare(rTask, isPrivate, null, triggerOpts);
            });
            const emotion = Heuristics.determineEmotion(afterSideEffects, { userText: payload, llmMood: metaTags.llmMood });
            const prevNewsUsers = allMessages.filter(m => m.role === 'user');
            const prevNewsUser = prevNewsUsers.length >= 2 ? prevNewsUsers[prevNewsUsers.length - 2] : null;
            const newsReaction = (!isRefusal && Heuristics.validateReaction)
                ? Heuristics.validateReaction(metaTags.llmReaction, afterSideEffects, payload, { lastUserHadReaction: Boolean(prevNewsUser && prevNewsUser.reaction) })
                : '';
            if (newsReaction) {
                if (!isPrivate && newsMsgId) DB.setMessageReaction?.(newsMsgId, newsReaction);
                else if (isPrivate) {
                    const lastU = prevNewsUsers[prevNewsUsers.length - 1];
                    if (lastU) lastU.reaction = newsReaction;
                }
                if (targetChatId === state.currentChatId) {
                    UI.setUserMessageReaction?.(newsMsgId, newsReaction, { isPrivateLast: isPrivate });
                }
            }
            const artifactsProcessed = await Triggers.processResponseForArtifacts(afterSideEffects, targetChatId, isPrivate, title);
            const finalHtml = await Triggers.processResponseForTools(UI.parseMarkdownWithMath(artifactsProcessed), { skipFallback: isRefusal, userText: title });
            if (controller.signal.aborted && !partialOnStop) throw new DOMException('Aborted', 'AbortError');

            let newsModelMsgId = null;
            if (isPrivate) {
                activeTab.messages.push({ role: 'model', content: finalHtml, emotion: emotion, isHTML: true });
                if (Heuristics._lifeState) Heuristics._lifeState.absenceAnnounced = true;
                try { Heuristics.touchActivity?.(); } catch (_) {}
            } else {
                newsModelMsgId = DB.saveMessage(targetChatId, 'model', finalHtml, emotion, 1);
                if (Heuristics._lifeState) Heuristics._lifeState.absenceAnnounced = true;
                try { Heuristics.touchActivity?.(); } catch (_) {}
                Promise.resolve().then(() => DB.indexChatAndChapters?.(targetChatId, ChatController.app?.semanticCore || window.semanticCore)).catch(() => {});
            }
            if (targetChatId === state.currentChatId) {
                UI.hideTyping();
                UI.appendMessage({
                    role: 'model',
                    content: finalHtml,
                    emotion: emotion,
                    isHTML: true,
                    id: newsModelMsgId,
                    suggestions: extracted.suggestions,
                    truncated: !!truncated
                });
            }
        } catch (err) {
            const aborted = controller.signal.aborted;
            if (targetChatId === state.currentChatId) {
                UI.hideTyping();
                if (aborted) {
                    UI.showToast(state.translations?.btn_stop || 'Generation stopped', 'square');
                } else {
                    ChatController._renderChatError(err);
                }
            }
            if (aborted) console.info('Generation stopped by the user');
            else console.error(err);
        } finally {
            activeTab.isSending = false;
            activeTab.abortController = null;
            // Another tab may still be generating; mirror the active tab only.
            const currentTab = state.tabs.find(t => t.chatId == state.currentChatId);
            UI.setComposerSending(!!(currentTab && currentTab.isSending));
            ChatController.renderTabs();
            ChatController.syncComposerContextBar();
        }
    },
    searchChats: (query) => {
        ChatController._applyChatSearchFilter(query);
    },

    _applyChatSearchFilter: (query) => {
        const input = document.getElementById('chat-search');
        const q = ((query !== undefined ? query : (input ? input.value : '')) || '').toLowerCase().trim();
        const list = document.getElementById('chat-list');
        if (!list) return;

        list.querySelectorAll(':scope > .chat-item').forEach(el => {
            const title = (el.querySelector('span')?.innerText || '').toLowerCase();
            const match = !q || title.includes(q);
            el.classList.toggle('hidden', !match);
            el.classList.toggle('flex', match);
        });

        document.querySelectorAll('.folder-block').forEach(block => {
            const folderTitle = (block.querySelector('.folder-title')?.innerText || '').toLowerCase();
            const folderMatch = !!q && folderTitle.includes(q);
            let visibleChildren = 0;
            block.querySelectorAll('.folder-children > .chat-item').forEach(el => {
                const title = (el.querySelector('span')?.innerText || '').toLowerCase();
                const match = !q || folderMatch || title.includes(q);
                el.classList.toggle('hidden', !match);
                el.classList.toggle('flex', match);
                if (match) visibleChildren++;
            });
            block.classList.toggle('hidden', !!q && !folderMatch && visibleChildren === 0);
        });

        document.querySelectorAll('.folder-children').forEach(box => {
            if (q) box.classList.remove('hidden');
            else box.classList.toggle('hidden', ChatController.isFolderCollapsed(box.dataset.folderId));
        });
    },
};

if (typeof window !== 'undefined') {
    window.ChatController = ChatController;
}
