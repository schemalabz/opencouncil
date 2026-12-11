/**
 * Guards the plural branches of every message catalog against the plural
 * rules of its locale (see pluralProblems).
 */
import fs from 'fs';
import path from 'path';
import { loadLocaleStrings } from './catalogStrings';
import { pluralProblems } from './pluralCategories';

const messagesDir = path.join(__dirname, '../../../messages');

const locales = fs
    .readdirSync(messagesDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();

describe('plural categories of the message catalogs', () => {
    it('finds the catalogs', () => {
        expect(locales).toEqual(expect.arrayContaining(['el', 'en', 'fr', 'sr']));
    });

    it.each(locales)('every plural of %s has the categories of its locale', (locale) => {
        const strings = loadLocaleStrings(locale);
        expect(strings.length).toBeGreaterThan(1000); // vacuity guard
        const problems = strings.flatMap(([key, message]) =>
            pluralProblems(locale, message).map((problem) => `${key}: ${problem}`));
        expect(problems).toEqual([]);
    });
});

describe('pluralProblems', () => {
    it('needs the three Serbian categories', () => {
        expect(pluralProblems('sr', '{count, plural, one {# члан} few {# члана} other {# чланова}}')).toEqual([]);
        expect(pluralProblems('sr', '{count, plural, one {# члан} other {# чланова}}'))
            .toEqual(['{count} has no branch for few']);
    });

    it('accepts =1 in place of one only where one is the number 1', () => {
        const message = '{count, plural, =0 {none} =1 {1 item} other {# items}}';
        expect(pluralProblems('en', message)).toEqual([]);
        expect(pluralProblems('el', message)).toEqual([]);
        expect(pluralProblems('sr', '{count, plural, =1 {1 члан} few {# члана} other {# чланова}}'))
            .toEqual(['{count} has no branch for one']);
    });

    it('accepts French without many, and needs one for 0 and 1', () => {
        expect(pluralProblems('fr', '{count, plural, one {# point} other {# points}}')).toEqual([]);
        expect(pluralProblems('fr', '{count, plural, =1 {1 point} other {# points}}'))
            .toEqual(['{count} has no branch for one']);
    });

    it('refuses a category that the locale does not have', () => {
        expect(pluralProblems('el', '{count, plural, one {# θέμα} few {# θέματα} other {# θέματα}}'))
            .toEqual(['{count} has a branch for few, which the locale does not have']);
    });

    it('always needs other, also where no count reaches it', () => {
        expect(pluralProblems('en', '{count, plural, one {# item}}')).toEqual(['{count} has no branch for other']);
        // In Polish, only a decimal reaches `other`.
        expect(pluralProblems('pl', '{count, plural, one {# punkt} few {# punkty} many {# punktów}}'))
            .toEqual(['{count} has no branch for other']);
        expect(pluralProblems('pl', '{count, plural, one {# punkt} few {# punkty} many {# punktów} other {# punktu}}'))
            .toEqual([]);
    });

    it('checks plurals inside a select, inside a tag, and in selectordinal', () => {
        expect(pluralProblems('sr', '{kind, select, council {{count, plural, one {# члан} other {# чланова}}} other {—}}'))
            .toEqual(['{count} has no branch for few']);
        expect(pluralProblems('sr', '<b>{count, plural, one {# члан} other {# чланова}}</b>'))
            .toEqual(['{count} has no branch for few']);
        expect(pluralProblems('en', '{n, selectordinal, one {#st} other {#th}}'))
            .toEqual(['{n} has no branch for two, few']);
    });

    it('reports a message that does not parse', () => {
        expect(pluralProblems('en', '{count, plural, one {# item} other {# items}'))
            .toEqual([expect.stringMatching(/^does not parse: /)]);
    });

    it('refuses a locale that the runtime does not know', () => {
        expect(() => pluralProblems('xx', '{count, plural, one {# item} other {# items}}'))
            .toThrow(/^The runtime has no plural rules for "xx": it gives the rules of "/);
    });
});
