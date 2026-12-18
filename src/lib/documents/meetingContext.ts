import "server-only";
import { getRoleTitles } from '@/i18n/roleTitles';
import { ConflictError, NotFoundError } from '@/lib/api/errors';
import { getCity } from '@/lib/db/cities';
import { getCouncilMeeting } from '@/lib/db/meetings';
import { getPeopleOfCityForContent } from '@/lib/db/people';
import { getTranscript } from '@/lib/db/transcript';
import { getMinutesData } from '@/lib/minutes/getMinutesData';
import { authorityHasDocument } from '@/lib/utils/authority';
import { documentContext, headOfMeeting, type DocumentContext, type DocumentData } from './block';

/**
 * The context of one meeting. A part that the caller holds already goes in
 * `known`. Each other part comes from the database when a block first reads it.
 */
export function meetingContext(
    cityId: string,
    meetingId: string,
    known: Partial<Pick<DocumentData, 'minutes' | 'transcript'>> = {},
): DocumentContext {
    let found: ReturnType<typeof findMeetingAndCity> | undefined;
    const meetingAndCity = () => found ??= findMeetingAndCity(cityId, meetingId);

    return documentContext(known, {
        head: async () => {
            const { meeting, city } = await meetingAndCity();
            return headOfMeeting(meeting, city);
        },
        minutes: async () => {
            const minutes = await getMinutesData(cityId, meetingId);
            // The same rule as the minutes route: a region gets no part of the minutes in a document.
            if (!authorityHasDocument(minutes.city, 'minutes')) {
                throw new ConflictError('The minutes are not available for a region');
            }
            return minutes;
        },
        transcript: async () => {
            const [{ meeting, city }, transcript, people] = await Promise.all([
                meetingAndCity(),
                getTranscript(meetingId, cityId),
                getPeopleOfCityForContent(cityId),
            ]);
            if (!transcript || transcript.length === 0) {
                throw new NotFoundError(`Transcript not found for meeting: ${cityId}/${meetingId}`);
            }
            // The titles are in the language of the city: the municipality reads this document.
            return { city, meeting, transcript, people, roleTitles: await getRoleTitles(city) };
        },
    });
}

async function findMeetingAndCity(cityId: string, meetingId: string) {
    const [meeting, city] = await Promise.all([getCouncilMeeting(cityId, meetingId), getCity(cityId)]);
    if (!meeting) throw new NotFoundError(`Meeting not found: ${cityId}/${meetingId}`);
    if (!city) throw new NotFoundError(`City not found: ${cityId}`);
    return { meeting, city };
}
