/*
---ARU-LAB.SPACE---ALMATY---2026---
Large Language Model client facilitating API communications with Gemini, OpenRouter, and custom endpoints.
Supports URL normalization, header authentication, SSE streaming, token telemetry, and truncation detection.
---chat.aru-lab.space---PWA---
*/
import { Network } from './network.js';
import { TokenUtils, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS, MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS } from './tokenUtils.js';

// Long local generations are legitimate; the Stop button covers the rest.
const LLM_TIMEOUT_MS = 180000;

export class LLMClient {
    constructor() {
        this.llmType = 'gemini'; // 'gemini', 'openrouter', 'custom'
        this.apiKey = '';
        this.baseUrl = '';
        this.modelName = 'gemini-2.5-flash';
        this.fallbackModels = [];
        this.systemInstruction = '';
        this.maxOutputTokens = 8192;
        this.contextLimit = 32768;
        this.passNumCtx = false;
        this.temperature = 0.9;
        this.ageMode = 'adult'; // 'child', 'teen', 'adult' — set from updateSystemPrompt
        this.lastResult = null;
    }

    static _clampOutputTokens(n) {
        const val = parseInt(n, 10);
        if (!Number.isFinite(val) || val <= 0) return 8192;
        return Math.max(MIN_OUTPUT_TOKENS, Math.min(MAX_OUTPUT_TOKENS, val));
    }

    static normalizeOpenAIUrl(rawUrl, llmType = 'custom') {
        let raw = String(rawUrl || '').trim();
        if (!raw) {
            return llmType === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions' : '';
        }
        if (!/^https?:\/\//i.test(raw)) {
            const isLocal = /^(localhost(\.|:|$)|127\.|0\.0\.0\.0|::1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|[^.\/:]+)/i.test(raw);
            raw = (isLocal ? 'http://' : 'https://') + raw;
        }
        try {
            const u = new URL(raw);
            const path = u.pathname.replace(/\/+$/, '');
            if (path.endsWith('/chat/completions')) {
                u.pathname = path;
            } else if (path.endsWith('/v1') || path.endsWith('/api/v1')) {
                u.pathname = `${path}/chat/completions`;
            } else if (!path) {
                u.pathname = '/v1/chat/completions';
            }
            return u.toString();
        } catch (_) {
            const clean = raw.replace(/\/+$/, '');
            if (clean.endsWith('/chat/completions')) return clean;
            if (clean.endsWith('/v1') || clean.endsWith('/api/v1')) return `${clean}/chat/completions`;
            return `${clean}/v1/chat/completions`;
        }
    }

    static resolveModelsEndpoint(rawUrl, llmType = 'custom') {
        if (llmType === 'gemini') {
            return 'https://generativelanguage.googleapis.com/v1beta/models';
        }
        if (llmType === 'openrouter') {
            return 'https://openrouter.ai/api/v1/models';
        }
        const chatUrl = LLMClient.normalizeOpenAIUrl(rawUrl, llmType);
        if (!chatUrl) return '';
        return chatUrl.replace(/\/chat\/completions$/i, '/models');
    }

    static parseModelList(primary = '', fallbacks = []) {
        const items = [];
        const addRaw = (raw) => {
            if (!raw) return;
            if (Array.isArray(raw)) {
                raw.forEach(addRaw);
                return;
            }
            const str = String(raw).trim();
            if (!str) return;
            if (str.startsWith('[')) {
                try {
                    const parsed = JSON.parse(str);
                    if (Array.isArray(parsed)) {
                        parsed.forEach(addRaw);
                        return;
                    }
                } catch (_) {}
            }
            str.split(/[\r\n,]+/).forEach((part) => {
                const clean = part.trim();
                if (clean) items.push(clean);
            });
        };
        addRaw(primary);
        addRaw(fallbacks);
        const seen = new Set();
        const result = [];
        for (const name of items) {
            if (seen.has(name)) continue;
            seen.add(name);
            result.push(name);
        }
        return result;
    }

    static serializeFallbackModels(list) {
        return LLMClient.parseModelList('', list).slice(0, 8).join('\n');
    }

