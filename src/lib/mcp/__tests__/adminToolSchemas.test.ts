/** @jest-environment node */
// The schemas load without the write layer: no mock of Prisma, env.mjs or
// adminData is necessary here.
import { CONVENTION_FIELDS, CONVENTION_FLAGS } from '@/lib/decisionConventions';
import {
    createAdministrativeBodyToolInput,
    createMeetingToolInput,
    createOfferToolInput,
    createTopicsToolInput,
    linkDecisionToolInput,
    MAX_TOPICS_PER_CALL,
    startTaskToolInput,
    updateAdministrativeBodyToolInput,
    updateMeetingToolInput,
    updateOfferToolInput,
} from '@/lib/mcp/adminToolSchemas';
import * as z from 'zod';
import { administrativeBodySchema } from '@/lib/zod-schemas/administrativeBody';
import { cityPopulationSchema } from '@/lib/zod-schemas/cityPopulation';
import { meetingSchema } from '@/lib/zod-schemas/meeting';
import { createTopicSchema } from '@/lib/zod-schemas/topic';

const meeting = { cityId: 'chania' };

describe('the MCP meeting tools and the REST meeting routes', () => {
    it.each([
        '2026-10-05T18:00:00+03:00',
        '2026-10-05T18:00+03:00',
        '2026-10-05T15:00Z',
        '2026-10-05T18:00:00',
        '2026-10-05T18:00',
        '2026-02-31',
    ])('agree on the date %s', (date) => {
        const rest = meetingSchema.safeParse({ ...meeting, date }).success;
        expect(createMeetingToolInput.safeParse({ ...meeting, dateTime: date }).success).toBe(rest);
        expect(updateMeetingToolInput.safeParse({ cityId: 'chania', meetingId: 'm1', dateTime: date }).success).toBe(rest);
    });

    // A meeting has a start time. REST keeps the date-only value that it took
    // before zod 4; the tools refuse it, because the write reads it as UTC midnight.
    it('refuses a date-only value on MCP and keeps it on REST', () => {
        expect(meetingSchema.safeParse({ ...meeting, date: '2026-10-05' }).success).toBe(true);
        for (const result of [
            createMeetingToolInput.safeParse({ ...meeting, dateTime: '2026-10-05' }),
            updateMeetingToolInput.safeParse({ cityId: 'chania', meetingId: 'm1', dateTime: '2026-10-05' }),
        ]) {
            expect(result.success).toBe(false);
            expect(result.error?.issues[0]?.message)
                .toBe('dateTime needs a date, a time and a UTC offset, e.g. 2026-11-05T18:00+02:00');
        }
    });

    it.each(['javascript:alert(1)', 'ftp://example.com/a.pdf'])('both refuse the link %s', (url) => {
        expect(meetingSchema.safeParse({ ...meeting, date: '2026-10-05', youtubeUrl: url }).success).toBe(false);
        expect(createMeetingToolInput.safeParse({ ...meeting, dateTime: '2026-10-05T18:00+03:00', youtubeUrl: url }).success).toBe(false);
        expect(createMeetingToolInput.safeParse({ ...meeting, dateTime: '2026-10-05T18:00+03:00', agendaUrl: url }).success).toBe(false);
    });

    // REST takes "" for "no value", and MCP takes null on update. An empty
    // body id is no body for both.
    it('clears the body with "" on REST and with null on MCP', () => {
        expect(meetingSchema.safeParse({ ...meeting, date: '2026-10-05', administrativeBodyId: '' }).success).toBe(true);
        expect(createMeetingToolInput.safeParse({ ...meeting, dateTime: '2026-10-05T18:00+03:00', administrativeBodyId: '' }).success).toBe(false);
        expect(updateMeetingToolInput.safeParse({ cityId: 'chania', meetingId: 'm1', administrativeBodyId: null }).success).toBe(true);
    });

    it('keeps the date as text for the tool, which the write converts', () => {
        expect(createMeetingToolInput.parse({ ...meeting, dateTime: '2026-10-05T18:00+03:00' }).dateTime)
            .toBe('2026-10-05T18:00+03:00');
    });
});

