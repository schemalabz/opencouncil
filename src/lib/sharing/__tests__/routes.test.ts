jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn().mockResolvedValue('greece'), getMetadataBaseFromRequest: jest.fn().mockResolvedValue('https://pr-123.opencouncil.dev'), getRealmBaseUrlFromRequest: jest.fn().mockResolvedValue('https://opencouncil.gr') }));
jest.mock('next-intl/server', () => ({ getLocale: jest.fn().mockResolvedValue('el'), getTranslations: jest.fn().mockResolvedValue((key: string, values?: { count: number }) => values ? `${key}:${values.count}` : key) }));
jest.mock('@/lib/sharing/excerpts', () => ({ getPublicExcerpt: jest.fn() }));
jest.mock('@/lib/sharing/contributions', () => ({ getPublicContribution: jest.fn() }));
jest.mock('@/components/sharing/SharePageShell', () => ({ ShareUnavailable: jest.fn() }));
// The routes read the image inside the render slot; the mock hands back empty bytes and the headers it was given.
jest.mock('next/og', () => ({ ImageResponse: jest.fn().mockImplementation((element, options) => ({ element, options, headers: new Headers(options?.headers), arrayBuffer: async () => new ArrayBuffer(0) })) }));
jest.mock('@/lib/og/serverAssets', () => ({ OG_FONTS: [], LOGO_BLACK_DATA_URI: '' }));
// The illustration loader reads the environment and the bucket; the images under test carry no pictures.
jest.mock('@/lib/og/illustration', () => ({ ILLUSTRATION_BOX: { hero: {}, tile: {}, band: {} }, getSubjectIllustrationData: jest.fn().mockResolvedValue(null), getSubjectIllustrations: jest.fn().mockResolvedValue(new Map()) }));
jest.mock('@/lib/og/portrait', () => ({ getPortraitData: jest.fn().mockResolvedValue(null) }));

