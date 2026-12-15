import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { CoverageStrip } from '../CoverageStrip';
import { bandCauses, emptyCoverage, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
import { catalogText } from '@/i18n/catalogText';
import el from '../../../../../messages/el/admin.json';
import en from '../../../../../messages/en/admin.json';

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
    const [ourGap] = await screen.findAllByText(`4 ${t('bandLabel.ourGap')}`);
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
