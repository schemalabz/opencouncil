import 'server-only';
import { getCouncilMeetingDirect } from '@/lib/db/meetings';
import { getDecisionTableCity, getDecisionTableSubjects, getDecisionTableVoters } from '@/lib/db/decisionsTable';
import { getActivePartyRole } from '@/lib/utils/roles';
import { surnameOf } from './namedVotes';
import { NotFoundError } from '@/lib/api/errors';
import { meetingLabel } from '@/lib/meetingName';
import { buildDecisionTable, type DecisionTable } from './rows';

/** What the DOCX prints. Plain values only: the data crosses a route boundary as JSON. */
export interface DecisionsTableData {
    city: { name_municipality: string; timezone: string };
    /** `name` is the meeting's label: the body, the title and the date, or the stored name that says them. */
    meeting: { id: string; cityId: string; name: string; dateTime: string; protocolNumber: string | null };
    table: DecisionTable;
}

/**
 * The Πίνακας αποφάσεων of one meeting, through the same row builder as the
 * two on-screen tables. The caller authorizes: the route gates on editing
 * rights.
 */
export async function getDecisionsTableData(cityId: string, meetingId: string): Promise<DecisionsTableData> {
    const [meeting, city, subjects, people] = await Promise.all([
        getCouncilMeetingDirect(cityId, meetingId),
        getDecisionTableCity(cityId),
        getDecisionTableSubjects(cityId, meetingId),
        getDecisionTableVoters(cityId),
    ]);
    if (!meeting || !city) throw new NotFoundError(`Meeting not found: ${cityId}/${meetingId}`);

    // The names the table prints, with each member's party on the meeting's date.
    const voters = new Map(people.map(p => {
        const party = getActivePartyRole(p.roles, undefined, meeting.dateTime)?.party ?? null;
        return [p.id, { name: p.name, surname: surnameOf(p.name_short, p.name), partyId: party?.id ?? null, partyName: party?.name ?? null }];
    }));

    return {
        city: { name_municipality: city.name_municipality, timezone: city.timezone },
        meeting: {
            id: meeting.id,
            cityId: meeting.cityId,
            name: meetingLabel(meeting, 'el', city.timezone),
            dateTime: meeting.dateTime.toISOString(),
            protocolNumber: meeting.decisionsTableProtocolNumber,
        },
        // A council's table names a party as a whole; a committee's names each member (issue 1029).
        table: buildDecisionTable(subjects.map(({ attendance, ...s }) => ({
            ...s, presence: attendance, decision: s.decision && { ...s.decision, entered: s.decision.enteredById !== null },
        })),
            { voters, groupByParty: meeting.administrativeBody?.type === 'council' }),
    };
}
