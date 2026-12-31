/**
 * Every message key the code asks for must exist in the catalogs.
 *
 * `translations.test.ts` checks the catalogs agree with each other; nothing
 * checked they agree with the code. A missing key does not throw — next-intl
 * logs to `console.error` and renders the dotted path as literal text — so a
 * `t('author')` with no `author` entry ships as "metadata.people.author" in the
 * page's author meta tag and nobody notices.
 *
 * Only the reference locale (`en`) is checked: the other catalogs are pinned to
 * it key-for-key by `translations.test.ts`, and sr-Latn is derived from sr.
 *
 * Static scan rather than a render: the keys are spread over ~200 components,
 * most of which need a request scope, a database or a map canvas to render.
 * Namespace bindings are resolved to the nearest *preceding* `useTranslations` /
 * `getTranslations` of the same variable name, so the common pattern of several
 * `const t = useTranslations(...)` in one file — one per component — resolves to
 * the right namespace instead of collapsing to whichever came last. A name bound
 * only once in a file resolves wherever it is called, which reaches the helpers
 * and sub-components that take the translator as a parameter and are declared
 * above the binding that feeds them.
 *
 * A shared helper that takes the translator as its `t` parameter has no binding
 * at all. It declares the namespace its callers must supply with a
 * `@translationNamespace <ns...>` JSDoc tag, which the scan reads as a binding
 * of `t`. The tag states a contract against the catalog; nothing here checks
 * that the callers honour it.
 *
 * `t(authorityKey('key', city))` picks the variant of a message for the kind of
 * local authority (src/lib/utils/authority.ts). The leaf is a value of the
 * Prisma enum `AuthorityType`, so the scan reads the call as one reference for
 * each value: a message with the municipality text and no region text fails
 * here.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..', '..', '..');
const REFERENCE_LOCALE = 'en';

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) sourceFiles(full, out);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
    }
    return out;
}

/** The merged catalog next-intl serves: `<locale>.json` plus every `<locale>/*.json` under its filename. */
function loadCatalog(locale: string): Record<string, unknown> {
    const messagesDir = path.join(ROOT, 'messages');
    const merged: Record<string, unknown> = JSON.parse(
        fs.readFileSync(path.join(messagesDir, `${locale}.json`), 'utf8'),
    );
    const localeDir = path.join(messagesDir, locale);
    for (const file of fs.readdirSync(localeDir)) {
        if (file.endsWith('.json')) {
            merged[file.replace(/\.json$/, '')] = JSON.parse(
                fs.readFileSync(path.join(localeDir, file), 'utf8'),
            );
        }
    }
    return merged;
}

function resolve(catalog: Record<string, unknown>, dotted: string): unknown {
    let node: unknown = catalog;
    for (const segment of dotted.split('.')) {
        if (typeof node !== 'object' || node === null) return undefined;
        if (!Object.prototype.hasOwnProperty.call(node, segment)) return undefined;
        node = (node as Record<string, unknown>)[segment];
    }
    return node;
}

/** Every leaf's dotted path, for prefix matching against computed keys. */
function flatten(node: unknown, prefix = ''): string[] {
    if (typeof node !== 'object' || node === null) return [prefix];
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
        flatten(v, prefix ? `${prefix}.${k}` : k),
    );
}

function hasKey(catalog: Record<string, unknown>, dotted: string): boolean {
    return resolve(catalog, dotted) !== undefined;
}

/**
 * Members of a string-literal union declared in source, e.g.
 * `export type AudioExportFailure = 'noAudio' | 'fetchFailed';`
 */
