/** @jest-environment node */

const mockUserFindUnique = jest.fn();
const mockUserFindMany = jest.fn();
const mockUserCount = jest.fn();
const mockPartyFindMany = jest.fn();
const mockPersonFindMany = jest.fn();
const mockCityFindUnique = jest.fn();
const mockMeetingFindUnique = jest.fn();
const mockBodyFindUnique = jest.fn();

jest.mock('../../db/prisma', () => ({
    __esModule: true,
    default: {
        user: {
            findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
            findMany: (...args: unknown[]) => mockUserFindMany(...args),
            count: (...args: unknown[]) => mockUserCount(...args),
        },
        party: { findMany: (...args: unknown[]) => mockPartyFindMany(...args) },
        person: { findMany: (...args: unknown[]) => mockPersonFindMany(...args) },
        city: { findUnique: (...args: unknown[]) => mockCityFindUnique(...args) },
        councilMeeting: { findUnique: (...args: unknown[]) => mockMeetingFindUnique(...args) },
        administrativeBody: { findUnique: (...args: unknown[]) => mockBodyFindUnique(...args) },
    },
}));

// Collaborators that do the writes. Each one reaches far into the app (the
// session, Discord, the calendar), and none of that is under test here.
jest.mock('../../cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }));
jest.mock('../../db/subject', () => ({ landingSubjectsTag: (realm: string) => `realm:${realm}:landing-subjects` }));
jest.mock('../../db/citiesAdmin', () => ({ createCityDirect: jest.fn(), countCitiesByRealmAndStatus: jest.fn(), applyCityUpdateDirect: jest.fn() }));
jest.mock('../../db/topicsAdmin', () => ({ createRealmTopicsDirect: jest.fn(), countActiveTopicsByRealm: jest.fn().mockResolvedValue([]) }));
jest.mock('../../meetingWrites', () => ({ createMeetingWithEffects: jest.fn(), updateMeetingWithEffects: jest.fn() }));
jest.mock('../../db/meetings', () => ({ setMeetingReleaseDirect: jest.fn() }));
jest.mock('../../notifications/meetingNotifications', () => ({ getReleaseOutlook: jest.fn() }));
jest.mock('../../db/administrativeBodies', () => ({
    createAdministrativeBodyDirect: jest.fn(),
    editAdministrativeBodyDirect: jest.fn(),
}));
jest.mock('../../db/administrativeBodiesInternal', () => ({ confirmDecisionConventionsDirect: jest.fn() }));
// after() runs its callback at once.
jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: jest.fn((callback: () => unknown) => { callback(); }) }));
jest.mock('../../administrativeBodyWrites', () => ({ revalidateAfterBodyWrite: jest.fn() }));
jest.mock('../../cityWrites', () => ({ revalidateAfterCityWrite: jest.fn() }));
jest.mock('../realmGuards', () => ({
    assertCitiesInRealm: jest.fn(),
    requireRealmCity: jest.fn(),
    requireCityBodies: jest.fn(),
}));
jest.mock('../data', () => ({ projectCityProfile: jest.fn() }));
jest.mock('../gate', () => ({ requireVisibleMeeting: jest.fn() }));
jest.mock('../../db/adaLookups', () => ({ getRecentAdaLookups: jest.fn() }));
jest.mock('../../db/meetingDecisionsView', () => ({ getMeetingDecisionsView: jest.fn() }));
jest.mock('../../db/decisionLinks', () => ({ getHeldDecision: jest.fn(), linkCandidate: jest.fn(), saveDecision: jest.fn(), unlinkDecision: jest.fn(), resetReading: jest.fn() }));
jest.mock('../../derivation/rederive', () => ({ rederiveMeetingOnRequest: jest.fn(), rederiveMeetingsOfBody: jest.fn() }));
jest.mock('../../db/decisionCandidates', () => ({ dismissCandidate: jest.fn(), undismissCandidate: jest.fn() }));
jest.mock('../../db/contracts', () => ({ getContract: jest.fn(), getContractCities: jest.fn(), getContracts: jest.fn() }));
jest.mock('../../db/offerTerms', () => ({
    createOfferDirect: jest.fn(), getOfferResponder: jest.fn(), getOfferTerms: jest.fn(), getOfferTermsList: jest.fn(), updateOfferDirect: jest.fn(),
}));
jest.mock('../../db/reportMeetings', () => ({ getReportMeetings: jest.fn() }));
jest.mock('../../tasks/startMeetingTask', () => ({ startMeetingTask: jest.fn() }));
// The upload service signs against the bucket; its own tests cover it.
jest.mock('../../uploads', () => ({ startUpload: jest.fn(), completeUpload: jest.fn() }));

const mockStorageConfigured = jest.fn();
jest.mock('../../s3', () => ({ ...jest.requireActual('../../s3'), isStorageConfigured: () => mockStorageConfigured() }));
const mockListHeldEmails = jest.fn();
const mockGetHeldEmail = jest.fn();
jest.mock('../../email/heldEmails', () => ({
    ...jest.requireActual('../../email/heldEmails'),
    listHeldEmails: (...args: unknown[]) => mockListHeldEmails(...args),
    getHeldEmail: (...args: unknown[]) => mockGetHeldEmail(...args),
}));

jest.mock('@/env.mjs', () => ({ env: { TASK_API_URL: 'https://tasks.test', TASK_API_KEY: 'secret', NEXTAUTH_URL: 'https://staging.test' } }));

import { projectCityProfile } from '../data';
import { cityProfile } from './cityProfileFixture';
import { Prisma, Realm } from '@prisma/client';
import {
    mcpInspectMedia, mcpCompleteUpload, mcpCreateCity, mcpCreateMeeting, mcpCreateTopics, mcpCreateUploadUrl, mcpListRealms, mcpPopulateCity, mcpUpdateCity, mcpStartTask,
    mcpUpdateMeeting, mcpCreateAdministrativeBody, mcpUpdateAdministrativeBody, mcpGetMeetingDecisions, mcpLinkDecision, mcpUnlinkDecision, mcpDismissCandidate,
    mcpGetDecisionReading, mcpRederiveMeeting, mcpResetDecisionReading,
    mcpGetContractUsage, mcpListContracts, mcpCreateOffer, mcpListOffers, mcpUpdateOffer,
    mcpListHeldEmails, mcpGetHeldEmail,
} from '../adminData';
import { getContract, getContractCities, getContracts, type Contract, type ContractCity } from '../../db/contracts';
import { createOfferDirect, getOfferResponder, getOfferTerms, getOfferTermsList, updateOfferDirect, type OfferTerms } from '../../db/offerTerms';
import { getReportMeetings } from '../../db/reportMeetings';
import { dismissCandidate, undismissCandidate } from '../../db/decisionCandidates';
import { getHeldDecision, linkCandidate, resetReading, saveDecision, unlinkDecision } from '../../db/decisionLinks';
import { rederiveMeetingOnRequest, rederiveMeetingsOfBody } from '../../derivation/rederive';
import { issueMessageEn } from '../../derivation/issueTextEn';
import { DecisionWriteError } from '../../utils/decisionWriteCause';
import { getMeetingDecisionsView } from '../../db/meetingDecisionsView';
import { getRecentAdaLookups } from '../../db/adaLookups';
import type { McpAdminAccess } from '../adminAccess';
import { mcpRealmStore, requestContext } from '../realm-context';
import { cityPopulationSchema, type CityPopulationInput } from '../../zod-schemas/cityPopulation';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../api/errors';
import { countCitiesByRealmAndStatus, createCityDirect, applyCityUpdateDirect } from '../../db/citiesAdmin';
import { revalidateAfterResponse } from '../../cache/afterResponse';
import { countActiveTopicsByRealm, createRealmTopicsDirect } from '../../db/topicsAdmin';
import { createTopicsToolInput } from '../adminToolSchemas';
import { populateCity } from '../../db/cityPopulate';
import { createMeetingWithEffects, updateMeetingWithEffects } from '../../meetingWrites';
import { requireRealmCity } from '../realmGuards';
import { requireVisibleMeeting } from '../gate';
import { actorWith, bodyGrant, cityGrant, grant, realmGrant, superadmin } from '@/lib/auth/__tests__/fixtures';
import { startMeetingTask } from '../../tasks/startMeetingTask';
import { setMeetingReleaseDirect } from '../../db/meetings';
import { getReleaseOutlook } from '../../notifications/meetingNotifications';
import { LifecycleRuleError } from '../../meetingLifecycleRules';
import { completeUpload, startUpload } from '../../uploads';
import * as cityPopulate from '../../db/cityPopulate';
import { createAdministrativeBodyDirect, editAdministrativeBodyDirect } from '../../db/administrativeBodies';
import { confirmDecisionConventionsDirect } from '../../db/administrativeBodiesInternal';
import { revalidateAfterBodyWrite } from '../../administrativeBodyWrites';
import { revalidateAfterCityWrite } from '../../cityWrites';
import { requireCityBodies } from '../realmGuards';

const storedCitySettings = { name: 'Λάχολμ', diavgeiaUid: null, supportsNotifications: false };

const ADMIN_TOKEN = { userId: 'u1' } as const;
// The token of a superadmin account; the route resolved its access.
const SUPERADMIN_TOKEN = { userId: 'bot' } as const;

const asCityAdmin = (...cityIds: string[]) =>
    mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: cityIds.map(cityId => cityGrant(cityId)) });
// An admin of one body of a city, and of nothing else.
const asBodyAdmin = (bodyId: string, cityId: string) =>
    mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: [bodyGrant(bodyId, cityId)] });
// The access the route resolves for an admin of one realm, and of nothing else.
const realmAdmin = (realm: Realm): McpAdminAccess => actorWith([realmGrant(realm)]);

const SUPERADMIN: McpAdminAccess = superadmin('bot');
// Outside a request scope the guards read the rights from the database.
const asSuperadmin = () => mockUserFindUnique.mockResolvedValue({ isSuperAdmin: true, administers: [] });

// The bodies of argos, and its meetings: m1 is the council's, m2 the
// committee's, m3 has no body. requireVisibleMeeting is mocked, so it answers
// from the same table.
const BODIES: Record<string, { cityId: string }> = { council: { cityId: 'argos' }, committee: { cityId: 'argos' } };
const MEETINGS: Record<string, { administrativeBodyId: string | null }> = {
    m1: { administrativeBodyId: 'council' }, m2: { administrativeBodyId: 'committee' }, m3: { administrativeBodyId: null },
};

// A request scope with the access the route handler would have resolved.
const inRealm = <T>(realm: Realm, fn: () => Promise<T>, adminAccess: McpAdminAccess = SUPERADMIN) =>
    mcpRealmStore.run(requestContext(realm, null, SUPERADMIN_TOKEN, { adminAccess }), fn);


const MEETING = { cityId: 'argos', dateTime: '2026-10-05T18:00:00+03:00', processAgenda: false };

beforeEach(() => {
    jest.clearAllMocks();
    (applyCityUpdateDirect as jest.Mock).mockResolvedValue({ before: { status: 'pending', boundary: null, settings: storedCitySettings }, after: { status: 'demo', boundary: null, settings: storedCitySettings }, changed: true, boundaryChanged: false, city: { id: 'laholm' } });
    (projectCityProfile as jest.Mock).mockResolvedValue(cityProfile);
    mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: [] });
    mockPartyFindMany.mockResolvedValue([]);
    mockPersonFindMany.mockResolvedValue([]);
    mockCityFindUnique.mockResolvedValue({ timezone: 'Europe/Athens' });
    mockBodyFindUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(BODIES[where.id] ?? null));
    mockMeetingFindUnique.mockImplementation(({ where }: { where: { cityId_id: { id: string } } }) =>
        Promise.resolve(MEETINGS[where.cityId_id.id] ?? null));
    (requireVisibleMeeting as jest.Mock).mockImplementation((_cityId: string, meetingId: string) =>
        Promise.resolve({ released: false, dateTime: new Date('2026-10-05T15:00:00Z'), administrativeBodyId: MEETINGS[meetingId]?.administrativeBodyId ?? null, editor: true, locale: 'el' }));
    (requireRealmCity as jest.Mock).mockResolvedValue('greece');
});

describe('meeting tools authorize before they write', () => {
    it('refuses to create a meeting in a city that the caller does not administer', async () => {
        asCityAdmin('athens');
        await expect(mcpCreateMeeting(ADMIN_TOKEN, MEETING)).rejects.toThrow(ForbiddenError);
        expect(createMeetingWithEffects).not.toHaveBeenCalled();
    });

    it('refuses to update one as well', async () => {
        asCityAdmin('athens');
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', sessionNumber: 4 }))
            .rejects.toThrow(ForbiddenError);
        expect(updateMeetingWithEffects).not.toHaveBeenCalled();
    });

    it('sends only the fields that the caller passed, and keeps an explicit null', async () => {
        asCityAdmin('argos');
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'argos', name: 'n', name_en: 'n', dateTime: new Date(), youtubeUrl: null,
            agendaUrl: null, administrativeBody: null, released: false,
        });
        await mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', agendaUrl: null });
        expect(updateMeetingWithEffects).toHaveBeenCalledWith('argos', 'm1', { agendaUrl: null });
    });

    it('creates a meeting with no name, and returns the derived name', async () => {
        asCityAdmin('argos');
        (createMeetingWithEffects as jest.Mock).mockResolvedValue({ meeting: {
            id: 'oct05_2026', cityId: 'argos', name: null, name_en: null, kind: 'ordinary', urgent: false,
            dateTime: new Date('2026-10-05T15:00:00Z'), released: false,
            administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council' },
        } });
        const result = await mcpCreateMeeting(ADMIN_TOKEN, { cityId: 'argos', dateTime: '2026-10-05T18:00:00+03:00', processAgenda: false });
        expect((createMeetingWithEffects as jest.Mock).mock.calls[0][1]).not.toHaveProperty('name');
        expect((createMeetingWithEffects as jest.Mock).mock.calls[0][1]).not.toHaveProperty('name_en');
        expect(result.name).toBe('Δημοτικό Συμβούλιο · Τακτική Συνεδρίαση · 05/10/2026');
        expect(result.title).toBe('Τακτική Συνεδρίαση');
        // A draft notifies nobody: the agent must not promise the user an email.
        expect(result.next).toMatch(/no subscriber is notified until it is released/);
    });

    it('names a new meeting in the UI language of the realm of its city', async () => {
        asCityAdmin('krakow');
        (requireRealmCity as jest.Mock).mockResolvedValue('poland');
        mockCityFindUnique.mockResolvedValue({ timezone: 'Europe/Warsaw' });
        (createMeetingWithEffects as jest.Mock).mockResolvedValue({ meeting: {
            id: 'oct20_2026', cityId: 'krakow', name: null, name_en: null, kind: null, urgent: false,
            dateTime: new Date('2026-10-20T15:00:00Z'), released: false,
            administrativeBody: { name: 'Rada Miasta Krakowa', name_en: 'Kraków City Council' },
        } });
        const result = await mcpCreateMeeting(ADMIN_TOKEN, { cityId: 'krakow', dateTime: '2026-10-20T17:00:00+02:00', processAgenda: false });
        expect(result.name).toBe('Kraków City Council · Meeting 20/10/2026');
        expect(result.title).toBe('Meeting 20/10/2026');
    });

    it('names an updated meeting in the locale that the gate gives', async () => {
        asCityAdmin('krakow');
        (requireVisibleMeeting as jest.Mock).mockResolvedValue({ released: false, administrativeBodyId: null, editor: true, locale: 'en' });
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'krakow', name: null, name_en: null, kind: 'ordinary', urgent: false,
            dateTime: new Date('2026-10-20T15:00:00Z'), youtubeUrl: null, agendaUrl: null, released: false,
            administrativeBody: { name: 'Rada Miasta Krakowa', name_en: 'Kraków City Council' },
        });
        mockCityFindUnique.mockResolvedValue({ timezone: 'Europe/Warsaw' });
        const result = await mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'krakow', meetingId: 'm1', sessionNumber: 3 });
        expect(result.name).toBe(result.name_en);
        expect(result.name).toMatch(/^Kraków City Council · /);
    });

    it('returns the derived names after an update', async () => {
        asCityAdmin('argos');
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'argos', name: null, name_en: null, kind: 'ordinary', urgent: true,
            dateTime: new Date('2026-10-05T15:00:00Z'), youtubeUrl: null, agendaUrl: null, released: false,
            administrativeBody: { name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council' },
        });
        const result = await mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', urgent: true });
        expect(updateMeetingWithEffects).toHaveBeenCalledWith('argos', 'm1', { urgent: true });
        expect(result.name).toBe('Δημοτικό Συμβούλιο · Έκτακτη Συνεδρίαση · 05/10/2026');
        expect(result.name_en).toBe('Municipal Council · Urgent Meeting · 05/10/2026');
    });

    it('rejects an update with no field to change', async () => {
        asCityAdmin('argos');
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' })).rejects.toThrow(BadRequestError);
    });
});

