/*
---ARU-LAB.SPACE---ALMATY---2026---
Shared token estimation, million-token window budgeting, model catalog, and live API telemetry.
---chat.aru-lab.space---PWA---
*/

export const MIN_CONTEXT_TOKENS = 2048;
export const MAX_CONTEXT_TOKENS = 10_000_000;
export const MIN_OUTPUT_TOKENS = 256;
export const MAX_OUTPUT_TOKENS = 262_144;

export const PROVIDER_DEFAULTS = {
    gemini: { tokenLimit: 32768, maxOutput: 8192, sharedWindow: false },
    openrouter: { tokenLimit: 32768, maxOutput: 8192, sharedWindow: true },
    custom: { tokenLimit: 8192, maxOutput: 2048, sharedWindow: true }
};

export const CONTEXT_PRESETS = {
    local: { id: 'local', context: 8192, output: 2048 },
    balanced: { id: 'balanced', context: 32768, output: 8192 },
    deep: { id: 'deep', context: 131072, output: 16384 },
    mega: { id: 'mega', context: 1048576, output: 65536 }
};

export const KNOWN_MODELS = {
    gemini: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', inputLimit: 1048576, outputLimit: 65536 },
        { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', inputLimit: 1048576, outputLimit: 65536 },
        { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', inputLimit: 1048576, outputLimit: 65536 },
        { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', inputLimit: 1048576, outputLimit: 8192 },
        { id: 'gemini-1.5-pro', label: 'Gemini 1.5 Pro', inputLimit: 2097152, outputLimit: 8192 }
    ],
    openrouter: [
        { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (OR)', inputLimit: 1048576, outputLimit: 65536 },
        { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (OR)', inputLimit: 1048576, outputLimit: 65536 },
        { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (OR)', inputLimit: 200000, outputLimit: 16384 },
        { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini (OR)', inputLimit: 1047576, outputLimit: 32768 },
        { id: 'deepseek/deepseek-chat-v3-0324:free', label: 'DeepSeek V3 Free (OR)', inputLimit: 131072, outputLimit: 8192 },
        { id: 'qwen/qwen-2.5-72b-instruct', label: 'Qwen 2.5 72B (OR)', inputLimit: 32768, outputLimit: 8192 }
    ],
    custom: [
        { id: 'qwen2.5:7b', label: 'Qwen 2.5 7B (Ollama)', inputLimit: 32768, outputLimit: 4096 },
        { id: 'llama3.2:3b', label: 'Llama 3.2 3B (Ollama)', inputLimit: 8192, outputLimit: 2048 },
        { id: 'gemma3:12b', label: 'Gemma 3 12B (Ollama)', inputLimit: 32768, outputLimit: 4096 },
        { id: 'deepseek-r1:8b', label: 'DeepSeek R1 8B (Ollama)', inputLimit: 16384, outputLimit: 4096 },
        { id: 'mistral:7b', label: 'Mistral 7B (Ollama)', inputLimit: 8192, outputLimit: 2048 }
    ]
};

const SAMPLE_THRESHOLD = 65536;
const SAMPLE_WINDOWS = 8;
const SAMPLE_WINDOW_LEN = 8192;

function isCodePunct(code) {
    return (
        code === 10 || code === 9 || // \n, \t
        code === 123 || code === 125 || // { }
        code === 91 || code === 93 || // [ ]
        code === 40 || code === 41 || // ( )
        code === 60 || code === 62 || // < >
        code === 61 || code === 58 || code === 59 || // = : ;
        code === 34 || code === 39 || // " '
        code === 47 || code === 92 || // / \
        code === 124 || code === 38 // | &
    );
}

function scanRange(str, start, end) {
    let tokens = 0;
    for (let i = start; i < end; i++) {
        const c = str.charCodeAt(i);
        if (c >= 0x0490 && c <= 0x052F) {
            // Kazakh / extended Cyrillic (~1.54 chars/tok)
            tokens += 0.65;
        } else if (c >= 0x0400 && c <= 0x048F) {
            // Standard Cyrillic (~2.04 chars/tok)
            tokens += 0.49;
        } else if (
            (c >= 0x0590 && c <= 0x06FF) ||
            (c >= 0x3000 && c <= 0x9FFF) ||
            (c >= 0xAC00 && c <= 0xD7AF) ||
            (c >= 0xD800 && c <= 0xDBFF)
        ) {
            // CJK / Hangul / Arabic / Hebrew / Surrogate emoji lead (~1.1 chars/tok)
            tokens += 0.90;
        } else if (isCodePunct(c)) {
            tokens += 0.38;
        } else {
            tokens += 0.26;
        }
    }
    return tokens;
}

function getTelemetryStore() {
    if (typeof window !== 'undefined' && window.aruState && window.aruState.tokenTelemetry) {
        return window.aruState.tokenTelemetry;
    }
    return null;
}

function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

export const TokenUtils = {
    MIN_CONTEXT_TOKENS,
    MAX_CONTEXT_TOKENS,
    MIN_OUTPUT_TOKENS,
    MAX_OUTPUT_TOKENS,
    PROVIDER_DEFAULTS,
    CONTEXT_PRESETS,
    KNOWN_MODELS,

    getCalibrationFactor(modelKey = '') {
        const key = String(modelKey || '').trim().toLowerCase();
        if (!key) return 1.0;
        const store = getTelemetryStore();
        const raw = store && store.calibrationByModel ? Number(store.calibrationByModel[key]) : 1.0;
        return Number.isFinite(raw) ? clamp(raw, 0.75, 1.45) : 1.0;
    },

    estimateTokens(text, modelKey = '') {
        if (text === null || text === undefined || text === '') return 0;
        const str = typeof text === 'string' ? text : String(text);
        const len = str.length;
        if (len === 0) return 0;

        let rawTokens = 0;
        if (len <= SAMPLE_THRESHOLD) {
            rawTokens = scanRange(str, 0, len);
        } else {
            // Fast O(1) stratified sampling across multi-megabyte documents (1M-10M contexts)
            const span = len - SAMPLE_WINDOW_LEN;
            let sampledTokens = 0;
            let sampledChars = 0;
            for (let w = 0; w < SAMPLE_WINDOWS; w++) {
                const start = Math.floor((span * w) / (SAMPLE_WINDOWS - 1));
                const end = Math.min(len, start + SAMPLE_WINDOW_LEN);
                sampledTokens += scanRange(str, start, end);
                sampledChars += (end - start);
            }
            const density = sampledChars > 0 ? (sampledTokens / sampledChars) : 0.3;
            rawTokens = len * density;
        }

        const factor = this.getCalibrationFactor(modelKey);
        return Math.max(1, Math.ceil(rawTokens * factor));
    },

    truncateToTokenBudget(raw, maxTokens, modelKey = '') {
        if (!raw || maxTokens <= 0) return '';
        const str = typeof raw === 'string' ? raw : String(raw);
        if (!str) return '';

        const totalEst = this.estimateTokens(str, modelKey);
        if (totalEst <= maxTokens) return str;

        const targetTokens = Math.max(1, Math.floor(maxTokens) - 2);
        const avgCharsPerTok = str.length / Math.max(1, totalEst);
        let end = clamp(Math.floor(targetTokens * avgCharsPerTok * 0.98), 1, str.length);

        for (let step = 0; step < 3; step++) {
            const est = this.estimateTokens(str.slice(0, end), modelKey);
            if (est <= targetTokens && est >= targetTokens * 0.88) break;
            if (est <= 0) break;
            const nextEnd = Math.floor(end * (targetTokens / est) * 0.98);
            if (nextEnd === end) break;
            end = clamp(nextEnd, 1, str.length);
        }

        while (end > 8 && this.estimateTokens(str.slice(0, end), modelKey) > maxTokens) {
            end = Math.max(1, Math.floor(end * 0.92));
        }

        if (end > 200) {
            const searchStart = Math.max(0, end - 80);
            const windowSlice = str.slice(searchStart, end);
            const nl = windowSlice.lastIndexOf('\n');
            const sp = windowSlice.lastIndexOf(' ');
            const cutOffset = nl > 10 ? nl : sp;
            if (cutOffset > 0) end = searchStart + cutOffset;
        }

        const sliced = str.slice(0, end).trimEnd();
        return sliced ? `${sliced} …` : '';
    },

    resolveEffectiveLimits(userSettings = {}) {
        const s = userSettings || {};
        const llmType = s.llm_type || 'gemini';
        const def = PROVIDER_DEFAULTS[llmType] || PROVIDER_DEFAULTS.gemini;

        const parsedCtx = parseInt(s.token_limit, 10);
        const parsedOut = parseInt(s.max_output_tokens, 10);

        const tokenLimit = Number.isFinite(parsedCtx) && parsedCtx > 0
            ? clamp(parsedCtx, MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS)
            : def.tokenLimit;

        const maxOutputTokens = Number.isFinite(parsedOut) && parsedOut > 0
            ? clamp(parsedOut, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS)
            : def.maxOutput;

        return {
            llmType,
            tokenLimit,
            maxOutputTokens,
            sharedWindow: llmType !== 'gemini'
        };
    },

    computeContextBudget({
        llmType = 'gemini',
        tokenLimit,
        maxOutputTokens,
        systemTokens = 0,
        currentMsgTokens = 0,
        canvasTokens = 0
    } = {}) {
        const defaults = PROVIDER_DEFAULTS[llmType] || PROVIDER_DEFAULTS.gemini;
        const limit = clamp(Number(tokenLimit) || defaults.tokenLimit, MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS);
        const maxOut = clamp(Number(maxOutputTokens) || defaults.maxOutput, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
        const sys = Math.max(0, Number(systemTokens) || 0);
        const cur = Math.max(0, Number(currentMsgTokens) || 0);
        const canvas = Math.max(0, Number(canvasTokens) || 0);

        const sharedWindow = llmType !== 'gemini';
        const outputReserve = sharedWindow ? Math.min(maxOut, Math.floor(limit * 0.45)) : 0;
        const availableInput = Math.max(512, limit - outputReserve);

        const summaryReserve = Math.min(600, Math.floor(availableInput * 0.08));
        const rawHistoryBudget = availableInput - summaryReserve - sys - cur;
        const historyBudget = rawHistoryBudget > 0
            ? rawHistoryBudget
            : Math.max(0, availableInput - sys - cur);

        const isStarved = (availableInput - sys - canvas) < 1200 || (sharedWindow && maxOut >= limit * 0.7);
        const approxMessages = Math.max(1, Math.round(historyBudget / 240));
        const approxPagesA4 = Math.max(1, Math.round(historyBudget / 550));

        return {
            llmType,
            tokenLimit: limit,
            maxOutputTokens: maxOut,
            sharedWindow,
            outputReserve,
            availableInput,
            summaryReserve,
            historyBudget,
            isStarved,
            approxMessages,
            approxPagesA4
        };
    },

    detectPresetId(tokenLimit, maxOutputTokens) {
        const ctx = Number(tokenLimit);
        const out = Number(maxOutputTokens);
        for (const key of Object.keys(CONTEXT_PRESETS)) {
            const p = CONTEXT_PRESETS[key];
            if (p.context === ctx && p.output === out) return p.id;
        }
        return 'custom';
    },

    getKnownModelInfo(llmType, modelName) {
        const list = KNOWN_MODELS[llmType] || [];
        const needle = String(modelName || '').trim().toLowerCase();
        if (!needle) return null;
        return list.find(m => m.id.toLowerCase() === needle)
            || list.find(m => needle.startsWith(m.id.toLowerCase()))
            || null;
    },

    formatCompactTokens(n) {
        const num = Math.max(0, Math.round(Number(n) || 0));
        if (num >= 1048576 && num % 1048576 === 0) {
            return `${num / 1048576}M`;
        }
        if (num >= 1_000_000) {
            const m = num / 1_000_000;
            return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
        }
        if (num >= 4096 && num % 1024 === 0) {
            return `${num / 1024}K`;
        }
        if (num >= 10_000) return `${Math.round(num / 1000)}K`;
        if (num >= 1000) {
            const k = num / 1000;
            return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
        }
        return String(num);
    },

    recordApiUsage({
        provider = '',
        model = '',
        fallbackFrom = '',
        estimatedPromptTokens = 0,
        promptTokens = 0,
        completionTokens = 0,
        totalTokens = 0,
        finishReason = ''
    } = {}) {
        const store = getTelemetryStore();
        if (!store) return;

        const pTok = Math.max(0, Number(promptTokens) || 0);
        const cTok = Math.max(0, Number(completionTokens) || 0);
        const tTok = Math.max(pTok + cTok, Number(totalTokens) || 0);
        const estTok = Math.max(0, Number(estimatedPromptTokens) || 0);

        store.lastRequest = {
            provider,
            model,
            fallbackFrom: fallbackFrom || '',
            estimatedPromptTokens: estTok,
            promptTokens: pTok,
            completionTokens: cTok,
            totalTokens: tTok,
            finishReason: finishReason || '',
            at: Date.now()
        };
        if (pTok > 0 || cTok > 0) {
            store.sessionPromptTokens += pTok;
            store.sessionCompletionTokens += cTok;
            store.sessionRequests += 1;
        }

        const modelKey = `${provider}:${model}`.toLowerCase();
        if (model && pTok > 50 && estTok > 50) {
            const ratio = clamp(pTok / estTok, 0.75, 1.45);
            const prev = Number(store.calibrationByModel[modelKey]);
            store.calibrationByModel[modelKey] = Number.isFinite(prev)
                ? clamp(prev * 0.7 + ratio * 0.3, 0.75, 1.45)
                : ratio;
        }
    }
};

if (typeof window !== 'undefined') {
    window.TokenUtils = TokenUtils;
}