    static isTextChatModel(rawModel, provider = 'custom') {
        const obj = (rawModel && typeof rawModel === 'object') ? rawModel : null;
        const rawId = obj ? (obj.id || obj.name || obj.model || '') : String(rawModel || '');
        const id = String(rawId).trim().replace(/^models\//i, '');
        if (!id) return false;
        const label = obj ? String(obj.displayName || obj.label || obj.name || '').trim() : '';
        const description = obj ? String(obj.description || '').trim() : '';
        const idLower = id.toLowerCase();

        if (provider === 'gemini') {
            if (!/^(?:gemini|gemma)(?:$|[-_./\d])/i.test(idLower)) {
                return false;
            }
        }

        if (obj) {
            if (provider === 'gemini') {
                if (Array.isArray(obj.supportedGenerationMethods) && !obj.supportedGenerationMethods.includes('generateContent')) {
                    return false;
                }
            } else if (provider === 'openrouter') {
                const arch = obj.architecture || {};
                if (Array.isArray(arch.output_modalities) && arch.output_modalities.length > 0) {
                    const outMods = arch.output_modalities.map(m => String(m || '').toLowerCase());
                    if (!outMods.includes('text')) return false;
                    if (outMods.some(m => m === 'image' || m === 'audio' || m === 'video')) return false;
                }
                if (Array.isArray(arch.input_modalities) && arch.input_modalities.length > 0) {
                    const inMods = arch.input_modalities.map(m => String(m || '').toLowerCase());
                    if (!inMods.includes('text')) return false;
                }
                if (typeof arch.modality === 'string' && arch.modality.includes('->')) {
                    const rhs = arch.modality.toLowerCase().split('->')[1] || '';
                    if (!rhs.includes('text') || /(image|audio|video|embedding)/.test(rhs)) return false;
                }
            } else if (provider === 'custom') {
                if (typeof obj.type === 'string' && /^(embed|embedding|rerank|audio|tts|stt|image|video|moderation)/i.test(obj.type)) {
                    return false;
                }
                const details = obj.details || {};
                if (details && typeof details === 'object') {
                    const fam = String(details.family || '').toLowerCase();
                    const fams = Array.isArray(details.families) ? details.families.map(f => String(f || '').toLowerCase()) : [];
                    if (/^(bert|nomic-bert|clip|whisper)$/.test(fam)) {
                        if (fams.length === 0 || fams.every(f => /(bert|clip|embed|whisper)/.test(f))) {
                            return false;
                        }
                    }
                }
            }
        }

        const nonLlmIdPatterns = [
            /(?:^|[/:_.-])(text-)?embed(ding|dings)?(?:$|[/:_.-])|(?:^|[/:_.-])(rerank(er)?|bge|mxbai|e5|all-minilm|snowflake-arctic-embed|nomic-embed|gecko)(?:$|[/:_.-])/i,
            /(?:^|[/:_.-])(imagen|dall-e|dalle|gpt-image|flux|stable-diffusion|sdxl|sd3|midjourney|ideogram|recraft|kandinsky|nano-banana|image-gen|image-preview|image-generation|genie|sam|yolo|clip|ocr|donut|trocr|pix2struct|llava|moondream|florence|paligemma)(?:$|[/:_.-])|-image(?:$|[/:_.-])|\/image(?:$|[/:_.-])|pro-vision/i,
            /(?:^|[/:_.-])(veo|sora|kling|luma|runway|pika|hunyuan-video|ltx-video|mochi|wan2|video-gen|text-to-video|3d-gen|omni|video|world|cinema)(?:$|[/:_.-])/i,
            /(?:^|[/:_.-])(whisper|tts|stt|asr|speech|voice|audio|native-audio|audio-preview|transcribe|transcription|diarize|lyria|music|musicgen|audiogen|suno|udio|kokoro|bark|piper|orpheus|parler|elevenlabs|realtime|duplex|live|translate)(?:$|[/:_.-])/i,
            /(?:^|[/:_.-])(antigravity|agents?|mcp|deep-research|computer-use|robotics|aqa|attribution|moderation|omni-moderation|llama-guard\d*|shieldgemma\d*|guard\d*|safety|codex-edit|bison|davinci-002|babbage-002|bodybuilder|auto-router)(?:$|[/:_.-])/i
        ];
        if (nonLlmIdPatterns.some(rx => rx.test(idLower))) return false;

        const metaText = `${label} ${description}`.trim();
        if (metaText) {
            const nonLlmMetaRx = /\b(imagen|veo|lyria|antigravity|tts|text-to-speech|speech-to-text|image generation|video generation|video editing|music generation|audio generation|world generation|world simulation|live audio|live translation|real-?time (?:audio|voice|video)|embeddings? model|vector embeddings?|rerank|whisper|deep research|computer use|robotics|mcp[- ]only|agent[- ]only)\b/i;
            if (nonLlmMetaRx.test(metaText)) return false;
        }

        return true;
    }

    setLLMConfig(config) {
        this.llmType = config.llmType || 'gemini';
        this.apiKey = config.apiKey || '';
        this.baseUrl = config.baseUrl || '';
        const defaultPrimary = this.llmType === 'gemini' ? 'gemini-2.5-flash' : '';
        const queue = LLMClient.parseModelList(config.modelName || defaultPrimary, config.fallbackModels);
        this.modelName = queue[0] || defaultPrimary;
        this.fallbackModels = queue.slice(1);
        this.maxOutputTokens = LLMClient._clampOutputTokens(config.maxOutputTokens);
        const ctxVal = parseInt(config.tokenLimit ?? config.contextLimit, 10);
        this.contextLimit = Number.isFinite(ctxVal) && ctxVal > 0
            ? Math.max(MIN_CONTEXT_TOKENS, Math.min(MAX_CONTEXT_TOKENS, ctxVal))
            : (this.llmType === 'custom' ? 8192 : 32768);
        this.passNumCtx = config.passNumCtx === true || config.passNumCtx === 'true';
        const parsedTemp = parseFloat(config.aiTemp);
        this.temperature = Number.isFinite(parsedTemp) ? parsedTemp : 0.9;
    }

    setTemperature(t) {
        const parsedTemp = parseFloat(t);
        this.temperature = Number.isFinite(parsedTemp) ? parsedTemp : 0.9;
    }
    setMaxTokens(n) { this.maxOutputTokens = LLMClient._clampOutputTokens(n); }
    setApiKey(key) { this.apiKey = key; }
    setBaseUrl(url) { this.baseUrl = url; }
    setModelName(name) { this.modelName = name; }
    setFallbackModels(fallbacks) {
        const primary = this.modelName || '';
        const queue = LLMClient.parseModelList(primary, fallbacks);
        this.fallbackModels = primary ? queue.slice(1) : queue;
    }
    getModelQueue(overrideModel = null) {
        if (overrideModel) return LLMClient.parseModelList(overrideModel, []);
        const defaultPrimary = this.llmType === 'gemini' ? 'gemini-2.5-flash' : '';
        return LLMClient.parseModelList(this.modelName || defaultPrimary, this.fallbackModels);
    }
    setSystemInstruction(text) { this.systemInstruction = text; }
    setAgeMode(m) { this.ageMode = m || 'adult'; }

    // Child/teen profiles get a hard temperature ceiling: high temperature degrades
    // instruction-following on weak local models, which is exactly where mode rules fail.
    effectiveTemperature(ageMode = this.ageMode, overrideTemp = undefined) {
        const parsedOverride = overrideTemp !== undefined ? parseFloat(overrideTemp) : NaN;
        const base = Number.isFinite(parsedOverride) ? parsedOverride : this.temperature;
        if (ageMode === 'child' || ageMode === 'teen') {
            return Math.min(base, 0.5);
        }
        return base;
    }

    _estimatePromptTokens(sysInstr, history, currentMessage) {
        let total = TokenUtils.estimateTokens(sysInstr) + TokenUtils.estimateTokens(currentMessage);
        for (const msg of history || []) {
            total += TokenUtils.estimateTokens(msg.content) + 4;
        }
        return total;
    }

    _recordResult({ provider, model, fallbackFrom = '', estimatedPromptTokens, usage, finishReason, onMeta }) {
        const promptTokens = Number(usage?.promptTokenCount ?? usage?.prompt_tokens ?? 0) || 0;
        const completionTokens = Number(usage?.candidatesTokenCount ?? usage?.completion_tokens ?? 0) || 0;
        const totalTokens = Number(usage?.totalTokenCount ?? usage?.total_tokens ?? (promptTokens + completionTokens)) || 0;
        const reason = String(finishReason || '');
        const truncated = reason === 'MAX_TOKENS' || reason === 'length';

        this.lastResult = {
            provider,
            model,
            fallbackFrom: fallbackFrom || '',
            finishReason: reason,
            truncated,
            usage: { promptTokens, completionTokens, totalTokens }
        };

        TokenUtils.recordApiUsage({
            provider,
            model,
            fallbackFrom: fallbackFrom || '',
            estimatedPromptTokens,
            promptTokens,
            completionTokens,
            totalTokens,
            finishReason: reason
        });
        if (typeof onMeta === 'function') {
            try { onMeta(this.lastResult); } catch (_) {}
        }
    }

    async _readSSEStream(response, onEvent, { idleTimeoutMs = 60000, signal = null } = {}) {
        if (!response.body || typeof response.body.getReader !== 'function') {
            throw new Error('Streaming body unavailable');
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        const readChunkWithIdleTimeout = async () => {
            if (!idleTimeoutMs || idleTimeoutMs <= 0) return reader.read();
            let timer = null;
            const timeoutPromise = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    try { reader.cancel('Stream idle timeout'); } catch (_) {}
                    const err = new Error('Stream timed out while waiting for next chunk.');
                    err.isNetworkError = true;
                    reject(err);
                }, idleTimeoutMs);
            });
            try {
                return await Promise.race([reader.read(), timeoutPromise]);
            } finally {
                if (timer) clearTimeout(timer);
            }
        };

        try {
            while (true) {
                if (signal && signal.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                }
                const { value, done } = await readChunkWithIdleTimeout();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() || '';
                for (const rawLine of lines) {
                    const line = rawLine.trim();
                    if (!line || line.startsWith(':')) continue;
                    if (line.startsWith('data:')) {
                        const dataStr = line.slice(5).trim();
                        if (!dataStr) continue;
                        onEvent(dataStr);
                    }
                }
            }
            if (buffer.trim().startsWith('data:')) {
                const tail = buffer.trim().slice(5).trim();
                if (tail) onEvent(tail);
            }
        } finally {
            try { reader.releaseLock?.(); } catch (_) {}
        }
    }

    _shouldFallbackError(err, signal = null) {
        if (signal && signal.aborted) return false;
        if (!err) return true;
        if (err.name === 'AbortError') return false;
        if (err.code === 'MISSING_API_KEY') return false;
        if (err.isAuthError === true || err.httpStatus === 401) return false;
        return true;
    }

    async sendMessage(history, currentMessage, options = {}) {
        this.lastResult = null;
        const callProvider = (opts) => (
            this.llmType === 'gemini'
                ? this.sendGemini(history, currentMessage, opts)
                : this.sendOpenAI(history, currentMessage, opts)
        );
        const models = this.getModelQueue(options.model);
        if (models.length <= 1) {
            return callProvider(models.length === 1 ? { ...options, modelOverride: models[0] } : options);
        }

        let prevEmitted = false;
        for (let i = 0; i < models.length; i++) {
            const candidate = models[i];
            if (i > 0 && prevEmitted && typeof options.onStream === 'function') {
                try { options.onStream('', ''); } catch (_) {}
            }
            let emittedOnAttempt = false;
            const wrappedOnStream = typeof options.onStream === 'function'
                ? (accumulated, delta) => {
                    if (accumulated || delta) emittedOnAttempt = true;
                    options.onStream(accumulated, delta);
                }
                : undefined;

            try {
                const attemptOpts = {
                    ...options,
                    modelOverride: candidate,
                    fallbackFrom: i > 0 ? models[0] : ''
                };
                if (wrappedOnStream) attemptOpts.onStream = wrappedOnStream;
                const result = await callProvider(attemptOpts);
                return result;
            } catch (err) {
                prevEmitted = emittedOnAttempt;
                if (i < models.length - 1 && this._shouldFallbackError(err, options.signal)) {
                    const nextModel = models[i + 1];
                    console.warn(`LLM fallback (${this.llmType}): "${candidate}" failed (${err.message}); trying "${nextModel}" (${i + 2}/${models.length})`);
                    if (typeof options.onFallback === 'function') {
                        try {
                            options.onFallback({
                                provider: this.llmType,
                                failedModel: candidate,
                                nextModel,
                                error: err,
                                attempt: i + 1,
                                total: models.length
                            });
                        } catch (_) {}
                    }
                    continue;
                }
                if (i > 0 && err instanceof Error && err.name !== 'AbortError') {
                    err.triedModels = models.slice(0, i + 1);
                }
                throw err;
            }
        }
    }

    async sendGemini(history, currentMessage, options = {}) {
        if (!this.apiKey) {
            const err = new Error('Gemini API Key missing');
            err.code = 'MISSING_API_KEY';
            throw err;
        }

        const sysInstr = options.systemInstruction !== undefined ? options.systemInstruction : this.systemInstruction;
        const ageMode = options.ageMode || this.ageMode;
        const model = options.modelOverride || this.modelName || 'gemini-2.5-flash';
        const wantStream = typeof options.onStream === 'function';
        const safeModel = encodeURIComponent(model);
        const url = wantStream
            ? `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:streamGenerateContent?alt=sse`
            : `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;

        const contents = [];
        const pushGeminiTurn = (role, text) => {
            const contentText = String(text ?? '');
            const prev = contents[contents.length - 1];
            if (prev && prev.role === role) {
                prev.parts[0].text += '\n\n' + contentText;
            } else {
                contents.push({ role, parts: [{ text: contentText }] });
            }
        };
        history.forEach(msg => pushGeminiTurn(msg.role === 'user' ? 'user' : 'model', msg.content));
        pushGeminiTurn('user', currentMessage);

        const estimatedPromptTokens = this._estimatePromptTokens(sysInstr, history, currentMessage);
        console.log(`Gemini Request: ${contents.length} blocks in payload (~${estimatedPromptTokens} est. tokens, stream=${wantStream})`);

        const payload = {
            contents,
            generationConfig: {
                temperature: this.effectiveTemperature(ageMode, options.temperature),
                maxOutputTokens: options.maxOutputTokens !== undefined
                    ? LLMClient._clampOutputTokens(options.maxOutputTokens)
                    : this.maxOutputTokens,
            }
        };

        if (sysInstr) {
            payload.systemInstruction = { parts: [{ text: sysInstr }] };
        }

        // Native Google safety filters as a backstop for child/teen profiles (no cost, server-side)
        if (ageMode === 'child' || ageMode === 'teen') {
            const threshold = ageMode === 'child' ? 'BLOCK_LOW_AND_ABOVE' : 'BLOCK_MEDIUM_AND_ABOVE';
            payload.safetySettings = [
                { category: 'HARM_CATEGORY_HARASSMENT', threshold },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold },
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold }
            ];
        }

        const res = await Network.fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': this.apiKey
            },
            body: JSON.stringify(payload),
            signal: options.signal,
            timeoutMs: LLM_TIMEOUT_MS
        }, 'cors_safe');

        if (!res.ok) {
            let errMsg = `HTTP ${res.status}`;
            try {
                const err = await res.json();
                errMsg = err.error?.message || err.message || errMsg;
            } catch (_) {}
            const httpErr = new Error(errMsg || 'Gemini error');
            httpErr.httpStatus = res.status;
            if (res.status === 401 || (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(errMsg))) {
                httpErr.isAuthError = true;
            }
            throw httpErr;
        }

        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (wantStream && ctype.includes('text/event-stream') && res.body) {
            let fullText = '';
            let usage = null;
            let finishReason = '';
            let safetyBlocked = false;

            await this._readSSEStream(res, (dataStr) => {
                if (dataStr === '[DONE]') return;
                let chunk;
                try { chunk = JSON.parse(dataStr); } catch (_) { return; }
                if (chunk.error) throw new Error(chunk.error.message || 'Gemini stream error');
                if (chunk.usageMetadata) usage = chunk.usageMetadata;

                const candidate = chunk.candidates && chunk.candidates[0];
                if (candidate?.finishReason) finishReason = candidate.finishReason;
                if (ageMode === 'child' && ((chunk.promptFeedback && chunk.promptFeedback.blockReason) || candidate?.finishReason === 'SAFETY')) {
                    safetyBlocked = true;
                }
                const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
                    ? candidate.content.parts
                    : [];
                const delta = parts
                    .filter(p => p && !p.thought && typeof p.text === 'string')
                    .map(p => p.text)
                    .join('');
                if (delta) {
                    fullText += delta;
                    options.onStream(fullText, delta);
                }
            }, { signal: options.signal });

            this._recordResult({
                provider: 'gemini',
                model,
                fallbackFrom: options.fallbackFrom || '',
                estimatedPromptTokens,
                usage,
                finishReason,
                onMeta: options.onMeta
            });

            if (safetyBlocked) return null;
            if (!fullText) {
                throw new Error('Invalid response from LLM (empty stream)');
            }
            return fullText;
        }

        const data = await res.json();
        const candidate = data.candidates && data.candidates[0];
        const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
            ? candidate.content.parts
            : [];
        const text = parts
            .filter(p => p && !p.thought && typeof p.text === 'string')
            .map(p => p.text)
            .join('');

        this._recordResult({
            provider: 'gemini',
            model,
            fallbackFrom: options.fallbackFrom || '',
            estimatedPromptTokens,
            usage: data.usageMetadata,
            finishReason: candidate?.finishReason,
            onMeta: options.onMeta
        });

        if (!text) {
            if (ageMode === 'child' && ((data.promptFeedback && data.promptFeedback.blockReason) || candidate?.finishReason === 'SAFETY')) {
                console.warn('Gemini safety block:', data.promptFeedback?.blockReason || candidate?.finishReason);
                return null;
            }
            console.error('Gemini Response Error:', data);
            throw new Error('Invalid response from LLM (missing candidates)');
        }

        return text;
    }

    async sendOpenAI(history, currentMessage, options = {}) {
        if (this.llmType === 'openrouter' && !this.apiKey) {
            const err = new Error('OpenRouter API Key missing');
            err.code = 'MISSING_API_KEY';
            throw err;
        }
        const url = LLMClient.normalizeOpenAIUrl(this.baseUrl, this.llmType);
        if (!url) {
            const err = new Error('LLM Base URL missing');
            err.code = 'MISSING_API_KEY';
            throw err;
        }
        const model = options.modelOverride || this.modelName;
        if (!model) throw new Error('LLM Model Name missing (check settings)');

        const sysInstr = options.systemInstruction !== undefined ? options.systemInstruction : this.systemInstruction;
        const ageMode = options.ageMode || this.ageMode;
        const wantStream = typeof options.onStream === 'function';

        const messages = [];
        if (sysInstr) {
            messages.push({ role: 'system', content: sysInstr });
        }
        const pushOpenAITurn = (role, content) => {
            const contentText = String(content ?? '');
            const prev = messages[messages.length - 1];
            if (prev && prev.role === role) {
                prev.content += '\n\n' + contentText;
            } else {
                messages.push({ role, content: contentText });
            }
        };
        history.forEach(msg => {
            const role = msg.role === 'model' ? 'assistant' : msg.role;
            pushOpenAITurn(role, msg.content);
        });
        pushOpenAITurn('user', currentMessage);

        const estimatedPromptTokens = this._estimatePromptTokens(sysInstr, history, currentMessage);
        console.log(`OpenAI/OR Request: ${messages.length} messages in payload (~${estimatedPromptTokens} est. tokens, stream=${wantStream})`);

        const payload = {
            model,
            messages: messages,
            temperature: this.effectiveTemperature(ageMode, options.temperature),
            max_tokens: options.maxOutputTokens !== undefined
                ? LLMClient._clampOutputTokens(options.maxOutputTokens)
                : this.maxOutputTokens
        };
        if (wantStream) {
            payload.stream = true;
            if (this.llmType === 'openrouter') {
                payload.stream_options = { include_usage: true };
            }
        }
        if (this.llmType === 'custom' && this.passNumCtx && this.contextLimit) {
            payload.options = { num_ctx: this.contextLimit };
        }

        const headers = { 'Content-Type': 'application/json' };
        if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;

        if (this.llmType === 'openrouter') {
            headers['HTTP-Referer'] = window.location.origin;
            headers['X-Title'] = 'Aru Ai';
        }

        const netContext = this.llmType === 'openrouter' ? 'cors_safe' : 'llm_api';
        const res = await Network.fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(payload),
            signal: options.signal,
            timeoutMs: LLM_TIMEOUT_MS
        }, netContext);

        if (!res.ok) {
            let errorMsg = `HTTP ${res.status}`;
            try {
                const err = await res.json();
                errorMsg = err.error?.message || err.message || JSON.stringify(err);
            } catch (e) {}
            const httpErr = new Error(errorMsg);
            httpErr.httpStatus = res.status;
            if (res.status === 401) httpErr.isAuthError = true;
            throw httpErr;
        }

        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (wantStream && ctype.includes('text/event-stream') && res.body) {
            let fullText = '';
            let seenReasoning = false;
            let usage = null;
            let finishReason = '';

            await this._readSSEStream(res, (dataStr) => {
                if (dataStr === '[DONE]') return;
                let chunk;
                try { chunk = JSON.parse(dataStr); } catch (_) { return; }
                if (chunk.error) throw new Error(chunk.error.message || JSON.stringify(chunk.error));
                if (chunk.usage) usage = chunk.usage;

                const choice = chunk.choices && chunk.choices[0];
                if (choice?.finish_reason) finishReason = choice.finish_reason;
                const deltaObj = choice?.delta || choice?.message || {};
                if (deltaObj.reasoning_content || deltaObj.reasoning) seenReasoning = true;

                const piece = typeof deltaObj.content === 'string' ? deltaObj.content : '';
                if (piece) {
                    fullText += piece;
                    options.onStream(fullText, piece);
                }
            }, { signal: options.signal });

            this._recordResult({
                provider: this.llmType,
                model,
                fallbackFrom: options.fallbackFrom || '',
                estimatedPromptTokens,
                usage,
                finishReason,
                onMeta: options.onMeta
            });

            if (!fullText) {
                if (seenReasoning && finishReason === 'length') {
                    const t = (typeof window !== 'undefined' && window.aruState?.translations) || {};
                    throw new Error(t.err_reasoning_exhausted || 'Модель потратила весь лимит ответа на внутренние рассуждения. Увеличьте макс. длину ответа в Настройках.');
                }
                throw new Error('Invalid response from LLM (empty stream)');
            }
            return fullText;
        }

        const data = await res.json();

        if (data.error) {
            throw new Error(data.error.message || JSON.stringify(data.error));
        }

        const choice = data.choices && data.choices[0];
        if (!choice || !choice.message) {
            console.error("LLM Provider Response Error:", data);
            throw new Error("Invalid response from LLM (missing choices)");
        }

        const content = choice.message.content;
        const finishReason = choice.finish_reason || '';
        const hasReasoning = !!(choice.message.reasoning_content || choice.message.reasoning);

        this._recordResult({
            provider: this.llmType,
            model,
            fallbackFrom: options.fallbackFrom || '',
            estimatedPromptTokens,
            usage: data.usage,
            finishReason,
            onMeta: options.onMeta
        });

        if (!content) {
            if (hasReasoning && finishReason === 'length') {
                const t = (typeof window !== 'undefined' && window.aruState?.translations) || {};
                throw new Error(t.err_reasoning_exhausted || 'Модель потратила весь лимит ответа на внутренние рассуждения. Увеличьте макс. длину ответа в Настройках.');
            }
            throw new Error('Empty response from LLM');
        }

        return content;
    }
}
