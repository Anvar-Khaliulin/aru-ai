/*
---ARU-LAB.SPACE---ALMATY---2026---
Wizard and authentication controller managing onboarding, EULA, and database credentials setup.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState as state } from './aruState.js';
import { DB } from './db.js';
import { Auth } from './auth.js';
import { RemoteStorage, RemoteAdapters } from './remoteStorage.js';
import { UI } from './ui.js';

const esc = (value) => UI.escapeHTML(String(value ?? ''));

export const WizardController = {
    app: null,
    init(appInstance) {
        WizardController.app = appInstance;
    },

    /**
     * Detect user intent to create artifact (game/app/doc/analytics) and synthesize a starter artifact.
     * Returns true if an artifact was created and rendered (no LLM call needed).
     */
    _eulaTimer: null,
    _eulaLangCache: {},
    _eulaActiveStrings: null,
    _eulaSeconds: 0,
    _gplTextCache: null,
    _activeRulesTab: 'usage',

    showEULA: async () => {
        const modalContainer = document.getElementById('modal-container');
        const t = state.translations || {};
        if (WizardController._eulaTimer) {
            clearInterval(WizardController._eulaTimer);
            WizardController._eulaTimer = null;
        }
        WizardController._eulaActiveStrings = t;
        WizardController._eulaSeconds = 0;

        let html = `
        <div class="fixed inset-0 z-[100] bg-slate-900/90 backdrop-blur-md flex items-center justify-center p-4 overflow-hidden">
            <div class="bg-white dark:bg-slate-900 w-full max-w-4xl h-[90dvh] rounded-3xl shadow-2xl flex flex-col overflow-hidden border border-white/10" role="dialog" aria-modal="true">
                <div class="flex-1 overflow-y-auto custom-scrollbar p-0" id="eula-content-frame">
                    <div class="flex items-center justify-center h-full">
                        <div class="w-8 h-8 border-4 border-aru-500 border-t-transparent rounded-full animate-spin"></div>
                    </div>
                </div>
                <div class="p-6 border-t border-slate-100 dark:border-slate-800 flex justify-center bg-slate-50 dark:bg-slate-900/50">
                    <button type="button" id="eula-confirm-btn" class="px-8 py-3 bg-aru-500 hover:bg-aru-600 text-white rounded-xl font-bold transition-all flex items-center gap-3 shadow-lg shadow-aru-500/30 active:scale-[0.98]">
                        <span id="eula-btn-text">${t.eula_confirm_btn || 'Continue'}</span>
                    </button>
                </div>
            </div>
        </div>`;

        modalContainer.innerHTML = html;
        const frame = document.getElementById('eula-content-frame');
        const btn = document.getElementById('eula-confirm-btn');
        if (btn) {
            btn.onclick = () => {
                DB.saveSetting('rules', '1');
                modalContainer.innerHTML = '';
                WizardController.app.startSession(true);
            };
        }

        const updateUI = (lang) => {
            WizardController.app.updateEULALang(frame, lang);
        };

        try {
            const res = await fetch('rules.html');
            const text = await res.text();
            const parser = new DOMParser();
            const doc = parser.parseFromString(text, 'text/html');
            const mainContent = doc.querySelector('main');
            if (mainContent) {
                const rawMain = mainContent.innerHTML;
                const safeMain = (typeof DOMPurify !== 'undefined')
                    ? DOMPurify.sanitize(rawMain, { ADD_ATTR: ['target', 'rel', 'aria-selected', 'role', 'data-rules-tab', 'data-i18n'] })
                    : rawMain;
                frame.innerHTML = `<div class="p-6 md:p-10">${safeMain}</div>`;

                frame.querySelector('#btn-kz-inner')?.addEventListener('click', () => updateUI('kz'));
                frame.querySelector('#btn-en-inner')?.addEventListener('click', () => updateUI('en'));
                frame.querySelector('#btn-ru-inner')?.addEventListener('click', () => updateUI('ru'));
                frame.querySelector('#btn-rules-tab-usage')?.addEventListener('click', () => WizardController.switchEULATab(frame, 'usage'));
                frame.querySelector('#btn-rules-tab-license')?.addEventListener('click', () => WizardController.switchEULATab(frame, 'license'));

                WizardController._activeRulesTab = 'usage';
                await updateUI(state.lang || 'ru');
                WizardController.switchEULATab(frame, 'usage');
                try { lucide.createIcons(); } catch (e) { console.warn('lucide.createIcons failed on usage modal injection', e); }
            }
        } catch (e) {
            console.error('Failed to load EULA', e);
        }
    },

    updateEULALang: async (container, forceLang) => {
        if (!container) return;
        let lang = forceLang || state.lang || 'ru';
        if (lang === 'kk') lang = 'kz';
        const appLang = lang === 'kz' ? 'kk' : lang;

        // Toggle text blocks
        container.querySelectorAll('.lang-node').forEach(node => {
            node.classList.remove('lang-active');
            if (node.id === 'lang-' + lang) node.classList.add('lang-active');
        });

        // Style buttons inside the container
        container.querySelectorAll('.eula-tab-btn').forEach(btn => {
            if (btn.id === 'btn-' + lang + '-inner') {
                btn.classList.add('bg-white', 'dark:bg-aru-600', 'shadow-sm', 'text-aru-600', 'dark:text-white');
                btn.classList.remove('text-slate-500');
            } else {
                btn.classList.remove('bg-white', 'dark:bg-aru-600', 'shadow-sm', 'text-aru-600', 'dark:text-white');
                btn.classList.add('text-slate-500');
            }
        });

        let dict = (appLang === state.lang && state.translations && Object.keys(state.translations).length)
            ? state.translations
            : WizardController._eulaLangCache[appLang];
        if (!dict) {
            try {
                const resp = await fetch(`lang/${appLang}.json`);
                if (resp.ok) {
                    dict = await resp.json();
                    WizardController._eulaLangCache[appLang] = dict;
                }
            } catch (_) {}
        }
        dict = dict || state.translations || {};
        WizardController._eulaActiveStrings = dict;

        const modal = container.closest('.fixed');
        if (modal) {
            modal.querySelectorAll('[data-i18n]').forEach((el) => {
                if (el.id === 'rules-gpl-text' && el.dataset && el.dataset.loaded === '1') return;
                const key = el.getAttribute('data-i18n');
                if (dict[key]) el.textContent = dict[key];
            });
            const btn = modal.querySelector('#eula-confirm-btn');
            const btnText = modal.querySelector('#eula-btn-text');
            if (btn && btnText) {
                btnText.textContent = btn.disabled
                    ? `${dict.eula_wait_prefix || 'Please wait'}... (${Math.max(1, WizardController._eulaSeconds)})`
                    : (dict.eula_confirm_btn || 'Continue');
            }
            try { if (window.lucide) lucide.createIcons(); } catch (_) {}
        }
    },

    switchEULATab: async (container, tab = 'usage') => {
        const root = container || document.getElementById('eula-content-frame');
        if (!root) return;
        const target = tab === 'license' ? 'license' : 'usage';
        WizardController._activeRulesTab = target;

        const isLicense = target === 'license';
        const usagePanel = root.querySelector('#rules-panel-usage');
        const licensePanel = root.querySelector('#rules-panel-license');
        if (usagePanel) usagePanel.classList.toggle('hidden', isLicense);
        if (licensePanel) licensePanel.classList.toggle('hidden', !isLicense);

        const usageBtn = root.querySelector('#btn-rules-tab-usage');
        const licenseBtn = root.querySelector('#btn-rules-tab-license');
        [
            [usageBtn, !isLicense],
            [licenseBtn, isLicense]
        ].forEach(([btn, active]) => {
            if (!btn) return;
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
            if (active) {
                btn.classList.add('bg-white', 'dark:bg-aru-600', 'shadow-sm', 'text-aru-600', 'dark:text-white');
                btn.classList.remove('text-slate-500', 'dark:text-slate-400');
            } else {
                btn.classList.remove('bg-white', 'dark:bg-aru-600', 'shadow-sm', 'text-aru-600', 'dark:text-white');
                btn.classList.add('text-slate-500', 'dark:text-slate-400');
            }
        });

        root.scrollTop = 0;

        if (!isLicense) return;
        const preEl = root.querySelector('#rules-gpl-text');
        const fbEl = root.querySelector('#rules-gpl-fallback');
        if (preEl && preEl.dataset && preEl.dataset.loaded === '1') return;

        try {
            let text = WizardController._gplTextCache;
            if (!text) {
                const resp = await fetch('LICENSE');
                if (!resp.ok) throw new Error('HTTP ' + resp.status);
                text = await resp.text();
                if (!text || !text.trim()) throw new Error('Empty LICENSE file');
                WizardController._gplTextCache = text;
            }
            if (preEl) {
                preEl.removeAttribute('data-i18n');
                if (preEl.dataset) preEl.dataset.loaded = '1';
                preEl.textContent = text;
                preEl.classList.remove('hidden');
            }
            if (fbEl) fbEl.classList.add('hidden');
        } catch (err) {
            console.warn('Failed to load LICENSE file:', err);
            if (preEl) preEl.classList.add('hidden');
            if (fbEl) fbEl.classList.remove('hidden');
        }
    },

    wizardData: {
        stage: 1, dbname: '', password: '', profile: 'adult', ai_type: 'gemini', api_key: '', base_url: '',
        storage: 'browser', gdrive_client_id: '', webdav_url: '', webdav_user: '', webdav_pass: '', webdav_path: ''
    },

    // In-memory only: a freshly authorized remote profile awaiting the DB password to be persisted encrypted
    _pendingRemoteProfile: null,
    _pendingLinkAfterLogin: false,
    _quickStarting: false,

    quickStart: async () => {
        if (WizardController._quickStarting) return;
        WizardController._quickStarting = true;
        try {
            const t = state.translations || {};
            if (DB.db) {
                const existing = DB.getSettings();
                if (!existing.db_password) {
                    WizardController.app.startSession();
                    return;
                }
                const ok = await UI.confirm(
                    t.quick_start_confirm_replace
                    || 'В этом браузере уже открыта защищённая паролем база. Создать новую пустую базу в кэше без пароля и переключиться на неё? Предыдущая база не будет удалена.'
                );
                if (!ok) return;
            }

            const dbKey = `aru_db_quick_${Date.now()}`;
            await DB.createDBWithKey('', dbKey);

            DB.saveSetting('db_name', t.quick_start_db_name || 'Aru Quick', false);
            DB.saveSetting('user_mode', 'adult', false);
            DB.saveSetting('user_name', '', false);
            DB.saveSetting('db_password', '', false);

            DB.saveSetting('llm_type', 'gemini', false);
            DB.saveSetting('gemini_key', '', false);
            DB.saveSetting('gemini_model', 'gemini-2.5-flash', false);
            DB.saveSetting('openrouter_key', '', false);
            DB.saveSetting('openrouter_model', '', false);
            DB.saveSetting('openrouter_url', 'https://openrouter.ai/api/v1/chat/completions', false);
            DB.saveSetting('custom_key', '', false);
            DB.saveSetting('custom_model', '', false);
            DB.saveSetting('custom_url', '', false);
            DB.saveSetting('token_limit', '32768', false);
            DB.saveSetting('max_output_tokens', '8192', false);

            DB.saveSetting('remote_sync_mode', 'auto', false);
            DB.saveSetting('remote_conflict', 'ask', false);
            DB.saveSetting('remote_poll', '0', false);
            DB.saveSetting('biometrics_enabled', 'false', false);
            DB.saveSetting('quick_start', '1', false);
            DB.saveSetting('quick_start_notice_shown', '0', false);

            await DB.save();
            localStorage.removeItem('aru_last_chat');
            WizardController.app.startSession();
        } catch (err) {
            console.error('Quick start failed:', err);
            await UI.alert('Quick Start Error: ' + err.message);
        } finally {
            WizardController._quickStarting = false;
        }
    },

    showQuickStartNotice: () => {
        const t = state.translations || {};
        const host = (typeof UI._dialogHost === 'function' ? UI._dialogHost() : null) || document.body;
        const existing = document.getElementById('aru-quick-start-notice');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'aru-quick-start-notice';
        overlay.className = 'aru-dialog-root fixed inset-0 z-[150] flex items-center justify-center bg-black/60 backdrop-blur-sm fade-in p-4';
        overlay.innerHTML = `
            <div class="aru-dialog bg-white dark:bg-gray-800 rounded-3xl shadow-2xl p-6 md:p-7 w-full max-w-lg border border-gray-200 dark:border-gray-700 space-y-5" role="dialog" aria-modal="true">
                <div class="flex items-start gap-3.5">
                    <div class="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center flex-shrink-0">
                        <i data-lucide="sparkles" class="w-6 h-6"></i>
                    </div>
                    <div class="min-w-0">
                        <h3 class="text-lg font-bold text-gray-800 dark:text-white leading-snug">${esc(t.quick_start_notice_title || 'Режим быстрого старта')}</h3>
                        <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 leading-relaxed">${esc(t.quick_start_notice_intro || 'Вы вошли без создания пароля и подключения ИИ. Все локальные инструменты уже доступны: дашборд, задачи, Fit & Care, библиотека и рабочий стол.')}</p>
                    </div>
                </div>
                <div class="space-y-2.5 text-xs text-gray-600 dark:text-gray-300">
                    <div class="p-3 bg-gray-50 dark:bg-gray-900/70 rounded-xl border border-gray-100 dark:border-gray-800 flex items-start gap-2.5">
                        <i data-lucide="cpu" class="w-4 h-4 text-aru-500 flex-shrink-0 mt-0.5"></i>
                        <span class="leading-relaxed">${esc(t.quick_start_notice_ai || 'ИИ-чат заработает после того, как вы выберете провайдера и укажете API-ключ (или локальный сервер) в разделе Настройки - Общие.')}</span>
                    </div>
                    <div class="p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl border border-amber-100 dark:border-amber-800/40 text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
                        <i data-lucide="key-round" class="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5"></i>
                        <span class="leading-relaxed">${esc(t.quick_start_notice_security || 'База хранится в кэше браузера без пароля. Задайте мастер-пароль в разделе Настройки - Безопасность, чтобы защитить данные и подключить облако или биометрию.')}</span>
                    </div>
                    <div class="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-xl border border-blue-100 dark:border-blue-800/40 text-blue-800 dark:text-blue-200 flex items-start gap-2.5">
                        <i data-lucide="download" class="w-4 h-4 text-blue-500 flex-shrink-0 mt-0.5"></i>
                        <span class="leading-relaxed">${esc(t.quick_start_notice_backup || 'Чтобы не потерять данные при очистке кэша браузера, периодически скачивайте файл базы в разделе Настройки - Хранилище.')}</span>
                    </div>
                </div>
                <div class="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-1">
                    <button type="button" id="qs-notice-settings" class="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5">
                        <i data-lucide="settings" class="w-4 h-4"></i>
                        <span>${esc(t.quick_start_open_settings || 'Открыть настройки')}</span>
                    </button>
                    <button type="button" id="qs-notice-ok" class="px-5 py-2.5 bg-aru-500 hover:bg-aru-600 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-aru-500/20 flex items-center justify-center gap-1.5">
                        <i data-lucide="check" class="w-4 h-4"></i>
                        <span>${esc(t.quick_start_got_it || 'Понятно, продолжить')}</span>
                    </button>
                </div>
            </div>`;
        host.appendChild(overlay);
        if (window.lucide) lucide.createIcons();

        let closed = false;
        const onKeyDown = (e) => {
            if (e.key !== 'Escape') return;
            if (document.querySelectorAll('.aru-dialog-root').length > 1 && overlay !== host.lastElementChild) return;
            e.preventDefault();
            close();
        };
        const close = () => {
            if (closed) return;
            closed = true;
            document.removeEventListener('keydown', onKeyDown, true);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        };

        document.addEventListener('keydown', onKeyDown, true);
        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) close();
        });
        overlay.querySelector('#qs-notice-ok').onclick = close;
        overlay.querySelector('#qs-notice-settings').onclick = () => {
            close();
            WizardController.app.openSettings('general');
        };
    },

    openModal: (type) => {
        const modalContainer = document.getElementById('modal-container');
        let html = '';
        if (type === 'create') {
            WizardController.wizardData = {
                stage: 1, dbname: '', password: '', allow_biometrics: true, profile: 'adult',
                ai_type: 'gemini',
                gemini_key: '', gemini_model: 'gemini-2.5-flash',
                openrouter_key: '', openrouter_model: '', openrouter_url: 'https://openrouter.ai/api/v1/chat/completions',
                custom_key: '', custom_model: '', custom_url: '',
                storage: 'browser', gdrive_client_id: '', webdav_url: '', webdav_user: '', webdav_pass: '', webdav_path: ''
            };
            return WizardController.app.renderWizard();
        } else if (type === 'remote') {
            html = WizardController._renderRemoteConnect();
        } else if (type === 'login') {
            const hasFile = !!DB.fileHandle;
            const isPasswordless = !!(DB.db && !DB.getSettings().db_password);
            const t = state.translations || {};
            const loginDescKey = isPasswordless
                ? 'login_desc_no_pwd'
                : (hasFile ? 'login_desc_connected' : 'login_desc_enter_pwd');
            const loginDescFallback = isPasswordless
                ? (t.login_desc_no_pwd || 'База в кэше открывается без пароля. Вы можете продолжить работу или выбрать другой файл.')
                : (hasFile ? (t.login_desc_connected || 'Ваша база подключена и синхронизирована с диском.') : (t.login_desc_enter_pwd || 'Введите пароль от вашей базы данных'));
            html = `
            <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm fade-in p-4">
                <div class="bg-white dark:bg-gray-800 rounded-3xl w-full max-w-md p-8 shadow-2xl relative border border-gray-100 dark:border-gray-700 animate-fade-in-up">
                    <div class="flex flex-col items-center mb-6">
                        <div class="w-16 h-16 bg-aru-50 dark:bg-aru-900/30 rounded-2xl flex items-center justify-center text-aru-500 mb-4 shadow-inner">
                            <i data-lucide="${(hasFile || isPasswordless) ? 'database' : 'lock'}" class="w-8 h-8"></i>
                        </div>
                        <h3 class="text-2xl font-bold dark:text-white" data-i18n="${(hasFile || isPasswordless) ? 'login_title_continue' : 'login_title_entry'}">${(hasFile || isPasswordless) ? (t.login_title_continue || 'Продолжить сессию') : (t.login_title_entry || 'Вход в систему')}</h3>
                        <p class="text-gray-400 text-xs mt-1 text-center" data-i18n="${loginDescKey}">${loginDescFallback}</p>
                    </div>
                    
                    <form onsubmit="app.handleLogin(event)" class="space-y-5">
                        ${isPasswordless ? '' : `
                        <div class="space-y-2">
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest ml-1" data-i18n="label_master_password">${t.label_master_password || 'Мастер-пароль'}</label>
                            <input type="password" name="password" required autofocus class="w-full p-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white transition-all text-sm" placeholder="••••••••">
                        </div>`}

                        <button type="submit" class="w-full py-4 bg-aru-500 hover:bg-aru-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-aru-500/20 flex items-center justify-center gap-2">
                            <span data-i18n="btn_login_aru">${t.btn_login_aru || 'Зайти в Ару'}</span> <i data-lucide="arrow-right" class="w-4 h-4"></i>
                        </button>

                        ${!isPasswordless && Auth.isWebAuthnSupported() && Auth.hasBiometrics(DB.dbPath || 'default') ? `
                        <button type="button" onclick="app.loginWithBiometrics()" class="w-full py-3.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white rounded-2xl font-bold transition flex items-center justify-center gap-2">
                            <i data-lucide="fingerprint" class="w-5 h-5 text-aru-500"></i>
                            <span data-i18n="btn_login_biometrics">${t.btn_login_biometrics || 'Войти по биометрии'}</span>
                        </button>` : ''}

                        <div class="text-center pt-4 border-t border-gray-50 dark:border-gray-800 flex justify-between">
                                      <button type="button" onclick="app.handleOpenDBPicker()" class="text-[10px] font-bold text-aru-500 hover:underline uppercase tracking-widest transition-opacity">
                                          <i data-lucide="file-search" class="w-3 h-3 inline"></i> <span data-i18n="btn_select_file">${t.btn_select_file || 'Выбрать файл'}</span>
                                      </button>
                                      <button type="button" onclick="app.disconnectDB()" class="text-[10px] font-bold text-red-400 hover:text-red-500 uppercase tracking-widest transition-opacity">
                                          <i data-lucide="log-out" class="w-3 h-3 inline"></i> <span data-i18n="btn_disconnect">${t.btn_disconnect || 'Отключить'}</span>
                                      </button>
                        </div>
                    </form>
                    <button onclick="document.getElementById('modal-container').innerHTML=''" class="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 transition-colors">
                        <i data-lucide="x" class="w-5 h-5"></i>
                    </button>
                </div>
            </div>`;
        } else if (type === 'import') {
            const t = state.translations || {};
            html = `
            <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm fade-in p-4">
                <div class="bg-white dark:bg-gray-800 rounded-3xl w-full max-w-md p-8 shadow-2xl relative border border-gray-100 dark:border-gray-700 animate-fade-in-up">
                    <div class="flex flex-col items-center mb-6">
                        <div class="w-16 h-16 bg-aru-50 dark:bg-aru-900/30 rounded-2xl flex items-center justify-center text-aru-500 mb-4 shadow-inner">
                            <i data-lucide="file-up" class="w-8 h-8"></i>
                        </div>
                        <h3 class="text-2xl font-bold dark:text-white" data-i18n="import_title">${t.import_title || 'Импорт базы'}</h3>
                        <p class="text-gray-400 text-xs mt-1" data-i18n="import_desc">${t.import_desc || 'Выберите файл .sqlite и введите его пароль'}</p>
                    </div>
                    
                    <form onsubmit="app.handleImportDB(event)" class="space-y-5">
                        <div class="space-y-2">
                             <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest ml-1" data-i18n="label_db_file">${t.label_db_file || 'Файл базы (.sqlite)'}</label>
                             <input type="file" id="open-file" accept=".sqlite,.db" required class="w-full text-xs p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 cursor-pointer">
                        </div>

                        <div class="space-y-2">
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest ml-1" data-i18n="label_file_password">${t.label_file_password || 'Пароль от файла'}</label>
                            <input type="password" name="password" class="w-full p-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm" placeholder="••••••••">
                            <p class="text-[11px] text-gray-400" data-i18n="import_password_optional_hint">${t.import_password_optional_hint || 'Если файл базы был сохранён без пароля, оставьте поле пустым.'}</p>
                        </div>

                        <button type="submit" class="w-full py-4 bg-aru-500 hover:bg-aru-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-aru-500/20">
                            <span data-i18n="btn_import_open">${t.btn_import_open || 'Импортировать и Открыть'}</span>
                        </button>
                        
                        <div class="text-center pt-2">
                            <button type="button" onclick="app.openModal('login')" class="text-[10px] font-bold text-gray-400 hover:text-aru-500 uppercase">
                                <span data-i18n="btn_back_to_login">${t.btn_back_to_login || 'Назад к входу'}</span>
                            </button>
                        </div>
                    </form>
                    <button onclick="document.getElementById('modal-container').innerHTML=''" class="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 transition-colors">
                        <i data-lucide="x" class="w-5 h-5"></i>
                    </button>
                </div>
            </div>`;
        }
        modalContainer.innerHTML = html;
        WizardController.app.applyTranslations(modalContainer);
        lucide.createIcons();
    },

    // --- Remote connect modal (auth screen "Google Drive / WebDAV" button) ---

    _setRemoteProvider: (p) => {
        WizardController.wizardData.remoteProvider = p;
        if (p === 'gdrive') RemoteAdapters.gdrive._ensureGisLoaded().catch(() => {});
        document.getElementById('rc-tab-gdrive').className = 'flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ' + (p === 'gdrive' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500');
        document.getElementById('rc-tab-webdav').className = 'flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ' + (p === 'webdav' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500');
        document.getElementById('remote-connect-body').innerHTML = WizardController._renderRemoteConnectBody();
        lucide.createIcons();
    },

    _renderRemoteConnectBody: () => {
        const t = state.translations || {};
        const d = WizardController.wizardData;
        const inputCls = 'w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm';
        const labelCls = 'text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block';
        if (d.remoteProvider === 'webdav') {
            return `
            <div class="space-y-3">
                <div><label class="${labelCls}">${t.remote_label_webdav_url || 'Сервер WebDAV'}</label>
                    <input id="rc-webdav-url" type="text" value="${esc(d.webdav_url || '')}" placeholder="https://cloud.example.com/remote.php/dav/files/me" class="${inputCls}"></div>
                <div><label class="${labelCls}">${t.remote_label_webdav_user || 'Имя пользователя'}</label>
                    <input id="rc-webdav-user" type="text" value="${esc(d.webdav_user || '')}" class="${inputCls}"></div>
                <div><label class="${labelCls}">${t.remote_label_webdav_pass || 'Пароль / пароль приложения'}</label>
                    <input id="rc-webdav-pass" type="password" value="${esc(d.webdav_pass || '')}" class="${inputCls}"></div>
                <div><label class="${labelCls}">${t.remote_label_webdav_path || 'Папка (необязательно)'}</label>
                    <input id="rc-webdav-path" type="text" value="${esc(d.webdav_path || 'Aru')}" class="${inputCls}"></div>
                <button onclick="WizardController.connectRemote('webdav')" class="w-full py-4 bg-aru-500 hover:bg-aru-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-aru-500/20 flex items-center justify-center gap-2">
                    <i data-lucide="plug" class="w-4 h-4"></i> ${t.remote_btn_connect || 'Подключиться'}
                </button>
            </div>`;
        }
        return `
        <div class="space-y-3">
            <div class="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-xl text-[10px] text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-800 leading-relaxed space-y-1.5">
                <div><i data-lucide="info" class="w-3 h-3 inline mr-1"></i> ${t.remote_gdrive_hint || 'В Google Cloud Console создайте OAuth Client ID (тип Web) и укажите в Authorized JavaScript origins адрес:'}</div>
                <div class="flex items-center justify-between bg-white dark:bg-gray-900 px-2.5 py-1 rounded border border-blue-200 dark:border-blue-800 text-[10px]">
                    <span class="font-mono text-gray-700 dark:text-gray-300 select-all">${window.location.origin}</span>
                    <button type="button" onclick="navigator.clipboard.writeText(window.location.origin); UI.showToast(window.aruState?.translations?.copied || 'Скопировано');" class="text-blue-600 dark:text-blue-400 font-bold hover:underline ml-2">${t.action_copy || 'Copy'}</button>
                </div>
            </div>
            <div><label class="${labelCls}">${t.remote_label_client_id || 'Google Client ID'}</label>
                <input id="rc-gdrive-client" type="text" value="${esc(d.gdrive_client_id || '')}" placeholder="xxxx.apps.googleusercontent.com" class="${inputCls}"></div>
            <button onclick="WizardController.connectRemote('gdrive')" class="w-full py-4 bg-blue-500 hover:bg-blue-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-blue-500/20 flex items-center justify-center gap-2">
                <i data-lucide="key-round" class="w-4 h-4"></i> ${t.remote_btn_google || 'Авторизоваться в Google'}
            </button>
        </div>`;
    },

    _renderRemoteConnect: () => {
        const t = state.translations || {};
        const d = WizardController.wizardData;
        if (!d.remoteProvider) d.remoteProvider = 'gdrive';
        if (d.remoteProvider !== 'webdav') RemoteAdapters.gdrive._ensureGisLoaded().catch(() => {});
        return `
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm fade-in p-4">
            <div class="bg-white dark:bg-gray-800 rounded-3xl w-full max-w-md p-8 shadow-2xl relative border border-gray-100 dark:border-gray-700 animate-fade-in-up max-h-[90vh] flex flex-col">
                <div class="flex flex-col items-center mb-6">
                    <div class="w-16 h-16 bg-blue-50 dark:bg-blue-900/30 rounded-2xl flex items-center justify-center text-blue-500 mb-4 shadow-inner">
                        <i data-lucide="cloud" class="w-8 h-8"></i>
                    </div>
                    <h3 class="text-2xl font-bold dark:text-white">${t.remote_open_title || 'Открыть базу из облака'}</h3>
                    <p class="text-gray-400 text-xs mt-1 text-center">${t.remote_open_desc || 'Подключитесь к своему Google Drive или WebDAV и откройте файл базы данных (.sqlite), который можно свободно копировать и переносить.'}</p>
                </div>
                <div class="flex p-1 bg-gray-100 dark:bg-gray-900 rounded-xl mb-4">
                    <button onclick="WizardController._setRemoteProvider('gdrive')" id="rc-tab-gdrive" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${d.remoteProvider === 'webdav' ? 'text-gray-500' : 'bg-white shadow-sm text-aru-600'}">Google Drive</button>
                    <button onclick="WizardController._setRemoteProvider('webdav')" id="rc-tab-webdav" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${d.remoteProvider === 'webdav' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500'}">WebDAV</button>
                </div>
                <div id="remote-connect-body" class="overflow-y-auto custom-scrollbar">
                    ${WizardController._renderRemoteConnectBody()}
                </div>
                <button onclick="document.getElementById('modal-container').innerHTML=''" class="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 transition-colors">
                    <i data-lucide="x" class="w-5 h-5"></i>
                </button>
            </div>
        </div>`;
    },

    connectRemote: async (provider) => {
        const t = state.translations || {};
        const d = WizardController.wizardData;
        try {
            if (provider === 'gdrive') {
                const clientId = document.getElementById('rc-gdrive-client')?.value.trim();
                if (!clientId) return UI.showToast(t.remote_alert_client_id || 'Введите Client ID вашего Google Cloud проекта', 'alert-circle');
                d.gdrive_client_id = clientId;
                const tokens = await RemoteAdapters.gdrive.authorize(clientId);
                const profile = {
                    type: 'gdrive',
                    clientId,
                    accessToken: tokens.accessToken,
                    accessTokenExp: Date.now() + (tokens.expiresIn || 3600) * 1000,
                    fileName: 'aru_database.sqlite',
                    createdAt: Date.now()
                };
                RemoteStorage.adoptPending(profile);
                await WizardController._renderRemotePicker();
                return;
            }
            const url = document.getElementById('rc-webdav-url').value.trim();
            const username = document.getElementById('rc-webdav-user').value.trim();
            const password = document.getElementById('rc-webdav-pass').value;
            const davPath = document.getElementById('rc-webdav-path').value.trim();
            if (!url || !username || !password) return UI.showToast(t.remote_alert_webdav_fields || 'Заполните URL, имя пользователя и пароль', 'alert-circle');
            Object.assign(d, { webdav_url: url, webdav_user: username, webdav_pass: password, webdav_path: davPath });
            await RemoteStorage.adoptPending({ type: 'webdav', url, username, password, davPath, fileName: 'aru_database.sqlite', createdAt: Date.now() });
            await WizardController._renderRemotePicker();
        } catch (e) {
            console.error('connectRemote failed', e);
            await UI.alert(e.message);
        }
    },

    _renderRemotePicker: async (mode = 'open') => {
        const t = state.translations || {};
        const body = document.getElementById('remote-connect-body');
        if (!body) return;
        body.innerHTML = `<div class="py-8 text-center"><div class="w-6 h-6 border-4 border-aru-500 border-t-transparent rounded-full animate-spin inline-block"></div><div class="text-xs text-gray-400 mt-2">${t.remote_loading_files || 'Загрузка списка файлов...'}</div></div>`;
        let files;
        try {
            files = await RemoteStorage.listRemoteFiles();
        } catch (e) {
            console.error('listRemoteFiles failed', e);
            UI.alert((t.remote_error_list || 'Не удалось получить список файлов') + ': ' + e.message);
            body.innerHTML = WizardController._renderRemoteConnectBody();
            lucide.createIcons();
            return;
        }
        let hasV2 = false;
        try { hasV2 = !!(await window.SyncEngine?.hasCloudWorkspace?.()); } catch (e) { hasV2 = false; }
        const v2Row = hasV2 && mode === 'open' ? `
            <button onclick="WizardController.openCloudWorkspace()" class="w-full p-3 rounded-xl border-2 border-aru-400 bg-aru-50 dark:bg-aru-900/30 hover:bg-aru-100 dark:hover:bg-aru-900/50 transition flex items-center gap-3 text-left mb-2">
                <i data-lucide="cloud" class="w-4 h-4 text-aru-500 flex-shrink-0"></i>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-bold text-gray-700 dark:text-gray-200">${t.remote_v2_workspace || 'Облачная база (синхронизация)'}</div>
                    <div class="text-[10px] text-gray-500">${t.remote_v2_workspace_hint || 'Актуальная версия со всех устройств. Пароль базы потребуется один раз.'}</div>
                </div>
                <i data-lucide="download" class="w-4 h-4 text-aru-400"></i>
            </button>` : '';
        const rows = files.length ? files.map(f => `
            <button type="button" data-remote-file-id="${esc(f.id)}" data-remote-file-name="${esc(f.name)}" data-remote-mode="${esc(mode)}" class="w-full p-3 rounded-xl border border-gray-100 dark:border-gray-700 hover:border-aru-400 hover:bg-aru-50 dark:hover:bg-aru-900/20 transition flex items-center gap-3 text-left">
                <i data-lucide="database" class="w-4 h-4 text-aru-500 flex-shrink-0"></i>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-bold text-gray-700 dark:text-gray-200 truncate">${esc(f.name)}</div>
                    <div class="text-[10px] text-gray-400">${f.ts ? new Date(f.ts).toLocaleString() : ''} · ${Math.max(1, Math.round((f.size || 0) / 1024))} KB</div>
                </div>
                <i data-lucide="${mode === 'link' ? 'check-circle-2' : 'download'}" class="w-4 h-4 text-gray-300"></i>
            </button>`).join('') : `<div class="py-6 text-center text-gray-400 text-xs leading-relaxed">${t.remote_no_files || 'Файлов базы не найдено.<br>Новую базу можно создать кнопкой «Создать базу» - в ней есть выбор облачного хранилища.'}</div>`;
        const linkUpload = mode === 'link' ? `
            <button onclick="WizardController.uploadLocalAsNewRemote()" class="w-full py-3 px-4 rounded-xl bg-aru-500 hover:bg-aru-600 text-white font-bold text-sm transition flex items-center justify-center gap-2">
                <i data-lucide="upload-cloud" class="w-4 h-4"></i> ${t.remote_upload_local || 'Загрузить текущую базу как новый файл'}
            </button>` : '';
        body.innerHTML = `
            <div class="flex items-center justify-between mb-3">
                <span class="text-[10px] font-bold text-gray-400 uppercase tracking-widest">${mode === 'link' ? (t.remote_pick_file_link || 'Выберите файл или загрузите текущую базу') : (t.remote_pick_file || 'Выберите файл базы')}</span>
                <button onclick="WizardController._renderRemotePicker('${esc(mode)}')" class="p-1.5 text-gray-400 hover:text-aru-500 transition-colors" title="Refresh"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>
            </div>
            <div class="space-y-2 max-h-56 overflow-y-auto custom-scrollbar mb-3">${v2Row}${rows}</div>
            ${linkUpload}`;
        body.querySelectorAll('[data-remote-file-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                WizardController.openRemoteFile(
                    btn.dataset.remoteFileId,
                    btn.dataset.remoteFileName,
                    btn.dataset.remoteMode || 'open'
                );
            });
        });
        lucide.createIcons();
    },

    openRemoteFile: async (id, name, mode = 'open') => {
        const t = state.translations || {};
        try {
            await RemoteStorage.useRemoteFile(id, name);
            if (mode === 'link') {
                // Settings link flow: the local DB is logged-in data — ask before replacing it
                if (!(await UI.confirm((t.remote_link_take_confirm || 'Заменить локальную базу данными этого файла?') + '\n' + name))) return;
                const bytes = await RemoteStorage.pullBytes();
                await DB.applyRemoteBytes(bytes);
                await WizardController.app.refreshRemoteSync();
                document.getElementById('modal-container').innerHTML = '';
                if (typeof window.SettingsController?._openSettingsAuthorized === 'function') {
                    window.SettingsController._openSettingsAuthorized('storage');
                } else {
                    WizardController.app.openSettings('storage');
                }
                return;
            }
            const bytes = await RemoteStorage.pullBytes();
            const ok = await DB.smartLoadFromBytes(bytes);
            if (!ok) {
                await UI.alert(t.remote_alert_local_newer || 'Локальная копия новее удалённой. Загрузка отменена для защиты данных.');
                return;
            }
            // Keep the profile in memory; persisted encrypted once the DB password is verified at login
            WizardController._pendingRemoteProfile = JSON.parse(JSON.stringify(RemoteStorage.profile));
            WizardController.app.openModal('login');
        } catch (e) {
            console.error('openRemoteFile failed', e);
            await UI.alert((t.remote_error_open || 'Не удалось открыть файл') + ': ' + e.message);
        }
    },

    // Opens a sync-v2 workspace on this device: the password unwraps the cloud
    // key, the newest merged snapshot is loaded, and the session starts without
    // a second password prompt.
    openCloudWorkspace: async () => {
        const t = state.translations || {};
        try {
            const pwd = await UI.prompt(t.remote_enter_db_password || 'Пароль базы данных:', '', { inputType: 'password' });
            if (!pwd) return;
            const engine = window.SyncEngine;
            if (!engine) return;
            const { bytes, head, key, baseId } = await engine.openWorkspaceFromCloud(pwd);
            const ok = await DB.smartLoadFromBytes(bytes, { force: true });
            if (!ok) {
                await UI.alert(t.remote_error_open || 'Не удалось открыть файл');
                return;
            }
            WizardController._pendingRemoteProfile = {
                ...RemoteStorage.profile,
                fileName: head.head,
                workspaceKey: key,
                workspaceBaseId: baseId
            };
            await WizardController._completeLoginWithPassword(pwd);
        } catch (e) {
            console.error('openCloudWorkspace failed', e);
            await UI.alert((t.remote_error_open || 'Не удалось открыть файл') + ': ' + e.message);
        }
    },

    uploadLocalAsNewRemote: async () => {
        const t = state.translations || {};
        try {
            const defName = 'aru_database_' + new Date().toISOString().slice(0, 10) + '.sqlite';
            const name = await UI.prompt(t.remote_upload_name_prompt || 'Имя нового файла на сервере:', defName);
            if (!name) return;
            await RemoteStorage.createRemoteFile(name.trim());
            await RemoteStorage.pushNow(DB.db.export());
            await WizardController.app.refreshRemoteSync();
            document.getElementById('modal-container').innerHTML = '';
            if (typeof window.SettingsController?._openSettingsAuthorized === 'function') {
                window.SettingsController._openSettingsAuthorized('storage');
            } else {
                WizardController.app.openSettings('storage');
            }
        } catch (e) {
            console.error('uploadLocalAsNewRemote failed', e);
            await UI.alert((t.remote_error_setup || 'Не удалось настроить облачное хранилище') + ': ' + e.message);
        }
    },

    renderWizard: () => {
        const modalContainer = document.getElementById('modal-container');
        const data = WizardController.app.wizardData;
        const t = state.translations || {};
        let stageHTML = '';

        if (data.stage === 1) {
            stageHTML = `
            <div class="space-y-4 animate-fade-in">
                <p class="text-sm text-gray-500 mb-6">${t.wiz_step1_desc || 'Давайте создадим вашу защищенную базу данных Ару.'}</p>
                <div>
                    <label class="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_dbname || 'Имя базы'}</label>
                    <input type="text" id="wiz-dbname" value="${esc(data.dbname || '')}" placeholder="${t.placeholder_dbname || 'Напр. Мои Мысли'}" class="w-full p-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-2xl focus:border-aru-500 outline-none dark:text-white transition-all shadow-sm">
                </div>
                <div>
                    <label class="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_password || 'Мастер-пароль'}</label>
                    <input type="password" id="wiz-password" value="${esc(data.password || '')}" placeholder="${t.placeholder_password || 'Минимум 6 символов'}" class="w-full p-4 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-2xl focus:border-aru-500 outline-none dark:text-white transition-all shadow-sm">
                </div>
                ${Auth.isWebAuthnSupported() ? `
                <div class="p-3 bg-gray-50 dark:bg-gray-900 rounded-2xl border border-gray-100 dark:border-gray-800 space-y-1">
                    <label class="flex items-center gap-3 cursor-pointer">
                        <input type="checkbox" id="wiz-allow-biometrics" ${data.allow_biometrics !== false ? 'checked' : ''} class="w-4 h-4 accent-aru-500 rounded">
                        <span class="text-xs font-bold text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
                            <i data-lucide="fingerprint" class="w-4 h-4 text-aru-500"></i>
                            ${t.wiz_allow_biometrics || 'Разрешить вход по биометрии (Touch ID / Face ID)'}
                        </span>
                    </label>
                    <p class="text-[11px] text-gray-400 pl-7 leading-tight">${t.wiz_allow_biometrics_hint || 'После подтверждения вы сможете быстро входить по отпечатку или лицу на этом устройстве.'}</p>
                </div>` : ''}
                <div class="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-2xl text-xs text-blue-600 dark:text-blue-300 border border-blue-100 dark:border-blue-800 flex gap-3">
                    <i data-lucide="shield-check" class="w-5 h-5 flex-shrink-0"></i>
                    <span>${t.wiz_password_hint || 'Этот пароль используется для шифрования ваших данных внутри браузера. Не теряйте его!'}</span>
                </div>
            </div>`;
        } else if (data.stage === 2) {
            stageHTML = `
            <div class="grid grid-cols-1 gap-4 animate-fade-in">
                <p class="text-sm text-gray-500 mb-2">${t.wiz_step2_desc || 'Выберите, как Ару должна общаться с вами.'}</p>
                
                <div onclick="app.setWizProfile('child')" class="p-4 rounded-2xl border-2 cursor-pointer transition-all hover:shadow-md flex items-center gap-4 ${data.profile === 'child' ? 'border-aru-500 bg-aru-50 dark:bg-aru-900/20' : 'border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-aru-200'}">
                    <div class="w-12 h-12 rounded-xl bg-orange-100 text-orange-500 dark:bg-orange-900/30 flex items-center justify-center">
                        <i data-lucide="baby" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">${t.wiz_profile_child_title || 'Ребенок'}</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_profile_child_desc || 'Понятные объяснения, акцент на обучение и полную безопасность.'}</p>
                    </div>
                </div>

                <div onclick="app.setWizProfile('teen')" class="p-4 rounded-2xl border-2 cursor-pointer transition-all hover:shadow-md flex items-center gap-4 ${data.profile === 'teen' ? 'border-aru-500 bg-aru-50 dark:bg-aru-900/20' : 'border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-aru-200'}">
                    <div class="w-12 h-12 rounded-xl bg-purple-100 text-purple-500 dark:bg-purple-900/30 flex items-center justify-center">
                        <i data-lucide="headphones" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">${t.wiz_profile_teen_title || 'Подросток'}</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_profile_teen_desc || 'Современный тон, баланс между помощью в учебе и личными интересами.'}</p>
                    </div>
                </div>

                <div onclick="app.setWizProfile('adult')" class="p-4 rounded-2xl border-2 cursor-pointer transition-all hover:shadow-md flex items-center gap-4 ${data.profile === 'adult' ? 'border-aru-500 bg-aru-50 dark:bg-aru-900/20' : 'border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-aru-200'}">
                    <div class="w-12 h-12 rounded-xl bg-blue-100 text-blue-500 dark:bg-blue-900/30 flex items-center justify-center">
                        <i data-lucide="user" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">${t.wiz_profile_adult_title || 'Взрослый'}</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_profile_adult_desc || 'Прямой доступ ко всем функциям, профессиональный и полезный тон.'}</p>
                    </div>
                </div>
            </div>`;
        } else if (data.stage === 3) {
            stageHTML = `
            <div class="space-y-4 animate-fade-in">
                <p class="text-sm text-gray-500 mb-2">${t.wiz_step3_desc || 'Настройте подключение к интеллекту Ару.'}</p>
                
                <div class="flex p-1 bg-gray-100 dark:bg-gray-900 rounded-xl mb-4">
                    <button onclick="app.setWizAI('gemini')" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${data.ai_type === 'gemini' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500'}">Gemini</button>
                    <button onclick="app.setWizAI('openrouter')" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${data.ai_type === 'openrouter' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500'}">OpenRouter</button>
                    <button onclick="app.setWizAI('custom')" class="flex-1 py-2 px-1 rounded-lg text-[10px] font-bold transition ${data.ai_type === 'custom' ? 'bg-white shadow-sm text-aru-600' : 'text-gray-500'}">Custom</button>
                </div>

                <div class="space-y-3">
                    ${data.ai_type === 'gemini' ? `
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_gemini_key || 'Gemini API Key'}</label>
                            <input type="password" id="wiz-gemini-key" value="${esc(data.gemini_key || '')}" placeholder="${t.placeholder_password || 'Key'}" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_gemini_model || 'Gemini Model'}</label>
                            <input type="text" id="wiz-gemini-model" value="${esc(data.gemini_model || '')}" placeholder="gemini-2.5-flash" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                    ` : ''}

                    ${data.ai_type === 'openrouter' ? `
                        <div class="p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-[10px] text-amber-600 dark:text-amber-400 border border-amber-100 dark:border-amber-800 mb-2">
                             <i data-lucide="alert-triangle" class="w-3 h-3 inline mr-1"></i> ${t.wiz_or_warning || 'Внимание! Бесплатные модели имеют ограничения и лимиты!'}
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_openrouter_key || 'OpenRouter API Key'}</label>
                            <input type="password" id="wiz-openrouter-key" value="${esc(data.openrouter_key || '')}" placeholder="sk-or-..." class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_openrouter_model || 'Model Name'}</label>
                            <input type="text" id="wiz-openrouter-model" value="${esc(data.openrouter_model || '')}" placeholder="" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_openrouter_url || 'Base URL'}</label>
                            <input type="text" id="wiz-openrouter-url" value="${esc(data.openrouter_url || '')}" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                    ` : ''}

                    ${data.ai_type === 'custom' ? `
                        <div class="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-xl text-[10px] text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-800 mb-2">
                             ${t.wiz_custom_desc || 'Приватные модели Ollama / LM Studio (OpenAI-совместимые)'}
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_custom_url || 'Base URL'}</label>
                            <input type="text" id="wiz-custom-url" value="${esc(data.custom_url || '')}" placeholder="http://localhost:11434/v1" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_custom_model || 'Model Name'}</label>
                            <input type="text" id="wiz-custom-model" value="${esc(data.custom_model || '')}" placeholder="llama-3" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                        <div>
                            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block">${t.label_custom_key || 'API Key'}</label>
                            <input type="password" id="wiz-custom-key" value="${esc(data.custom_key || '')}" placeholder="${t.hint_custom_key_optional || 'Usually not required'}" class="w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm">
                        </div>
                    ` : ''}
                </div>
            </div>`;
        } else if (data.stage === 4) {
            const cardCls = (active) => `p-4 rounded-2xl border-2 cursor-pointer transition-all hover:shadow-md flex items-center gap-4 ${active ? 'border-aru-500 bg-aru-50 dark:bg-aru-900/20' : 'border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-aru-200'}`;
            const inputCls = 'w-full p-3 bg-gray-50 dark:bg-gray-900 border-2 border-gray-100 dark:border-gray-700 rounded-xl focus:border-aru-500 outline-none dark:text-white text-sm';
            const labelCls = 'text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1 block';
            stageHTML = `
            <div class="space-y-4 animate-fade-in">
                <p class="text-sm text-gray-500">${t.wiz_step4_desc || 'Где хранить файл базы? Вы можете изменить это позже в настройках.'}</p>

                <div onclick="app.setWizStorage('browser')" class="${cardCls(data.storage === 'browser')}">
                    <div class="w-12 h-12 rounded-xl bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 flex items-center justify-center flex-shrink-0">
                        <i data-lucide="smartphone" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">${t.wiz_storage_browser_title || 'Только в браузере'}</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_storage_browser_desc || 'По умолчанию. Данные остаются в этом устройстве, экспорт возможен в любой момент.'}</p>
                    </div>
                </div>

                <div onclick="app.setWizStorage('file')" class="${cardCls(data.storage === 'file')}">
                    <div class="w-12 h-12 rounded-xl bg-amber-100 text-amber-600 dark:bg-amber-900/30 flex items-center justify-center flex-shrink-0">
                        <i data-lucide="hard-drive" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">${t.wiz_storage_file_title || 'Файл на устройстве'}</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_storage_file_desc || 'Сохранить .sqlite файл в папку на этом устройстве и синхронизировать его при каждом сохранении.'}</p>
                    </div>
                </div>

                <div onclick="app.setWizStorage('gdrive')" class="${cardCls(data.storage === 'gdrive')}">
                    <div class="w-12 h-12 rounded-xl bg-blue-100 text-blue-500 dark:bg-blue-900/30 flex items-center justify-center flex-shrink-0">
                        <i data-lucide="cloud" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">Google Drive</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_storage_gdrive_desc || 'Ваш личный Google Drive через собственный проект Google Cloud (BYOK). Файл доступен только этому приложению.'}</p>
                    </div>
                </div>

                <div onclick="app.setWizStorage('webdav')" class="${cardCls(data.storage === 'webdav')}">
                    <div class="w-12 h-12 rounded-xl bg-purple-100 text-purple-500 dark:bg-purple-900/30 flex items-center justify-center flex-shrink-0">
                        <i data-lucide="server" class="w-6 h-6"></i>
                    </div>
                    <div class="flex-1">
                        <h4 class="font-bold text-gray-800 dark:text-white">WebDAV</h4>
                        <p class="text-[10px] text-gray-500">${t.wiz_storage_webdav_desc || 'Nextcloud, ownCloud или любой WebDAV-сервер. Полный контроль над инфраструктурой.'}</p>
                    </div>
                </div>

                ${data.storage === 'gdrive' ? `
                <div class="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-2xl border border-blue-100 dark:border-blue-800 space-y-3">
                    <div class="space-y-1.5 text-[10px] text-blue-600 dark:text-blue-400 leading-relaxed">
                        <div>${t.remote_gdrive_hint || 'В Google Cloud Console создайте OAuth Client ID (тип Web) и укажите в Authorized JavaScript origins адрес:'}</div>
                        <div class="flex items-center justify-between bg-white dark:bg-gray-900 px-2.5 py-1 rounded border border-blue-200 dark:border-blue-800">
                            <span class="font-mono text-gray-700 dark:text-gray-300 select-all">${window.location.origin}</span>
                            <button type="button" onclick="navigator.clipboard.writeText(window.location.origin); UI.showToast(window.aruState?.translations?.copied || 'Скопировано');" class="text-blue-600 dark:text-blue-400 font-bold hover:underline ml-2">${t.action_copy || 'Copy'}</button>
                        </div>
                    </div>
                    <div><label class="${labelCls}">${t.remote_label_client_id || 'Google Client ID'}</label>
                        <input type="text" id="wiz-gdrive-client" value="${esc(data.gdrive_client_id || '')}" placeholder="xxxx.apps.googleusercontent.com" class="${inputCls}"></div>
                </div>` : ''}

                ${data.storage === 'webdav' ? `
                <div class="p-4 bg-purple-50 dark:bg-purple-900/20 rounded-2xl border border-purple-100 dark:border-purple-800 space-y-3">
                    <p class="text-[10px] text-purple-600 dark:text-purple-400 leading-relaxed">${t.remote_webdav_hint || 'Nextcloud, ownCloud, Synology или любой WebDAV. В браузере (PWA) сервер должен разрешать CORS (PROPFIND, MKCOL, Depth), либо используйте обратный прокси (/webdav).'}</p>
                    <div><label class="${labelCls}">${t.remote_label_webdav_url || 'Сервер WebDAV'}</label>
                        <input type="text" id="wiz-webdav-url" value="${esc(data.webdav_url || '')}" placeholder="https://cloud.example.com/remote.php/dav/files/me" class="${inputCls}"></div>
                    <div class="grid grid-cols-2 gap-3">
                        <div><label class="${labelCls}">${t.remote_label_webdav_user || 'Имя пользователя'}</label>
                            <input type="text" id="wiz-webdav-user" value="${esc(data.webdav_user || '')}" class="${inputCls}"></div>
                        <div><label class="${labelCls}">${t.remote_label_webdav_pass || 'Пароль'}</label>
                            <input type="password" id="wiz-webdav-pass" value="${esc(data.webdav_pass || '')}" class="${inputCls}"></div>
                    </div>
                    <div><label class="${labelCls}">${t.remote_label_webdav_path || 'Папка (необязательно)'}</label>
                        <input type="text" id="wiz-webdav-path" value="${esc(data.webdav_path || 'Aru')}" class="${inputCls}"></div>
                </div>` : ''}
            </div>`;
        }

        modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm fade-in p-4">
            <div class="bg-white dark:bg-gray-800 rounded-3xl w-full max-w-lg shadow-2xl relative overflow-hidden flex flex-col max-h-[90vh]">
                <!-- Progress Header -->
                <div class="p-6 pb-2 border-b border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
                    <div class="flex items-center justify-between mb-4">
                        <div class="flex items-center gap-3">
                            <div class="w-10 h-10 bg-aru-500 rounded-xl flex items-center justify-center text-white shadow-lg shadow-aru-500/30">
                                <i data-lucide="sparkles" class="w-6 h-6"></i>
                            </div>
                            <div>
                                <h3 class="text-xl font-bold dark:text-white" data-i18n="wiz_title">${t.wiz_title || 'Настройка Ару'}</h3>
                                <p class="text-[10px] font-bold text-aru-500 uppercase tracking-widest"><span data-i18n="wiz_stage">${t.wiz_stage || 'Шаг'}</span> ${data.stage} <span data-i18n="wiz_of">${t.wiz_of || 'из'}</span> 4</p>
                            </div>
                        </div>
                        <button onclick="document.getElementById('modal-container').innerHTML=''" class="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 transition">
                            <i data-lucide="x" class="w-5 h-5"></i>
                        </button>
                    </div>
                    <!-- Indicator dots -->
                    <div class="flex gap-2 mb-2">
                        <div class="h-1.5 flex-1 rounded-full ${data.stage >= 1 ? 'bg-aru-500' : 'bg-gray-200 dark:bg-gray-700'}"></div>
                        <div class="h-1.5 flex-1 rounded-full ${data.stage >= 2 ? 'bg-aru-500' : 'bg-gray-200 dark:bg-gray-700'}"></div>
                        <div class="h-1.5 flex-1 rounded-full ${data.stage >= 3 ? 'bg-aru-500' : 'bg-gray-200 dark:bg-gray-700'}"></div>
                        <div class="h-1.5 flex-1 rounded-full ${data.stage >= 4 ? 'bg-aru-500' : 'bg-gray-200 dark:bg-gray-700'}"></div>
                    </div>
                </div>

                <!-- Stage Content -->
                <div class="p-8 overflow-y-auto flex-1 custom-scrollbar">
                    ${stageHTML}
                </div>

                <!-- Bottom Navigation -->
                <div class="p-6 pt-2 border-t border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50 flex gap-3">
                    ${data.stage > 1 ? `
                        <button onclick="app.prevWizStage()" class="flex-1 py-4 px-6 border border-gray-200 dark:border-gray-700 hover:bg-white dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 rounded-2xl font-bold transition-all flex items-center justify-center gap-2">
                            <i data-lucide="arrow-left" class="w-5 h-5"></i> <span data-i18n="wiz_prev">${t.wiz_prev || 'Назад'}</span>
                        </button>
                    ` : ''}
                    <button onclick="${data.stage === 4 ? 'WizardController.app.handleWizardComplete()' : 'WizardController.app.nextWizStage()'}" class="flex-[2] py-4 px-6 bg-aru-500 hover:bg-aru-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-aru-500/30 flex items-center justify-center gap-2 text-lg">
                        ${data.stage === 4 ? `<i data-lucide="check-circle" class="w-5 h-5"></i> <span data-i18n="wiz_create">${t.wiz_create || 'Создать и Сохранить'}</span>` : `<span data-i18n="wiz_next">${t.wiz_next || 'Далее'}</span> <i data-lucide="arrow-right" class="w-5 h-5"></i>`}
                    </button>
                </div>
            </div>
        </div>`;
        WizardController.app.applyTranslations(modalContainer);
        lucide.createIcons();
    },

    setWizProfile: (p) => { WizardController.app.wizardData.profile = p; WizardController.app.renderWizard(); },
    setWizAI: (t) => { WizardController.app.wizardData.ai_type = t; WizardController.app.renderWizard(); },

    setWizStorage: (s) => {
        const d = WizardController.app.wizardData;
        // Preserve typed provider fields before re-render wipes them
        if (d.storage === 'gdrive') {
            const el = document.getElementById('wiz-gdrive-client');
            if (el) d.gdrive_client_id = el.value.trim();
        } else if (d.storage === 'webdav') {
            const g = (id) => document.getElementById(id)?.value ?? '';
            d.webdav_url = g('wiz-webdav-url').trim();
            d.webdav_user = g('wiz-webdav-user').trim();
            d.webdav_pass = g('wiz-webdav-pass');
            d.webdav_path = g('wiz-webdav-path').trim();
        }
        d.storage = s;
        if (s === 'gdrive') RemoteAdapters.gdrive._ensureGisLoaded().catch(() => {});
        WizardController.app.renderWizard();
    },

    nextWizStage: () => {
        const d = WizardController.app.wizardData;
        if (d.stage === 1) {
            d.dbname = document.getElementById('wiz-dbname').value;
            d.password = document.getElementById('wiz-password').value;
            const bioCheck = document.getElementById('wiz-allow-biometrics');
            if (bioCheck) d.allow_biometrics = bioCheck.checked;
            if (!d.dbname || d.password.length < 6) return UI.showToast("Введите имя базы и пароль (мин 6 симв)", 'alert-circle');
        } else if (d.stage === 3) {
            if (d.ai_type === 'gemini') {
                d.gemini_key = document.getElementById('wiz-gemini-key').value;
                d.gemini_model = document.getElementById('wiz-gemini-model').value || 'gemini-2.5-flash';
                if (!d.gemini_key) return UI.showToast("Введите Gemini API Ключ", 'alert-circle');
            } else if (d.ai_type === 'openrouter') {
                d.openrouter_key = document.getElementById('wiz-openrouter-key').value;
                d.openrouter_model = document.getElementById('wiz-openrouter-model').value;
                d.openrouter_url = document.getElementById('wiz-openrouter-url').value;
                if (!d.openrouter_key || !d.openrouter_model) return UI.showToast("Заполните API ключ и название модели", 'alert-circle');
            } else if (d.ai_type === 'custom') {
                d.custom_key = document.getElementById('wiz-custom-key').value;
                d.custom_model = document.getElementById('wiz-custom-model').value;
                d.custom_url = document.getElementById('wiz-custom-url').value;
                if (!d.custom_url || !d.custom_model) return UI.showToast("Заполните Base URL и название модели", 'alert-circle');
            }
        }
        d.stage++;
        WizardController.app.renderWizard();
    },

    prevWizStage: () => {
        WizardController.app.wizardData.stage--;
        WizardController.app.renderWizard();
    },

    handleWizardComplete: async () => {
        const d = WizardController.app.wizardData;
        // Final capture for stage 3 — its inputs only exist while stage 3 is mounted;
        // on stage 4 the values were already captured on the 3→4 transition
        if (d.ai_type === 'gemini') {
            const keyEl = document.getElementById('wiz-gemini-key');
            if (keyEl) {
                d.gemini_key = keyEl.value;
                d.gemini_model = document.getElementById('wiz-gemini-model').value || 'gemini-2.5-flash';
                if (!d.gemini_key) return UI.showToast("Введите Gemini API Ключ", 'alert-circle');
            }
        } else if (d.ai_type === 'openrouter') {
            const keyEl = document.getElementById('wiz-openrouter-key');
            if (keyEl) {
                d.openrouter_key = keyEl.value;
                d.openrouter_model = document.getElementById('wiz-openrouter-model').value;
                d.openrouter_url = document.getElementById('wiz-openrouter-url').value;
                if (!d.openrouter_key || !d.openrouter_model) return UI.showToast("Заполните API ключ и название модели", 'alert-circle');
            }
        } else if (d.ai_type === 'custom') {
            const urlEl = document.getElementById('wiz-custom-url');
            if (urlEl) {
                d.custom_key = document.getElementById('wiz-custom-key').value;
                d.custom_model = document.getElementById('wiz-custom-model').value;
                d.custom_url = urlEl.value;
                if (!d.custom_url || !d.custom_model) return UI.showToast("Заполните Base URL и название модели", 'alert-circle');
            }
        }

        // Capture stage-4 storage fields
        const t = state.translations || {};
        const storage = d.storage || 'browser';
        if (storage === 'gdrive') {
            const el = document.getElementById('wiz-gdrive-client');
            if (el) d.gdrive_client_id = el.value.trim();
            if (!d.gdrive_client_id) return UI.showToast(t.remote_alert_client_id || 'Введите Client ID вашего Google Cloud проекта', 'alert-circle');
        } else if (storage === 'webdav') {
            const g = (id) => document.getElementById(id)?.value ?? '';
            d.webdav_url = g('wiz-webdav-url').trim();
            d.webdav_user = g('wiz-webdav-user').trim();
            d.webdav_pass = g('wiz-webdav-pass');
            d.webdav_path = g('wiz-webdav-path').trim();
            if (!d.webdav_url || !d.webdav_user || !d.webdav_pass) {
                return UI.showToast(t.remote_alert_webdav_fields || 'Заполните URL, имя пользователя и пароль WebDAV', 'alert-circle');
            }
        }

        try {
            const hash = await Auth.hashPassword(d.password);
            // Create a unique storage key for this new DB so multiple DBs don't collide
            const safeName = (d.dbname || 'aru').replace(/[^a-z0-9\-_]/gi, '_').toLowerCase().slice(0, 40);
            const dbKey = `aru_db_${safeName}_${Date.now()}`;
            await DB.createDBWithKey(hash, dbKey);

            DB.saveSetting('db_name', d.dbname);
            DB.saveSetting('user_mode', d.profile);
            DB.saveSetting('user_name', '');
            DB.saveSetting('db_password', hash);

            DB.saveSetting('llm_type', d.ai_type);
            DB.saveSetting('gemini_key', d.gemini_key);
            DB.saveSetting('gemini_model', d.gemini_model);
            DB.saveSetting('openrouter_key', d.openrouter_key);
            DB.saveSetting('openrouter_model', d.openrouter_model);
            DB.saveSetting('openrouter_url', d.openrouter_url);
            DB.saveSetting('custom_key', d.custom_key);
            DB.saveSetting('custom_model', d.custom_model);
            DB.saveSetting('custom_url', d.custom_url);
            DB.saveSetting('token_limit', d.ai_type === 'custom' ? '8192' : '32768');
            DB.saveSetting('max_output_tokens', d.ai_type === 'custom' ? '2048' : '8192');

            // Remote sync defaults (editable later in Settings → Storage)
            DB.saveSetting('remote_sync_mode', 'auto', false);
            DB.saveSetting('remote_conflict', 'ask', false);
            DB.saveSetting('remote_poll', '0', false);
            DB.saveSetting('biometrics_enabled', d.allow_biometrics ? 'true' : 'false', false);

            if (d.allow_biometrics && Auth.isWebAuthnSupported()) {
                try {
                    await Auth.registerBiometrics(d.password, dbKey, d.dbname);
                } catch (e) {
                    console.warn('Biometrics setup skipped or cancelled during wizard', e);
                }
            }

            if (storage === 'gdrive') {
                const tokens = await RemoteAdapters.gdrive.authorize(d.gdrive_client_id);
                const profile = {
                    type: 'gdrive',
                    clientId: d.gdrive_client_id,
                    accessToken: tokens.accessToken,
                    accessTokenExp: Date.now() + (tokens.expiresIn || 3600) * 1000,
                    fileName: 'aru_database.sqlite',
                    createdAt: Date.now()
                };
                await RemoteStorage.saveProfile(profile, d.password);
                const v2 = await WizardController._enableSyncV2(d.password);
                if (!v2) {
                    await RemoteStorage.createRemoteFile('aru_database.sqlite');
                    await RemoteStorage.pushNow(DB.db.export());
                }
                await DB.save();
                WizardController.app.startSession();
                return;
            }

            if (storage === 'webdav') {
                await WizardController.setupWebdavCreate(d);
            } else if (storage === 'file') {
                // Use native file picker to create the file and get write access
                const ok = await DB.saveToSelectedFile();
                if (!ok) {
                    // Fallback to manual export if picker fails/cancelled
                    DB.exportToFile(d.dbname);
                }
            }

            await DB.save();
            WizardController.app.startSession();
        } catch (e) {
            console.error(e);
            await UI.alert("Error: " + e.message);
        }
    },

    // Turns on merge-based sync for a freshly created workspace. Returns false
    // when the user declined or v2 is unavailable, so the caller keeps the
    // legacy single-file cloud flow.
    _enableSyncV2: async (password) => {
        const t = state.translations || {};
        const engine = window.SyncEngine;
        if (!engine) return false;
        try {
            let force = false;
            if (await engine.hasCloudWorkspace()) {
                force = await UI.confirm(t.remote_replace_workspace_confirm || 'В облаке уже есть синхронизированная база.\n\nЗаменить её этой новой базой? Прежние снимки останутся в виде резервных копий.');
                if (!force) return false;
            }
            await engine.enableWorkspace({ password, force });
            return true;
        } catch (e) {
            console.error('enableSyncV2 failed', e);
            UI.showToast((t.remote_sync_v2_failed || 'Синхронизация включена в простом режиме') + ': ' + e.message, 'alert-circle');
            return false;
        }
    },

    setupWebdavCreate: async (d) => {
        const t = state.translations || {};
        try {
            const profile = {
                type: 'webdav',
                url: d.webdav_url,
                username: d.webdav_user,
                password: d.webdav_pass,
                davPath: d.webdav_path,
                fileName: 'aru_database.sqlite',
                createdAt: Date.now()
            };
            await RemoteStorage.saveProfile(profile, d.password);
            const v2 = await WizardController._enableSyncV2(d.password);
            if (!v2) {
                await RemoteStorage.createRemoteFile('aru_database.sqlite');
                await RemoteStorage.pushNow(DB.db.export());
            }
        } catch (e) {
            console.error('setupWebdavCreate failed', e);
            await UI.alert((t.remote_error_setup || 'База создана локально, но настройка WebDAV не удалась. Проверьте параметры в Настройках → Хранилище.') + '\n' + e.message);
        }
    },

    loginWithBiometrics: async () => {
        const t = state.translations || {};
        try {
            const pwd = await Auth.authenticateBiometrics(DB.dbPath || 'default');
            if (!pwd) return;
            await WizardController._completeLoginWithPassword(pwd);
        } catch (e) {
            console.error('Biometric authentication error', e);
            if (e.name !== 'NotAllowedError') {
                await UI.alert((t.alert_biometrics_failed || 'Ошибка биометрии: ') + e.message);
            }
        }
    },

    _completeLoginWithPassword: async (pwd) => {
        if (DB.fileHandle) {
            const granted = await DB.checkFilePermission();
            if (!granted) {
                const t = state.translations || {};
                await UI.alert(t.alert_write_permission || "Для работы требуется разрешение на запись в файл базы данных.");
                return;
            }
        }

        const res = DB.exec("SELECT value FROM settings WHERE key='db_password'");
        if (!res.length || !res[0].values.length) {
            const t = state.translations || {};
            await UI.alert(t.alert_db_not_found || 'Error: Password not found');
            return;
        }
        const storedHash = res[0].values[0][0] ?? '';
        if (storedHash !== '') {
            const isValid = pwd ? await Auth.verifyPassword(pwd, storedHash) : false;
            if (!isValid) {
                const t = state.translations || {};
                await UI.alert(t.alert_wrong_password || 'Wrong password');
                return;
            }
        }

        const linkAfterLogin = WizardController._pendingLinkAfterLogin;
        WizardController._pendingLinkAfterLogin = false;

        if (WizardController._pendingRemoteProfile) {
            if (pwd) {
                try {
                    await RemoteStorage.saveProfile(WizardController._pendingRemoteProfile, pwd);
                } catch (e) {
                    console.warn('Failed to persist remote profile', e);
                }
            }
            WizardController._pendingRemoteProfile = null;
        } else if (pwd && await RemoteStorage.isConfigured()) {
            try {
                await RemoteStorage.unlock(pwd);
            } catch (e) {
                console.warn('Remote profile unlock failed', e);
            }
        }

        // A known password can unwrap the workspace key of an existing cloud
        // workspace; v2 then owns sync and refreshRemoteSync skips the legacy path.
        if (pwd) {
            try {
                await window.SyncEngine?.start?.({ password: pwd });
            } catch (e) {
                console.warn('Sync v2 start after login failed', e);
            }
        }

        await WizardController.app.refreshRemoteSync();
        WizardController.app.startSession();
        if (linkAfterLogin) await WizardController.app.completeRemoteLink();
    },

    handleLogin: async (e) => {
        e.preventDefault();
        const pwd = e.target.password ? e.target.password.value : '';

        await WizardController._completeLoginWithPassword(pwd);
    },

    handleOpenDBPicker: async () => {
        const ok = await DB.openFromFilePicker();
        if (ok) {
            WizardController.app.openModal('login'); // Ask for password of the newly picked file
        }
    },

    handleImportDB: async (e) => {
        e.preventDefault();
        const pwd = e.target.password ? e.target.password.value : '';
        const fileInput = document.getElementById('open-file');

        try {
            if (!fileInput.files.length) {
                const t = state.translations || {};
                UI.showToast(t.alert_select_file || "Пожалуйста, сначала выберите файл базы.", 'alert-circle');
                return;
            }

            // Verify the password against the candidate file first: importing
            // replaces the live DB immediately, so a wrong password or broken
            // file must not touch the current data.
            const storedHash = await DB.readPasswordHashFromFile(fileInput.files[0]);
            if (storedHash === null || storedHash === undefined) {
                const t = state.translations || {};
                await UI.alert(t.alert_corrupt_db || 'Eror: File is not a base or broken');
                return;
            }

            if (storedHash !== '') {
                const isValid = pwd ? await Auth.verifyPassword(pwd, storedHash) : false;
                if (!isValid) {
                    const t = state.translations || {};
                    await UI.alert(t.alert_wrong_password || 'Неверный пароль');
                    return;
                }
            }

            const previousDb = DB.db;
            try {
                await DB.importFromFile(fileInput.files[0]);
            } catch (importErr) {
                DB.db = previousDb;
                throw importErr;
            }
            WizardController.app.startSession();
        } catch (err) {
            console.error(err);
            await UI.alert('Open Error: ' + err.message);
        }
    },

    resetDB: async () => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.confirm_reset_db || "Внимание! Это удалит текущую базу из браузера безвозвратно. Продолжить?"))) return;
        const dbPath = DB.dbPath || 'aru_db_v1';
        try { await window.SyncEngine?.disable?.(); } catch (_) {}
        try { window.RemoteStorage?.lock?.(); } catch (_) {}
        const lfKeys = [
            dbPath,
            DB.handleKey,
            `aru_remote_${dbPath}`,
            `aru_remote_meta_${dbPath}`,
            `aru_sync_trusted_${dbPath}`,
            `aru_sync_base_${dbPath}`
        ].filter(Boolean);
        for (const k of lfKeys) {
            try { await localforage.removeItem(k); } catch (e) { console.warn('Failed to remove localforage item', k, e); }
        }
        const lsKeys = [
            'aru_authorized',
            'aru_active_db',
            'aru_last_chat',
            'task_plugin_pending',
            'aru_skills_project',
            Auth.getBiometricsKey(dbPath),
            `aru_sync_trusted_${dbPath}`,
            `aru_sync_trust_${dbPath}`,
            `aru_sync_meta2_${dbPath}`
        ];
        for (const k of lsKeys) {
            try { localStorage.removeItem(k); } catch (_) {}
        }
        location.reload();
    },

    // Graceful disconnect: do not delete DB data, just remove file handle and unauthorize session
    disconnectDB: async () => {
        if ((state.userSettings?.user_mode || 'adult') === 'child' && state.userSettings?.db_password) {
            WizardController.app.promptPassword(() => WizardController._disconnectDBAuthorized());
            return;
        }
        return WizardController._disconnectDBAuthorized();
    },

    _disconnectDBAuthorized: async () => {
        const t = state.translations || {};
        if (!(await UI.confirm(t.confirm_disconnect_db || "Текущее подключение будет разорвано. Выберите базу для подключения. Продолжить?"))) return;
        try { window.SyncEngine?.stop?.(); } catch (_) {}
        try { window.RemoteStorage?.lock?.(); } catch (_) {}
        try {
            // Clear file handle in DB and storage, but keep DB data in IndexedDB
            if (DB && typeof DB.setFileHandle === 'function') await DB.setFileHandle(null);
            if (DB.handleKey) { try { await localforage.removeItem(DB.handleKey); } catch (e) { console.warn('Failed to remove handle from storage', e); } }
        } catch (e) {
            console.warn('disconnectDB: cleanup failed', e);
        }
        // De-authorize session and show login
        localStorage.removeItem('aru_authorized');
        localStorage.removeItem('task_plugin_pending');
        localStorage.removeItem('aru_skills_project');
        location.reload();
    },
};
