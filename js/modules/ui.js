/*
---ARU-LAB.SPACE---ALMATY---2026---
User interface controller managing DOM manipulations, animations, and toast notifications.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState } from './aruState.js';

const ALLOWED_EMOTIONS = new Set([
    'angry', 'cool', 'crazy', 'cry', 'geek', 'happy', 'love',
    'normal', 'oh', 'please', 'rock', 'sad', 'sleep', 'thinking', 'wow'
]);

export const UI = {
    container: document.getElementById('messages-container'),
    modalContainer: document.getElementById('modal-container'),

    closeModal() {
        if (this.modalContainer) this.modalContainer.innerHTML = '';
        else document.getElementById('modal-container').innerHTML = '';
    },

    // Native alert/confirm/prompt block the whole tab and drop desktop fullscreen,
    // so app code uses these in-page replacements. They are async by design:
    // confirm/prompt cannot return a value synchronously.
    _dialogQueue: Promise.resolve(),

    _enqueueDialog(open) {
        const result = this._dialogQueue.then(open);
        this._dialogQueue = result.then(() => {}, () => {});
        return result;
    },

    alert(message, options = {}) {
        return this._enqueueDialog(() => this._openDialog({ ...options, mode: 'alert', message }));
    },

    confirm(message, options = {}) {
        return this._enqueueDialog(() => this._openDialog({ ...options, mode: 'confirm', message }));
    },

    prompt(message, defaultValue = '', options = {}) {
        return this._enqueueDialog(() => this._openDialog({ ...options, mode: 'prompt', message, value: defaultValue }));
    },

    // Dialogs live outside #modal-container: desktop mode adopts every node added
    // there into a window and closes the previously adopted one, which would
    // discard the settings modal that opened the dialog in the first place.
    _dialogHost() {
        let host = document.getElementById('aru-dialog-host');
        if (!host) {
            host = document.createElement('div');
            host.id = 'aru-dialog-host';
            document.body.appendChild(host);
        }
        return host;
    },

    _openDialog({ mode, message, value = '', okText, cancelText, inputType = 'text' }) {
        const t = aruGlobalState.translations || {};
        return new Promise((resolve) => {
            const prevFocus = document.activeElement;
            const root = document.createElement('div');
            root.className = 'aru-dialog-root fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/40 animate-fade-in';

            const box = document.createElement('div');
            box.className = 'aru-dialog bg-white dark:bg-gray-900 w-full max-w-sm rounded-2xl shadow-2xl border border-gray-100 dark:border-gray-800 p-5';
            box.setAttribute('role', 'dialog');
            box.setAttribute('aria-modal', 'true');

            const text = document.createElement('div');
            text.id = 'aru-dialog-title-' + Math.random().toString(36).slice(2, 8);
            text.className = 'text-sm font-bold text-gray-800 dark:text-gray-100 whitespace-pre-line break-words';
            text.textContent = String(message ?? '');
            box.setAttribute('aria-labelledby', text.id);
            box.appendChild(text);

            let input = null;
            if (mode === 'prompt') {
                input = document.createElement('input');
                input.type = inputType;
                input.value = String(value ?? '');
                input.className = 'mt-3 w-full p-2.5 bg-gray-50 dark:bg-gray-950 border-2 border-gray-100 dark:border-gray-800 rounded-xl text-sm outline-none focus:border-orange-500 dark:text-gray-100';
                box.appendChild(input);
            }

            const actions = document.createElement('div');
            actions.className = 'flex justify-end gap-2 mt-5';

            let cancelBtn = null;
            if (mode !== 'alert') {
                cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-xl text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition';
                cancelBtn.textContent = cancelText || t.btn_cancel || 'Cancel';
                actions.appendChild(cancelBtn);
            }

            const okBtn = document.createElement('button');
            okBtn.type = 'button';
            okBtn.className = 'px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-black uppercase tracking-widest rounded-xl transition shadow-lg shadow-orange-500/20';
            okBtn.textContent = okText || t.btn_confirm || 'OK';
            actions.appendChild(okBtn);
            box.appendChild(actions);
            root.appendChild(box);

            const container = this._dialogHost() || document.body;
            container.appendChild(root);

            let settled = false;
            let observer = null;
            const cancelValue = mode === 'prompt' ? null : false;

            function finish(result) {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKey, true);
                if (observer) observer.disconnect();
                if (root.parentNode) root.parentNode.removeChild(root);
                if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
                    try { prevFocus.focus(); } catch (_) {}
                }
                resolve(result);
            }

            function submit() {
                finish(mode === 'alert' ? undefined : mode === 'prompt' ? input.value : true);
            }

            function onKey(event) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finish(cancelValue);
                } else if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (cancelBtn && document.activeElement === cancelBtn) {
                        finish(cancelValue);
                    } else {
                        submit();
                    }
                } else if (event.key === 'Tab') {
                    const focusables = [input, cancelBtn, okBtn].filter(Boolean);
                    if (focusables.length > 0) {
                        event.preventDefault();
                        const idx = focusables.indexOf(document.activeElement);
                        const next = event.shiftKey
                            ? (idx <= 0 ? focusables.length - 1 : idx - 1)
                            : (idx === -1 || idx >= focusables.length - 1 ? 0 : idx + 1);
                        focusables[next].focus();
                    }
                }
            }
            document.addEventListener('keydown', onKey, true);

            // Desktop mode turns modals into windows; closing or detaching settles as cancel.
            observer = new MutationObserver(() => {
                if (!root.isConnected) finish(cancelValue);
            });
            observer.observe(container, { childList: true });

            okBtn.addEventListener('click', submit);
            if (cancelBtn) cancelBtn.addEventListener('click', () => finish(cancelValue));
            root.addEventListener('mousedown', (event) => { if (event.target === root) finish(cancelValue); });

            setTimeout(() => (input || okBtn).focus(), 30);
        });
    },

    showToast(message, icon = 'info') {
        let stack = document.getElementById('aru-toast-stack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'aru-toast-stack';
            stack.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 z-[200] flex flex-col items-center gap-2 pointer-events-none max-w-[90vw]';
            document.body.appendChild(stack);
        }
        const toast = document.createElement('div');
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        toast.className = 'bg-gray-800 dark:bg-gray-900 text-white text-xs py-1.5 px-3 rounded-full opacity-0 transition-opacity duration-500 flex items-center gap-2 max-w-full shadow-lg pointer-events-auto border border-white/10';
        const safeIcon = String(icon || 'info').replace(/[^a-z0-9-]/gi, '');
        toast.innerHTML = `<i data-lucide="${safeIcon}" class="w-3 h-3 text-aru-400 shrink-0"></i> <span class="truncate">${UI.escapeHTML(message)}</span>`;
        stack.appendChild(toast);
        requestAnimationFrame(() => toast.classList.remove('opacity-0'));
        setTimeout(() => {
            toast.classList.add('opacity-0');
            setTimeout(() => toast.remove(), 500);
        }, 3500);
        if (typeof lucide !== 'undefined') lucide.createIcons();
        window.ChatController?.syncComposerContextBar?.();
    },

    scrollToBottom() {
        if (this.container) this.container.scrollTop = this.container.scrollHeight;
    },

    createStreamingMessage() {
        if (!this.container) this.container = document.getElementById('messages-container');
        const root = document.createElement('div');
        root.className = 'flex flex-col mb-8 animate-fade-in-up aru-streaming-msg';
        root.innerHTML = `
            <div class="flex gap-4">
                <div class="flex flex-col items-center">
                    <div class="w-10 h-10 rounded-full bg-aru-50 dark:bg-aru-900/50 flex items-center justify-center border border-aru-100 dark:border-aru-800 shadow-sm relative text-xl">
                        🦊
                    </div>
                </div>
                <div class="flex-1 max-w-[85%]">
                    <div class="bg-white dark:bg-gray-800 p-4 rounded-2xl rounded-tl-none border border-aru-200/70 dark:border-aru-800/60 shadow-sm text-gray-800 dark:text-gray-100 text-sm">
                        <div class="aru-stream-body prose prose-sm dark:prose-invert max-w-none break-words"></div>
                    </div>
                </div>
            </div>`;
        let mounted = false;
        const bodyEl = root.querySelector('.aru-stream-body');
        return {
            root,
            bodyEl,
            mount: () => {
                if (mounted || !this.container) return;
                mounted = true;
                this.hideTyping();
                this.container.appendChild(root);
                this.scrollToBottom();
            },
            update: (html) => {
                if (!mounted) {
                    if (!this.container) return;
                    mounted = true;
                    this.hideTyping();
                    this.container.appendChild(root);
                }
                const nearBottom = !this.container || (this.container.scrollHeight - this.container.scrollTop - this.container.clientHeight) < 120;
                bodyEl.innerHTML = html;
                if (nearBottom) this.scrollToBottom();
            },
            remove: () => {
                if (root.parentNode) root.parentNode.removeChild(root);
            }
        };
    },

    escapeHTML(text) {
        if (!text) return '';
        return text.toString()
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    },

    _ensureCopyDelegation() {
        if (this._copyDelegationBound) return;
        this._copyDelegationBound = true;
        document.addEventListener('click', (e) => {
            const codeBtn = e.target.closest ? e.target.closest('[data-copy-code]') : null;
            if (codeBtn) {
                const id = codeBtn.getAttribute('data-copy-code');
                const text = (window.aruContentCache && window.aruContentCache[id]) || '';
                if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                    navigator.clipboard.writeText(text).then(() => {
                        codeBtn.classList.add('text-emerald-500');
                        setTimeout(() => codeBtn.classList.remove('text-emerald-500'), 1200);
                    }).catch(() => {});
                }
                return;
            }
            const msgBtn = e.target.closest ? e.target.closest('[data-copy-msg]') : null;
            if (msgBtn) {
                const id = msgBtn.getAttribute('data-copy-msg');
                let text = (window.aruCopyTextCache && window.aruCopyTextCache[id]);
                if (text === undefined) {
                    const raw = (window.aruContentCache && window.aruContentCache[id]) || '';
                    text = raw;
                }
                if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                    navigator.clipboard.writeText(String(text || '')).then(() => {
                        msgBtn.classList.add('text-emerald-500');
                        setTimeout(() => msgBtn.classList.remove('text-emerald-500'), 1200);
                    }).catch(() => {});
                }
                return;
            }
            const regenBtn = e.target.closest ? e.target.closest('[data-regen-msg]') : null;
            if (regenBtn) {
                window.ChatController?.regenerateLastMessage?.();
            }
        });
    },

    initMarked() {
        this._ensureCopyDelegation();
        if (typeof marked === 'undefined') return;
        const renderer = new marked.Renderer();
        renderer.code = (codeOrObj, language) => {
            let code = codeOrObj;
            let lang = language;
            if (typeof codeOrObj === 'object' && codeOrObj !== null) {
                code = codeOrObj.text;
                lang = codeOrObj.lang || language;
            }
            if (typeof code !== 'string') code = String(code || '');

            const codeId = 'c-' + Math.random().toString(36).substring(2, 9);
            if (!window.aruContentCache) window.aruContentCache = {};
            window.aruContentCache[codeId] = code;

            const safeLang = String(lang || '').replace(/[^a-z0-9_-]/gi, '');
            const validLang = !!(safeLang && typeof hljs !== 'undefined' && hljs.getLanguage(safeLang));
            const highlighted = (typeof hljs !== 'undefined')
                ? (validLang ? hljs.highlight(code, { language: safeLang }).value : hljs.highlightAuto(code).value)
                : this.escapeHTML(code);
            const langLabel = this.escapeHTML(lang || 'code');

            return `
            <div class="my-4 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700 shadow-sm">
                <div class="bg-gray-100 dark:bg-gray-800 px-4 py-2 flex justify-between items-center border-b border-gray-200 dark:border-gray-700">
                    <span class="text-[10px] font-bold text-gray-400 uppercase tracking-widest">${langLabel}</span>
                    <button type="button" class="text-xs text-gray-500 hover:text-aru-500 transition-colors flex items-center gap-1" data-copy-code="${codeId}">
                        <i data-lucide="copy" class="w-3 h-3"></i>
                    </button>
                </div>
                <pre class="m-0 p-4 bg-gray-50 dark:bg-gray-900/50 overflow-x-auto"><code class="hljs language-${safeLang}">${highlighted}</code></pre>
            </div>`;
        };
        marked.setOptions({ renderer });
    },

    showTyping() {
        const id = 'typing-indicator';
        if (document.getElementById(id)) return;
        const html = `
        <div id="${id}" class="flex gap-3 mb-4 animate-fade-in-up">
            <div class="w-8 h-8 rounded-full bg-aru-100 dark:bg-aru-900 flex items-center justify-center overflow-hidden border border-aru-200 dark:border-aru-800">
                 <img src="media/emotions/thinking.png" class="w-full h-full object-cover animate-pulse">
            </div>
            <div class="bg-white dark:bg-gray-800 p-3 rounded-2xl rounded-tl-none border border-gray-200 dark:border-gray-700 shadow-sm flex items-center gap-1">
                <span class="w-2 h-2 bg-gray-400 rounded-full animate-bounce"></span>
                <span class="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style="animation-delay: 0.2s"></span>
                <span class="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style="animation-delay: 0.4s"></span>
            </div>
        </div>`;
        if (this.container) this.container.insertAdjacentHTML('beforeend', html);
        this.scrollToBottom();
    },

    hideTyping() {
        const el = document.getElementById('typing-indicator');
        if (el) el.remove();
    },

    // The send button doubles as a stop button while a reply is generating.
    setComposerSending(isSending) {
        const btn = document.getElementById('send-btn');
        if (!btn) return;
        const t = (aruGlobalState && aruGlobalState.translations) || {};
        const label = isSending
            ? (t.btn_stop || 'Stop')
            : (t.btn_send || 'Send');
        btn.innerHTML = `<i data-lucide="${isSending ? 'square' : 'send'}" class="w-5 h-5"></i>`;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.dataset.sending = isSending ? 'true' : 'false';
        if (typeof lucide !== 'undefined') lucide.createIcons();
        window.ChatController?.syncComposerContextBar?.();
    },

    appendMessage(msg) {
        this._ensureCopyDelegation();
        if (!this.container) this.container = document.getElementById('messages-container');

        const isUser = msg.role === 'user';
        let parsedContent = '';

        if (msg.isHTML) {
            parsedContent = msg.content;
            // Legacy rows may hold fully escaped HTML; decode only those, otherwise
            // legitimate entities (code samples, TeX like `a &lt; b`) would flatten the markup
            try {
                const looksEscaped = typeof parsedContent === 'string' &&
                    parsedContent.indexOf('&lt;') !== -1 &&
                    !/<[a-zA-Z!/]/.test(parsedContent);
                if (looksEscaped) {
                    const doc = new DOMParser().parseFromString(parsedContent, 'text/html');
                    const decoded = doc.documentElement.textContent || parsedContent;
                    if (decoded && decoded.indexOf('<') !== -1) parsedContent = decoded;
                }
            } catch (e) {
                // Fallback to original content in case of decoding errors
            }
            parsedContent = this.sanitizeHTML(parsedContent);
        } else {
            parsedContent = this.parseMarkdownWithMath(msg.content);
        }

        const msgId = 'm-' + Math.random().toString(36).substring(2, 9);
        if (!window.aruContentCache) window.aruContentCache = {};
        if (!window.aruCopyTextCache) window.aruCopyTextCache = {};
        window.aruContentCache[msgId] = msg.content;
        if (msg.isHTML) {
            let plain = String(parsedContent || '');
            try {
                const tmp = document.createElement('div');
                tmp.innerHTML = plain;
                plain = (tmp.innerText || tmp.textContent || '').trim();
            } catch (_) {}
            window.aruCopyTextCache[msgId] = plain;
        } else {
            window.aruCopyTextCache[msgId] = String(msg.content || '');
        }

        const dbIdAttr = (msg.id !== undefined && msg.id !== null) ? ` data-msg-id="${msg.id}"` : '';
        const errAttr = msg.isError ? ' data-msg-error="1"' : '';

        let html = '';

        // Implements safe access to the global application state object
        const appState = aruGlobalState || window.aruState || {};
        const settings = appState.userSettings || {};

        if (isUser) {
            // Message file names (sent attachments) — stored as an array or a JSON string from DB
            let fileNames = Array.isArray(msg.fileNames) ? msg.fileNames : null;
            if (!fileNames && typeof msg.attachments === 'string' && msg.attachments) {
                try {
                    const parsed = JSON.parse(msg.attachments);
                    if (Array.isArray(parsed)) fileNames = parsed;
                } catch (e) { /* legacy rows without attachments */ }
            }

            let filesBadgeHTML = '';
            if (fileNames && fileNames.length > 0) {
                if (!window.aruFilesCache) window.aruFilesCache = {};
                window.aruFilesCache[msgId] = fileNames;
                const badgeTitle = (appState.translations && appState.translations.msg_files_badge) || 'Файлы сообщения';
                filesBadgeHTML = `
                <div class="msg-files-badge-wrap" onmouseenter="window.aruMsgFiles.show('${msgId}', this)" onmouseleave="window.aruMsgFiles.hide(this)">
                    <button type="button" class="msg-files-badge" onclick="window.aruMsgFiles.toggle('${msgId}', this)" title="${UI.escapeHTML(badgeTitle)}" aria-label="${UI.escapeHTML(badgeTitle)}">
                        <i data-lucide="paperclip" class="w-3.5 h-3.5"></i>
                        <span>${fileNames.length}</span>
                    </button>
                    <div class="msg-files-popover chapters-panel hidden" role="tooltip"></div>
                </div>`;
            }

            const reactionEmoji = String(msg.reaction || '').trim();
            const reactionHTML = reactionEmoji
                ? `<span class="aru-msg-reaction" aria-label="Aru reaction">${UI.escapeHTML(reactionEmoji)}</span>`
                : '';

            html = `
            <div class="flex gap-3 ${reactionEmoji ? 'mb-7' : 'mb-6'} flex-row-reverse animate-fade-in-up group${filesBadgeHTML ? ' relative z-10' : ''}" data-msg-role="user"${dbIdAttr}>
                <div class="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-gray-500 overflow-hidden">
                    <i data-lucide="user" class="w-5 h-5"></i>
                </div>
                <div class="max-w-[80%] flex flex-col items-end gap-1.5">
                    <div class="aru-user-bubble bg-aru-500 text-white p-3 px-4 rounded-2xl rounded-tr-none shadow-md text-sm selection:bg-white/30">
                        <div class="prose prose-invert prose-sm max-w-none break-words">
                            ${parsedContent}
                        </div>
                        ${reactionHTML}
                    </div>
                    ${filesBadgeHTML}
                </div>
            </div>`;
        } else {
            const showStickers = settings.show_stickers !== 'false';
            const safeEmotion = ALLOWED_EMOTIONS.has(msg.emotion) ? msg.emotion : '';
            const moodClass = safeEmotion ? `aru-${safeEmotion}` : '';

            // Renders clickable quick-reply buttons proposed by the model; clicking one
            // sends its label as the user's next message
            let suggestionsHTML = '';
            if (Array.isArray(msg.suggestions) && msg.suggestions.length > 0) {
                if (!window.aruSuggestionsCache) window.aruSuggestionsCache = {};
                window.aruSuggestionsCache[msgId] = msg.suggestions;
                suggestionsHTML = `
                <div class="flex flex-wrap gap-2 mt-2 ml-12 mr-4">
                    ${msg.suggestions.map((s, i) => `
                        <button type="button" onclick="window.aruSendSuggestion('${msgId}', ${i})"
                            class="text-xs bg-aru-50 dark:bg-aru-900/50 border border-aru-200 dark:border-aru-800 text-aru-700 dark:text-aru-300 rounded-full px-3 py-1.5 hover:bg-aru-100 dark:hover:bg-aru-900 hover:border-aru-300 dark:hover:border-aru-700 transition-colors animate-fade-in-up text-left max-w-full">
                            ${UI.escapeHTML(s)}
                        </button>`).join('')}
                </div>`;
            }

            // Generates and appends HTML for character stickers if enabled in user settings
            let truncatedHTML = '';
            if (msg.truncated) {
                const t = appState.translations || {};
                const contLabel = this.escapeHTML(t.msg_truncated_continue || 'Ответ достиг лимита длины — Продолжить');
                truncatedHTML = `
                <div class="mt-2 ml-14">
                    <button type="button" onclick="window.aruContinueTruncated && window.aruContinueTruncated()"
                        class="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/50 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition">
                        <i data-lucide="zap" class="w-3.5 h-3.5"></i>
                        <span>${contLabel}</span>
                    </button>
                </div>`;
            }

            let stickerHTML = '';
            if (showStickers && safeEmotion) {
                stickerHTML = `
                <div class="mt-2 ml-10 animate-fade-in-up">
                    <img src="media/emotions/${safeEmotion}.png" class="w-24 h-24 object-contain transition-transform hover:scale-110 ${moodClass}" onerror="this.style.display='none'">
                </div>`;
            }

            html = `
            <div class="flex flex-col mb-8 animate-fade-in-up group" data-msg-role="model"${dbIdAttr}${errAttr}>
                <div class="flex gap-4">
                    <div class="flex flex-col items-center">
                        <div class="w-10 h-10 rounded-full bg-aru-50 dark:bg-aru-900/50 flex items-center justify-center border border-aru-100 dark:border-aru-800 shadow-sm relative text-xl">
                            🦊
                        </div>
                    </div>
                    <div class="flex-1 max-w-[85%]">
                        <div class="bg-white dark:bg-gray-800 p-4 rounded-2xl rounded-tl-none border border-gray-100 dark:border-gray-700 shadow-sm text-gray-800 dark:text-gray-100 text-sm">
                            <div class="prose prose-sm dark:prose-invert max-w-none break-words">
                                ${parsedContent}
                            </div>
                        </div>
                         <div class="msg-actions flex gap-2 mt-1 ml-1 opacity-0 group-hover:opacity-100 transition-opacity">
                             <button type="button" class="text-xs text-gray-400 hover:text-aru-500 flex items-center gap-1" data-copy-msg="${msgId}">
                                <i data-lucide="copy" class="w-3 h-3"></i> ${settings.translations?.action_copy || appState.translations?.action_copy || 'Copy'}
                             </button>
                         </div>
                    </div>
                </div>
                ${truncatedHTML}
                ${suggestionsHTML}
                ${stickerHTML}
            </div>`;
        }

        if (this.container) {
            this.container.insertAdjacentHTML('beforeend', html);
            const addedEl = this.container.lastElementChild;
            this.renderMath(addedEl);
            if (typeof hljs !== 'undefined' && addedEl) {
                addedEl.querySelectorAll('pre code:not(.hljs):not([data-highlighted])').forEach((el) => hljs.highlightElement(el));
            }
            this.syncLastRegenerateButton();
            if (typeof lucide !== 'undefined') lucide.createIcons();
            this.scrollToBottom();
        }
    },

    syncLastRegenerateButton() {
        const container = this.container || document.getElementById('messages-container');
        if (!container) return;
        container.querySelectorAll('.aru-regen-btn').forEach((btn) => btn.remove());
        const msgs = container.querySelectorAll(':scope > [data-msg-role]');
        if (!msgs || msgs.length === 0) return;
        const lastEl = msgs[msgs.length - 1];
        if (lastEl.getAttribute('data-msg-role') !== 'model') return;
        const actions = lastEl.querySelector('.msg-actions');
        if (!actions) return;
        const t = (aruGlobalState && aruGlobalState.translations) || {};
        const regenTitle = t.action_regenerate || 'Перегенерировать ответ';
        actions.insertAdjacentHTML('beforeend', `
            <button type="button" class="aru-regen-btn text-xs text-gray-400 hover:text-aru-500 flex items-center gap-1 transition-colors" data-regen-msg="1" title="${this.escapeHTML(regenTitle)}" aria-label="${this.escapeHTML(regenTitle)}">
                <i data-lucide="refresh-cw" class="w-3 h-3"></i>
            </button>`);
        if (typeof lucide !== 'undefined') lucide.createIcons();
    },

    setUserMessageReaction(dbMsgId, reaction = '', { isPrivateLast = false } = {}) {
        const container = this.container || document.getElementById('messages-container');
        if (!container) return;
        let row = null;
        if (dbMsgId !== null && dbMsgId !== undefined && dbMsgId !== '') {
            row = container.querySelector(`:scope > [data-msg-role="user"][data-msg-id="${dbMsgId}"]`);
        } else if (isPrivateLast) {
            const rows = container.querySelectorAll(':scope > [data-msg-role="user"]');
            if (rows.length > 0) row = rows[rows.length - 1];
        }
        if (!row) return;
        const bubble = row.querySelector('.aru-user-bubble');
        if (!bubble) return;
        bubble.querySelectorAll('.aru-msg-reaction').forEach(el => el.remove());

        const clean = String(reaction || '').trim();
        if (clean) {
            const badge = document.createElement('span');
            badge.className = 'aru-msg-reaction';
            badge.setAttribute('aria-label', 'Aru reaction');
            badge.textContent = clean;
            bubble.appendChild(badge);
            row.classList.remove('mb-6');
            row.classList.add('mb-7');
        } else {
            row.classList.remove('mb-7');
            row.classList.add('mb-6');
        }
    },

    /**
     * Markdown → HTML with TeX math shielded from the parser.
     * marked would otherwise eat `\(`, `\[` and treat `_`/`*` inside formulas as
     * emphasis, so math segments are swapped for placeholders and restored as
     * plain text for renderMath() to pick up.
     */
    parseMarkdownWithMath(text) {
        if (typeof text !== 'string') return text;
        if (typeof marked === 'undefined') return text;

        const MATH_RULES = [
            /\$\$[\s\S]+?\$\$/g,
            /\\\[[\s\S]+?\\\]/g,
            /\\\([\s\S]+?\\\)/g,
            // Inline $...$: non-space inner edges keep prose like "$5 and $10" as text
            /\$[^$\s](?:[^$\n]*[^$\s])?\$/g
        ];

        const vault = [];
        const nonce = Math.random().toString(36).slice(2, 8);
        const shieldMath = (part) => {
            for (const re of MATH_RULES) {
                re.lastIndex = 0;
                part = part.replace(re, (match) => {
                    vault.push(match);
                    return `@@ARUMATH${nonce}_${vault.length - 1}@@`;
                });
            }
            return part;
        };

        const shielded = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g)
            .map((part, i) => (i % 2 === 1) ? part : shieldMath(part))
            .join('');

        const restore = new RegExp(`@@ARUMATH${nonce}_(\\d+)@@`, 'g');
        const rendered = marked.parse(shielded).replace(restore, (placeholder, index) => {
            const raw = vault[Number(index)] || '';
            return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        });
        return this.sanitizeHTML(rendered);
    },

    // Strips executable markup from rendered markdown. Marked passes raw HTML
    // through, so any pasted text, RSS snippet or model reply could run script
    // with access to the user's keys and database.
    sanitizeHTML(html) {
        if (typeof DOMPurify === 'undefined') {
            console.warn('UI: DOMPurify is unavailable, rendered HTML was not sanitized');
            return html;
        }
        if (!this._sanitizerReady) {
            // Only app-generated interactive cards (artifact launcher and news discuss button)
            // may retain their exact inline onclick shape; every other inline event is stripped.
            DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
                if (data.attrName !== 'onclick') return;
                const value = String(data.attrValue || '').trim();
                if (
                    /^window\.app\.openArtifact\("(?:doc|app|game|analytics)",\s*"(?:[^"\\]|\\.)*"\)$/.test(value) ||
                    value === 'window.app.discussNewsFromEl(this)'
                ) {
                    data.forceKeepAttr = true;
                }
            });
            this._sanitizerReady = true;
        }
        return DOMPurify.sanitize(html);
    },

    /**
     * Renders LaTeX math ($...$, $$...$$, \( \), \[ \]) inside a message bubble with KaTeX.
     * Works on the live DOM only: stored message HTML keeps raw TeX, so existing
     * databases and the copy button are unaffected.
     */
    renderMath(root) {
        if (!root || typeof katex === 'undefined') return;

        const SKIP = { PRE: 1, CODE: 1, SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, BUTTON: 1 };
        const RULES = [
            { re: /\$\$([\s\S]+?)\$\$/g, display: true },
            { re: /\\\[([\s\S]+?)\\\]/g, display: true },
            { re: /\\\(([\s\S]+?)\\\)/g, display: false },
            // Inline $...$: inner edges must be non-space so prose like "$5 and $10" is not treated as math
            { re: /\$([^$\s](?:[^$\n]*[^$\s])?)\$/g, display: false }
        ];

        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                let el = node.parentElement;
                while (el && el !== root) {
                    if (SKIP[el.tagName] || el.classList.contains('katex')) return NodeFilter.FILTER_REJECT;
                    el = el.parentElement;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(walker.currentNode);

        for (const node of textNodes) {
            const text = node.nodeValue;
            if (text.indexOf('$') === -1 && text.indexOf('\\(') === -1 && text.indexOf('\\[') === -1) continue;

            const matches = [];
            for (const rule of RULES) {
                rule.re.lastIndex = 0;
                let m;
                while ((m = rule.re.exec(text)) !== null) {
                    matches.push({ start: m.index, end: m.index + m[0].length, tex: m[1], display: rule.display });
                    if (m[0] === '') rule.re.lastIndex++;
                }
            }
            if (!matches.length) continue;

            matches.sort((a, b) => a.start - b.start);
            const picked = [];
            let lastEnd = -1;
            for (const m of matches) {
                if (m.start >= lastEnd) {
                    picked.push(m);
                    lastEnd = m.end;
                }
            }

            const frag = document.createDocumentFragment();
            let pos = 0;
            for (const m of picked) {
                if (m.start > pos) frag.appendChild(document.createTextNode(text.slice(pos, m.start)));
                const span = document.createElement('span');
                try {
                    katex.render(m.tex, span, { displayMode: m.display, throwOnError: false });
                } catch (e) {
                    span.textContent = text.slice(m.start, m.end);
                }
                frag.appendChild(span);
                pos = m.end;
            }
            if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
            node.parentNode.replaceChild(frag, node);
        }
    },

    clearChat() {
        if (this.container) this.container.innerHTML = '';
        window.aruContentCache = {};
        window.aruCopyTextCache = {};
        window.aruFilesCache = {};
        window.aruSuggestionsCache = {};
    },

    renderAttachments(files) {
        const preview = document.getElementById('attachments-preview');
        if (!preview) return;

        if (!files || files.length === 0) {
            preview.innerHTML = '';
            preview.classList.add('hidden');
            return;
        }

        preview.classList.remove('hidden');
        preview.innerHTML = files.map((f, i) => `
            <div class="flex items-center gap-2 bg-gray-100 dark:bg-gray-700 px-3 py-1.5 rounded-full border border-gray-200 dark:border-gray-600 shadow-sm animate-fade-in group">
                <i data-lucide="file-text" class="w-3.5 h-3.5 text-aru-500"></i>
                <span class="text-[10px] font-bold text-gray-700 dark:text-gray-200 truncate max-w-[120px]">${this.escapeHTML(f.name)}</span>
                <button onclick="app.removeFile(${i})" class="text-gray-400 hover:text-red-500 transition-colors">
                    <i data-lucide="x" class="w-3.5 h-3.5"></i>
                </button>
            </div>
        `).join('');

        if (typeof lucide !== 'undefined') lucide.createIcons();
        window.ChatController?.syncComposerContextBar?.();
    },

    clearAttachments() {
        this.renderAttachments([]);
    },

    // --- Message attachments popover (file names of a sent message) ---

    showMsgFiles(msgId, wrapEl) {
        const pop = wrapEl && wrapEl.querySelector('.msg-files-popover');
        const badge = wrapEl && wrapEl.querySelector('.msg-files-badge');
        if (!pop) return;
        clearTimeout(wrapEl._filesHideTimer);
        if (pop.dataset.rendered !== msgId) {
            const names = (window.aruFilesCache && window.aruFilesCache[msgId]) || [];
            pop.innerHTML = `<div class="msg-files-list">${names.map(n => `
                <div class="msg-files-row">
                    <i data-lucide="file-text" class="w-3.5 h-3.5 shrink-0 text-aru-500"></i>
                    <span>${this.escapeHTML(n)}</span>
                </div>`).join('')}</div>`;
            pop.dataset.rendered = msgId;
            if (typeof lucide !== 'undefined') lucide.createIcons();
        }
        pop.classList.remove('hidden');
        if (badge) badge.classList.add('is-open');
    },

    hideMsgFiles(wrapEl) {
        const pop = wrapEl && wrapEl.querySelector('.msg-files-popover');
        const badge = wrapEl && wrapEl.querySelector('.msg-files-badge');
        if (!pop || pop.classList.contains('hidden') || pop.dataset.pinned === '1') return;
        clearTimeout(wrapEl._filesHideTimer);
        wrapEl._filesHideTimer = setTimeout(() => {
            pop.classList.add('hidden');
            if (badge) badge.classList.remove('is-open');
        }, 250);
    },

    _closePinnedMsgFiles() {
        const prevWrap = this._pinnedMsgFilesWrap;
        if (prevWrap) {
            const prevPop = prevWrap.querySelector('.msg-files-popover');
            const prevBadge = prevWrap.querySelector('.msg-files-badge');
            if (prevPop) {
                prevPop.classList.add('hidden');
                prevPop.dataset.pinned = '';
            }
            if (prevBadge) prevBadge.classList.remove('is-open');
            this._pinnedMsgFilesWrap = null;
        }
        if (this._msgFilesOutside) {
            document.removeEventListener('click', this._msgFilesOutside, true);
            this._msgFilesOutside = null;
        }
    },

    toggleMsgFiles(msgId, btnEl) {
        const wrapEl = btnEl && btnEl.closest('.msg-files-badge-wrap');
        const pop = wrapEl && wrapEl.querySelector('.msg-files-popover');
        const badge = wrapEl && wrapEl.querySelector('.msg-files-badge');
        if (!pop) return;
        if (!pop.classList.contains('hidden') && pop.dataset.pinned === '1') {
            this._closePinnedMsgFiles();
            return;
        }
        if (this._pinnedMsgFilesWrap && this._pinnedMsgFilesWrap !== wrapEl) {
            this._closePinnedMsgFiles();
        }
        this.showMsgFiles(msgId, wrapEl);
        pop.dataset.pinned = '1';
        if (badge) badge.classList.add('is-open');
        this._pinnedMsgFilesWrap = wrapEl;
        if (this._msgFilesOutside) document.removeEventListener('click', this._msgFilesOutside, true);
        this._msgFilesOutside = (e) => {
            if (wrapEl.contains(e.target)) return;
            this._closePinnedMsgFiles();
        };
        setTimeout(() => document.addEventListener('click', this._msgFilesOutside, true), 0);
    },

    updateModelProgress(progress, modelName = '') {
        let overlay = document.getElementById('model-loading-overlay');
        const t = aruGlobalState.translations || {};
        const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
        const isMulti = String(modelName || '').includes('multilingual-e5');
        const badgeLabel = isMulti ? 'E5-Multilingual (RU/KZ/EN)' : 'MiniLM-Lite';

        if (pct >= 100) {
            if (overlay) {
                overlay.classList.add('opacity-0');
                setTimeout(() => overlay?.remove(), 350);
            }
            return;
        }

        if (!overlay) {
            const html = `
            <div id="model-loading-overlay" role="status" aria-live="polite"
                class="fixed inset-0 z-[180] flex items-center justify-center bg-black/45 p-4 transition-opacity duration-300">
                <div class="w-full max-w-xs bg-white dark:bg-[#1c1c1e] rounded-2xl shadow-2xl p-6 text-center space-y-4 border border-gray-100 dark:border-[#2b2b2f]">
                    <div class="relative w-16 h-16 mx-auto">
                        <div class="absolute inset-0 rounded-full border-4 border-aru-100 dark:border-aru-900/50"></div>
                        <div class="absolute inset-0 rounded-full border-4 border-aru-500 border-t-transparent animate-spin"></div>
                        <div class="absolute inset-0 flex items-center justify-center text-xl">🦊</div>
                    </div>
                    <div class="space-y-1.5">
                        <h3 class="text-base font-bold text-gray-900 dark:text-white">${this.escapeHTML(t.model_loading_title || 'Загрузка мозга ИИ')}</h3>
                        <p class="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">${this.escapeHTML(t.model_loading_desc || 'Семантическое ядро обеспечивает долгосрочную память Ару. Это происходит только один раз.')}</p>
                        <div id="model-progress-sub" class="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-[#232326] text-gray-500 dark:text-gray-400">${this.escapeHTML(badgeLabel)}</div>
                    </div>
                    <div class="space-y-1.5">
                        <div class="h-1.5 w-full bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                            <div id="model-progress-bar" class="h-full bg-aru-500 transition-all duration-300" style="width: ${pct}%"></div>
                        </div>
                        <div id="model-progress-text" class="text-[11px] font-bold text-aru-500 tracking-wide">
                            ${this.escapeHTML((t.model_loading_progress || 'Загрузка модели: {p}%').replace('{p}', pct))}
                        </div>
                    </div>
                </div>
            </div>`;
            document.body.insertAdjacentHTML('beforeend', html);
            return;
        }

        const bar = document.getElementById('model-progress-bar');
        const text = document.getElementById('model-progress-text');
        const sub = document.getElementById('model-progress-sub');

        if (bar) bar.style.width = `${pct}%`;
        if (text) text.textContent = (t.model_loading_progress || 'Загрузка модели: {p}%').replace('{p}', pct);
        if (sub && modelName) sub.textContent = badgeLabel;
    }
};

// Sends a quick-reply label as the user's next message
window.aruContinueTruncated = () => {
    const t = (aruGlobalState && aruGlobalState.translations) || {};
    const prompt = t.msg_continue_prompt || 'Продолжи ответ ровно с того места, где остановилась, без повторов начала.';
    const input = document.getElementById('prompt-input');
    if (input) input.value = prompt;
    if (window.app && typeof window.app.sendMessage === 'function') window.app.sendMessage();
};

window.aruSendSuggestion = (msgId, idx) => {
    const suggestion = ((window.aruSuggestionsCache || {})[msgId] || [])[idx];
    if (!suggestion) return;
    const input = document.getElementById('prompt-input');
    if (input) input.value = suggestion;
    if (window.app && typeof window.app.sendMessage === 'function') window.app.sendMessage();
};

// Inline handlers for the message attachments popover (UI is module-scoped)
window.aruMsgFiles = {
    show: (msgId, el) => UI.showMsgFiles(msgId, el),
    hide: (el) => UI.hideMsgFiles(el),
    toggle: (msgId, el) => UI.toggleMsgFiles(msgId, el)
};