describe('create_topics and the topic form of /admin/topics', () => {
    const topic = { name: 'Housing', name_en: 'Housing', colorHex: '#c2410c', icon: 'house', description: 'Social housing.' };

    it.each([
        ['a valid topic', {}],
        ['a colour that is not a hex colour', { colorHex: 'orange' }],
        ['a name that is only spaces', { name: '   ' }],
        ['no icon', { icon: undefined }],
    ])('agree on %s', (_case, change) => {
        const rest = createTopicSchema.safeParse({ ...topic, ...change, realm: 'south_africa' }).success;
        expect(createTopicsToolInput.safeParse({ realm: 'south_africa', topics: [{ ...topic, ...change }] }).success).toBe(rest);
    });

    it('refuses two topics that share an English name, the other key the search finds a topic by', () => {
        const result = createTopicsToolInput.safeParse({ realm: 'canada', topics: [
            { ...topic, name: 'Logement', name_en: 'Housing' }, { ...topic, name: 'Habitation', name_en: 'housing ' },
        ] });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]).toMatchObject({ path: ['topics', 1, 'name'] });
    });

    it('accepts a topic whose name and English name are the same', () => {
        expect(createTopicsToolInput.safeParse({ realm: 'south_africa', topics: [topic] }).success).toBe(true);
    });

    it('refuses two topics whose names differ only in letter case or spaces', () => {
        const result = createTopicsToolInput.safeParse({ realm: 'south_africa', topics: [topic, { ...topic, name: ' housing', name_en: 'Other' }] });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]).toMatchObject({ path: ['topics', 1, 'name'] });
    });

    it('takes up to MAX_TOPICS_PER_CALL topics, and refuses an empty list, one more and an unknown realm', () => {
        expect(createTopicsToolInput.safeParse({ realm: 'south_africa', topics: [] }).success).toBe(false);
        const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...topic, name: `Topic ${i}`, name_en: `Topic ${i}` }));
        expect(createTopicsToolInput.safeParse({ realm: 'south_africa', topics: many(MAX_TOPICS_PER_CALL) }).success).toBe(true);
        expect(createTopicsToolInput.safeParse({ realm: 'south_africa', topics: many(MAX_TOPICS_PER_CALL + 1) }).success).toBe(false);
        expect(createTopicsToolInput.safeParse({ realm: 'atlantis', topics: [topic] }).success).toBe(false);
    });
});

describe('start_task', () => {
    it('takes fast on transcribe only', () => {
        const base = { cityId: 'chania', meetingId: 'm1' };
        expect(startTaskToolInput.safeParse({ ...base, type: 'transcribe', fast: true }).success).toBe(true);
        const summarize = startTaskToolInput.safeParse({ ...base, type: 'summarize', fast: true });
        expect(summarize.success).toBe(false);
        expect(summarize.error?.issues[0]).toMatchObject({ path: ['fast'], message: 'fast applies to transcribe only' });
    });

    it('takes lookupAdas on pollDecisions only, and no force there', () => {
        const base = { cityId: 'chania', meetingId: 'm1' };
        expect(startTaskToolInput.parse({ ...base, type: 'pollDecisions' })).toMatchObject({ type: 'pollDecisions', force: false });
        expect(startTaskToolInput.safeParse({ ...base, type: 'summarize', lookupAdas: ['ΨΡΩ4Ω9Ρ-ΛΞΛ'] }).error?.issues[0])
            .toMatchObject({ path: ['lookupAdas'], message: 'lookupAdas applies to pollDecisions only' });
        expect(startTaskToolInput.safeParse({ ...base, type: 'pollDecisions', force: true }).error?.issues[0])
            .toMatchObject({ path: ['force'] });
    });

    it('brings a typed ΑΔΑ to Diavgeia\'s form and refuses a value that is not an ΑΔΑ', () => {
        const base = { cityId: 'chania', meetingId: 'm1', type: 'pollDecisions' };
        // Latin letters that look Greek, in lowercase, as a person types them.
        expect(startTaskToolInput.parse({ ...base, lookupAdas: ['9ezpΩ9Ρ-9ΝΞ'] })).toMatchObject({ lookupAdas: ['9ΕΖΡΩ9Ρ-9ΝΞ'] });
        expect(startTaskToolInput.safeParse({ ...base, lookupAdas: ['not an ada'] }).error?.issues[0].message).toMatch(/is not an ΑΔΑ/);
        expect(startTaskToolInput.safeParse({ ...base, lookupAdas: [] }).success).toBe(false);
    });
});