describe('an administrator of one body', () => {
    beforeEach(() => {
        asBodyAdmin('council', 'argos');
        (createMeetingWithEffects as jest.Mock).mockResolvedValue({
            meeting: { id: 'new', cityId: 'argos', name: 'n', dateTime: new Date(), administrativeBody: { name: 'Council' }, released: false },
            processAgendaStatus: null,
        });
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'argos', name: 'n', name_en: 'n', dateTime: new Date(), youtubeUrl: null,
            agendaUrl: null, administrativeBody: { name: 'Council' }, released: false,
        });
        (startMeetingTask as jest.Mock).mockResolvedValue({
            id: 't1', type: 'transcribe', status: 'pending', stage: null, percentComplete: null,
            createdAt: new Date(), updatedAt: new Date(), version: null,
        });
    });

    it('creates a meeting of their body, and not of another body or with no body', async () => {
        await expect(mcpCreateMeeting(ADMIN_TOKEN, { ...MEETING, administrativeBodyId: 'council' })).resolves.toMatchObject({ id: 'new' });
        await expect(mcpCreateMeeting(ADMIN_TOKEN, { ...MEETING, administrativeBodyId: 'committee' })).rejects.toThrow(ForbiddenError);
        await expect(mcpCreateMeeting(ADMIN_TOKEN, MEETING)).rejects.toThrow(ForbiddenError);
        expect(createMeetingWithEffects).toHaveBeenCalledTimes(1);
    });

    it('updates a meeting of their body, and not another meeting', async () => {
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', place: 'Νέα αίθουσα' })).resolves.toMatchObject({ id: 'm1' });
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm2', place: 'Νέα αίθουσα' })).rejects.toThrow(ForbiddenError);
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm3', place: 'Νέα αίθουσα' })).rejects.toThrow(ForbiddenError);
        expect(updateMeetingWithEffects).toHaveBeenCalledTimes(1);
    });

    it('may keep the body of their meeting, but not move it to another body or clear it', async () => {
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: 'council' })).resolves.toMatchObject({ id: 'm1' });
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: 'committee' })).rejects.toThrow(ForbiddenError);
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: null })).rejects.toThrow(ForbiddenError);
        expect(updateMeetingWithEffects).toHaveBeenCalledTimes(1);
    });

    it('starts a task on a meeting of their body, and not on another meeting', async () => {
        await expect(mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'transcribe', force: false })).resolves.toMatchObject({ id: 't1' });
        await expect(mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm2', type: 'transcribe', force: false })).rejects.toThrow(ForbiddenError);
        expect(startMeetingTask).toHaveBeenCalledTimes(1);
    });

    it('may not poll the decisions of a meeting of their body: polling is for the city', async () => {
        await expect(mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'pollDecisions', force: false }))
            .rejects.toThrow(ForbiddenError);
        expect(startMeetingTask).not.toHaveBeenCalled();
    });

    it('is refused the city tools', async () => {
        await expect(mcpCreateCity(ADMIN_TOKEN, {
            id: 'lyon', name: 'Lyon', name_en: 'Lyon', name_municipality: 'Ville de Lyon',
            name_municipality_en: 'City of Lyon', timezone: 'Europe/Paris', authorityType: 'municipality',
        })).rejects.toThrow(ForbiddenError);
        expect(createCityDirect).not.toHaveBeenCalled();
    });
});

describe('a city administrator and the body of a meeting', () => {
    it('moves a meeting to another body and clears the body', async () => {
        asCityAdmin('argos');
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'argos', name: 'n', name_en: 'n', dateTime: new Date(), youtubeUrl: null,
            agendaUrl: null, administrativeBody: null, released: false,
        });
        await mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: 'committee' });
        await mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: null });
        expect(updateMeetingWithEffects).toHaveBeenCalledTimes(2);
    });
});

describe('create_city', () => {
    const CITY = {
        id: 'lyon', name: 'Lyon', name_en: 'Lyon', name_municipality: 'Ville de Lyon',
        name_municipality_en: 'City of Lyon', timezone: 'Europe/Paris', authorityType: 'municipality' as const,
    };

    it('is refused to a city administrator', async () => {
        asCityAdmin('athens');
        await expect(mcpCreateCity(ADMIN_TOKEN, CITY)).rejects.toThrow(ForbiddenError);
        expect(createCityDirect).not.toHaveBeenCalled();
    });

    it('lets an admin of a realm create a city in that realm, and not in another', async () => {
        (createCityDirect as jest.Mock).mockResolvedValue({ id: 'lyon', name: 'Lyon', status: 'pending', realm: 'france', language: 'fr' });
        await expect(inRealm(Realm.greece, () => mcpCreateCity(ADMIN_TOKEN, { ...CITY, realm: Realm.poland, language: 'pl' }), realmAdmin(Realm.france)))
            .rejects.toThrow(ForbiddenError);
        expect(createCityDirect).not.toHaveBeenCalled();

        const result = await inRealm(Realm.france, () => mcpCreateCity(ADMIN_TOKEN, CITY), realmAdmin(Realm.france));
        expect(createCityDirect).toHaveBeenCalledWith(expect.objectContaining({ id: 'lyon', realm: 'france' }));
        expect(result).toMatchObject({ id: 'lyon', realm: 'france' });
    });

    it('creates a pending city in the realm of the connector, in the language of that realm', async () => {
        (createCityDirect as jest.Mock).mockImplementation(async data => data);
        await inRealm(Realm.france, () => mcpCreateCity(SUPERADMIN_TOKEN, CITY));
        expect(createCityDirect).toHaveBeenCalledWith(expect.objectContaining({
            id: 'lyon', realm: 'france', language: 'fr', status: 'pending', logoImage: null, diavgeiaUid: null,
        }));
    });

    it('saves the Diavgeia uid it is given', async () => {
        (createCityDirect as jest.Mock).mockImplementation(async data => data);
        await inRealm(Realm.greece, () => mcpCreateCity(SUPERADMIN_TOKEN, { ...CITY, diavgeiaUid: '6314' }));
        expect(createCityDirect).toHaveBeenCalledWith(expect.objectContaining({ realm: 'greece', diavgeiaUid: '6314' }));
    });

    it('asks for the language on a realm that serves the English UI', async () => {
        await expect(inRealm(Realm.germany, () => mcpCreateCity(SUPERADMIN_TOKEN, CITY))).rejects.toThrow(BadRequestError);
        expect(createCityDirect).not.toHaveBeenCalled();
    });

    it('creates the city in the realm a superadmin names, with a link on that realm\'s domain', async () => {
        (createCityDirect as jest.Mock).mockImplementation(async data => data);
        const result = await inRealm(Realm.greece, () =>
            mcpCreateCity(SUPERADMIN_TOKEN, { ...CITY, id: 'krakow', realm: Realm.poland, language: 'pl' }));
        expect(createCityDirect).toHaveBeenCalledWith(expect.objectContaining({ id: 'krakow', realm: 'poland', language: 'pl' }));
        expect(result.url).toBe('https://opencouncil.pl/krakow');
    });

    it('names the realm when it has no default language', async () => {
        await expect(inRealm(Realm.greece, () => mcpCreateCity(SUPERADMIN_TOKEN, { ...CITY, realm: Realm.spain })))
            .rejects.toThrow('The spain realm has no default content language.');
    });

    it('creates the city on such a realm in the language it is given', async () => {
        (createCityDirect as jest.Mock).mockImplementation(async data => data);
        await inRealm(Realm.belgium, () => mcpCreateCity(SUPERADMIN_TOKEN, { ...CITY, language: 'fr' }));
        expect(createCityDirect).toHaveBeenCalledWith(expect.objectContaining({ realm: 'belgium', language: 'fr' }));
    });

    it('reports a taken id as a conflict, from the unique index', async () => {
        asSuperadmin();
        (createCityDirect as jest.Mock).mockRejectedValue(
            new Prisma.PrismaClientKnownRequestError('taken', { code: 'P2002', clientVersion: 'test' })
        );
        await expect(mcpCreateCity(SUPERADMIN_TOKEN, CITY)).rejects.toThrow(ConflictError);
    });

    it('lets any other database error through as is', async () => {
        asSuperadmin();
        (createCityDirect as jest.Mock).mockRejectedValue(new Error('connection lost'));
        await expect(mcpCreateCity(SUPERADMIN_TOKEN, CITY)).rejects.toThrow('connection lost');
    });
});

describe('update_city realm guard', () => {
    it.each([
        { cityId: 'missing', status: 'demo' as const },
        { cityId: 'missing', geojson: '{}' },
    ])('refuses an unknown city before either write (%j)', async args => {
        asSuperadmin();
        (requireRealmCity as jest.Mock).mockRejectedValueOnce(new NotFoundError('Unknown municipality'));
        await expect(mcpUpdateCity(SUPERADMIN_TOKEN, args)).rejects.toThrow(NotFoundError);
        expect(applyCityUpdateDirect).not.toHaveBeenCalled();
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
        expect(revalidateAfterCityWrite).not.toHaveBeenCalled();
    });
});

describe('update_city demo publication', () => {
    it('returns the current profile without invalidating caches for a no-op', async () => {
        asSuperadmin();
        (applyCityUpdateDirect as jest.Mock).mockResolvedValue({ before: { status: 'demo', boundary: null, settings: storedCitySettings }, after: { status: 'demo', boundary: null, settings: storedCitySettings }, changed: false, boundaryChanged: false, city: { id: 'laholm' } });
        expect(await mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'laholm', status: 'demo' }))
            .toEqual({ city: cityProfile, changed: false, changes: {} });
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
        expect(revalidateAfterCityWrite).not.toHaveBeenCalled();
    });

    it('promotes across realms, invalidates discovery and returns the city realm URL', async () => {
        (requireRealmCity as jest.Mock).mockResolvedValue('germany');
        (projectCityProfile as jest.Mock).mockResolvedValue({ ...cityProfile, id: 'mannheim', realm: 'germany', url: 'https://opencouncil.de/mannheim' });
        const result = await inRealm(Realm.greece, () => mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'mannheim', status: 'demo' }));
        expect(requireRealmCity).toHaveBeenCalledWith('mannheim');
        expect(applyCityUpdateDirect).toHaveBeenCalledWith('mannheim', { status: 'demo', settings: {} });
        expect(result).toMatchObject({ city: { id: 'mannheim', status: 'demo', realm: 'germany', url: 'https://opencouncil.de/mannheim' }, changed: true, changes: { status: { before: 'pending', after: 'demo' } } });
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith({ id: 'mannheim', realm: 'germany' }, { discoveryChanged: true, blocking: true });
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
    });

    // The status is the realm's: the city form keeps it from a city admin too.
    it.each([null, ADMIN_TOKEN])('refuses callers without the admin right on the realm before writing (%j)', async identity => {
        (requireRealmCity as jest.Mock).mockResolvedValue('germany');
        asCityAdmin('mannheim');
        await expect(mcpUpdateCity(identity, { cityId: 'mannheim', status: 'demo' })).rejects.toThrow();
        expect(applyCityUpdateDirect).not.toHaveBeenCalled();
    });

    it('lets the admin of the realm publish a city of it, and not the admin of another realm', async () => {
        (requireRealmCity as jest.Mock).mockResolvedValue('germany');
        await expect(inRealm(Realm.germany, () => mcpUpdateCity(ADMIN_TOKEN, { cityId: 'mannheim', status: 'demo' }), realmAdmin(Realm.poland)))
            .rejects.toThrow(ForbiddenError);
        expect(applyCityUpdateDirect).not.toHaveBeenCalled();

        await expect(inRealm(Realm.germany, () => mcpUpdateCity(ADMIN_TOKEN, { cityId: 'mannheim', status: 'demo' }), realmAdmin(Realm.germany)))
            .resolves.toMatchObject({ changed: true, changes: { status: { before: 'pending', after: 'demo' } } });
        expect(applyCityUpdateDirect).toHaveBeenCalledWith('mannheim', { status: 'demo', settings: {} });
    });

    it('reports a missing or ineligible city instead of changing official support', async () => {
        asSuperadmin();
        (applyCityUpdateDirect as jest.Mock).mockRejectedValue(new Prisma.PrismaClientKnownRequestError('no eligible city', { code: 'P2025', clientVersion: 'test' }));
        const refusal = mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'mannheim', status: 'demo', name: 'Μάνχαϊμ' });
        await expect(refusal).rejects.toThrow(ConflictError);
        // The transaction also rolls back the settings of the same call.
        await expect(refusal).rejects.toThrow(/Nothing was saved\.$/);
    });

    it('passes the realm policy refusal through as the tool error, with nothing invalidated', async () => {
        asSuperadmin();
        const refusal = new ConflictError('Cannot publish "trikala" as a demo: realm greece already has a supported city (Athens).');
        (applyCityUpdateDirect as jest.Mock).mockRejectedValue(refusal);
        await expect(mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'trikala', status: 'demo' })).rejects.toBe(refusal);
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
        expect(revalidateAfterCityWrite).not.toHaveBeenCalled();
    });
});

describe('update_city settings', () => {
    it('passes the settings to the locked write and reports each changed one', async () => {
        asSuperadmin();
        (requireRealmCity as jest.Mock).mockResolvedValue('greece');
        (applyCityUpdateDirect as jest.Mock).mockResolvedValue({
            before: { status: 'pending', boundary: null, settings: storedCitySettings },
            after: { status: 'pending', boundary: null, settings: { ...storedCitySettings, diavgeiaUid: '6314' } },
            changed: true, boundaryChanged: false, city: { id: 'chalandri' },
        });
        const result = await mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'chalandri', name: 'Λάχολμ', diavgeiaUid: '6314' });
        expect(applyCityUpdateDirect).toHaveBeenCalledWith('chalandri', { settings: { name: 'Λάχολμ', diavgeiaUid: '6314' } });
        expect(result).toEqual({ city: cityProfile, changed: true, changes: { diavgeiaUid: { before: null, after: '6314' } } });
        expect(revalidateAfterCityWrite).toHaveBeenCalledTimes(1);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith({ id: 'chalandri', realm: 'greece' }, { discoveryChanged: false, blocking: true });
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
    });
});

