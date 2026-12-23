import {
    Topic, 
    AdministrativeBody,
    TaskStatus,
} from '@prisma/client';

// Import types first
import type { PersonWithRelations } from '../people';
import type { PartyWithPersons } from '../parties';
import type { CityWithGeometry } from '../cities';
import type { HighlightWithUtterances } from '../highlights';
import type { SegmentWithRelations } from '../speakerSegments';
import { CouncilMeetingWithAdminBodyAndSubjects } from '../meetings';

// Re-export db types
export * from './roles';
export * from './contribution';
export * from './meetingSummary';
export * from './administrativeBody';
export * from './user';
export * from './mcpToken';
export * from './topic';
export * from './documentSend';
export * from './documentTemplate';

// Meeting with all related data
export type MeetingWithAllData = CouncilMeetingWithAdminBodyAndSubjects & {
    speakerSegments: SegmentWithRelations[];
    highlights: HighlightWithUtterances[];
    taskStatuses: TaskStatus[];
};

/**
 * Seed data types
 */

export interface SeedData {
    metadata: {
        extractedAt: string;
        pairs: string[];
        schema_version: string;
    };
    cities: CityWithGeometry[];
    meetings: MeetingWithAllData[];
    persons: PersonWithRelations[];
    parties: PartyWithPersons[];
    topics: Topic[];
    administrativeBodies: AdministrativeBody[];
}
export * from './meeting';
export * from './adaLookups';
export * from './decision';
export * from './highlight';
export * from './consultation';
export * from './city';
export * from './notificationConfig';
