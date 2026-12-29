import { __setSessionEmail } from '../mocks/auth'
import prisma from '@/lib/db/prisma'
import { defaultTierOf } from '@/lib/utils/bodyTier'
import { NonAgendaReason, Prisma } from '@prisma/client'

export async function createCity(data?: Partial<Prisma.CityCreateInput>) {
    const id = data?.id ?? 'testcity'
    return prisma.city.create({
        data: {
            id,
            name: data?.name ?? 'Test City',
            name_en: data?.name_en ?? 'Test City',
            name_municipality: data?.name_municipality ?? 'Municipality of Test',
            name_municipality_en: data?.name_municipality_en ?? 'Municipality of Test',
            timezone: data?.timezone ?? 'Europe/Athens',
            status: 'demo',
            authorityType: 'municipality',
            ...data,
        },
    })
}

/**
 * A rectangle as a city boundary: [west, south, east, north]. Store it with
 * `updateCityGeometryDirect`.
 */
export function boxGeometry([west, south, east, north]: [number, number, number, number]): GeoJSON.Polygon {
    return {
        type: 'Polygon',
        coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
    }
}

export async function createAdministrativeBody(cityId: string, data?: Partial<Prisma.AdministrativeBodyUncheckedCreateInput>) {
    return prisma.administrativeBody.create({
        data: {
            name: data?.name ?? 'Council',
            name_en: data?.name_en ?? 'Council',
            type: data?.type ?? 'council',
            cityId,
            ...data,
            // After the spread, so `{ tier: undefined }` still gets the default
            // that every path of the app that creates a body sets.
            tier: data?.tier ?? defaultTierOf(data?.type ?? 'council'),
        },
    })
}

export async function createTopic(id: string, data?: Partial<Prisma.TopicCreateInput>) {
    return prisma.topic.create({
        data: {
            id,
            name: data?.name ?? `Topic ${id}`,
            name_en: data?.name_en ?? `Topic ${id}`,
            colorHex: data?.colorHex ?? '#3366ff',
            icon: data?.icon ?? null,
            ...data,
        },
    })
}

/**
 * Seeds a superadmin and signs them in through the auth mock. Guarded
 * data-layer functions (withUserAuthorizedToEdit and friends) then pass.
 * Call it after every resetDatabase — the reset deletes the user row.
 */
export async function signInAsSuperAdmin() {
    const admin = await createUser('superadmin@integration.test', { isSuperAdmin: true })
    __setSessionEmail(admin.email)
    return admin
}

export async function createUser(email: string, data?: Partial<Prisma.UserCreateInput>) {
    return prisma.user.create({
        data: {
            email,
            name: data?.name ?? email,
            phone: data?.phone ?? null,
            onboarded: true,
            allowProductUpdates: true,
            ...data,
        },
    })
}

/**
 * An accepted grant. `scope` is exactly one of realm, cityId, partyId,
 * personId and administrativeBodyId, as the check constraint demands.
 */
export async function createGrant(
    userId: string,
    scope: Pick<Prisma.AdministersUncheckedCreateInput, 'realm' | 'cityId' | 'partyId' | 'personId' | 'administrativeBodyId'>,
    data?: Partial<Pick<Prisma.AdministersUncheckedCreateInput, 'role' | 'grantedById' | 'claimedAt' | 'acceptedAt'>>,
) {
    return prisma.administers.create({
        data: { userId, ...scope, acceptedAt: new Date(), ...data },
    })
}

export async function createMeeting(cityId: string, data?: Partial<Prisma.CouncilMeetingUncheckedCreateInput>) {
    return prisma.councilMeeting.create({
        data: {
            name: data?.name ?? 'Test Meeting',
            name_en: data?.name_en ?? 'Test Meeting',
            dateTime: data?.dateTime ?? new Date(),
            cityId,
            administrativeBodyId: data?.administrativeBodyId ?? undefined,
            ...data,
        },
    })
}