describe('update_city boundary', () => {
    const polygon = { type: 'Polygon', coordinates: [[[18.3, 43.8], [18.4, 43.8], [18.4, 43.9]]] };

    it('normalizes an exported collection through the existing parser and refreshes discovery', async () => {
        (requireRealmCity as jest.Mock).mockResolvedValue('bosnia');
        (applyCityUpdateDirect as jest.Mock).mockResolvedValue({
            before: { status: 'pending', boundary: null, settings: storedCitySettings },
            after: { status: 'pending', boundary: { geometryType: 'Polygon', polygonCount: 1 }, settings: storedCitySettings },
            changed: true, boundaryChanged: true, city: { id: 'sarajevo' },
        });
        const result = await inRealm(Realm.greece, () => mcpUpdateCity(SUPERADMIN_TOKEN, {
            cityId: 'sarajevo', geojson: JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { source: 'official' }, geometry: polygon }] }),
        }));
        expect(applyCityUpdateDirect).toHaveBeenCalledWith('sarajevo', { geometry: {
            ...polygon, coordinates: [[[18.3, 43.8], [18.4, 43.8], [18.4, 43.9], [18.3, 43.8]]],
        }, settings: {} });
        expect(result).toEqual(expect.objectContaining({ changed: true, changes: { boundary: { before: null, after: { geometryType: 'Polygon', polygonCount: 1 } } } }));
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith({ id: 'sarajevo', realm: 'bosnia' }, { discoveryChanged: true, blocking: true });
        expect(revalidateAfterResponse).toHaveBeenCalledWith({ blockingTags: ['city:sarajevo:geometry'] });
    });

    it.each([
        '{', JSON.stringify({ type: 'Point', coordinates: [18.3, 43.8] }),
        JSON.stringify({ type: 'Polygon', coordinates: [[[500000, 4000000], [500100, 4000000], [500000, 4000100]]] }),
    ])('refuses malformed, non-polygonal or projected coordinates before writing', async geojson => {
        asSuperadmin();
        await expect(mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'sarajevo', geojson })).rejects.toThrow(BadRequestError);
        expect(applyCityUpdateDirect).not.toHaveBeenCalled();
    });

    it('is the admin of the city\'s to set, and not another city admin\'s', async () => {
        asCityAdmin('athens');
        await expect(mcpUpdateCity(ADMIN_TOKEN, { cityId: 'sarajevo', geojson: JSON.stringify(polygon) })).rejects.toThrow(ForbiddenError);
        expect(applyCityUpdateDirect).not.toHaveBeenCalled();

        asCityAdmin('sarajevo');
        await expect(mcpUpdateCity(ADMIN_TOKEN, { cityId: 'sarajevo', geojson: JSON.stringify(polygon) })).resolves.toMatchObject({ changed: true });
        expect(applyCityUpdateDirect).toHaveBeenCalledTimes(1);
    });

    it('does not invalidate caches or report success when the database rejects the boundary', async () => {
        asSuperadmin();
        (applyCityUpdateDirect as jest.Mock).mockRejectedValueOnce(new Error('Invalid geometry'));
        await expect(mcpUpdateCity(SUPERADMIN_TOKEN, { cityId: 'sarajevo', geojson: JSON.stringify(polygon) })).rejects.toThrow('Invalid geometry');
        expect(revalidateAfterResponse).not.toHaveBeenCalled();
        expect(revalidateAfterCityWrite).not.toHaveBeenCalled();
    });
});

describe('list_realms', () => {
    it('lists every realm with its domain, site language, stage and cities per status', async () => {
        (countCitiesByRealmAndStatus as jest.Mock).mockResolvedValue([
            { realm: 'greece', status: 'supported', _count: { _all: 13 } },
            { realm: 'poland', status: 'pending', _count: { _all: 1 } },
        ]);
        (countActiveTopicsByRealm as jest.Mock).mockResolvedValue([{ realm: 'greece', _count: { _all: 15 } }]);
        const { realms } = await inRealm(Realm.greece, () => mcpListRealms(SUPERADMIN_TOKEN));

        expect(realms).toHaveLength(Object.values(Realm).length);
        expect(realms.find((r) => r.realm === 'bosnia')).toMatchObject({
            country: 'BA', domain: 'ba.opencouncil.eu', uiLanguage: 'en', stage: 'pending',
        });
        expect(realms.find((r) => r.realm === 'greece')).toMatchObject({ domain: 'opencouncil.gr', thisConnection: true, cities: { supported: 13, pending: 0 }, topics: 15 });
        expect(realms.find((r) => r.realm === 'poland')).toMatchObject({
            country: 'PL', countryName: 'Poland', domain: 'opencouncil.pl', uiLanguage: 'en', stage: 'pending',
            thisConnection: false, cities: { supported: 0, demo: 0, pending: 1 }, topics: 0,
        });
    });

    it('is refused to a city administrator', async () => {
        asCityAdmin('athens');
        await expect(mcpListRealms(ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
    });

    it('lists the realms of a realm administrator only', async () => {
        (countCitiesByRealmAndStatus as jest.Mock).mockResolvedValue([]);
        const { realms } = await inRealm(Realm.greece, () => mcpListRealms(ADMIN_TOKEN), realmAdmin(Realm.poland));
        expect(realms.map((r) => r.realm)).toEqual(['poland']);
    });
});

describe('create_topics', () => {
    // The SDK parses a call with createTopicsToolInput before the handler runs.
    const args = createTopicsToolInput.parse({
        realm: 'canada',
        topics: [
            { name: ' Habitation ', name_en: 'Housing', colorHex: '#c2410c', icon: 'house', description: 'Logement social.' },
            { name: 'Animaux', name_en: 'Animals', colorHex: '#e548ab', description: 'Contrôle animalier.' },
        ],
    });

    it('is refused to a city administrator', async () => {
        asCityAdmin('athens');
        await expect(mcpCreateTopics(ADMIN_TOKEN, args)).rejects.toThrow(ForbiddenError);
        expect(createRealmTopicsDirect).not.toHaveBeenCalled();
    });

    it('lets the admin of the realm add its topics, and not the admin of another realm', async () => {
        (createRealmTopicsDirect as jest.Mock).mockResolvedValue({ created: [], skipped: [] });
        await expect(inRealm(Realm.greece, () => mcpCreateTopics(ADMIN_TOKEN, args), realmAdmin(Realm.poland))).rejects.toThrow(ForbiddenError);
        expect(createRealmTopicsDirect).not.toHaveBeenCalled();

        await expect(inRealm(Realm.greece, () => mcpCreateTopics(ADMIN_TOKEN, args), realmAdmin(Realm.canada))).resolves.toMatchObject({ realm: 'canada' });
        expect(createRealmTopicsDirect).toHaveBeenCalledTimes(1);
    });

    it('adds the parsed topics to the realm it names, and reports the names that it skipped', async () => {
        asSuperadmin();
        (createRealmTopicsDirect as jest.Mock).mockResolvedValue({
            created: [{ id: 't1', name: 'Habitation', name_en: 'Housing' }],
            skipped: [{ name: 'Animaux', existing: { id: 't0', name: 'Animaux', name_en: 'Animals', deprecated: true } }],
        });
        const result = await inRealm(Realm.greece, () => mcpCreateTopics(SUPERADMIN_TOKEN, args));

        expect(createRealmTopicsDirect).toHaveBeenCalledWith('canada', [
            { name: 'Habitation', name_en: 'Housing', colorHex: '#c2410c', icon: 'house', description: 'Logement social.' },
            { name: 'Animaux', name_en: 'Animals', colorHex: '#e548ab', icon: null, description: 'Contrôle animalier.' },
        ]);
        expect(result).toMatchObject({ realm: 'canada', created: [{ id: 't1', name: 'Habitation' }], skipped: [{ name: 'Animaux', existing: { id: 't0', deprecated: true } }] });
        expect(result.next).toContain('un-deprecate');
    });

    it('says nothing of un-deprecating when every skipped topic is active', async () => {
        asSuperadmin();
        (createRealmTopicsDirect as jest.Mock).mockResolvedValue({
            created: [],
            skipped: [{ name: 'Animaux', existing: { id: 't0', name: 'Animaux', name_en: 'Animals', deprecated: false } }],
        });
        const result = await inRealm(Realm.greece, () => mcpCreateTopics(SUPERADMIN_TOKEN, args));

        expect(result.next).not.toContain('un-deprecate');
        expect(revalidateAfterResponse).toHaveBeenCalledWith({ paths: [{ path: '/admin/topics' }] });
    });
});

describe('populate_city', () => {
    // The SDK validates a call with cityPopulationSchema before the handler
    // runs (see server.test.ts), so the handler receives the parsed data.
    type Roles = NonNullable<CityPopulationInput['people'][number]['roles']>;
    const person = (roles: Roles) => ({ name: 'Άννα Αλεξίου', name_en: 'Anna Alexiou', name_short: 'Α. Αλεξίου', name_short_en: 'A. Alexiou', roles });
    const parsed = (roles: Roles) => cityPopulationSchema.parse({
        cityId: 'lyon',
        parties: [{ name: 'Κόμμα', name_en: 'Party', name_short: 'ΚΜ', name_short_en: 'PT', colorHex: '#112233' }],
        administrativeBodies: [{ name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council', type: 'council' }],
        people: [person(roles)],
    });

    it('saves a call whose roles all resolve', async () => {
        asSuperadmin();
        const populate = jest.spyOn(cityPopulate, 'populateCity')
            .mockResolvedValue({ partiesCount: 1, peopleCount: 1, rolesCount: 2, adminBodiesCount: 1 });
        const data = parsed([
            { type: 'party', partyName: 'Κόμμα' },
            { type: 'adminBody', administrativeBodyName: 'Δημοτικό Συμβούλιο' },
        ]);
        await expect(mcpPopulateCity(SUPERADMIN_TOKEN, data)).resolves.toMatchObject({ cityId: 'lyon', rolesCount: 2 });
        expect(populate).toHaveBeenCalledWith(data);
    });

    it('is the admin of the city\'s to call, and not another city admin\'s', async () => {
        const populate = jest.spyOn(cityPopulate, 'populateCity')
            .mockResolvedValue({ partiesCount: 1, peopleCount: 1, rolesCount: 0, adminBodiesCount: 1 });
        const data = parsed([]);
        asCityAdmin('athens');
        await expect(mcpPopulateCity(ADMIN_TOKEN, data)).rejects.toThrow(ForbiddenError);
        expect(populate).not.toHaveBeenCalled();

        asCityAdmin('lyon');
        await expect(mcpPopulateCity(ADMIN_TOKEN, data)).resolves.toMatchObject({ cityId: 'lyon' });
    });
});

describe('start_task', () => {
    it('is refused for a city that the caller does not administer', async () => {
        asCityAdmin('athens');
        await expect(mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'transcribe', force: false })).rejects.toThrow(ForbiddenError);
        expect(startMeetingTask).not.toHaveBeenCalled();
    });

    it('forwards the step and its options, and answers with the task and a poll hint', async () => {
        asCityAdmin('argos');
        (startMeetingTask as jest.Mock).mockResolvedValue({
            id: 't1', type: 'transcribe', status: 'pending', stage: null, percentComplete: null,
            createdAt: new Date('2026-09-23T10:00:00Z'), updatedAt: new Date('2026-09-23T10:00:00Z'), version: null,
        });
        const result = await mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'transcribe', force: true, videoUrl: 'https://youtu.be/x' });
        expect(startMeetingTask).toHaveBeenCalledWith('argos', 'm1', { type: 'transcribe', force: true, videoUrl: 'https://youtu.be/x' });
        expect(result).toMatchObject({ id: 't1', type: 'transcribe', status: 'pending', startedAt: '2026-09-23T10:00:00.000Z', meetingId: 'm1' });
        expect(result).not.toHaveProperty('finishedAt');
        expect(result.next).toMatch(/get_meeting/);
        // transcribe notifies nobody, so the result says nothing about notifications.
        expect(result).not.toHaveProperty('notifications');
    });

    it('lets a city admin poll the decisions of a meeting of their city', async () => {
        asCityAdmin('argos');
        (startMeetingTask as jest.Mock).mockResolvedValue({
            id: 't3', type: 'pollDecisions', status: 'pending', stage: null, percentComplete: null,
            createdAt: new Date('2026-09-23T10:00:00Z'), updatedAt: new Date('2026-09-23T10:00:00Z'), version: null,
        });

        const result = await mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'pollDecisions', force: false });

        expect(startMeetingTask).toHaveBeenCalledWith('argos', 'm1', { type: 'pollDecisions', force: false });
        expect(result).toMatchObject({ id: 't3', type: 'pollDecisions', status: 'pending' });
    });

    it('tells the agent, without a read after the start, when processAgenda and summarize notify', async () => {
        asCityAdmin('argos');
        (startMeetingTask as jest.Mock).mockResolvedValue({
            id: 't2', type: 'processAgenda', status: 'pending', stage: null, percentComplete: null,
            createdAt: new Date('2026-09-23T10:00:00Z'), updatedAt: new Date('2026-09-23T10:00:00Z'), version: null,
        });

        const result = await mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'processAgenda', force: false });

        expect(result).toMatchObject({ id: 't2', status: 'pending' });
        expect(result.notifications).toMatch(/only for a released meeting that is still news/);
        expect(result.notifications).toMatch(/get_meeting/);
    });
});

describe('create_upload_url', () => {
    const PLAN = {
        key: 'uploads/argos_2026-10-15_agenda_0a1b2c3d.pdf', publicUrl: 'https://bucket.test/k', method: 'PUT',
        headers: { 'Content-Type': 'application/pdf', 'x-amz-acl': 'public-read' }, partSize: 300_000,
        parts: [{ partNumber: 1, uploadUrl: 'https://bucket.test/put' }], expiresIn: 300, completion: null,
    };

    it('starts the upload under the city, the identifier and the kind, and answers with the plan', async () => {
        asCityAdmin('argos');
        (startUpload as jest.Mock).mockResolvedValue(PLAN);
        const result = await mcpCreateUploadUrl(ADMIN_TOKEN, {
            cityId: 'argos', kind: 'agenda', identifier: '2026-10-15', format: 'pdf', sizeBytes: 300_000,
        });

        expect(startUpload).toHaveBeenCalledWith({ cityId: 'argos', kind: 'agenda', identifier: '2026-10-15', councilMeetingId: undefined }, 'pdf', 300_000);
        expect(result).toMatchObject(PLAN);
        expect(result.next).toMatch(/exactly these headers/);
        expect(result.next).toMatch(/agendaUrl to create_meeting/);
    });

    it('names minutes by their meeting, so that the task of that meeting can read them', async () => {
        asCityAdmin('argos');
        (startUpload as jest.Mock).mockResolvedValue({ ...PLAN, headers: { 'Content-Type': 'application/pdf' } });
        const result = await mcpCreateUploadUrl(ADMIN_TOKEN, {
            cityId: 'argos', kind: 'municipalMinutes', identifier: '2026-10-15', meetingId: 'm1', format: 'pdf', sizeBytes: 300_000,
        });

        expect(requireVisibleMeeting).toHaveBeenCalledWith('argos', 'm1', ADMIN_TOKEN);
        expect(startUpload).toHaveBeenCalledWith(
            { cityId: 'argos', kind: 'municipalMinutes', identifier: '2026-10-15', councilMeetingId: 'm1' }, 'pdf', 300_000,
        );
        expect(result.next).not.toMatch(/x-amz-acl/);
        expect(result.next).toMatch(/update_meeting of the same meeting/);
    });

    it('refuses minutes with no meeting', async () => {
        asCityAdmin('argos');
        await expect(mcpCreateUploadUrl(ADMIN_TOKEN, {
            cityId: 'argos', kind: 'municipalMinutes', identifier: '2026-10-15', format: 'pdf', sizeBytes: 300_000,
        })).rejects.toThrow(BadRequestError);
        expect(startUpload).not.toHaveBeenCalled();
    });

    it('tells how to send the parts and to complete them, when the file goes up in parts', async () => {
        asCityAdmin('argos');
        (startUpload as jest.Mock).mockResolvedValue({ ...PLAN, headers: {}, completion: { uploadId: 'u1', token: 't' } });
        const result = await mcpCreateUploadUrl(ADMIN_TOKEN, {
            cityId: 'argos', kind: 'recording', identifier: '2026-10-15', format: 'mp4', sizeBytes: 12_300_000_000,
        });

        expect(result.next).toMatch(/split -b <partSize>/);
        expect(result.next).toMatch(/complete_upload/);
        expect(result.next).toMatch(/youtubeUrl/);
    });

    it('takes a decision that is not on Diavgeia, and points to link_decision', async () => {
        asCityAdmin('argos');
        (startUpload as jest.Mock).mockResolvedValue(PLAN);
        const result = await mcpCreateUploadUrl(ADMIN_TOKEN, {
            cityId: 'argos', kind: 'decision', identifier: '116-2026', format: 'pdf', sizeBytes: 300_000,
        });

        expect(startUpload).toHaveBeenCalledWith({ cityId: 'argos', kind: 'decision', identifier: '116-2026' }, 'pdf', 300_000);
        expect(result.next).toMatch(/pdfUrl, with the decision number, to link_decision/);
    });
});

