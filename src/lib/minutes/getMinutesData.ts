// Callers authorize (the minutes and decisions routes gate on editing rights); the
// data function itself must also run from scripts, outside a request.
import { getCouncilMeetingDirect } from '@/lib/db/meetings';
import { getSubjectsForMeeting } from '@/lib/db/subject';
import { getExtractedDataForMeeting, getMeetingAttendance, SubjectExtractedData } from '@/lib/db/decisions';
import { getDecisionReadingsForMeeting } from '@/lib/db/decisionFacts';
import { isUnreadDecision } from '@/lib/decisionReading';
import { isEntryWithoutDocument } from '@/lib/decisions/entry';
import { getAttendanceEventsForMeeting, getDecisionConventionsOfBody } from '@/lib/db/derivationFacts';
import { placeOfficeChanges, officeMarks, officeStatusAtStart, rollCallAtStart } from '@/lib/derivation/placeEvents';
import { isPageChangeOfOffice, peopleInOfficeRollCall } from '@/lib/derivation/types';
import { readingStatesFacts } from '@/lib/derivation/load';
import { getPeopleOfCityForContent } from '@/lib/db/people';
import { getCity } from '@/lib/db/cities';
import { getRoleTitles } from '@/i18n/roleTitles';
import { getElectedOrderForBody } from '@/lib/sorting/people';
import { getSpeakerLabels, isRoleActiveAt, isMayorRole, isSubstituteMemberRole, mayorIsMemberOf } from '@/lib/utils/roles';
import { isYouthCouncil } from '@/lib/utils/youthCouncil';
import { agendaItemTitleOrName, isRecordSubject } from '@/lib/utils/subjects';
import { PersonWithRelations } from '@/lib/db/people';
import prisma from '@/lib/db/prisma';
import {
    MinutesData,
    MinutesSubject,
    MinutesMember,
    MinutesAttendanceChange,
    MinutesTranscriptEntry,
} from './types';
import { extractFirstName, formatSurnameFirst, isFemaleName } from '@/lib/formatters/name';
import {
    buildAttendance,
    buildVoteResult,
    buildCouncilComposition,
    buildAttendanceChanges,
    buildAttendanceChangesFromEvents,
    buildMayorNote,
    presidentStandIn,
    discussedElsewhereIds,
    discussionOrderLabel,
    minutesSections,
    sortByElectedOrder,
    buildDiscussionSummary,
    buildProceduralVotes,
    MemberResolver,
    ElectedOrderGetter,
    MayorChange,
} from './builders';

import { buildTranscriptEntriesFromUtterances, CrossSubjectInfo, SpeakerResolver } from './transcriptEntries';
import { buildCommitteeComposition } from './committeeComposition';
import { buildFixedSentences } from './fixedSentences';
import { meetingLabel } from '@/lib/meetingName';

/** Who a document says presided, read off the raw extraction it was stored with. */
function presidedByOf(extraction: unknown): { name: string; personId: string | null } | null {
    if (!extraction || typeof extraction !== 'object') return null;
    const presidedBy = (extraction as { presidedBy?: unknown }).presidedBy;
    if (!presidedBy || typeof presidedBy !== 'object') return null;
    const { name, personId } = presidedBy as { name?: unknown; personId?: unknown };
    if (typeof name !== 'string' || name.length === 0) return null;
    return { name, personId: typeof personId === 'string' && personId.length > 0 ? personId : null };
}