describe('the MCP body tools, the REST body routes and populate_city', () => {

    it('show the description of a field that null clears on the property, where a client reads it', () => {
        const properties = (z.toJSONSchema(updateAdministrativeBodyToolInput) as { properties: Record<string, { description?: string }> }).properties;
        expect(properties.youtubeChannelUrl.description).toMatch(/YouTube/);
        expect(properties.place.description).toMatch(/hall/);
    });
    const body = { name: 'Δημοτική Επιτροπή', name_en: 'Municipal Committee', type: 'committee' as const };
    const populate = (adminBody: Record<string, unknown>) =>
        cityPopulationSchema.safeParse({ cityId: 'glyfada', parties: [], people: [], administrativeBodies: [{ ...body, ...adminBody }] }).success;

    it.each([
        ['a short name', { name: 'Δ' }],
        ['an unknown type', { type: 'senate' }],
        ['a channel URL that is not a channel', { youtubeChannelUrl: 'https://www.youtube.com/watch?v=abc' }],
    ])('agree to refuse %s', (_label, change) => {
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, ...change }).success).toBe(false);
        expect(administrativeBodySchema.safeParse({ ...body, ...change }).success).toBe(false);
        expect(populate(change)).toBe(false);
    });

    it.each([['1,2'], ['12:'], ['unit']])('refuse the Diavgeia unit %s, as populate_city does', (unit) => {
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, diavgeiaUnitIds: [unit] }).success).toBe(false);
        expect(populate({ diavgeiaUnitIds: [unit] })).toBe(false);
    });

    it('takes a unit with a signer', () => {
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, diavgeiaUnitIds: ['6105', '6105:100'] }).success).toBe(true);
    });

    it('refuses a field that the tool does not write', () => {
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, documentSendSettings: [] }).success).toBe(false);
        expect(updateAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', bodyId: 'b1', documentSendSettings: [] }).success).toBe(false);
    });

    describe('the decision conventions of an update', () => {
        const conventions = {
            rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
            statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: true,
            namedVoters: 'dissenters_only', mayorStatedSeparately: false, listOmitsSecretary: false,
        };
        const accepts = (decisionConventions: object) =>
            updateAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', bodyId: 'b1', decisionConventions }).success;

        it('takes a whole record, with or without its survey', () => {
            expect(accepts(conventions)).toBe(true);
            expect(accepts({ ...conventions, notes: 'n', survey: { profiledAt: '2026-11-25', documentsSampled: 57 } })).toBe(true);
        });

        it.each([
            ['a record with a field missing', { rollCallLayout: 'mixed' }],
            ['an anchor outside the vocabulary', { ...conventions, attendanceChangeAnchors: ['session_phase'] }],
            ['a caller who names the person who confirmed', { ...conventions, survey: { profiledAt: '2026-11-25', documentsSampled: 57, confirmedBy: 'someone' } }],
            ['a survey with no real date', { ...conventions, survey: { profiledAt: 'yesterday', documentsSampled: 57 } }],
            ['a record that leaves the secretary flag out', { ...conventions, listOmitsSecretary: undefined }],
            ['a provenance', { ...conventions, provenance: { source: 'manual', confirmedBy: 'someone' } }],
        ])('refuses %s', (_label, record) => {
            expect(accepts(record)).toBe(false);
        });

        it('explains every field and value, with the words of the form', () => {
            const { properties } = z.toJSONSchema(updateAdministrativeBodyToolInput) as { properties: Record<string, { description?: string }> };
            const description = properties.decisionConventions.description ?? '';
            for (const name of [...Object.entries(CONVENTION_FIELDS).flatMap(([field, values]) => [field, ...values]), ...CONVENTION_FLAGS]) {
                expect(description).toContain(name);
            }
            // catalogText answers a key that has no message with the key itself.
            expect(description).not.toMatch(/\.(description|fieldLabel)/);
        });
    });

    // G5 of #1050: the MCP server does not take, and so does not hold, the name of the secretary who signs the minutes.
    it('refuses the stored name of the secretary, which only the body form of the site writes', () => {
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, secretaryName: 'Μαρία Υπαλλήλου' }).success).toBe(false);
        expect(updateAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', bodyId: 'b1', secretaryName: 'Μαρία Υπαλλήλου' }).success).toBe(false);
        // populate_city reads the fields that it knows and drops the rest, so the name does not reach the write.
        const populated = cityPopulationSchema.parse({ cityId: 'glyfada', parties: [], people: [], administrativeBodies: [{ ...body, secretaryName: 'Μαρία Υπαλλήλου' }] });
        expect(populated.administrativeBodies[0]).not.toHaveProperty('secretaryName');
    });

    it('refuses an update with nothing to change', () => {
        expect(updateAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', bodyId: 'b1' }).success).toBe(false);
    });

    it('clears the channel and the hall with null on an update only', () => {
        expect(updateAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', bodyId: 'b1', youtubeChannelUrl: null, place: null }).success).toBe(true);
        expect(createAdministrativeBodyToolInput.safeParse({ cityId: 'glyfada', ...body, place: null }).success).toBe(false);
    });
});