describe('complete_upload', () => {
    const ARGS = { cityId: 'argos', key: 'uploads/argos_2026-10-15_recording_0a1b2c3d.mp4', uploadId: 'u1', token: 't', sizeBytes: 2e9 };

    it('completes an upload of the city', async () => {
        asCityAdmin('argos');
        (completeUpload as jest.Mock).mockResolvedValue({ key: ARGS.key, publicUrl: 'https://bucket.test/k', sizeBytes: 2e9 });
        const result = await mcpCompleteUpload(ADMIN_TOKEN, ARGS);

        expect(completeUpload).toHaveBeenCalledWith(ARGS);
        expect(result).toMatchObject({ publicUrl: 'https://bucket.test/k', sizeBytes: 2e9 });
    });

    it('refuses a key of another city, even to an admin of both', async () => {
        asCityAdmin('argos', 'athens');
        await expect(mcpCompleteUpload(ADMIN_TOKEN, { ...ARGS, cityId: 'athens' })).rejects.toThrow(BadRequestError);
        expect(completeUpload).not.toHaveBeenCalled();
    });
});

describe('administrative body tools', () => {
    const STORED = {
        id: 'committee', cityId: 'argos', name: 'Δημοτική Επιτροπή', name_en: 'Municipal Committee', type: 'committee', tier: 'primary',
        notificationBehavior: 'NOTIFICATIONS_APPROVAL', youtubeChannelUrl: null, diavgeiaUnitIds: ['123'], place: null,
        showUnreviewedTranscript: true, decisionConventions: null, createdAt: new Date(), updatedAt: new Date(),
    };

    it('creates the body through the shared write and returns it with its page', async () => {
        asSuperadmin();
        (createAdministrativeBodyDirect as jest.Mock).mockResolvedValue(STORED);
        const result = await mcpCreateAdministrativeBody(SUPERADMIN_TOKEN, {
            cityId: 'argos', name: 'Δημοτική Επιτροπή', name_en: 'Municipal Committee', type: 'committee', diavgeiaUnitIds: ['123'],
        });
        expect(createAdministrativeBodyDirect).toHaveBeenCalledWith({
            cityId: 'argos', name: 'Δημοτική Επιτροπή', name_en: 'Municipal Committee', type: 'committee', diavgeiaUnitIds: ['123'],
        });
        expect(revalidateAfterBodyWrite).toHaveBeenCalledWith(null, STORED);
        expect(result.administrativeBody).toMatchObject({ id: 'committee', tier: 'primary', diavgeiaUnitIds: ['123'] });
        expect(result.administrativeBody.url).toMatch(/\/argos\/bodies\/committee$/);
    });

    // G5 of #1050: the write answers with the whole row, and the tools do not pass the name of the secretary on.
    it('does not return the stored name of the secretary of a body, from the create or from the update', async () => {
        asSuperadmin();
        const stored = { ...STORED, secretaryName: 'Secretary-name-marker' };
        (createAdministrativeBodyDirect as jest.Mock).mockResolvedValue(stored);
        (editAdministrativeBodyDirect as jest.Mock).mockResolvedValue({ before: stored, body: { ...stored, place: 'Αίθουσα' } });

        const created = await mcpCreateAdministrativeBody(SUPERADMIN_TOKEN, { cityId: 'argos', name: 'Δημοτική Επιτροπή', name_en: 'Municipal Committee', type: 'committee' });
        const updated = await mcpUpdateAdministrativeBody(SUPERADMIN_TOKEN, { cityId: 'argos', bodyId: 'committee', place: 'Αίθουσα' });

        expect(JSON.stringify([created, updated])).not.toContain('Secretary-name-marker');
        expect(JSON.stringify([created, updated])).not.toContain('secretaryName');
    });

    it('refuses an unknown city before it writes', async () => {
        asSuperadmin();
        (requireRealmCity as jest.Mock).mockRejectedValueOnce(new NotFoundError('Unknown municipality: nowhere. See list_cities.'));
        await expect(mcpCreateAdministrativeBody(SUPERADMIN_TOKEN, { cityId: 'nowhere', name: 'Επιτροπή', name_en: 'Committee', type: 'committee' }))
            .rejects.toThrow(NotFoundError);
        expect(createAdministrativeBodyDirect).not.toHaveBeenCalled();
    });

    it('refuses a body of another city before it writes', async () => {
        asSuperadmin();
        (requireCityBodies as jest.Mock).mockRejectedValueOnce(new NotFoundError('Unknown administrative body for argos: other. See get_city.'));
        await expect(mcpUpdateAdministrativeBody(SUPERADMIN_TOKEN, { cityId: 'argos', bodyId: 'other', name: 'Επιτροπή' }))
            .rejects.toThrow(NotFoundError);
        expect(editAdministrativeBodyDirect).not.toHaveBeenCalled();
    });

    it('updates only the fields passed, and refreshes from the stored type and tier', async () => {
        asSuperadmin();
        const before = STORED;
        (editAdministrativeBodyDirect as jest.Mock).mockResolvedValue({ before, body: { ...STORED, tier: 'secondary', diavgeiaUnitIds: ['456'] } });
        const result = await mcpUpdateAdministrativeBody(SUPERADMIN_TOKEN, {
            cityId: 'argos', bodyId: 'committee', tier: 'secondary', place: null, diavgeiaUnitIds: ['456'],
        });
        expect(requireCityBodies).toHaveBeenCalledWith('argos', ['committee']);
        expect(editAdministrativeBodyDirect).toHaveBeenCalledWith('committee', { tier: 'secondary', place: null, diavgeiaUnitIds: ['456'] });
        expect(revalidateAfterBodyWrite).toHaveBeenCalledWith(before, expect.objectContaining({ tier: 'secondary' }));
        expect(result.administrativeBody.tier).toBe('secondary');
        // The hall was already empty, so it is not a change. The old unit list stays readable.
        expect(result.changes).toEqual({
            tier: { before: 'primary', after: 'secondary' },
            diavgeiaUnitIds: { before: ['123'], after: ['456'] },
        });
    });

    it('reports no change for a resent unit list and for null on an empty channel', async () => {
        asSuperadmin();
        (editAdministrativeBodyDirect as jest.Mock).mockResolvedValue({ before: STORED, body: { ...STORED, diavgeiaUnitIds: ['123'] } });
        const result = await mcpUpdateAdministrativeBody(SUPERADMIN_TOKEN, {
            cityId: 'argos', bodyId: 'committee', diavgeiaUnitIds: ['123'], youtubeChannelUrl: null,
        });
        expect(result.changes).toEqual({});
        expect(confirmDecisionConventionsDirect).not.toHaveBeenCalled();
        expect(rederiveMeetingsOfBody).not.toHaveBeenCalled();
    });

    describe('with decision conventions', () => {
        const VALUES = {
            rollCallLayout: 'present_and_absent' as const, presentListMeaning: 'opening' as const, attendanceChangeAnchors: ['agenda_item' as const],
            statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: true, namedVoters: 'dissenters_only' as const, mayorStatedSeparately: false, listOmitsSecretary: false,
        };
        const PROFILED = { ...VALUES, version: 1 as const, usesSubstitutes: false, provenance: { source: 'profile' as const, profiledAt: '2026-09-13', documentsSampled: 40 } };

        const update = async (stored: typeof PROFILED | null, args: object) => {
            asSuperadmin();
            const row = { ...STORED, decisionConventions: stored };
            (editAdministrativeBodyDirect as jest.Mock).mockResolvedValue({ before: STORED, body: row });
            (confirmDecisionConventionsDirect as jest.Mock).mockImplementation(async (_id, decisionConventions) => ({ ...row, decisionConventions }));
            return mcpUpdateAdministrativeBody(SUPERADMIN_TOKEN, { cityId: 'argos', bodyId: 'committee', ...args });
        };

        it('confirms them as the owner of the token, and derives the meetings of the body again', async () => {
            const survey = { profiledAt: '2026-11-25', documentsSampled: 57 };
            const result = await update(null, { decisionConventions: { ...VALUES, survey } });
            const written = { ...VALUES, version: 1, provenance: { ...survey, source: 'manual' } };
            expect(confirmDecisionConventionsDirect).toHaveBeenCalledWith('committee', written, 'bot');
            expect(rederiveMeetingsOfBody).toHaveBeenCalledWith('committee');
            expect(result.administrativeBody.decisionConventions).toEqual(written);
            expect(result.changes).toEqual({ decisionConventions: { before: null, after: written } });
        });

        it('keeps the stored survey when the call names none, and shows the record it replaced', async () => {
            const result = await update(PROFILED, { decisionConventions: VALUES });
            expect(confirmDecisionConventionsDirect).toHaveBeenCalledWith('committee', expect.objectContaining({
                provenance: { source: 'manual', profiledAt: '2026-09-13', documentsSampled: 40 },
            }), 'bot');
            expect(result.changes).toMatchObject({ decisionConventions: { before: PROFILED } });
        });
    });
});

/**
 * The permission matrix, in one place: which caller each admin function
 * refuses before it touches anything. The write collaborators are mocked, so
 * a refusal that came after a write would show as a call on them.
 */
describe('permission matrix', () => {
    const CITY = {
        id: 'lyon', name: 'Lyon', name_en: 'Lyon', name_municipality: 'Ville de Lyon',
        name_municipality_en: 'City of Lyon', timezone: 'Europe/Paris', authorityType: 'municipality' as const,
    };
    const COUNCIL = cityPopulationSchema.parse({
        cityId: 'argos', parties: [], administrativeBodies: [{ name: 'Συμβούλιο', name_en: 'Council', type: 'council' }], people: [],
    });

    const TOPICS = createTopicsToolInput.parse({
        realm: 'greece',
        topics: [{ name: 'Στέγαση', name_en: 'Housing', colorHex: '#c2410c', icon: 'house', description: 'Κοινωνική κατοικία.' }],
    });

    const cityScoped = {
        create_meeting: (id: McpIdentityArg) => mcpCreateMeeting(id, MEETING),
        update_meeting: (id: McpIdentityArg) => mcpUpdateMeeting(id, { cityId: 'argos', meetingId: 'm1', sessionNumber: 4 }),
        start_task: (id: McpIdentityArg) => mcpStartTask(id, { cityId: 'argos', meetingId: 'm1', type: 'transcribe', force: false }),
        create_upload_url: (id: McpIdentityArg) => mcpCreateUploadUrl(id, {
            cityId: 'argos', kind: 'agenda', identifier: '2026-10-15', format: 'pdf', sizeBytes: 1000,
        }),
        complete_upload: (id: McpIdentityArg) => mcpCompleteUpload(id, {
            cityId: 'argos', key: 'uploads/argos_x_recording_0a1b2c3d.mp4', uploadId: 'u1', token: 't', sizeBytes: 2e9,
        }),
        populate_city: (id: McpIdentityArg) => mcpPopulateCity(id, COUNCIL),
        update_city_boundary: (id: McpIdentityArg) => mcpUpdateCity(id, { cityId: 'argos', geojson: '{}' }),
    };
    // The tools that came after the roles keep their rule: a superadmin only.
    const superadminOnly = {
        update_city_settings: (id: McpIdentityArg) => mcpUpdateCity(id, { cityId: 'argos', diavgeiaUid: '6314' }),
        create_administrative_body: (id: McpIdentityArg) => mcpCreateAdministrativeBody(id, { cityId: 'argos', name: 'Επιτροπή', name_en: 'Committee', type: 'committee' }),
        update_administrative_body: (id: McpIdentityArg) => mcpUpdateAdministrativeBody(id, { cityId: 'argos', bodyId: 'committee', name: 'Επιτροπή' }),
        get_meeting_decisions: (id: McpIdentityArg) => mcpGetMeetingDecisions(id, { cityId: 'argos', meetingId: 'm1' }),
        get_decision_reading: (id: McpIdentityArg) => mcpGetDecisionReading(id, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }),
        rederive_meeting: (id: McpIdentityArg) => mcpRederiveMeeting(id, { cityId: 'argos', meetingId: 'm1' }),
        reset_decision_reading: (id: McpIdentityArg) => mcpResetDecisionReading(id, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }),
        link_decision: (id: McpIdentityArg) => mcpLinkDecision(id, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', candidateId: 'c1' }),
        unlink_decision: (id: McpIdentityArg) => mcpUnlinkDecision(id, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }),
        dismiss_candidate: (id: McpIdentityArg) => mcpDismissCandidate(id, { cityId: 'argos', meetingId: 'm1', candidateId: 'c1' }),
    };
    // A city is created and published under a realm, and the topics are the
    // realm's: the admin of a city holds nothing there.
    const realmScoped = {
        create_city: (id: McpIdentityArg) => mcpCreateCity(id, CITY),
        update_city_demo: (id: McpIdentityArg) => mcpUpdateCity(id, { cityId: 'argos', status: 'demo' }),
        create_topics: (id: McpIdentityArg) => mcpCreateTopics(id, TOPICS),
    };
    type McpIdentityArg = Parameters<typeof mcpCreateMeeting>[0];
    const writes = () => [
        createMeetingWithEffects, updateMeetingWithEffects, startMeetingTask, createCityDirect, populateCity, applyCityUpdateDirect, startUpload,
        completeUpload, createRealmTopicsDirect, createAdministrativeBodyDirect, editAdministrativeBodyDirect, linkCandidate, saveDecision, unlinkDecision, dismissCandidate, undismissCandidate,
        rederiveMeetingOnRequest, resetReading,
    ].map(fn => (fn as jest.Mock).mock.calls.length).reduce((a, b) => a + b, 0);

    const all = { ...cityScoped, ...realmScoped, ...superadminOnly };

    it.each(Object.keys(all))('%s refuses an anonymous caller', async name => {
        await expect(all[name as keyof typeof all](null)).rejects.toThrow(UnauthorizedError);
        expect(writes()).toBe(0);
    });

    it.each(Object.keys(all))('%s refuses a token whose owner administers nothing', async name => {
        mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: [grant({ partyId: 'p1' })] });
        await expect(all[name as keyof typeof all](ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        expect(writes()).toBe(0);
    });

    it.each(Object.keys(cityScoped))('%s refuses the administrator of another city', async name => {
        asCityAdmin('athens');
        await expect(cityScoped[name as keyof typeof cityScoped](ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        expect(writes()).toBe(0);
    });

    it.each(Object.keys(realmScoped))('%s refuses a city administrator', async name => {
        asCityAdmin('argos');
        await expect(realmScoped[name as keyof typeof realmScoped](ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        expect(writes()).toBe(0);
    });

    it.each(Object.keys(superadminOnly))('%s refuses a city administrator', async name => {
        asCityAdmin('argos');
        await expect(superadminOnly[name as keyof typeof superadminOnly](ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        expect(writes()).toBe(0);
    });

    it.each(Object.keys(superadminOnly))('%s refuses the administrator of the realm', async name => {
        mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: [realmGrant(Realm.greece)] });
        await expect(superadminOnly[name as keyof typeof superadminOnly](ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        expect(writes()).toBe(0);
    });
});

// A body admin may move a meeting between two bodies that they both hold.
describe('an administrator of two bodies', () => {
    beforeEach(() => {
        mockUserFindUnique.mockResolvedValue({
            isSuperAdmin: false,
            administers: [bodyGrant('council', 'argos'), bodyGrant('committee', 'argos')],
        });
        (updateMeetingWithEffects as jest.Mock).mockResolvedValue({
            id: 'm1', cityId: 'argos', name: 'n', name_en: 'n', dateTime: new Date(), youtubeUrl: null,
            agendaUrl: null, administrativeBody: { name: 'Committee' }, released: false,
        });
    });

    it('moves a meeting from one of their bodies to the other, and not to no body', async () => {
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: 'committee' }))
            .resolves.toMatchObject({ id: 'm1' });
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', administrativeBodyId: null }))
            .rejects.toThrow(ForbiddenError);
        expect(updateMeetingWithEffects).toHaveBeenCalledTimes(1);
    });
});


describe('inspect_media', () => {
    const source = { kind: 'yt-dlp', title: 'Council' };
    beforeEach(() => { global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ supported: true, source }) }); });
    it.each(['city', 'body', 'superadmin'])('allows a %s admin without any meeting', async role => {
        if (role === 'city') asCityAdmin('argos');
        else if (role === 'body') asBodyAdmin('committee', 'argos');
        else asSuperadmin();
        await expect(mcpInspectMedia(ADMIN_TOKEN, { url: 'https://example.org/video' })).resolves.toEqual({ supported: true, source });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(mockMeetingFindUnique).not.toHaveBeenCalled();
    });
    it('refuses anonymous and ordinary users before fetching', async () => {
        await expect(mcpInspectMedia(null, { url: 'https://example.org/video' })).rejects.toThrow(UnauthorizedError);
        await expect(mcpInspectMedia(ADMIN_TOKEN, { url: 'https://example.org/video' })).rejects.toThrow(ForbiddenError);
        expect(fetch).not.toHaveBeenCalled();
    });
    it.each(['bad-url', 'file:///etc/passwd', 'javascript:alert(1)'])('refuses %s without fetching', async url => {
        asSuperadmin();
        await expect(mcpInspectMedia(ADMIN_TOKEN, { url })).rejects.toThrow();
        expect(fetch).not.toHaveBeenCalled();
    });
});


