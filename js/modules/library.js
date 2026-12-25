/*
---ARU-LAB.SPACE---ALMATY---2026---
Artifact library controller managing the display and interaction of saved applications and documents.
---chat.aru-lab.space---PWA---
*/
import { CanvasManager } from './canvas.js';
import { DB } from './db.js';
import { UI } from './ui.js';
import { ChatController } from './chatController.js';
import { aruGlobalState as state } from './aruState.js';

export const Library = {
    state: {
        filterType: 'all', // all, app, game, doc, analytics
        searchQuery: '',
        viewMode: 'grid'
    },

    toggleViewMode() {
        this.state.viewMode = this.state.viewMode === 'grid' ? 'list' : 'grid';
        const btn = document.getElementById('lib-view-toggle');
        if (btn) {
            btn.innerHTML = `<i data-lucide="${this.state.viewMode === 'list' ? 'layout-grid' : 'list'}" class="w-4 h-4"></i>`;
            lucide.createIcons();
        }
        this.loadModules();
    },

    open() {
        this.renderModal();
        this.loadModules();
    },

    renderModal() {
        const appState = window.aruState || {};
        const t = appState.translations || {};
        const allowedFilters = ['all', 'game', 'app', 'doc', 'analytics'];
        const ft = allowedFilters.includes(this.state.filterType) ? this.state.filterType : 'all';
        this.state.filterType = ft;
        const viewIcon = this.state.viewMode === 'list' ? 'layout-grid' : 'list';
        const filterTypes = [
            { id: 'game', icon: 'gamepad-2', activeColor: 'text-orange-600 dark:text-orange-400', label: t.lib_type_game || t.lib_label_game || 'Aru Game' },
            { id: 'app', icon: 'layout', activeColor: 'text-purple-600 dark:text-purple-400', label: t.lib_type_app || t.lib_label_app || 'Aru App' },
            { id: 'doc', icon: 'file-text', activeColor: 'text-emerald-600 dark:text-emerald-400', label: t.lib_type_doc || t.lib_label_doc || 'Aru Doc' },
            { id: 'analytics', icon: 'bar-chart-3', activeColor: 'text-blue-600 dark:text-blue-400', label: t.lib_type_analytics || t.lib_label_analytics || 'AnDoc' }
        ];
        const allBtnCls = ft === 'all'
            ? 'px-2.5 h-8 text-xs font-medium rounded-lg whitespace-nowrap bg-white dark:bg-gray-700 shadow-sm text-gray-900 dark:text-white transition'
            : 'px-2.5 h-8 text-xs font-medium rounded-lg whitespace-nowrap text-gray-500 hover:text-gray-700 dark:text-gray-400 transition';
        const typeButtonsHtml = filterTypes.map(item => {
            const isActive = ft === item.id;
            const cls = isActive
                ? `w-8 h-8 flex items-center justify-center rounded-lg bg-white dark:bg-gray-700 shadow-sm ${item.activeColor} transition`
                : 'w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 transition';
            return `<button type="button" onclick="window.Library.setFilter('${item.id}')" id="lib-filter-${item.id}" class="${cls}" title="${UI.escapeHTML(item.label)}" aria-label="${UI.escapeHTML(item.label)}" aria-pressed="${isActive}"><i data-lucide="${item.icon}" class="w-4 h-4"></i></button>`;
        }).join('');
        const html = `
        <div id="modal-library-overlay" class="fixed top-[60px] md:top-[72px] inset-x-0 bottom-0 z-[100] flex items-center justify-center bg-white/5 dark:bg-black/5 backdrop-blur-md fade-in p-2 md:p-4" onclick="if (event.target === this) document.getElementById('modal-container').innerHTML=''">
            <div class="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-3xl h-[80dvh] flex flex-col shadow-2xl relative overflow-hidden" role="dialog" aria-modal="true">
                <!-- Header -->
                <div class="lib-header p-4 shrink-0 flex justify-between items-center">
                    <h3 class="text-lg font-bold dark:text-white flex items-center gap-2">
                        <i data-lucide="library" class="w-5 h-5 text-aru-500"></i> ${t.lib_title || 'Aru Library'}
                    </h3>
                    <button type="button" onclick="document.getElementById('modal-container').innerHTML=''" aria-label="${UI.escapeHTML(t.btn_close || 'Close')}" class="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 transition">
                        <i data-lucide="x" class="w-6 h-6"></i>
                    </button>
                </div>

                <!-- Toolbar -->
                <div id="lib-toolbar" class="p-3 md:p-4 shrink-0 flex flex-wrap items-center gap-2.5 md:gap-3">
                    <div class="flex items-center justify-start gap-2 shrink-0">
                        <div class="lib-filter-track flex items-center gap-0.5 p-1 shrink-0">
                            <button type="button" onclick="window.Library.setFilter('all')" id="lib-filter-all" class="${allBtnCls}" aria-pressed="${ft === 'all'}">${t.lib_filter_all || 'All'}</button>
                            ${typeButtonsHtml}
                        </div>
                        <button type="button" onclick="window.Library.toggleViewMode()" id="lib-view-toggle" class="lib-icon-btn w-9 h-9 flex shrink-0 items-center justify-center rounded-xl transition-all active:scale-95" title="${t.lib_toggle_view || 'Toggle View'}">
                            <i data-lucide="${viewIcon}" class="w-4 h-4"></i>
                        </button>
                        <button type="button" onclick="window.Library.openAddModal()" class="w-9 h-9 flex shrink-0 items-center justify-center bg-aru-500 hover:bg-aru-600 text-white rounded-xl transition-all active:scale-95" title="${t.lib_add_artifact || 'Add Artifact'}">
                            <i data-lucide="plus" class="w-4 h-4"></i>
                        </button>
                    </div>
                    <div class="relative flex-1 min-w-[170px] sm:max-w-xs ml-auto">
                        <i data-lucide="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400"></i>
                        <input type="text" value="${UI.escapeHTML(this.state.searchQuery || '')}" oninput="window.Library.search(this.value)" placeholder="${t.lib_search_placeholder || 'Search...'}" class="w-full pl-9 pr-3 py-2 bg-gray-100 dark:bg-gray-800 border-none rounded-xl text-xs md:text-sm outline-none dark:text-white">
                    </div>
                </div>

                <!-- Grid -->
                <div id="library-grid" class="flex-1 min-h-0 overflow-y-auto p-4 grid gap-3 content-start is-grid-view">
                    <!-- Items go here -->
                    <div class="col-span-full flex justify-center py-10"><div class="animate-spin w-8 h-8 border-4 border-aru-500 border-t-transparent rounded-full"></div></div>
                </div>

                <!-- Add Artifact Modal Overlay (hidden by default) -->
                <div id="lib-add-overlay" class="hidden absolute inset-0 z-[101] bg-white/5 dark:bg-black/5 backdrop-blur-md flex items-center justify-center p-2 md:p-4 animate-fade-in">
                    <div class="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-2xl shadow-2xl relative flex flex-col max-h-full overflow-hidden animate-fade-in-up">
                        <div class="p-4 flex justify-between items-center bg-white dark:bg-gray-900">
                           <h3 class="text-xl font-bold dark:text-white flex items-center gap-2">
                                <i data-lucide="plus-circle" class="w-6 h-6 text-aru-500"></i> ${t.lib_add_title || 'New Artifact'}
                            </h3>
                            <button type="button" onclick="document.getElementById('lib-add-overlay').classList.add('hidden')" aria-label="${UI.escapeHTML(t.btn_close || 'Close')}" class="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 transition">
                                <i data-lucide="x" class="w-6 h-6"></i>
                            </button>
                        </div>
                        
                        <div class="flex-1 overflow-y-auto p-6 md:p-8 custom-scrollbar">
                            <form id="lib-add-form" onsubmit="window.Library.handleAddArtifact(event)" class="space-y-4">
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_name || 'Name'}</label>
                                    <input type="text" name="name" required class="w-full p-3 rounded-xl outline-none text-xs">
                                </div>
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_tags || 'Key Words'}</label>
                                    <input type="text" name="tags" placeholder="app, utility, test" class="w-full p-3 rounded-xl outline-none text-xs">
                                </div>
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_type || 'Artifact Type'}</label>
                                    <select name="type" required class="w-full p-3 rounded-xl outline-none text-xs">
                                        <option value="app">${t.lib_type_app || 'Aru App'}</option>
                                        <option value="game">${t.lib_type_game || 'Aru Game'}</option>
                                        <option value="doc">${t.lib_type_doc || 'Aru Doc'}</option>
                                        <option value="analytics">${t.lib_type_analytics || 'AnDoc (Analytics)'}</option>
                                    </select>
                                </div>
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_file || 'HTML File'}</label>
                                    <div class="relative group">
                                        <input type="file" name="file" id="lib-file-input" accept=".html,.htm,.md,.markdown,.txt" required data-empty-label="${UI.escapeHTML(t.lib_file_select || 'Select file')}" onchange="this.nextElementSibling.querySelector('span').textContent = this.files[0] ? this.files[0].name : this.dataset.emptyLabel" class="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10">
                                        <div class="w-full p-4 bg-gray-100 dark:bg-gray-800 border border-dashed border-gray-300 dark:border-gray-700 rounded-xl flex items-center justify-center gap-3 group-hover:border-aru-400 transition-all">
                                            <i data-lucide="upload-cloud" class="w-5 h-5 text-gray-400 group-hover:text-aru-500"></i>
                                            <span id="lib-file-label" class="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest">${t.lib_file_select || 'Select file'}</span>
                                        </div>
                                    </div>
                                </div>
                            </form>
                        </div>

                        <div class="p-4 flex justify-end">
                            <button form="lib-add-form" type="submit" class="px-6 py-2 bg-aru-500 hover:bg-aru-600 text-white rounded-xl font-bold transition active:scale-95">
                                ${t.btn_save || 'Сохранить'}
                            </button>
                        </div>
                    </div>
                </div>
                <!-- Edit Artifact Modal Overlay (hidden by default) -->
                <div id="lib-edit-overlay" class="hidden absolute inset-0 z-[101] bg-white/5 dark:bg-black/5 backdrop-blur-md flex items-center justify-center p-2 md:p-4 animate-fade-in">
                    <div class="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-md shadow-2xl relative flex flex-col max-h-full overflow-hidden animate-fade-in-up">
                        <div class="p-4 flex justify-between items-center bg-white dark:bg-gray-900">
                            <h3 class="text-lg font-bold dark:text-white flex items-center gap-2">
                                <i data-lucide="pencil" class="w-5 h-5 text-aru-500"></i> ${t.lib_edit_title || 'Редактировать артефакт'}
                            </h3>
                            <button type="button" onclick="document.getElementById('lib-edit-overlay').classList.add('hidden')" aria-label="${UI.escapeHTML(t.btn_close || 'Close')}" class="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 transition">
                                <i data-lucide="x" class="w-5 h-5"></i>
                            </button>
                        </div>

                        <div class="flex-1 overflow-y-auto p-6 custom-scrollbar">
                            <form id="lib-edit-form" onsubmit="window.Library.handleEditArtifact(event)" class="space-y-4">
                                <input type="hidden" name="id">
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_name || 'Name'}</label>
                                    <input type="text" name="name" required class="w-full p-3 rounded-xl outline-none text-xs">
                                </div>
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_tags || 'Key Words'}</label>
                                    <input type="text" name="tags" placeholder="app, utility, test" class="w-full p-3 rounded-xl outline-none text-xs">
                                </div>
                                <div>
                                    <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.lib_label_type || 'Artifact Type'}</label>
                                    <select name="type" required class="w-full p-3 rounded-xl outline-none text-xs">
                                        <option value="app">${t.lib_type_app || 'Aru App'}</option>
                                        <option value="game">${t.lib_type_game || 'Aru Game'}</option>
                                        <option value="doc">${t.lib_type_doc || 'Aru Doc'}</option>
                                        <option value="analytics">${t.lib_type_analytics || 'AnDoc (Analytics)'}</option>
                                    </select>
                                </div>
                            </form>
                        </div>

                        <div class="p-4 flex justify-end gap-2">
                            <button type="button" onclick="document.getElementById('lib-edit-overlay').classList.add('hidden')" class="px-4 py-2 text-xs font-semibold text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition">
                                ${t.btn_cancel || 'Отмена'}
                            </button>
                            <button form="lib-edit-form" type="submit" class="px-6 py-2 bg-aru-500 hover:bg-aru-600 text-white rounded-xl font-bold text-xs transition active:scale-95">
                                ${t.btn_save || 'Сохранить'}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>`;
        document.getElementById('modal-container').innerHTML = html;
        lucide.createIcons();
        window.Library = this; // Exposes library reference to the global object for DOM event bindings
        const onLibKey = (e) => {
            const ov = document.getElementById('modal-library-overlay');
            if (!ov || !ov.isConnected) {
                document.removeEventListener('keydown', onLibKey);
                return;
            }
            if (e.key === 'Escape') {
                const editOv = document.getElementById('lib-edit-overlay');
                const addOv = document.getElementById('lib-add-overlay');
                if (editOv && !editOv.classList.contains('hidden')) {
                    editOv.classList.add('hidden');
                } else if (addOv && !addOv.classList.contains('hidden')) {
                    addOv.classList.add('hidden');
                } else {
                    document.removeEventListener('keydown', onLibKey);
                    UI.closeModal();
                }
            }
        };
        document.addEventListener('keydown', onLibKey);
    },

    setFilter(type) {
        const activeColors = {
            all: ['text-gray-900', 'dark:text-white'],
            game: ['text-orange-600', 'dark:text-orange-400'],
            app: ['text-purple-600', 'dark:text-purple-400'],
            doc: ['text-emerald-600', 'dark:text-emerald-400'],
            analytics: ['text-blue-600', 'dark:text-blue-400']
        };
        const normalized = Object.prototype.hasOwnProperty.call(activeColors, type) ? type : 'all';
        this.state.filterType = normalized;
        Object.keys(activeColors).forEach(k => {
            const btn = document.getElementById(`lib-filter-${k}`);
            if (!btn) return;
            const isActive = k === normalized;
            btn.setAttribute('aria-pressed', String(isActive));
            btn.classList.remove(
                'bg-white', 'dark:bg-gray-700', 'shadow-sm',
                'text-gray-500', 'hover:text-gray-700', 'dark:text-gray-400',
                'text-gray-900', 'dark:text-white',
                'text-orange-600', 'dark:text-orange-400',
                'text-purple-600', 'dark:text-purple-400',
                'text-emerald-600', 'dark:text-emerald-400',
                'text-blue-600', 'dark:text-blue-400'
            );
            if (isActive) {
                btn.classList.add('bg-white', 'dark:bg-gray-700', 'shadow-sm', ...activeColors[k]);
            } else {
                btn.classList.add('text-gray-500', 'hover:text-gray-700', 'dark:text-gray-400');
            }
        });
        this.loadModules();
    },

    search(query) {
        this.state.searchQuery = query;
        this.loadModules();
    },

    async loadModules() {
        const grid = document.getElementById('library-grid');

        try {
            let modules = [];
            if (this.state.filterType === 'all') {
                const apps = DB.getModules('app');
                const games = DB.getModules('game');
                const docs = DB.getModules('doc');
                const analytics = DB.getModules('analytics');
                modules = [...apps, ...games, ...docs, ...analytics];
            } else if (this.state.filterType === 'apps') {
                const apps = DB.getModules('app');
                const games = DB.getModules('game');
                modules = [...apps, ...games];
            } else if (this.state.filterType === 'docs') {
                const docs = DB.getModules('doc');
                const analytics = DB.getModules('analytics');
                modules = [...docs, ...analytics];
            } else {
                modules = DB.getModules(this.state.filterType);
            }

            if (this.state.searchQuery) {
                const q = this.state.searchQuery.toLowerCase();
                modules = modules.filter(m =>
                    m.name.toLowerCase().includes(q) ||
                    (m.tags && m.tags.toLowerCase().includes(q))
                );
            }

            this.renderGrid(modules);
        } catch (e) {
            console.error("Library load failed", e);
            const appState = window.aruState || {};
            const t = appState.translations || {};
            grid.innerHTML = `<div class="col-span-full text-center text-red-500">${t.lib_error || 'Load Error'}</div>`;
        }
    },

    renderGrid(modules) {
        const grid = document.getElementById('library-grid');
        const appState = window.aruState || {};
        const t = appState.translations || {};

        if (modules.length === 0) {
            grid.innerHTML = `<div class="col-span-full text-center text-gray-400 py-10 flex flex-col items-center gap-2"><i data-lucide="ghost" class="w-8 h-8 opacity-50"></i><p>${t.lib_empty || 'Empty...'}</p></div>`;
            lucide.createIcons();
            window.DesktopMode?.fitLibraryWindow?.();
            return;
        }

        if (this.state.viewMode === 'list') {
            grid.className = "flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-2";
        } else {
            grid.className = "flex-1 min-h-0 overflow-y-auto p-4 grid gap-3 content-start is-grid-view";
        }

        const config = {
            game: { icon: 'gamepad-2', color: 'bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400', label: t.lib_label_game || 'Game' },
            app: { icon: 'layout', color: 'bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400', label: t.lib_label_app || 'App' },
            analytics: { icon: 'bar-chart-3', color: 'bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400', label: t.lib_label_analytics || 'Analytics' },
            doc: { icon: 'file-text', color: 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400', label: t.lib_label_doc || 'Doc' }
        };
        const scopesWithData = DB.getArtifactStorageScopes ? DB.getArtifactStorageScopes() : new Set();

        const isDesktop = !!window.DesktopMode?.active;

        grid.innerHTML = modules.map(m => {
            const safeType = Object.prototype.hasOwnProperty.call(config, m.type) ? m.type : 'doc';
            const item = config[safeType];
            const rawTags = m.tags || (m.type === 'app' ? 'Web Application' : (m.type === 'game' ? 'Game' : 'Script/Doc'));
            const standaloneList = isDesktop ? `<button type="button" onclick="event.stopPropagation(); DesktopMode.openArtifact(${m.id})" class="lib-icon-btn p-2 hover:bg-aru-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(window.DesktopMode.t('artifact_window'))}"><i data-lucide="external-link" class="w-4 h-4"></i></button>` : '';
            const standaloneGrid = isDesktop ? `<button type="button" onclick="event.stopPropagation(); DesktopMode.openArtifact(${m.id})" class="lib-icon-btn w-7 h-7 shrink-0 flex items-center justify-center hover:bg-aru-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(window.DesktopMode.t('artifact_window'))}"><i data-lucide="external-link" class="w-3.5 h-3.5"></i></button>` : '';
            const editBtnList = `<button type="button" onclick="event.stopPropagation(); window.Library.openEditModal(${m.id})" class="lib-icon-btn p-2 hover:bg-aru-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(t.lib_edit_artifact || 'Редактировать')}"><i data-lucide="pencil" class="w-4 h-4"></i></button>`;
            const editBtnGrid = `<button type="button" onclick="event.stopPropagation(); window.Library.openEditModal(${m.id})" class="lib-icon-btn ${isDesktop ? 'w-7 h-7' : 'w-8 h-8'} shrink-0 flex items-center justify-center hover:text-aru-500 rounded-lg transition" title="${UI.escapeHTML(t.lib_edit_artifact || 'Редактировать')}"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>`;
            const scope = DB.getArtifactScopeKey ? DB.getArtifactScopeKey({ source: 'module', type: m.type, title: m.name }) : null;
            const hasData = !!(scope && scopesWithData.has(scope));
            const resetBtnList = hasData
                ? `<button type="button" onclick="event.stopPropagation(); window.Library.resetItemData(${m.id})" class="lib-icon-btn p-2 hover:bg-amber-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(t.artifact_reset_data_tooltip || 'Reset saved data')}"><i data-lucide="rotate-ccw" class="w-4 h-4"></i></button>`
                : '';
            const resetBtnGrid = hasData
                ? `<button type="button" onclick="event.stopPropagation(); window.Library.resetItemData(${m.id})" class="lib-icon-btn ${isDesktop ? 'w-7 h-7' : 'w-8 h-8'} shrink-0 flex items-center justify-center hover:text-amber-500 rounded-lg transition" title="${UI.escapeHTML(t.artifact_reset_data_tooltip || 'Reset saved data')}"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i></button>`
                : '';

            if (this.state.viewMode === 'list') {
                const shortName = m.name.length > 30 ? m.name.substring(0, 30) + '...' : m.name;
                const tagsArray = rawTags.split(',').map(t => t.trim()).filter(Boolean);
                const shortTags = tagsArray.slice(0, 2).join(', ') + (tagsArray.length > 2 ? '...' : '');
                const rowClick = isDesktop ? `DesktopMode.openArtifact(${m.id})` : `window.Library.launch(${m.id})`;
                const openIcon = isDesktop ? 'palette' : 'play';
                const openTitle = isDesktop ? (t.lib_open_canvas || 'Открыть на холсте') : (t.btn_open || 'Open');

                return `
                <div class="lib-row lib-type-${safeType} flex flex-nowrap items-center gap-3 group cursor-pointer" onclick="${rowClick}">
                    <div class="w-10 h-10 rounded-lg ${item.color} flex shrink-0 items-center justify-center">
                        <i data-lucide="${item.icon}" class="w-5 h-5"></i>
                    </div>
                    <div class="flex-1 min-w-0 pr-2">
                        <h4 class="font-bold text-gray-800 dark:text-gray-100 text-sm truncate" title="${UI.escapeHTML(m.name)}">${UI.escapeHTML(shortName)}</h4>
                        <p class="text-[11px] text-gray-400 dark:text-gray-500 truncate" title="${UI.escapeHTML(rawTags)}">${UI.escapeHTML(shortTags)}</p>
                    </div>
                    <div class="hidden sm:block shrink-0 pr-2">
                        <span class="lib-type-badge text-[9px] font-black uppercase tracking-widest px-2 py-1">${item.label}</span>
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                        ${standaloneList}
                        ${editBtnList}
                        ${resetBtnList}
                        <button type="button" onclick="event.stopPropagation(); window.Library.launch(${m.id})" class="lib-icon-btn p-2 hover:bg-aru-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(openTitle)}">
                            <i data-lucide="${openIcon}" class="w-4 h-4"></i>
                        </button>
                        <button type="button" onclick="event.stopPropagation(); window.Library.deleteItem(${m.id})" class="lib-icon-btn p-2 hover:bg-red-500 hover:text-white rounded-lg transition" title="${UI.escapeHTML(t.btn_delete || 'Delete')}">
                            <i data-lucide="trash-2" class="w-4 h-4"></i>
                        </button>
                    </div>
                </div>`;
            } else {
                const cardClickAttr = isDesktop ? `onclick="DesktopMode.openArtifact(${m.id})"` : '';
                const cardCursor = isDesktop ? 'cursor-pointer' : '';
                const openTitle = isDesktop ? (t.lib_open_canvas || 'Открыть на холсте') : (t.btn_open || 'Open');
                const openBtnIcon = isDesktop ? `<i data-lucide="palette" class="w-3.5 h-3.5 shrink-0"></i>` : '';

                return `
                <div ${cardClickAttr} class="lib-card lib-type-${safeType} group flex flex-col gap-2.5 ${cardCursor}">
                    <div class="flex items-center justify-between gap-2">
                        <div class="w-9 h-9 rounded-lg ${item.color} flex items-center justify-center shrink-0">
                            <i data-lucide="${item.icon}" class="w-5 h-5"></i>
                        </div>
                        <span class="lib-type-badge shrink-0 text-[9px] font-black uppercase tracking-widest px-2 py-0.5">${item.label}</span>
                    </div>
                    <div class="min-w-0 flex flex-col gap-1">
                        <h4 class="font-bold text-gray-800 dark:text-gray-100 text-[13px] leading-snug line-clamp-2 break-words" title="${UI.escapeHTML(m.name)}">${UI.escapeHTML(m.name)}</h4>
                        <p class="text-[11px] text-gray-400 dark:text-gray-500 leading-normal truncate" title="${UI.escapeHTML(rawTags)}">${UI.escapeHTML(rawTags)}</p>
                    </div>

                    <div class="mt-auto flex items-center ${isDesktop ? 'gap-1' : 'gap-1.5'} pt-1.5">
                        <button type="button" onclick="event.stopPropagation(); window.Library.launch(${m.id})" class="flex-1 min-w-0 whitespace-nowrap ${isDesktop ? 'h-7 px-2 text-[9.5px] tracking-wide gap-1' : 'h-8 px-2.5 text-[10px] tracking-wider gap-1.5'} bg-aru-500 hover:bg-aru-600 text-white font-bold uppercase rounded-lg transition inline-flex items-center justify-center" title="${UI.escapeHTML(openTitle)}">${openBtnIcon}<span class="truncate">${t.btn_open || 'Open'}</span></button>
                        ${standaloneGrid}
                        ${editBtnGrid}
                        ${resetBtnGrid}
                        <button type="button" onclick="event.stopPropagation(); window.Library.deleteItem(${m.id})" class="lib-icon-btn ${isDesktop ? 'w-7 h-7' : 'w-8 h-8'} shrink-0 flex items-center justify-center hover:text-red-500 rounded-lg transition" title="${UI.escapeHTML(t.btn_delete || 'Delete')}">
                            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                        </button>
                    </div>
                </div>`;
            }
        }).join('');
        lucide.createIcons();
        window.DesktopMode?.fitLibraryWindow?.();
    },

    async launch(id) {
        if (!state.currentChatId || state.tabs.length === 0) {
            await ChatController.newChat();
        }
        
        document.getElementById('modal-container').innerHTML = '';
        const apps = DB.getModules('app');
        const games = DB.getModules('game');
        const docs = DB.getModules('doc');
        const analytics = DB.getModules('analytics');
        const m = [...apps, ...games, ...docs, ...analytics].find(x => x.id == id);

        if (m) {
            const storageScope = DB.getArtifactScopeKey
                ? DB.getArtifactScopeKey({ source: 'module', type: m.type, title: m.name })
                : null;
            const activeTab = state.tabs[state.activeTabIndex];
            if (activeTab) {
                activeTab.artifact = { type: m.type, title: m.name, code: m.content, source: 'module', storageScope };
                activeTab.isCanvasOpen = true;
                activeTab.canvasSessionActive = true;
                activeTab.includeCanvasInPrompt = true;
            }
            CanvasManager.renderArtifact(m.type, m.name, m.content, { source: 'module', storageScope });
        }
    },

    async resetItemData(id) {
        const appState = window.aruState || {};
        const t = appState.translations || {};
        const rows = DB.query("SELECT * FROM modules_data WHERE id = ? LIMIT 1", [id]);
        const m = rows && rows[0];
        if (!m) return;
        const scope = DB.getArtifactScopeKey
            ? DB.getArtifactScopeKey({ source: 'module', type: m.type, title: m.name })
            : null;
        if (!scope) return;

        const msg = t.confirm_reset_artifact_data || 'Reset saved data (records, history, state) for this artifact? The artifact code will remain intact.';
        if (!(await UI.confirm(msg))) return;

        CanvasManager.flushPendingStorage?.();
        DB.clearArtifactStorage(scope, true);
        CanvasManager.notifyScopeReset?.(scope);
        this.loadModules();
        UI.showToast(t.toast_artifact_data_reset || 'Artifact data reset', 'rotate-ccw');
    },

    async deleteItem(id) {
        const appState = window.aruState || {};
        const t = appState.translations || {};

        if (!(await UI.confirm(t.confirm_delete || 'Delete this module from library?'))) return;

        try {
            DB.deleteModule(id);
            this.loadModules(); // Triggers a grid regeneration to reflect updated states
        } catch (e) {
            console.error("Failed to delete module", e);
            await UI.alert(t.lib_error || 'Delete Error');
        }
    },

    openEditModal(id) {
        const rows = DB.query("SELECT id, type, name, tags FROM modules_data WHERE id = ? LIMIT 1", [id]);
        const m = rows && rows[0];
        if (!m) return;

        const overlay = document.getElementById('lib-edit-overlay');
        const form = document.getElementById('lib-edit-form');
        if (!overlay || !form) return;

        form.id.value = m.id;
        form.name.value = m.name || '';
        form.tags.value = m.tags || '';
        form.type.value = ['app', 'game', 'doc', 'analytics'].includes(m.type) ? m.type : 'doc';

        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
        lucide.createIcons();
        setTimeout(() => form.name?.focus?.(), 30);
    },

    handleEditArtifact(event) {
        event.preventDefault();
        const t = state.translations || {};
        const form = event.target;
        const id = parseInt(form.id.value, 10);
        const name = form.name.value;
        const tags = form.tags.value;
        const type = form.type.value;

        const res = DB.updateModuleMeta(id, { name, tags, type });
        if (!res.ok) {
            if (res.reason === 'duplicate') {
                UI.showToast(t.lib_edit_duplicate || 'Артефакт с таким названием и типом уже существует', 'alert-circle');
            } else {
                UI.showToast(t.lib_save_error || 'Ошибка сохранения артефакта', 'alert-circle');
            }
            return;
        }

        if (Array.isArray(state.tabs)) {
            state.tabs.forEach((tab) => {
                if (tab.artifact && tab.artifact.source === 'module' && tab.artifact.type === res.oldType && tab.artifact.title === res.oldName) {
                    tab.artifact.title = res.name;
                    tab.artifact.type = res.type;
                    tab.artifact.storageScope = res.newScope;
                }
            });
        }
        if (CanvasManager.currentArtifact && CanvasManager.currentArtifact.source === 'module' && CanvasManager.currentArtifact.type === res.oldType && CanvasManager.currentArtifact.title === res.oldName) {
            CanvasManager.currentArtifact.title = res.name;
            CanvasManager.currentArtifact.type = res.type;
            CanvasManager.currentArtifact.storageScope = res.newScope;
            const titleEl = document.getElementById('canvas-title');
            if (titleEl) titleEl.textContent = res.name;
        }
        const dtWin = window.DesktopMode?.windows?.get?.(`artifact-${id}`);
        if (dtWin) {
            dtWin.title = res.name;
            const dtTitleEl = dtWin.el?.querySelector?.('.wd-title');
            if (dtTitleEl) dtTitleEl.textContent = res.name;
            window.DesktopMode?.renderTaskbar?.();
        }

        const overlay = document.getElementById('lib-edit-overlay');
        if (overlay) {
            overlay.classList.add('hidden');
            overlay.classList.remove('flex');
        }
        this.loadModules();
        UI.showToast(t.lib_edit_saved || 'Артефакт обновлен', 'check-circle');
    },

    openAddModal() {
        const overlay = document.getElementById('lib-add-overlay');
        if (overlay) {
            overlay.classList.remove('hidden');
            overlay.classList.add('flex');
            lucide.createIcons();
        }
    },

    async handleAddArtifact(event) {
        event.preventDefault();
        const t = state.translations || {};
        const form = event.target;
        const name = form.name.value;
        const tags = form.tags.value;
        const type = form.type.value;
        const fileInput = form.file;

        if (!fileInput.files.length) return;

        const file = fileInput.files[0];
        const reader = new FileReader();

        reader.onload = async (e) => {
            const content = e.target.result;
            try {
                DB.saveModule(type, name, content, tags);
                document.getElementById('lib-add-overlay').classList.add('hidden');
                form.reset();
                const fileInput = document.getElementById('lib-file-input');
                const fileLabel = document.getElementById('lib-file-label');
                if (fileInput && fileLabel) fileLabel.textContent = fileInput.dataset.emptyLabel || '';
                this.loadModules(); // Triggers a grid regeneration to reflect updated states
            } catch (err) {
                console.error("Failed to save artifact", err);
                await UI.alert(t.lib_save_error || "Error saving artifact");
            }
        };

        reader.onerror = () => {
            UI.alert(t.lib_read_error || "Error reading file");
        };

        reader.readAsText(file);
    }
};
