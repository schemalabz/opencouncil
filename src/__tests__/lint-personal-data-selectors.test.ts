/**
 * The rule for personal data in logs is a list of selectors. A change that
 * removes a name or a path from it makes the lint job pass more, not less, so
 * the job cannot catch it. A child process asks ESLint for the config of one
 * real file of each place (the configs are ES modules), reads the selectors of
 * `no-restricted-syntax`, and matches them against small programs with esquery,
 * the selector engine that ESLint uses.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const NOTIS_ROOT = resolve(ROOT, 'services/notis');

const PROGRAMS = {
    console: 'console.error("failed for", user.phone)',
    logEssential: 'logEssential("sent", { to: email })',
    alert: 'alert(`no ids (phone ${fields.phone})`)',
    notify: 'notify(`new reader ${phone}`)',
    sendAlert: 'sendAlert(`wake failed for ${sub.phone}`)',
    sendNotify: 'sendNotify(`welcome ${user.email}`)',
    webhookAlert: 'webhookAlert(deps.alert)(`no ids (phone ${fields.phone})`)',
    alertMethod: 'deps.alert?.(`x ${sub.phone}`)',
    notifyMethod: 'deps.notify(`new reader ${user.email}`)',
    userName: 'alert(`x ${sub.userName}`)',
    profileText: 'sendAlert(`profile ${sub.profileText}`)',
    memory: 'console.log("memory", sub.memory)',
    e164: 'notify(`new reader ${parsed.e164}`)',
    readerWords: 'sendNotify(`request ${request.readerWords}`)',
    adminAlertSubject: 'sendAdminAlert({ subject: user.email, title: "x" })',
    errorAlertSubject: 'sendErrorAdminAlert({ subject: `sms/${phone}`, error })',
    reportFailureSubject: 'reportFailure({ subject: input.phoneNumber, error })',
    // These pass everywhere: an id, a count, a key of an object literal, a contact field in the text of an alert whose subject is an id.
    id: 'sendAlert(`wake failed for ${sub.id}`)',
    count: 'console.log("sent", recipientEmails.length)',
    key: 'console.log({ email: "[removed]" })',
    alertText: 'sendErrorAdminAlert({ subject: user.id, error: `no SMS to ${user.phone}`, context: { to: user.email } })',
};

const SCRIPT = `
import { ESLint } from 'eslint';
import esquery from 'esquery';
import { parse } from 'espree';
const programs = ${JSON.stringify(PROGRAMS)};
const [cwd, ...files] = process.argv.slice(1);
const eslint = new ESLint({ cwd });
const result = {};
for (const file of files) {
    const config = await eslint.calculateConfigForFile(file);
    const selectors = (config.rules?.['no-restricted-syntax'] ?? [])
        .filter(option => typeof option === 'object')
        .map(option => option.selector);
    result[file] = Object.entries(programs)
        .filter(([, source]) => selectors.some(selector => esquery.query(parse(source, { ecmaVersion: 2022 }), selector).length > 0))
        .map(([name]) => name);
}
process.stdout.write(JSON.stringify(result));
`;

function refusedBy(cwd: string, files: string[]): Record<string, string[]> {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', SCRIPT, cwd, ...files], { cwd, encoding: 'utf8' });
    return JSON.parse(output) as Record<string, string[]>;
}

describe('the lint rule for personal data in logs', () => {
    const APP = 'src/lib/notis/client.ts';
    const PACKAGE = 'packages/ui/src/lib/prisma-errors.ts';
    const NOTIS = 'src/lib/alert.ts';
    let refused: Record<string, string[]>;

    beforeAll(() => {
        refused = { ...refusedBy(ROOT, [APP, PACKAGE]), ...refusedBy(NOTIS_ROOT, [NOTIS]) };
    }, 60_000);

    it('refuses a contact field in a console call, in logEssential and in the subject of an alert, in the app', () => {
        expect(refused[APP]).toEqual(['console', 'logEssential', 'adminAlertSubject', 'errorAlertSubject', 'reportFailureSubject']);
    });

    it('refuses the same calls in the shared packages, which the app and Notis both run', () => {
        expect(refused[PACKAGE]).toEqual(['console', 'logEssential', 'adminAlertSubject', 'errorAlertSubject', 'reportFailureSubject']);
    });

    it('refuses a contact field and a field of a Notis reader in every form of an alert, in Notis', () => {
        expect(refused[NOTIS]).toEqual([
            'console', 'alert', 'notify', 'sendAlert', 'sendNotify', 'webhookAlert',
            'alertMethod', 'notifyMethod', 'userName', 'profileText', 'memory', 'e164', 'readerWords',
        ]);
    });
});