it('start_task starts directly without an inspection preflight', async () => {
    asCityAdmin('argos');
    global.fetch = jest.fn();
    (startMeetingTask as jest.Mock).mockResolvedValue({ id: 'accepted', type: 'transcribe', status: 'pending', stage: null, percentComplete: null, version: 6, createdAt: new Date(), updatedAt: new Date(), error: null });
    await mcpStartTask(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', type: 'transcribe', force: false });
    expect(startMeetingTask).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
});


describe('release a meeting through the token rights', () => {
    const args = { cityId: 'argos', meetingId: 'm1', released: true, dryRun: false };
    const outlook = { notis: { phase: null, reason: 'archive' }, email: { phase: null, outcome: { kind: 'none', reason: 'archive' }, recipients: 0 } };
    beforeEach(() => {
        (getReleaseOutlook as jest.Mock).mockReset().mockResolvedValue(outlook);
        (setMeetingReleaseDirect as jest.Mock).mockReset().mockResolvedValue({ meeting: { id: 'm1', cityId: 'argos', released: true }, changed: true });
    });
    it.each([null, ADMIN_TOKEN])('refuses a caller without meeting rights (%s)', async identity => {
        await expect(mcpUpdateMeeting(identity, args)).rejects.toThrow();
        expect(setMeetingReleaseDirect).not.toHaveBeenCalled();
        expect(getReleaseOutlook).not.toHaveBeenCalled();
    });
    it('refuses an administrator of another body', async () => {
        asBodyAdmin('committee', 'argos');
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, args)).rejects.toThrow(ForbiddenError);
        expect(setMeetingReleaseDirect).not.toHaveBeenCalled();
    });
    it('allows the administrator of the meeting body', async () => {
        asBodyAdmin('council', 'argos');
        expect(await mcpUpdateMeeting(ADMIN_TOKEN, args)).toMatchObject({ released: true, changed: true, notifications: outlook });
        expect(setMeetingReleaseDirect).toHaveBeenCalledWith('argos', 'm1', true);
    });
    it('checks realm visibility before reading notification recipients or writing', async () => {
        asCityAdmin('argos');
        (requireVisibleMeeting as jest.Mock).mockRejectedValueOnce(new NotFoundError('Meeting not found'));
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, args)).rejects.toThrow(NotFoundError);
        expect(setMeetingReleaseDirect).not.toHaveBeenCalled();
        expect(getReleaseOutlook).not.toHaveBeenCalled();
    });
    it('previews notifications without releasing the draft', async () => {
        asCityAdmin('argos');
        expect(await mcpUpdateMeeting(ADMIN_TOKEN, { ...args, dryRun: true })).toMatchObject({ dryRun: true, released: false, changed: false, notifications: outlook });
        expect(setMeetingReleaseDirect).not.toHaveBeenCalled();
    });
    it('reports an already released meeting without claiming a new change', async () => {
        asSuperadmin();
        (setMeetingReleaseDirect as jest.Mock).mockResolvedValueOnce({ meeting: { id: 'm1', cityId: 'argos', released: true }, changed: false });
        expect(await inRealm('sweden', () => mcpUpdateMeeting(SUPERADMIN_TOKEN, args))).toMatchObject({ released: true, changed: false, url: 'https://se.opencouncil.eu/argos/m1' });
    });
    it.each([true, false])('reports no notification effects for an already released meeting (dryRun=%s)', async dryRun => {
        asCityAdmin('argos');
        (requireVisibleMeeting as jest.Mock).mockResolvedValueOnce({ released: true, administrativeBodyId: 'council', locale: 'el' });
        (getReleaseOutlook as jest.Mock).mockResolvedValueOnce({ email: { outcome: { kind: 'sends' }, recipients: 5 } });
        (setMeetingReleaseDirect as jest.Mock).mockResolvedValueOnce({ meeting: { released: true }, changed: false });
        expect(await mcpUpdateMeeting(ADMIN_TOKEN, { ...args, dryRun })).toMatchObject({ released: true, changed: false, notifications: null });
        expect(getReleaseOutlook).not.toHaveBeenCalled();
    });
    it('preserves a lifecycle refusal for the tool error handler', async () => {
        asCityAdmin('argos');
        (setMeetingReleaseDirect as jest.Mock).mockRejectedValueOnce(new LifecycleRuleError('laterMeetingReleased', 'A later meeting is public'));
        await expect(mcpUpdateMeeting(ADMIN_TOKEN, args)).rejects.toMatchObject({ code: 'laterMeetingReleased' });
    });
});


describe('unrelease through update_meeting', () => {
    const args = { cityId: 'argos', meetingId: 'm1', released: false };
    beforeEach(() => {
        asCityAdmin('argos');
        (requireVisibleMeeting as jest.Mock).mockResolvedValue({ released: true, administrativeBodyId: 'council', locale: 'el' });
        (setMeetingReleaseDirect as jest.Mock).mockReset().mockResolvedValue({ meeting: { released: false }, changed: true });
        (getReleaseOutlook as jest.Mock).mockReset();
    });
    it('uses the existing unrelease lifecycle without requesting a release notification outlook', async () => {
        expect(await mcpUpdateMeeting(ADMIN_TOKEN, args)).toMatchObject({ released: false, changed: true, notifications: null });
        expect(setMeetingReleaseDirect).toHaveBeenCalledWith('argos', 'm1', false);
        expect(getReleaseOutlook).not.toHaveBeenCalled();
    });
    it('previews an unrelease without hiding the meeting', async () => {
        expect(await mcpUpdateMeeting(ADMIN_TOKEN, { ...args, dryRun: true })).toMatchObject({ released: true, changed: false, notifications: null });
        expect(setMeetingReleaseDirect).not.toHaveBeenCalled();
    });
});

