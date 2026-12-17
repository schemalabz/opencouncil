import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { CoverageStrip, SurplusMark } from '../CoverageStrip';
import { bandCauses, emptyCoverage, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
import { catalogText } from '@/i18n/catalogText';
import el from '../../../../../messages/el/admin.json';
import en from '../../../../../messages/en/admin.json';
import fr from '../../../../../messages/fr/admin.json';
import sr from '../../../../../messages/sr/admin.json';

// overview.test.tsx fakes next-intl, so it cannot see the words of a message.
// These tests render the real catalogs.

const CATALOGS = { el, en };

const record: CoverageMeasures = {
    ...emptyCoverage(),
    meetings: 2, polledMeetings: 2,
    eligibleSubjects: 10, linkedSubjects: 6, contentLinks: 6,
    unmatchedTaxonomy: { notProcessed: 1, candidatesUnmatched: 3, duplicateSubject: 0, nothingFetched: 0 },
};

async function ourGapCauseLines(locale: keyof typeof CATALOGS) {
    const t = catalogText({ messages: CATALOGS[locale], namespace: 'decisionsOverview', locale });
    render(
        <NextIntlClientProvider locale={locale} messages={{ admin: CATALOGS[locale] } as AbstractIntlMessages}>
            <CoverageStrip coverage={record} />
        </NextIntlClientProvider>,
    );
    fireEvent.focus(screen.getByRole('img'));
    const [ourGap] = await screen.findAllByText(t('bandCount.ourGap', { count: 4 }));
    return [...(ourGap.closest('li')?.querySelectorAll('li') ?? [])].map(li => li.textContent);
}

describe('CoverageStrip cause lines count subjects', () => {
    test('en', async () => {
        const lines = await ourGapCauseLines('en');
        expect(lines).toHaveLength(3);
        expect(lines).toContainEqual(expect.stringMatching(/^0 subjects\b/));
        expect(lines).toContainEqual(expect.stringMatching(/^1 subject\b(?!s)/));
        expect(lines).toContainEqual(expect.stringMatching(/^3 subjects\b/));
    });

    test('el', async () => {
        const lines = await ourGapCauseLines('el');
        expect(lines).toHaveLength(3);
        expect(lines).toContainEqual(expect.stringMatching(/^0 θέματα/));
        expect(lines).toContainEqual(expect.stringMatching(/^1 θέμα(?!τα)/));
        expect(lines).toContainEqual(expect.stringMatching(/^3 θέματα/));
    });
});

// The hero legend shows the prose of our gap with no cause lines, so the
// prose names the causes in the words and the order of the cause lines.
test.each(Object.keys(CATALOGS) as (keyof typeof CATALOGS)[])(
    '%s: the prose of our gap names its causes as the cause lines do',
    locale => {
        const t = catalogText({ messages: CATALOGS[locale], namespace: 'decisionsOverview', locale });
        const prose = t('bandExplain.ourGap');
        // A cause line is "<count> <subjects>: <clause>".
        const clauses = bandCauses('ourGap').map(cause => t(`bandCause.${cause}`, { count: 2 }).split(': ')[1]);
        for (const clause of clauses) expect(prose).toContain(clause);
        const positions = clauses.map(clause => prose.indexOf(clause));
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
    },
);

// A band of 1 subject: the count and the label come from one message, so the
// label takes the singular form where the language has one.
const ONE_PER_BAND: CoverageMeasures = {
    ...emptyCoverage(),
    meetings: 1, polledMeetings: 1,
    eligibleSubjects: 4, linkedSubjects: 2, contentLinks: 1,
    unmatchedTaxonomy: { notProcessed: 1, candidatesUnmatched: 0, duplicateSubject: 0, nothingFetched: 1 },
};

const ALL_CATALOGS = { el, en, fr, sr };

function barLabel(locale: keyof typeof ALL_CATALOGS) {
    render(
        <NextIntlClientProvider locale={locale} messages={{ admin: ALL_CATALOGS[locale] } as AbstractIntlMessages}>
            <CoverageStrip coverage={ONE_PER_BAND} />
        </NextIntlClientProvider>,
    );
    return screen.getByRole('img').getAttribute('aria-label');
}

test.each([
    ['en', '1 matched, read · 1 matched, not read yet · 1 unmatched — ours to fix · 1 no act found'],
    ['el', '1 συνδεδεμένο, διαβασμένο · 1 συνδεδεμένο, χωρίς ανάγνωση · 1 ασύνδετο — εκκρεμεί από εμάς · 1 δεν βρέθηκε πράξη'],
    ['fr', '1 liée, lue · 1 liée, non lue · 1 non liée — de notre côté · 1 aucun acte trouvé'],
    ['sr', '1 повезана, прочитана · 1 повезана, није прочитана · 1 неповезана — на нама је · 1 акт није пронађен'],
] as const)('%s: a band of 1 subject reads in the singular', (locale, label) => {
    expect(barLabel(locale)).toBe(label);
});

test('the tooltip head of a band has the count and the singular label', async () => {
    render(
        <NextIntlClientProvider locale="el" messages={{ admin: el } as AbstractIntlMessages}>
            <CoverageStrip coverage={ONE_PER_BAND} />
        </NextIntlClientProvider>,
    );
    fireEvent.focus(screen.getByRole('img'));
    expect((await screen.findAllByText('1 ασύνδετο — εκκρεμεί από εμάς')).length).toBeGreaterThan(0);
});

test.each([
    ['en', '2 more read decisions that suggest no subject than subjects without a decision.'],
    ['el', '2 διαβασμένες αποφάσεις χωρίς προτεινόμενο θέμα παραπάνω από τα θέματα χωρίς απόφαση.'],
    ['fr', '2 décisions lues qui ne suggèrent aucun sujet de plus que les sujets sans décision.'],
    ['sr', '2 прочитане одлуке без предложене теме више него тема без одлуке.'],
] as const)('%s: the +N tooltip names read documents that suggest no subject', (locale, start) => {
    render(
        <NextIntlClientProvider locale={locale} messages={{ admin: ALL_CATALOGS[locale] } as AbstractIntlMessages}>
            <SurplusMark surplus={2} />
        </NextIntlClientProvider>,
    );
    expect(screen.getByRole('button').textContent).toContain(start);
});
