/*
---ARU-LAB.SPACE---ALMATY---2026---
Semantic core generating vectors (embeddings) for text to enable Retrieval-Augmented Generation (RAG).
Dynamically selects multilingual E5 (ru/kk/en) on devices with >= 4 GB RAM and lightweight MiniLM on < 4 GB.
---chat.aru-lab.space---PWA---
*/

export const LITE_SEMANTIC_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const MULTILINGUAL_SEMANTIC_MODEL = 'Xenova/multilingual-e5-small';

export class SemanticCore {
    constructor() {
        this.pipe = null;
        this.modelName = LITE_SEMANTIC_MODEL;
        this.readyPromise = null;
        this._transformers = null;
        this.isLoading = false;
        this.isReady = false;
        this.loadError = null;
        this.detectedRamGb = null;
        this.selectionReason = 'default';
    }

    detectDeviceRamInfo() {
        const rawMem = (typeof navigator !== 'undefined' && Number(navigator.deviceMemory))
            ? Number(navigator.deviceMemory)
            : null;
        this.detectedRamGb = (rawMem !== null && Number.isFinite(rawMem)) ? rawMem : null;

        const override = (typeof window !== 'undefined' && window.aruState && window.aruState.userSettings)
            ? (window.aruState.userSettings.semantic_model_override || 'auto')
            : 'auto';

        if (override === 'lite') {
            this.selectionReason = 'manual-lite';
            return { rawMem: this.detectedRamGb, useMultilingual: false, modelName: LITE_SEMANTIC_MODEL, reason: 'manual-lite' };
        }
        if (override === 'multilingual') {
            this.selectionReason = 'manual-multilingual';
            return { rawMem: this.detectedRamGb, useMultilingual: true, modelName: MULTILINGUAL_SEMANTIC_MODEL, reason: 'manual-multilingual' };
        }

        if (this.detectedRamGb !== null) {
            const useMulti = this.detectedRamGb >= 4;
            this.selectionReason = useMulti ? 'ram-ge-4gb' : 'ram-lt-4gb';
            return {
                rawMem: this.detectedRamGb,
                useMultilingual: useMulti,
                modelName: useMulti ? MULTILINGUAL_SEMANTIC_MODEL : LITE_SEMANTIC_MODEL,
                reason: this.selectionReason
            };
        }

        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
        const isAppleMobile = /iPhone|iPad|iPod/i.test(ua)
            || (ua.includes('Macintosh') && typeof navigator !== 'undefined' && Number(navigator.maxTouchPoints) > 1);
        const isMobile = isAppleMobile || /Android|Mobile/i.test(ua);
        const cores = (typeof navigator !== 'undefined' && Number(navigator.hardwareConcurrency)) || 0;
        const useMulti = (!isMobile && cores >= 4) || (isAppleMobile && cores >= 6);
        this.selectionReason = useMulti ? (isAppleMobile ? 'ios-cores-heuristic' : 'desktop-heuristic') : 'mobile-unknown-ram';

        return {
            rawMem: null,
            useMultilingual: useMulti,
            modelName: useMulti ? MULTILINGUAL_SEMANTIC_MODEL : LITE_SEMANTIC_MODEL,
            reason: this.selectionReason
        };
    }

    getThresholds() {
        if (this.modelName === MULTILINGUAL_SEMANTIC_MODEL) {
            return { search: 0.80, duplicate: 0.92, exact: 0.992 };
        }
        return { search: 0.40, duplicate: 0.85, exact: 0.995 };
    }

    getStatus() {
        return {
            modelName: this.modelName,
            isMultilingual: this.modelName === MULTILINGUAL_SEMANTIC_MODEL,
            detectedRamGb: this.detectedRamGb,
            selectionReason: this.selectionReason,
            isReady: this.isReady,
            isLoading: this.isLoading,
            loadError: this.loadError ? String(this.loadError.message || this.loadError) : null
        };
    }

    async _loadPipeline(pipeline, modelName, progressCallback) {
        let reportedProgress = false;
        this.modelName = modelName;
        try {
            const loaded = await pipeline('feature-extraction', modelName, {
                progress_callback: (data) => {
                    if (!progressCallback || !data) return;
                    if (data.status === 'progress') {
                        reportedProgress = true;
                        progressCallback(Math.round(data.progress), modelName);
                    } else if ((data.status === 'done' || data.status === 'ready') && reportedProgress) {
                        progressCallback(100, modelName);
                    }
                }
            });
            if (progressCallback && reportedProgress) {
                progressCallback(100, modelName);
            }
            return loaded;
        } catch (err) {
            if (progressCallback && reportedProgress) {
                try { progressCallback(100, modelName); } catch (_) {}
            }
            throw err;
        }
    }

    init(progressCallback) {
        const plan = this.detectDeviceRamInfo();
        if (this.pipe && this.modelName === plan.modelName) {
            return Promise.resolve();
        }
        if (this.readyPromise && !this.isReady) {
            return this.readyPromise;
        }

        this.isLoading = true;
        this.isReady = false;
        this.loadError = null;
        this.modelName = plan.modelName;

        this.readyPromise = (async () => {
            try {
                if (!this._transformers) {
                    this._transformers = await import('https://cdn.jsdelivr.net/npm/@xenova/transformers@2.16.0');
                }
                const { pipeline, env } = this._transformers;
                env.allowLocalModels = false;
                env.useBrowserCache = true;

                try {
                    this.pipe = await this._loadPipeline(pipeline, plan.modelName, progressCallback);
                } catch (primaryErr) {
                    if (plan.modelName !== LITE_SEMANTIC_MODEL) {
                        console.warn(`SemanticCore: failed to load ${plan.modelName}, falling back to ${LITE_SEMANTIC_MODEL}`, primaryErr);
                        this.selectionReason = 'fallback-lite';
                        this.pipe = await this._loadPipeline(pipeline, LITE_SEMANTIC_MODEL, progressCallback);
                    } else {
                        throw primaryErr;
                    }
                }
                this.isReady = true;
                console.log(`Semantic Model Loaded: ${this.modelName} (${this.selectionReason})`);
            } catch (e) {
                this.readyPromise = null;
                this.isReady = false;
                this.loadError = e;
                console.error('Failed to load semantic model', e);
                throw e;
            } finally {
                this.isLoading = false;
            }
        })();

        return this.readyPromise;
    }

    async switchModel(progressCallback) {
        try {
            await this.pipe?.dispose?.();
        } catch (_) {}
        this.pipe = null;
        this.readyPromise = null;
        this.isReady = false;
        await this.init(progressCallback);
    }

    async getEmbedding(text, kind = 'passage') {
        await this.init();
        const raw = String(text ?? '').trim();
        const formatted = (this.modelName === MULTILINGUAL_SEMANTIC_MODEL)
            ? `${kind === 'query' ? 'query' : 'passage'}: ${raw}`
            : raw;

        const output = await this.pipe(formatted, { pooling: 'mean', normalize: true });
        return Array.from(output.data);
    }
}

export const semanticCore = new SemanticCore();
if (typeof window !== 'undefined') {
    window.semanticCore = semanticCore;
}