describe('get_meeting_decisions', () => {
    const VIEW = {
        subjects: [
            { id: 's1', name: 'Τροποποίηση ΟΕΥ', agendaSectionIndex: null, agendaItemIndex: 1, nonAgendaReason: null },
            { id: 's2', name: 'Παραχώρηση χώρου', agendaSectionIndex: null, agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' },
        ],
        decisions: [{
            id: 'd1', subjectId: 's1', ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: 'ΑΔΣ116/2026',
            title: 'Έγκριση τροποποίησης ΟΕΥ', pdfUrl: 'https://diavgeia.gov.gr/doc/ΨΡΩ4Ω9Ρ-ΛΞΛ', candidateBacked: true,
            // 00:30 in Athens on 5 October: the city's calendar date, as the candidates carry it.
            publishDate: new Date('2026-10-04T21:30:00Z'),
            // The page names the session of 30 September, as item 4: neither is this subject of this meeting.
            meetingDate: new Date('2026-09-30T00:00:00Z'), declaredItemNumber: 4, declaredOutOfAgenda: false,
            excerpt: 'long text', extractorVersion: '4', createdBy: { name: null, email: 'admin@example.org' },
        }],
        candidates: [{
            id: 'c1', ada: '9ΩΠΦΩ9Ρ-7ΛΖ', title: 'Αντικατάσταση μέλους', pdfUrl: 'https://diavgeia.gov.gr/doc/9ΩΠΦΩ9Ρ-7ΛΖ',
            publishDate: '2026-10-05', meetingDate: '2026-09-30', decisionNumber: '120/2026', readStatus: 'ok',
            subjectId: 's2', confidence: 0.8, reasoning: 'title match', conflict: null,
        }],
        extractedData: [{ subjectId: 's1' }],
        derivation: { attendance: [], votes: [], rollCall: [], events: [], issues: [] },
    };

    beforeEach(() => jest.clearAllMocks());

    it('answers with each subject and its decision, with its protocol number, its publication date and its candidate backing, the candidates and the lookups, and nothing the page alone draws', async () => {
        asSuperadmin();
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue(VIEW);
        (getRecentAdaLookups as jest.Mock).mockResolvedValue([{
            taskId: 't9', ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', requestedAt: new Date('2026-10-08T20:00:00Z'),
            outcome: { state: 'found', candidateId: null, organizationLabel: null, linkedTo: null },
        }]);

        const result = await mcpGetMeetingDecisions(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(getMeetingDecisionsView).toHaveBeenCalledWith('argos', 'm1');
        expect(result.subjects).toEqual([
            {
                subjectId: 's1', agendaItemIndex: 1, outOfAgenda: false, name: 'Τροποποίηση ΟΕΥ',
                decision: {
                    ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: 'ΑΔΣ116/2026', title: 'Έγκριση τροποποίησης ΟΕΥ',
                    pdfUrl: 'https://diavgeia.gov.gr/doc/ΨΡΩ4Ω9Ρ-ΛΞΛ', publishDate: '2026-10-05', read: true,
                    statedSessionDate: '2026-09-30', statedItem: { number: 4, outOfAgenda: false },
                    candidateBacked: true, linkedBy: 'person',
                },
            },
            { subjectId: 's2', agendaItemIndex: null, outOfAgenda: true, name: 'Παραχώρηση χώρου', decision: null },
        ]);
        expect(result.candidates).toEqual([{
            candidateId: 'c1', ada: '9ΩΠΦΩ9Ρ-7ΛΖ', decisionNumber: '120/2026', title: 'Αντικατάσταση μέλους',
            pdfUrl: 'https://diavgeia.gov.gr/doc/9ΩΠΦΩ9Ρ-7ΛΖ', publishDate: '2026-10-05', proposedSubjectId: 's2',
            confidence: 0.8, linkedElsewhere: null,
        }]);
        // The date of the meeting on the city's calendar, to compare with the date that the page states.
        expect(result.meetingDate).toBe('2026-10-05');
        expect(result.adaLookups).toEqual([{
            ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', taskId: 't9', requestedAt: '2026-10-08T20:00:00.000Z',
            outcome: { state: 'found', candidateId: null, organizationLabel: null, linkedTo: null },
        }]);
        expect(result.issues).toEqual([]);
        expect(JSON.stringify(result)).not.toMatch(/admin@example\.org|long text|derivation|extractedData/);
    });

    it('gives the date of a meeting that is on the next day in the city than in UTC as the date in the city', async () => {
        asSuperadmin();
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue(VIEW);
        (getRecentAdaLookups as jest.Mock).mockResolvedValue([]);
        // 00:30 in Athens on 5 October.
        (requireVisibleMeeting as jest.Mock).mockResolvedValueOnce({ released: true, dateTime: new Date('2026-10-04T21:30:00Z'), administrativeBodyId: 'council', locale: 'el' });

        const result = await mcpGetMeetingDecisions(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(result.meetingDate).toBe('2026-10-05');
    });

    it('names the member that an issue is about, and gives the sentence of the document behind it', async () => {
        asSuperadmin();
        (getRecentAdaLookups as jest.Mock).mockResolvedValue([]);
        mockPersonFindMany.mockResolvedValue([{ id: 'p7', name: 'Μαρία Παππά' }]);
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue({
            ...VIEW,
            derivation: {
                ...VIEW.derivation,
                issues: [
                    { code: 'CHANGE_NOT_CORROBORATED', source: 'decision', subjectId: 's1', personId: 'p7', rawText: 'αποχώρησε η κ. Παππά', params: { stated: 1, total: 5 } },
                    { code: 'INCOMPLETE_READ', source: 'decision', subjectId: 's1', params: {} },
                ],
            },
        });

        const { issues } = await mcpGetMeetingDecisions(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(mockPersonFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { cityId: 'argos', id: { in: ['p7'] } } }));
        expect(issues).toEqual([
            expect.objectContaining({ code: 'CHANGE_NOT_CORROBORATED', subjectId: 's1', member: 'Μαρία Παππά', quote: 'αποχώρησε η κ. Παππά' }),
            expect.objectContaining({ code: 'INCOMPLETE_READ', severity: 'error', subjectId: 's1', member: null, quote: null }),
        ]);
        for (const issue of issues) expect(issue.message).toEqual(expect.any(String));
    });

    it('names a presiding member with a match from the roster, and keeps the printed name of one without', async () => {
        asSuperadmin();
        (getRecentAdaLookups as jest.Mock).mockResolvedValue([]);
        const roster = [{ id: 'p1', name: 'Παπαδόπουλος Γιώργος' }];
        mockPersonFindMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
            Promise.resolve(roster.filter(p => where.id.in.includes(p.id))));
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue({
            ...VIEW,
            derivation: {
                ...VIEW.derivation,
                issues: [{ code: 'PRESIDING_DISAGREES', source: 'decision', params: {
                    presiding: [{ personId: 'p1', name: 'Γ. Παπαδόπουλος' }, { personId: null, name: 'Κ. Δήμου' }],
                } }],
            },
        });

        const { issues } = await mcpGetMeetingDecisions(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(issues).toEqual([expect.objectContaining({ code: 'PRESIDING_DISAGREES', member: null })]);
        expect(issues[0].message).toContain('(Παπαδόπουλος Γιώργος, Κ. Δήμου)');
        expect(issues[0].message).not.toMatch(/Γ\. Παπαδόπουλος|p1/);
    });

    it('is refused to a city administrator, who uses the decisions page', async () => {
        asCityAdmin('argos');
        await expect(mcpGetMeetingDecisions(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' })).rejects.toThrow(ForbiddenError);
        expect(getMeetingDecisionsView).not.toHaveBeenCalled();
    });
});

describe('get_decision_reading', () => {
    const EXTRACTION = {
        subjectId: 's1', excerpt: 'long text', references: 'long text',
        rollCall: { layout: 'present_and_absent', composition: [], present: ['Α. Αλφα', 'Β. Βήτα'], absent: [], presentIds: ['p1', 'p2'], absentIds: [] },
        voteResult: 'κατά πλειοψηφία', voteDetails: [{ personId: 'p2', name: 'Β. Βήτα', vote: 'AGAINST' }], unmatchedMembers: [],
    };
    const DECISION = {
        id: 'd1', subjectId: 's1', ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: null, title: 'Έγκριση',
        pdfUrl: 'https://diavgeia.gov.gr/doc/ΨΡΩ4Ω9Ρ-ΛΞΛ', publishDate: null, candidateBacked: true,
        meetingDate: new Date('2026-10-05T00:00:00Z'), declaredItemNumber: 1, declaredOutOfAgenda: false,
        extractorVersion: '4', taskId: 't4', createdBy: null,
    };
    const DERIVED = {
        attendance: [
            { subjectId: 's1', personId: 'p1', status: 'PRESENT', origin: 'stated' },
            { subjectId: 's1', personId: 'p2', status: 'PRESENT', origin: 'derived' },
            { subjectId: 's2', personId: 'p1', status: 'PRESENT', origin: 'derived' },
        ],
        votes: [
            { subjectId: 's1', personId: 'p1', voteType: 'FOR', origin: 'inferred' },
            { subjectId: 's1', personId: 'p2', voteType: 'AGAINST', origin: 'stated' },
        ],
        rollCall: [], events: [],
        issues: [
            { code: 'TALLY_MISMATCH', source: 'decision', subjectId: 's1', params: { diffs: [] } },
            { code: 'INCOMPLETE_READ', source: 'decision', subjectId: 's2', params: {} },
        ],
    };
    const STORED = {
        subjectId: 's1',
        attendance: [{ personId: 'p1', personName: 'Άννα Αλφα', status: 'PRESENT' }, { personId: 'p2', personName: 'Βασίλης Βήτα', status: 'PRESENT' }],
        votes: [{ personId: 'p1', personName: 'Άννα Αλφα', voteType: 'FOR' }, { personId: 'p2', personName: 'Βασίλης Βήτα', voteType: 'AGAINST' }],
    };
    const view = (over: Record<string, unknown> = {}) => ({
        subjects: [
            { id: 's1', name: 'Τροποποίηση ΟΕΥ', agendaSectionIndex: null, agendaItemIndex: 1, nonAgendaReason: null },
            { id: 's2', name: 'Παραχώρηση χώρου', agendaSectionIndex: null, agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' },
        ],
        decisions: [DECISION], candidates: [], extractedData: [STORED], derivation: DERIVED, ...over,
    });
    /** The row of s1 as the tool reads it: the document fields with the reading, which the view leaves out. */
    const holds = (over: Record<string, unknown> = {}) => (getHeldDecision as jest.Mock).mockImplementation(
        async (subjectId: string) => subjectId === 's1' ? { ...DECISION, extraction: EXTRACTION, ...over } : null,
    );
    const read = (subjectId = 's1') => mcpGetDecisionReading(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId });

    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
        mockPersonFindMany.mockResolvedValue([{ id: 'p1', name: 'Άννα Αλφα' }, { id: 'p2', name: 'Βασίλης Βήτα' }]);
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue(view());
        holds();
    });

    it('answers with what the reader stored from the page, without the long texts', async () => {
        const result = await read();

        expect(getMeetingDecisionsView).toHaveBeenCalledWith('argos', 'm1');
        expect(result.subject).toEqual({ agendaItemIndex: 1, outOfAgenda: false, name: 'Τροποποίηση ΟΕΥ' });
        expect(result.decision).toMatchObject({ ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', read: true, statedSessionDate: '2026-10-05', statedItem: { number: 1, outOfAgenda: false } });
        expect(result.meetingDate).toBe('2026-10-05');
        expect(result.reading).toEqual({
            extractorVersion: '4',
            stated: {
                rollCall: EXTRACTION.rollCall, voteResult: 'κατά πλειοψηφία',
                voteDetails: [{ personId: 'p2', name: 'Β. Βήτα', vote: 'AGAINST' }], unmatchedMembers: [],
            },
        });
        expect(JSON.stringify(result)).not.toMatch(/long text/);
    });

    it('gives the date of a meeting that is on the next day in the city than in UTC as the date in the city', async () => {
        // 00:30 in Athens on 5 October.
        (requireVisibleMeeting as jest.Mock).mockResolvedValueOnce({ released: true, dateTime: new Date('2026-10-04T21:30:00Z'), administrativeBodyId: 'council', locale: 'el' });
        expect((await read()).meetingDate).toBe('2026-10-05');
    });

    it('gives the item that the page states when it states that the subject is out of the agenda and gives no number', async () => {
        holds({ declaredItemNumber: null, declaredOutOfAgenda: true });
        expect((await read()).decision).toMatchObject({ statedItem: { number: null, outOfAgenda: true } });
    });

    it('answers with the derived rows of the subject alone, each with the name of the person and its origin', async () => {
        const result = await read();

        expect(result.derived).toEqual({
            refusal: null,
            attendance: [
                { personId: 'p1', person: 'Άννα Αλφα', status: 'PRESENT', origin: 'stated' },
                { personId: 'p2', person: 'Βασίλης Βήτα', status: 'PRESENT', origin: 'derived' },
            ],
            votes: [
                { personId: 'p1', person: 'Άννα Αλφα', vote: 'FOR', origin: 'inferred' },
                { personId: 'p2', person: 'Βασίλης Βήτα', vote: 'AGAINST', origin: 'stated' },
            ],
        });
        expect(result.issues).toEqual([expect.objectContaining({ code: 'TALLY_MISMATCH', subjectId: 's1' })]);
    });

    it('says that the rows on the site are the derived rows, and does not repeat them', async () => {
        expect((await read()).stored).toEqual({ current: true, attendance: null, votes: null });
    });

    it('gives the rows on the site when they are not the derived rows', async () => {
        const stale = { ...STORED, votes: [{ personId: 'p1', personName: 'Άννα Αλφα', voteType: 'FOR' }, { personId: 'p2', personName: 'Βασίλης Βήτα', voteType: 'FOR' }] };
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue(view({ extractedData: [stale] }));

        const { stored } = await read();

        expect(stored.current).toBe(false);
        expect(stored.votes).toEqual([
            { personId: 'p1', person: 'Άννα Αλφα', vote: 'FOR' },
            { personId: 'p2', person: 'Βασίλης Βήτα', vote: 'FOR' },
        ]);
        expect(stored.attendance).toHaveLength(2);
    });

    it('says why the derivation writes nothing, and compares no rows with a refusal', async () => {
        const refusing = { code: 'NO_ROLL_CALL', source: null, params: { reason: 'noRollCall' } } as const;
        // The refusal is the issue of the write step, not the first issue.
        const issues = [{ code: 'TALLY_MISMATCH', source: 'decision', subjectId: 's1', params: { diffs: [] } } as const, refusing];
        (getMeetingDecisionsView as jest.Mock).mockResolvedValue(view({ derivation: { attendance: [], votes: [], rollCall: [], events: [], issues } }));

        const result = await read();

        expect(result.derived).toEqual({ refusal: { code: 'NO_ROLL_CALL', message: issueMessageEn(refusing) }, attendance: [], votes: [] });
        expect(result.stored.current).toBeNull();
        expect(result.stored.votes).toHaveLength(2);
    });

    it('takes the document and its reading from one row, when the document changes after the view', async () => {
        holds({ ada: 'ΒΒΒ2Ω9Ρ-ΒΒΒ', extraction: { ...EXTRACTION, voteResult: 'ομόφωνα' } });
        const result = await read();
        expect(result.decision).toMatchObject({ ada: 'ΒΒΒ2Ω9Ρ-ΒΒΒ', read: true });
        expect(result.reading?.stated).toMatchObject({ voteResult: 'ομόφωνα' });
    });

    it('answers a null reading for a decision read before version 4', async () => {
        holds({ extractorVersion: '3' });
        const result = await read();
        expect(result.decision).toMatchObject({ read: false });
        expect(result.reading).toBeNull();
    });

    it('reads no decision for a subject outside the meeting', async () => {
        await expect(read('of-another-meeting')).rejects.toThrow(NotFoundError);
        expect(getHeldDecision).not.toHaveBeenCalled();
    });

    it('answers a null reading for a decision that is not read', async () => {
        holds({ extraction: null, extractorVersion: null });
        const result = await read();
        expect(result.decision).toMatchObject({ read: false });
        expect(result.reading).toBeNull();
    });

    it('answers a null decision for a subject that holds none', async () => {
        const result = await read('s2');
        expect(result).toMatchObject({ decision: null, reading: null });
        expect(result.derived.attendance).toEqual([{ personId: 'p1', person: 'Άννα Αλφα', status: 'PRESENT', origin: 'derived' }]);
        // The site holds no row of the subject yet, so the derived row is not on it.
        expect(result.stored).toEqual({ current: false, attendance: [], votes: [] });
    });

    it('answers a subject that takes no decision in the meeting with not found', async () => {
        await expect(read('other')).rejects.toThrow(NotFoundError);
    });

    it('is refused to a city administrator', async () => {
        asCityAdmin('argos');
        await expect(mcpGetDecisionReading(ADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' })).rejects.toThrow(ForbiddenError);
        expect(getMeetingDecisionsView).not.toHaveBeenCalled();
    });
});

describe('rederive_meeting', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
    });

    it('writes the derived rows of the meeting again, through the write of the decisions page', async () => {
        (rederiveMeetingOnRequest as jest.Mock).mockResolvedValue({
            attendance: [{}, {}, {}], votes: [{}, {}], rollCall: [{}], events: [],
            issues: [{ code: 'TALLY_MISMATCH', source: 'decision', subjectId: 's1', params: { diffs: [] } }, { code: 'INCOMPLETE_READ', source: 'decision', subjectId: 's2', params: {} }],
        });

        const result = await mcpRederiveMeeting(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(rederiveMeetingOnRequest).toHaveBeenCalledWith('argos', 'm1');
        expect(result).toMatchObject({
            written: true, refusal: null,
            rows: { subjectAttendance: 3, subjectVotes: 2, meetingAttendance: 1, attendanceEvents: 0 },
            issueCounts: { error: 1, warning: 1, info: 0 },
        });
    });

    it('says why the derivation refused, and that nothing was written', async () => {
        const refusing = { code: 'NO_STORED_FACTS', source: null, params: { missing: 2, total: 5 } } as const;
        // The refusal is the issue of the write step, not the first issue.
        (rederiveMeetingOnRequest as jest.Mock).mockResolvedValue({
            attendance: [], votes: [], rollCall: [], events: [],
            issues: [{ code: 'TALLY_MISMATCH', source: 'decision', subjectId: 's1', params: { diffs: [] } }, refusing],
        });

        const result = await mcpRederiveMeeting(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' });

        expect(result).toMatchObject({
            written: false,
            refusal: { code: 'NO_STORED_FACTS', message: issueMessageEn(refusing) },
            issueCounts: { error: 1, warning: 1, info: 0 },
        });
    });
});

describe('the decision writes check the meeting before they write', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
        (requireVisibleMeeting as jest.Mock).mockRejectedValue(new NotFoundError('Meeting not found'));
    });

    const subject = { cityId: 'argos', meetingId: 'm1', subjectId: 's1' };
    it.each([
        ['rederive_meeting', () => mcpRederiveMeeting(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1' }), [rederiveMeetingOnRequest]],
        ['reset_decision_reading', () => mcpResetDecisionReading(SUPERADMIN_TOKEN, subject), [resetReading]],
        ['link_decision', () => mcpLinkDecision(SUPERADMIN_TOKEN, { ...subject, candidateId: 'c1' }), [linkCandidate, saveDecision]],
        ['unlink_decision', () => mcpUnlinkDecision(SUPERADMIN_TOKEN, subject), [unlinkDecision]],
        ['dismiss_candidate', () => mcpDismissCandidate(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', candidateId: 'c1' }), [dismissCandidate, undismissCandidate]],
    ])('%s writes nothing for a meeting that the caller cannot see', async (_tool, call, writes) => {
        await expect(call()).rejects.toThrow(NotFoundError);
        for (const write of writes) expect(write).not.toHaveBeenCalled();
    });
});

describe('reset_decision_reading', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
    });

    it('clears the reading of the decision of a subject of the meeting, and asks for a poll', async () => {
        (resetReading as jest.Mock).mockResolvedValue({ ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ' });

        const result = await mcpResetDecisionReading(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' });

        expect(resetReading).toHaveBeenCalledWith('argos', 'm1', 's1');
        expect(result).toMatchObject({ subjectId: 's1', reset: true, ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ' });
        expect(result.next).toMatch(/pollDecisions/);
    });

    it('says that nothing was cleared for a subject without a decision', async () => {
        (resetReading as jest.Mock).mockResolvedValue(null);
        await expect(mcpResetDecisionReading(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }))
            .resolves.toMatchObject({ reset: false, ada: null });
    });

    it('answers a subject outside the meeting with not found', async () => {
        (resetReading as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found'));
        await expect(mcpResetDecisionReading(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 'x' })).rejects.toThrow(NotFoundError);
    });
});

describe('link_decision', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
        (getHeldDecision as jest.Mock).mockResolvedValue({ ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: null, title: null, pdfUrl: 'https://d/1', publishDate: null });
    });

    it('links a candidate, as the superadmin, and passes replace through', async () => {
        const result = await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', candidateId: 'c1', replace: true });

        expect(linkCandidate).toHaveBeenCalledWith('argos', 'm1', { candidateId: 'c1', subjectId: 's1' }, { userId: 'bot', replace: true });
        expect(result).toMatchObject({ subjectId: 's1', decision: { ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ' } });
        expect(result.next).toMatch(/pollDecisions/);
    });

    it('answers with the protocol number, the publication date and the candidate backing of the decision that the subject holds', async () => {
        (getHeldDecision as jest.Mock).mockResolvedValue({
            id: 'd1', ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: 'ΑΔΣ116/2026', title: 'Έγκριση',
            pdfUrl: 'https://d/1', publishDate: new Date('2026-10-04T21:30:00Z'), extraction: null, extractorVersion: null,
            meetingDate: null, declaredItemNumber: null, declaredOutOfAgenda: null, candidateBacked: true,
        });
        const result = await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', candidateId: 'c1' });

        expect(result.decision).toEqual({
            ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116/2026', protocolNumber: 'ΑΔΣ116/2026', title: 'Έγκριση',
            pdfUrl: 'https://d/1', publishDate: '2026-10-05', read: false, candidateBacked: true,
            // A decision linked by URL has no candidate that gives the date of its session, and no reading yet.
            statedSessionDate: null, statedItem: null,
        });
    });

    it('asks for no poll after a correction that keeps the reading of the decision', async () => {
        (getHeldDecision as jest.Mock).mockResolvedValue({
            id: 'd1', ada: null, decisionNumber: '116/2026', protocolNumber: null, title: null, pdfUrl: 'https://d/1',
            publishDate: null, extraction: { attendance: [] }, extractorVersion: '4', candidateBacked: false,
        });
        const result = await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://d/1', decisionNumber: '116/2026' });

        expect(result.decision).toMatchObject({ read: true });
        expect(result.next).not.toMatch(/pollDecisions/);
    });

    it('asks for a poll after a link that leaves the decision unread', async () => {
        (getHeldDecision as jest.Mock).mockResolvedValue({
            id: 'd2', ada: null, decisionNumber: '117/2026', protocolNumber: null, title: null, pdfUrl: 'https://d/2',
            publishDate: null, extraction: null, extractorVersion: null, candidateBacked: false,
        });
        const result = await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://d/2', replace: true });

        expect(result.decision).toMatchObject({ read: false });
        expect(result.next).toMatch(/not read yet[\s\S]*after the last link[\s\S]*one pollDecisions/);
    });

    it('links a document by its URL, and refuses to overwrite another decision without replace', async () => {
        await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://vrilissia.gr/116.pdf', decisionNumber: '116/2026' });
        expect(saveDecision).toHaveBeenCalledWith('argos', 'm1', expect.objectContaining({
            subjectId: 's1', pdfUrl: 'https://vrilissia.gr/116.pdf', decisionNumber: '116/2026', createdById: 'bot',
        }), 'refuse');

        await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://d/2', replace: true });
        expect(saveDecision).toHaveBeenLastCalledWith('argos', 'm1', expect.anything(), 'replace');
    });

    it('corrects the number of the decision that the subject holds, and keeps what the caller leaves out', async () => {
        const publishDate = new Date('2026-10-05T00:00:00Z');
        (getHeldDecision as jest.Mock).mockResolvedValue({
            ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116', protocolNumber: 'ΑΔΣ116', title: 'Έγκριση', pdfUrl: 'https://d/1', publishDate,
        });
        await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://d/1', decisionNumber: '116/2026' });

        expect(saveDecision).toHaveBeenCalledWith('argos', 'm1', {
            subjectId: 's1', pdfUrl: 'https://d/1', decisionNumber: '116/2026', protocolNumber: 'ΑΔΣ116',
            ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', title: 'Έγκριση', publishDate, createdById: 'bot',
        }, 'refuse');
    });

    it('replaces the decision by another URL, and keeps none of the fields of the replaced document', async () => {
        (getHeldDecision as jest.Mock).mockResolvedValue({
            ada: 'ΨΡΩ4Ω9Ρ-ΛΞΛ', decisionNumber: '116', protocolNumber: 'ΑΔΣ116', title: 'Έγκριση',
            pdfUrl: 'https://d/1', publishDate: new Date('2026-10-05T00:00:00Z'),
        });
        await mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', pdfUrl: 'https://d/2', replace: true });

        expect(saveDecision).toHaveBeenCalledWith('argos', 'm1', {
            subjectId: 's1', pdfUrl: 'https://d/2', decisionNumber: undefined, protocolNumber: undefined,
            ada: undefined, title: undefined, publishDate: undefined, createdById: 'bot',
        }, 'replace');
    });

    it('turns each refusal into an error that says what to do next', async () => {
        (linkCandidate as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'subjectHasDecision' }, 'Subject already has a decision — remove it first'));
        await expect(mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', candidateId: 'c1' }))
            .rejects.toThrow(/pass replace[\s\S]*candidateId/);

        (linkCandidate as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'adaLinkedElsewhere', subjectId: 's7' }, 'This decision is already linked to another subject'));
        await expect(mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1', candidateId: 'c1' }))
            .rejects.toThrow(/s7/);

        (linkCandidate as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'subjectNotFound' }, 'Subject not found in this meeting'));
        await expect(mcpLinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 'x', candidateId: 'c1' }))
            .rejects.toThrow(NotFoundError);
    });
});

describe('unlink_decision', () => {
    beforeEach(() => jest.clearAllMocks());

    it('unlinks the decision of a subject, as the superadmin', async () => {
        asSuperadmin();
        (unlinkDecision as jest.Mock).mockResolvedValue({ candidateReturned: false });
        await expect(mcpUnlinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }))
            .resolves.toMatchObject({ subjectId: 's1', decision: null });
        expect(unlinkDecision).toHaveBeenCalledWith('argos', 'm1', 's1');
    });

    it('says that a candidate returned to the meeting after the unlink of a candidate-backed decision', async () => {
        asSuperadmin();
        (unlinkDecision as jest.Mock).mockResolvedValue({ candidateReturned: true });
        await expect(mcpUnlinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }))
            .resolves.toMatchObject({ subjectId: 's1', decision: null, candidateReturned: true });
    });

    it('says that no candidate returned after the unlink of another decision', async () => {
        asSuperadmin();
        (unlinkDecision as jest.Mock).mockResolvedValue({ candidateReturned: false });
        await expect(mcpUnlinkDecision(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', subjectId: 's1' }))
            .resolves.toMatchObject({ subjectId: 's1', decision: null, candidateReturned: false });
    });
});

