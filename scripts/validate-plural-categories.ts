/**
 * Validates the plural branches of every message catalog against the plural
 * rules of its locale (CLDR, through Intl.PluralRules). For each `plural` and
 * `selectordinal` argument, it reports:
 *
 * - a category that a count can fall in, but that the message does not cover:
 *   a Serbian plural with no `few` shows "3 чланова" instead of "3 члана";
 * - a category that the locale does not have: a Greek plural with a `few`.
 *
 * An explicit form (`=1`) covers a category when the category holds only
 * numbers that have an explicit form. `=1` covers `one` in English and Greek,
 * where `one` is the number 1 only. It does not cover `one` in Serbian, where
 * `one` also holds 21, 31, 41 and so on.
 *
 * Only integers from 0 to MAX_COUNT are counts. The integer rules of CLDR read
 * the last digits of a number, so a larger bound finds no other category of
 * these locales. The French `many` starts at 1,000,000, so a French message
 * needs `one` and `other` only. A message can still carry `many`, because the
 * locale has it.
 *
 * Run directly (`npx tsx scripts/validate-plural-categories.ts [messagesDir]`)
 * or through the jest wrapper in src/lib/__tests__/plural-categories.test.ts.
 * The parser is ESM-only, which the CJS sandbox of jest cannot import.
 */
import fs from 'fs';
import path from 'path';
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

const MAX_COUNT = 99_999;
// A category with more numbers than this cannot be covered by explicit forms.
const MAX_EXPLICIT = 20;

type PluralType = 'cardinal' | 'ordinal';

interface LocaleRules {
    /** Every category of the locale. */
    all: Set<string>;
    /** The categories that some count falls in, with up to MAX_EXPLICIT + 1 of their counts. */
    reachable: Map<string, number[]>;
}

function localeRules(locale: string, type: PluralType): LocaleRules {
    const rules = new Intl.PluralRules(locale, { type });
    const reachable = new Map<string, number[]>();
    for (let n = 0; n <= MAX_COUNT; n++) {
        const category = rules.select(n);
        const counts = reachable.get(category) ?? [];
        if (counts.length <= MAX_EXPLICIT) counts.push(n);
        reachable.set(category, counts);
    }
    return { all: new Set(rules.resolvedOptions().pluralCategories), reachable };
}

function flatten(value: unknown, prefix: string, out: Map<string, string>): Map<string, string> {
    if (typeof value === 'string') out.set(prefix, value);
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
    return out;
}

function pluralProblems(ast: MessageFormatElement[], rules: Record<PluralType, LocaleRules>, out: string[]): string[] {
    for (const el of ast) {
        if (el.type === TYPE.plural) {
            const { all, reachable } = rules[el.pluralType === 'ordinal' ? 'ordinal' : 'cardinal'];
            const keys = Object.keys(el.options);
            const explicit = new Set(keys.filter((k) => k.startsWith('=')).map((k) => Number(k.slice(1))));
            const categories = keys.filter((k) => !k.startsWith('='));
            const missing = [...reachable]
                .filter(([category, counts]) =>
                    !categories.includes(category)
                    && !(counts.length <= MAX_EXPLICIT && counts.every((n) => explicit.has(n))))
                .map(([category]) => category);
            const unknown = categories.filter((c) => !all.has(c));
            if (missing.length > 0) out.push(`{${el.value}} has no branch for ${missing.join(', ')}`);
            if (unknown.length > 0) out.push(`{${el.value}} has a branch for ${unknown.join(', ')}, which the locale does not have`);
        }
        if (el.type === TYPE.plural || el.type === TYPE.select) {
            for (const option of Object.values(el.options)) pluralProblems(option.value, rules, out);
        }
        if (el.type === TYPE.tag) pluralProblems(el.children, rules, out);
    }
    return out;
}

const messagesDir = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'messages'));
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

const locales = fs
    .readdirSync(messagesDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();

const errors: string[] = [];
let checked = 0;

for (const locale of locales) {
    const rules = { cardinal: localeRules(locale, 'cardinal'), ordinal: localeRules(locale, 'ordinal') };
    const localeDir = path.join(messagesDir, locale);
    const files = [
        `${locale}.json`,
        ...(fs.existsSync(localeDir)
            ? fs.readdirSync(localeDir).filter((f) => f.endsWith('.json')).sort().map((f) => `${locale}/${f}`)
            : []),
    ];
    for (const file of files) {
        for (const [key, message] of flatten(readJson(path.join(messagesDir, file)), '', new Map())) {
            checked++;
            let ast: MessageFormatElement[];
            try {
                ast = parse(message, { requiresOtherClause: false });
            } catch {
                continue; // validate-sr-catalogs.ts and next-intl report the syntax
            }
            for (const problem of pluralProblems(ast, rules, [])) errors.push(`${file} → ${key}: ${problem}`);
        }
    }
}

if (errors.length > 0) {
    console.error(errors.join('\n'));
    console.error(`\n${errors.length} problem(s) in ${checked} messages`);
    process.exit(1);
}
console.log(`OK: the plural branches of ${checked} messages in ${locales.join(', ')} match their locale`);