describe('link_decision', () => {
    const base = { cityId: 'vrilissia', meetingId: 'm1', subjectId: 's1' };

    it('names the decision one way: a candidate, or a document', () => {
        expect(linkDecisionToolInput.safeParse({ ...base, candidateId: 'c1' }).success).toBe(true);
        expect(linkDecisionToolInput.safeParse({ ...base, pdfUrl: 'https://vrilissia.gr/116.pdf', decisionNumber: '116/2026' }).success).toBe(true);
        expect(linkDecisionToolInput.safeParse(base).error?.issues[0].path).toEqual(['candidateId']);
        expect(linkDecisionToolInput.safeParse({ ...base, candidateId: 'c1', pdfUrl: 'https://d/1' }).error?.issues[0])
            .toMatchObject({ path: ['pdfUrl'], message: 'pdfUrl does not apply when candidateId is given' });
    });

    it('takes an http(s) link only', () => {
        expect(linkDecisionToolInput.safeParse({ ...base, pdfUrl: 'javascript:alert(1)' }).success).toBe(false);
    });

    it('refuses an ΑΔΑ, and names the lookup and the candidate in its place', () => {
        for (const input of [
            { ...base, pdfUrl: 'https://d/1', ada: '9ΕΖΡΩ9Ρ-9ΝΞ' },
            { ...base, pdfUrl: 'https://d/2', decisionNumber: '116/2026', ada: '9ΕΖΡΩ9Ρ-9ΝΞ', replace: true },
            { ...base, candidateId: 'c1', ada: '9ΕΖΡΩ9Ρ-9ΝΞ' },
        ]) {
            const result = linkDecisionToolInput.safeParse(input);
            expect(result.success).toBe(false);
            expect(result.error?.issues.map(issue => issue.message).join('\n')).toMatch(/lookupAdas[\s\S]*candidateId/);
        }
    });
});

describe('the offer write tools', () => {
    const terms = { cityId: 'sample-city', startDate: '2027-01-01', endDate: '2027-12-31', platformPrice: 300, ingestionPerHourPrice: 9, hoursToIngest: 100 };

    it('create_offer needs the period, the prices, the ceiling, and a city or a recipient', () => {
        expect(createOfferToolInput.safeParse(terms).success).toBe(true);
        expect(createOfferToolInput.safeParse({ ...terms, cityId: undefined, recipientName: 'Δήμος Δείγματος' }).success).toBe(true);
        expect(createOfferToolInput.safeParse({ ...terms, cityId: undefined }).success).toBe(false);
        expect(createOfferToolInput.safeParse({ ...terms, platformPrice: undefined }).success).toBe(false);
    });

    it('applies the limits of the offer form and the format of the ΑΔΑΜ', () => {
        const refused = (field: object) => expect(createOfferToolInput.safeParse({ ...terms, ...field }).success).toBe(false);
        refused({ platformPrice: -1 });
        refused({ hoursToIngest: 0 });
        refused({ discountPercentage: 101 });
        refused({ startDate: '2027-02-31' });
        refused({ adam: 'not-an-adam' });
        refused({ respondToEmail: 'not-an-email' });
        refused({ unknownTerm: 1 });
        expect(createOfferToolInput.safeParse({ ...terms, adam: '27SYMV000000001' }).success).toBe(true);
    });

    it('update_offer needs the offer and at least one term, and takes null for an optional term', () => {
        expect(updateOfferToolInput.safeParse({ offerId: 'o1' }).success).toBe(false);
        expect(updateOfferToolInput.safeParse({ offerId: 'o1', adam: null, extendedUntil: null }).success).toBe(true);
        expect(updateOfferToolInput.safeParse({ offerId: 'o1', platformPrice: null }).success).toBe(false);
    });

    it('describes each term to the caller', () => {
        const properties = z.toJSONSchema(updateOfferToolInput, { io: 'input' }).properties as Record<string, { description?: string }>;
        const undescribed = Object.entries(properties).filter(([, property]) => !property.description).map(([name]) => name);
        expect(undescribed).toEqual([]);
    });
});