jest.mock('next/navigation', () => ({ redirect: jest.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }), notFound: jest.fn(() => { throw new Error('NOT_FOUND'); }) }));
jest.mock('@/components/meetings/subject/subject', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/components/meetings/transcript/Transcript', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/components/meetings/current-time-button', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/components/analytics/SubjectReadTracker', () => ({ __esModule: true, default: jest.fn() }));
// The related-subjects section reaches the search core, and through it the environment; the page under test is not about it.
jest.mock('@/components/meetings/subject/RelatedSubjectsSection', () => ({ RelatedSubjectsSection: jest.fn() }));
jest.mock('@/components/meetings/subject/RelatedRecurrenceStrip', () => ({ RelatedRecurrenceStrip: jest.fn() }));
jest.mock('@/lib/getMeetingData', () => ({ getMeetingDataCached: jest.fn(), getSubjectFromMeetingCached: jest.fn() }));
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const mockRequest = { headers: new Headers({ 'user-agent': BROWSER }) };
jest.mock('next/headers', () => ({ headers: async () => mockRequest.headers }));
jest.mock('@/lib/seo/subjectStructuredData', () => ({ buildSubjectStructuredData: jest.fn(() => ({})), serializeStructuredData: jest.fn(() => '{}') }));

import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { getRealm } from '@/lib/realm.server';
import { getMeetingDataCached, getSubjectFromMeetingCached } from '@/lib/getMeetingData';
import Subject from '@/components/meetings/subject/subject';
import SubjectPage, { generateMetadata as subjectMetadata } from '@/app/[locale]/(city)/[cityId]/(meetings)/[meetingId]/subjects/[subjectId]/page';
import { getPublicExcerpt } from '@/lib/sharing/excerpts';
import { getPublicContribution } from '@/lib/sharing/contributions';
import ExcerptPage, { generateMetadata as legacyExcerptMetadata } from '@/app/[locale]/(sharing)/share/excerpt/page';
import { generateMetadata as transcriptMetadata } from '@/app/[locale]/(city)/[cityId]/(meetings)/[meetingId]/transcript/page';
import ContributionPage, { generateMetadata as contributionMetadata } from '@/app/[locale]/(sharing)/share/contribution/[contributionId]/page';
import { GET as excerptImage } from '@/app/api/og/excerpt/route';
import { GET as contributionImage } from '@/app/api/og/contribution/route';
import { serializeExcerptSelector, type ExcerptSelector } from '../excerptSelector';

const selector: ExcerptSelector = { cityId: 'city', meetingId: 'meeting', firstUtteranceId: 'u1', lastUtteranceId: 'u2', textLocale: 'el', digest: 'a'.repeat(64) };
const meeting = { id: 'meeting', cityId: 'city', name: 'Συνεδρίαση', name_en: 'Meeting', dateTime: new Date('2026-09-10'), administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council' }, city: { name: 'Αθήνα', name_en: 'Athens', timezone: 'Europe/Athens' } };
const runs = [{ id: 'u1', text: 'Λόγια Άννας', speakerName: 'Άννα', personId: 'p1', speakerTagId: 'tag1' }, { id: 'u2', text: 'Λόγια Νίκου', speakerName: 'Νίκος', personId: 'p2', speakerTagId: 'tag2' }];
const resolveExcerpt = getPublicExcerpt as jest.Mock;
const transcriptProps = (query: Record<string, string> = Object.fromEntries(serializeExcerptSelector(selector))) => ({ params: Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting' }), searchParams: Promise.resolve(query) });
const resolveContribution = getPublicContribution as jest.Mock;

describe('server-rendered social preview contracts', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        resolveExcerpt.mockResolvedValue({ status: 'ok', excerpt: { isReviewed: true, selector, runs, meeting, subject: { name: 'Πλατεία' } } });
        (getSubjectFromMeetingCached as jest.Mock).mockResolvedValue({ id: 'subject', name: 'Πλατεία', description: 'Public discussion.', contextCitationUrls: [] });
        (getMeetingDataCached as jest.Mock).mockResolvedValue({ meeting, city: meeting.city });
        resolveContribution.mockResolvedValue({ id: 'c1', text: '**Περίληψη**.', subject: { id: 'subject', name: 'Πλατεία' }, speakerName: 'Άννα', meeting, subjectUrl: '/en/city/meeting/subjects/subject?contribution=c1#contribution-c1' });
    });
    it('puts complete selection-specific image URLs in server metadata and preserves multi-speaker attribution', async () => {
        const metadata = await transcriptMetadata(transcriptProps());
        expect(metadata.title).toBe('excerpt · speakerCount:2');
        expect(metadata.description).toContain('«Λόγια Άννας»\n— Άννα');
        expect(metadata.description).toContain('«Λόγια Νίκου»\n— Νίκος');
        expect(metadata.openGraph?.images).toEqual([{ url: `https://pr-123.opencouncil.dev/api/og/excerpt?${serializeExcerptSelector(selector)}`, width: 1200, height: 630 }]);
        expect(metadata.openGraph).toMatchObject({ url: `https://pr-123.opencouncil.dev/city/meeting/transcript?${serializeExcerptSelector(selector)}` });
        expect(metadata.robots).toEqual({ index: false, follow: true });
    });
    it('reads the excerpt in the request realm and labels it in the page locale', async () => {
        (getRealm as jest.Mock).mockResolvedValueOnce('serbia');
        await transcriptMetadata(transcriptProps());
        expect(resolveExcerpt).toHaveBeenCalledWith(selector, 'serbia');
        expect(getTranslations).toHaveBeenCalledWith({ locale: 'en', namespace: 'sharing' });
        expect(getTranslations).not.toHaveBeenCalledWith(expect.objectContaining({ locale: selector.textLocale }));
    });
    it('bounds metadata for long passages while preserving each preview speaker', async () => {
        resolveExcerpt.mockResolvedValue({ status: 'ok', excerpt: { isReviewed: true, selector, meeting, runs: runs.map(run => ({ ...run, text: run.text.repeat(1000) })), subject: { name: 'Πλατεία' } } });
        const metadata = await transcriptMetadata(transcriptProps());
        expect(metadata.description!.length).toBeLessThanOrEqual(620);
        expect(metadata.description).toContain('…»\n— Άννα');
        expect(metadata.description).toContain('…»\n— Νίκος');
    });
    it('never puts changed or unavailable content into metadata', async () => {
        resolveExcerpt.mockResolvedValue({ status: 'source-changed' });
        // The transcript keeps the meeting preview of its layout; the old share page names the gap.
        expect(await transcriptMetadata(transcriptProps())).toEqual({ robots: { index: false, follow: true } });
        const legacy = await legacyExcerptMetadata({ params: Promise.resolve({ locale: 'en' }), searchParams: Promise.resolve(Object.fromEntries(serializeExcerptSelector(selector))) });
        expect(legacy).toMatchObject({ title: 'unavailableTitle', robots: { index: false, follow: false }, openGraph: { images: [] } });
        expect(legacy.description).toBeUndefined();
        resolveContribution.mockResolvedValue(null);
        const missing = await contributionMetadata({ params: Promise.resolve({ locale: 'en', contributionId: 'c1' }) });
        expect(missing.description).toBeUndefined();
        expect(missing.openGraph?.images).toEqual([]);
    });
    it('labels summaries and emits a contribution-specific image URL', async () => {
        const metadata = await contributionMetadata({ params: Promise.resolve({ locale: 'en', contributionId: 'c1' }) });
        expect(metadata.description).toBe('summary: Περίληψη.');
        expect(metadata.openGraph?.images).toEqual([{ url: 'https://pr-123.opencouncil.dev/api/og/contribution?id=c1&locale=en', width: 1200, height: 630 }]);
    });
    it('renders distinct named excerpt passages and a 1200×630 image with a short public cache', async () => {
        await excerptImage(new Request(`https://example.test/api/og/excerpt?${serializeExcerptSelector(selector)}`));
        const [element, options] = (ImageResponse as unknown as jest.Mock).mock.calls[0];
        expect(element.props.passages).toEqual([{ speakerName: 'Άννα', text: 'Λόγια Άννας' }, { speakerName: 'Νίκος', text: 'Λόγια Νίκου' }]);
        expect(element.props.context.text).toContain('Δημοτικό Συμβούλιο');
        expect(options).toMatchObject({ width: 1200, height: 630, headers: { 'Cache-Control': 'public, max-age=600' } });
    });
    it('localizes the city and the administrative body in the header chip, and keeps the date with the speaker', async () => {
        await contributionImage(new Request('https://example.test/api/og/contribution?id=c1&locale=en'));
        const [element] = (ImageResponse as unknown as jest.Mock).mock.calls[0];
        expect(element.props.context.text).toBe('Athens · Municipal Council');
        expect(element.props.attribution.name).toBe('Άννα');
        expect(element.props.attribution.detail).not.toContain('Municipal Council');
    });
    it('omits absent administrative bodies on either preview', async () => {
        const noBody = { ...meeting, administrativeBody: null };
        resolveExcerpt.mockResolvedValue({ status: 'ok', excerpt: { isReviewed: true, selector, runs, meeting: noBody, subject: { name: 'Πλατεία' } } });
        resolveContribution.mockResolvedValue({ id: 'c1', text: 'Περίληψη.', subject: { name: 'Πλατεία' }, speakerName: 'Άννα', meeting: noBody });
        await excerptImage(new Request(`https://example.test/api/og/excerpt?${serializeExcerptSelector(selector)}`));
        await contributionImage(new Request('https://example.test/api/og/contribution?id=c1&locale=en'));
        // The excerpt renders in the selector's locale and the contribution in the query's; neither names a body.
        for (const [element] of (ImageResponse as unknown as jest.Mock).mock.calls) expect(element.props.context.text).toMatch(/^(Αθήνα|Athens)$/);
    });
    it('carries the AI review warning in excerpt metadata and OG, then removes it after review', async () => {
        resolveExcerpt.mockResolvedValue({ status: 'ok', excerpt: { isReviewed: false, selector, runs, meeting, subject: { name: 'Πλατεία' } } });
        const metadata = await transcriptMetadata(transcriptProps());
        expect(metadata.description).toMatch(/^unreviewedNotice\n\n/);
        expect(metadata.description).toContain('«Λόγια Άννας»');
        await excerptImage(new Request(`https://example.test/api/og/excerpt?${serializeExcerptSelector(selector)}`));
        expect((ImageResponse as unknown as jest.Mock).mock.calls.at(-1)[0].props.warning).toBe('unreviewedLabel');
        resolveExcerpt.mockResolvedValue({ status: 'ok', excerpt: { isReviewed: true, selector, runs, meeting, subject: { name: 'Πλατεία' } } });
        expect((await transcriptMetadata(transcriptProps())).description).not.toContain('unreviewedNotice');
        await excerptImage(new Request(`https://example.test/api/og/excerpt?${serializeExcerptSelector(selector)}`));
        expect((ImageResponse as unknown as jest.Mock).mock.calls.at(-1)[0].props.warning).toBeUndefined();
        expect((ImageResponse as unknown as jest.Mock).mock.calls.at(-1)[0].props.label).toBe('excerpt');
    });
    it('uses neutral images without attribution for invalid/hidden sources', async () => {
        resolveExcerpt.mockResolvedValue({ status: 'unavailable' });
        await excerptImage(new Request(`https://example.test/api/og/excerpt?${serializeExcerptSelector(selector)}`));
        resolveContribution.mockResolvedValue(null);
        await contributionImage(new Request('https://example.test/api/og/contribution?id=c1&locale=en'));
        for (const [element, options] of (ImageResponse as unknown as jest.Mock).mock.calls) {
            expect(element.props.text).toBe('unavailableTitle');
            expect(element.props.attribution).toBeUndefined();
            expect(element.props.context).toBeUndefined();
            expect(options.headers['Cache-Control']).toBe('public, max-age=600');
        }
    });
    it('redirects legacy contribution links to their real subject', async () => {
        await expect(ContributionPage({ params: Promise.resolve({ locale: 'en', contributionId: 'c1' }) })).rejects.toThrow('REDIRECT:/en/city/meeting/subjects/subject?contribution=c1#contribution-c1');
    });

    it('redirects legacy excerpt links to the highlighted passage in the transcript with their campaign parameters', async () => {
        const props = { params: Promise.resolve({ locale: 'en' }), searchParams: Promise.resolve({ ...Object.fromEntries(serializeExcerptSelector(selector)), utm_source: 'news', t: '12', fbclid: 'X' }) };
        await expect(ExcerptPage(props)).rejects.toThrow(`REDIRECT:/city/meeting/transcript?${serializeExcerptSelector(selector)}&utm_source=news&fbclid=X`);
        resolveExcerpt.mockResolvedValue({ status: 'source-changed' });
        const page = await ExcerptPage({ ...props, searchParams: Promise.resolve(Object.fromEntries(serializeExcerptSelector(selector))) });
        expect(page.props).toMatchObject({ changed: true, meetingUrl: '/en/city/meeting' });
    });

    it('uses the shared excerpt preview on the transcript with its ordinary canonical', async () => {
        const metadata = await transcriptMetadata(transcriptProps({ ...Object.fromEntries(serializeExcerptSelector(selector)), t: '12' }));
        expect(metadata.title).toBe('excerpt · speakerCount:2');
        expect(metadata.openGraph?.images).toEqual([{ url: `https://pr-123.opencouncil.dev/api/og/excerpt?${serializeExcerptSelector(selector)}`, width: 1200, height: 630 }]);
        expect(metadata).not.toHaveProperty('alternates');
    });

    it.each(['meeting', 'city'])('ignores an excerpt from another %s in transcript metadata', async (mismatch) => {
        const params = Promise.resolve({ locale: 'en', cityId: mismatch === 'city' ? 'other' : 'city', meetingId: mismatch === 'meeting' ? 'other' : 'meeting' });
        expect(await transcriptMetadata({ params, searchParams: Promise.resolve(Object.fromEntries(serializeExcerptSelector(selector))) })).toEqual({ robots: { index: false, follow: true } });
        expect(resolveExcerpt).not.toHaveBeenCalled();
    });

    it('adds nothing to an ordinary transcript URL and keeps every URL that robots.txt opens out of the index', async () => {
        const params = Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting' });
        expect(await transcriptMetadata({ params, searchParams: Promise.resolve({ t: '12' }) })).toEqual({});
        expect(await transcriptMetadata({ params, searchParams: Promise.resolve({ cityId: 'city' }) })).toEqual({ robots: { index: false, follow: true } });
        resolveExcerpt.mockRejectedValue(new Error('pool timeout'));
        expect(await transcriptMetadata({ params, searchParams: Promise.resolve(Object.fromEntries(serializeExcerptSelector(selector))) })).toEqual({ robots: { index: false, follow: true } });
    });

    it('uses the selected contribution preview on the full subject with its ordinary canonical', async () => {
        const props = { params: Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting', subjectId: 'subject' }), searchParams: Promise.resolve({ contribution: 'c1' }) };
        const metadata = await subjectMetadata(props);
        expect(metadata.title).toBe('Άννα · Πλατεία');
        expect(metadata.openGraph?.images).toEqual([{ url: 'https://pr-123.opencouncil.dev/api/og/contribution?id=c1&locale=en', width: 1200, height: 630 }]);
        expect(metadata.alternates?.canonical).toBe('https://opencouncil.gr/city/meeting/subjects/subject');
        expect(metadata.openGraph?.url).toBe('https://opencouncil.gr/city/meeting/subjects/subject?contribution=c1');
        const page = await SubjectPage(props);
        expect(page.props.children.find((child: React.ReactElement) => child.type === Subject).props.highlightedContributionId).toBe('c1');
    });

    it('keeps a video timestamp in the og:url of a subject, and drops one that is not a number', async () => {
        const params = Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting', subjectId: 'subject' });
        resolveContribution.mockResolvedValue(null);
        const timed = await subjectMetadata({ params, searchParams: Promise.resolve({ t: '120' }) });
        expect(timed.openGraph?.url).toBe('https://opencouncil.gr/city/meeting/subjects/subject?t=120');
        expect(timed.alternates?.canonical).toBe('https://opencouncil.gr/city/meeting/subjects/subject');
        const junk = await subjectMetadata({ params, searchParams: Promise.resolve({ t: '<script>' }) });
        expect(junk.openGraph?.url).toBe('https://opencouncil.gr/city/meeting/subjects/subject');
    });

    it.each([
        ['a crawler', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }],
        ['a request that names no user agent', {}],
    ])('hands %s the subject without the related sections', async (_who, requestHeaders) => {
        const props = { params: Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting', subjectId: 'subject' }), searchParams: Promise.resolve({}) };
        const subjectProps = async () => (await SubjectPage(props)).props.children.find((child: React.ReactElement) => child.type === Subject).props;
        mockRequest.headers = new Headers({ 'user-agent': BROWSER });
        expect((await subjectProps()).related).toBeDefined();
        expect((await subjectProps()).relatedStrip).toBeDefined();
        mockRequest.headers = new Headers(requestHeaders);
        const automated = await subjectProps();
        mockRequest.headers = new Headers({ 'user-agent': BROWSER });
        expect(automated.related).toBeUndefined();
        expect(automated.relatedStrip).toBeUndefined();
    });

    it.each(['subject', 'meeting', 'city'])('ignores a contribution from another %s in subject metadata and highlighting', async (mismatch) => {
        resolveContribution.mockResolvedValue({ id: 'c1', subject: { id: mismatch === 'subject' ? 'other' : 'subject' }, meeting: { id: mismatch === 'meeting' ? 'other' : 'meeting', cityId: mismatch === 'city' ? 'other' : 'city' } });
        const props = { params: Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting', subjectId: 'subject' }), searchParams: Promise.resolve({ contribution: 'c1' }) };
        const metadata = await subjectMetadata(props);
        expect(metadata.title).toBe('Athens - Πλατεία | OpenCouncil');
        expect(metadata.openGraph?.images).toBeUndefined();
        const page = await SubjectPage(props);
        expect(page.props.children.find((child: React.ReactElement) => child.type === Subject).props.highlightedContributionId).toBeUndefined();
    });

    it('leaves missing/private or repeated contribution parameters on the ordinary subject', async () => {
        const params = Promise.resolve({ locale: 'en', cityId: 'city', meetingId: 'meeting', subjectId: 'subject' });
        resolveContribution.mockResolvedValue(null);
        expect((await subjectMetadata({ params, searchParams: Promise.resolve({ contribution: 'missing' }) })).openGraph?.images).toBeUndefined();
        resolveContribution.mockClear();
        await subjectMetadata({ params, searchParams: Promise.resolve({ contribution: ['c1', 'c2'] }) });
        expect(resolveContribution).not.toHaveBeenCalled();
    });

});