describe('dismiss_candidate', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
    });

    it('dismisses a candidate of the meeting, and restores it when asked', async () => {
        await expect(mcpDismissCandidate(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', candidateId: 'c1' }))
            .resolves.toMatchObject({ candidateId: 'c1', dismissed: true });
        expect(dismissCandidate).toHaveBeenCalledWith('argos', 'm1', 'c1');

        await expect(mcpDismissCandidate(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', candidateId: 'c1', restore: true }))
            .resolves.toMatchObject({ candidateId: 'c1', dismissed: false });
        expect(undismissCandidate).toHaveBeenCalledWith('argos', 'm1', 'c1');
    });

    it('answers a candidate outside the meeting with not found, and a linked one with a conflict', async () => {
        (dismissCandidate as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'candidateNotFound' }, 'Candidate not found'));
        await expect(mcpDismissCandidate(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', candidateId: 'x' })).rejects.toThrow(NotFoundError);

        (dismissCandidate as jest.Mock).mockRejectedValueOnce(new DecisionWriteError({ code: 'candidateResolved' }, 'Candidate is already resolved'));
        await expect(mcpDismissCandidate(SUPERADMIN_TOKEN, { cityId: 'argos', meetingId: 'm1', candidateId: 'c1' })).rejects.toThrow(ConflictError);
    });
});

describe('the contract tools', () => {
    const city: ContractCity = { id: 'sample-city', name_municipality: 'Δήμος Δείγματος', timezone: 'Europe/Athens' };
    // The year 2026 in Athens: the dates are stored as the local midnight.
    const contract: Contract = {
        id: 'c1', createdAt: new Date('2025-12-01T10:00:00Z'), type: 'yearly', version: 3,
        startDate: new Date('2025-12-31T22:00:00Z'), endDate: new Date('2026-12-30T22:00:00Z'),
        platformPrice: 300, ingestionPerHourPrice: 9, hoursToIngest: 100, discountPercentage: 0,
        meetingsToIngest: null, hoursToGuarantee: null, cityId: 'sample-city', correctnessGuarantee: false,
        equipmentRentalPrice: null, equipmentRentalName: null, physicalPresenceHours: null, physicalPresenceMinimumCharge: false,
        agreed: false, adam: '26SYMV000000001', extendedUntil: null, extensionAdam: null,
    };
    const renewal: Contract = {
        ...contract, id: 'c2', adam: '27SYMV000000002', platformPrice: 500,
        startDate: new Date('2026-12-31T22:00:00Z'), endDate: new Date('2027-12-30T22:00:00Z'),
    };

    function holdContracts(...contracts: Contract[]) {
        (getContracts as jest.Mock).mockImplementation(async (cityId?: string) => contracts.filter(c => !cityId || c.cityId === cityId));
        (getContract as jest.Mock).mockImplementation(async (id: string) => contracts.find(c => c.id === id) ?? null);
    }

    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
        holdContracts(contract);
        (getContractCities as jest.Mock).mockResolvedValue(new Map([[city.id, city]]));
        (getReportMeetings as jest.Mock).mockResolvedValue([
            { id: 'm1', cityId: city.id, name: 'Δημοτικό Συμβούλιο', dateTime: new Date('2026-02-10T16:00:00Z'), durationMs: 2 * 60 * 60 * 1000, operatorName: null },
        ]);
    });

    it('lists each contract with its city, and looks up the cities of the contracts', async () => {
        const { contracts } = await mcpListContracts(SUPERADMIN_TOKEN);
        expect(getContractCities).toHaveBeenCalledWith(['sample-city']);
        expect(contracts).toHaveLength(1);
        expect(contracts[0]).toMatchObject({
            id: 'c1', city: 'Δήμος Δείγματος', adam: '26SYMV000000001', startDate: '2026-01-01', endDate: '2026-12-31',
            ceiling: { months: 12, platform: 3600, meetingHours: 900, total: 4500 },
        });
    });

    it('prices the period of the contract when the call gives no period', async () => {
        const usage = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' });
        expect(getReportMeetings).toHaveBeenCalledWith(city, '2026-01-01', '2026-12-31');
        expect(usage).toMatchObject({
            period: { from: '2026-01-01', to: '2026-12-31', months: 12 },
            usage: { meetings: 1, hours: 2 },
            amount: { platform: 3600, meetingHours: 18, total: 3618 },
            byMonth: [{ month: '2026-02', meetings: 1, hours: 2, usageAmount: 18 }],
        });
    });

    it('reads the meetings of the period that the call gives', async () => {
        const usage = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-01-01', to: '2026-06-30' });
        expect(getReportMeetings).toHaveBeenCalledWith(city, '2026-01-01', '2026-06-30');
        expect(usage.amount).toMatchObject({ platform: 1800, total: 1818 });
    });

    it('refuses a period that ends before it starts', async () => {
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-07-02', to: '2026-07-01' }))
            .rejects.toThrow(new BadRequestError('The period ends before it starts: 2026-07-02 to 2026-07-01.'));
        expect(getReportMeetings).not.toHaveBeenCalled();
    });

    it('asks for `to` when the call gives only a first day after the end of the contract', async () => {
        holdContracts({ ...contract, extendedUntil: new Date('2027-06-29T21:00:00Z') });
        const refusal = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2027-01-01' }).catch(error => error);
        expect(refusal).toBeInstanceOf(BadRequestError);
        expect(refusal.message).toBe(
            '`to` defaults to the endDate of the contract, 2026-12-31, and `from` is after it: 2027-01-01. Pass `to`, the last day of the period.',
        );
        expect(getReportMeetings).not.toHaveBeenCalled();

        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-12-31' }))
            .resolves.toMatchObject({ period: { from: '2026-12-31', to: '2026-12-31' } });
    });

    it('asks for `from` when the call gives only a last day before the start of the contract', async () => {
        const refusal = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', to: '2025-12-31' }).catch(error => error);
        expect(refusal).toBeInstanceOf(BadRequestError);
        expect(refusal.message).toBe(
            '`from` defaults to the startDate of the contract, 2026-01-01, and `to` is before it: 2025-12-31. Pass `from`, the first day of the period.',
        );
        expect(getReportMeetings).not.toHaveBeenCalled();
    });

    it('reads a period of one day', async () => {
        const usage = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-02-10', to: '2026-02-10' });
        expect(getReportMeetings).toHaveBeenCalledWith(city, '2026-02-10', '2026-02-10');
        expect(usage).toMatchObject({ period: { months: 0 }, usage: { meetings: 1, hours: 2 }, amount: { platform: 0, total: 18 } });
    });

    it.each([
        ['that runs into the renewal', '2026-07-01', '2027-06-30'],
        ['that starts before the contract', '2025-12-31', '2026-06-30'],
        ['of the renewal, under the id of the old contract', '2027-01-01', '2027-06-30'],
        ['of one day of the renewal, under the id of the old contract', '2027-01-01', '2027-01-01'],
        ['that runs past every contract', '2027-07-01', '2028-01-01'],
    ])('refuses a period %s, and names the days of the contract', async (_case, from, to) => {
        holdContracts(contract, renewal);
        const refusal = await mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from, to }).catch(error => error);
        expect(refusal).toBeInstanceOf(BadRequestError);
        expect(refusal.message).toContain('c1 from 2026-01-01 to 2026-12-31');
        expect(getReportMeetings).not.toHaveBeenCalled();
    });

    it('accepts the periods of a contract that has a renewal: a half-year, one day, and no period', async () => {
        holdContracts(contract, renewal);
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-07-01', to: '2026-12-31' }))
            .resolves.toMatchObject({ contractId: 'c1', amount: { platform: 1800 } });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2026-12-31', to: '2026-12-31' }))
            .resolves.toMatchObject({ contractId: 'c1', amount: { platform: 0 } });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' }))
            .resolves.toMatchObject({ contractId: 'c1', period: { from: '2026-01-01', to: '2026-12-31' }, amount: { platform: 3600 } });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c2', from: '2027-01-01', to: '2027-06-30' }))
            .resolves.toMatchObject({ contractId: 'c2', amount: { platform: 3000 } });
    });

    it('accepts the days of an extension up to the day before the renewal, and prices no extension without a period', async () => {
        const extended = { ...contract, extendedUntil: new Date('2027-06-29T21:00:00Z') };
        const lateRenewal = { ...renewal, startDate: new Date('2027-03-31T21:00:00Z') };
        holdContracts(extended, lateRenewal);

        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2027-01-01', to: '2027-03-31' }))
            .resolves.toMatchObject({ contractId: 'c1', period: { months: 3 } });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' }))
            .resolves.toMatchObject({ period: { from: '2026-01-01', to: '2026-12-31', months: 12 } });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', from: '2027-01-01', to: '2027-04-01' }))
            .rejects.toThrow('c1 from 2026-01-01 to 2027-03-31');
    });

    it('refuses the days that the terms of two contracts share, and names both contracts', async () => {
        holdContracts(contract, { ...renewal, startDate: new Date('2026-11-30T22:00:00Z') });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' }))
            .rejects.toThrow(/c1 from 2026-01-01 to 2026-12-31; c2 from 2026-12-01 to 2027-12-31/);
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1', to: '2026-11-30' }))
            .resolves.toMatchObject({ contractId: 'c1' });
    });

    it('takes no contract of another city into the match', async () => {
        holdContracts(contract, { ...contract, id: 'other', cityId: 'other-city' });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' })).resolves.toMatchObject({ contractId: 'c1' });
    });

    it('answers an unknown contract with not found, and a contract with no city with a bad request', async () => {
        (getContract as jest.Mock).mockResolvedValueOnce(null);
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'x' })).rejects.toThrow(NotFoundError);

        (getContract as jest.Mock).mockResolvedValueOnce({ ...contract, cityId: null });
        await expect(mcpGetContractUsage(SUPERADMIN_TOKEN, { contractId: 'c1' })).rejects.toThrow(BadRequestError);
    });

    it('is refused to a city administrator, before it reads a contract', async () => {
        asCityAdmin('sample-city');
        await expect(mcpListContracts(ADMIN_TOKEN)).rejects.toThrow(ForbiddenError);
        await expect(mcpGetContractUsage(ADMIN_TOKEN, { contractId: 'c1' })).rejects.toThrow(ForbiddenError);
        expect(getContracts).not.toHaveBeenCalled();
        expect(getContract).not.toHaveBeenCalled();
    });
});

