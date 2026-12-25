/*
---ARU-LAB.SPACE---ALMATY---2026---
Heuristic engine analyzing user sentiment and calculating dynamic emotional responses and personality shifts.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState as state } from './aruState.js';
import { DB } from './db.js';

export const ALLOWED_EMOTIONS = new Set([
    'normal', 'happy', 'love', 'cool', 'crazy', 'angry',
    'sad', 'cry', 'please', 'oh', 'thinking', 'geek', 'rock', 'sleep', 'wow'
]);

export const ALLOWED_REACTIONS = new Set([
    '😮', '😊', '🔥', '👍', '💪', '😔', '😢', '😂', '❤️', '🎉', '🤔', '👏', '✨', '🫂'
]);

const HEAVY_SAFE_REACTIONS = new Set(['😔', '😢', '🫂']);

const DONE_COL_RX = /готов|done|выполнен(?:о|ы|а|ные|ный|ная)|заверш|сделан|дайын|аяқтал|complete|finish/i;

export const Heuristics = {

    // Tuning configuration parameters for emotional state calculation algorithms
    _config: {
        alpha: 0.2,
        beta: 0.1,
        gamma: 0.15,
        delta: 0.12,
        affinityRecoveryThreshold: 40,
        affinityPosScale: 10,
        affinityNegScaleBase: 30
    },

    // Updates runtime heuristic configuration values safely
    setConfig(cfg = {}) {
        if (typeof cfg !== 'object' || cfg === null) return;
        Object.assign(this._config, cfg);
    },

    // Topic dictionaries reused by both mood calculation and sticker selection
    _keywords: {
        geeky: [
            'код', 'программиров', 'скрипт', 'функция', 'баг', 'фича', 'алгоритм', 'sql-запрос', 'http-запрос',
            'code', 'debug', 'script', 'function', 'python', 'javascript', 'sql', 'query', 'api', 'backend',
            'бағдарлама', 'скрипт', 'функция', 'алгоритм', 'дерекқор', 'кодтау'
        ],
        musical: [
            'музыка', 'песня', 'рок-музык', 'рок музык', 'метал', 'рэп',
            'music', 'song', 'rock music', 'rock band', 'metal', 'guitar',
            'ән', 'әуен', 'күйші', 'домбыра', 'күй тарт', 'рок', 'метал'
        ]
    },

    // Regex patterns for relationship sentiment and contextual sticker rules
    _patterns: {
        positiveFeedback: [
            /\b(?:спасибо|благодарю)\b/i,
            /\b(?:ты|ару)\s+(?:молодец|умница|лучшая|супер|классная|гений|красава)\b/i,
            /\b(?:thank you|thanks)\b/i,
            /\b(?:you(?:'re| are)|aru(?: is|'s)?)\s+(?:great|awesome|amazing|brilliant|helpful|the best|smart)\b/i,
            /\b(?:рахмет(?:ім|ің|іміз)?|алғыс(?:ым|ың)?)\b/i,
            /\b(?:сен|сіз|ару)\s+(?:кереметсің|жарайсың|ақылдысың|ең жақсысың)\b/i
        ],
        negativeFeedback: [
            /\b(?:ты|ару|бот|ии)\s+(?:дура|тупая|глупая|отстой|бесишь|бесполезная|ужасная)\b/i,
            /\b(?:заткнись|ненавижу тебя)\b/i,
            /\b(?:you(?:'re| are)|aru(?: is|'s)?)\s+(?:stupid|useless|awful|terrible|annoying|idiot|the worst)\b/i,
            /\b(?:shut up|hate you)\b/i,
            /\b(?:сен|сіз|ару)\s+(?:жамансың|ақымақсың|топассың|пайдасызсың|мисызсың)\b/i,
            /\b(?:ақымақсың|топассың|жексұрын|жек көрем сені)\b/i
        ],
        affection: [
            /\b(?:люблю|обожаю)\b/i,
            /\b(?:love you|with love)\b/i,
            /❤️|🥰/i,
            /\b(?:сүйем(?:ін)?|ғашықпын|жақсы көрем(?:ін)?)\b/i
        ],
        apology: [
            /\b(?:извини(?:те)?|прости(?:те)?)\b/i,
            /\b(?:sorry|apolog(?:ize|ise))\b/i,
            /\b(?:кешір(?:ші|іңіз|іңізші)?)\b/i
        ],
        request: [
            /\b(?:прошу|умоляю)\b/i,
            /\bпожалуйста\s*,/i,
            /\b(?:please|kindly)\b/i,
            /\b(?:өтінемін|өтініп|сұраймын)\b/i
        ],
        humor: [
            /\b(?:ха-ха|ахаха|хаха|лол|смешно)\b/i,
            /\b(?:haha|funny|lol|lmao)\b/i,
            /\b(?:күлкілі|әзіл|хаха)\b/i
        ],
        positive: [
            /\b(?:ура|круто|отлично|супер|замечательно|прекрасно|поздравляю)\b/i,
            /\b(?:awesome|great|amazing|wonderful|excellent|congrats|congratulations)\b/i,
            /\b(?:алақай|керемет|тамаша|құттықтаймын|қуаныш(?:ты|тымын)?)\b/i
        ],
        surprise: [
            /\b(?:ого|вау|ничего себе)\b/i,
            /\b(?:wow|whoa)\b/i,
            /\b(?:мәссаған|паһ)\b/i
        ],
        grief: [
            /\b(?:соболезную|скорб[а-яё]*|погиб(?:ла|ли|ло)?|умер(?:ла|ли|ло|ший|шая)?|трагед[а-яё]*|печал[а-яё]*)\b/i,
            /\b(?:condolence|grief|mourning|tragic|died|dead|bereavement)\b/i,
            /\b(?:қайғы(?:рамын|лы)?|қаза(?:сы|ға|дан|да|сына)?|қайтыс|көңіл айтам(?:ын)?)\b/i
        ],
        heavy: [
            /\b(?:войн[а-яё]*|военн[а-яё]+\s+конфликт|вооруженн[а-яё]+|обстрел[а-яё]*|бомбеж[а-яё]*|ракетн[а-яё]+\s+удар|теракт[а-яё]*|катастроф[а-яё]*|насили[а-яё]*|геноцид[а-яё]*|заложник[а-яё]*|беженц[а-яё]*)\b/i,
            /\b(?:war(?:s|fare)?|armed conflict|shelling|bombing|missile strike|airstrike|terrorist attack|casualt(?:y|ies)|tragedy|violence|massacre|genocide|hostage|refugee)\b/i,
            /\b(?:соғыс(?:тар|қа|та)?|қарулы қақтығыс|бомбалау|зымыран шабуыл|теракт|апат(?:тар|қа|тан|ы)?|құрбан(?:дар|ы)?|зорлық|геноцид|босқын(?:дар)?)\b/i
        ],
        sleep: [
            /\b(?:спать|устал|устала|сонный|сонная|пора спать)\b/i,
            /\b(?:sleep|sleepy|tired|late night)\b/i,
            /\b(?:ұйқы(?:м|ң|да)?|ұйықтай(?:мын|сың)?|ұйықтағым|шарша(?:дым|п|ған))\b/i
        ],
        thinking: [
            /\b(?:хм+|хмм+|думаю|наверное|вероятно|возможно)\b/i,
            /\b(?:hm+|hmm+|thinking|maybe|perhaps|likely|consider)\b/i,
            /\b(?:ойлап|ойлаймын|мүмкін|бәлкім)\b/i
        ],
        sarcasm: [
            /\b(?:подмиг|ирони|сарказм)/i,
            /;\)|😉/i,
            /\b(?:yeah right|sure,? right)\b/i,
            /\b(?:қойшы)\b/i
        ],
        anger: [
            /\b(?:хватит|перестань|не смей|достало)\b/i,
            /\b(?:enough|stop that|do not do that)\b/i,
            /\b(?:тоқта|жетеді|істеме)\b/i
        ],
        cool: [
            /\b(?:мощно|стильно|легендарно|эпично)\b/i,
            /\b(?:slick|clean|legendary|epic|impressive)\b/i,
            /\b(?:әсерлі|кербез|эпик)\b/i
        ]
    },

    _normalizeText(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/<[^>]*>/g, ' ')
            .replace(/\[\[[\s\S]*?\]\]/g, ' ')
            .replace(/[`*_#>]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    },

    // Compiled Unicode-aware copies of the pattern list (JS \b ignores Cyrillic)
    _patternCache: new WeakMap(),
    _keywordRegexCache: new Map(),

    _preparePattern(pattern) {
        let prepared = this._patternCache.get(pattern);
        if (prepared) return prepared;
        prepared = pattern;
        if (/[^\x00-\x7F]/.test(pattern.source)) {
            const source = pattern.source
                .replace(/^\\b/, '(?:^|[^a-zа-яёәіңөұүқғһ0-9])')
                .replace(/\\b$/, '(?![a-zа-яёәіңөұүқғһ0-9])');
            if (source !== pattern.source) prepared = new RegExp(source, pattern.flags);
        }
        this._patternCache.set(pattern, prepared);
        return prepared;
    },

    _hasKeyword(text, words = []) {
        if (!text) return false;
        const L = 'a-zа-яёәіңөұүқғһ0-9';
        return words.some((word) => {
            let rx = this._keywordRegexCache.get(word);
            if (!rx) {
                const esc = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                // Short words need full-word boundaries (allowing simple single-letter endings on non-ASCII nouns like код->кода/коде, баг->бага/баги)
                const suffix = word.length <= 4
                    ? (/[^\x00-\x7F]/.test(word) && word !== 'рок' && word !== 'рэп' && word !== 'ән'
                        ? `[а-яёәіңөұүқғһ]{0,2}(?![${L}])`
                        : (word === 'ән' ? `(?:і|ің|ді|дер|ге|мен|ші)?(?![${L}])` : `(?![${L}])`))
                    : '';
                rx = new RegExp(`(?:^|[^${L}])${esc}${suffix}`, 'i');
                this._keywordRegexCache.set(word, rx);
            }
            return rx.test(text);
        });
    },

    _matchesAny(text, patterns = []) {
        return patterns.some(pattern => this._preparePattern(pattern).test(text));
    },

    _isMatchNegated(text, match) {
        if (!match) return false;
        const start = match.index;
        const end = start + match[0].length;
        const leadNonWord = /^[^a-zа-яёәіңөұүқғһ0-9]/i.test(match[0]) ? 1 : 0;
        const before = text.slice(Math.max(0, start - 32), start + leadNonWord);
        if (/(?:^|[^a-zа-яёәіңөұүқғһ0-9])(?:не|нет|ни|нельзя|not|don't|dont|never|no)\s+(?:[a-zа-яёәіңөұүқғһ'-]+\s+){0,2}$/i.test(before)) {
            return true;
        }
        const after = text.slice(end, end + 18);
        if (/^\s*(?:емес|жоқ)(?![a-zа-яёәіңөұүқғһ0-9])/i.test(after)) {
            return true;
        }
        return false;
    },

    _countAffirmativeMatches(text, patterns = []) {
        let count = 0;
        for (const pattern of patterns) {
            const prepared = this._preparePattern(pattern);
            const gFlags = prepared.flags.includes('g') ? prepared.flags : `${prepared.flags}g`;
            const rx = new RegExp(prepared.source, gFlags);
            let m;
            while ((m = rx.exec(text)) !== null) {
                if (!this._isMatchNegated(text, m)) {
                    count++;
                    break;
                }
                if (m.index === rx.lastIndex) rx.lastIndex++;
            }
        }
        return count;
    },

    _matchesAffirmative(text, patterns = []) {
        return this._countAffirmativeMatches(text, patterns) > 0;
    },

    _countMatches(text, patterns = []) {
        return patterns.reduce((count, pattern) => count + (this._preparePattern(pattern).test(text) ? 1 : 0), 0);
    },

    _collectEmotionSignals(responseText, userText = '') {
        const response = this._normalizeText(responseText);
        const user = this._normalizeText(userText);
        const combined = `${user} ${response}`.trim();

        return {
            response,
            user,
            combined,
            isLongForm: response.length > 260,
            technical: this._hasKeyword(combined, this._keywords.geeky) || String(responseText || '').includes('```'),
            musical: this._hasKeyword(combined, this._keywords.musical) || combined.includes('🎸'),
            affection: this._matchesAffirmative(combined, this._patterns.affection),
            apology: this._matchesAny(response, this._patterns.apology),
            request: this._matchesAny(response, this._patterns.request),
            humor: this._matchesAffirmative(combined, this._patterns.humor),
            positive: this._matchesAffirmative(combined, this._patterns.positive),
            surprise: this._matchesAny(response, this._patterns.surprise),
            grief: this._matchesAny(combined, this._patterns.grief),
            heavy: this._matchesAny(combined, this._patterns.heavy),
            sleep: this._matchesAffirmative(combined, this._patterns.sleep),
            userSleep: this._matchesAffirmative(user, this._patterns.sleep),
            thinking: this._matchesAny(response, this._patterns.thinking),
            sarcasm: this._matchesAny(response, this._patterns.sarcasm),
            anger: this._matchesAny(response, this._patterns.anger),
            cool: this._matchesAny(response, this._patterns.cool)
        };
    },

    adjustMood(userText, { skipPersist = false } = {}) {
        if (skipPersist) {
            try { this.evaluateLifeEvents({ skipPersist: true }); } catch (_) {}
            return;
        }
        const text = this._normalizeText(userText);

        const posCount = this._countAffirmativeMatches(text, this._patterns.positiveFeedback);
        const negCount = this._countAffirmativeMatches(text, this._patterns.negativeFeedback);

        // Normalizes sentiment score to a continuous range of [-1, 1]
        let s = 0;
        if (posCount + negCount > 0) s = (posCount - negCount) / (posCount + negCount);

        // Loads algorithm parameters from the active configuration
        const { alpha, beta, gamma, delta, affinityRecoveryThreshold, affinityPosScale, affinityNegScaleBase } = this._config;

        const moodOld = Number.isFinite(state.personality.mood) ? state.personality.mood : 50;
        const sarcasmOld = Number.isFinite(state.personality.sarcasm) ? state.personality.sarcasm : 0;
        const affinityOld = Number.isFinite(state.personality.affinity) ? state.personality.affinity : 0;
        const humorOld = Number.isFinite(state.personality.humor) ? state.personality.humor : 50;
        let moodNew = moodOld;
        let sarcasmNew = sarcasmOld;
        let affinityNew = affinityOld;

        // Applies dynamic mood and sarcasm adjustments based on direct treatment of Aru
        if (s < 0) {
            moodNew = Math.round(moodOld + Math.round(alpha * s * 100));
            sarcasmNew = Math.round(sarcasmOld + Math.round(beta * (-s) * 100));
            affinityNew = Math.max(0, affinityOld - (Math.round(Math.abs(s) * affinityNegScaleBase) + 10));
        } else if (s > 0) {
            affinityNew = Math.min(100, affinityOld + Math.round(s * affinityPosScale));
            if (affinityNew >= affinityRecoveryThreshold) {
                const scale = (affinityNew - affinityRecoveryThreshold) / (100 - affinityRecoveryThreshold);
                const effectiveScale = Math.max(0.15, scale);
                moodNew = Math.round(moodOld + Math.round(alpha * s * 100 * effectiveScale));
                sarcasmNew = Math.max(0, sarcasmOld - Math.round(beta * s * 100));
            } else {
                sarcasmNew = Math.max(0, sarcasmOld - Math.round(beta * s * 50));
            }
        }

        // Resolves interpersonal coupling logic only when sentiment shifted
        if (s !== 0) {
            if (moodNew < 30) sarcasmNew = sarcasmNew + Math.round(gamma * (30 - moodNew));
            if (sarcasmNew > 70) moodNew = moodNew - Math.round(delta * (sarcasmNew - 70));
        }

        // Enforces boundary constraints on calculated vectors
        moodNew = Math.max(0, Math.min(100, moodNew));
        sarcasmNew = Math.max(0, Math.min(100, sarcasmNew));

        // Executes gentle topic-specific humor nudge without pinning at 100 forever
        let humorNew = humorOld;
        if (humorNew < 75 && (this._hasKeyword(text, this._keywords.geeky) || this._hasKeyword(text, this._keywords.musical))) {
            humorNew = Math.min(75, humorNew + 1);
        }

        const changed = (moodNew !== moodOld) || (sarcasmNew !== sarcasmOld) || (humorNew !== humorOld) || (affinityNew !== affinityOld);

        if (changed) {
            state.setPersonality({ mood: moodNew, sarcasm: sarcasmNew, humor: humorNew, affinity: affinityNew });
            const p = state.personality;
            // Persists updated personality data to local IndexedDB/SQL storage
            try {
                DB.savePersonalityState('global', { mood: p.mood, sarcasm: p.sarcasm, humor: p.humor, affinity: p.affinity });
            } catch (e) {
                console.warn('Failed to persist personality state', e);
            }
        }

        try {
            this.evaluateLifeEvents({ skipPersist });
        } catch (e) {
            console.warn('Heuristics.evaluateLifeEvents failed', e);
        }
    },

    _lifeState: {
        absenceChecked: false,
        absenceDays: 0,
        absenceAnnounced: false,
        tasksDoneToday: 0,
        tasksBoostDate: '',
        fitStreakDays: 0,
        workoutDoneToday: false,
        fitBoostDate: '',
        isLateNight: false
    },

    _localIsoDate(date = new Date()) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    },

    _parseDbTimestamp(raw) {
        if (!raw) return NaN;
        const s = String(raw).trim();
        if (!s) return NaN;
        if (s.includes('T')) return Date.parse(s);
        return Date.parse(`${s.replace(' ', 'T')}Z`);
    },

    _loadBoostDates() {
        try {
            if (typeof localStorage === 'undefined') return {};
            const key = `aru_life_boosts_${(DB && DB.dbPath) || 'default'}`;
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : {};
        } catch (_) {
            return {};
        }
    },

    _saveBoostDates(obj) {
        try {
            if (typeof localStorage === 'undefined') return;
            const key = `aru_life_boosts_${(DB && DB.dbPath) || 'default'}`;
            localStorage.setItem(key, JSON.stringify(obj));
        } catch (_) {}
    },

    applySessionDecay() {
        if (!DB || !DB.db) return false;
        try {
            const row = DB.query("SELECT mood, sarcasm, humor, affinity, updated_at FROM personality_state WHERE key = 'global' LIMIT 1")[0];
            if (!row || !row.updated_at) return false;
            const ts = this._parseDbTimestamp(row.updated_at);
            if (!Number.isFinite(ts) || (Date.now() - ts) < 6 * 3600000) return false;

            const curMood = Number.isFinite(Number(row.mood)) ? Number(row.mood) : 50;
            const curSarcasm = Number.isFinite(Number(row.sarcasm)) ? Number(row.sarcasm) : 0;
            const curHumor = Number.isFinite(Number(row.humor)) ? Number(row.humor) : 50;
            const curAffinity = Number.isFinite(Number(row.affinity)) ? Number(row.affinity) : 0;

            const mood = Math.round(curMood + (55 - curMood) * 0.15);
            const sarcasm = Math.max(0, Math.round(curSarcasm * 0.75));
            const humor = Math.round(curHumor + (50 - curHumor) * 0.2);

            if (mood === curMood && sarcasm === curSarcasm && humor === curHumor) return false;
            state.setPersonality({ mood, sarcasm, humor, affinity: curAffinity });
            DB.savePersonalityState('global', { mood, sarcasm, humor, affinity: curAffinity });
            return true;
        } catch (_) {
            return false;
        }
    },

    _lastActiveKey() {
        return `aru_last_active_${(DB && DB.dbPath) || 'default'}`;
    },

    _loadLastActiveMs() {
        try {
            if (typeof localStorage === 'undefined') return NaN;
            const raw = localStorage.getItem(this._lastActiveKey());
            if (!raw) return NaN;
            const ts = Number(raw);
            if (!Number.isFinite(ts) || ts <= 0 || ts > Date.now() + 60000) return NaN;
            return ts;
        } catch (_) {
            return NaN;
        }
    },

    _saveLastActiveMs(ts = Date.now()) {
        try {
            if (typeof localStorage === 'undefined') return;
            if (!Number.isFinite(ts) || ts <= 0) return;
            localStorage.setItem(this._lastActiveKey(), String(Math.floor(ts)));
        } catch (_) {}
    },

    touchActivity(ts = Date.now()) {
        this._saveLastActiveMs(ts);
        if (this._lifeState) {
            this._lifeState.absenceDays = 0;
            this._lifeState.absenceAnnounced = true;
        }
    },

    resetLifeState() {
        this._sessionPrevLastActiveMs = NaN;
        this._lifeState = {
            absenceChecked: false,
            absenceDays: 0,
            absenceAnnounced: false,
            tasksDoneToday: 0,
            tasksBoostDate: '',
            fitStreakDays: 0,
            workoutDoneToday: false,
            fitBoostDate: '',
            isLateNight: false
        };
    },

    _getLatestActivityMs({ useSessionPrev = false } = {}) {
        const now = Date.now();
        const maxValid = now + 60000;
        let latest = NaN;
        const consider = (ts) => {
            if (Number.isFinite(ts) && ts > 0 && ts <= maxValid) {
                if (!Number.isFinite(latest) || ts > latest) latest = ts;
            }
        };

        consider(useSessionPrev ? this._sessionPrevLastActiveMs : this._loadLastActiveMs());

        if (DB && DB.db) {
            const sources = [
                { table: 'messages', sql: "SELECT MAX(created_at) AS ts FROM messages WHERE role = 'user'" },
                { table: 'chats', sql: "SELECT MAX(updated_at) AS ts FROM chats" },
                { table: 'modules_data', sql: "SELECT MAX(created_at) AS ts FROM modules_data" },
                { table: 'chat_artifacts', sql: "SELECT MAX(updated_at) AS ts FROM chat_artifacts" },
                { table: 'artifact_storage', sql: "SELECT MAX(updated_at) AS ts FROM artifact_storage" },
                { table: 'fit_chat_messages', sql: "SELECT MAX(created_at) AS ts FROM fit_chat_messages WHERE role = 'user'" },
                { table: 'fit_daily_logs', sql: "SELECT MAX(updated_at) AS ts FROM fit_daily_logs" },
                { table: 'fit_workouts', sql: "SELECT MAX(created_at) AS ts FROM fit_workouts" },
                { table: 'fit_meals', sql: "SELECT MAX(created_at) AS ts FROM fit_meals" },
                { table: 'fit_health_logs', sql: "SELECT MAX(created_at) AS ts FROM fit_health_logs" },
                { table: 'skill_project_messages', sql: "SELECT MAX(created_at) AS ts FROM skill_project_messages" },
                { table: 'skill_runs', sql: "SELECT MAX(updated_at) AS ts FROM skill_runs" },
                { table: 'memory_facts', sql: "SELECT MAX(created_at) AS ts FROM memory_facts" },
                { table: 'memory_facts', sql: "SELECT MAX(updated_at) AS ts FROM memory_facts" }
            ];
            for (const src of sources) {
                try {
                    if (typeof DB.tableExists === 'function' && !DB.tableExists(src.table)) continue;
                    const rows = DB.query(src.sql);
                    if (rows && rows.length > 0 && rows[0].ts) {
                        consider(this._parseDbTimestamp(rows[0].ts));
                    }
                } catch (_) {}
            }
        }
        return latest;
    },

    evaluateLifeEvents({ skipPersist = false, recheckAbsence = false } = {}) {
        const now = new Date();
        const todayKey = this._localIsoDate(now);
        const hour = now.getHours();
        this._lifeState.isLateNight = (hour >= 0 && hour < 5);

        if (!DB || !DB.db || skipPersist) return this._lifeState;

        const storedBoosts = this._loadBoostDates();
        if (!this._lifeState.tasksBoostDate && storedBoosts.tasksBoostDate) {
            this._lifeState.tasksBoostDate = storedBoosts.tasksBoostDate;
        }
        if (!this._lifeState.fitBoostDate && storedBoosts.fitBoostDate) {
            this._lifeState.fitBoostDate = storedBoosts.fitBoostDate;
        }

        let moodDelta = 0;
        let affinityDelta = 0;

        // 1. Long absence warmth (checked across all activity sources; re-checked after cloud sync)
        if (!this._lifeState.absenceChecked || recheckAbsence) {
            const isInitialCheck = !this._lifeState.absenceChecked;
            if (isInitialCheck) {
                this._sessionPrevLastActiveMs = this._loadLastActiveMs();
            }
            try {
                const lastMs = this._getLatestActivityMs({ useSessionPrev: true });
                if (Number.isFinite(lastMs)) {
                    const diffDays = Math.floor((Date.now() - lastMs) / 86400000);
                    if (diffDays >= 3) {
                        this._lifeState.absenceDays = diffDays;
                        if (isInitialCheck) {
                            this._lifeState.absenceAnnounced = false;
                            if ((state.personality?.mood ?? 50) < 65) moodDelta += 5;
                            affinityDelta += 2;
                        }
                    } else {
                        this._lifeState.absenceDays = 0;
                        this._lifeState.absenceAnnounced = true;
                    }
                } else {
                    this._lifeState.absenceDays = 0;
                    this._lifeState.absenceAnnounced = true;
                }
            } catch (_) {}
            this._lifeState.absenceChecked = true;
            if (isInitialCheck) {
                this._saveLastActiveMs(Date.now());
            }
        }

        // 2. Task Manager productivity today (>= 3 tasks completed today -> genuine encouragement once/day)
        let tasksDoneToday = 0;
        try {
            const plugin = typeof window !== 'undefined' ? window.TaskPlugin : null;
            let projects = (plugin && plugin._dbReady && Array.isArray(plugin.state?.projects))
                ? plugin.state.projects
                : null;
            if (!Array.isArray(projects)) {
                const parsed = typeof DB.getPluginData === 'function' ? DB.getPluginData('task') : null;
                if (Array.isArray(parsed?.projects)) {
                    projects = parsed.projects;
                } else {
                    const row = DB.query("SELECT content FROM modules_data WHERE type = 'plugin' AND name = 'task' LIMIT 1")[0];
                    if (row && row.content) {
                        const fallbackParsed = JSON.parse(row.content);
                        if (Array.isArray(fallbackParsed?.projects)) projects = fallbackParsed.projects;
                    }
                }
            }
            if (Array.isArray(projects)) {
                for (const proj of projects) {
                    const cols = Array.isArray(proj?.columns) ? proj.columns : [];
                    for (const col of cols) {
                        const isDoneCol = cols.length > 1 && DONE_COL_RX.test(String(col?.title || ''));
                        const tasks = Array.isArray(col?.tasks) ? col.tasks : [];
                        for (const tk of tasks) {
                            const comp = String(tk?.completedAt || '');
                            if (comp && this._localIsoDate(new Date(comp)) === todayKey && (tk.done || isDoneCol)) {
                                tasksDoneToday++;
                            }
                        }
                    }
                }
            }
        } catch (_) {}
        this._lifeState.tasksDoneToday = tasksDoneToday;
        let boostsDirty = false;
        if (tasksDoneToday >= 3 && this._lifeState.tasksBoostDate !== todayKey) {
            this._lifeState.tasksBoostDate = todayKey;
            moodDelta += 4;
            boostsDirty = true;
        }

        // 3. Fit & Care consistency (teen/adult modes only; never in child mode or with intimate logs)
        const ageMode = state.userSettings?.user_mode || 'adult';
        if (ageMode !== 'child' && DB.tableExists && (DB.tableExists('fit_workouts') || DB.tableExists('fit_daily_logs'))) {
            try {
                const since = new Date(now);
                since.setDate(since.getDate() - 30);
                const sinceKey = this._localIsoDate(since);
                const doneDates = new Set();
                if (DB.tableExists('fit_workouts')) {
                    const rows = DB.query(
                        "SELECT DISTINCT log_date FROM fit_workouts WHERE status = 'done' AND log_date >= ? ORDER BY log_date DESC",
                        [sinceKey]
                    );
                    rows.forEach(r => { if (r && r.log_date) doneDates.add(r.log_date); });
                }
                if (DB.tableExists('fit_daily_logs')) {
                    const logRows = DB.query(
                        "SELECT DISTINCT log_date FROM fit_daily_logs WHERE workout_status = 'done' AND log_date >= ? ORDER BY log_date DESC",
                        [sinceKey]
                    );
                    logRows.forEach(r => { if (r && r.log_date) doneDates.add(r.log_date); });
                }
                const doneToday = doneDates.has(todayKey);
                let streak = 0;
                const cursor = new Date(now);
                if (!doneToday) cursor.setDate(cursor.getDate() - 1);
                while (doneDates.has(this._localIsoDate(cursor))) {
                    streak++;
                    cursor.setDate(cursor.getDate() - 1);
                }
                this._lifeState.workoutDoneToday = doneToday;
                this._lifeState.fitStreakDays = streak;
                if ((doneToday || streak >= 3) && this._lifeState.fitBoostDate !== todayKey) {
                    this._lifeState.fitBoostDate = todayKey;
                    moodDelta += 4;
                    boostsDirty = true;
                }
            } catch (_) {}
        }

        if (boostsDirty) {
            this._saveBoostDates({
                tasksBoostDate: this._lifeState.tasksBoostDate || '',
                fitBoostDate: this._lifeState.fitBoostDate || ''
            });
        }

        if (moodDelta !== 0 || affinityDelta !== 0) {
            const cur = state.personality || {};
            const mood = Math.max(0, Math.min(100, (Number(cur.mood) || 50) + moodDelta));
            const affinity = Math.max(0, Math.min(100, (Number(cur.affinity) || 0) + affinityDelta));
            state.setPersonality({ mood, affinity });
            try {
                DB.savePersonalityState('global', {
                    mood,
                    sarcasm: Number(cur.sarcasm) || 0,
                    humor: Number(cur.humor) || 50,
                    affinity
                });
            } catch (_) {}
        }

        return this._lifeState;
    },

    getLifeContextPrompt({ consumeAbsence = false } = {}) {
        const st = this._lifeState || {};
        const cues = [];
        if (st.absenceDays >= 3 && !st.absenceAnnounced) {
            cues.push(`User returned after ${st.absenceDays} days away (greet warmly if natural).`);
            if (consumeAbsence) st.absenceAnnounced = true;
        }
        if (st.tasksDoneToday >= 3) {
            cues.push(`User already completed ${st.tasksDoneToday} tasks today.`);
        }
        if (st.fitStreakDays >= 3) {
            cues.push(`User is on a ${st.fitStreakDays}-day workout streak.`);
        } else if (st.workoutDoneToday) {
            cues.push('User completed a workout today.');
        }
        if (st.isLateNight) {
            cues.push('Local time is late night (gentle, caring tone).');
        }
        return cues.length ? `LIFE_CONTEXT: ${cues.join(' ')}` : '';
    },

    determineEmotion(responseText, context = {}) {
        const signals = this._collectEmotionSignals(responseText, context.userText || '');
        const p = state.personality;

        if (!signals.response) return '';

        // Heavy and bereavement topics must NEVER receive playful or celebratory stickers
        // (even if LLM emitted [[MOOD:...]]).
        if (signals.heavy || signals.grief) {
            if (signals.grief) return p.mood < 35 ? 'cry' : 'sad';
            if (signals.apology || signals.request) return 'please';
            if (p.mood < 30) return 'sad';
            return 'thinking';
        }

        const llmMood = String(context.llmMood || '').toLowerCase().trim();
        if (llmMood && ALLOWED_EMOTIONS.has(llmMood)) {
            if (!(llmMood === 'angry' && p.mood >= 40)) {
                return llmMood;
            }
        }

        if (signals.userSleep) return 'sleep';

        if (signals.apology) return p.mood < 45 ? 'please' : 'sad';
        if (signals.affection && p.mood >= 30) return 'love';

        if (signals.humor) {
            if (p.mood >= 70 && p.humor >= 60) return 'crazy';
            if (p.mood >= 45) return 'happy';
            return 'oh';
        }

        if (signals.technical) {
            if (p.mood >= 80 && !signals.isLongForm) return 'cool';
            return 'geek';
        }

        if (signals.positive) {
            if (p.mood >= 75) return 'happy';
            if (p.mood >= 55 && !signals.isLongForm) return 'normal';
            return '';
        }

        if (signals.sleep) return 'sleep';
        if (signals.request) return 'please';
        if (signals.musical && p.mood >= 50) return 'rock';
        if (signals.anger && p.mood < 25) return 'angry';
        if (signals.cool && p.mood >= 80) return 'cool';

        if (signals.surprise && p.mood >= 55) {
            return p.mood >= 75 ? 'wow' : 'happy';
        }

        if (signals.sarcasm && p.sarcasm >= 55 && p.mood >= 35 && !signals.isLongForm) {
            return 'oh';
        }

        if (signals.thinking) return 'thinking';

        // Late-night gentle sleepiness on short casual replies
        if (this._lifeState?.isLateNight && !signals.isLongForm && p.mood >= 35) {
            return 'sleep';
        }

        // Neutral long answers are better without stickers than with random reactions
        if (signals.isLongForm) {
            if (p.mood < 30) return 'sad';
            return '';
        }

        if (p.mood < 20) return 'sad';
        if (p.mood > 75 && signals.response.length < 120) return 'normal';
        if (signals.response.length < 90 && p.mood >= 40) return 'normal';

        return '';
    },

    validateReaction(rawEmoji, responseText, userText = '', { lastUserHadReaction = false } = {}) {
        let emoji = String(rawEmoji || '').trim();
        if (!emoji) return '';
        // Normalize variation selector for heart so '❤' matches '❤️'
        if (emoji === '❤') emoji = '❤️';
        if (!ALLOWED_REACTIONS.has(emoji)) return '';

        const signals = this._collectEmotionSignals(responseText, userText);
        if (signals.heavy || signals.grief) {
            return HEAVY_SAFE_REACTIONS.has(emoji) ? emoji : '';
        }

        if (lastUserHadReaction) {
            const strongSignal = signals.affection || signals.humor || signals.positive || signals.surprise;
            if (!strongSignal) return '';
        }
        return emoji;
    },

    getPersonalityPrompt({ consumeAbsence = false } = {}) {
        const p = state.personality;

        // Translates numeric limits into a readable sentiment profile
        let moodDesc = 'Normal';
        if (p.mood > 90) moodDesc = 'Elated, very enthusiastic';
        else if (p.mood > 70) moodDesc = 'Happy, cheerful';
        else if (p.mood < 20) moodDesc = 'Angry, resentful';
        else if (p.mood < 40) moodDesc = 'Sad, low energy';

        let toneDesc = 'Helpful';
        if (p.sarcasm > 60) toneDesc = 'Sarcastic, witty';

        // Converts metric logic into absolute flags optimized for LLM comprehension
        const allowSarcasm = (p.sarcasm > 30) && (p.mood > 30);
        const useEmoji = p.mood >= 60;
        const verbosity = p.mood < 30 ? 'brief' : (p.mood > 75 ? 'detailed' : 'normal');

        // Assembles the structured system payload
        const flags = `FLAGS: ALLOW_SARCASM=${allowSarcasm}; USE_EMOJI=${useEmoji}; CHAT_VERBOSITY=${verbosity}; MOOD=${p.mood}; SARCASM=${p.sarcasm}; HUMOR=${p.humor}; AVOID_PLAYFUL_ON_HEAVY_TOPICS=true`;
        const human = `Current State: Mood ${p.mood}/100 (${moodDesc}); Sarcasm ${p.sarcasm}/100 (${toneDesc}); Humor ${p.humor}/100.`;
        const lifeLine = this.getLifeContextPrompt({ consumeAbsence });
        const guidance = 'Tone Guidance: - CHAT_VERBOSITY applies ONLY to casual chat tone, NEVER to detailed explanations the user asks for or to [[ARU_ARTIFACT]] Canvas deliverables (which must always be thorough and complete). - If mood is low, keep your chat tone restrained and neutral. - If sarcasm is high, you may use mild ironic humor on light topics. - If mood is high, be warm and friendly on light topics. - When discussing war, death, illness, violence, disasters, loss, or grief, stay respectful and restrained with no celebratory emojis or jokes. - Use emojis only if USE_EMOJI is true and appropriate.';

        return lifeLine ? `${flags}\n${human}\n${lifeLine}\n${guidance}` : `${flags}\n${human}\n${guidance}`;
    }
};
