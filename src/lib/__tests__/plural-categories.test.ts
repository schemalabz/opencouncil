/**
 * Runs scripts/validate-plural-categories.ts: on the real catalogs, and on
 * small catalogs that show each rule. The script runs in tsx, because
 * @formatjs/icu-messageformat-parser is ESM-only and the CJS sandbox of jest
 * cannot import it.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

const root = path.join(__dirname, '..', '..', '..');
const script = path.join(root, 'scripts', 'validate-plural-categories.ts');

function validate(messagesDir?: string): { ok: boolean; output: string } {
    const result = spawnSync(
        process.execPath,
        [require.resolve('tsx/cli'), script, ...(messagesDir ? [messagesDir] : [])],
        { cwd: root, encoding: 'utf8' },
    );
    return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

const tempDirs: string[] = [];

/** Validates one catalog file for each locale: `{ sr: { key: message } }`. */
function validateCatalogs(catalogs: Record<string, Record<string, unknown>>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plural-categories-'));
    tempDirs.push(dir);
    for (const [locale, messages] of Object.entries(catalogs)) {
        fs.writeFileSync(path.join(dir, `${locale}.json`), JSON.stringify(messages));
    }
    return validate(dir);
}

afterAll(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('plural categories of the message catalogs', () => {
    it('accepts the real catalogs', () => {
        const { ok, output } = validate();
        expect(output).toMatch(/^OK: /);
        expect(ok).toBe(true);
    }, 60000);

    it('needs the three Serbian categories', () => {
        const { ok, output } = validateCatalogs({
            sr: {
                good: '{count, plural, one {# члан} few {# члана} other {# чланова}}',
                noFew: '{count, plural, one {# члан} other {# чланова}}',
            },
        });
        expect(ok).toBe(false);
        expect(output).toContain('sr.json → noFew: {count} has no branch for few');
        expect(output).not.toContain('→ good:');
    }, 60000);

    it('accepts =1 in place of one only where one is the number 1', () => {
        const message = '{count, plural, =0 {none} =1 {1 item} other {# items}}';
        expect(validateCatalogs({ en: { message }, el: { message } }).ok).toBe(true);

        const { ok, output } = validateCatalogs({
            sr: { message: '{count, plural, =1 {1 члан} few {# члана} other {# чланова}}' },
        });
        expect(ok).toBe(false);
        expect(output).toContain('sr.json → message: {count} has no branch for one');
    }, 60000);

    it('accepts French without many, and needs one for 0 and 1', () => {
        expect(validateCatalogs({ fr: { message: '{count, plural, one {# point} other {# points}}' } }).ok).toBe(true);

        const { ok, output } = validateCatalogs({ fr: { message: '{count, plural, =1 {1 point} other {# points}}' } });
        expect(ok).toBe(false);
        expect(output).toContain('fr.json → message: {count} has no branch for one');
    }, 60000);

    it('refuses a category that the locale does not have', () => {
        const { ok, output } = validateCatalogs({
            el: { message: '{count, plural, one {# θέμα} few {# θέματα} other {# θέματα}}' },
        });
        expect(ok).toBe(false);
        expect(output).toContain('el.json → message: {count} has a branch for few, which the locale does not have');
    }, 60000);

    it('checks plurals inside a select, inside a tag, in a nested key, and in selectordinal', () => {
        const { ok, output } = validateCatalogs({
            sr: {
                nested: {
                    inSelect: '{kind, select, council {{count, plural, one {# члан} other {# чланова}}} other {—}}',
                    inTag: '<b>{count, plural, one {# члан} other {# чланова}}</b>',
                },
            },
            en: { ordinal: '{n, selectordinal, one {#st} other {#th}}' },
        });
        expect(ok).toBe(false);
        expect(output).toContain('sr.json → nested.inSelect: {count} has no branch for few');
        expect(output).toContain('sr.json → nested.inTag: {count} has no branch for few');
        expect(output).toContain('en.json → ordinal: {n} has no branch for two, few');
    }, 60000);
});