export async function createLocation({ id, text, lng, lat }: { id: string; text?: string; lng: number; lat: number }) {
    const geoJSON = { type: 'Point', coordinates: [lng, lat] }

    const res = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO "Location" (id, type, text, coordinates)
    VALUES (
      ${id},
      'point'::"LocationType",
      ${text ?? 'Test location'},
      ST_GeomFromGeoJSON(${JSON.stringify(geoJSON)})
    )
    RETURNING id
  `

    return { id: res[0]?.id ?? id }
}

export async function createSubject(meetingId: string, cityId: string, data?: { id?: string; name?: string; description?: string; topicId?: string | null; locationId?: string | null; agendaItemIndex?: number | null; nonAgendaReason?: NonAgendaReason | null; withdrawn?: boolean }) {
    return prisma.subject.create({
        data: {
            id: data?.id,
            name: data?.name ?? 'Subject',
            description: data?.description ?? 'Subject description',
            topicId: data?.topicId ?? null,
            locationId: data?.locationId ?? null,
            agendaItemIndex: data?.agendaItemIndex ?? null,
            nonAgendaReason: data?.nonAgendaReason ?? null,
            withdrawn: data?.withdrawn ?? false,
            councilMeetingId: meetingId,
            cityId,
        },
    })
}

export async function createNotificationPreference(params: { userId: string; cityId: string; locationIds?: string[]; topicIds?: string[]; bodyIds?: string[] }) {
    const { userId, cityId, locationIds = [], topicIds = [], bodyIds = [] } = params

    // Create base preference or update existing to connect relations
    const existing = await prisma.notificationPreference.findUnique({ where: { userId_cityId: { userId, cityId } } })
    
    if (existing) {
        await prisma.notificationPreference.update({
            where: { id: existing.id },
            data: {
                locations: { set: locationIds.map((id) => ({ id })) },
                interests: { set: topicIds.map((id) => ({ id })) },
                bodies: { set: bodyIds.map((id) => ({ id })) },
            },
        })
        return prisma.notificationPreference.findUnique({
            where: { id: existing.id },
            include: { locations: true, interests: true },
        })
    }

    // Create new preference using UncheckedCreateInput to avoid relation issues
    const pref = await prisma.notificationPreference.create({
        data: {
            userId,
            cityId,
            locations: locationIds.length > 0 ? { connect: locationIds.map((id) => ({ id })) } : undefined,
            interests: topicIds.length > 0 ? { connect: topicIds.map((id) => ({ id })) } : undefined,
            bodies: bodyIds.length > 0 ? { connect: bodyIds.map((id) => ({ id })) } : undefined,
        },
    })

    return prisma.notificationPreference.findUnique({
        where: { id: pref.id },
        include: { locations: true, interests: true },
    })
}

export async function createTaskStatus(meetingId: string, cityId: string, data?: {
    type?: string
    status?: string
    requestBody?: string
    responseBody?: string | null
    createdAt?: Date
    /** When the task reached its status. A real task sets it when the callback marks it succeeded. */
    updatedAt?: Date
    /** The task server's version, which a real callback writes before the handler runs. */
    version?: number
}) {
    return prisma.taskStatus.create({
        data: {
            type: data?.type ?? 'processAgenda',
            status: data?.status ?? 'pending',
            requestBody: data?.requestBody ?? '{}',
            responseBody: data?.responseBody ?? null,
            createdAt: data?.createdAt,
            updatedAt: data?.updatedAt,
            version: data?.version,
            councilMeetingId: meetingId,
            cityId,
        },
    })
}

export async function createUtteranceEdit(utteranceId: string, data?: {
    editedBy?: 'user' | 'task'
    userId?: string | null
    beforeText?: string
    afterText?: string
}) {
    return prisma.utteranceEdit.create({
        data: {
            utteranceId,
            beforeText: data?.beforeText ?? 'before',
            afterText: data?.afterText ?? 'after',
            editedBy: data?.editedBy ?? 'user',
            userId: data?.userId ?? null,
        },
    })
}

export async function createPerson(cityId: string, data?: {
    name?: string
    name_en?: string
    name_short?: string
    name_short_en?: string
}) {
    return prisma.person.create({
        data: {
            name: data?.name ?? 'Test Person',
            name_en: data?.name_en ?? data?.name ?? 'Test Person',
            name_short: data?.name_short ?? 'T. Person',
            name_short_en: data?.name_short_en ?? data?.name_short ?? 'T. Person',
            cityId,
        },
    })
}

export async function createSpeakerTag(data?: {
    label?: string
    personId?: string | null
}) {
    return prisma.speakerTag.create({
        data: {
            label: data?.label ?? 'Speaker',
            personId: data?.personId ?? null,
        },
    })
}

export async function createSpeakerSegment(meetingId: string, cityId: string, data: {
    speakerTagId: string
    startTimestamp?: number
    endTimestamp?: number
}) {
    return prisma.speakerSegment.create({
        data: {
            startTimestamp: data.startTimestamp ?? 0,
            endTimestamp: data.endTimestamp ?? 60,
            meetingId,
            cityId,
            speakerTagId: data.speakerTagId,
        },
    })
}

export async function createUtterance(speakerSegmentId: string, data?: {
    text?: string
    startTimestamp?: number
    endTimestamp?: number
}) {
    return prisma.utterance.create({
        data: {
            text: data?.text ?? 'Test utterance text',
            startTimestamp: data?.startTimestamp ?? 0,
            endTimestamp: data?.endTimestamp ?? 10,
            speakerSegmentId,
        },
    })
}

export function metersToLatLngOffset(lat: number, dxMeters: number, dyMeters: number): { dLng: number; dLat: number } {
    const metersPerDegLat = 111320
    const metersPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180)
    const dLat = dyMeters / metersPerDegLat
    const dLng = dxMeters / metersPerDegLng
    return { dLng, dLat }
}