describe('the offer tools', () => {
    const city: ContractCity = { id: 'sample-city', name_municipality: 'Δήμος Δείγματος', timezone: 'Europe/Athens' };
    // The year 2026 in Athens: the dates are stored as the local midnight.
    const offer: OfferTerms = {
        id: 'o1', createdAt: new Date('2025-12-01T10:00:00Z'), type: 'pilot', version: 3,
        startDate: new Date('2025-12-31T22:00:00Z'), endDate: new Date('2026-12-30T22:00:00Z'),
        recipientName: 'Δήμος Δείγματος', platformPrice: 300, ingestionPerHourPrice: 9, hoursToIngest: 100, discountPercentage: 0,
        meetingsToIngest: null, hoursToGuarantee: null, cityId: 'sample-city', correctnessGuarantee: false,
        equipmentRentalPrice: null, equipmentRentalName: null, equipmentRentalDescription: null,
        physicalPresenceHours: null, physicalPresenceMinimumCharge: false,
        agreed: false, adam: null, extendedUntil: null, extensionAdam: null,
    };
    const terms = { cityId: 'sample-city', startDate: '2027-01-01', endDate: '2027-12-31', platformPrice: 300, ingestionPerHourPrice: 9, hoursToIngest: 100 };

    beforeEach(() => {
        jest.clearAllMocks();
        asSuperadmin();
        (getContractCities as jest.Mock).mockResolvedValue(new Map([[city.id, city]]));
        (getOfferTermsList as jest.Mock).mockResolvedValue([offer]);
        (getOfferTerms as jest.Mock).mockResolvedValue(offer);
        (getOfferResponder as jest.Mock).mockResolvedValue({ name: 'Sample Person', email: 'person@example.com', phone: '+302100000000' });
        (createOfferDirect as jest.Mock).mockImplementation(async data => ({ ...offer, ...data, id: 'o2' }));
        (updateOfferDirect as jest.Mock).mockImplementation(async (_id, data) => ({ ...offer, ...data }));
    });

    it('lists pending offers too, with the address of the letter and no contact detail', async () => {
        const { offers } = await mcpListOffers(SUPERADMIN_TOKEN, { cityId: 'sample-city' });
        expect(getOfferTermsList).toHaveBeenCalledWith('sample-city');
        expect(offers).toHaveLength(1);
        expect(offers[0]).toMatchObject({ id: 'o1', state: 'pending', city: 'Δήμος Δείγματος', startDate: '2026-01-01', endDate: '2026-12-31' });
        expect(offers[0].url).toMatch(/\/offer-letter\/o1$/);
        expect(JSON.stringify(offers)).not.toMatch(/respondTo|example\.com/);
    });

    it('creates an offer for the city, with the name of the city and the contact of the caller', async () => {
        const { offer: created } = await mcpCreateOffer(SUPERADMIN_TOKEN, terms);
        expect(getOfferResponder).toHaveBeenCalledWith('bot');
        expect(createOfferDirect).toHaveBeenCalledWith(expect.objectContaining({
            cityId: 'sample-city', recipientName: 'Δήμο Δείγματος',
            startDate: new Date('2026-12-31T22:00:00Z'), endDate: new Date('2027-12-30T22:00:00Z'),
            respondToName: 'Sample Person', respondToEmail: 'person@example.com', respondToPhone: '+302100000000',
        }));
        expect(created).toMatchObject({ id: 'o2', startDate: '2027-01-01', endDate: '2027-12-31', ceiling: { months: 12, total: 4500 } });
    });

    it('takes the contact of the call, and reads no account when the call gives all of it', async () => {
        await mcpCreateOffer(SUPERADMIN_TOKEN, { ...terms, respondToName: 'Other Person', respondToEmail: 'other@example.com', respondToPhone: '+302100000001' });
        expect(getOfferResponder).not.toHaveBeenCalled();
        expect(createOfferDirect).toHaveBeenCalledWith(expect.objectContaining({ respondToName: 'Other Person' }));
    });

    it('refuses a new offer when the account lacks a contact detail, a city that does not exist, and terms that contradict', async () => {
        (getOfferResponder as jest.Mock).mockResolvedValueOnce({ name: 'Sample Person', email: 'person@example.com', phone: null });
        await expect(mcpCreateOffer(SUPERADMIN_TOKEN, terms)).rejects.toThrow(/respondToPhone/);
        await expect(mcpCreateOffer(SUPERADMIN_TOKEN, { ...terms, cityId: 'nowhere' })).rejects.toThrow(BadRequestError);
        await expect(mcpCreateOffer(SUPERADMIN_TOKEN, { ...terms, endDate: '2026-06-30' })).rejects.toThrow(BadRequestError);
        expect(createOfferDirect).not.toHaveBeenCalled();
    });

    it('writes only the terms that change, and names them', async () => {
        const result = await mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', adam: '26SYMV000000001', platformPrice: 300 });
        expect(updateOfferDirect).toHaveBeenCalledWith('o1', { adam: '26SYMV000000001' });
        expect(result).toMatchObject({ changed: ['adam'], offer: { adam: '26SYMV000000001', signed: true } });
    });

    it('writes nothing when the call repeats the stored terms', async () => {
        const result = await mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', endDate: '2026-12-31' });
        expect(updateOfferDirect).not.toHaveBeenCalled();
        expect(result.changed).toEqual([]);
    });

    it('updates an offer whose city the site no longer has, and refuses to move an offer to such a city', async () => {
        (getContractCities as jest.Mock).mockResolvedValue(new Map());
        await expect(mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', agreed: true })).resolves.toMatchObject({ changed: ['agreed'] });
        await expect(mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', cityId: 'nowhere' })).rejects.toThrow(BadRequestError);
    });

    it('keeps the days of an offer that moves to a city in another time zone', async () => {
        const toronto: ContractCity = { id: 'toronto', name_municipality: 'City of Sample', timezone: 'America/Toronto' };
        (getContractCities as jest.Mock).mockImplementation(async (ids: string[]) => new Map(ids.flatMap(id => id === 'toronto' ? [[id, toronto]] : id === city.id ? [[id, city]] : [])));
        const result = await mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', cityId: 'toronto' });
        expect(updateOfferDirect).toHaveBeenCalledWith('o1', {
            cityId: 'toronto', startDate: new Date('2026-01-01T05:00:00Z'), endDate: new Date('2026-12-31T05:00:00Z'),
        });
        expect(result.offer).toMatchObject({ startDate: '2026-01-01', endDate: '2026-12-31' });
    });

    it.each([
        ['names no date', {}],
        ['repeats the days', { startDate: '2027-01-10', endDate: '2028-01-09', extendedUntil: '2028-03-09' }],
    ])('stores the midnights of Athens for an offer that moves there from Toronto, when the call %s', async (_case, days) => {
        const toronto: ContractCity = { id: 'toronto', name_municipality: 'City of Sample', timezone: 'America/Toronto' };
        (getContractCities as jest.Mock).mockImplementation(async (ids: string[]) => new Map([toronto, city].filter(({ id }) => ids.includes(id)).map(c => [c.id, c])));
        (getOfferTerms as jest.Mock).mockResolvedValue({
            ...offer, cityId: 'toronto',
            startDate: new Date('2027-01-10T05:00:00Z'), endDate: new Date('2028-01-09T05:00:00Z'), extendedUntil: new Date('2028-03-09T05:00:00Z'),
        });
        await mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', cityId: city.id, ...days });
        expect(updateOfferDirect).toHaveBeenCalledWith('o1', {
            cityId: city.id,
            startDate: new Date('2027-01-09T22:00:00Z'), endDate: new Date('2028-01-08T22:00:00Z'), extendedUntil: new Date('2028-03-08T22:00:00Z'),
        });
    });

    // An offer with no city holds its days in the Greek zone.
    it.each([
        ['Europe/Belgrade', { startDate: new Date('2027-12-31T23:00:00Z'), endDate: new Date('2028-12-30T23:00:00Z'), extendedUntil: new Date('2029-03-30T22:00:00Z') }],
        ['Asia/Tokyo', { startDate: new Date('2027-12-31T15:00:00Z'), endDate: new Date('2028-12-30T15:00:00Z'), extendedUntil: new Date('2029-03-30T15:00:00Z') }],
        ['Europe/Athens', {}],
    ])('keeps the days of an offer with no city that goes to a city in %s', async (timezone, dates) => {
        const target: ContractCity = { id: 'target', name_municipality: 'City of Sample', timezone };
        (getContractCities as jest.Mock).mockImplementation(async (ids: string[]) => new Map(ids.includes('target') ? [['target', target]] : []));
        (getOfferTerms as jest.Mock).mockResolvedValue({
            ...offer, cityId: null,
            startDate: new Date('2027-12-31T22:00:00Z'), endDate: new Date('2028-12-30T22:00:00Z'), extendedUntil: new Date('2029-03-30T21:00:00Z'),
        });
        const result = await mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'o1', cityId: 'target' });
        expect(updateOfferDirect).toHaveBeenCalledWith('o1', { cityId: 'target', ...dates });
        expect(result.changed.sort()).toEqual(['cityId', ...Object.keys(dates)].sort());
    });

    it.each(['00:00:00', '09:41:12'])('changes only the ΑΔΑΜ when a program sends back the days of a row at %sZ', async (time) => {
        const old = {
            ...offer,
            startDate: new Date(`2026-01-01T${time}Z`), endDate: new Date(`2026-12-31T${time}Z`), extendedUntil: new Date(`2027-03-31T${time}Z`),
        };
        (getOfferTerms as jest.Mock).mockResolvedValue(old);
        (getOfferTermsList as jest.Mock).mockResolvedValue([old]);
        const { offers: [read] } = await mcpListOffers(SUPERADMIN_TOKEN, {});
        const result = await mcpUpdateOffer(SUPERADMIN_TOKEN, {
            offerId: 'o1', startDate: read.startDate, endDate: read.endDate, extendedUntil: read.extendedUntil, adam: '26SYMV000000001',
        });
        expect(updateOfferDirect).toHaveBeenCalledWith('o1', { adam: '26SYMV000000001' });
        expect(result.changed).toEqual(['adam']);
    });

    it('refuses a new offer from a machine account that names no contact', async () => {
        await expect(mcpCreateOffer({ userId: 'bot', machineName: 'finance' }, terms)).rejects.toThrow(/machine account/);
        expect(createOfferDirect).not.toHaveBeenCalled();
    });

    it('answers an unknown offer with not found', async () => {
        (getOfferTerms as jest.Mock).mockResolvedValueOnce(null);
        await expect(mcpUpdateOffer(SUPERADMIN_TOKEN, { offerId: 'x', agreed: true })).rejects.toThrow(NotFoundError);
    });

    it('is refused to a city administrator, before it reads or writes an offer', async () => {
        asCityAdmin('sample-city');
        await expect(mcpListOffers(ADMIN_TOKEN, {})).rejects.toThrow(ForbiddenError);
        await expect(mcpCreateOffer(ADMIN_TOKEN, terms)).rejects.toThrow(ForbiddenError);
        await expect(mcpUpdateOffer(ADMIN_TOKEN, { offerId: 'o1', agreed: true })).rejects.toThrow(ForbiddenError);
        expect(getOfferTermsList).not.toHaveBeenCalled();
        expect(getOfferTerms).not.toHaveBeenCalled();
        expect(createOfferDirect).not.toHaveBeenCalled();
        expect(updateOfferDirect).not.toHaveBeenCalled();
    });
});

describe('the mailbox of a deployment that holds its emails (#1222)', () => {
    const HELD = {
        id: '1800000000000-abcdef12', heldAt: new Date('2027-01-02T10:00:00Z'), sender: 'operations', from: 'OpenCouncil <operations@opencouncil.gr>',
        to: 'clerk@example.org', cc: ['b@example.org'], replyTo: [], subject: 'Minutes',
        html: '<p>Good morning</p><a href="https://staging.opencouncil.gr/chania">Open</a>',
        attachments: [{ filename: 'minutes.docx', contentType: 'application/docx', size: 3 }],
    };
    beforeEach(() => {
        process.env.DEPLOYMENT_ENV = 'staging';
        mockStorageConfigured.mockReturnValue(true);
        mockListHeldEmails.mockReset().mockResolvedValue({ emails: [HELD], nextBefore: null });
        mockGetHeldEmail.mockReset().mockResolvedValue(HELD);
    });
    afterEach(() => { delete process.env.DEPLOYMENT_ENV; });

    it('gives a superadmin the envelope, the text, the links and the attachment names', async () => {
        asSuperadmin();
        expect((await mcpListHeldEmails(SUPERADMIN_TOKEN, {})).emails).toMatchObject([{ id: HELD.id, to: HELD.to, cc: HELD.cc, subject: HELD.subject }]);
        const email = await mcpGetHeldEmail(SUPERADMIN_TOKEN, { id: HELD.id });
        expect(email).toMatchObject({
            to: HELD.to, cc: HELD.cc, subject: HELD.subject, attachments: HELD.attachments,
            links: ['https://staging.opencouncil.gr/chania'], text: expect.stringContaining('Good morning'),
        });
        expect(email.url).toBe(`https://staging.test/admin/mailbox/${HELD.id}`);
    });

    it.each([
        ['an admin of a city', () => asCityAdmin('athens')],
        ['an admin of a realm', () => mockUserFindUnique.mockResolvedValue({ isSuperAdmin: false, administers: [realmGrant(Realm.greece)] })],
    ])('refuses %s', async (_role, signIn) => {
        signIn();
        await expect(mcpListHeldEmails(ADMIN_TOKEN, {})).rejects.toThrow(ForbiddenError);
        await expect(mcpGetHeldEmail(ADMIN_TOKEN, { id: HELD.id })).rejects.toThrow(ForbiddenError);
        expect(mockListHeldEmails).not.toHaveBeenCalled();
        expect(mockGetHeldEmail).not.toHaveBeenCalled();
    });

    it('names the missing storage keys', async () => {
        mockStorageConfigured.mockReturnValue(false);
        asSuperadmin();
        await expect(mcpListHeldEmails(SUPERADMIN_TOKEN, {})).rejects.toThrow(/DO_SPACES_KEY and DO_SPACES_SECRET/);
        await expect(mcpGetHeldEmail(SUPERADMIN_TOKEN, { id: HELD.id })).rejects.toThrow(/DO_SPACES_KEY and DO_SPACES_SECRET/);
        expect(mockListHeldEmails).not.toHaveBeenCalled();
    });

    it('answers nobody on production', async () => {
        process.env.DEPLOYMENT_ENV = 'production';
        asSuperadmin();
        await expect(mcpListHeldEmails(SUPERADMIN_TOKEN, {})).rejects.toThrow(NotFoundError);
        await expect(mcpGetHeldEmail(SUPERADMIN_TOKEN, { id: HELD.id })).rejects.toThrow(NotFoundError);
        expect(mockGetHeldEmail).not.toHaveBeenCalled();
    });
});
