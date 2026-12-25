/*
---ARU-LAB.SPACE---ALMATY---2026---
Settings controller handling application configurations, interface preferences, and user profile management.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState as state } from './aruState.js';
import { DB } from './db.js';
import { RemoteStorage, RemoteAdapters } from './remoteStorage.js';
import { Auth } from './auth.js';
import { UI } from './ui.js';
import { semanticCore, LITE_SEMANTIC_MODEL, MULTILINGUAL_SEMANTIC_MODEL } from './semantics.js';
import {
    TokenUtils,
    CONTEXT_PRESETS,
    KNOWN_MODELS,
    MIN_CONTEXT_TOKENS,
    MAX_CONTEXT_TOKENS,
    MIN_OUTPUT_TOKENS,
    MAX_OUTPUT_TOKENS
} from './tokenUtils.js';
import { LLMClient } from './llm.js';
import { Network } from './network.js';

const esc = (value) => UI.escapeHTML(String(value ?? ''));

export const SettingsController = {
    app: null,
    _storageProvider: 'gdrive',
    _isDirty: false,
    _escHandler: null,
    _probedModels: { gemini: null, openrouter: null, custom: null },
    _modelPicker: null,
    init(appInstance) {
        SettingsController.app = appInstance;
    },

    switchTab: (tabName) => {
        const scope = document.getElementById('settings-dialog') || document;
        scope.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
        const target = document.getElementById(`tab-${tabName}`);
        if (target) target.classList.remove('hidden');

        scope.querySelectorAll('.settings-tab').forEach(el => {
            const active = el.dataset.tab === tabName;
            el.classList.toggle('is-active', active);
            el.setAttribute('aria-selected', active ? 'true' : 'false');
            // Legacy classes kept for DesktopMode's adopted copy of the dialog.
            el.classList.toggle('border-aru-500', active);
            el.classList.toggle('border-transparent', !active);
            el.classList.toggle('text-aru-600', active);
            el.classList.toggle('text-gray-500', !active);
        });

        const body = scope.querySelector('.settings-body');
        if (body) body.scrollTop = 0;

        const nav = scope.querySelector('.settings-tabs');
        const activeBtn = scope.querySelector('.settings-tab.is-active');
        if (nav && activeBtn && nav.scrollWidth > nav.clientWidth) {
            nav.scrollTo({ left: activeBtn.offsetLeft - (nav.clientWidth - activeBtn.offsetWidth) / 2, behavior: 'smooth' });
        }

        if (tabName === 'general') SettingsController.updateTokenBudgetPreview();
        if (tabName === 'storage') SettingsController.renderStorageTab();
        if (tabName === 'state') SettingsController.renderStateTab();
        SettingsController.closeModelPicker();
    },

    updateProviderParams: () => {
        SettingsController.closeModelPicker();
        const typeSelect = document.getElementById('inp-llm-type');
        if (!typeSelect) return;
        const type = typeSelect.value;
        const geminiBlock = document.getElementById('params-gemini');
        const orBlock = document.getElementById('params-openrouter');
        const customBlock = document.getElementById('params-custom');

        if (geminiBlock) geminiBlock.classList.toggle('hidden', type !== 'gemini');
        if (orBlock) orBlock.classList.toggle('hidden', type !== 'openrouter');
        if (customBlock) customBlock.classList.toggle('hidden', type !== 'custom');

        const tokenLimitInput = document.getElementById('inp-token-limit');
        if (tokenLimitInput && tokenLimitInput.dataset.userEdited !== 'true') {
            tokenLimitInput.value = type === 'custom' ? 8192 : 32768;
        }
        const maxOutInput = document.getElementById('inp-max-output');
        if (maxOutInput && maxOutInput.dataset.userEdited !== 'true') {
            maxOutInput.value = type === 'custom' ? 2048 : 8192;
        }
        SettingsController.updateTokenBudgetPreview();
    },

    applyContextPreset: (presetId) => {
        const preset = CONTEXT_PRESETS[presetId];
        if (!preset) return;
        const ctxEl = document.getElementById('inp-token-limit');
        const outEl = document.getElementById('inp-max-output');
        if (ctxEl) {
            ctxEl.value = String(preset.context);
            ctxEl.dataset.userEdited = 'true';
        }
        if (outEl) {
            outEl.value = String(preset.output);
            outEl.dataset.userEdited = 'true';
        }
        SettingsController._isDirty = true;
        SettingsController.updateTokenBudgetPreview();
    },

    alignContextBudget: () => {
        const type = document.getElementById('inp-llm-type')?.value || state.userSettings.llm_type || 'gemini';
        const ctxEl = document.getElementById('inp-token-limit');
        const outEl = document.getElementById('inp-max-output');
        if (!ctxEl || !outEl) return;

        let ctx = parseInt(ctxEl.value, 10) || (type === 'custom' ? 8192 : 32768);
        if (type !== 'custom' && ctx < 32768) {
            ctx = 32768;
        }
        const safeOut = Math.min(8192, Math.max(MIN_OUTPUT_TOKENS, Math.floor(ctx * 0.25)));
        ctxEl.value = String(ctx);
        ctxEl.dataset.userEdited = 'true';
        outEl.value = String(safeOut);
        outEl.dataset.userEdited = 'true';
        SettingsController._isDirty = true;
        SettingsController.updateTokenBudgetPreview();
    },

    _currentModelForProvider: (type) => {
        if (type === 'gemini') return (document.getElementById('inp-gemini-model')?.value || '').trim();
        if (type === 'openrouter') return (document.getElementById('inp-openrouter-model')?.value || '').trim();
        return (document.getElementById('inp-custom-model')?.value || '').trim();
    },

    _fallbackRowHtml: (type, value = '', index = 0, total = 1, t = {}) => {
        const upDisabled = index <= 0 ? 'disabled' : '';
        const downDisabled = index >= total - 1 ? 'disabled' : '';
        const placeholder = esc(t.placeholder_fallback_model || 'Название резервной модели');
        const pickTitle = esc(t.btn_pick_model || 'Выбрать из списка');
        return `
            <div class="fallback-model-row flex items-center gap-1.5">
                <span class="fallback-order-badge w-5 h-5 shrink-0 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 text-[10px] font-bold flex items-center justify-center">${index + 1}</span>
                <div class="model-field-wrap flex-1 min-w-0 flex items-center gap-1">
                    <input type="text" list="dl-${type}-models" value="${esc(value)}" oninput="SettingsController._isDirty = true" placeholder="${placeholder}" class="fallback-model-input flex-1 min-w-0 p-2 rounded-xl text-xs outline-none">
                    <button type="button" onclick="SettingsController.toggleModelPicker('${type}', this)" class="settings-icon-btn w-8 h-8 shrink-0 flex items-center justify-center" title="${pickTitle}" aria-label="${pickTitle}">
                        <i data-lucide="chevron-down" class="w-3.5 h-3.5"></i>
                    </button>
                </div>
                <button type="button" data-fb-dir="-1" onclick="SettingsController.moveFallbackModelRow('${type}', this, -1)" ${upDisabled} class="settings-icon-btn w-7 h-7 shrink-0 disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center" aria-label="Move up">
                    <i data-lucide="arrow-up" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" data-fb-dir="1" onclick="SettingsController.moveFallbackModelRow('${type}', this, 1)" ${downDisabled} class="settings-icon-btn w-7 h-7 shrink-0 disabled:opacity-30 disabled:pointer-events-none flex items-center justify-center" aria-label="Move down">
                    <i data-lucide="arrow-down" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" onclick="SettingsController.removeFallbackModelRow('${type}', this)" class="settings-icon-btn w-7 h-7 shrink-0 hover:text-red-500 flex items-center justify-center" aria-label="Remove">
                    <i data-lucide="x" class="w-3.5 h-3.5"></i>
                </button>
            </div>`;
    },

    _getAvailableModelsForProvider: (type) => {
        const probed = SettingsController._probedModels[type];
        const source = (Array.isArray(probed) && probed.length > 0) ? probed : (KNOWN_MODELS[type] || []);
        const seen = new Set();
        const result = [];
        for (const item of source) {
            if (!item || !item.id) continue;
            if (!LLMClient.isTextChatModel(item, type)) continue;
            const key = String(item.id).toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            result.push({
                id: String(item.id),
                label: String(item.label || item.id),
                inputLimit: Number(item.inputLimit) || null
            });
        }
        return result;
    },

    closeModelPicker: () => {
        const existing = document.getElementById('settings-model-picker');
        if (existing) existing.remove();
        const st = SettingsController._modelPicker;
        if (st) {
            if (st.onOutsideClick) document.removeEventListener('mousedown', st.onOutsideClick, true);
            if (st.onScroll) window.removeEventListener('resize', st.onScroll);
            if (st.onBodyScroll && st.scrollHost) st.scrollHost.removeEventListener('scroll', st.onBodyScroll);
        }
        SettingsController._modelPicker = null;
    },

    toggleModelPicker: (type, triggerBtn) => {
        const wrap = triggerBtn?.closest?.('.model-field-wrap');
        const inputEl = wrap?.querySelector?.('input');
        if (!wrap || !inputEl) return;

        if (SettingsController._modelPicker && SettingsController._modelPicker.inputEl === inputEl) {
            SettingsController.closeModelPicker();
            return;
        }
        SettingsController.closeModelPicker();

        const t = state.translations || {};
        const models = SettingsController._getAvailableModelsForProvider(type);
        const currentVal = String(inputEl.value || '').trim().toLowerCase();

        const pop = document.createElement('div');
        pop.id = 'settings-model-picker';
        pop.className = 'fixed z-[130] bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl p-2 flex flex-col gap-2';
        pop.style.minWidth = '240px';
        pop.style.maxWidth = '420px';

        pop.innerHTML = `
            <div class="relative">
                <i data-lucide="search" class="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
                <input type="text" id="settings-model-picker-search" placeholder="${esc(t.model_picker_search || 'Поиск языковой модели...')}" class="w-full pl-8 pr-2.5 py-2 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-xs outline-none focus:border-aru-400 dark:text-gray-100">
            </div>
            <div id="settings-model-picker-list" class="flex-1 min-h-0 overflow-y-auto custom-scrollbar space-y-0.5"></div>`;

        document.body.appendChild(pop);

        const positionPicker = () => {
            const rect = wrap.getBoundingClientRect();
            const width = Math.min(Math.max(rect.width, 260), Math.min(520, window.innerWidth - 20));
            pop.style.width = `${width}px`;
            const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
            pop.style.left = `${left}px`;
            const spaceBelow = window.innerHeight - rect.bottom - 14;
            const spaceAbove = rect.top - 14;
            const openBelow = spaceBelow >= 280 || spaceBelow >= spaceAbove;
            const maxH = Math.max(150, Math.min(320, openBelow ? spaceBelow : spaceAbove));
            pop.style.maxHeight = `${maxH}px`;
            if (openBelow) {
                pop.style.top = `${Math.max(10, rect.bottom + 6)}px`;
                pop.style.bottom = 'auto';
            } else {
                pop.style.bottom = `${Math.max(10, window.innerHeight - rect.top + 6)}px`;
                pop.style.top = 'auto';
            }
        };

        const listEl = pop.querySelector('#settings-model-picker-list');
        const renderList = (query = '') => {
            const q = String(query || '').trim().toLowerCase();
            const filtered = q
                ? models.filter(m => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q))
                : models;
            if (filtered.length === 0) {
                listEl.innerHTML = `<div class="py-5 px-3 text-center text-[11px] text-gray-400">${esc(t.model_picker_empty || 'Подходящие языковые модели не найдены')}</div>`;
                return;
            }
            listEl.innerHTML = filtered.map(m => {
                const isSelected = m.id.toLowerCase() === currentVal;
                const rowCls = isSelected
                    ? 'bg-aru-50 dark:bg-aru-900/30 text-aru-700 dark:text-aru-300'
                    : 'hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200';
                const ctxBadge = m.inputLimit
                    ? `<span class="shrink-0 text-[10px] font-mono text-gray-400">${TokenUtils.formatCompactTokens(m.inputLimit)}</span>`
                    : '';
                const subLabel = m.label && m.label !== m.id
                    ? `<div class="text-[10px] text-gray-400 truncate">${esc(m.label)}</div>`
                    : '';
                return `
                    <button type="button" data-pick-model="${esc(m.id)}" class="w-full text-left px-2.5 py-2 rounded-xl transition flex items-center justify-between gap-2 ${rowCls}">
                        <div class="min-w-0 flex-1">
                            <div class="text-xs font-semibold truncate">${esc(m.id)}</div>
                            ${subLabel}
                        </div>
                        ${ctxBadge}
                    </button>`;
            }).join('');
        };

        renderList('');
        positionPicker();
        if (window.lucide) lucide.createIcons();

        listEl.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-pick-model]');
            if (!btn) return;
            inputEl.value = btn.dataset.pickModel || '';
            SettingsController._isDirty = true;
            if (inputEl.id && inputEl.id.startsWith('inp-')) {
                SettingsController.updateTokenBudgetPreview();
            }
            SettingsController.closeModelPicker();
            inputEl.focus();
        });

        const searchEl = pop.querySelector('#settings-model-picker-search');
        searchEl.addEventListener('input', () => renderList(searchEl.value));
        setTimeout(() => searchEl?.focus?.(), 20);

        const onOutsideClick = (e) => {
            if (pop.contains(e.target) || triggerBtn.contains(e.target)) return;
            SettingsController.closeModelPicker();
        };
        const scrollHost = document.querySelector('#settings-dialog .settings-body');
        const onBodyScroll = () => positionPicker();
        const onScroll = () => positionPicker();

        document.addEventListener('mousedown', onOutsideClick, true);
        window.addEventListener('resize', onScroll);
        if (scrollHost) scrollHost.addEventListener('scroll', onBodyScroll, { passive: true });

        SettingsController._modelPicker = { type, inputEl, triggerBtn, onOutsideClick, onScroll, onBodyScroll, scrollHost };
    },

    _renderFallbackModelsBlock: (type, rawFallbacks, t = {}) => {
        const list = LLMClient.parseModelList('', rawFallbacks).slice(0, 8);
        const rowsHtml = list.map((name, idx) => SettingsController._fallbackRowHtml(type, name, idx, list.length, t)).join('');
        return `
            <div class="pt-3 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <label class="text-[10px] font-bold text-gray-400 uppercase">${esc(t.label_fallback_models || 'Резервные модели (при сбое)')}</label>
                    <button type="button" onclick="SettingsController.addFallbackModelRow('${type}')" class="settings-icon-btn px-2.5 py-1 text-[11px] font-bold inline-flex items-center gap-1">
                        <i data-lucide="plus" class="w-3 h-3"></i>
                        <span>${esc(t.btn_add_fallback_model || 'Добавить')}</span>
                    </button>
                </div>
                <div id="fallback-models-list-${type}" class="space-y-2">${rowsHtml}</div>
                <p class="text-[10px] text-gray-400 leading-snug">${esc(t.hint_fallback_models || 'Если основная модель перегружена, не отвечает или вернула ошибку, Ару автоматически попробует следующую по списку.')}</p>
            </div>`;
    },

    _syncFallbackRowIndices: (type) => {
        const listEl = document.getElementById(`fallback-models-list-${type}`);
        if (!listEl) return;
        const rows = Array.from(listEl.querySelectorAll('.fallback-model-row'));
        rows.forEach((row, idx) => {
            const badge = row.querySelector('.fallback-order-badge');
            if (badge) badge.textContent = String(idx + 1);
            const upBtn = row.querySelector('[data-fb-dir="-1"]');
            const downBtn = row.querySelector('[data-fb-dir="1"]');
            if (upBtn) upBtn.disabled = idx <= 0;
            if (downBtn) downBtn.disabled = idx >= rows.length - 1;
        });
    },

    _collectFallbackModels: (type) => {
        const listEl = document.getElementById(`fallback-models-list-${type}`);
        if (!listEl) return '';
        const values = Array.from(listEl.querySelectorAll('.fallback-model-input')).map(el => el.value);
        return LLMClient.serializeFallbackModels(values);
    },

    addFallbackModelRow: (type, value = '') => {
        const listEl = document.getElementById(`fallback-models-list-${type}`);
        if (!listEl) return;
        const rows = listEl.querySelectorAll('.fallback-model-row');
        if (rows.length >= 8) return;
        const t = state.translations || {};
        listEl.insertAdjacentHTML('beforeend', SettingsController._fallbackRowHtml(type, value, rows.length, rows.length + 1, t));
        SettingsController._syncFallbackRowIndices(type);
        if (window.lucide) lucide.createIcons();
        SettingsController._isDirty = true;
        const inputs = listEl.querySelectorAll('.fallback-model-input');
        inputs[inputs.length - 1]?.focus?.();
    },

    moveFallbackModelRow: (type, btn, dir) => {
        const listEl = document.getElementById(`fallback-models-list-${type}`);
        const row = btn?.closest?.('.fallback-model-row');
        if (!listEl || !row) return;
        if (dir < 0 && row.previousElementSibling) {
            listEl.insertBefore(row, row.previousElementSibling);
        } else if (dir > 0 && row.nextElementSibling) {
            listEl.insertBefore(row.nextElementSibling, row);
        } else {
            return;
        }
        SettingsController._syncFallbackRowIndices(type);
        SettingsController._isDirty = true;
    },

    removeFallbackModelRow: (type, btn) => {
        const row = btn?.closest?.('.fallback-model-row');
        if (!row) return;
        row.remove();
        SettingsController._syncFallbackRowIndices(type);
        SettingsController._isDirty = true;
    },

    _findProbedPassport: (type, modelName) => {
        const probed = SettingsController._probedModels[type];
        const needle = String(modelName || '').trim().toLowerCase();
        if (Array.isArray(probed) && needle) {
            const match = probed.find(m => m.id.toLowerCase() === needle)
                || probed.find(m => needle.startsWith(m.id.toLowerCase()));
            if (match) return match;
        }
        return TokenUtils.getKnownModelInfo(type, modelName);
    },

    applyModelLimits: (inputLim, outputLim) => {
        const ctxEl = document.getElementById('inp-token-limit');
        const outEl = document.getElementById('inp-max-output');
        const type = document.getElementById('inp-llm-type')?.value || 'gemini';
        if (ctxEl && Number(inputLim) >= MIN_CONTEXT_TOKENS) {
            ctxEl.value = String(Math.min(MAX_CONTEXT_TOKENS, Math.round(Number(inputLim))));
            ctxEl.dataset.userEdited = 'true';
        }
        if (outEl && Number(outputLim) >= MIN_OUTPUT_TOKENS) {
            const safeMaxOut = Math.min(MAX_OUTPUT_TOKENS, Math.round(Number(outputLim)));
            const ctxNow = Number(ctxEl?.value) || 32768;
            outEl.value = String(type === 'gemini' ? safeMaxOut : Math.min(safeMaxOut, Math.floor(ctxNow * 0.4)));
            outEl.dataset.userEdited = 'true';
        }
        SettingsController._isDirty = true;
        SettingsController.updateTokenBudgetPreview();
        UI.showToast(state.translations?.toast_limits_applied || 'Лимиты модели применены', 'check-circle');
    },

    probeProviderModels: async (type) => {
        const t = state.translations || {};
        const statusEl = document.getElementById(`provider-probe-status-${type}`);
        if (!statusEl) return;

        statusEl.classList.remove('hidden');
        statusEl.innerHTML = `<div class="flex items-center gap-2 text-xs text-gray-500"><i data-lucide="loader-2" class="w-4 h-4 animate-spin text-aru-500"></i><span>${esc(t.probe_checking || 'Проверка подключения и загрузка моделей…')}</span></div>`;
        if (window.lucide) lucide.createIcons();

        try {
            let discovered = [];
            let rawCount = 0;
            if (type === 'gemini') {
                const key = (document.getElementById('inp-gemini-key')?.value || '').trim();
                if (!key) throw new Error(t.probe_need_key || 'Укажите API-ключ для проверки.');
                const res = await Network.fetch(LLMClient.resolveModelsEndpoint('', 'gemini'), {
                    method: 'GET',
                    headers: { 'x-goog-api-key': key },
                    timeoutMs: 20000
                }, 'cors_safe');
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const rawList = Array.isArray(data.models) ? data.models : [];
                rawCount = rawList.length;
                discovered = rawList
                    .filter(m => LLMClient.isTextChatModel(m, 'gemini'))
                    .map(m => ({
                        id: String(m.name || '').replace(/^models\//, ''),
                        label: m.displayName || String(m.name || '').replace(/^models\//, ''),
                        inputLimit: Number(m.inputTokenLimit) || null,
                        outputLimit: Number(m.outputTokenLimit) || null
                    }))
                    .filter(m => m.id);
            } else if (type === 'openrouter') {
                const key = (document.getElementById('inp-openrouter-key')?.value || '').trim();
                const headers = {};
                if (key) headers['Authorization'] = `Bearer ${key}`;
                const res = await Network.fetch(LLMClient.resolveModelsEndpoint('', 'openrouter'), {
                    method: 'GET',
                    headers,
                    timeoutMs: 20000
                }, 'cors_safe');
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const rawList = Array.isArray(data.data) ? data.data : [];
                rawCount = rawList.length;
                const textOnly = rawList.filter(m => LLMClient.isTextChatModel(m, 'openrouter'));
                discovered = textOnly.slice(0, 250).map(m => ({
                    id: m.id,
                    label: m.name || m.id,
                    inputLimit: Number(m.context_length) || null,
                    outputLimit: Number(m.top_provider?.max_completion_tokens) || 8192
                })).filter(m => m.id);
                var orSkipped = Math.max(0, rawCount - textOnly.length);
            } else {
                const rawUrl = (document.getElementById('inp-custom-url')?.value || '').trim();
                const key = (document.getElementById('inp-custom-key')?.value || '').trim();
                if (!rawUrl) throw new Error(t.probe_need_url || 'Укажите адрес локального сервера.');
                const modelsUrl = LLMClient.resolveModelsEndpoint(rawUrl, 'custom');
                const headers = {};
                if (key) headers['Authorization'] = `Bearer ${key}`;
                let res = await Network.fetch(modelsUrl, { method: 'GET', headers, timeoutMs: 12000 }, 'llm_api');
                if (!res.ok) {
                    const tagsUrl = modelsUrl.replace(/\/v1\/models$/i, '/api/tags');
                    if (tagsUrl !== modelsUrl) {
                        res = await Network.fetch(tagsUrl, { method: 'GET', headers, timeoutMs: 12000 }, 'llm_api');
                    }
                }
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const arr = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
                rawCount = arr.length;
                discovered = arr
                    .filter(m => LLMClient.isTextChatModel(m, 'custom'))
                    .map(m => ({
                        id: m.id || m.name || m.model,
                        label: m.id || m.name || m.model,
                        inputLimit: Number(m.context_length) || null,
                        outputLimit: null
                    })).filter(m => m.id);
            }

            const skippedCount = type === 'openrouter' ? orSkipped : Math.max(0, rawCount - discovered.length);
            SettingsController._probedModels[type] = discovered;
            const dl = document.getElementById(`dl-${type}-models`);
            if (dl && discovered.length > 0) {
                dl.innerHTML = discovered.map(m => `<option value="${esc(m.id)}">${esc(m.label)}${m.inputLimit ? ` (${TokenUtils.formatCompactTokens(m.inputLimit)})` : ''}</option>`).join('');
            }

            const curModel = SettingsController._currentModelForProvider(type);
            const passport = discovered.find(m => m.id.toLowerCase() === curModel.toLowerCase()) || discovered[0] || null;
            const countText = skippedCount > 0
                ? (t.probe_models_filtered || 'Языковых моделей: {n} (скрыто нетекстовых: {skipped})')
                    .replace('{n}', discovered.length)
                    .replace('{skipped}', skippedCount)
                : (t.probe_models_ok || 'Подключено! Найдено моделей: {n}').replace('{n}', discovered.length);
            let applyBtn = '';
            if (passport && passport.inputLimit) {
                const inFmt = passport.inputLimit.toLocaleString(state.lang || undefined);
                const outVal = passport.outputLimit || (type === 'custom' ? 2048 : 8192);
                const outFmt = outVal.toLocaleString(state.lang || undefined);
                applyBtn = `
                    <div class="mt-2 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-emerald-200/70 dark:border-emerald-800/40">
                        <span class="text-[11px] text-emerald-800 dark:text-emerald-200">
                            <b>${esc(passport.id)}</b>: ${inFmt} / ${outFmt}
                        </span>
                        <button type="button" onclick="SettingsController.applyModelLimits(${passport.inputLimit}, ${outVal})"
                            class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition">
                            ${esc(t.probe_apply_passport || 'Применить лимиты')}
                        </button>
                    </div>`;
            }

            statusEl.innerHTML = `
                <div class="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800/40 text-emerald-700 dark:text-emerald-300 text-xs">
                    <div class="flex items-center gap-2 font-semibold">
                        <i data-lucide="check-circle-2" class="w-4 h-4 shrink-0"></i>
                        <span>${esc(countText)}</span>
                    </div>
                    ${applyBtn}
                </div>`;
        } catch (err) {
            statusEl.innerHTML = `
                <div class="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
                    <i data-lucide="alert-circle" class="w-4 h-4 shrink-0 mt-0.5"></i>
                    <span>${esc(t.probe_models_err || 'Ошибка проверки:')} ${esc(err.message)}</span>
                </div>`;
        }
        if (window.lucide) lucide.createIcons();
    },

    updateTokenBudgetPreview: () => {
        const previewEl = document.getElementById('token-budget-preview');
        const tempBadge = document.getElementById('temp-safety-badge');
        const userMode = document.getElementById('inp-user-mode')?.value || state.userSettings.user_mode || 'adult';

        if (tempBadge) {
            const isCapped = userMode === 'child' || userMode === 'teen';
            tempBadge.classList.toggle('hidden', !isCapped);
        }

        const type = document.getElementById('inp-llm-type')?.value || state.userSettings.llm_type || 'gemini';
        const rawCtx = parseInt(document.getElementById('inp-token-limit')?.value, 10);
        const rawOut = parseInt(document.getElementById('inp-max-output')?.value, 10);
        const tokenLimit = Number.isFinite(rawCtx) && rawCtx > 0
            ? Math.max(MIN_CONTEXT_TOKENS, Math.min(MAX_CONTEXT_TOKENS, rawCtx))
            : (type === 'custom' ? 8192 : 32768);
        const maxOutputTokens = Number.isFinite(rawOut) && rawOut > 0
            ? Math.max(MIN_OUTPUT_TOKENS, Math.min(MAX_OUTPUT_TOKENS, rawOut))
            : (type === 'custom' ? 2048 : 8192);

        // Sync active preset pills
        const activePreset = TokenUtils.detectPresetId(tokenLimit, maxOutputTokens);
        document.querySelectorAll('[data-ctx-preset]').forEach(btn => {
            const isAct = btn.getAttribute('data-ctx-preset') === activePreset;
            btn.className = isAct
                ? 'settings-pill-btn is-active px-2.5 py-1.5 text-[11px] font-bold'
                : 'settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold';
        });

        if (!previewEl) return;

        const t = state.translations || {};
        const sysPrompt = SettingsController.app?.updateSystemPrompt?.().prompt || '';
        const sysTokens = TokenUtils.estimateTokens(sysPrompt);

        const activeTab = state.activeTabIndex >= 0 ? state.tabs[state.activeTabIndex] : null;
        const canvasTokens = (activeTab && activeTab.artifact && activeTab.includeCanvasInPrompt !== false)
            ? TokenUtils.estimateTokens(activeTab.artifact.code)
            : 0;

        const budget = TokenUtils.computeContextBudget({
            llmType: type,
            tokenLimit,
            maxOutputTokens,
            systemTokens: sysTokens,
            currentMsgTokens: canvasTokens,
            canvasTokens
        });

        const totalVisual = budget.sharedWindow ? budget.tokenLimit : (budget.tokenLimit + budget.maxOutputTokens);
        const rawPcts = {
            sys: (sysTokens / Math.max(1, totalVisual)) * 100,
            canvas: (canvasTokens / Math.max(1, totalVisual)) * 100,
            hist: (budget.historyBudget / Math.max(1, totalVisual)) * 100,
            out: ((budget.sharedWindow ? budget.outputReserve : budget.maxOutputTokens) / Math.max(1, totalVisual)) * 100
        };
        const minVis = (val, pct) => (val > 0 ? Math.max(pct, 1.8) : 0);
        const wSys = minVis(sysTokens, rawPcts.sys);
        const wCanvas = minVis(canvasTokens, rawPcts.canvas);
        const wOut = minVis(budget.maxOutputTokens, rawPcts.out);
        const wHist = Math.max(8, 100 - wSys - wCanvas - wOut);

        const fmt = (n) => Number(n || 0).toLocaleString(state.lang || undefined);
        const humanUnits = (t.budget_units_summary || '≈ {msgs} сообщений или ≈ {pages} стр. текста А4')
            .replace('{msgs}', fmt(budget.approxMessages))
            .replace('{pages}', fmt(budget.approxPagesA4));

        const outModeNote = budget.sharedWindow
            ? (t.budget_shared_window || 'резерв в общем окне')
            : (t.budget_independent_gemini || 'отдельный буфер ответа');

        const curModel = SettingsController._currentModelForProvider(type);
        const passport = SettingsController._findProbedPassport(type, curModel);
        let passportTip = '';
        if (passport && passport.inputLimit && passport.inputLimit !== tokenLimit) {
            const pIn = TokenUtils.formatCompactTokens(passport.inputLimit);
            const pOut = TokenUtils.formatCompactTokens(passport.outputLimit || 8192);
            const useLbl = (t.budget_passport_hint || 'Модель {m} поддерживает до {in} контекста / {out} ответа')
                .replace('{m}', esc(curModel || passport.id))
                .replace('{in}', pIn)
                .replace('{out}', pOut);
            passportTip = `
                <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border border-blue-100 dark:border-blue-800/40 rounded-xl px-3 py-2">
                    <span><i data-lucide="sparkles" class="w-3.5 h-3.5 inline mr-1"></i>${useLbl}</span>
                    <button type="button" onclick="SettingsController.applyModelLimits(${passport.inputLimit}, ${passport.outputLimit || 8192})" class="font-bold underline hover:no-underline">
                        ${esc(t.probe_apply_passport || 'Применить')}
                    </button>
                </div>`;
        }

        const starvedWarn = budget.isStarved ? `
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/40 rounded-xl px-3 py-2">
                <span class="flex items-center gap-1.5"><i data-lucide="alert-triangle" class="w-4 h-4 shrink-0"></i>${esc(t.budget_starved_warn || 'Слишком мало места для истории диалога — увеличьте контекст или уменьшите ответ.')}</span>
                <button type="button" onclick="SettingsController.alignContextBudget()" class="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-[10px]">
                    ${esc(t.budget_fix_btn || 'Выровнять')}
                </button>
            </div>` : '';

        previewEl.innerHTML = `
            <div class="settings-item p-3.5 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="text-[11px] font-bold text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
                        <i data-lucide="bar-chart-horizontal" class="w-3.5 h-3.5 text-aru-500"></i>
                        ${esc(t.budget_bar_title || 'Живой бюджет памяти на 1 запрос')}
                    </span>
                    <span class="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">${esc(humanUnits)}</span>
                </div>
                <div class="h-3 w-full rounded-full overflow-hidden flex bg-gray-100 dark:bg-gray-800 gap-0.5 p-0.5">
                    <div class="h-full bg-orange-500 rounded-l-full transition-all" style="width:${wSys.toFixed(2)}%" title="${esc(t.budget_sys_core || 'Системное ядро Ару')}: ${fmt(sysTokens)}"></div>
                    ${wCanvas > 0 ? `<div class="h-full bg-sky-500 transition-all" style="width:${wCanvas.toFixed(2)}%" title="${esc(t.budget_canvas || 'Холст')}: ${fmt(canvasTokens)}"></div>` : ''}
                    <div class="h-full bg-emerald-500 transition-all" style="width:${wHist.toFixed(2)}%" title="${esc(t.budget_history_free || 'Диалог и файлы')}: ${fmt(budget.historyBudget)}"></div>
                    <div class="h-full bg-violet-500 rounded-r-full transition-all" style="width:${wOut.toFixed(2)}%" title="${esc(t.budget_output_limit || 'Лимит ответа')}: ${fmt(budget.maxOutputTokens)}"></div>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                    <div class="flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
                        <span class="w-2 h-2 rounded-full bg-orange-500 shrink-0"></span>
                        <span class="truncate">${esc(t.budget_sys_core || 'Ядро Ару')}: <b>${fmt(sysTokens)}</b></span>
                    </div>
                    <div class="flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
                        <span class="w-2 h-2 rounded-full bg-sky-500 shrink-0"></span>
                        <span class="truncate">${esc(t.budget_canvas || 'Холст')}: <b>${fmt(canvasTokens)}</b></span>
                    </div>
                    <div class="flex items-center gap-1.5 text-gray-700 dark:text-gray-200">
                        <span class="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
                        <span class="truncate">${esc(t.budget_history_free || 'Диалог')}: <b>${fmt(budget.historyBudget)}</b></span>
                    </div>
                    <div class="flex items-center gap-1.5 text-gray-600 dark:text-gray-300" title="${esc(outModeNote)}">
                        <span class="w-2 h-2 rounded-full bg-violet-500 shrink-0"></span>
                        <span class="truncate">${esc(t.budget_output_limit || 'Ответ')}: <b>${fmt(budget.maxOutputTokens)}</b></span>
                    </div>
                </div>
                ${starvedWarn}
                ${passportTip}
            </div>`;
        if (window.lucide) lucide.createIcons();
    },

    _memoryFilter: 'all',

    _normalizeFactCat: (cat) => (String(cat || '').toLowerCase().trim() === 'current' ? 'current' : 'permanent'),

    _renderMemoryRows: () => {
        const tbody = document.getElementById('memory-table-body');
        if (!tbody) return;
        const t = state.translations || {};
        const filter = SettingsController._memoryFilter || 'all';
        const all = DB.getMemories();
        const rows = all.filter(m => filter === 'all' || SettingsController._normalizeFactCat(m.category) === filter);

        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="3" class="py-10 text-center text-gray-400 italic">${esc(t.empty_memory || 'У Ару пока нет записей в памяти.')}</td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map(m => {
            const cat = SettingsController._normalizeFactCat(m.category);
            const catLabel = cat === 'current'
                ? (t.memory_cat_current || 'Текущее')
                : (t.memory_cat_permanent || 'Постоянное');
            const catCls = cat === 'current'
                ? 'bg-sky-50 dark:bg-sky-900/30 text-sky-600 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                : 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
            const dtRaw = String(m.updated_at || m.created_at || '').slice(0, 10);
            return `
            <tr data-id="${m.id}">
                <td class="py-2.5 px-1 dark:text-gray-300 pr-3">
                    <div class="fact-content leading-snug">${esc(m.content)}</div>
                    ${dtRaw ? `<div class="text-[10px] text-gray-400 mt-0.5">${esc(dtRaw)}</div>` : ''}
                </td>
                <td class="py-2.5 px-1 whitespace-nowrap">
                    <button type="button" onclick="app.toggleMemoryCategory(${m.id}, this)" title="${esc(t.memory_cat_toggle_hint || 'Нажмите, чтобы переключить категорию')}" class="px-2 py-0.5 rounded-full text-[10px] font-semibold border transition hover:opacity-80 ${catCls}">
                        ${esc(catLabel)}
                    </button>
                </td>
                <td class="py-2.5 px-1 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <button onclick="app.editMemory(${m.id}, this)" class="p-1.5 text-gray-400 hover:text-aru-500 transition-colors">
                            <i data-lucide="edit-3" class="w-4 h-4"></i>
                        </button>
                        <button onclick="app.deleteMemory(${m.id}, this)" class="p-1.5 text-gray-400 hover:text-red-500 transition-colors">
                            <i data-lucide="trash-2" class="w-4 h-4"></i>
                        </button>
                    </div>
                </td>
            </tr>`;
        }).join('');
        if (window.lucide) lucide.createIcons();
    },

    filterMemories: (filter = 'all') => {
        SettingsController._memoryFilter = ['permanent', 'current'].includes(filter) ? filter : 'all';
        document.querySelectorAll('[data-mem-filter]').forEach((btn) => {
            const active = btn.dataset.memFilter === SettingsController._memoryFilter;
            btn.classList.toggle('is-active', active);
        });
        SettingsController._renderMemoryRows();
    },

    toggleMemoryCategory: (id) => {
        const row = DB.query("SELECT id, category FROM memory_facts WHERE id = ?", [id])[0];
        if (!row) return;
        const curr = SettingsController._normalizeFactCat(row.category);
        const next = curr === 'current' ? 'permanent' : 'current';
        DB.updateFactCategory(id, next);
        SettingsController._renderMemoryRows();
    },

    runMemoryRevision: async () => {
        const t = state.translations || {};
        const memories = DB.getMemories();
        if (!memories || memories.length < 2) {
            UI.showToast(t.memory_revision_need_more || 'Для ревизии нужно хотя бы 2 записи в памяти.', 'info');
            return;
        }
        const s = state.userSettings || {};
        const type = s.llm_type || 'gemini';
        const hasKey = (type === 'gemini' && !!String(s.gemini_key || '').trim())
            || (type === 'openrouter' && !!String(s.openrouter_key || '').trim())
            || (type === 'custom' && !!String(s.custom_url || '').trim());
        if (!hasKey || !SettingsController.app?.llm) {
            UI.showToast(t.chat_no_ai_key_notice || 'Сначала настройте ИИ-провайдера в Настройках.', 'key-round');
            return;
        }

        const btn = document.getElementById('btn-memory-revision');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.classList.add('opacity-70', 'pointer-events-none');
            btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> <span>${esc(t.memory_revision_running || 'Анализирую…')}</span>`;
            if (window.lucide) lucide.createIcons();
        }

        const llm = SettingsController.app.llm;
        try {
            const langNames = { ru: 'Russian', kk: 'Kazakh', en: 'English' };
            const outLang = langNames[state.lang] || 'Russian';
            const listJson = memories.slice(0, 120).map(m => ({
                id: m.id,
                category: SettingsController._normalizeFactCat(m.category),
                updated: String(m.updated_at || m.created_at || '').slice(0, 10),
                content: m.content
            }));
            const sysInstr = `You are a careful memory auditor for Aru AI. Return ONLY valid JSON with no markdown commentary outside the JSON object. Write "new_content" and "reason" in ${outLang}.`;
            const prompt = `Review these stored user memory facts (${listJson.length} items) to find duplicates, outdated/superseded facts, contradictory facts (keep newer info), or obvious wrong categories ("permanent" = name, family, allergies, core preferences, city; "current" = temporary projects, goals, habits, study topics).

Facts JSON:
${JSON.stringify(listJson)}

Return strictly this JSON structure:
{
  "actions": [
    {
      "type": "merge",
      "ids": [1, 2],
      "new_content": "Merged clear fact",
      "category": "permanent",
      "reason": "Short explanation"
    },
    {
      "type": "update",
      "id": 3,
      "new_content": "Updated fact",
      "category": "current",
      "reason": "Short explanation"
    },
    {
      "type": "delete",
      "id": 4,
      "reason": "Obsolete or contradicted by newer fact"
    }
  ]
}
If everything looks clean and no changes are needed, return {"actions": []}. Keep actions conservative and accurate.`;

            const raw = await llm.sendMessage([], prompt, {
                systemInstruction: sysInstr,
                temperature: 0.2,
                maxOutputTokens: 2048
            });
            const jsonMatch = String(raw || '').match(/\{[\s\S]*\}/);
            if (!jsonMatch) throw new Error('Invalid JSON response');
            const parsed = JSON.parse(jsonMatch[0]);
            const rawActions = Array.isArray(parsed?.actions) ? parsed.actions : [];

            const byId = new Map(memories.map(m => [Number(m.id), m]));
            const validActions = rawActions.filter((a) => {
                if (!a || typeof a !== 'object') return false;
                if (a.type === 'merge') {
                    const ids = Array.isArray(a.ids) ? a.ids.map(Number).filter(id => byId.has(id)) : [];
                    return ids.length >= 2 && String(a.new_content || '').trim().length > 0;
                }
                if (a.type === 'update') {
                    return byId.has(Number(a.id)) && String(a.new_content || '').trim().length > 0;
                }
                if (a.type === 'delete') {
                    return byId.has(Number(a.id));
                }
                return false;
            });

            if (validActions.length === 0) {
                UI.showToast(t.memory_revision_clean || 'Память в порядке - дублей и противоречий не найдено.', 'check-circle');
                return;
            }
            SettingsController._openMemoryRevisionModal(validActions, byId);
        } catch (e) {
            console.warn('Memory revision failed:', e);
            UI.showToast((t.memory_revision_error || 'Не удалось выполнить ревизию: ') + (e?.message || ''), 'alert-circle');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('opacity-70', 'pointer-events-none');
                btn.innerHTML = origHtml;
                if (window.lucide) lucide.createIcons();
            }
        }
    },

    _openMemoryRevisionModal: (actions, byId) => {
        const t = state.translations || {};
        document.getElementById('memory-revision-modal')?.remove();

        const typeLabels = {
            merge: t.memory_rev_merge || 'Объединить',
            update: t.memory_rev_update || 'Обновить',
            delete: t.memory_rev_delete || 'Удалить'
        };
        const typeColors = {
            merge: 'bg-violet-50 dark:bg-violet-900/30 text-violet-600 dark:text-violet-300',
            update: 'bg-sky-50 dark:bg-sky-900/30 text-sky-600 dark:text-sky-300',
            delete: 'bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-300'
        };

        const rowsHtml = actions.map((a, idx) => {
            let oldText = '';
            if (a.type === 'merge') {
                oldText = (a.ids || []).map(Number).filter(id => byId.has(id)).map(id => `• ${esc(byId.get(id).content)}`).join('<br>');
            } else {
                const orig = byId.get(Number(a.id));
                oldText = orig ? esc(orig.content) : '';
            }
            const cat = SettingsController._normalizeFactCat(a.category || byId.get(Number(a.id || a.ids?.[0]))?.category);
            const catLabel = cat === 'current' ? (t.memory_cat_current || 'Текущее') : (t.memory_cat_permanent || 'Постоянное');
            return `
            <label class="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-800/70 border border-gray-100 dark:border-gray-700 cursor-pointer hover:border-aru-300 dark:hover:border-aru-700 transition">
                <input type="checkbox" class="mem-rev-check mt-1 accent-orange-500" data-idx="${idx}" checked>
                <div class="min-w-0 flex-1 space-y-1.5 text-xs">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${typeColors[a.type] || ''}">${esc(typeLabels[a.type] || a.type)}</span>
                        ${a.type !== 'delete' ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300">${esc(catLabel)}</span>` : ''}
                    </div>
                    <div class="text-gray-400 line-through leading-snug">${oldText}</div>
                    ${a.type !== 'delete' ? `<div class="text-gray-800 dark:text-gray-100 font-medium leading-snug">${esc(a.new_content)}</div>` : ''}
                    ${a.reason ? `<div class="text-[11px] text-gray-500 dark:text-gray-400">${esc(a.reason)}</div>` : ''}
                </div>
            </label>`;
        }).join('');

        const overlay = document.createElement('div');
        overlay.id = 'memory-revision-modal';
        overlay.className = 'fixed inset-0 z-[120] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in';
        overlay.innerHTML = `
            <div class="w-full max-w-xl max-h-[82vh] flex flex-col bg-white dark:bg-gray-900 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-2xl overflow-hidden">
                <div class="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
                    <div class="flex items-center gap-2 font-bold text-sm text-gray-800 dark:text-gray-100">
                        <i data-lucide="sparkles" class="w-4 h-4 text-aru-500"></i>
                        <span>${esc(t.memory_revision_modal_title || 'Предложения по ревизии памяти')}</span>
                    </div>
                    <button type="button" id="mem-rev-close" class="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                        <i data-lucide="x" class="w-4 h-4"></i>
                    </button>
                </div>
                <div class="p-4 overflow-y-auto space-y-2.5 flex-1">
                    <p class="text-xs text-gray-500 dark:text-gray-400 mb-2">${esc(t.memory_revision_modal_desc || 'Отметьте изменения, которые стоит применить к базе памяти:')}</p>
                    ${rowsHtml}
                </div>
                <div class="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-end gap-2 bg-gray-50/70 dark:bg-gray-800/40">
                    <button type="button" id="mem-rev-cancel" class="px-3.5 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-200/70 dark:hover:bg-gray-700 transition">
                        ${esc(t.btn_cancel || 'Отмена')}
                    </button>
                    <button type="button" id="mem-rev-apply" class="px-4 py-2 rounded-xl text-xs font-bold bg-aru-500 hover:bg-aru-600 text-white transition flex items-center gap-1.5">
                        <i data-lucide="check" class="w-3.5 h-3.5"></i>
                        <span>${esc(t.memory_revision_apply || 'Применить выбранные')}</span>
                    </button>
                </div>
            </div>`;

        document.body.appendChild(overlay);
        if (window.lucide) lucide.createIcons();

        const close = () => overlay.remove();
        overlay.querySelector('#mem-rev-close')?.addEventListener('click', close);
        overlay.querySelector('#mem-rev-cancel')?.addEventListener('click', close);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

        overlay.querySelector('#mem-rev-apply')?.addEventListener('click', async () => {
            const checked = Array.from(overlay.querySelectorAll('.mem-rev-check:checked'))
                .map(el => actions[Number(el.dataset.idx)])
                .filter(Boolean);
            close();
            if (!checked.length) return;
            await SettingsController._applyMemoryRevisionActions(checked);
        });
    },

    _applyMemoryRevisionActions: async (actions) => {
        const t = state.translations || {};
        let applied = 0;
        const embedText = async (text) => {
            if (!semanticCore?.isReady) return [];
            try {
                const vec = await semanticCore.getEmbedding(text, 'passage');
                return Array.isArray(vec) ? vec : (vec?.data ? Array.from(vec.data) : []);
            } catch (_) {
                return [];
            }
        };

        const deletedIds = new Set();
        for (const a of actions) {
            try {
                if (a.type === 'merge') {
                    const ids = Array.isArray(a.ids) ? a.ids.map(Number).filter(id => !deletedIds.has(id)) : [];
                    if (!ids.length) continue;
                    const primaryId = ids[0];
                    const cat = SettingsController._normalizeFactCat(a.category);
                    const emb = await embedText(a.new_content.trim());
                    await DB.updateFact(primaryId, a.new_content.trim(), emb, semanticCore.modelName || '', cat);
                    for (let i = 1; i < ids.length; i++) {
                        deletedIds.add(ids[i]);
                        DB.deleteFact(ids[i]);
                    }
                    applied++;
                } else if (a.type === 'update') {
                    const id = Number(a.id);
                    if (deletedIds.has(id)) continue;
                    const cat = a.category ? SettingsController._normalizeFactCat(a.category) : null;
                    const emb = await embedText(a.new_content.trim());
                    await DB.updateFact(id, a.new_content.trim(), emb, semanticCore.modelName || '', cat);
                    applied++;
                } else if (a.type === 'delete') {
                    const id = Number(a.id);
                    if (deletedIds.has(id)) continue;
                    deletedIds.add(id);
                    DB.deleteFact(id);
                    applied++;
                }
            } catch (e) {
                console.warn('Revision action failed:', a, e);
            }
        }
        SettingsController._renderMemoryRows();
        if (applied > 0) {
            UI.showToast((t.memory_revision_done || 'Ревизия применена ({n})').replace('{n}', String(applied)), 'check-circle');
        }
    },

    applySemanticModelSetting: async () => {
        const t = state.translations || {};
        const sel = document.getElementById('inp-semantic-model-override');
        const val = sel ? sel.value : 'auto';
        DB.saveSetting('semantic_model_override', val);
        state.userSettings = { ...state.userSettings, semantic_model_override: val };
        UI.showToast(t.toast_semantic_switching || 'Переключение и индексация памяти ИИ…', 'brain-circuit');
        try {
            await semanticCore.switchModel((p, m) => UI.updateModelProgress(p, m));
            if (typeof DB.ensureLocalFactEmbeddings === 'function') {
                await DB.ensureLocalFactEmbeddings(semanticCore, { forceReindex: true });
            }
            if (typeof DB.ensureLocalCrossChatEmbeddings === 'function') {
                await DB.ensureLocalCrossChatEmbeddings(semanticCore, { forceReindex: true });
            }
            SettingsController.refreshMemorySemanticBadge();
            SettingsController.renderStateTab();
            UI.showToast(t.toast_semantic_ready || 'Семантическая модель готова!', 'check-circle');
        } catch (e) {
            UI.showToast((t.alert_error || 'Ошибка: ') + e.message, 'alert-circle');
        }
    },

    refreshMemorySemanticBadge: () => {
        const badge = document.getElementById('memory-semantic-status');
        if (!badge) return;
        const st = semanticCore.getStatus();
        const ramStr = st.detectedRamGb !== null ? `${st.detectedRamGb} GB RAM` : 'Auto';
        badge.textContent = `${st.modelName} (${ramStr})`;
    },

    _closeDialogNow: () => {
        SettingsController.closeModelPicker();
        SettingsController._isDirty = false;
        if (SettingsController._escHandler) {
            document.removeEventListener('keydown', SettingsController._escHandler, true);
            SettingsController._escHandler = null;
        }
        document.getElementById('modal-container').innerHTML = '';
        SettingsController.app?.syncMobileFullscreen?.({ fromGesture: false });
    },

    previewMobileSystemBars: (checked) => {
        SettingsController.app?.applyMobileSystemBars?.(Boolean(checked), {
            fromGesture: true,
            notifyUnsupported: Boolean(checked)
        });
    },

    requestClose: async () => {
        if (!SettingsController._isDirty) {
            SettingsController._closeDialogNow();
            return;
        }
        const t = state.translations || {};
        const ok = await UI.confirm(t.confirm_discard_settings || 'Есть несохранённые изменения. Закрыть настройки без сохранения?');
        if (ok) SettingsController._closeDialogNow();
    },

    updateSearchProviderParams() {
        const val = document.getElementById('inp-search-provider').value;
        const tavily = document.getElementById('params-tavily');
        const searxng = document.getElementById('params-searxng');
        if (tavily) tavily.classList.toggle('hidden', val !== 'tavily');
        if (searxng) searxng.classList.toggle('hidden', val !== 'searxng');
    },

    updateTransferParams() {
        const stunS = document.getElementById('inp-stun-strategy').value;
        const stunI = document.getElementById('inp-stun-custom');
        if (stunI) stunI.classList.toggle('hidden', stunS !== 'custom');

        const sigS = document.getElementById('inp-signaling-strategy').value;
        const sigI = document.getElementById('inp-signaling-custom');
        if (sigI) sigI.classList.toggle('hidden', sigS !== 'custom');
    },

    deleteMemory: async (id) => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.confirm_forget_fact || 'Забыть этот факт?'))) return;
        DB.deleteFact(id);
        SettingsController._renderMemoryRows();
    },

    editMemory: async (id, el) => {
        const t = state.translations || {};
        const row = el.closest('tr');
        const contentEl = row.querySelector('.fact-content');
        const oldContent = contentEl.textContent || '';
        const newContent = await UI.prompt(t.prompt_edit_fact || 'Edit memory fact:', oldContent);
        if (newContent !== null && newContent.trim() && newContent.trim() !== oldContent) {
            const trimmed = newContent.trim();
            let embeddingArr = [];
            if (semanticCore?.isReady) {
                try {
                    const vec = await semanticCore.getEmbedding(trimmed, 'passage');
                    embeddingArr = Array.isArray(vec) ? vec : (vec?.data ? Array.from(vec.data) : []);
                } catch (_) {
                    embeddingArr = [];
                }
            }
            DB.updateFact(id, trimmed, embeddingArr, embeddingArr.length ? semanticCore.modelName : '');
            contentEl.textContent = trimmed;
        }
    },

    saveAllSettings: async () => {
        const typeSelect = document.getElementById('inp-llm-type');
        const llmType = typeSelect?.value || state.userSettings.llm_type || 'gemini';
        const t = state.translations || {};
        const getVal = (id, fallback = '') => {
            const el = document.getElementById(id);
            if (!el) return fallback;
            if (el.type === 'checkbox') return el.checked.toString();
            return el.value;
        };

        const prevUserMode = state.userSettings.user_mode;
        const nextUserMode = getVal('inp-user-mode', state.userSettings.user_mode || 'adult');
        if (nextUserMode === 'child' && prevUserMode !== 'child' && !state.userSettings?.db_password) {
            UI.showToast(t.child_requires_password || 'Сначала задайте мастер-пароль в разделе Безопасность, прежде чем включать Детский режим.', 'shield-alert');
            return;
        }

        const prevCity = String(state.userSettings.dashboard_weather_city || 'Almaty').trim();
        const prevRss = String(state.userSettings.rss_urls || '').trim();
        const isChecked = (id, fallback = false) => {
            const el = document.getElementById(id);
            if (!el) return fallback ? 'true' : 'false';
            return el.checked ? 'true' : 'false';
        };

        const effTokens = TokenUtils.resolveEffectiveLimits({
            llm_type: llmType,
            token_limit: getVal('inp-token-limit', state.userSettings.token_limit),
            max_output_tokens: getVal('inp-max-output', state.userSettings.max_output_tokens)
        });

        const settings = {
            llm_type: llmType,
            gemini_key: getVal('inp-gemini-key', state.userSettings.gemini_key || ''),
            gemini_model: getVal('inp-gemini-model', state.userSettings.gemini_model || ''),
            gemini_fallback_models: document.getElementById('fallback-models-list-gemini')
                ? SettingsController._collectFallbackModels('gemini')
                : (state.userSettings.gemini_fallback_models || ''),
            openrouter_key: getVal('inp-openrouter-key', state.userSettings.openrouter_key || ''),
            openrouter_model: getVal('inp-openrouter-model', state.userSettings.openrouter_model || ''),
            openrouter_fallback_models: document.getElementById('fallback-models-list-openrouter')
                ? SettingsController._collectFallbackModels('openrouter')
                : (state.userSettings.openrouter_fallback_models || ''),
            openrouter_url: getVal('inp-openrouter-url', state.userSettings.openrouter_url || ''),
            custom_key: getVal('inp-custom-key', state.userSettings.custom_key || ''),
            custom_model: getVal('inp-custom-model', state.userSettings.custom_model || ''),
            custom_fallback_models: document.getElementById('fallback-models-list-custom')
                ? SettingsController._collectFallbackModels('custom')
                : (state.userSettings.custom_fallback_models || ''),
            custom_url: getVal('inp-custom-url', state.userSettings.custom_url || ''),
            custom_pass_num_ctx: isChecked('inp-custom-pass-num-ctx', state.userSettings.custom_pass_num_ctx === 'true'),

            user_name: getVal('inp-user-name', state.userSettings.user_name || 'User'),
            user_mode: getVal('inp-user-mode', state.userSettings.user_mode || 'adult'),
            token_limit: String(effTokens.tokenLimit),
            max_output_tokens: String(effTokens.maxOutputTokens),
            show_stickers: getVal('inp-show-stickers', state.userSettings.show_stickers ?? 'true'),
            mobile_hide_system_bars: isChecked('inp-mobile-hide-system-bars', state.userSettings.mobile_hide_system_bars === 'true'),
            ai_temp: String(Math.max(0, Math.min(2, Number.isFinite(parseFloat(getVal('inp-ai-temp', state.userSettings.ai_temp ?? 0.9))) ? parseFloat(getVal('inp-ai-temp', state.userSettings.ai_temp ?? 0.9)) : 0.9))),
            rss_urls: getVal('inp-rss-urls', state.userSettings.rss_urls || ''),
            search_provider: getVal('inp-search-provider', state.userSettings.search_provider || 'none'),
            search_smart: getVal('inp-search-smart', state.userSettings.search_smart ?? 'true'),
            search_always: isChecked('inp-search-always', state.userSettings.search_always === 'true'),
            tavily_key: getVal('inp-tavily-key', state.userSettings.tavily_key || ''),
            searxng_url: getVal('inp-searxng-url', state.userSettings.searxng_url || ''),
            proxy_strategy: getVal('inp-proxy-strategy', state.userSettings.proxy_strategy || 'auto'),
            proxy_custom_url: getVal('inp-proxy-custom-url', state.userSettings.proxy_custom_url || ''),
            localhost_priority: getVal('inp-localhost-priority', state.userSettings.localhost_priority ?? 'true'),
            remote_sync_mode: getVal('inp-remote-sync-mode', state.userSettings.remote_sync_mode || 'auto'),
            remote_conflict: getVal('inp-remote-conflict', state.userSettings.remote_conflict || 'ask'),
            remote_poll: getVal('inp-remote-poll', state.userSettings.remote_poll || '0'),

            dashboard_show_empty: isChecked('inp-dash-show-empty', state.userSettings.dashboard_show_empty === 'true'),
            dashboard_show_startup: isChecked('inp-dash-show-startup', state.userSettings.dashboard_show_startup === 'true'),
            dashboard_header_btn: isChecked('inp-dash-header-btn', state.userSettings.dashboard_header_btn === 'true'),
            dashboard_desktop_widgets: isChecked('inp-dash-desktop-widgets', state.userSettings.dashboard_desktop_widgets === 'true'),
            dashboard_w_weather: isChecked('inp-dash-w-weather', (state.userSettings.dashboard_w_weather ?? 'true') !== 'false'),
            dashboard_weather_city: (getVal('inp-dash-weather-city', state.userSettings.dashboard_weather_city || 'Almaty') || 'Almaty').trim() || 'Almaty',
            dashboard_w_calendar: isChecked('inp-dash-w-calendar', (state.userSettings.dashboard_w_calendar ?? 'true') !== 'false'),
            dashboard_w_tasks: isChecked('inp-dash-w-tasks', (state.userSettings.dashboard_w_tasks ?? 'true') !== 'false'),
            dashboard_w_news: isChecked('inp-dash-w-news', (state.userSettings.dashboard_w_news ?? 'true') !== 'false'),
            dashboard_w_fit: isChecked('inp-dash-w-fit', (state.userSettings.dashboard_w_fit ?? 'true') !== 'false'),
            dashboard_fit_private: isChecked('inp-dash-fit-private', state.userSettings.dashboard_fit_private === 'true'),
        };

        // Transfer WebRTC
        const stunS = document.getElementById('inp-stun-strategy')?.value;
        const stunC = (document.getElementById('inp-stun-custom')?.value || '').trim();
        settings.stun_server = (stunS === 'custom' && stunC) ? stunC : 'stun:stun.l.google.com:19302';

        settings.turn_server = (document.getElementById('inp-turn-server')?.value || '').trim();
        settings.turn_username = (document.getElementById('inp-turn-username')?.value || '').trim();
        settings.turn_credential = (document.getElementById('inp-turn-credential')?.value || '').trim();

        const sigS = document.getElementById('inp-signaling-strategy')?.value;
        const sigC = (document.getElementById('inp-signaling-custom')?.value || '').trim();
        settings.signaling_server = (sigS === 'custom' && sigC) ? sigC : 'peerjs-default';

        if (settings.proxy_strategy === 'custom' && !/^https?:\/\/.+/i.test((settings.proxy_custom_url || '').trim())) {
            const el = document.getElementById('inp-proxy-custom-url');
            if (el) {
                el.classList.add('border-red-400');
                el.focus();
            }
            UI.showToast(t.network_custom_proxy_invalid || 'Enter a valid proxy URL (must start with https:// or http://)', 'alert-circle');
            return;
        }
        document.getElementById('inp-proxy-custom-url')?.classList.remove('border-red-400');
        if (window.location.protocol === 'https:' && settings.proxy_strategy === 'custom' && /^http:/i.test((settings.proxy_custom_url || '').trim())) {
            UI.showToast(t.network_custom_proxy_http_warn || 'Предупреждение: HTTP-прокси на HTTPS-сайте будет заблокирован браузером (Mixed Content). Используйте HTTPS-прокси.', 'alert-triangle');
        }

        for (let k in settings) {
            DB.saveSetting(k, settings[k], false); // Batch mode: no auto-save
        }

        await DB.save(); // Single disk write

        state.userSettings = { ...state.userSettings, ...settings };

        // Re-init LLM
        let config = {
            llmType: settings.llm_type,
            aiTemp: settings.ai_temp,
            maxOutputTokens: settings.max_output_tokens,
            tokenLimit: settings.token_limit,
            passNumCtx: settings.custom_pass_num_ctx
        };
        if (settings.llm_type === 'gemini') {
            config.apiKey = settings.gemini_key; config.modelName = settings.gemini_model; config.fallbackModels = settings.gemini_fallback_models;
        } else if (settings.llm_type === 'openrouter') {
            config.apiKey = settings.openrouter_key; config.modelName = settings.openrouter_model; config.fallbackModels = settings.openrouter_fallback_models; config.baseUrl = settings.openrouter_url;
        } else if (settings.llm_type === 'custom') {
            config.apiKey = settings.custom_key; config.modelName = settings.custom_model; config.fallbackModels = settings.custom_fallback_models; config.baseUrl = settings.custom_url;
        }
        SettingsController.app.llm.setLLMConfig(config);

        const activeQueue = typeof SettingsController.app.llm.getModelQueue === 'function'
            ? SettingsController.app.llm.getModelQueue()
            : [];
        if (Array.isArray(state.tabs)) {
            state.tabs.forEach((tab) => {
                if (!tab || !tab.lastAnsweredModel) return;
                if (tab.lastAnsweredProvider !== settings.llm_type || !activeQueue.includes(tab.lastAnsweredModel)) {
                    tab.lastAnsweredModel = '';
                    tab.lastAnsweredProvider = '';
                    tab.lastFallbackFrom = '';
                }
            });
        }
        const prevLastReq = state.tokenTelemetry?.lastRequest;
        if (prevLastReq && (prevLastReq.provider !== settings.llm_type || (prevLastReq.model && !activeQueue.includes(prevLastReq.model)))) {
            state.tokenTelemetry.lastRequest = null;
        }

        SettingsController.app.updateSystemPrompt();
        if (window.ChatController) window.ChatController._sysPromptCache = null;
        SettingsController.app.updateSearchUI?.();
        try { window.ChatController?.syncComposerContextBar?.(); } catch (_) {}

        // Mode gate listeners (adult-only surfaces like the Skills plugin) close themselves on downgrade
        if (settings.user_mode !== prevUserMode) {
            window.Dashboard?.applyHeaderButton?.();
            try { window.dispatchEvent(new CustomEvent('aru-user-mode-changed', { detail: { mode: settings.user_mode } })); } catch (e) { }
        }

        // Apply remote polling changes immediately if cloud sync is active
        try {
            if (RemoteStorage.isUnlocked()) {
                RemoteStorage.startPolling(parseInt(settings.remote_poll) || 0);
            }
        } catch (e) { }

        try {
            window.Dashboard?.applySettings?.({
                invalidateWeather: prevCity.toLowerCase() !== settings.dashboard_weather_city.toLowerCase(),
                invalidateNews: prevRss !== String(settings.rss_urls || '').trim()
            });
        } catch (e) { }

        try {
            localStorage.setItem('aru_mobile_hide_system_bars', settings.mobile_hide_system_bars === 'true' ? 'true' : 'false');
        } catch (_) {}
        SettingsController.app?.syncMobileFullscreen?.({ fromGesture: true, notifyUnsupported: false });

        SettingsController._closeDialogNow();
    },

    checkMixedContent: (url) => {
        const raw = String(url || '').trim();
        if (!raw || window.location.protocol !== 'https:') return false;
        if (/^http:/i.test(raw)) return true;
        if (/^https:/i.test(raw)) return false;
        // Schemeless URLs on non-loopback LAN hosts default to http:// in normalizeOpenAIUrl
        const hostPort = raw.split('/')[0];
        const host = hostPort.split(':')[0].toLowerCase();
        if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]') {
            return false;
        }
        return !host.includes('.')
            || host.endsWith('.local') || host.endsWith('.lan')
            || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
    },

    updateNetworkStrategyUI: () => {
        const strategy = document.getElementById('inp-proxy-strategy')?.value || 'auto';
        const wrap = document.getElementById('wrap-proxy-custom-url');
        const hint = document.getElementById('hint-proxy-auto');
        if (wrap) wrap.classList.toggle('hidden', strategy !== 'custom');
        if (hint) hint.classList.toggle('hidden', strategy !== 'auto');
    },

    openSettings: (initialTab = 'state') => {
        SettingsController.app.promptPassword(() => SettingsController._openSettingsAuthorized(initialTab));
    },

    _openSettings: (initialTab = 'state') => {
        if ((state.userSettings?.user_mode || 'adult') === 'child' && state.userSettings?.db_password) {
            SettingsController.openSettings(initialTab);
            return;
        }
        SettingsController._openSettingsAuthorized(initialTab);
    },

    _openSettingsAuthorized: (initialTab = 'state') => {
        const s = state.userSettings;
        const t = state.translations || {};
        const modalContainer = document.getElementById('modal-container');
        const memories = DB.getMemories();
        const eff = TokenUtils.resolveEffectiveLimits(s);
        const dlOptions = (type) => (KNOWN_MODELS[type] || []).map(m =>
            `<option value="${esc(m.id)}">${esc(m.label)} (${TokenUtils.formatCompactTokens(m.inputLimit)})</option>`
        ).join('');
        const isChildOrTeen = (s.user_mode === 'child' || s.user_mode === 'teen');
        const semStatus = semanticCore.getStatus();
        const semOverride = s.semantic_model_override || 'auto';

        const isSel = (curr, val) => (curr === val ? 'selected' : '');
        const isOpt = (curr, val) => (curr === val ? 'selected' : '');
        const toggleRow = (id, title, desc, checked, extra = '') => `
            <div class="settings-item p-4 flex items-center justify-between gap-4">
                <div class="space-y-0.5 min-w-0">
                    <label for="${id}" class="text-xs font-bold text-gray-700 dark:text-gray-200 block cursor-pointer">${title}</label>
                    <p class="text-[11px] text-gray-400 leading-snug">${desc}</p>
                    ${extra}
                </div>
                <label class="relative inline-flex items-center cursor-pointer flex-shrink-0">
                    <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} class="sr-only peer">
                    <div class="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-aru-500"></div>
                </label>
            </div>`;

        const html = `
        <div id="settings-dialog" class="fixed inset-0 z-[100] fade-in">
            <div class="settings-shell w-full max-w-4xl h-[85vh] relative overflow-hidden">
                <!-- Title bar -->
                <header class="settings-header">
                    <h3 class="flex items-center gap-2">
                        <i data-lucide="settings" class="w-4 h-4 text-aru-500"></i>
                        <span>${t.settings_title || 'Настройки'}</span>
                    </h3>
                    <button type="button" aria-label="${esc(t.btn_cancel || 'Close')}" onclick="SettingsController.requestClose()" class="settings-close p-2 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition">
                        <i data-lucide="x" class="w-5 h-5"></i>
                    </button>
                </header>

                <!-- Sections: sidebar on desktop, scrolling icon strip on phones -->
                <nav class="settings-tabs" role="tablist" aria-label="${esc(t.settings_title || 'Настройки')}">
                    <button type="button" role="tab" aria-selected="true" onclick="app.switchTab('state')" data-tab="state" class="tab-btn settings-tab is-active">
                        <i data-lucide="activity"></i><span data-i18n="settings_tab_state">${t.settings_tab_state || 'Состояние'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('dashboard')" data-tab="dashboard" class="tab-btn settings-tab">
                        <i data-lucide="layout-dashboard"></i><span data-i18n="settings_tab_dashboard">${t.settings_tab_dashboard || 'Дашборд'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('general')" data-tab="general" class="tab-btn settings-tab">
                        <i data-lucide="cpu"></i><span data-i18n="settings_tab_ai_context">${t.settings_tab_ai_context || 'ИИ и Контекст'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('profile')" data-tab="profile" class="tab-btn settings-tab">
                        <i data-lucide="user-cog"></i><span data-i18n="settings_tab_profile">${t.settings_tab_profile || 'Профиль и Вид'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('memory')" data-tab="memory" class="tab-btn settings-tab">
                        <i data-lucide="brain"></i><span data-i18n="settings_tab_memory">${t.settings_tab_memory || 'Память'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('rss')" data-tab="rss" class="tab-btn settings-tab">
                        <i data-lucide="rss"></i><span data-i18n="settings_tab_rss">${t.settings_tab_rss || 'Новости (RSS)'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('network')" data-tab="network" class="tab-btn settings-tab">
                        <i data-lucide="network"></i><span data-i18n="settings_tab_network">${t.settings_tab_network || 'Сеть'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('storage')" data-tab="storage" class="tab-btn settings-tab">
                        <i data-lucide="hard-drive"></i><span data-i18n="settings_tab_storage">${t.settings_tab_storage || 'Хранилище'}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="false" onclick="app.switchTab('security')" data-tab="security" class="tab-btn settings-tab">
                        <i data-lucide="shield-check"></i><span data-i18n="settings_tab_security">${t.settings_tab_security || 'Безопасность'}</span>
                    </button>
                </nav>

                <button type="button" class="settings-tabs-arrow is-prev" aria-label="${esc(t.settings_scroll_prev || 'Прокрутить разделы влево')}" data-i18n-title="settings_scroll_prev">
                    <i data-lucide="chevron-left"></i>
                </button>
                <button type="button" class="settings-tabs-arrow is-next" aria-label="${esc(t.settings_scroll_next || 'Прокрутить разделы вправо')}" data-i18n-title="settings_scroll_next">
                    <i data-lucide="chevron-right"></i>
                </button>

                <!-- Content Area -->
                <div class="settings-body custom-scrollbar">
                    
                    <!-- State Dashboard Tab -->
                    <div id="tab-state" class="tab-content space-y-6 animate-fade-in">
                        <!-- Filled dynamically by SettingsController.renderStateTab() -->
                    </div>

                    <!-- Dashboard Tab -->
                    <div id="tab-dashboard" class="tab-content hidden space-y-6 animate-fade-in">
                        <div class="settings-card p-5 space-y-3">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest mb-1">
                                <i data-lucide="monitor-smartphone" class="w-4 h-4"></i>
                                <span>${t.dashboard_settings_display || 'Отображение дашборда'}</span>
                            </div>
                            ${toggleRow('inp-dash-show-empty', t.dashboard_set_empty_title || 'Показывать при закрытии всех чатов', t.dashboard_set_empty_desc || 'Вместо пустого экрана показывать дашборд с выбранными виджетами.', s.dashboard_show_empty === 'true')}
                            ${toggleRow('inp-dash-show-startup', t.dashboard_set_startup_title || 'Показывать при старте приложения', t.dashboard_set_startup_desc || 'Открывать дашборд при запуске вместо автоматического открытия последнего чата.', s.dashboard_show_startup === 'true')}
                            ${toggleRow('inp-dash-header-btn', t.dashboard_set_header_title || 'Кнопка дашборда в шапке', t.dashboard_set_header_desc || 'Добавить кнопку быстрого перехода к дашборду перед иконкой Библиотеки.', s.dashboard_header_btn === 'true')}
                            ${toggleRow('inp-dash-desktop-widgets', t.dashboard_set_desktop_title || 'Показывать в режиме рабочего стола', t.dashboard_set_desktop_desc || 'Разместить полупрозрачные macOS-виджеты в правой части рабочего стола.', s.dashboard_desktop_widgets === 'true')}
                        </div>

                        <div class="settings-card p-5 space-y-3">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest mb-1">
                                <i data-lucide="layout-grid" class="w-4 h-4"></i>
                                <span>${t.dashboard_settings_widgets || 'Виджеты и параметры'}</span>
                            </div>

                            <div class="settings-item p-4 space-y-3">
                                <div class="flex items-center justify-between gap-4">
                                    <div class="space-y-0.5 min-w-0">
                                        <label for="inp-dash-w-weather" class="text-xs font-bold text-gray-700 dark:text-gray-200 block cursor-pointer">${t.dashboard_w_weather || 'Погода'}</label>
                                        <p class="text-[11px] text-gray-400 leading-snug">${t.dashboard_w_weather_desc || 'Виджет погоды с почасовым и дневным прогнозом в стиле macOS.'}</p>
                                    </div>
                                    <label class="relative inline-flex items-center cursor-pointer flex-shrink-0">
                                        <input type="checkbox" id="inp-dash-w-weather" ${(s.dashboard_w_weather ?? 'true') !== 'false' ? 'checked' : ''} class="sr-only peer">
                                        <div class="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-aru-500"></div>
                                    </label>
                                </div>
                                <div>
                                    <label for="inp-dash-weather-city" class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.dashboard_weather_city_label || 'Город для прогноза'}</label>
                                    <input type="text" id="inp-dash-weather-city" value="${esc(s.dashboard_weather_city || 'Almaty')}" placeholder="Almaty" class="w-full p-2.5 rounded-xl text-xs outline-none">
                                </div>
                            </div>

                            ${toggleRow('inp-dash-w-calendar', t.dashboard_w_calendar || 'Календарь с делами', t.dashboard_w_calendar_desc || 'Месячная сетка с отметками дедлайнов и тренировок по выбранному дню.', (s.dashboard_w_calendar ?? 'true') !== 'false')}
                            ${toggleRow('inp-dash-w-tasks', t.dashboard_w_tasks || 'Задачи (фокус дня)', t.dashboard_w_tasks_desc || 'Компактный список самых срочных и просроченных задач из Канбана (до 6 штук).', (s.dashboard_w_tasks ?? 'true') !== 'false')}
                            ${toggleRow('inp-dash-w-news', t.dashboard_w_news || 'Новости (RSS)', t.dashboard_w_news_desc || 'Лента заголовков из ваших RSS-источников с кнопкой обсуждения с Ару.', (s.dashboard_w_news ?? 'true') !== 'false', `<button type="button" onclick="app.switchTab('rss')" class="mt-1.5 text-[11px] font-semibold text-aru-500 hover:underline">${t.dashboard_news_setup || 'Настроить RSS →'}</button>`)}
                            ${(s.user_mode || 'adult') !== 'child' ? toggleRow('inp-dash-w-fit', t.dashboard_w_fit || 'Здоровье (Fit & Care)', t.dashboard_w_fit_desc || 'Сводка за сегодня: вода, калории, сон, шаги и план тренировок. Автоматически скрывается в детском режиме.', (s.dashboard_w_fit ?? 'true') !== 'false') : ''}
                            ${(s.user_mode || 'adult') !== 'child' ? toggleRow('inp-dash-fit-private', t.dashboard_fit_private_title || 'Скрывать вес на дашборде', t.dashboard_fit_private_desc || 'Полезно при показе экрана коллегам или на проекторе — вес и личные заметки не отображаются.', s.dashboard_fit_private === 'true') : ''}
                        </div>
                    </div>

                    <!-- AI & Context Tab (keeps id="tab-general" for compatibility) -->
                    <div id="tab-general" class="tab-content hidden space-y-6 animate-fade-in">
                         <div class="space-y-4">
                            <!-- AI Provider Card -->
                            <div class="settings-card p-5 space-y-4">
                                <div class="flex items-center justify-between gap-3">
                                    <div class="flex items-center gap-2">
                                        <div class="w-8 h-8 rounded-lg bg-aru-100 dark:bg-aru-900/40 flex items-center justify-center text-aru-600">
                                            <i data-lucide="cpu" class="w-4 h-4"></i>
                                        </div>
                                        <label class="text-sm font-bold text-gray-700 dark:text-gray-200">${t.settings_ai_provider || 'AI Core & Provider'}</label>
                                    </div>
                                </div>
                                
                                <select id="inp-llm-type" onchange="SettingsController.updateProviderParams()"
                                    class="w-full p-3 rounded-xl text-sm outline-none transition-all">
                                    <option value="gemini" ${isOpt(eff.llmType, 'gemini')}>Google Gemini</option>
                                    <option value="openrouter" ${isOpt(eff.llmType, 'openrouter')}>OpenRouter</option>
                                    <option value="custom" ${isOpt(eff.llmType, 'custom')}>Custom API (Ollama/LM Studio)</option>
                                </select>
                            </div>

                            <!-- Provider Specific Parameters -->
                            <div id="provider-params-container" class="space-y-4">
                                <!-- Gemini Params -->
                                <div id="params-gemini" class="settings-card p-5 space-y-4 ${eff.llmType === 'gemini' ? '' : 'hidden'}">
                                    <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                                        <span class="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-2"><i data-lucide="sparkles" class="w-4 h-4 text-aru-500"></i> Google Gemini</span>
                                        <button type="button" onclick="SettingsController.probeProviderModels('gemini')" class="px-3 py-1.5 rounded-xl bg-aru-50 dark:bg-aru-900/30 hover:bg-aru-100 dark:hover:bg-aru-900/50 text-aru-600 dark:text-aru-300 text-xs font-bold flex items-center gap-1.5 transition">
                                            <i data-lucide="radar" class="w-3.5 h-3.5"></i> ${esc(t.btn_probe_models || 'Проверить и загрузить модели')}
                                        </button>
                                    </div>
                                    <div class="space-y-3">
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_gemini_key || 'Gemini Key'}</label>
                                            <input type="password" id="inp-gemini-key" value="${esc(s.gemini_key || '')}" class="w-full p-2.5 rounded-xl text-sm outline-none">
                                        </div>
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_gemini_model || 'Gemini Model'}</label>
                                            <div class="model-field-wrap flex items-center gap-1.5">
                                                <input type="text" id="inp-gemini-model" list="dl-gemini-models" oninput="SettingsController.updateTokenBudgetPreview()" value="${esc(s.gemini_model || 'gemini-2.5-flash')}" placeholder="gemini-2.5-flash" class="flex-1 min-w-0 p-2.5 rounded-xl text-sm outline-none">
                                                <button type="button" onclick="SettingsController.toggleModelPicker('gemini', this)" class="settings-icon-btn w-10 h-10 shrink-0 flex items-center justify-center" title="${esc(t.btn_pick_model || 'Выбрать из списка')}" aria-label="${esc(t.btn_pick_model || 'Выбрать из списка')}">
                                                    <i data-lucide="chevron-down" class="w-4 h-4"></i>
                                                </button>
                                            </div>
                                            <datalist id="dl-gemini-models">${dlOptions('gemini')}</datalist>
                                        </div>
                                        ${SettingsController._renderFallbackModelsBlock('gemini', s.gemini_fallback_models, t)}
                                    </div>
                                    <div id="provider-probe-status-gemini" class="hidden"></div>
                                </div>

                                <!-- OpenRouter Params -->
                                <div id="params-openrouter" class="settings-card p-5 space-y-4 ${eff.llmType === 'openrouter' ? '' : 'hidden'}">
                                    <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                                        <span class="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-2"><i data-lucide="shuffle" class="w-4 h-4 text-blue-500"></i> OpenRouter</span>
                                        <button type="button" onclick="SettingsController.probeProviderModels('openrouter')" class="px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-600 dark:text-blue-300 text-xs font-bold flex items-center gap-1.5 transition">
                                            <i data-lucide="radar" class="w-3.5 h-3.5"></i> ${esc(t.btn_probe_models || 'Проверить и загрузить модели')}
                                        </button>
                                    </div>
                                    <div class="space-y-3">
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_openrouter_key || 'Key'}</label>
                                            <input type="password" id="inp-openrouter-key" value="${esc(s.openrouter_key || '')}" class="w-full p-2.5 rounded-xl text-sm outline-none">
                                        </div>
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_openrouter_model || 'Model'}</label>
                                            <div class="model-field-wrap flex items-center gap-1.5">
                                                <input type="text" id="inp-openrouter-model" list="dl-openrouter-models" oninput="SettingsController.updateTokenBudgetPreview()" value="${esc(s.openrouter_model || '')}" placeholder="google/gemini-2.5-flash" class="flex-1 min-w-0 p-2.5 rounded-xl text-sm outline-none">
                                                <button type="button" onclick="SettingsController.toggleModelPicker('openrouter', this)" class="settings-icon-btn w-10 h-10 shrink-0 flex items-center justify-center" title="${esc(t.btn_pick_model || 'Выбрать из списка')}" aria-label="${esc(t.btn_pick_model || 'Выбрать из списка')}">
                                                    <i data-lucide="chevron-down" class="w-4 h-4"></i>
                                                </button>
                                            </div>
                                            <datalist id="dl-openrouter-models">${dlOptions('openrouter')}</datalist>
                                        </div>
                                        ${SettingsController._renderFallbackModelsBlock('openrouter', s.openrouter_fallback_models, t)}
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_openrouter_url || 'Base URL'}</label>
                                            <input type="text" id="inp-openrouter-url" value="${esc(s.openrouter_url || 'https://openrouter.ai/api/v1/chat/completions')}" class="w-full p-2.5 rounded-xl text-sm outline-none">
                                        </div>
                                    </div>
                                    <div id="provider-probe-status-openrouter" class="hidden"></div>
                                </div>

                                <!-- Custom Params -->
                                <div id="params-custom" class="settings-card p-5 space-y-4 ${eff.llmType === 'custom' ? '' : 'hidden'}">
                                    <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                                        <span class="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-2"><i data-lucide="server" class="w-4 h-4 text-gray-500"></i> Custom OpenAI Compatible</span>
                                        <button type="button" onclick="SettingsController.probeProviderModels('custom')" class="settings-icon-btn px-3 py-1.5 text-xs font-bold flex items-center gap-1.5">
                                            <i data-lucide="radar" class="w-3.5 h-3.5 text-aru-500"></i> ${esc(t.btn_probe_models || 'Проверить и загрузить модели')}
                                        </button>
                                    </div>
                                    <div class="p-3 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 text-xs rounded-xl">
                                        <i data-lucide="info" class="w-4 h-4 inline-block mr-1 align-text-bottom"></i> ${t.hint_custom_api_cors || 'Чтобы локальная модель работала в браузере, необходимо включить CORS в настройках самого сервера (например, задать OLLAMA_ORIGINS="*").'}
                                    </div>
                                    <div id="mixed-content-warning" class="p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 text-xs rounded-xl hidden">
                                        <i data-lucide="alert-triangle" class="w-4 h-4 inline-block mr-1 align-text-bottom"></i> 
                                        ${t.label_mixed_content_warning || 'Mixed Content Warning'}
                                    </div>
                                    <div class="space-y-3">
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_custom_url || 'Base URL'}</label>
                                            <input type="text" id="inp-custom-url" oninput="SettingsController.validateCustomUrl(this.value)" value="${esc(s.custom_url || '')}" placeholder="http://localhost:11434/v1" class="w-full p-2.5 rounded-xl text-sm outline-none">
                                        </div>
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_custom_model || 'Model Name'}</label>
                                            <div class="model-field-wrap flex items-center gap-1.5">
                                                <input type="text" id="inp-custom-model" list="dl-custom-models" oninput="SettingsController.updateTokenBudgetPreview()" value="${esc(s.custom_model || '')}" placeholder="qwen2.5:7b" class="flex-1 min-w-0 p-2.5 rounded-xl text-sm outline-none">
                                                <button type="button" onclick="SettingsController.toggleModelPicker('custom', this)" class="settings-icon-btn w-10 h-10 shrink-0 flex items-center justify-center" title="${esc(t.btn_pick_model || 'Выбрать из списка')}" aria-label="${esc(t.btn_pick_model || 'Выбрать из списка')}">
                                                    <i data-lucide="chevron-down" class="w-4 h-4"></i>
                                                </button>
                                            </div>
                                            <datalist id="dl-custom-models">${dlOptions('custom')}</datalist>
                                        </div>
                                        ${SettingsController._renderFallbackModelsBlock('custom', s.custom_fallback_models, t)}
                                        <div>
                                            <label class="block text-[10px] font-bold text-gray-400 uppercase mb-1">${t.label_custom_key || 'API Key'}</label>
                                            <input type="password" id="inp-custom-key" value="${esc(s.custom_key || '')}" placeholder="${t.hint_custom_key_optional || 'Optional'}" class="w-full p-2.5 rounded-xl text-sm outline-none">
                                        </div>
                                        <label class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 cursor-pointer pt-1">
                                            <input type="checkbox" id="inp-custom-pass-num-ctx" ${s.custom_pass_num_ctx === 'true' ? 'checked' : ''} class="accent-aru-500">
                                            <span>${esc(t.custom_pass_num_ctx || 'Передавать num_ctx локальному серверу (для Ollama)')}</span>
                                        </label>
                                    </div>
                                    <div id="provider-probe-status-custom" class="hidden"></div>
                                </div>
                            </div>

                            <!-- Limits & Visual Token Budget Card -->
                            <div class="settings-card p-5 space-y-4">
                                <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest">
                                    <i data-lucide="gauge" class="w-4 h-4"></i>
                                    ${t.label_context_creativity || 'Контекст и креативность'}
                                </div>

                                <!-- Quick Human-Centric Presets -->
                                <div class="space-y-1.5">
                                    <div class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">${esc(t.preset_title || 'Режим памяти и объёма')}</div>
                                    <div class="flex flex-wrap gap-1.5">
                                        <button type="button" data-ctx-preset="local" onclick="SettingsController.applyContextPreset('local')" class="settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold">${esc(t.preset_local_btn || 'Локальный (8K / 2K)')}</button>
                                        <button type="button" data-ctx-preset="balanced" onclick="SettingsController.applyContextPreset('balanced')" class="settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold">${esc(t.preset_balanced_btn || 'Стандарт (32K / 8K)')}</button>
                                        <button type="button" data-ctx-preset="deep" onclick="SettingsController.applyContextPreset('deep')" class="settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold">${esc(t.preset_deep_btn || 'Глубокий (128K / 16K)')}</button>
                                        <button type="button" data-ctx-preset="mega" onclick="SettingsController.applyContextPreset('mega')" class="settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold">${esc(t.preset_mega_btn || 'Мега 1M+ (1M / 64K)')}</button>
                                        <span data-ctx-preset="custom" class="settings-pill-btn px-2.5 py-1.5 text-[11px] font-bold">${esc(t.preset_custom_btn || 'Вручную')}</span>
                                    </div>
                                </div>

                                <!-- Live Stacked Budget Meter -->
                                <div id="token-budget-preview"></div>

                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                        <label for="inp-token-limit" class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_context_limit || 'Окно контекста (токены)'}</label>
                                        <input type="number" id="inp-token-limit" min="${MIN_CONTEXT_TOKENS}" max="${MAX_CONTEXT_TOKENS}" step="1024" value="${esc(eff.tokenLimit)}"
                                            oninput="this.dataset.userEdited='true'; SettingsController.updateTokenBudgetPreview()"
                                            class="w-full p-3 rounded-xl text-xs outline-none">
                                        <p class="text-[10px] text-gray-400 mt-1.5 leading-snug">${t.hint_token_limit || 'Общий лимит памяти на запрос: ядро Ару, история диалога, вложения и Холст. Для облачных моделей доступно до 1M–10M токенов; для локальных ставьте равным num_ctx сервера.'}</p>
                                    </div>
                                    <div>
                                        <label for="inp-max-output" class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_ai_tokens || 'Макс. ответ (токены)'}</label>
                                        <input type="number" id="inp-max-output" min="${MIN_OUTPUT_TOKENS}" max="${MAX_OUTPUT_TOKENS}" step="256" value="${esc(eff.maxOutputTokens)}"
                                            oninput="this.dataset.userEdited='true'; SettingsController.updateTokenBudgetPreview()"
                                            class="w-full p-3 rounded-xl text-xs outline-none">
                                        <p class="text-[10px] text-gray-400 mt-1.5 leading-snug">${t.hint_max_output || 'Максимальная длина одного ответа Ару (включая код Холста). Передаётся в API модели.'}</p>
                                    </div>
                                </div>
                                
                                <div class="space-y-2 pt-1">
                                    <div class="flex flex-wrap justify-between items-center gap-2">
                                        <label for="inp-ai-temp" class="text-[10px] font-bold text-gray-500 uppercase">${t.settings_ai_temp || 'Температура'}</label>
                                        <div class="flex items-center gap-2">
                                            <span id="temp-safety-badge" class="${isChildOrTeen ? '' : 'hidden'} text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
                                                ${esc(t.temp_capped_child_teen || 'Ограничена ≤ 0.5 в этом профиле')}
                                            </span>
                                            <span class="text-[10px] font-mono font-bold text-aru-500" id="val-ai-temp">${esc(s.ai_temp ?? 0.9)}</span>
                                        </div>
                                    </div>
                                    <input type="range" id="inp-ai-temp" min="0" max="2" step="0.1" value="${esc(s.ai_temp ?? 0.9)}" class="w-full accent-aru-500" oninput="document.getElementById('val-ai-temp').innerText = this.value">
                                </div>
                            </div>
                         </div>
                    </div>

                    <!-- Profile & Appearance Tab -->
                    <div id="tab-profile" class="tab-content hidden space-y-6 animate-fade-in">
                        <div class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest">
                                <i data-lucide="user" class="w-4 h-4"></i>
                                ${t.label_user_profile || 'User Profile & Mode'}
                            </div>
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label for="inp-user-name" class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_user_name || 'Ваше Имя'}</label>
                                    <input type="text" id="inp-user-name" value="${esc(s.user_name || 'User')}" class="w-full p-3 rounded-xl text-xs outline-none">
                                </div>
                                <div>
                                    <label for="inp-user-mode" class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_user_mode || 'Возрастной режим'}</label>
                                    <select id="inp-user-mode" onchange="SettingsController.updateTokenBudgetPreview()" class="w-full p-3 rounded-xl text-xs outline-none">
                                        <option value="child" ${isOpt(s.user_mode, 'child')}>${t.wiz_profile_child_title || 'Ребенок'}</option>
                                        <option value="teen" ${isOpt(s.user_mode, 'teen')}>${t.wiz_profile_teen_title || 'Подросток'}</option>
                                        <option value="adult" ${isOpt(s.user_mode, 'adult')}>${t.wiz_profile_adult_title || 'Взрослый'}</option>
                                    </select>
                                </div>
                            </div>
                        </div>

                        <div class="settings-card p-5 space-y-3">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest">
                                <i data-lucide="palette" class="w-4 h-4"></i>
                                ${t.settings_appearance_title || 'Интерфейс и эмоции'}
                            </div>
                            ${toggleRow('inp-show-stickers', t.settings_show_stickers || 'Стикеры настроения Ару', t.settings_show_stickers_desc || 'Показывать анимированные реакции лисички Ару под ответами.', s.show_stickers !== 'false')}
                            ${toggleRow('inp-mobile-hide-system-bars', t.settings_hide_system_bars || 'Скрывать системные строки на телефонах', t.settings_hide_system_bars_desc || 'Включайте только если камера, вырез или динамический остров не перекрывают часть интерфейса.', s.mobile_hide_system_bars === 'true')}
                            <div class="settings-item p-4 flex items-center justify-between gap-4">
                                <span class="text-xs font-semibold text-gray-600 dark:text-gray-300">${esc(t.settings_tab_dashboard || 'Виджеты Дашборда')}</span>
                                <button type="button" onclick="app.switchTab('dashboard')" class="px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-aru-50 dark:hover:bg-aru-900/30 text-xs font-bold text-aru-600 dark:text-aru-400 transition">
                                    ${esc(t.settings_open_dashboard_cfg || 'Настроить виджеты →')}
                                </button>
                            </div>
                            <div id="settings-pwa-install-row" class="${(window.AruPWA && window.AruPWA.canInstall && window.AruPWA.canInstall()) ? '' : 'hidden'} settings-item p-4 flex items-center justify-between gap-4">
                                <div class="space-y-0.5 min-w-0">
                                    <span data-pwa-settings-title class="text-xs font-bold text-gray-700 dark:text-gray-200 block">${esc(t.pwa_install_title || 'Установить Ару как приложение')}</span>
                                    <p data-pwa-settings-desc class="text-[11px] text-gray-400 leading-snug">${esc(t.pwa_install_settings_desc || 'Работает локально с текущего адреса как отдельное окно без адресной строки.')}</p>
                                </div>
                                <button type="button" data-pwa-settings-btn onclick="window.AruPWA && window.AruPWA.promptInstall()" class="px-3.5 py-2 rounded-xl bg-aru-500 hover:bg-aru-600 text-white text-xs font-bold whitespace-nowrap transition shrink-0">
                                    ${esc((window.AruPWA && window.AruPWA.canInstall && window.AruPWA.canInstall() === 'ios') ? (t.pwa_install_ios_btn || 'Как установить') : (t.pwa_install_btn || 'Установить'))}
                                </button>
                            </div>
                        </div>
                    </div>

                    <!-- Memory Tab -->
                    <div id="tab-memory" class="tab-content hidden space-y-4 animate-fade-in">
                         <div class="settings-card p-4 space-y-3">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="text-xs font-bold text-gray-700 dark:text-gray-200 flex items-center gap-2">
                                    <i data-lucide="cpu" class="w-4 h-4 text-aru-500"></i>
                                    <span>${esc(t.memory_model_selector || 'Семантическая модель на этом устройстве')}</span>
                                </div>
                                <span id="memory-semantic-status" class="text-[11px] font-mono text-gray-500">${esc(semStatus.modelName)} (${semStatus.detectedRamGb !== null ? `${semStatus.detectedRamGb} GB RAM` : 'Auto'})</span>
                            </div>
                            <div class="flex flex-wrap items-center gap-2">
                                <select id="inp-semantic-model-override" class="flex-1 min-w-[200px] p-2.5 rounded-xl text-xs outline-none">
                                    <option value="auto" ${isOpt(semOverride, 'auto')}>${esc(t.memory_model_auto || 'Авто по ОЗУ (≥4 ГБ → Multilingual E5 RU/KZ/EN)')}</option>
                                    <option value="multilingual" ${isOpt(semOverride, 'multilingual')}>${esc(t.memory_model_multi || 'Multilingual E5 Small (Казахский / Русский / EN)')}</option>
                                    <option value="lite" ${isOpt(semOverride, 'lite')}>${esc(t.memory_model_lite || 'All-MiniLM-L6-v2 Lite (Экономия ОЗУ <4 ГБ)')}</option>
                                </select>
                                <button type="button" onclick="SettingsController.applySemanticModelSetting()" class="px-3.5 py-2.5 rounded-xl bg-aru-500 hover:bg-aru-600 text-white text-xs font-bold flex items-center gap-1.5 transition shrink-0">
                                    <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i> ${esc(t.memory_reindex_btn || 'Применить и переиндексировать')}
                                </button>
                            </div>
                         </div>

                         <div class="settings-card p-4">
                            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                                <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="brain" class="w-4 h-4 text-aru-500"></i> ${t.settings_tab_memory || 'Память'}</h4>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <button type="button" data-mem-filter="all" onclick="app.filterMemories('all')" class="settings-pill-btn is-active px-2.5 py-1 text-[11px] font-semibold">${esc(t.memory_filter_all || 'Все')}</button>
                                    <button type="button" data-mem-filter="permanent" onclick="app.filterMemories('permanent')" class="settings-pill-btn px-2.5 py-1 text-[11px] font-semibold">${esc(t.memory_cat_permanent || 'Постоянное')}</button>
                                    <button type="button" data-mem-filter="current" onclick="app.filterMemories('current')" class="settings-pill-btn px-2.5 py-1 text-[11px] font-semibold">${esc(t.memory_cat_current || 'Текущее')}</button>
                                    <button type="button" id="btn-memory-revision" onclick="app.runMemoryRevision()" class="px-3 py-1 rounded-lg text-[11px] font-bold bg-orange-50 dark:bg-orange-900/30 text-aru-600 dark:text-aru-300 hover:bg-orange-100 dark:hover:bg-orange-900/50 transition flex items-center gap-1.5">
                                        <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
                                        <span>${esc(t.memory_revision_btn || 'Ревизия памяти')}</span>
                                    </button>
                                </div>
                            </div>
                            <div class="overflow-x-auto">
                                <table class="w-full text-left text-xs">
                                    <thead class="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                                        <tr>
                                            <th class="py-2 px-1">${t.table_memory_fact || 'Факт'}</th>
                                            <th class="py-2 px-1 w-28">${esc(t.table_memory_category || 'Тип')}</th>
                                            <th class="py-2 px-1 w-20 text-right">${t.table_memory_action || 'Действие'}</th>
                                        </tr>
                                    </thead>
                                    <tbody id="memory-table-body" class="divide-y divide-gray-50 dark:divide-gray-800">
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>

                    <!-- RSS Tab -->
                    <div id="tab-rss" class="tab-content hidden space-y-4 animate-fade-in">
                        <div class="settings-card p-5">
                            <h4 class="text-sm font-bold mb-2 flex items-center gap-2"><i data-lucide="rss" class="w-4 h-4 text-aru-500"></i> ${t.settings_tab_rss || 'Новости (RSS)'}</h4>
                            <p class="text-xs text-gray-500 mb-4">${t.settings_rss_urls_hint || 'Ару будет использовать эти ссылки для поиска новостей.'}</p>
                            <label class="text-[10px] font-bold text-gray-500 uppercase tracking-widest block mb-2">${t.settings_rss_urls_label || 'RSS ленты (одна на строку)'}</label>
                            <textarea id="inp-rss-urls" rows="6" class="w-full p-3 rounded-xl text-xs outline-none" placeholder="${t.settings_rss_urls_placeholder || 'https://example.com/rss.xml #tag'}">${esc(s.rss_urls || '')}</textarea>
                        </div>
                    </div>

                    <!-- Network Tab -->
                    <div id="tab-network" class="tab-content hidden space-y-4 animate-fade-in">
                        <div class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest">
                                <i data-lucide="shield" class="w-4 h-4"></i>
                                ${t.label_connectivity_privacy || 'Connectivity & Privacy'}
                            </div>
                            <div>
                                <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_proxy_strategy || 'Стратегия подключения'}</label>
                                <select id="inp-proxy-strategy" onchange="SettingsController.updateNetworkStrategyUI()" class="w-full p-2 rounded-lg text-xs outline-none">
                                    <option value="none" ${isOpt(s.proxy_strategy, 'none')}>${t.label_proxy_none || 'Прямое (Без прокси)'}</option>
                                    <option value="auto" ${isOpt(s.proxy_strategy, 'auto') || !s.proxy_strategy ? 'selected' : ''}>${t.label_proxy_auto || 'Авто (Публичные прокси)'}</option>
                                    <option value="custom" ${isOpt(s.proxy_strategy, 'custom')}>${t.label_proxy_custom || 'Свой прокси'}</option>
                                </select>
                            </div>
                            <div id="hint-proxy-auto" class="p-2.5 bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-400 text-[10px] rounded-xl flex items-start gap-1.5 ${(s.proxy_strategy || 'auto') === 'auto' ? '' : 'hidden'}">
                                <i data-lucide="shield-alert" class="w-3 h-3 mt-0.5 shrink-0"></i>
                                <span>${t.hint_proxy_auto_warn || 'Запросы к сайтам без CORS проходят через сторонние публичные прокси (allorigins.win, codetabs.com, cors.lol). Не отправляйте через них конфиденциальные данные.'}</span>
                            </div>
                            <div id="wrap-proxy-custom-url" class="${(s.proxy_strategy || 'auto') === 'custom' ? '' : 'hidden'}">
                                <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_custom_proxy_url || 'URL кастомного прокси'}</label>
                                <input type="text" id="inp-proxy-custom-url" value="${esc(s.proxy_custom_url || '')}" placeholder="https://myproxy.com/?url=" class="w-full p-2 rounded-lg text-xs outline-none">
                                <p class="text-[9px] text-gray-400 mt-1">${t.hint_custom_proxy || 'Используйте %URL% для подстановки адреса.'}</p>
                            </div>
                            <div class="flex items-center gap-2 pt-1">
                                <input type="checkbox" id="inp-localhost-priority" ${s.localhost_priority !== 'false' ? 'checked' : ''} class="accent-aru-500">
                                <label for="inp-localhost-priority" class="text-xs font-bold text-gray-600 dark:text-gray-400 cursor-pointer">${t.label_localhost_priority || 'Приоритет Localhost'}</label>
                            </div>
                        </div>

                        <div class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-2 text-xs font-bold text-aru-500 uppercase tracking-widest">
                                <i data-lucide="search" class="w-4 h-4"></i>
                                ${t.label_search_provider || 'Поисковый провайдер'}
                            </div>
                            <div>
                                <select id="inp-search-provider" onchange="SettingsController.updateSearchProviderParams()" class="w-full p-2 rounded-lg text-xs outline-none">
                                    <option value="none" ${isOpt(s.search_provider, 'none')}>${t.label_provider_none || 'Отключено'}</option>
                                    <option value="tavily" ${isOpt(s.search_provider, 'tavily')}>${t.label_provider_tavily || 'Tavily API'}</option>
                                    <option value="searxng" ${isOpt(s.search_provider, 'searxng')}>${t.label_provider_searxng || 'SearXNG'}</option>
                                </select>
                            </div>
                            <div class="space-y-1">
                                <div class="flex items-center gap-2">
                                    <input type="checkbox" id="inp-search-smart" ${s.search_smart !== 'false' ? 'checked' : ''} class="accent-aru-500">
                                    <label for="inp-search-smart" class="text-xs font-bold text-gray-600 dark:text-gray-400 cursor-pointer">${t.label_search_smart || 'Умный поиск'}</label>
                                </div>
                                <p class="text-[9px] text-gray-400">${t.hint_search_smart || 'Результаты из интернета дополняют знания модели и факты о вас, а не заменяют их. Выключите, чтобы получать ответы строго по результатам поиска.'}</p>
                            </div>
                            <div class="space-y-1">
                                <div class="flex items-center gap-2">
                                    <input type="checkbox" id="inp-search-always" ${s.search_always === 'true' ? 'checked' : ''} class="accent-aru-500">
                                    <label for="inp-search-always" class="text-xs font-bold text-gray-600 dark:text-gray-400 cursor-pointer">${t.label_search_always || 'Использовать всегда'}</label>
                                </div>
                                <p class="text-[9px] text-gray-400">${t.hint_search_always || 'Показывает переключатель веб-поиска прямо над полем ввода чата. По умолчанию выключен, при включении поиск работает для каждого ответа.'}</p>
                            </div>
                            <div id="search-params-container" class="space-y-3">
                                <div id="params-tavily" class="settings-item p-4 space-y-3 ${s.search_provider === 'tavily' ? '' : 'hidden'}">
                                    <div class="flex items-center gap-2 text-xs font-bold text-aru-500"><i data-lucide="key" class="w-4 h-4"></i> Tavily</div>
                                    <div class="p-2.5 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 text-[10px] rounded-xl">
                                        <i data-lucide="info" class="w-3 h-3 inline-block mr-1 align-text-bottom"></i> ${t.hint_tavily_limit || 'Облачный API. В бесплатном тарифе 1000 запросов.'}
                                    </div>
                                    <div>
                                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_tavily_key || 'Tavily API Key'}</label>
                                        <input type="password" id="inp-tavily-key" value="${esc(s.tavily_key || '')}" class="w-full p-2 rounded-lg text-xs outline-none">
                                    </div>
                                </div>
                                <div id="params-searxng" class="settings-item p-4 space-y-3 ${s.search_provider === 'searxng' ? '' : 'hidden'}">
                                    <div class="flex items-center gap-2 text-xs font-bold text-aru-500"><i data-lucide="server" class="w-4 h-4"></i> SearXNG</div>
                                    <div class="p-2.5 bg-yellow-50 dark:bg-yellow-900/20 text-yellow-600 dark:text-yellow-400 text-[10px] rounded-xl">
                                        <i data-lucide="info" class="w-3 h-3 inline-block mr-1 align-text-bottom"></i> ${t.hint_searxng_cors || 'Убедитесь, что ваш инстанс SearXNG отправляет заголовки CORS и возвращает формат JSON.'}
                                    </div>
                                    <div>
                                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_searxng_url || 'Instance URL'}</label>
                                        <input type="text" id="inp-searxng-url" value="${esc(s.searxng_url || '')}" placeholder="https://searx.be" class="w-full p-2 rounded-lg text-xs outline-none">
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-2 text-xs font-bold text-orange-500 uppercase tracking-widest">
                                <i data-lucide="share-2" class="w-4 h-4"></i>
                                ${t.label_transfer_settings || 'Data Transfer (WebRTC)'}
                            </div>
                            <div>
                                <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_stun_server || 'STUN Server'}</label>
                                <select id="inp-stun-strategy" onchange="SettingsController.updateTransferParams()" class="w-full p-2 rounded-lg text-xs outline-none">
                                    <option value="default" ${!s.stun_server || s.stun_server === 'stun:stun.l.google.com:19302' ? 'selected' : ''}>${t.label_stun_default || 'Google (По умолчанию)'}</option>
                                    <option value="custom" ${s.stun_server && s.stun_server !== 'stun:stun.l.google.com:19302' ? 'selected' : ''}>${t.label_stun_custom || 'Свой STUN сервер'}</option>
                                </select>
                                <input type="text" id="inp-stun-custom" value="${esc(s.stun_server || '')}" placeholder="stun:myserver.com:3478" class="w-full mt-2 p-2 rounded-lg text-xs outline-none ${!s.stun_server || s.stun_server === 'stun:stun.l.google.com:19302' ? 'hidden' : ''}">
                            </div>
                            <div>
                                <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_turn_server || 'TURN сервер (опционально)'}</label>
                                <input type="text" id="inp-turn-server" value="${esc(s.turn_server || '')}" placeholder="turn:turn.example.com:3478" class="w-full p-2 rounded-lg text-xs outline-none">
                                <div class="grid grid-cols-2 gap-2 mt-2">
                                    <input type="text" id="inp-turn-username" value="${esc(s.turn_username || '')}" placeholder="${t.label_turn_username || 'Логин TURN'}" class="w-full p-2 rounded-lg text-xs outline-none">
                                    <input type="password" id="inp-turn-credential" value="${esc(s.turn_credential || '')}" placeholder="${t.label_turn_credential || 'Пароль TURN'}" class="w-full p-2 rounded-lg text-xs outline-none">
                                </div>
                                <p class="text-[9px] text-gray-400 mt-1">${t.hint_turn_server || 'Нужен только если прямое P2P-соединение блокируется строгим NAT или мобильной сетью.'}</p>
                            </div>
                            <div>
                                <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.label_signaling_server || 'Signaling Server'}</label>
                                <select id="inp-signaling-strategy" onchange="SettingsController.updateTransferParams()" class="w-full p-2 rounded-lg text-xs outline-none">
                                    <option value="default" ${!s.signaling_server || s.signaling_server === 'peerjs-default' ? 'selected' : ''}>${t.label_signaling_default || 'PeerJS Cloud (По умолчанию)'}</option>
                                    <option value="custom" ${s.signaling_server && s.signaling_server !== 'peerjs-default' ? 'selected' : ''}>${t.label_signaling_custom || 'Свой сервер'}</option>
                                </select>
                                <input type="text" id="inp-signaling-custom" value="${esc(s.signaling_server || '')}" placeholder="https://peer.example.com:9000/myapp" class="w-full mt-2 p-2 rounded-lg text-xs outline-none ${!s.signaling_server || s.signaling_server === 'peerjs-default' ? 'hidden' : ''}">
                                <p class="text-[9px] text-gray-400 mt-1">${t.hint_signaling_server || 'PeerJS Cloud (peerjs-default) or custom server.'}</p>
                            </div>
                        </div>
                    </div>

                    <!-- Storage Tab -->
                    <div id="tab-storage" class="tab-content hidden space-y-4 animate-fade-in">
                        <!-- Filled dynamically by SettingsController.renderStorageTab() -->
                    </div>

                    <!-- Security & Biometrics Tab -->
                    <div id="tab-security" class="tab-content hidden space-y-6 animate-fade-in">
                        <div class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-3">
                                <div class="w-10 h-10 rounded-xl bg-aru-100 dark:bg-aru-900/40 text-aru-600 dark:text-aru-400 flex items-center justify-center">
                                    <i data-lucide="fingerprint" class="w-6 h-6"></i>
                                </div>
                                <div>
                                    <h4 class="text-base font-bold text-gray-800 dark:text-white">${t.settings_security_biometrics_title || 'Вход по биометрии'}</h4>
                                    <p class="text-xs text-gray-400">${t.settings_security_biometrics_desc || 'Используйте Touch ID, Face ID или системный сканер для быстрого входа в базу и доступа к настройкам.'}</p>
                                </div>
                            </div>

                            ${Auth.isWebAuthnSupported() ? `
                            <div class="settings-item p-4 flex items-center justify-between gap-4">
                                <div class="space-y-1">
                                    <label class="text-xs font-bold text-gray-700 dark:text-gray-200 block">${t.settings_security_biometrics_toggle || 'Разрешить биометрию на этом устройстве'}</label>
                                    <div id="biometrics-status-container" class="space-y-1.5">${SettingsController._biometricsStatusHtml(t, DB.dbPath || 'default')}</div>
                                </div>
                                <label class="relative inline-flex items-center cursor-pointer flex-shrink-0">
                                    <input type="checkbox" id="inp-biometrics-toggle" onchange="SettingsController.toggleBiometrics(this.checked)" ${Auth.hasBiometrics(DB.dbPath || 'default') ? 'checked' : ''} class="sr-only peer">
                                    <div class="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-aru-500"></div>
                                </label>
                            </div>
                            ` : `
                            <div class="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-amber-700 dark:text-amber-300 text-xs flex gap-2.5">
                                <i data-lucide="alert-triangle" class="w-4 h-4 flex-shrink-0 mt-0.5"></i>
                                <span>${t.settings_security_not_supported || 'Биометрическая аутентификация (WebAuthn) не поддерживается в этом браузере или отключена на устройстве.'}</span>
                            </div>
                            `}
                        </div>

                        <!-- Master Password Card -->
                        ${SettingsController._passwordCardHtml(s, t)}
                    </div>
                </div>

                <!-- Footer -->
                <footer class="settings-footer">
                    <button type="button" onclick="SettingsController.requestClose()" class="px-4 py-2 rounded-lg font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition">
                        ${t.btn_cancel || 'Отмена'}
                    </button>
                    <button type="button" onclick="app.saveAllSettings()" class="settings-primary-button font-semibold transition active:scale-[0.98]">
                        ${t.btn_save_settings_short || 'Сохранить'}
                    </button>
                </footer>
            </div>
        </div>`;

        modalContainer.innerHTML = html;
        SettingsController.app.applyTranslations(modalContainer);
        lucide.createIcons();
        SettingsController.initTabsScroller();
        SettingsController._isDirty = false;

        const dlg = document.getElementById('settings-dialog');
        if (dlg) {
            dlg.addEventListener('input', (e) => {
                if (e.target && e.target.closest('#tab-general, #tab-profile, #tab-dashboard, #tab-rss, #tab-network')) {
                    SettingsController._isDirty = true;
                }
            });
            dlg.addEventListener('change', (e) => {
                if (e.target && e.target.id === 'inp-mobile-hide-system-bars') {
                    SettingsController.previewMobileSystemBars(e.target.checked);
                }
                if (e.target && e.target.closest('#tab-general, #tab-profile, #tab-dashboard, #tab-rss, #tab-network')) {
                    SettingsController._isDirty = true;
                }
            });
        }
        if (SettingsController._escHandler) {
            document.removeEventListener('keydown', SettingsController._escHandler, true);
        }
        SettingsController._escHandler = (e) => {
            if (e.key !== 'Escape') return;
            if (document.getElementById('settings-model-picker')) {
                e.preventDefault();
                e.stopPropagation();
                SettingsController.closeModelPicker();
                return;
            }
            const revModal = document.getElementById('memory-revision-modal');
            if (revModal) {
                e.preventDefault();
                revModal.remove();
                return;
            }
            if (!document.getElementById('settings-dialog')) return;
            if (document.querySelector('.aru-dialog-root')) return;
            e.preventDefault();
            SettingsController.requestClose();
        };
        document.addEventListener('keydown', SettingsController._escHandler, true);

        SettingsController._memoryFilter = 'all';
        SettingsController._renderMemoryRows();
        SettingsController.renderStateTab();
        SettingsController.updateTokenBudgetPreview();
        SettingsController.validateCustomUrl(s.custom_url || '');
        if (initialTab && initialTab !== 'state') {
            SettingsController.switchTab(initialTab);
        }
    },

    // Phone-only horizontal tab strip: arrows appear only when the sections overflow.
    initTabsScroller: () => {
        const dialog = document.getElementById('settings-dialog');
        if (!dialog) return;
        const nav = dialog.querySelector('.settings-tabs');
        if (!nav || nav.dataset.scrollerBound === '1') return;
        nav.dataset.scrollerBound = '1';

        const prev = dialog.querySelector('.settings-tabs-arrow.is-prev');
        const next = dialog.querySelector('.settings-tabs-arrow.is-next');
        const step = () => Math.max(140, Math.round(nav.clientWidth * 0.7));

        const sync = () => {
            const max = nav.scrollWidth - nav.clientWidth;
            nav.classList.toggle('has-overflow', max > 2);
            if (prev) prev.disabled = nav.scrollLeft <= 2;
            if (next) next.disabled = nav.scrollLeft >= max - 2;
        };

        prev?.addEventListener('click', () => nav.scrollBy({ left: -step(), behavior: 'smooth' }));
        next?.addEventListener('click', () => nav.scrollBy({ left: step(), behavior: 'smooth' }));
        nav.addEventListener('scroll', sync, { passive: true });
        if (typeof ResizeObserver === 'function') new ResizeObserver(sync).observe(nav);
        sync();
    },

    // --- State dashboard tab ---

    // Single source of truth for the mascot image and its caption, thresholds match Heuristics.getPersonalityPrompt()
    _moodProfile(mood) {
        const m = Number.isFinite(mood) ? mood : 50;
        if (m > 90) return { mascot: 'wow', caption: 'state_mood_elated', fallback: 'В восторге' };
        if (m > 70) return { mascot: 'happy', caption: 'state_mood_happy', fallback: 'Весёлое' };
        if (m < 20) return { mascot: 'angry', caption: 'state_mood_angry', fallback: 'Раздражённое' };
        if (m < 40) return { mascot: 'sad', caption: 'state_mood_sad', fallback: 'Грустное' };
        return { mascot: 'normal', caption: 'state_mood_normal', fallback: 'Спокойное' };
    },

    renderStateTab: async () => {
        const el = document.getElementById('tab-state');
        if (!el) return;

        const t = state.translations || {};
        const s = state.userSettings;
        const p = state.personality;
        const stats = DB.getStats();
        const profile = SettingsController._moodProfile(p.mood);
        const num = (n) => Number(n || 0).toLocaleString(state.lang || undefined);

        const clamp = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

        const metricRow = (label, value, color) => `
            <div class="space-y-1.5">
                <div class="flex items-center justify-between text-[11px]">
                    <span class="font-bold text-gray-500 dark:text-gray-400">${label}</span>
                    <b class="text-gray-700 dark:text-gray-200">${clamp(value)}</b>
                </div>
                <div class="h-1.5 w-full settings-metric-track rounded-full overflow-hidden">
                    <div class="h-full ${color} rounded-full transition-all duration-500" style="width: ${clamp(value)}%"></div>
                </div>
            </div>`;

        const tile = (icon, value, label) => `
            <div class="settings-card p-4 space-y-1.5">
                <i data-lucide="${icon}" class="w-4 h-4 text-aru-500"></i>
                <div class="text-xl font-bold text-gray-800 dark:text-white">${value}</div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-gray-400 leading-tight">${label}</div>
            </div>`;

        const onOff = (isOn, onLabel, offLabel) => isOn
            ? `<span class="text-emerald-600 dark:text-emerald-400">${onLabel}</span>`
            : `<span class="text-gray-400">${offLabel}</span>`;

        const infoRow = (icon, label, value) => `
            <div class="flex items-center justify-between gap-3 py-2.5 border-b border-gray-100 dark:border-gray-800 last:border-0">
                <span class="flex items-center gap-2.5 text-xs text-gray-500 dark:text-gray-400 flex-shrink-0">
                    <i data-lucide="${icon}" class="w-4 h-4 text-aru-500"></i>
                    ${label}
                </span>
                <b class="text-xs text-gray-800 dark:text-gray-200 text-right truncate">${value}</b>
            </div>`;

        // Resolves the active model label from the selected provider
        const llmType = s.llm_type || 'gemini';
        const providerName = llmType === 'gemini' ? 'Google Gemini' : (llmType === 'openrouter' ? 'OpenRouter' : 'Custom API');
        const modelName = (llmType === 'gemini' ? s.gemini_model : llmType === 'openrouter' ? s.openrouter_model : s.custom_model) || '';
        const fbRaw = (llmType === 'gemini' ? s.gemini_fallback_models : llmType === 'openrouter' ? s.openrouter_fallback_models : s.custom_fallback_models) || '';
        const parsedQueue = LLMClient.parseModelList(modelName, fbRaw);
        const fbCount = parsedQueue.filter(m => m !== modelName).length;
        const fbBadge = fbCount > 0 ? ` <span class="text-[10px] text-aru-500 font-semibold">(+${fbCount})</span>` : '';
        const isConfigured = llmType === 'custom' ? !!s.custom_url : !!(llmType === 'gemini' ? s.gemini_key : s.openrouter_key);
        const telemetry = state.tokenTelemetry || {};
        const lastReq = telemetry.lastRequest;
        const usingFallbackModel = Boolean(lastReq && lastReq.provider === llmType && lastReq.model && lastReq.model !== modelName && parsedQueue.includes(lastReq.model));
        const activeDisplayModel = usingFallbackModel ? lastReq.model : modelName;
        const fallbackNote = usingFallbackModel
            ? ` <span class="text-[10px] text-amber-500 font-semibold">(${esc(t.token_popover_fallback_badge || 'резерв')})</span>`
            : '';
        const modelLabel = !isConfigured
            ? `<button type="button" onclick="SettingsController.switchTab('general')" class="text-amber-600 dark:text-amber-400 hover:underline font-bold">${t.state_model_not_set || 'Не настроена'}</button>`
            : (activeDisplayModel ? `${providerName} · ${esc(activeDisplayModel)}${fallbackNote}${fbBadge}` : `${providerName}${fbBadge}`);

        const pwdLabel = s.db_password
            ? `<span class="text-emerald-600 dark:text-emerald-400">${t.state_password_set || 'Установлен'}</span>`
            : `<button type="button" onclick="SettingsController.switchTab('security')" class="text-amber-600 dark:text-amber-400 hover:underline font-bold">${t.state_password_not_set || 'Не задан'}</button>`;

        const searchProvider = s.search_provider || 'none';
        const searchOn = searchProvider !== 'none';
        const searchName = searchProvider === 'tavily' ? 'Tavily' : (searchProvider === 'searxng' ? 'SearXNG' : esc(searchProvider));
        const searchLabel = searchOn
            ? `<span class="text-emerald-600 dark:text-emerald-400">${t.state_on || 'Вкл'} · ${searchName}</span>`
            : onOff(false, '', t.state_off || 'Выкл');

        const bioOn = s.biometrics_enabled === 'true' && Auth.hasBiometrics(DB.dbPath || 'default');
        const semStatus = semanticCore.getStatus();
        const semShort = semStatus.isMultilingual ? 'E5-Multilingual (RU/KZ/EN)' : 'MiniLM-Lite';
        const ramBadge = semStatus.detectedRamGb !== null ? `${semStatus.detectedRamGb} GB RAM` : 'Auto';
        const tokSummary = telemetry.sessionRequests > 0
            ? `${fmtTok(lastReq ? lastReq.promptTokens : 0)}↑ / ${fmtTok(lastReq ? lastReq.completionTokens : 0)}↓ · ${t.state_session_total || 'сессия'}: ${fmtTok((telemetry.sessionPromptTokens || 0) + (telemetry.sessionCompletionTokens || 0))}`
            : (t.state_tokens_none || 'Запросов пока не было');

        function fmtTok(v) {
            return TokenUtils.formatCompactTokens(v);
        }

        // Storage locations stack: the DB always lives in the browser cache, a local file and a cloud copy are additive
        const RS = window.RemoteStorage;
        const cloudConfigured = RS ? await RS.isConfigured() : false;
        const locations = [`<i data-lucide="hard-drive" class="w-3.5 h-3.5 inline-block text-gray-400"></i> ${t.state_storage_cache || 'Кэш браузера'}`];
        if (DB.fileHandle) locations.push(`<i data-lucide="file" class="w-3.5 h-3.5 inline-block text-gray-400"></i> ${t.state_storage_file || 'Файл'}`);
        if (cloudConfigured) {
            const cloudName = RS.isUnlocked() ? esc(RS.displayName() || t.state_storage_cloud || 'Облако') : (t.state_storage_cloud_locked || 'Облако (заблокировано)');
            locations.push(`<i data-lucide="cloud" class="w-3.5 h-3.5 inline-block text-gray-400"></i> ${cloudName}`);
        }

        el.innerHTML = `
            <div class="settings-card p-6 space-y-5">
                <div class="flex items-center gap-5">
                    <img src="media/emotions/${profile.mascot}.png" alt="Aru" class="w-24 h-24 object-contain flex-shrink-0 drop-shadow-sm">
                    <div class="min-w-0">
                        <div class="text-[10px] font-bold uppercase tracking-widest text-gray-400">${t.state_mood_title || 'Настроение Ару'}</div>
                        <div class="text-3xl font-bold text-gray-800 dark:text-white leading-tight">${clamp(p.mood)}<span class="text-sm font-bold text-gray-400">/100</span></div>
                        <div class="text-xs text-gray-500 dark:text-gray-400">${t[profile.caption] || profile.fallback}</div>
                    </div>
                </div>
                <div class="space-y-3">
                    ${metricRow(t.personality_mood || 'Настроение', p.mood, 'bg-aru-500')}
                    ${metricRow(t.personality_sarcasm || 'Сарказм', p.sarcasm, 'bg-purple-500')}
                    ${metricRow(t.personality_humor || 'Юмор', p.humor, 'bg-amber-500')}
                    ${metricRow(t.personality_affinity || 'Привязанность', p.affinity, 'bg-pink-500')}
                </div>
            </div>

            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
                ${tile('brain', num(stats.facts), t.state_stat_facts || 'Фактов в памяти')}
                ${tile('messages-square', num(stats.chats), t.state_stat_chats || 'Чатов в базе')}
                ${tile('send', num(stats.messagesSent), t.state_stat_sent || 'Отправлено')}
                ${tile('inbox', num(stats.messagesReceived), t.state_stat_received || 'Получено')}
            </div>

            <div class="settings-card p-5">
                <h4 class="text-sm font-bold text-gray-800 dark:text-white flex items-center gap-2 mb-2">
                    <i data-lucide="activity" class="w-4 h-4 text-aru-500"></i>
                    ${t.state_system_title || 'Система'}
                </h4>
                ${infoRow('cpu', t.state_label_model || 'Модель', modelLabel)}
                ${infoRow('brain-circuit', t.state_semantic_model || 'Семантическая память', `${esc(semShort)} · ${esc(ramBadge)}`)}
                ${infoRow('gauge', t.state_token_usage || 'Токены (послед. / сессия)', esc(tokSummary))}
                ${infoRow('lock', t.state_label_password || 'Защита паролем', pwdLabel)}
                ${infoRow('search', t.state_label_search || 'Поиск в интернете', searchLabel)}
                ${infoRow('fingerprint', t.state_label_biometrics || 'Биометрия', onOff(bioOn, t.state_on || 'Вкл', t.state_off || 'Выкл'))}
                <div class="py-2.5">
                    <div class="flex items-center gap-2.5 text-xs text-gray-500 dark:text-gray-400 mb-2">
                        <i data-lucide="database" class="w-4 h-4 text-aru-500"></i>
                        ${t.state_label_storage || 'Где хранится база'}
                    </div>
                    <div class="flex flex-wrap gap-2">
                        ${locations.map(l => `<span class="settings-item inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold text-gray-700 dark:text-gray-300">${l}</span>`).join('')}
                    </div>
                </div>
            </div>`;

        if (window.lucide) lucide.createIcons();
    },

    // --- Remote Storage tab ---

    renderStorageTab: async () => {
        const el = document.getElementById('tab-storage');
        if (!el) return;
        const t = state.translations || {};
        const s = state.userSettings;
        const RS = window.RemoteStorage;
        const isOpt = (curr, val) => (curr === val ? 'selected' : '');
        const p = SettingsController._storageProvider;

        const privacyNote = `
            <div class="p-3 bg-aru-50 dark:bg-aru-900/20 rounded-xl text-[11px] text-aru-700 dark:text-aru-300 flex gap-2">
                <i data-lucide="shield-check" class="w-4 h-4 flex-shrink-0 mt-0.5"></i>
                <span>${t.storage_privacy_note || 'Ключи шифруются на этом устройстве мастер-паролем и никуда не отправляются в открытом виде. Сам файл базы ключей не содержит - его можно копировать, переносить и переподключать свободно.'}</span>
            </div>`;

        const gdriveFields = `
            <div class="space-y-3">
                <div class="p-3 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 text-[11px] rounded-xl space-y-1.5">
                    <div class="font-bold flex items-center gap-1.5"><i data-lucide="info" class="w-3.5 h-3.5 text-blue-500"></i> ${t.remote_gdrive_hint_title || 'Подключение Google Drive (BYOK):'}</div>
                    <ol class="list-decimal list-inside space-y-1 text-[10px] text-blue-600 dark:text-blue-300/80">
                        <li>${t.remote_gdrive_step1 || 'В <a href="https://console.cloud.google.com/" target="_blank" class="underline font-semibold">Google Cloud Console</a> создайте проект и включите <b>Google Drive API</b>.'}</li>
                        <li>${t.remote_gdrive_step2 || 'В <b>OAuth consent screen</b> добавьте область <code>.../auth/drive.file</code> (или тестового пользователя).'}</li>
                        <li>${t.remote_gdrive_step3 || 'В <b>Credentials</b> создайте <b>OAuth Client ID</b> (тип <b>Web application</b>).'}</li>
                        <li>${t.remote_gdrive_step4 || 'В поле <b>Authorized JavaScript origins</b> добавьте адрес ниже:'}</li>
                    </ol>
                    <div class="flex items-center justify-between bg-white dark:bg-gray-900 px-2.5 py-1.5 rounded-lg text-[10px]">
                        <span class="font-mono text-gray-700 dark:text-gray-300 select-all">${window.location.origin}</span>
                        <button type="button" onclick="navigator.clipboard.writeText(window.location.origin); UI.showToast(window.aruState?.translations?.copied || 'Скопировано');" class="text-blue-600 dark:text-blue-400 font-bold hover:underline ml-2">${t.action_copy || 'Copy'}</button>
                    </div>
                </div>
                <div>
                    <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.remote_label_client_id || 'Client ID'}</label>
                    <input type="text" id="st-gdrive-client" placeholder="xxxxxxxx.apps.googleusercontent.com" class="w-full p-2 rounded-lg text-xs outline-none">
                </div>
                <button onclick="SettingsController.storageAuthorizeGdrive()" class="w-full py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-sm transition flex items-center justify-center gap-2">
                    <i data-lucide="key" class="w-4 h-4"></i> ${t.remote_btn_google || 'Авторизовать Google Drive'}
                </button>
            </div>`;

        const webdavFields = `
            <div class="space-y-3">
                <div class="p-3 bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300 text-[11px] rounded-xl space-y-1.5">
                    <div class="font-bold flex items-center gap-1.5"><i data-lucide="info" class="w-3.5 h-3.5 text-purple-500"></i> ${t.remote_webdav_hint_title || 'Подключение WebDAV:'}</div>
                    <p class="text-[10px] leading-relaxed text-purple-600 dark:text-purple-300/80">${t.remote_webdav_hint || 'Поддерживается Nextcloud, ownCloud, Synology или любой WebDAV. В браузере (PWA) сервер WebDAV должен иметь включённый CORS (методы PROPFIND, MKCOL, заголовок Depth), либо используйте обратный прокси на своём сервере (напр. /webdav).'}</p>
                </div>
                <div>
                    <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.remote_label_webdav_url || 'URL сервера'}</label>
                    <input type="text" id="st-webdav-url" placeholder="https://cloud.example.com/remote.php/dav/files/me" class="w-full p-2 rounded-lg text-xs outline-none">
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.remote_label_webdav_user || 'Пользователь'}</label>
                        <input type="text" id="st-webdav-user" class="w-full p-2 rounded-lg text-xs outline-none">
                    </div>
                    <div>
                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.remote_label_webdav_pass || 'Пароль / app-пароль'}</label>
                        <input type="password" id="st-webdav-pass" class="w-full p-2 rounded-lg text-xs outline-none">
                    </div>
                </div>
                <div>
                    <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.remote_label_webdav_path || 'Папка (необязательно)'}</label>
                    <input type="text" id="st-webdav-path" placeholder="aru" class="w-full p-2 rounded-lg text-xs outline-none">
                </div>
                <button onclick="SettingsController.storageConnectWebdav()" class="w-full py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-sm transition flex items-center justify-center gap-2">
                    <i data-lucide="plug" class="w-4 h-4"></i> ${t.remote_btn_connect || 'Подключить'}
                </button>
            </div>`;

        let body = '';
        const configured = await RS.isConfigured();

        if (!configured) {
            body = `
                <div class="settings-card p-5 space-y-4">
                    <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="cloud-off" class="w-4 h-4 text-gray-400"></i> ${t.storage_status_off || 'Облачное хранилище не подключено'}</h4>
                    <p class="text-xs text-gray-500">${t.storage_not_connected_desc || 'Подключите Google Drive или WebDAV, чтобы файл базы автоматически синхронизировался между устройствами. Подключение можно изменить или убрать в любой момент.'}</p>
                    <div class="settings-item flex p-1">
                        <button onclick="SettingsController.storageSetProvider('gdrive')" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${p === 'webdav' ? 'text-gray-500' : 'bg-aru-500 text-white shadow-sm'}">Google Drive</button>
                        <button onclick="SettingsController.storageSetProvider('webdav')" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${p === 'webdav' ? 'bg-aru-500 text-white shadow-sm' : 'text-gray-500'}">WebDAV</button>
                    </div>
                    ${p === 'gdrive' ? gdriveFields : webdavFields}
                </div>
                ${privacyNote}`;
        } else if (!RS.isUnlocked()) {
            body = `
                <div class="settings-card p-5 space-y-4">
                    <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="lock" class="w-4 h-4 text-amber-500"></i> ${RS.displayName() || 'Хранилище'}</h4>
                    <p class="text-xs text-gray-500">${t.storage_locked_desc || 'Профиль хранилища зашифрован мастер-паролем на этом устройстве. Разблокируйте его, чтобы включить синхронизацию.'}</p>
                    <div class="flex gap-2">
                        <button onclick="SettingsController.storageUnlock()" class="flex-1 py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-sm transition flex items-center justify-center gap-2">
                            <i data-lucide="unlock" class="w-4 h-4"></i> ${t.storage_unlock || 'Разблокировать'}
                        </button>
                        <button onclick="SettingsController.storageDisconnect()" class="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/35 font-bold text-sm transition flex items-center gap-2">
                            <i data-lucide="unplug" class="w-4 h-4"></i> ${t.storage_disconnect || 'Отключить'}
                        </button>
                    </div>
                </div>
                ${privacyNote}`;
        } else {
            const lastSync = RS.getLastSyncAt();
            const syncLabel = lastSync ? new Date(lastSync).toLocaleString() : (t.storage_never_synced || 'ещё не синхронизировано');
            const engine = window.SyncEngine;
            const v2 = !!(engine && engine.isEnabled());
            const v2Last = v2 ? engine.getLastSyncAt() : 0;
            const v2Label = v2Last ? new Date(v2Last).toLocaleString() : (t.storage_never_synced || 'ещё не синхронизировано');
            const v2Block = v2 ? `
                <div class="settings-card is-accent-emerald p-5 space-y-3">
                    <div class="flex items-center justify-between">
                        <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="git-merge" class="w-4 h-4 text-emerald-500"></i> ${t.storage_v2_title || 'Слияние изменений'}</h4>
                        <span class="text-[10px] font-bold text-emerald-500 uppercase tracking-widest">${t.storage_v2_on || 'Включено'}</span>
                    </div>
                    <div class="text-xs text-gray-500 space-y-1">
                        <div class="flex justify-between"><span>${t.storage_v2_updated || 'Данные обновлены'}</span><b class="text-gray-700 dark:text-gray-300">${v2Label}</b></div>
                        <div class="flex justify-between gap-4"><span>${t.storage_v2_base || 'Рабочая область'}</span><b class="text-gray-700 dark:text-gray-300 font-mono text-[10px] truncate">${esc((v2 && engine.getBaseId()) || '-')}</b></div>
                    </div>
                    <label class="flex items-start gap-2 text-xs text-gray-600 dark:text-gray-300">
                        <input type="checkbox" id="inp-sync-trust" ${v2 && engine.hasTrustedDevice() ? 'checked' : ''} onchange="SettingsController.storageToggleTrust(this.checked)" class="w-4 h-4 mt-0.5 accent-emerald-500">
                        <span>${t.storage_v2_trust || 'Доверять этому устройству - не спрашивать пароль при запуске'}</span>
                    </label>
                    <button onclick="SettingsController.storageForgetDevice()" class="w-full py-2.5 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/35 font-bold text-xs transition">
                        ${t.storage_v2_forget || 'Забыть это устройство'}
                    </button>
                    <p class="text-[10px] text-gray-400">${t.storage_v2_hint || 'Устройства обмениваются зашифрованными снимками и объединяют изменения автоматически: раз в 25 секунд при открытом приложении и сразу при возврате к вкладке.'}</p>
                </div>` : `
                <div class="settings-card p-5 space-y-3">
                    <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="file-archive" class="w-4 h-4 text-gray-400"></i> ${t.storage_v2_off_title || 'Простой режим: файл базы целиком'}</h4>
                    <p class="text-[11px] text-gray-500">${t.storage_v2_off_desc || 'Сейчас в облако отправляется вся база целиком, и последнее сохранение побеждает. Включите слияние изменений, чтобы устройства объединяли правки и не перезаписывали работу друг друга.'}</p>
                    <button onclick="SettingsController.storageEnableV2()" class="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs transition flex items-center justify-center gap-2">
                        <i data-lucide="git-merge" class="w-4 h-4"></i> ${t.storage_v2_enable || 'Включить слияние изменений'}
                    </button>
                </div>`;
            body = `
                <div class="settings-card p-5 space-y-3">
                    <div class="flex items-center justify-between">
                        <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="cloud" class="w-4 h-4 text-sky-500"></i> ${esc(RS.displayName())}</h4>
                        <span class="text-[10px] font-bold text-sky-500 uppercase tracking-widest">${t.storage_status_on || 'Активно'}</span>
                    </div>
                    <div class="text-xs text-gray-500 space-y-1">
                        <div class="flex justify-between"><span>${t.storage_label_file || 'Файл'}</span><b class="text-gray-700 dark:text-gray-300">${esc(RS.profile?.fileName || '-')}</b></div>
                        <div class="flex justify-between"><span>${t.storage_label_last_sync || 'Последняя синхронизация'}</span><b class="text-gray-700 dark:text-gray-300">${syncLabel}</b></div>
                    </div>
                </div>

                ${v2Block}

                ${v2 ? '' : `
                <div class="settings-card p-5 space-y-4">
                    <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="refresh-cw" class="w-4 h-4 text-aru-500"></i> ${t.storage_sync_settings || 'Параметры синхронизации'}</h4>
                    <div>
                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.storage_label_sync_mode || 'Режим синхронизации'}</label>
                        <select id="inp-remote-sync-mode" class="w-full p-2 rounded-lg text-xs outline-none">
                            <option value="auto" ${isOpt(s.remote_sync_mode, 'auto')}>${t.storage_mode_auto || 'Авто (при каждом сохранении)'}</option>
                            <option value="manual" ${isOpt(s.remote_sync_mode, 'manual')}>${t.storage_mode_manual || 'Вручную'}</option>
                        </select>
                    </div>
                    <div>
                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.storage_label_conflict || 'При конфликте версий'}</label>
                        <select id="inp-remote-conflict" class="w-full p-2 rounded-lg text-xs outline-none">
                            <option value="ask" ${isOpt(s.remote_conflict, 'ask')}>${t.storage_conflict_ask || 'Спрашивать'}</option>
                            <option value="local" ${isOpt(s.remote_conflict, 'local')}>${t.storage_conflict_local || 'Локальная версия важнее'}</option>
                            <option value="remote" ${isOpt(s.remote_conflict, 'remote')}>${t.storage_conflict_remote || 'Удалённая версия важнее'}</option>
                        </select>
                    </div>
                    <div>
                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.storage_label_poll || 'Проверка изменений (минут, 0 - выкл.)'}</label>
                        <input type="number" min="0" id="inp-remote-poll" value="${esc(s.remote_poll || '0')}" class="w-full p-2 rounded-lg text-xs outline-none">
                    </div>
                    <p class="text-[10px] text-gray-400">${t.storage_conflict_hint || 'Блокировки базы между устройствами нет: побеждает версия, сохранённая позже. При сомнениях скачивайте удалённую копию отдельным файлом.'}</p>
                </div>`}

                <div class="settings-card p-5 space-y-3">
                    <div class="grid grid-cols-2 gap-2">
                        <button onclick="SettingsController.storageSyncNow()" class="py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-xs transition flex items-center justify-center gap-2">
                            <i data-lucide="upload-cloud" class="w-4 h-4"></i> ${t.storage_sync_now || 'Синхронизировать'}
                        </button>
                        <button onclick="SettingsController.storageCheckRemote()" class="settings-item py-3 font-bold text-xs text-gray-600 dark:text-gray-300 hover:text-aru-500 transition flex items-center justify-center gap-2">
                            <i data-lucide="download-cloud" class="w-4 h-4"></i> ${t.storage_check_remote || 'Проверить удалённо'}
                        </button>
                    </div>
                    <button onclick="SettingsController.storageDisconnect()" class="w-full py-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/35 font-bold text-xs transition flex items-center justify-center gap-2">
                        <i data-lucide="unplug" class="w-4 h-4"></i> ${t.storage_disconnect || 'Отключить хранилище'}
                    </button>
                </div>
                ${privacyNote}`;
        }

        const downloadBlock = `
            <div class="settings-card p-5 space-y-3">
                <h4 class="text-sm font-bold flex items-center gap-2"><i data-lucide="database" class="w-4 h-4 text-aru-500"></i> ${t.storage_download_title || 'Скачать базу'}</h4>
                <p class="text-xs text-gray-500">${t.storage_download_desc || 'Сохраните текущую актуальную базу в файл .sqlite на это устройство. Файл подходит для резервной копии и переноса на другое устройство.'}</p>
                <button onclick="SettingsController.downloadDatabase()" class="w-full py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-xs transition flex items-center justify-center gap-2">
                    <i data-lucide="download" class="w-4 h-4"></i> ${t.storage_download_btn || 'Скачать файл базы'}
                </button>
            </div>`;

        const passwordRequiredBanner = (!configured && !s.db_password) ? `
            <div class="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-amber-800 dark:text-amber-200 space-y-2.5">
                <div class="flex items-start gap-2.5 text-xs">
                    <i data-lucide="alert-triangle" class="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5"></i>
                    <span class="leading-relaxed">${t.storage_require_password_banner || 'Для подключения Google Drive или WebDAV нужен мастер-пароль (им шифруются учётные данные облака). Скачивать локальный файл базы можно и без пароля.'}</span>
                </div>
                <button type="button" onclick="SettingsController.switchTab('security')" class="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs transition inline-flex items-center gap-1.5">
                    <i data-lucide="key-round" class="w-3.5 h-3.5"></i>
                    <span>${t.storage_go_to_security || 'Перейти к установке пароля'}</span>
                </button>
            </div>` : '';

        el.innerHTML = downloadBlock + passwordRequiredBanner + body;
        if (window.lucide) lucide.createIcons();
        if ((!configured && p === 'gdrive') || (configured && RS.profile?.type === 'gdrive')) {
            RemoteAdapters.gdrive._ensureGisLoaded().catch(() => {});
        }
    },

    downloadDatabase: async () => {
        const t = state.translations || {};
        if (!DB.db) {
            UI.showToast(t.storage_download_unavailable || 'База ещё не создана', 'alert-circle');
            return;
        }
        try {
            await DB.exportToFile('aru_db');
            UI.showToast(t.storage_download_done || 'Файл базы сохранён', 'check-circle');
        } catch (e) {
            console.error('downloadDatabase failed', e);
            UI.showToast(t.storage_download_failed || 'Не удалось сохранить файл базы', 'alert-circle');
        }
    },

    storageSetProvider: (p) => {
        SettingsController._storageProvider = p;
        SettingsController.renderStorageTab();
    },

    _requireMasterPasswordForCloud: () => {
        if (!state.userSettings?.db_password) {
            const t = state.translations || {};
            UI.showToast(t.alert_set_password_first_cloud || 'Сначала задайте мастер-пароль в разделе Безопасность, чтобы подключить облако.', 'alert-circle');
            SettingsController.switchTab('security');
            return false;
        }
        return true;
    },

    storageAuthorizeGdrive: async () => {
        if (!SettingsController._requireMasterPasswordForCloud()) return;
        const t = state.translations || {};
        const clientId = document.getElementById('st-gdrive-client')?.value.trim();
        if (!clientId) return UI.showToast(t.remote_alert_client_id || 'Введите Client ID вашего Google Cloud проекта', 'alert-circle');
        try {
            const tokens = await RemoteAdapters.gdrive.authorize(clientId);
            const profile = {
                type: 'gdrive',
                clientId,
                accessToken: tokens.accessToken,
                accessTokenExp: Date.now() + (tokens.expiresIn || 3600) * 1000,
                fileName: 'aru_database.sqlite',
                createdAt: Date.now()
            };
            SettingsController.app.promptPassword(async (pwd) => {
                try {
                    await RemoteStorage.saveProfile(profile, pwd);
                    await SettingsController.app.refreshRemoteSync();
                    await SettingsController.app.completeRemoteLink();
                    SettingsController.renderStorageTab();
                } catch (e) {
                    await UI.alert((t.remote_error_setup || 'Не удалось настроить облачное хранилище') + ': ' + e.message);
                }
            });
        } catch (e) {
            console.error('Google authorization error:', e);
            await UI.alert((t.remote_error_setup || 'Ошибка авторизации Google') + ': ' + e.message);
        }
    },

    storageConnectWebdav: () => {
        if (!SettingsController._requireMasterPasswordForCloud()) return;
        const t = state.translations || {};
        const url = document.getElementById('st-webdav-url')?.value.trim();
        const username = document.getElementById('st-webdav-user')?.value.trim();
        const password = document.getElementById('st-webdav-pass')?.value;
        const davPath = document.getElementById('st-webdav-path')?.value.trim();
        if (!url || !username || !password) return UI.showToast(t.remote_alert_webdav_fields || 'Заполните URL, имя пользователя и пароль', 'alert-circle');
        const profile = { type: 'webdav', url, username, password, davPath, fileName: 'aru_database.sqlite', createdAt: Date.now() };
        SettingsController.app.promptPassword(async (pwd) => {
            try {
                await RemoteStorage.saveProfile(profile, pwd);
                await SettingsController.app.refreshRemoteSync();
                await SettingsController.app.completeRemoteLink();
                SettingsController.renderStorageTab();
            } catch (e) {
                await UI.alert((t.remote_error_setup || 'Не удалось настроить облачное хранилище') + ': ' + e.message);
            }
        });
    },

    storageUnlock: () => {
        if (!SettingsController._requireMasterPasswordForCloud()) return;
        const t = state.translations || {};
        SettingsController.app.promptPassword(async (pwd) => {
            try {
                await RemoteStorage.unlock(pwd);
                await SettingsController.app.refreshRemoteSync();
            } catch (e) {
                console.warn('storageUnlock failed', e);
                await UI.alert(t.storage_unlock_failed || 'Не удалось разблокировать хранилище. Используется тот же пароль, что и у базы данных.');
            }
            SettingsController.renderStorageTab();
        });
    },

    storageEnableV2: () => {
        if (!SettingsController._requireMasterPasswordForCloud()) return;
        const t = state.translations || {};
        SettingsController.app.promptPassword(async (pwd) => {
            try {
                await window.SyncEngine.enableWorkspace({ password: pwd });
                UI.showToast(t.storage_v2_enabled || 'Слияние изменений включено', 'git-merge');
            } catch (e) {
                console.error('storageEnableV2 failed', e);
                await UI.alert((t.storage_v2_enable_failed || 'Не удалось включить слияние изменений') + ': ' + e.message);
            }
            SettingsController.renderStorageTab();
        });
    },

    storageToggleTrust: (on) => {
        try { window.SyncEngine?.setTrustDevice?.(!!on); } catch (e) { console.warn('toggle trust failed', e); }
        SettingsController.renderStorageTab();
    },

    storageForgetDevice: async () => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.storage_v2_forget_confirm || 'Забыть это устройство? При следующем запуске понадобится пароль базы.'))) return;
        try {
            window.SyncEngine?.setTrustDevice?.(false);
            window.SyncEngine?.forgetTrusted?.();
            UI.showToast(t.storage_v2_forgotten || 'Устройство забыто', 'shield-off');
        } catch (e) {
            console.warn('forget device failed', e);
        }
        SettingsController.renderStorageTab();
    },

    storageSyncNow: async () => {
        if (window.SyncEngine?.isEnabled?.()) {
            const res = await window.SyncEngine.syncNow('manual');
            if (res && res.error) UI.showToast(res.error, 'alert-circle');
            else UI.showToast(state.translations?.storage_sync_done || 'Синхронизировано', 'check-circle');
            SettingsController.renderStorageTab();
            return;
        }
        try {
            await RemoteStorage.pushNow(DB.db.export());
        } catch (e) {
            await UI.alert(e.message);
        }
        SettingsController.renderStorageTab();
    },

    storageCheckRemote: async () => {
        const t = state.translations || {};
        if (window.SyncEngine?.isEnabled?.()) {
            const res = await window.SyncEngine.syncNow('manual');
            if (res && res.error) UI.showToast(res.error, 'alert-circle');
            else UI.showToast(t.storage_check_ok || 'Удалённая копия актуальна, расхождений нет.', 'check-circle');
            SettingsController.renderStorageTab();
            return;
        }
        try {
            const localTS = parseInt((DB.getSettings() || {}).last_save_ts) || 0;
            const cmp = await RemoteStorage.compareWithRemote(localTS);
            if (cmp === 'remote') {
                const info = await RemoteStorage.getRemoteInfo();
                const choice = await RemoteStorage.showConflictDialog(info);
                if (choice === 'remote') {
                    await DB.applyRemoteBytes(await RemoteStorage.pullBytes());
                } else if (choice === 'local') {
                    await RemoteStorage.pushNow(DB.db.export());
                } else if (choice === 'copy') {
                    const bytes = await RemoteStorage.pullBytes();
                    const blob = new Blob([bytes], { type: 'application/x-sqlite3' });
                    const url = window.URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    document.body.appendChild(a);
                    a.href = url;
                    a.download = 'aru_remote_copy.sqlite';
                    a.onclick = () => {
                        setTimeout(() => {
                            document.body.removeChild(a);
                            window.URL.revokeObjectURL(url);
                        }, 1500);
                    };
                    a.click();
                }
            } else {
                UI.showToast(t.storage_check_ok || 'Удалённая копия актуальна, расхождений нет.', 'check-circle');
            }
        } catch (e) {
            await UI.alert(e.message);
        }
        SettingsController.renderStorageTab();
    },

    storageDisconnect: async () => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.storage_disconnect_confirm || 'Отключить облачное хранилище? Локальная база останется на этом устройстве, файл на сервере не удаляется.'))) return;
        try { await window.SyncEngine?.disable?.(); } catch (e) { /* ignore */ }
        await RemoteStorage.disconnect();
        SettingsController.app.updateSyncStatus(DB.fileHandle ? 'synced' : 'cache');
        SettingsController.renderStorageTab();
    },

    _passwordCardHtml: (s, t) => {
        const hasPassword = !!(s && s.db_password);
        const title = hasPassword
            ? (t.settings_security_password_title || 'Пароль базы')
            : (t.settings_security_password_set_title || 'Задать мастер-пароль');
        const desc = hasPassword
            ? (t.settings_security_password_desc || 'Мастер-пароль используется для входа в базу, доступа к настройкам и шифрования облачного профиля.')
            : (t.settings_security_password_set_desc || 'Сейчас база открывается без пароля. Задайте мастер-пароль, чтобы защитить доступ, включить биометрию и подключить облачное хранилище.');
        const hint = hasPassword
            ? (t.settings_security_password_hint || 'Пароль нельзя восстановить. После смены потребуется заново подтвердить биометрию, а облачный профиль будет перешифрован новым паролем.')
            : (t.settings_security_password_set_hint || 'Пароль нельзя восстановить - запомните его или сохраните в менеджере паролей. После установки он будет запрашиваться при входе и в настройках.');
        const btnLabel = hasPassword
            ? (t.settings_security_password_change || 'Изменить пароль')
            : (t.settings_security_password_set_btn || 'Установить пароль');
        const currentField = hasPassword ? `
                                <div>
                                    <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_security_password_current || 'Текущий пароль'}</label>
                                    <input type="password" id="inp-pwd-current" autocomplete="current-password" class="w-full p-2 rounded-lg text-xs outline-none">
                                </div>` : '';
        return `
                        <div id="settings-password-card" class="settings-card p-5 space-y-4">
                            <div class="flex items-center gap-3">
                                <div class="w-10 h-10 rounded-xl bg-aru-100 dark:bg-aru-900/40 text-aru-600 dark:text-aru-400 flex items-center justify-center shrink-0">
                                    <i data-lucide="key-round" class="w-6 h-6"></i>
                                </div>
                                <div>
                                    <h4 class="text-base font-bold text-gray-800 dark:text-white">${title}</h4>
                                    <p class="text-xs text-gray-400">${desc}</p>
                                </div>
                            </div>

                            <div class="space-y-3">${currentField}
                                <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div>
                                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_security_password_new || 'Новый пароль'}</label>
                                        <input type="password" id="inp-pwd-new" autocomplete="new-password" class="w-full p-2 rounded-lg text-xs outline-none">
                                    </div>
                                    <div>
                                        <label class="text-[10px] font-bold text-gray-500 uppercase block mb-1">${t.settings_security_password_repeat || 'Повторите новый пароль'}</label>
                                        <input type="password" id="inp-pwd-confirm" autocomplete="new-password" class="w-full p-2 rounded-lg text-xs outline-none">
                                    </div>
                                </div>
                                <div class="p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-amber-700 dark:text-amber-300 text-[11px] flex gap-2.5">
                                    <i data-lucide="alert-triangle" class="w-4 h-4 flex-shrink-0 mt-0.5"></i>
                                    <span>${hint}</span>
                                </div>
                                <button onclick="SettingsController.changeDbPassword()" class="w-full py-3 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-sm transition flex items-center justify-center gap-2 active:scale-95">
                                    <i data-lucide="key" class="w-4 h-4"></i> ${btnLabel}
                                </button>
                            </div>
                        </div>`;
    },

    _biometricsStatusHtml: (t = state.translations || {}, dbKey = (DB.dbPath || 'default')) => {
        if (!Auth.hasBiometrics(dbKey)) {
            return `<p class="text-[11px] text-gray-400">${esc(t.toast_biometrics_disabled || 'Биометрия не настроена')}</p>`;
        }
        const mode = Auth.getBiometricsMode(dbKey);
        const isPrf = mode === 'prf';
        const statusText = esc(t.toast_biometrics_enabled || 'Биометрия активна');
        const badgeLabel = isPrf
            ? esc(t.settings_security_bio_mode_prf || 'Аппаратный ключ PRF')
            : esc(t.settings_security_bio_mode_idb || 'Базовый режим браузера');
        const hintText = isPrf
            ? esc(t.settings_security_bio_mode_prf_hint || 'Ключ расшифровки создается аппаратным чипом устройства (максимальная защита).')
            : esc(t.settings_security_bio_mode_idb_hint || 'Браузер не поддерживает WebAuthn PRF. Ключ хранится в IndexedDB для разблокировки интерфейса, но не защищает от доступа через DevTools.');
        const badgeClass = isPrf
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800/50'
            : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800/50';
        return `
            <div class="flex flex-wrap items-center gap-2">
                <span class="text-[11px] text-gray-500 dark:text-gray-400">${statusText}</span>
                <span class="inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-semibold ${badgeClass}">${badgeLabel}</span>
            </div>
            <p class="text-[10px] leading-snug text-gray-400">${hintText}</p>`;
    },

    refreshBiometricsStatus: () => {
        const dbKey = DB.dbPath || 'default';
        const container = document.getElementById('biometrics-status-container');
        if (container) {
            container.innerHTML = SettingsController._biometricsStatusHtml(state.translations || {}, dbKey);
        }
        const toggle = document.getElementById('inp-biometrics-toggle');
        if (toggle) {
            toggle.checked = Auth.hasBiometrics(dbKey);
        }
    },

    toggleBiometrics: async (enable) => {
        const t = state.translations || {};
        const dbKey = DB.dbPath || 'default';
        if (enable) {
            if (!state.userSettings?.db_password) {
                const toggle = document.getElementById('inp-biometrics-toggle');
                if (toggle) toggle.checked = false;
                UI.showToast(t.alert_set_password_first_bio || 'Сначала задайте мастер-пароль в разделе Безопасность.', 'alert-circle');
                return;
            }
            SettingsController.app.promptPassword(async (pwd) => {
                try {
                    await Auth.registerBiometrics(pwd, dbKey, state.userSettings?.user_name || 'Aru User');
                    DB.saveSetting('biometrics_enabled', 'true');
                    state.userSettings = { ...state.userSettings, biometrics_enabled: 'true' };
                    UI.showToast(t.toast_biometrics_enabled || 'Биометрия успешно подключена!', 'check-circle');
                } catch (e) {
                    console.error('Error enabling biometrics', e);
                    const toggle = document.getElementById('inp-biometrics-toggle');
                    if (toggle) toggle.checked = false;
                    if (e.name !== 'NotAllowedError') {
                        await UI.alert((t.alert_biometrics_failed || 'Ошибка биометрии: ') + e.message);
                    }
                }
                SettingsController.refreshBiometricsStatus();
                SettingsController.switchTab('security');
            }, () => {
                const toggle = document.getElementById('inp-biometrics-toggle');
                if (toggle) toggle.checked = false;
            });
        } else {
            Auth.removeBiometrics(dbKey);
            DB.saveSetting('biometrics_enabled', 'false');
            state.userSettings = { ...state.userSettings, biometrics_enabled: 'false' };
            UI.showToast(t.toast_biometrics_disabled || 'Биометрия отключена на этом устройстве.', 'shield-off');
            SettingsController.refreshBiometricsStatus();
            SettingsController.switchTab('security');
        }
    },

    changeDbPassword: async () => {
        const t = state.translations || {};
        const dbKey = DB.dbPath || 'default';
        const hasPassword = !!state.userSettings?.db_password;
        const currentEl = document.getElementById('inp-pwd-current');
        const newEl = document.getElementById('inp-pwd-new');
        const confirmEl = document.getElementById('inp-pwd-confirm');
        if (!newEl || !confirmEl || (hasPassword && !currentEl)) return;

        const current = currentEl ? currentEl.value : '';
        const next = newEl.value;

        if ((hasPassword && !current) || !next || !confirmEl.value) {
            UI.showToast(t.alert_password_fields_required || 'Заполните все поля пароля.', 'alert-circle');
            return;
        }
        if (next !== confirmEl.value) {
            UI.showToast(t.alert_password_mismatch || 'Новый пароль и подтверждение не совпадают.', 'alert-circle');
            return;
        }
        if (next.length < 6) {
            UI.showToast(t.alert_password_short || 'Пароль слишком короткий - минимум 6 символов.', 'alert-circle');
            return;
        }
        if (hasPassword && next === current) {
            UI.showToast(t.alert_password_same || 'Новый пароль совпадает с текущим.', 'alert-circle');
            return;
        }

        if (hasPassword) {
            const valid = await Auth.verifyPassword(current, state.userSettings.db_password);
            if (!valid) {
                await UI.alert(t.alert_wrong_password || 'Неверный пароль');
                currentEl.value = '';
                currentEl.focus();
                return;
            }
        }

        // A locked cloud profile is sealed with the old password and becomes undecryptable after the change
        const RS = window.RemoteStorage;
        const cloudConfigured = RS ? await RS.isConfigured() : false;
        if (cloudConfigured && !RS.isUnlocked()) {
            if (!(await UI.confirm(t.alert_password_cloud_locked || 'Облачное хранилище подключено, но заблокировано. После смены пароля разблокировать его не получится - придётся подключить заново. Продолжить?'))) return;
        }

        try {
            const hash = await Auth.hashPassword(next);
            DB.saveSetting('db_password', hash);
            await DB.save();
            state.userSettings = { ...state.userSettings, db_password: hash };

            if (cloudConfigured && RS.isUnlocked() && RS.profile) {
                try {
                    await RS.saveProfile(RS.profile, next);
                } catch (e) {
                    console.error('Failed to re-encrypt remote profile', e);
                    await UI.alert(t.alert_password_remote_failed || 'Пароль изменён, но облачный профиль не удалось перешифровать. Переподключите хранилище.');
                }
            }

            // The cloud keyfile is wrapped with the master password too; re-wrap
            // it or joining devices would be locked out of the workspace.
            if (window.SyncEngine?.isEnabled?.()) {
                try {
                    await window.SyncEngine.rewrapKeyfile(next);
                } catch (e) {
                    console.error('Failed to re-wrap sync keyfile', e);
                    await UI.alert(t.alert_password_sync_key_failed || 'Пароль изменён, но ключ синхронизации в облаке не удалось перешифровать. Откройте Настройки → Хранилище и включите синхронизацию заново.');
                }
            }

            // The biometric record holds the old password encrypted, so it is re-registered with the new one
            if (Auth.hasBiometrics(dbKey)) {
                try {
                    await Auth.registerBiometrics(next, dbKey, state.userSettings?.user_name || 'Aru User');
                } catch (e) {
                    if (e.name !== 'NotAllowedError') console.error('Biometrics re-registration failed', e);
                    Auth.removeBiometrics(dbKey);
                    DB.saveSetting('biometrics_enabled', 'false');
                    state.userSettings = { ...state.userSettings, biometrics_enabled: 'false' };
                    await UI.alert(t.alert_password_bio_reset || 'Биометрию не удалось перерегистрировать - она отключена. Включите её заново.');
                }
                SettingsController.refreshBiometricsStatus();
            }

            UI.showToast(hasPassword ? (t.toast_password_changed || 'Пароль базы успешно изменён.') : (t.toast_password_set || 'Мастер-пароль успешно установлен.'), 'check-circle');
            if (currentEl) currentEl.value = '';
            newEl.value = '';
            confirmEl.value = '';
            if (!hasPassword) {
                const cardEl = document.getElementById('settings-password-card');
                if (cardEl) {
                    cardEl.outerHTML = SettingsController._passwordCardHtml(state.userSettings, t);
                    if (window.lucide) lucide.createIcons();
                }
                SettingsController.renderStorageTab();
                SettingsController.renderStateTab();
            }
        } catch (e) {
            console.error('changeDbPassword failed', e);
            await UI.alert((t.alert_password_change_failed || 'Не удалось изменить пароль: ') + e.message);
        }
    },

    validateCustomUrl: (val) => {
        const warn = document.getElementById('mixed-content-warning');
        if (!warn) return;
        if (SettingsController.checkMixedContent(val)) {
            warn.classList.remove('hidden');
        } else {
            warn.classList.add('hidden');
        }
    },
};