export async function getMinutesData(
    cityId: string,
    meetingId: string,
): Promise<MinutesData> {
    const [meeting, city, subjects, extractedData, people, storedRollCall, readings] = await Promise.all([
        getCouncilMeetingDirect(cityId, meetingId),
        getCity(cityId),
        getSubjectsForMeeting(cityId, meetingId),
        getExtractedDataForMeeting(cityId, meetingId),
        getPeopleOfCityForContent(cityId),
        getMeetingAttendance(cityId, meetingId),
        getDecisionReadingsForMeeting(cityId, meetingId),
    ]);

    if (!meeting) {
        throw new Error('Meeting not found');
    }
    if (!city) {
        throw new Error('City not found');
    }

    // Build lookup maps
    const peopleMap = new Map(people.map(p => [p.id, p]));
    const extractedDataMap = new Map<string, SubjectExtractedData>(
        extractedData.map(ed => [ed.subjectId, ed])
    );

    // The meeting's record subjects (agenda + outOfAgenda, excludes beforeAgenda) —
    // isRecordSubject is the one definition, shared with the decisions page.
    // Includes withdrawn subjects — they appear in the TOC but get empty transcript entries
    const sectionSubjects = subjects.filter(isRecordSubject);

    // Fetch ALL meeting utterances in a single query (no status filter)
    const allUtterances = await prisma.utterance.findMany({
        where: {
            speakerSegment: { meetingId: meeting.id, cityId },
        },
        select: {
            id: true,
            text: true,
            startTimestamp: true,
            endTimestamp: true,
            discussionSubjectId: true,
            discussionStatus: true,
            speakerSegment: {
                select: {
                    speakerTag: {
                        select: {
                            label: true,
                            personId: true,
                        },
                    },
                },
            },
        },
        orderBy: { startTimestamp: 'asc' },
    });

    // Linked utterances per subject, any status — the discussion summary's input.
    const linkedBySubject = new Map<string, typeof allUtterances>();
    for (const u of allUtterances) {
        if (!u.discussionSubjectId) continue;
        const list = linkedBySubject.get(u.discussionSubjectId);
        if (list) list.push(u); else linkedBySubject.set(u.discussionSubjectId, [u]);
    }

    // Subject title map for cross-subject annotations (includes all subjects)
    const subjectNameMap = new Map(subjects.map(s => [s.id, agendaItemTitleOrName(s)]));

    const meetingDate = new Date(meeting.dateTime);

    // Identify mayor once. A mayor who is not a member of the body is left out of
    // the rows, the composition and the changes list: the ΔΗΜΑΡΧΟΣ line names them.
    const mayorPersonRow = people.find(p =>
        p.roles.some(r => isRoleActiveAt(r, meetingDate) && isMayorRole(r))
    ) ?? null;
    // A youth council (#829) has no ΔΗΜΑΡΧΟΣ line: the mayor is not part of it.
    // A mayor who visits is a guest. The guest stays out of the rows, as above,
    // and their arrivals and departures stay in the changes list.
    const mayorHasLine = !isYouthCouncil(meeting.administrativeBody);
    const mayorPersonId = mayorPersonRow?.id ?? null;
    // On a body the mayor sits on (the Δημοτική Επιτροπή) they vote like a member and stay in the rows.
    const meetingBody = meeting.administrativeBody ? { id: meeting.administrativeBody.id, type: meeting.administrativeBody.type } : null;
    const mayorExcludedFromRows = mayorPersonRow && !mayorIsMemberOf(mayorPersonRow, meetingBody, meetingDate) ? mayorPersonId : null;

    const roleTitles = await getRoleTitles(city);
    const speakerLabels = (person: (typeof people)[number] | null | undefined) =>
        getSpeakerLabels(person?.roles ?? [], roleTitles, meetingDate, meetingBody);

    const resolveSpeaker: SpeakerResolver = (personId, label) => {
        const person = personId ? peopleMap.get(personId) : null;
        return {
            speakerName: person ? person.name_short : (label || 'Ομιλητής'),
            ...speakerLabels(person),
        };
    };

    // Shared member resolver: looks up person in peopleMap, resolves display info
    const resolveMember: MemberResolver = (personId, fallbackName) => {
        const { party, partyLabel } = speakerLabels(peopleMap.get(personId));
        return { personId, name: formatSurnameFirst(fallbackName), party, partyLabel };
    };

    const adminBodyId = meeting.administrativeBody?.id ?? null;

    const getElectedOrder: ElectedOrderGetter = (personId) => {
        const person = peopleMap.get(personId);
        return getElectedOrderForBody(person, adminBodyId);
    };

    // The subjects in discussion order, their temporal windows, and every utterance assigned to one bucket.
    // The order the derivation walks too: a body whose decision numbers follow
    // the discussion is ordered by them while no transcript gives an order (issue 1029).
    const conventions = meeting.administrativeBodyId ? await getDecisionConventionsOfBody(meeting.administrativeBodyId) : null;
    const byDecisionNumber = conventions?.decisionNumbersFollowDiscussion === true;
    const { ordered: sortedSubjects, assignment } = minutesSections(sectionSubjects, allUtterances, { byDecisionNumber });

    function buildTranscriptEntries(subjectId: string): MinutesTranscriptEntry[] {
        const utterances = assignment.utterancesBySubject.get(subjectId) || [];
        const crossMap = assignment.crossSubjectMap.get(subjectId);
        const crossSubjectInfo: CrossSubjectInfo | undefined = crossMap && crossMap.size > 0
            ? { crossSubjectUtterances: crossMap, subjectNames: subjectNameMap }
            : undefined;

        return buildTranscriptEntriesFromUtterances(utterances, resolveSpeaker, crossSubjectInfo);
    }

    function buildOrphanTranscriptEntries(utterances: typeof allUtterances): MinutesTranscriptEntry[] {
        return buildTranscriptEntriesFromUtterances(utterances, resolveSpeaker);
    }

    const preambleEntries = buildOrphanTranscriptEntries(assignment.preambleUtterances);
    const epilogueEntries = buildOrphanTranscriptEntries(assignment.epilogueUtterances);

    // Build a map from the active subjects' index → sortedSubjects index
    // so we can look up pre-discussion utterances correctly (preDiscussionByIndex
    // is keyed by active subject index, not by sortedSubjects index)
    const activeIndexToSubjectId = new Map<number, string>();
    let activeIdx = 0;
    for (const s of sortedSubjects) {
        if (!s.withdrawn) {
            activeIndexToSubjectId.set(activeIdx, s.id);
            activeIdx++;
        }
    }
    // Invert: subjectId → active index for lookup
    const subjectIdToActiveIndex = new Map<string, number>();
    for (const [idx, id] of activeIndexToSubjectId) {
        subjectIdToActiveIndex.set(id, idx);
    }

    // Who presided, as each subject's own document names it: the roster name when
    // the name resolved to a person, else the name as the document printed it.
    const documentedPresidedBy = new Map(sortedSubjects.map((s): [string, MinutesSubject['presidedBy']] => {
        const reading = readings.get(s.id);
        const documented = reading && readingStatesFacts(reading) ? presidedByOf(reading.extraction) : null;
        const person = documented?.personId ? peopleMap.get(documented.personId) : undefined;
        return [s.id, person ? { name: resolveMember(person.id, person.name).name, personId: person.id } : documented];
    }));
    // Who presided at the meeting: the first document that names one. The
    // meeting's ΠΡΟΕΔΡΟΣ line names this person when the president was absent
    // (`buildRollCall`), and a subject whose document names no one falls back to it.
    const presidedBy = sortedSubjects
        .map(s => documentedPresidedBy.get(s.id) ?? null)
        .find((p): p is NonNullable<typeof p> => p !== null) ?? null;

    // Build MinutesSubject for each
    const minutesSubjects: MinutesSubject[] = sortedSubjects.map((s) => {
        const ed = extractedDataMap.get(s.id);
        const attendance = ed && ed.attendance.length > 0
            ? buildAttendance(ed.attendance, mayorExcludedFromRows, resolveMember, getElectedOrder)
            : null;
        // No `ed` guard: a document can state its outcome in words and name no
        // voter at all, and that result comes from the phrase alone.
        const voteResult = buildVoteResult(
            ed?.votes ?? [], ed?.attendance ?? [], mayorExcludedFromRows, resolveMember, getElectedOrder,
            s.decision?.voteResultPhrase ?? null, s.decision?.enteredByOffice ?? false,
        );
        const activeIndex = subjectIdToActiveIndex.get(s.id);
        const preDiscussionUtterances = activeIndex !== undefined
            ? (assignment.preDiscussionByIndex.get(activeIndex) || [])
            : [];

        // Which subjects' sections hold utterances tagged to this subject
        const discussedElsewhere: NonNullable<MinutesSubject['discussedElsewhere']> = discussedElsewhereIds(s.id, assignment.crossSubjectMap)
            .flatMap(ownerSubjectId => {
                const ownerSubject = sectionSubjects.find(ss => ss.id === ownerSubjectId);
                return ownerSubject ? [{
                    subjectId: ownerSubjectId,
                    name: agendaItemTitleOrName(ownerSubject),
                    agendaItemIndex: ownerSubject.agendaItemIndex,
                }] : [];
            });

        return {
            subjectId: s.id,
            agendaItemIndex: s.agendaItemIndex,
            agendaSectionIndex: s.agendaSectionIndex,
            nonAgendaReason: s.nonAgendaReason,
            withdrawn: s.withdrawn,
            withdrawnOrNoDecisionSetByOffice: s.withdrawnOrNoDecisionSetByOffice,
            noDecision: s.noDecision,
            name: agendaItemTitleOrName(s),
            discussedWith: s.discussedIn ? {
                id: s.discussedIn.id,
                name: agendaItemTitleOrName(s.discussedIn),
                agendaItemIndex: s.discussedIn.agendaItemIndex,
                nonAgendaReason: s.discussedIn.nonAgendaReason,
            } : null,
            discussedElsewhere: discussedElsewhere.length > 0 ? discussedElsewhere : null,
            // A decision that the office entered, with no document yet (issue 1029), gives its number alone: the text comes with the document.
            decision: isEntryWithoutDocument(s.decision) ? (s.decision?.decisionNumber ? {
                decisionNumber: s.decision.decisionNumber, protocolNumber: null, excerpt: null, references: null, voteResultPhrase: null, unread: false, waitsForDocument: true,
            } : null) : s.decision?.pdfUrl ? {
                decisionNumber: s.decision.decisionNumber ?? null,
                protocolNumber: s.decision.protocolNumber,
                excerpt: s.decision.excerpt ?? null,
                references: s.decision.references ?? null,
                voteResultPhrase: s.decision.voteResultPhrase ?? null,
                unread: isUnreadDecision(s.decision, (ed?.votes.length ?? 0) > 0),
            } : null,
            presidedBy: documentedPresidedBy.get(s.id) ?? presidedBy,
            attendance,
            voteResult,
            discussion: buildDiscussionSummary(linkedBySubject.get(s.id) ?? []),
            preDiscussionEntries: buildOrphanTranscriptEntries(preDiscussionUtterances),
            transcriptEntries: buildTranscriptEntries(s.id),
        };
    });

    // Verify no utterances were lost — count at the output level (after both
    // assignment and consumption) to catch index mismatches or dropped buckets.
    // Counts utterances backing speaker entries, not the entries themselves
    // (speaker entries merge consecutive same-speaker utterances).
    const renderedUtteranceCount =
        assignment.preambleUtterances.length +
        assignment.epilogueUtterances.length +
        minutesSubjects.reduce((sum, s) => {
            const preDiscIdx = subjectIdToActiveIndex.get(s.subjectId);
            const preDiscCount = preDiscIdx !== undefined
                ? (assignment.preDiscussionByIndex.get(preDiscIdx)?.length ?? 0)
                : 0;
            const transcriptCount = assignment.utterancesBySubject.get(s.subjectId)?.length ?? 0;
            return sum + preDiscCount + transcriptCount;
        }, 0);
    if (renderedUtteranceCount !== allUtterances.length) {
        console.error(
            `[getMinutesData] Utterance count mismatch: ${renderedUtteranceCount} rendered vs ${allUtterances.length} total. ` +
            `Some utterances may be missing from the minutes.`
        );
    }

    // Council composition: all members sorted by elected order,
    // plus mayor and president of the administrative body.
    // Built from roles — no attendance dependency.
    const mayorPerson = mayorPersonId ? people.find(p => p.id === mayorPersonId) : null;
    const mayor = mayorPerson && mayorHasLine ? { personId: mayorPerson.id, name: mayorPerson.name } : null;

    let president: { personId: string; name: string } | null = null;
    if (adminBodyId) {
        for (const person of people) {
            const presidentRole = person.roles.find(r =>
                isRoleActiveAt(r, meetingDate) &&
                r.administrativeBodyId === adminBodyId && r.isHead
            );
            if (presidentRole) {
                president = { personId: person.id, name: person.name };
                break;
            }
        }
    }

    // Build a set of substitute member IDs (those with an «Αναπληρωματικό Μέλος» role)
    const substitutePersonIds = new Set<string>();
    if (adminBodyId) {
        for (const person of people) {
            const substituteRole = person.roles.find(r =>
                isRoleActiveAt(r, meetingDate) &&
                r.administrativeBodyId === adminBodyId &&
                isSubstituteMemberRole(r)
            );
            if (substituteRole) substitutePersonIds.add(person.id);
        }
    }

    const storedEvents = await getAttendanceEventsForMeeting(cityId, meetingId);
    // The office's marks follow the order of discussion here too, so the lists agree with the attendance at each item.
    const atStart = officeStatusAtStart(sortedSubjects, storedEvents);
    const meetingAttendance = rollCallAtStart(storedRollCall, atStart);

    // Council/committee composition and absent members.
    // When MeetingAttendance records exist (from decision extraction), use those
    // for both composition and present/absent status.
    // When they don't exist, build composition from roles — we know who the members
    // are, just not who was present/absent.
    let councilCompositionResult = null;
    let absentMembers: MinutesMember[] | null = null;

    if (meetingAttendance.length > 0) {
        const allMembers = meetingAttendance
            .map(a => resolveMember(a.personId, a.person.name));

        const regularMembers = allMembers.filter(m => !substitutePersonIds.has(m.personId));
        const substituteMembers = allMembers.filter(m => substitutePersonIds.has(m.personId));

        councilCompositionResult = buildCouncilComposition(
            regularMembers, substituteMembers, mayor, president, mayorExcludedFromRows, getElectedOrder,
        );

        absentMembers = meetingAttendance
            .filter(a => a.status === 'ABSENT')
            .map(a => resolveMember(a.personId, a.person.name))
            .sort((a, b) => sortByElectedOrder(a, b, getElectedOrder));
    } else if (adminBodyId) {
        // Fallback: build composition from roles (no present/absent info)
        const roleMembers = people.filter(p =>
            p.roles.some(r => isRoleActiveAt(r, meetingDate) && r.administrativeBodyId === adminBodyId)
        );
        const allMembers = roleMembers.map(p => resolveMember(p.id, p.name));
        const regularMembers = allMembers.filter(m => !substitutePersonIds.has(m.personId));
        const substituteMembers = allMembers.filter(m => substitutePersonIds.has(m.personId));

        councilCompositionResult = buildCouncilComposition(
            regularMembers, substituteMembers, mayor, president, mayorExcludedFromRows, getElectedOrder,
        );
    }


    if (councilCompositionResult) councilCompositionResult.presidedBy = presidedBy;
    const presidentPersonId = president?.personId ?? null;
    const presidentAbsent = presidentPersonId !== null
        && meetingAttendance.some(a => a.personId === presidentPersonId && a.status === 'ABSENT');
    const standIn = presidentPersonId !== null ? presidentStandIn(presidentPersonId, presidentAbsent, presidedBy) : null;
    const someoneElsePresided = standIn !== null;
    // Who the start sentence names in the place of the president (#1036, G13):
    // a person of the roster that the documents say presided, whatever the
    // roll call says. A president can attend and not preside, and a meeting can
    // have no roll call. The ΠΡΟΕΔΡΟΣ line keeps the narrower rule of
    // `presidentStandIn`. A name that is not a person of the roster can be the
    // president, so it does not count here.
    const presiderOfSentence = presidedBy?.personId && presidedBy.personId !== presidentPersonId ? presidedBy.personId : null;

    // Arrivals and departures: from the events the documents state when we hold
    // them, else reconstructed from per-subject attendance diffs (older polls).
    const inOfficeRollCall = peopleInOfficeRollCall(meetingAttendance);
    const attendanceChangesSource = storedEvents.length > 0 ? 'events' : 'diff';
    // The mayor's own arrivals and departures print in the mayor's note, not in
    // the list, when the note has a line: the ΔΗΜΑΡΧΟΣ line of a mayor who is
    // not a member, or the ΠΡΟΕΔΡΟΣ line of a committee the mayor presides, as
    // the minutes print «ΠΡΟΕΔΡΟΣ: … (ΔΗΜΑΡΧΟΣ)». A member mayor who does not
    // preside has no line, so their changes stay in the list. So do the changes
    // of an absent presiding mayor whose line names who presided instead.
    const mayorPresides = mayorPersonId !== null && presidentPersonId === mayorPersonId && !someoneElsePresided;
    const mayorWithNoteChanges = mayorHasLine ? mayorExcludedFromRows ?? (mayorPresides ? mayorPersonId : null) : null;
    let attendanceChanges: MinutesAttendanceChange[];
    let mayorChanges: MayorChange[];
    if (attendanceChangesSource === 'events') {
        const fromEvents = buildAttendanceChangesFromEvents(
            // The attendance of these people is the office's, so a page's change of
            // theirs moved no row and the sentence would contradict the table.
            placeOfficeChanges(sortedSubjects, storedEvents.filter(e => !isPageChangeOfOffice(e, inOfficeRollCall)), officeMarks(meetingAttendance, atStart)),
            minutesSubjects.filter(s => !s.withdrawn).map(s => ({
                subjectId: s.subjectId, name: s.name, agendaItemIndex: s.agendaItemIndex, nonAgendaReason: s.nonAgendaReason,
                attendance: s.attendance, decisionNumber: s.decision?.decisionNumber ?? null,
            })),
            (personId) => {
                const person = peopleMap.get(personId);
                return person ? resolveMember(personId, person.name) : null;
            },
            mayorWithNoteChanges,
        );
        attendanceChanges = fromEvents.changes;
        mayorChanges = fromEvents.mayorChanges;
    } else {
        const fromDiff = buildAttendanceChanges(
            minutesSubjects.filter(s => !s.withdrawn),
            absentMembers,
            mayorWithNoteChanges,
        );
        attendanceChanges = fromDiff.changes;
        mayorChanges = fromDiff.mayorChanges;
    }

    // What the mayor's line says after the name: the ΔΗΜΑΡΧΟΣ line, or the
    // ΠΡΟΕΔΡΟΣ line of a committee the mayor presides. The roll call is the meeting's
    // own attendance row.
    if (councilCompositionResult?.mayor) {
        const mayorRollCall = meetingAttendance.find(a => a.personId === mayorPersonId)?.status ?? null;
        councilCompositionResult.mayor.note = buildMayorNote(
            mayorRollCall,
            mayorChanges,
            mayorPerson ? isFemaleName(extractFirstName(mayorPerson.name)) : false,
        );
    }

    // The order line, when subjects were discussed out of natural order.
    const discussionOrderLabelText = discussionOrderLabel(minutesSubjects.filter(s => !s.withdrawn));

    return {
        city: {
            name: city.name,
            name_municipality: city.name_municipality,
            timezone: city.timezone,
            logoImage: city.logoImage,
            realm: city.realm,
            authorityType: city.authorityType,
        },
        meeting: {
            id: meeting.id,
            cityId: meeting.cityId,
            name: meetingLabel(meeting, 'el', city.timezone),
            dateTime: meeting.dateTime.toISOString(),
        },
        administrativeBody: meeting.administrativeBody
            ? { name: meeting.administrativeBody.name, type: meeting.administrativeBody.type }
            : null,
        councilComposition: councilCompositionResult,
        committeeComposition: adminBodyId && meeting.administrativeBody?.type === 'committee'
            ? buildCommitteeComposition({
                people, bodyId: adminBodyId, date: meetingDate,
                presidentId: president?.personId ?? null, substituteIds: substitutePersonIds, titles: roleTitles,
            })
            : null,
        absentMembers,
        preambleEntries,
        attendanceChanges,
        discussionOrderLabel: discussionOrderLabelText,
        proceduralVotes: buildProceduralVotes(
            allUtterances,
            sectionSubjects.map(s => ({
                id: s.id,
                name: agendaItemTitleOrName(s),
                agendaItemIndex: s.agendaItemIndex,
                nonAgendaReason: s.nonAgendaReason === 'outOfAgenda' ? 'outOfAgenda' : null,
            })),
        ),
        subjects: minutesSubjects,
        epilogueEntries,
        fixedSentences: buildFixedSentences({
            // The app does not hold the invitation's protocol number and date yet (opencouncil-tasks#131).
            invitationProtocol: null,
            presidentName: president?.name ?? null,
            // A sentence names a person first name first, so it reads the roster name, not the name of the lists.
            // An absent president did not open the meeting, also when no document names who did.
            standIn: presiderOfSentence
                ? { name: peopleMap.get(presiderOfSentence)?.name ?? null }
                : presidentAbsent ? { name: null } : null,
            bodyName: meeting.administrativeBody?.name ?? null,
            municipalityName: city.name_municipality,
            kind: meeting.kind,
            urgent: meeting.urgent,
            sessionNumber: meeting.sessionNumber,
            dateTime: meetingDate,
            timezone: city.timezone,
            format: meeting.format,
            // The place of the meeting, else the hall of its body. The sentence leaves it out for a format with no place.
            place: meeting.place ?? meeting.administrativeBody?.place ?? null,
        }),
    };
}
