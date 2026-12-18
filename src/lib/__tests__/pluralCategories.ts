import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

/**
 * Only integers from 0 to MAX_COUNT are counts. The integer rules of CLDR read
 * the last digits of a number, so a larger bound finds no other category of
 * our locales. The French `many` starts at 1,000,000, so a French message
 * needs `one` and `other` only. A message can still carry `many`, because the
 * locale has it.
 */
const MAX_COUNT = 99_999;
/** A category with more counts than this cannot be covered by explicit forms. */
const MAX_EXPLICIT = 20;

type PluralType = 'cardinal' | 'ordinal';

interface LocaleRules {
    /** Every category of the locale. */
    all: Set<string>;
    /** The categories that some count falls in, with up to MAX_EXPLICIT + 1 of their counts. */
    reachable: Map<string, number[]>;
}

const rulesCache = new Map<string, LocaleRules>();

function localeRules(locale: string, type: PluralType): LocaleRules {
    const cacheKey = `${locale}:${type}`;
    const cached = rulesCache.get(cacheKey);
    if (cached) return cached;

    const rules = new Intl.PluralRules(locale, { type });
    // For a locale that it does not know, the runtime gives the rules of its default locale.
    const resolved = rules.resolvedOptions().locale;
    if (resolved !== locale && !resolved.startsWith(`${locale}-`)) {
        throw new Error(`The runtime has no plural rules for "${locale}": it gives the rules of "${resolved}"`);
    }

    const reachable = new Map<string, number[]>();
    for (let n = 0; n <= MAX_COUNT; n++) {
        const category = rules.select(n);
        const counts = reachable.get(category) ?? [];
        if (counts.length <= MAX_EXPLICIT) counts.push(n);
        reachable.set(category, counts);
    }
    const result = { all: new Set<string>(rules.resolvedOptions().pluralCategories), reachable };
    rulesCache.set(cacheKey, result);
    return result;
}

function problemsOf(ast: MessageFormatElement[], locale: string, out: string[]): string[] {
    for (const el of ast) {
        if (el.type === TYPE.plural) {
            const { all, reachable } = localeRules(locale, el.pluralType === 'ordinal' ? 'ordinal' : 'cardinal');
            const keys = Object.keys(el.options);
            const explicit = new Set(keys.filter((k) => k.startsWith('=')).map((k) => Number(k.slice(1))));
            const categories = keys.filter((k) => !k.startsWith('='));
            const covered = (category: string) => {
                if (categories.includes(category)) return true;
                const counts = reachable.get(category);
                return counts !== undefined && counts.length <= MAX_EXPLICIT && counts.every((n) => explicit.has(n));
            };
            // ICU needs `other` in every plural. In Polish and Russian, only a decimal reaches it.
            const required = new Set([...reachable.keys(), 'other']);
            const missing = [...required].filter((c) => c === 'other' ? !categories.includes(c) : !covered(c));
            const unknown = categories.filter((c) => !all.has(c));
            if (missing.length > 0) out.push(`{${el.value}} has no branch for ${missing.join(', ')}`);
            if (unknown.length > 0) out.push(`{${el.value}} has a branch for ${unknown.join(', ')}, which the locale does not have`);
        }
        if (el.type === TYPE.plural || el.type === TYPE.select) {
            for (const option of Object.values(el.options)) problemsOf(option.value, locale, out);
        }
        if (el.type === TYPE.tag) problemsOf(el.children, locale, out);
    }
    return out;
}

/**
 * The problems of the plural branches of one message, against the plural
 * rules of its locale (CLDR, through Intl.PluralRules). For each `plural` and
 * `selectordinal` argument, it reports a category that a count can fall in but
 * that the message does not cover, and a category that the locale does not
 * have. It also reports a message that does not parse.
 *
 * An explicit form (`=1`) covers a category when the category holds only
 * counts that have an explicit form. `=1` covers `one` in English and Greek,
 * where `one` is the number 1 only. It does not cover `one` in Serbian, where
 * `one` also holds 21, 31, 41 and so on. Nothing covers `other`.
 *
 * Throws when the runtime has no plural rules for the locale. Jest runs only
 * `*.test.ts`, so this is no suite.
 */
export function pluralProblems(locale: string, message: string): string[] {
    let ast: MessageFormatElement[];
    try {
        ast = parse(message, { requiresOtherClause: false });
    } catch (e) {
        return [`does not parse: ${(e as Error).message}`];
    }
    return problemsOf(ast, locale, []);
}
