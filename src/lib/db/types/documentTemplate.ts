// The shared Prisma shapes of the document templates (#1036).
import type { Prisma } from '@prisma/client';
import type { DocumentTemplate } from '@/lib/documents/templates';

/** A template as a render reads it. */
export const storedTemplateSelect = {
    name: true,
    layout: true,
    blocks: true,
} satisfies Prisma.DocumentTemplateSelect;

/** A template as the template page lists it, with each send that carries it. */
export const documentTemplateListSelect = {
    id: true,
    ...storedTemplateSelect,
    updatedAt: true,
    sendSettings: {
        select: {
            kind: true,
            enabled: true,
            administrativeBody: { select: { id: true, name: true, city: { select: { id: true, name: true } } } },
        },
        orderBy: [{ administrativeBody: { city: { name: 'asc' as const } } }, { administrativeBody: { name: 'asc' as const } }],
    },
} satisfies Prisma.DocumentTemplateSelect;

type DocumentTemplateListRow = Prisma.DocumentTemplateGetPayload<{ select: typeof documentTemplateListSelect }>;

/** A stored template with its blocks checked, and the sends of the bodies that carry it. */
export type DocumentTemplateWithUses = Omit<DocumentTemplateListRow, 'blocks' | 'layout' | 'name'> & DocumentTemplate;

/** A template as the body form offers it. */
export const documentTemplateOptionSelect = { id: true, name: true } satisfies Prisma.DocumentTemplateSelect;

export type DocumentTemplateOption = Prisma.DocumentTemplateGetPayload<{ select: typeof documentTemplateOptionSelect }>;

/** What the name of a meeting reads (MeetingNameFields), for the meeting that a preview prints. */
export const previewMeetingSelect = {
    id: true,
    name: true,
    name_en: true,
    kind: true,
    urgent: true,
    sessionNumber: true,
    dateTime: true,
    administrativeBody: { select: { name: true, name_en: true } },
    city: { select: { timezone: true } },
} satisfies Prisma.CouncilMeetingSelect;

/** A city as the template page offers it for a preview. */
export const previewCitySelect = { id: true, name: true } satisfies Prisma.CitySelect;

export type PreviewCity = Prisma.CityGetPayload<{ select: typeof previewCitySelect }>;

/** A meeting as the template page offers it for a preview. */
export interface PreviewMeeting {
    id: string;
    label: string;
}