function unionMembers(file: string, typeName: string): string[] {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const decl = new RegExp(`type\\s+${typeName}\\s*=\\s*([^;]+);`).exec(text);
    if (!decl) throw new Error(`${typeName} not found in ${file} — update this test`);
    return [...decl[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/**
 * Members of a `const X = ['a', 'b'] as const;` array declared in source, for the
 * sets stated as values rather than as a union (`ISSUE_CODES`, whose union is
 * `typeof ISSUE_CODES[number]`).
 */
function constArrayMembers(file: string, name: string): string[] {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const decl = new RegExp(`const\\s+${name}\\s*(?::[^=]+)?=\\s*\\[([^\\]]*)\\]`).exec(text);
    if (!decl) throw new Error(`${name} not found in ${file} — update this test`);
    return [...decl[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** Members of an enum declared in `prisma/schema.prisma`. */
function prismaEnumMembers(name: string): string[] {
    const text = fs.readFileSync(path.join(ROOT, 'prisma', 'schema.prisma'), 'utf8');
    const decl = new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`).exec(text);
    if (!decl) throw new Error(`enum ${name} not found in prisma/schema.prisma — update this test`);
    return decl[1]
        .split('\n')
        .map((line) => line.replace(/\/\/.*$/, '').trim())
        .filter(Boolean);
}

/**
 * The member names a computed group defines, for a group prefix that ends in
 * either a dot (`audioFailure.`) or an underscore (`adminBodyType_`). Anything
 * below the member — `clients.<id>.title` — belongs to the member, not to it.
 */
function memberLeaves(catalog: Record<string, unknown>, group: string): string[] {
    const members = flatten(catalog)
        .filter((leaf) => leaf.startsWith(group))
        .map((leaf) => leaf.slice(group.length).split('.')[0]);
    return [...new Set(members)];
}

// `const t = useTranslations('ns')` / `const t = await getTranslations({ locale, namespace: 'ns' })`
const BINDING = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\s*\(([^;]{0,200}?)\)/g;
const NAMESPACE_ARG = /^\s*['"]([^'"]+)['"]|namespace:\s*['"]([^'"]+)['"]/;

// `const [t, tAccount] = await Promise.all([getTranslations('A'), getTranslations('B')])`
// — the server pages bind several translators at once, and the names sit in the
// array pattern rather than next to the call that supplies them.
const DESTRUCTURED = /(?:const|let)\s*\[([^\]]*)\]\s*=\s*await\s+Promise\.all\(\s*\[([\s\S]{0,800}?)\]\s*\)/g;
const TRANSLATOR_CALL = /^(?:await\s+)?(?:useTranslations|getTranslations)\s*\(([\s\S]*)\)$/;

// `@translationNamespace Subject` on a helper that takes the translator as its
// `t` parameter. The helper has no binding of its own, so the tag is the only
// statement of the namespace its callers must supply.
//
// A tag may name several namespaces, and then the key has to exist under every
// one of them. No tag needs that today, and one needing it is worth a second
// look: it says one string is being kept in two places because two callers
// scope the same helper differently. `formatDateRange` read that way until its
// copy moved to `Common`.
const ANNOTATION = /@translationNamespace[ \t]+([A-Za-z0-9_.][A-Za-z0-9_. \t]*)/g;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Split on commas that are not inside brackets, so nested calls stay whole. */
function splitTopLevel(source: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        else if (c === ',' && depth === 0) {
            parts.push(source.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(source.slice(start));
    return parts.map((part) => part.trim());
}

/** `raw` is a `t.raw` call: the one call that may read a group of messages and not one message. */
type Reference = { location: string; key: string; raw?: boolean };

// `authorityKey('key', city)` with a literal key, wherever it is written.
const AUTHORITY_KEY_CALL = /\bauthorityKey\s*\(\s*(['"])((?:[^'"\\]|\\.)*)\1/g;
const AUTHORITY_KEY_SOURCE = path.join('src', 'lib', 'utils', 'authority.ts');

function collectReferences(): {
    refs: Reference[];
    groups: Reference[];
    skipped: number;
    authorityCalls: { written: string[]; read: string[] };
} {
    const refs: Reference[] = [];
    const groups: Reference[] = [];
    let skipped = 0;
    const authorityTypes = prismaEnumMembers('AuthorityType');
    // Every authorityKey call in the source, and the ones the scan attributed
    // to a translator. The two lists must be equal: a key kept in a variable
    // and passed to `t` later is a reference the scan cannot see.
    const authorityCalls = { written: [] as string[], read: [] as string[] };

    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
        const text = fs.readFileSync(file, 'utf8');
        const lineOf = (index: number) => `${path.relative(ROOT, file)}:${text.slice(0, index).split('\n').length}`;
        if (path.relative(ROOT, file) !== AUTHORITY_KEY_SOURCE) {
            for (const call of text.matchAll(AUTHORITY_KEY_CALL)) authorityCalls.written.push(lineOf(call.index!));
        }
        if (!text.includes('Translations') && !text.includes('@translationNamespace')) continue;

        const bindings = [...text.matchAll(BINDING)].map((m) => {
            const ns = NAMESPACE_ARG.exec(m[2] ?? '');
            const namespace = ns ? (ns[1] ?? ns[2]) : null;
            return { name: m[1], namespaces: namespace ? [namespace] : [], at: m.index! };
        });
        for (const annotation of text.matchAll(ANNOTATION)) {
            bindings.push({ name: 't', namespaces: annotation[1].trim().split(/[ \t]+/), at: annotation.index! });
        }
        for (const destructuring of text.matchAll(DESTRUCTURED)) {
            const names = splitTopLevel(destructuring[1]);
            splitTopLevel(destructuring[2]).forEach((element, i) => {
                const call = TRANSLATOR_CALL.exec(element);
                const name = names[i];
                if (!call || !name || !IDENTIFIER.test(name)) return;
                const ns = NAMESPACE_ARG.exec(call[1]);
                const namespace = ns ? (ns[1] ?? ns[2]) : null;
                bindings.push({ name, namespaces: namespace ? [namespace] : [], at: destructuring.index! });
            });
        }
        if (bindings.length === 0) continue;
        bindings.sort((a, b) => a.at - b.at);

        for (const name of new Set(bindings.map((b) => b.name))) {
            const own = bindings.filter((b) => b.name === name);
            // t('key'), t.raw('key'), t.rich('key'), t.markup('key') — but not t.has('key'),
            // which is the deliberate "might not exist" escape hatch.
            const calls = new RegExp(
                `\\b${name}(?:\\.(raw|rich|markup))?\\s*\\(\\s*(['"\`])((?:[^'"\`\\\\]|\\\\.)*)\\2`,
                'g',
            );
            for (const call of text.matchAll(calls)) {
                // Nearest preceding binding, so several components in one file each
                // resolve to their own namespace. When the name is bound exactly once,
                // position stops carrying information: helpers and sub-components that
                // take the translator as a parameter are declared above the single
                // binding that feeds them.
                const binding =
                    own.filter((b) => b.at < call.index!).pop() ?? (own.length === 1 ? own[0] : null);
                // A namespace assembled at runtime leaves nothing to resolve against.
                if (!binding?.namespaces.length) { skipped++; continue; }
                const key = call[3];
                if (key === '') { skipped++; continue; }
                const location = lineOf(call.index!);
                const interpolated = key.indexOf('${');
                if (interpolated !== -1) {
                    // `t(`audioFailure.${reason}`)` — the leaf is only known at
                    // runtime, but the group it lives under is not. Checking the
                    // prefix catches the group being renamed or dropped wholesale,
                    // which is the failure a static scan can still see. Members are
                    // covered by the union checks below.
                    // `t(`${field}.label`)` on a translator bound to one specific
                    // namespace is the same shape with the group in the binding:
                    // the namespace is the group. Only a translator bound at the
                    // root, or to nothing, leaves no group to check.
                    const prefix = key.slice(0, interpolated);
                    const attributable = prefix ? binding.namespaces : binding.namespaces.filter((ns) => ns.includes('.'));
                    if (attributable.length) for (const ns of attributable) groups.push({ location, key: `${ns}.${prefix}` });
                    else skipped++;
                    continue;
                }
                for (const ns of binding.namespaces) refs.push({ location, key: `${ns}.${key}`, raw: call[1] === 'raw' });
            }

            // t(authorityKey('key', city)): one reference for each kind of authority.
            const authorityKeyCalls = new RegExp(
                `\\b${name}(?:\\.(?:raw|rich|markup))?\\s*\\(\\s*(?=${AUTHORITY_KEY_CALL.source})`,
                'g',
            );
            for (const call of text.matchAll(authorityKeyCalls)) {
                const inner = new RegExp(AUTHORITY_KEY_CALL.source, 'y');
                inner.lastIndex = call.index! + call[0].length;
                const key = inner.exec(text)![2];
                const binding =
                    own.filter((b) => b.at < call.index!).pop() ?? (own.length === 1 ? own[0] : null);
                if (!binding?.namespaces.length) { skipped++; continue; }
                const location = lineOf(call.index! + call[0].length);
                const raw = /\.raw\s*\(\s*$/.test(call[0]);
                authorityCalls.read.push(location);
                for (const ns of binding.namespaces) {
                    for (const authorityType of authorityTypes) refs.push({ location, key: `${ns}.${key}.${authorityType}`, raw });
                }
            }
        }
    }
    return { refs, groups, skipped, authorityCalls };
}

type MemberSource = { file?: string; type?: string; prismaEnum?: string; constArray?: string };

/**
 * Every computed group the scan finds. `members` names the type that supplies
 * the leaves, so a member added without its copy fails the test instead of
 * rendering a dotted path. `why` records the groups where no type states the
 * set, so the omission is a decision on the record rather than an oversight.
 */
const COMPUTED_GROUPS: { group: string; members?: MemberSource; why?: string }[] = [
    {
        group: 'admin.adminActions.export.audioFailure.',
        members: { file: 'src/lib/export/meetings.tsx', type: 'AudioExportFailure' },
    },
    {
        group: 'admin.machineAccounts.grantType.',
        members: { file: 'src/lib/db/adminEntities.ts', type: 'AdminEntityType' },
    },
    { group: 'admin.machineAccounts.grantRole.', members: { prismaEnum: 'GrantRole' } },
    { group: 'admin.taskStatus.cancelErrors.', members: { file: 'src/lib/tasks/cancelTask.ts', type: 'CancelTaskRefusal' } },
    { group: 'team.role.', members: { prismaEnum: 'GrantRole' } },
    { group: 'team.roleHint.', members: { prismaEnum: 'GrantRole' } },
    { group: 'team.scopeKind.', members: { file: 'src/lib/db/adminEntities.ts', type: 'AdminEntityType' } },
    { group: 'team.errors.', members: { file: 'src/lib/zod-schemas/user.ts', constArray: 'GRANT_ERROR_CODES' } },
    {
        group: 'notificationOutcome.phase.',
        members: { file: 'packages/ui/src/lib/meeting-news.ts', type: 'MeetingNewsPhase' },
    },
    {
        group: 'notificationOutcome.reason.',
        why: 'a NotificationSkipReason (src/lib/notifications/freshness.ts), built from NewsDisposition, so no literal union states the set',
    },
    {
        group: 'admin.decisionsOverview.state.',
        members: { file: 'src/lib/db/decisionHealthState.ts', type: 'CityState' },
    },
    {
        group: 'admin.decisionsOverview.bandLabel.',
        members: { file: 'src/lib/db/decisionHealthDerive.ts', type: 'CoverageBand' },
    },
    {
        group: 'admin.decisionsOverview.bandCount.',
        members: { file: 'src/lib/db/decisionHealthDerive.ts', type: 'CoverageBand' },
    },
    {
        group: 'admin.decisionsOverview.bandExplain.',
        members: { file: 'src/lib/db/decisionHealthDerive.ts', type: 'CoverageBand' },
    },
    {
        group: 'admin.decisionsOverview.bandCause.',
        members: { file: 'src/lib/db/decisionHealthDerive.ts', constArray: 'UNMATCHED_CAUSES' },
    },
    {
        group: 'CityForm.boundaryError_',
        members: { file: 'src/lib/utils/geojson.ts', type: 'BoundaryParseError' },
    },
    { group: 'Common.adminBodyType_', members: { prismaEnum: 'AdministrativeBodyType' } },
    { group: 'Common.regionBodyType_', members: { file: 'src/lib/utils/authority.ts', constArray: 'REGION_BODY_TYPES' } },
    { group: 'Common.regionBodyTypeOne_', members: { file: 'src/lib/utils/authority.ts', constArray: 'REGION_BODY_TYPES' } },
    { group: 'editing.speakerHints.status.', members: { file: 'src/lib/speakerIdentifications.ts', type: 'SpeakerIdentificationsStatus' } },
    { group: 'AddMeetingForm.administrativeBodyType.', members: { prismaEnum: 'AdministrativeBodyType' } },
    { group: 'AddMeetingForm.kindOptions.', members: { prismaEnum: 'MeetingKind' } },
    { group: 'AddMeetingForm.formatOptions.', members: { prismaEnum: 'MeetingFormat' } },
    { group: 'AddMeetingForm.scheduleStatusOptions.', members: { prismaEnum: 'MeetingScheduleStatus' } },
    { group: 'AdministrativeBodiesList.types.', members: { prismaEnum: 'AdministrativeBodyType' } },
    { group: 'AdministrativeBodiesList.documentSends.documents.', members: { prismaEnum: 'DocumentKind' } },
    { group: 'AdministrativeBodiesList.documentSends.builtInTemplate.', members: { prismaEnum: 'DocumentKind' } },
    { group: 'admin.documentTemplates.kinds.', members: { prismaEnum: 'DocumentKind' } },
    { group: 'admin.documentTemplates.layouts.', members: { file: 'src/lib/documents/layouts.ts', constArray: 'LAYOUT_NAMES' } },
    { group: 'admin.documentTemplates.layoutDescriptions.', members: { file: 'src/lib/documents/layouts.ts', constArray: 'LAYOUT_NAMES' } },
    {
        group: 'admin.documentTemplates.refusals.',
        members: { file: 'src/lib/actions/documentTemplates.ts', type: 'TemplateRefusalReason' },
    },
    {
        group: 'admin.MinutesFixedSentences.values.',
        members: { file: 'src/lib/minutes/types.ts', type: 'MissingValue' },
    },
    { group: 'reviews.completeDialog.automatic.', why: 'only the documents the review sends on its own (AUTOMATIC_DOCUMENTS in src/lib/documents/readiness.ts); the transcript has its own checkbox' },
    { group: 'meetingStage.label.', members: { file: 'src/lib/meetingPresentation.ts', constArray: 'PRESENTATION_KEYS' } },
    { group: 'meetingStage.facts.format.', why: 'only remote and hybrid: the formats that the facts row names (meeting page)' },
    { group: 'meetingStage.rows.', why: 'the leaf is a PendingKind with processing folded into review (SubjectRow)' },
    { group: 'meetingStage.subject.', why: 'two leaves: the piece (summary, statements) and a PendingKind with processing folded into before (PendingNote)' },

    {
        group: 'Subject.categories.',
        why: 'every member is also written as a literal key in the same file, so the key check covers them',
    },
    {
        group: 'Subject.topicImportance.',
        why: 'the column is a plain String? in the Prisma schema; the values live in a comment',
    },
    {
        group: 'Subject.proximityImportance.',
        why: 'the column is a plain String? in the Prisma schema; the values live in a comment',
    },
    {
        group: 'signup.issues.',
        members: { file: 'src/components/signup/signup-shared.ts', type: 'SignupIssue' },
    },
    {
        group: 'signup.errors.',
        why: "saveErrorKey maps the save actions' string codes; no type states the set, and the group also holds the literal signIn leaf",
    },
    {
        group: 'phoneVerification.errors.',
        why: 'KNOWN_ERRORS in PhoneCodeForm names the codes with copy of their own and folds every other code into generic',
    },
    {
        group: 'reviews.completeDialog.runSummarize.unavailable.',
        why: "SummarizeAvailability has three members, but the branch runs only when it is not 'available', so the catalog holds two on purpose",
    },

    // The leaf comes from a const array declared beside the call, not from a
    // type. Adding an entry without its copy stays possible; it shows up in the
    // same diff as the array.
    { group: 'about.demos.subject.contributionTexts.', why: 'const array in the component' },
    { group: 'about.demos.subject.parties.', why: 'const array in the component' },
    { group: 'about.demos.subject.people.', why: 'const array in the component' },
    { group: 'about.openness.features.', why: 'const array in the component' },
    { group: 'about.proof.items.', why: 'const array in the component' },
    { group: 'about.hero.audiences.', members: { file: 'src/components/about/config.ts', type: 'HeroAudienceId' } },
    { group: 'about.residents.features.', members: { file: 'src/components/about/config.ts', type: 'ResidentFeatureId' } },
    { group: 'about.services.features.', members: { file: 'src/components/about/config.ts', type: 'ServiceFeatureId' } },
    { group: 'about.story.meetings.', members: { file: 'src/components/about/stories/index.ts', type: 'StoryId' } },
    { group: 'about.process.steps.', members: { file: 'src/components/about/config.ts', type: 'ProcessStepId' } },
    { group: 'about.pilot.points.', members: { file: 'src/components/about/config.ts', type: 'PilotPointId' } },
    {
        group: 'about.hero.pilot.',
        why: 'keyed by realm, but only the pending realms have a pilot line: greece is active and never renders it',
    },
    {
        group: 'about.pilot.title.',
        why: 'keyed by realm, but only the pending realms have a pilot band: greece is active and never renders it',
    },
    { group: 'about.team.members.', why: 'const array in the component' },
    { group: 'about.team.roadmap.items.', why: 'const array in the component' },
    { group: 'admin.adminActions.forms.forceDescription.', why: 'const array in the component' },
    {
        group: 'admin.conventions.',
        why: 'keyed by CONVENTION_FIELDS and CONVENTION_FLAGS, two const declarations; the form and rail tests render every member',
    },
    {
        group: 'admin.decisionsPage.sheet.',
        why: "keyed by the sheet's inline 'view' | 'reassign' prop, joined to a suffix (`${action}Title`): the group also holds the buttons",
    },
    {
        group: 'admin.decisionsPage.entry.vote.',
        members: { file: 'src/lib/zod-schemas/meetingEntry.ts', constArray: 'ENTERED_VOTES' },
    },
    {
        group: 'decisionsTable.docx.result.',
        why: 'a ResultKey other than `withdrawn` (src/lib/utils/decisionResult.ts): a withdrawn row prints the withdrawal label of its register',
    },
    {
        group: 'decisionsTable.docx.named.',
        why: 'a NamedVote (src/lib/decisionsTable/namedVotes.ts): a VoteType other than FOR, so no literal union states the set',
    },
    {
        group: 'admin.decisionsPage.entry.outcome.',
        members: { file: 'src/components/meetings/decisions/entry/picks.ts', constArray: 'ENTRY_OUTCOMES' },
    },
    {
        group: 'admin.decisionsPage.entry.outcomeHint.',
        members: { file: 'src/components/meetings/decisions/entry/picks.ts', constArray: 'ENTRY_OUTCOMES' },
    },
    {
        group: 'admin.decisionsPage.entry.errors.',
        members: { file: 'src/lib/db/meetingEntry.ts', type: 'MeetingEntryErrorCode' },
    },
    {
        group: 'admin.decisionsPage.issues.codes.',
        members: { file: 'src/lib/derivation/types.ts', constArray: 'ISSUE_CODES' },
    },
    {
        group: 'admin.decisionsPage.issues.messages.',
        members: { file: 'src/lib/derivation/types.ts', constArray: 'ISSUE_CODES' },
    },
    {
        group: 'admin.decisionsPage.issues.severity.',
        members: { file: 'src/lib/derivation/issueCatalogue.ts', type: 'IssueSeverity' },
    },
    {
        group: 'admin.decisionsPage.issues.person.',
        members: { file: 'src/lib/derivation/issueText.ts', type: 'IssuePersonKind' },
    },
    {
        group: 'admin.decisionsPage.issues.raisedIn.',
        members: { file: 'src/lib/derivation/issueCatalogue.ts', constArray: 'DERIVATION_STAGES' },
    },
    {
        group: 'admin.decisionsPage.derivation.stages.',
        members: { file: 'src/lib/derivation/issueCatalogue.ts', constArray: 'DERIVATION_STAGES' },
    },
    {
        group: 'admin.decisionsPage.derivation.lineKinds.',
        why: 'keyed by LINE_KINDS in DerivationDialog.tsx, but the group also holds the literal title and intro; DerivationDialog.test.tsx renders every member in each locale',
    },
    {
        group: 'admin.decisionsPage.derivation.minutes.',
        why: 'keyed by MINUTES_PARTS in DerivationDialog.tsx, but the group also holds the literal title and intro; DerivationDialog.test.tsx renders every member in each locale',
    },
    {
        // The leaf below the stage is the code, and which codes a stage lists
        // is ISSUE_STAGES' business — `DerivationDialog.test.tsx` checks every
        // (stage, code) pair in every locale, and renders the dialog in each.
        group: 'admin.decisionsPage.derivation.why.',
        members: { file: 'src/lib/derivation/issueCatalogue.ts', constArray: 'DERIVATION_STAGES' },
    },
    {
        group: 'admin.decisionsOverview.conflict.',
        why: 'ConflictResolutionOutcome supplies the toast leaves, but the group also holds literal panel copy',
    },
    {
        group: 'admin.decisionsOverview.filters.',
        why: 'the computed leaf is `${filter}Desc`; the filter ids are a const array in the component',
    },
    { group: 'admin.decisionsOverview.hero.', why: 'const array in the component' },
    {
        group: 'admin.decisionsOverview.missing.',
        why: 'UnplaceableKind supplies the kinds, but the group also holds the literal hint leaf',
    },
    { group: 'highlights.sections.', why: 'const array in the component' },
    { group: 'landingV2.bodyType.', why: 'const array in the component' },
    { group: 'landingV2.dateRange.', why: 'const array in the component' },
    { group: 'landingV2.dateRangeMenu.', why: 'const array in the component' },
    { group: 'landingV2.nav.', why: 'const array in the component' },
    { group: 'mcp.clients.', why: 'const array in the component' },
    { group: 'mcp.examples.', why: 'const array in the component' },
    { group: 'reviews.completeDialog.toasts.followUpFailed.actions.', why: 'const array in the component' },
];

describe('message keys referenced by the code', () => {
    const { refs, groups, skipped, authorityCalls } = collectReferences();
    const catalog = loadCatalog(REFERENCE_LOCALE);

    it('finds the call sites at all (guards the scan against silently matching nothing)', () => {
        expect(refs.length).toBeGreaterThan(1500);
        // Calls the scan reads but cannot attribute. The count is 12 today, all of
        // them on a translator whose namespace is built at runtime. A cap
        // proportional to `refs` never bites: it would let every call in a large
        // file go quiet without a word. An absolute one names what regressed —
        // binding `t` a second time in `og/route.tsx`, for one, would put its 21
        // keys back out of reach and fail here.
        expect(skipped).toBeLessThan(25);
    });

    it(`every key a t() call asks for exists in messages/${REFERENCE_LOCALE}`, () => {
        const missing = refs
            .filter((r) => !hasKey(catalog, r.key))
            .map((r) => `${r.key} (${r.location})`);
        expect([...new Set(missing)].sort()).toEqual([]);
    });

    it('every key a t() call renders is one message, not a group of messages', () => {
        // A message that becomes a pair ({ municipality, region }) keeps its key.
        // A `t('key')` that still asks for the old leaf then finds an object:
        // next-intl logs an error and renders the dotted path. Only `t.raw`
        // may read a group.
        const groupsRead = refs
            .filter((r) => !r.raw && typeof resolve(catalog, r.key) === 'object')
            .map((r) => `${r.key} (${r.location})`);
        expect([...new Set(groupsRead)].sort()).toEqual([]);
    });

    it('reads every authorityKey call as a reference', () => {
        // A call the scan does not attribute is a pair of leaves nothing checks.
        // Write the call inside the translator call: t(authorityKey('key', city)).
        expect(authorityCalls.written.length).toBeGreaterThan(20);
        expect(authorityCalls.read.sort()).toEqual(authorityCalls.written.sort());
    });

    it('every computed key has a prefix some real key starts with', () => {
        // Two shapes in use: a nested group (`audioFailure.${reason}`) and a flat
        // underscore family (`adminBodyType_${type}`). Matching the prefix against
        // flattened leaf paths covers both without assuming a separator.
        const leaves = flatten(catalog);
        const missing = groups
            .filter((g) => !leaves.some((leaf) => leaf.startsWith(g.key)))
            .map((g) => `${g.key}… (${g.location})`);
        expect([...new Set(missing)].sort()).toEqual([]);
    });
    /**
     * The prefix check above says the group exists. It says nothing about the
     * members, and a member is what actually renders. Every group the scan
     * finds therefore has to appear in COMPUTED_GROUPS, either with the type
     * that supplies its members or with a reason it needs no member check.
     * A new `t(`group.${x}`)` fails here until someone decides which it is.
     */
    it('every computed group is registered in COMPUTED_GROUPS', () => {
        const registered = new Set(COMPUTED_GROUPS.map((g) => g.group));
        const found = [...new Set(groups.map((g) => g.key))];
        expect(found.filter((g) => !registered.has(g)).sort()).toEqual([]);
    });

    it('no registration outlives the call site it describes', () => {
        const found = new Set(groups.map((g) => g.key));
        expect(COMPUTED_GROUPS.map((g) => g.group).filter((g) => !found.has(g)).sort()).toEqual([]);
    });

    describe.each(COMPUTED_GROUPS.filter((g) => g.members))('$group', ({ group, members }) => {
        it('has copy for every member the type declares', () => {
            const declared = members!.prismaEnum
                ? prismaEnumMembers(members!.prismaEnum)
                : members!.constArray
                    ? constArrayMembers(members!.file!, members!.constArray)
                    : unionMembers(members!.file!, members!.type!);
            expect(memberLeaves(catalog, group).sort()).toEqual([...declared].sort());
        });
    });
});
