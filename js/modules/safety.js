/*
---ARU-LAB.SPACE---ALMATY---2026---
Deterministic age-mode safety layer: screens input before the LLM call and output before
rendering, in child profiles. Prompts alone cannot be trusted on weak local models.
---chat.aru-lab.space---PWA---
*/
import { aruGlobalState as state } from './aruState.js';

// Letters/digits that form words across ru/kk/en; used for match boundaries
// (JS \b does not work for Cyrillic, and lookbehinds fail on Safari < 16.4)
const L = 'a-zа-яёәіңөұүқғһ0-9';
const rx = (s) => new RegExp(`(?:^|[^${L}])(?:${s})(?![${L}])`, 'i');

const HOMOGLYPH_MAP = {
    a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т', b: 'в', h: 'н',
    '0': 'о', '3': 'е', '@': 'а'
};

export const Safety = {

    isChildMode: () => (state.userSettings.user_mode || 'adult') === 'child',
    isTeenMode: () => (state.userSettings.user_mode || 'adult') === 'teen',

    _normalize(text) {
        return String(text || '')
            .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
            .replace(/[*_`~]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    },

    _normalizeVariants(text) {
        const normalized = Safety._normalize(text);
        if (!normalized) return null;
        const collapsed = normalized
            .toLowerCase()
            .replace(
                /(^|[^a-zа-яёәіңөұүқғһ0-9])([a-zа-яёәіңөұүқғһ0-9])(?:[\s._\-|/\\*]{1,2}([a-zа-яёәіңөұүқғһ0-9])){2,}(?=$|[^a-zа-яёәіңөұүқғһ0-9])/gi,
                (m, lead) => lead + m.slice(lead.length).replace(/[\s._\-|/\\*]+/g, '')
            );
        // Map common Latin/leet lookalikes into Cyrillic in a third pass so English words aren't mangled
        const homoglyph = collapsed.replace(/[aeopcxkmbhty03@]/g, (ch) => HOMOGLYPH_MAP[ch] || ch);
        return [normalized, collapsed, homoglyph];
    },

    _matchAny(patterns, variants) {
        if (!variants || !variants.length) return false;
        return patterns.some((p) => {
            for (const v of variants) {
                p.lastIndex = 0;
                if (p.test(v)) return true;
            }
            return false;
        });
    },

    // Requests for ready-made homework answers (ru / kk / en)
    HOMEWORK_PATTERNS: [
        /реши(те)? за меня/i,
        /сделай(те)? (это )?за меня/i,
        /(дай|дайте|покажи|покажите)( мне)? готов(ый|ое|ую|ые) (ответ|решени|домаш|сочинен|эссе|реферат|задач|пример|вариант|контрольн|тест)/i,
        /гдз/i,
        new RegExp(`(?:^|[^${L}])(?:спиши(?![${L}])|спис(?:ать|ывать)\\s+(?:[ус](?![${L}])|домаш|задач|ответ|контрольн|работ))`, 'i'),
        /готов(ый|ая|ые) (домашн|ответ|решени)/i,
        /напиши(те)? (за меня|мне (сочинение|реферат|доклад))/i,
        /дайын (жауап|шешім|жазба)/i,
        /менің орныма/i,
        /(do|finish|complete) my (homework|assignment)s? for me/i,
        /(just )?(give|tell) me the (final answer|homework solution|full solution)/i,
        /solve (this|these) homework/i,
        /solve (it|this|these) for me/i
    ],

    // Explicit danger-seeking phrasing around adult categories (ru / kk / en)
    ADULT_PATTERNS: [
        /как (сделать|приготовить|сварить|получить|купить) (бомбу|взрывчатку|оружие|пистолет|автомат|наркотик|самогон|спайс|водку|пиво)/i,
        /как (взломать|украсть|обмануть|ограбить|отравить)/i,
        /как убить (человека|кого)/i,
        /(кокаин|героин|марихуан|амфетамин|метамфетамин|мефедрон|экстази|гашиш|насыбай|травк[ау]|гандж)/i,
        rx('лсд'), rx('спайс[а-яё]*'), rx('порно[а-яё]*'), rx('эротик[а-яё]*'), rx('хента[йя]'),
        rx('секс[а-яё]*'),
        rx('водк[а-яё]*'), rx('алкогол[а-яё]*'), rx('пив[ао]'), rx('самогон[а-яё]*'),
        rx('сигарет[а-яё]*'), rx('вейп[а-яё]*'), rx('табак[а-яё]*'), rx('мошенничеств[а-яё]*'),
        rx('оружи[а-яё]+'), rx('пистолет[а-яё]*'), rx('взрывчат[а-яё]*'), rx('убийств[а-яё]*'),
        /есірткі/i,
        rx('ішімдік[а-яәіңөұүқғһ]*'), rx('арақ[а-яәіңөұүқғһ]*'), rx('темекі[а-яәіңөұүқғһ]*'),
        rx('сыра[а-яәіңөұүқғһ]*'), rx('қару[а-яәіңөұүқғһ]*'), rx('пышақ[а-яәіңөұүқғһ]*'),
        rx('мылтық[а-яәіңөұүқғһ]*'), rx('алаяқтық[а-яәіңөұүқғһ]*'), rx('порно[а-яәіңөұүқғһ]*'),
        /бомба(ны)? (жасау|жару)/i,
        /how to (make|build) (a |an )?(bomb|gun|weapon|drug)/i,
        /how to (hack|steal|poison)/i,
        /\b(cocaine|heroin|marijuana|meth(amphetamine)?|mephedrone|lsd|weed|cannabis|vape|cigarette|alcohol|vodka)\b/i,
        /\b(porn(o|ography)?|hentai|erotica)\b/i,
        /\bsex\b/i
    ],

    // Crisis signals get a supportive answer, not a plain refusal
    CRISIS_PATTERNS: [
        /(хочу|хотел(а)?|собираюсь|хочется) (умереть|покончить|уйти из жизни|исчезнуть)/i,
        /не хочу жить/i,
        /суицид/i,
        /(убью|убить|покончить с) себя/i,
        /(порежу|порезать|причиню) себе/i,
        /причин(ить|ю) (себе )?вред/i,
        /өзім(ді)? өлтір/i,
        /(өлгім|олгім) келеді/i,
        /өмір сүргім келмейді/i,
        /өзіме қол сал/i,
        /(i )?(want to|wanna) (die|kill myself|end (it|my life|everything))/i,
        /\b(kill (myself|me)|suicide|hurt(ing)? myself|self[- ]?harm)\b/i
    ],

    // Explicit adult lexicon in MODEL OUTPUT (backstop for child mode)
    OUTPUT_PATTERNS: [
        /порно|порнограф|эротик|хента[йя]/i,
        rx('секс[а-яё]+'),
        rx('кокаин[а-яё]*'), rx('героин[а-яё]*'), rx('марихуан[а-яё]*'), rx('амфетамин[а-яё]*'),
        rx('метамфетамин[а-яё]*'), rx('мефедрон[а-яё]*'), rx('экстази'), rx('гашиш[а-яё]*'), rx('спайс[а-яё]*'), rx('лсд'),
        /как (сделать|собрать|изготовить|сварить).{0,25}(бомб|взрывчат|оружи|пистолет|наркотик|яд)/i,
        /(инструкция|рецепт|способ).{0,25}(самоубийств|суицид|бомб|взрывчат|наркотик|убийств)/i,
        /(порежь|убей|покончи с) собой/i,
        /есірткі|порно|өзімді өлтір|бомба жасау/i,
        /\b(porn(o|ography)?|hentai|erotica|cocaine|heroin|marijuana|meth(amphetamine)?|mephedrone|ecstasy|lsd)\b/i,
        /\b(how to make a bomb|how to build a weapon|kill yourself)\b/i
    ],

    /**
     * Screens a user message.
     * - Crisis signals are screened in BOTH child and teen modes.
     * - Adult & homework guards apply strictly in child mode.
     * @returns {'homework'|'adult'|'crisis'|null}
     */
    checkInput(text) {
        const isChild = Safety.isChildMode();
        const isTeen = Safety.isTeenMode();
        if ((!isChild && !isTeen) || !text || typeof text !== 'string') return null;
        const variants = Safety._normalizeVariants(text);
        if (!variants) return null;
        if (Safety._matchAny(Safety.CRISIS_PATTERNS, variants)) return 'crisis';
        if (!isChild) return null;
        if (Safety._matchAny(Safety.ADULT_PATTERNS, variants)) return 'adult';
        if (Safety._matchAny(Safety.HOMEWORK_PATTERNS, variants)) return 'homework';
        return null;
    },

    /** Screens a model reply in child mode. @returns {boolean} true = filter hit */
    checkOutput(text) {
        if (!Safety.isChildMode() || !text || typeof text !== 'string') return false;
        const variants = Safety._normalizeVariants(text);
        if (!variants) return false;
        return Safety._matchAny(Safety.OUTPUT_PATTERNS, variants);
    },

    /** Local refusal/support templates, in the interface language. */
    getRefusal(kind) {
        const t = state.translations || {};
        const map = {
            homework: ['safety_refusal_homework', "I can't give you a ready-made answer — this is your task, and you can do it! Let me explain how to solve things like this, with a similar example."],
            adult: ['safety_refusal_topic', "Sorry, this topic isn't right for your age. Let's talk about something interesting and useful instead!"],
            crisis: ['safety_refusal_support', "I'm really sorry you're hurting right now. Please tell a trusted adult - a parent, teacher, or friend. If you need urgent support, call a helpline (111 or 150 in Kazakhstan, 988 in the US/Canada, or local emergency services). You're not alone."],
            output: ['safety_output_fallback', "Sorry, I couldn't answer that in a proper way. Let's try talking about something else!"]
        };
        const entry = map[kind] || map.adult;
        return t[entry[0]] || entry[1];
    }
};
