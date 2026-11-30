"use client"

import { useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, RotateCcw, Search } from 'lucide-react';
import type * as z from 'zod';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { AdminStrip, AdminToolButton } from '@/components/admin/AdminStrip';
import { useCouncilMeetingData } from '../CouncilMeetingDataContext';
import { MinutesSendLine } from './rail/MinutesSendLine';
import type { DocumentState } from '@/lib/documents/status';
import { useTranscriptOptions } from '../options/OptionsContext';
import { DecisionWithSource, SubjectExtractedData } from '@/lib/db/decisions';
import { MeetingCandidate } from '@/lib/db/decisionCandidateShape';
import type { AdaLookupOutcome, AdministrativeBodySettings } from '@/lib/db/types';
import { ADA_LOOKUP_SETTLE_MS } from '@/lib/db/types/adaLookups';
import { getPollingHistoryForMeeting, requestPollDecisions, resolveCandidateConflict } from '@/lib/actions/decisions';
import { getDocumentState } from '@/lib/actions/documentSends';
import { pollCadence, takesNoDecisions } from '@/lib/tasks/pollDecisionsBackoff';
import { takesPlace } from '@/lib/meetingLifecycleRules';
import { calculateVoteResult, voteCountsPhrase, voteResultSentence } from '@/lib/utils/votes';
import { formatCalendarDate, formatDate, localCalendarDate } from '@/lib/formatters/time';
import { getLocalizedMunicipalityName, getLocalizedName, getSurname } from '@/lib/formatters/name';
import type { decisionActionSchema, decisionUpsertSchema } from '@/lib/zod-schemas/decision';
import { agendaItemTitleOrName, getAgendaLabel, isRecordSubject, orderRecordSubjects } from '@/lib/utils/subjects';
import { buildDecisionTable, type DecisionTableSubject } from '@/lib/decisionsTable/rows';
import { causeFromPayload, decisionWriteCause, DecisionWriteError } from '@/lib/utils/decisionWriteCause';
import { cn, normalizeText } from '@/lib/utils';
import { surfaceCardClass, TWO_COLUMN_GRID } from '@/components/ui/surface-card';
import { tableDeadlineDay, tableDeadlineWindow } from '@/lib/decisionsTable/deadline';
import { QuietButton } from '@/components/meetings/decisions/controls';
import { CollapsibleMarkdown, NameList } from '@/components/meetings/decisions/shared';
import { scrollElementToContainerTop } from '@/lib/utils/scrollAnchor';
import { attentionCount, estimateWork, isLikelyMatch, meetingPageQueues, splitWaitingSubjects, linksToRead } from '@/components/meetings/decisions/candidates';
import { rowCandidates } from '@/components/meetings/decisions/rowCandidates';
import { QuestionsCard, type Receipt } from '@/components/meetings/decisions/QuestionsCard';
import { DecisionsTable, type DecisionsFilter, type TableRow } from '@/components/meetings/decisions/DecisionsTable';
import { auditSignalFor } from '@/components/meetings/decisions/auditSignal';
import { changeKey, documentCountsByChange } from '@/components/meetings/decisions/changeDocumentCounts';
import { AuditEvidence } from '@/components/meetings/decisions/AuditEvidence';
import { useAuditMode } from '@/components/meetings/decisions/useAuditMode';
import { LinkPanel, type PanelConfirm, type PanelSubject } from '@/components/meetings/decisions/LinkPanel';
import { SubjectPicker } from '@/components/meetings/decisions/SubjectPicker';
import type { DiavgeiaFooterState } from '@/components/meetings/decisions/DiavgeiaFooter';
import { AdaLookupStep, type AdaLookupState } from '@/components/meetings/decisions/AdaLookupStep';
import { readAdaLookup } from '@/lib/actions/adaLookups';
import { readDiavgeiaUnitEntries } from '@/lib/utils/diavgeiaUnitScope';
import { ConfirmSheet } from '@/components/meetings/decisions/ConfirmSheet';
import { CandidateFacts } from '@/components/meetings/decisions/CandidateFacts';
import { ManualDecisionForm, type ManualDecisionEntry } from '@/components/meetings/decisions/ManualDecisionForm';
import type { MinutesJson, MinutesSubject } from '@/lib/minutes/types';
import { buildTimeline } from '@/components/meetings/decisions/timeline';
import { SubjectPresence } from '@/components/meetings/decisions/SubjectPresence';
import { buildAttendance, buildSubjectRollCall } from '@/lib/minutes/builders';
import { downloadFromUrl, generateMinutesFileName } from '@/lib/export/download';
import { MinutesPreviewDialog } from '@/components/meetings/decisions/MinutesPreviewDialog';
import { DerivationDialog } from '@/components/meetings/decisions/DerivationDialog';
import { DecisionsRail } from '@/components/meetings/decisions/rail/DecisionsRail';
import type { ConventionsPanel } from '@/components/meetings/decisions/rail/ConventionsSection';
import type { DerivationOutput } from '@/lib/derivation/types';
import { nameIssue } from '@/lib/derivation/issueText';
import { authorityHasDocument } from '@/lib/utils/authority';
import { withDocument } from '@/lib/decisions/document';
import { canEnterItem, holdsEntry } from '@/lib/decisions/entry';
import { useRouter } from 'next/navigation';
import { callEntryAction, ItemEntryForm, type EntryParty } from '@/components/meetings/decisions/entry/ItemEntryForm';
import { ItemTitleForm } from '@/components/meetings/decisions/entry/ItemTitleForm';
import { ProtocolNumberField } from '@/components/meetings/decisions/entry/EntryRailCards';
import { AttendancePanel, type DraftChange } from '@/components/meetings/decisions/entry/AttendancePanel';
import { EntryGuide } from '@/components/meetings/decisions/entry/EntryGuide';
import { OutOfAgendaCard, type OutOfAgendaAnswer } from '@/components/meetings/decisions/entry/OutOfAgendaControls';
import { itemAfter } from '@/lib/derivation/placeEvents';
import { attendanceCount, savedItemEntry, type EntryMember } from '@/components/meetings/decisions/entry/picks';
import { addOutOfAgendaItem, getMeetingEntry, removeOutOfAgendaItem, setNoOutOfAgendaItems, type MeetingEntryResult } from '@/lib/actions/meetingEntry';
import type { MeetingEntry } from '@/lib/db/meetingEntry';
import { partyRoleOnDate } from '@/lib/decisions/entryPicks';
import { isMayorRole, isRoleActiveAt, mayorIsMemberOf } from '@/lib/utils/roles';
import { isYouthCouncil } from '@/lib/utils/youthCouncil';

/** MeetingCandidate as it arrives over JSON — dates serialized to strings. */
type CandidateView = Omit<MeetingCandidate, 'publishDate' | 'meetingDate'> & {
    publishDate: string | null;
    meetingDate: string | null;
};

/** The decisions route's payload, as the page reads it. */
interface DecisionsPayload {
    decisions: DecisionWithSource[];
    extractedData: SubjectExtractedData[];
    candidates?: CandidateView[];
    derivation?: DerivationOutput;
}

/** Every write the page can POST to the decisions route. */
type DecisionsAction = z.input<typeof decisionActionSchema>;

/** The row panel: which row it belongs to, what it is doing, what it is asking. */
interface PanelState {
    subjectId: string;
    /** What the person opened it for. A row that fills itself from a background
     * poll while the panel is open must not re-title the panel mid-task, so the
     * "current decision" block follows this rather than the live row. */
    mode: 'link' | 'change' | 'entry';
    query: string;
    confirm: PanelConfirm | null;
    /** A failed write, shown inline. The row is unchanged when this is set. */
    error: string | null;
    /** The ΑΔΑ step's state. It lives on the page because the poll that answers it does. */
    lookup: AdaLookupState;
    /** A manual entry waiting in the sheet for «Αποθήκευση». */
    manual: ManualDecisionEntry | null;
    /** The last entry the form continued with, so the form refills if it remounts. */
    lastManual: ManualDecisionEntry | null;
}

/** A rejected proposal, kept on the page so the row and its receipt can undo it together. */
interface RejectedProposal {
    candidateId: string;
    number: string;
    /** The receipt the same undo removes — otherwise the card keeps offering an
     * undo for a dismissal the row already took back, and the second click fails. */
    receiptId: string;
}

/** What the view sheet shows: a linked decision, or an unplaced candidate's document. */
interface SheetView {
    title: string | null;
    decisionNumber: string | null;
    pdfUrl: string;
    ada: string | null;
    /** Set only for a linked decision — the sheet names the subject it belongs to. */
    subjectId: string | null;
    subjectName: string | null;
    /** A candidate opened from a subject's row: the subject a link would go to. */
    target: { subjectId: string; candidate: CandidateView } | null;
}

/** The number a decision is known by; Diavgeia's filing protocol stands in until
 * `decisionNumber` is backfilled, and the label of last resort says only that a
 * decision is there. */
const decisionNumberOf = (decision: DecisionWithSource, fallback: string): string =>
    decision.decisionNumber || decision.protocolNumber || fallback;

const candidateNumberOf = (candidate: CandidateView): string => candidate.decisionNumber ?? candidate.ada;

/**
 * How many receipts the card keeps.
 *
 * A receipt exists for its undo, and that undo is short-lived by design — the
 * next answer supersedes it. Keeping every one of them pushed the Πίνακας off
 * the screen for the rest of a session on a long meeting, with nothing to
 * dismiss them.
 */
const MAX_RECEIPTS = 4;

/** Clearance from the scroll container's top edge when jumping to the table,
 * so the card's own border does not sit flush against it (and there is room
 * for a sticky header the container may gain later). */
const JUMP_TO_TABLE_MARGIN_PX = 16;

/** Index anything the derivation reports per subject. Rows with no subject —
 * the meeting-wide issues — belong to the rail's card, not to a table row. */
function bySubject<T extends { subjectId?: string }>(rows: T[]): Map<string, T[]> {
    const map = new Map<string, T[]>();
    for (const row of rows) {
        if (!row.subjectId) continue;
        const list = map.get(row.subjectId);
        if (list) list.push(row);
        else map.set(row.subjectId, [row]);
    }
    return map;
}

/** Turn a failed response into the error the page reads causes from. */
const writeFailure = async (response: Response): Promise<DecisionWriteError> => {
    const payload = await response.json().catch(() => null) as unknown;
    return new DecisionWriteError(causeFromPayload(payload), `HTTP ${response.status}`);
};

export function MeetingDecisionsPage({ cityAdmin, isSuperAdmin, bodySettings, minutesSend: minutesSendAtLoad }: {
    /** The viewer holds the `admin` right on the city: the audit mode and the extraction actions. */
    cityAdmin: boolean;
    /** The viewer may send the minutes by hand, which only a superadmin may. */
    isSuperAdmin: boolean;
    /** Where the minutes stand with the back office of the body, at the server render. Null when the body does not send its minutes. */
    minutesSend: DocumentState | null;
    /** The settings of the meeting's body. The page reads them for an editor; the public meeting does not carry them. */
    bodySettings: Pick<AdministrativeBodySettings, 'diavgeiaUnitIds' | 'decisionConventions'> | null;
}) {
    // The mode lives here rather than in the rail that toggles it, because the
    // table and the sheet read it too, and a superadmin's choice must never
    // reach a page rendered for anyone else.
    const [auditModePreference, setAuditMode] = useAuditMode();
    const auditMode = cityAdmin && auditModePreference;
    const { toast } = useToast();
    const { subjects, meeting, city, getPerson, people, parties } = useCouncilMeetingData();
    // A viewer reads the table; a records keeper links the decisions and
    // produces the minutes. The destructive controls stay the city admin's.
    const { options: { can } } = useTranscriptOptions();
    const canEdit = can('records.edit');
    const canExport = can('minutes.export');
    const router = useRouter();
    // The office's entry of its Draft Minutes (issue 1029). Null until it loads,
    // and after a failed load: the page then works with the documents alone.
    const [loadedEntry, setEntry] = useState<MeetingEntry | null>(null);
    /** Where the attendance form is open: in the guide, or in a card of its own once the guide is done. */
    const [attendanceIn, setAttendanceIn] = useState<'guide' | 'card' | null>(null);
    const attendanceOpen = attendanceIn !== null;
    /** The arrivals and departures in the open attendance form, saved or not. */
    const [typedChanges, setTypedChanges] = useState<readonly DraftChange[] | null>(null);
    // A failed load is said, with a retry: without the entry the page looks like one with no entry at all.
    const [entryLoadFailed, setEntryLoadFailed] = useState(false);
    const [entryLoadAttempt, setEntryLoadAttempt] = useState(0);
    // A λογοδοσία or an απολογισμός has no decisions on Diavgeia: the page offers no poll for it.
    const noDecisions = takesNoDecisions(meeting);
    // Where today stands against the days the law gives for the Πίνακας. The
    // office has nothing to enter for a meeting that takes no decisions, that did
    // not take place, or that has not begun.
    const deadlineWindow = tableDeadlineWindow(new Date(meeting.dateTime), city.timezone, new Date());
    const entry = canEdit && !noDecisions && takesPlace(meeting) && deadlineWindow !== 'before' ? loadedEntry : null;
    const t = useTranslations('admin.adminActions');
    const tPage = useTranslations('admin.decisionsPage');
    const tTable = useTranslations('decisionsTable');
    const tSubject = useTranslations('Subject');
    const locale = useLocale();
    // What a poll would actually ask Diavgeia for. Parsed through the same
    // helper the task uses, so a malformed entry surfaces here — in the admin
    // page, before it fails a poll — rather than only in the task log.
    const pollScope = useMemo(
        () => readDiavgeiaUnitEntries(bodySettings?.diavgeiaUnitIds),
        [bodySettings?.diavgeiaUnitIds],
    );
    // The rules the derivation read this body's documents by, for the rail.
    // getMeetingBodySettings parsed them: an unparseable record is null, as
    // good as none, and the section says so. The rail edits them in place.
    const conventionsPanel = useMemo<ConventionsPanel | null>(() => {
        const body = meeting.administrativeBody;
        if (!body) return null;
        return {
            rules: bodySettings?.decisionConventions ?? null,
            bodyName: getLocalizedName(body, locale),
            cityName: getLocalizedMunicipalityName(city, locale),
            cityId: city.id,
            bodyId: body.id,
        };
    }, [meeting.administrativeBody, bodySettings?.decisionConventions, city, locale]);

    const [decisions, setDecisions] = useState<Record<string, DecisionWithSource>>({});
    const [candidates, setCandidates] = useState<CandidateView[]>([]);
    const [extractedData, setExtractedData] = useState<Record<string, SubjectExtractedData>>({});
    const [derivation, setDerivation] = useState<DerivationOutput | null>(null);
    const [isRederiving, setIsRederiving] = useState(false);
    const [hasLoaded, setHasLoaded] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [minutes, setMinutes] = useState<MinutesJson | null>(null);
    const [minutesFailed, setMinutesFailed] = useState(false);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [derivationOpen, setDerivationOpen] = useState(false);
    const openDerivation = useCallback(() => setDerivationOpen(true), []);
    // Undefined for anyone but a superadmin. The audit line and the issues card
    // offer the link only when they are handed one, so withholding the callback
    // is what keeps the glossary out of a city admin's reach — no second
    // permission check down there to keep in step with this one.
    const explainDerivation = cityAdmin ? openDerivation : undefined;
    const [pollingStatus, setPollingStatus] = useState<Awaited<ReturnType<typeof getPollingHistoryForMeeting>> | null>(null);
    const [isPolling, setIsPolling] = useState(false);
    const [isClearing, setIsClearing] = useState(false);
    const [resettingSubjectId, setResettingSubjectId] = useState<string | null>(null);
    const [busySubjectId, setBusySubjectId] = useState<string | null>(null);
    const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);

    const [filter, setFilter] = useState<DecisionsFilter>('all');
    const [subjectQuery, setSubjectQuery] = useState('');
    const [panel, setPanel] = useState<PanelState | null>(null);
    const [pickerCandidateId, setPickerCandidateId] = useState<string | null>(null);
    const [pickerQuery, setPickerQuery] = useState('');
    const [receipts, setReceipts] = useState<Receipt[]>([]);
    /** Candidates set aside in this session, by id. The route only sends
     * unresolved candidates, so a dismissed one is gone from `candidates` on
     * the next load — and its receipt could no longer show what it set aside. */
    const [setAside, setSetAside] = useState<Record<string, CandidateView>>({});
    const [rejected, setRejected] = useState<Record<string, RejectedProposal>>({});
    /** The document the sheet shows, and the row it was opened from — a
     * candidate opened from a row can be matched to it from the sheet. */
    const [viewing, setViewing] = useState<{ id: string; targetSubjectId: string | null } | null>(null);
    /** The other organization a looked-up document came from, by its ΑΔΑ. No
     * column holds it, and the panel's lookup state goes when the panel closes:
     * the sheet opened again later still has to warn. */
    const [lookupOrganizations, setLookupOrganizations] = useState<Record<string, string>>({});
    const openSheet = useCallback(
        (documentId: string, targetSubjectId: string | null) => setViewing({ id: documentId, targetSubjectId }),
        [],
    );
    // Bumped by handleJumpToTable; the effect below fires after the filter
    // change it triggers has committed, so it measures the table at its new
    // (post-filter) height rather than the one before the click.
    const [jumpToTableRequest, setJumpToTableRequest] = useState(0);
    /** The subject whose issues are open in a row under it, in audit mode. */
    const [openAuditSubjectId, setOpenAuditSubjectId] = useState<string | null>(null);
    // Bumped when the issues card sends the page to a subject; the effect below
    // scrolls once the row it opened has rendered.
    const [auditJumpRequest, setAuditJumpRequest] = useState(0);
    const tableRef = useRef<HTMLDivElement>(null);
    const receiptSeq = useRef(0);
    /** The last write the row panel sent. Its error strip sends this one again:
     * a "Δοκιμή ξανά" that only cleared the error flag promised a second attempt
     * and made none. */
    const panelRetry = useRef<(() => void) | null>(null);

    const fetchDecisions = useCallback(async (): Promise<DecisionsPayload | null> => {
        try {
            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions`);
            if (!response.ok) {
                // An empty page and a failed load must not look the same: 0/N
                // linked would invite re-linking work that already exists.
                setLoadFailed(true);
                return null;
            }
            const data = await response.json() as DecisionsPayload;
            const decisionMap: Record<string, DecisionWithSource> = {};
            for (const decision of data.decisions) decisionMap[decision.subjectId] = decision;
            const extractedMap: Record<string, SubjectExtractedData> = {};
            for (const extracted of data.extractedData) extractedMap[extracted.subjectId] = extracted;
            setDecisions(decisionMap);
            setCandidates(data.candidates ?? []);
            setExtractedData(extractedMap);
            setDerivation(data.derivation ?? null);
            setLoadFailed(false);
            return data;
        } catch {
            setLoadFailed(true);
            return null;
        } finally {
            setHasLoaded(true);
        }
    }, [meeting.cityId, meeting.id]);

    const refreshPollingStatus = useCallback(async () => {
        const next = await getPollingHistoryForMeeting(meeting.cityId, meeting.id).catch(() => null);
        if (next) setPollingStatus(next);
    }, [meeting.cityId, meeting.id]);

    // The minutes route is the one source of the discussion order and the
    // per-subject minutes facts, so the page and the DOCX cannot drift apart.
    const fetchMinutes = useCallback(async () => {
        // The minutes route answers a `minutes.export` holder only.
        if (!canExport) return;
        setMinutesFailed(false);
        try {
            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/minutes?format=json`);
            if (!response.ok) { setMinutesFailed(true); return; }
            setMinutes(await response.json() as MinutesJson);
        } catch {
            setMinutesFailed(true);
        }
    }, [meeting.cityId, meeting.id, canExport]);

    useEffect(() => {
        fetchDecisions();
        refreshPollingStatus();
    }, [fetchDecisions, refreshPollingStatus]);

    useEffect(() => { fetchMinutes(); }, [fetchMinutes]);

    // The send state came with the server render, and a router refresh brings
    // it again. In between, a poll that lands may send the minutes, and a send
    // in flight ends without telling the page: both ask the server again.
    const [minutesSend, setMinutesSend] = useState(minutesSendAtLoad);
    useEffect(() => { setMinutesSend(minutesSendAtLoad); }, [minutesSendAtLoad]);
    const refreshMinutesSend = useCallback(async () => {
        if (!minutesSendAtLoad) return;
        const next = await getDocumentState(meeting.cityId, meeting.id, 'minutes').catch(() => null);
        if (next) setMinutesSend(next);
    }, [minutesSendAtLoad, meeting.cityId, meeting.id]);

    useEffect(() => {
        if (minutesSend?.state !== 'pending') return;
        const timer = setInterval(() => { void refreshMinutesSend(); }, 10_000);
        return () => clearInterval(timer);
    }, [minutesSend?.state, refreshMinutesSend]);

    // A poll runs on another service, so nothing tells the page when it lands.
    // While one is in flight the page asks again every ten seconds and, the
    // moment the task is gone, reloads decisions and minutes together — a
    // landed poll is a write to a subject's decision, so it leaves the
    // minutes just as stale as `refreshAfterWrite` treats one.
    useEffect(() => {
        if (!pollingStatus?.pendingTaskId) return;
        const timer = setInterval(async () => {
            const next = await getPollingHistoryForMeeting(meeting.cityId, meeting.id).catch(() => null);
            if (!next) return;
            setPollingStatus(next);
            if (!next.pendingTaskId) await Promise.all([fetchDecisions(), fetchMinutes(), refreshMinutesSend()]);
        }, 10_000);
        return () => clearInterval(timer);
    }, [pollingStatus?.pendingTaskId, meeting.cityId, meeting.id, fetchDecisions, fetchMinutes, refreshMinutesSend]);

    const minutesById = useMemo(
        () => new Map<string, MinutesSubject>((minutes?.subjects ?? []).map(s => [s.subjectId, s])),
        [minutes],
    );
    const timeline = useMemo(() => (minutes ? buildTimeline(minutes) : null), [minutes]);
    const subjectById = useMemo(() => new Map(subjects.map(s => [s.id, s])), [subjects]);

    /** The name every surface of the record shows: the agenda item's own title
     * when the minutes resolved one, the summary's name otherwise. */
    const displayName = useCallback(
        (subject: { id: string; name: string }): string => minutesById.get(subject.id)?.name ?? subject.name,
        [minutesById],
    );

    /**
     * How a sentence on this page names a subject — always with its article.
     *
     * The Greek copy contracts «σε» with it (`σ{subject}` → "στο θέμα 30"), so a
     * label built any other way renders ungrammatical Greek. `LinkPanel` and
     * `SubjectPicker` both document this contract on the props fed from here.
     */
    const labelOf = useCallback(
        (subject: { id: string; name: string; agendaItemIndex: number | null }): string =>
            subject.agendaItemIndex !== null
                ? tPage('subjectLabel.numbered', { n: subject.agendaItemIndex })
                : tPage('subjectLabel.named', { name: displayName(subject) }),
        [tPage, displayName],
    );

    const labelOfId = useCallback((subjectId: string): string | null => {
        const subject = subjectById.get(subjectId);
        return subject ? labelOf(subject) : null;
    }, [subjectById, labelOf]);

    /**
     * What a failed write says to the person who asked for it.
     *
     * The server's causes are a closed set (`decisionWriteCause`), and every
     * one of them has copy here — the panel's error strip and the toasts both
     * read this, so neither can fall back to the English sentence the server
     * threw. A cause the set does not name still gets a sentence.
     */
    const failureSentence = useCallback((error: unknown): string => {
        const cause = decisionWriteCause(error);
        switch (cause.code) {
            case 'adaLinkedElsewhere': {
                const holder = cause.subjectId ? labelOfId(cause.subjectId) : null;
                return holder
                    ? tPage('writeFailure.adaLinkedTo', { subject: holder })
                    : tPage('writeFailure.adaLinkedElsewhere');
            }
            case 'subjectHasDecision': return tPage('writeFailure.subjectHasDecision');
            case 'candidateResolved': return tPage('writeFailure.candidateResolved');
            case 'candidateNotFound': return tPage('writeFailure.candidateNotFound');
            case 'candidateNotDismissed': return tPage('writeFailure.candidateNotDismissed');
            case 'subjectNotFound': return tPage('writeFailure.subjectNotFound');
            case 'notAllowed': return tPage('writeFailure.notAllowed');
            case 'otherCity': return tPage('writeFailure.otherCity');
            case 'unknown': return tPage('writeFailure.unknown');
        }
    }, [tPage, labelOfId]);

    // The poll that answers a lookup ends on another service; when the page's
    // own poll watch sees it gone, read what it found for the typed ΑΔΑ. A read
    // that finds the task still running asks again ten seconds later: the task
    // can end before the watch ever sees it, or the watch can fail to start,
    // and the step must not wait on it forever.
    const lookup = panel?.lookup;
    const panelSubjectId = panel?.subjectId ?? null;
    useEffect(() => {
        if (lookup?.kind !== 'searching' || pollingStatus?.pendingTaskId === lookup.taskId) return;
        const { ada, taskId } = lookup;
        // A later run re-reads the same task, so an outcome this run is still
        // waiting for must not land on a panel that has moved on.
        let cancelled = false;
        let retry: ReturnType<typeof setTimeout> | null = null;
        let candidateMissingSince: number | null = null;
        const read = async () => {
            const outcome = await readAdaLookup(meeting.cityId, meeting.id, taskId, ada)
                .catch((): AdaLookupOutcome => ({ state: 'failed' }));
            if (cancelled) return;
            if (outcome.state === 'running') {
                retry = setTimeout(() => { void read(); }, 10_000);
                return;
            }
            const data = outcome.state === 'found' ? await fetchDecisions() : null;
            if (cancelled) return;
            // The candidate list can be read before the poll's result handler
            // has written the candidate the outcome names: keep searching for
            // as long as the outcome read itself would.
            if (outcome.state === 'found' && outcome.candidateId !== null
                && !data?.candidates?.some(c => c.id === outcome.candidateId)) {
                candidateMissingSince ??= Date.now();
                if (Date.now() - candidateMissingSince < ADA_LOOKUP_SETTLE_MS) {
                    retry = setTimeout(() => { void read(); }, 10_000);
                    return;
                }
            }
            const next: AdaLookupState = (() => {
                switch (outcome.state) {
                    case 'notFound': return { kind: 'notFound', ada };
                    case 'error': return { kind: 'error', ada };
                    case 'notADecision': return { kind: 'notADecision', ada };
                    case 'failed': return { kind: 'failed', ada, cause: null };
                    case 'found': {
                        const holder = outcome.linkedTo;
                        if (holder) {
                            const label = holder.meetingId === meeting.id
                                ? (labelOfId(holder.subjectId) ?? ada)
                                : tPage('panel.otherMeetingSubject', {
                                    subject: holder.agendaItemIndex !== null
                                        ? tPage('subjectLabel.numbered', { n: holder.agendaItemIndex })
                                        : tPage('subjectLabel.named', { name: holder.subjectName }),
                                    meeting: holder.meetingName,
                                });
                            return { kind: 'linkedElsewhere', ada, label };
                        }
                        const candidate = data?.candidates?.find(c => c.id === outcome.candidateId);
                        if (!candidate) return { kind: 'failed', ada, cause: null };
                        const organizationLabel = outcome.organizationLabel;
                        if (organizationLabel) setLookupOrganizations(labels => ({ ...labels, [candidate.ada]: organizationLabel }));
                        return { kind: 'found', ada, candidateId: candidate.id, number: candidateNumberOf(candidate), organizationLabel: outcome.organizationLabel };
                    }
                }
            })();
            setPanel(p => p && p.lookup.kind === 'searching' && p.lookup.taskId === taskId ? { ...p, lookup: next } : p);
            if (next.kind === 'found') openSheet(next.candidateId, panelSubjectId);
        };
        void read();
        return () => {
            cancelled = true;
            if (retry !== null) clearTimeout(retry);
        };
    }, [lookup, pollingStatus?.pendingTaskId, meeting.cityId, meeting.id, fetchDecisions, labelOfId, tPage, openSheet, panelSubjectId]);

    // ─── The view model ──────────────────────────────────────────────────

    const recordSubjects = useMemo(() => subjects.filter(isRecordSubject), [subjects]);
    /** The Πίνακας as the shared builder lays it out — agenda order, the items
     * taken up out of the agenda first (issue 366) — over this page's own
     * decisions and votes, which it refreshes after every write while the
     * page's subjects stay as the server rendered them. */
    const table = useMemo(() => buildDecisionTable(subjects.map((subject): DecisionTableSubject => {
        const decision = decisions[subject.id];
        return {
            id: subject.id,
            name: subject.name,
            agendaItemTitle: subject.agendaItemTitle,
            agendaItemIndex: subject.agendaItemIndex,
            agendaSectionIndex: subject.agendaSectionIndex,
            nonAgendaReason: subject.nonAgendaReason,
            withdrawn: subject.withdrawn,
            noDecision: subject.noDecision,
            withdrawnOrNoDecisionSetByOffice: subject.withdrawnOrNoDecisionSetByOffice,
            outcome: subject.outcome,
            decision: decision
                 ? {
                    decisionNumber: decision.decisionNumber, protocolNumber: decision.protocolNumber, pdfUrl: decision.pdfUrl, ada: decision.ada,
                    summary: decision.summary, extractorVersion: decision.extractorVersion, entered: decision.enteredByOffice, voteResultPhrase: decision.voteResultPhrase,
                }
                : null,
            votes: extractedData[subject.id]?.votes ?? [],
            presence: extractedData[subject.id]?.attendance ?? [],
        };
    })), [subjects, decisions, extractedData]);
    const orderedSubjects = useMemo(() => orderRecordSubjects(subjects), [subjects]);

    // A decision the office entered still waits for its document (issue 1029).
    const hasDecision = useCallback((id: string) => Boolean(decisions[id]?.pdfUrl), [decisions]);
    const routed = useMemo(
        () => meetingPageQueues(candidates, subjects, hasDecision),
        [candidates, subjects, hasDecision],
    );
    const waiting = useMemo(
        () => splitWaitingSubjects(orderedSubjects, hasDecision, routed.proposalBySubject),
        [orderedSubjects, hasDecision, routed],
    );
    /** Which subject holds each candidate's ΑΔΑ. The route only sends candidates
     * nothing has resolved yet, so an entry here is a candidate whose ΑΔΑ a
     * decision already took — the row panel's "move it here" case. */
    const subjectByCandidate = useMemo(() => {
        const map = new Map<string, string>();
        for (const [subjectId, decision] of Object.entries(decisions)) {
            const candidate = candidates.find(c => c.ada === decision.ada);
            if (candidate) map.set(candidate.id, subjectId);
        }
        return map;
    }, [decisions, candidates]);

    // ─── What the derivation says, per subject ───────────────────────────
    //
    // The audit line and the sheet's evidence both ask the same three questions
    // of one subject, so the meeting-wide output is indexed once here rather
    // than scanned per row.

    /** A person's name from the city's people the page already holds, for the issues that concern one. */
    const personName = useCallback((personId: string) => getPerson(personId)?.name, [getPerson]);
    /** A subject as the table numbers it: «3. Title», or the title alone off the agenda. */
    const subjectLabel = useCallback((subjectId: string) => {
        const subject = subjects.find(s => s.id === subjectId);
        if (!subject) return undefined;
        return subject.agendaItemIndex !== null ? `${subject.agendaItemIndex}. ${displayName(subject)}` : displayName(subject);
    }, [subjects, displayName]);
    /** The derivation's issues with the ids their messages would print replaced by names, once for every surface. */
    const issues = useMemo(
        () => (derivation?.issues ?? []).map(issue => nameIssue(issue, { person: personName, subject: subjectLabel })),
        [derivation, personName, subjectLabel],
    );
    const issuesBySubject = useMemo(() => bySubject(issues), [issues]);
    const derivedVotesBySubject = useMemo(() => bySubject(derivation?.votes ?? []), [derivation]);
    const derivedAttendanceBySubject = useMemo(() => bySubject(derivation?.attendance ?? []), [derivation]);

    // --- The office's entry (issue 1029) ---
    useEffect(() => {
        // Only a holder of `records.edit` enters anything; a reader's page asks for no entry.
        if (!canEdit) return;
        let cancelled = false;
        setEntryLoadFailed(false);
        getMeetingEntry(meeting.cityId, meeting.id).then(
            loaded => { if (!cancelled) setEntry(loaded); },
            () => { if (!cancelled) { setEntry(null); setEntryLoadFailed(true); } },
        );
        return () => { cancelled = true; };
    }, [meeting.cityId, meeting.id, canEdit, entryLoadAttempt]);
    /** The mayor of the city on the meeting's date, found as the minutes and the derivation find them. */
    const entryMayor = useMemo(
        () => people.find(person => person.roles.some(role => isRoleActiveAt(role, meeting.dateTime) && isMayorRole(role))) ?? null,
        [people, meeting.dateTime],
    );
    /** The city's people as a pick can name them: a document can list a person as present who has no role on the body. */
    const entryMemberMap = useMemo(() => new Map(people.map((person): [string, EntryMember] => [person.id, {
        id: person.id, name: person.name, partyId: partyRoleOnDate(person.roles, meeting.dateTime)?.partyId ?? null,
        // A roster can give the mayor a role on the council, where the mayor has no vote.
        onBody: person.id === entryMayor?.id
            ? mayorIsMemberOf(person, meeting.administrativeBody, meeting.dateTime)
            : person.roles.some(role => role.administrativeBodyId === meeting.administrativeBodyId && isRoleActiveAt(role, meeting.dateTime)),
    }])), [people, entryMayor, meeting.administrativeBodyId, meeting.administrativeBody, meeting.dateTime]);
    /** Whom the roll call lists: the members of the body, and the mayor where the
     * minutes print a ΔΗΜΑΡΧΟΣ line (`buildRollCall`), which a committee and a youth council do not. */
    const attendees = useMemo<EntryMember[]>(() => [...entryMemberMap.values()]
        .filter(member => member.onBody || (member.id === entryMayor?.id
            && meeting.administrativeBody?.type !== 'committee' && !isYouthCouncil(meeting.administrativeBody)))
        // By surname: the order of the list the office ticks.
        .sort((a, b) => getSurname(a.name).localeCompare(getSurname(b.name), 'el') || a.name.localeCompare(b.name, 'el')), [entryMemberMap, entryMayor, meeting.administrativeBody]);
    const entryParties = useMemo<EntryParty[]>(
        () => parties.map(party => ({ id: party.id, name: party.name, colorHex: party.colorHex })),
        [parties],
    );
    const presentBySubject = useMemo(() => new Map([...derivedAttendanceBySubject].map(([subjectId, rows]) =>
        [subjectId, new Set(rows.filter(row => row.status === 'PRESENT').map(row => row.personId))] as const)), [derivedAttendanceBySubject]);
    /** The saved picks of an item, without a person or a party that the city no longer has. */
    const savedPicksOf = (subjectId: string) => (entry?.picks[subjectId] ?? []).filter(pick => (
        pick.kind === 'person' ? entryMemberMap.has(pick.personId) : entryParties.some(party => party.id === pick.partyId)));
    /** Reports a write of the entry: a refusal as a toast, a success as a reload. */
    const reportEntry = async (result: MeetingEntryResult<unknown> | null, options?: { subjects?: boolean }): Promise<boolean> => {
        if (!result?.ok) {
            toast({ title: tPage('entry.saveFailed'), description: result ? tPage(`entry.errors.${result.code}`) : undefined, variant: 'destructive' });
            // A summarize started after the page loaded: the loaded entry still offers what the server refuses.
            if (result?.code === 'summarizeRan') setEntryLoadAttempt(n => n + 1);
            return false;
        }
        await handleEntryChanged(result, options);
        return true;
    };
    const handleEntryChanged = async (result: MeetingEntryResult<unknown>, options?: { subjects?: boolean }) => {
        if (result.ok) setEntry(result.entry);
        // A new or removed item changes the page's subjects, which the server renders.
        if (options?.subjects) router.refresh();
        await Promise.all([fetchDecisions(), fetchMinutes(), refreshMinutesSend()]);
    };
    const missingNumbers = orderedSubjects.filter(subject => !subject.withdrawn && !subject.noDecision && !decisions[subject.id]?.decisionNumber).length;
    /** The items with nothing yet: no entry and no document. */
    const emptySubjects = orderedSubjects.filter(subject => !subject.withdrawn && !subject.noDecision && !decisions[subject.id]);
    const officeItems = orderedSubjects.filter(subject => subject.nonAgendaReason === 'outOfAgenda' && subject.addedByOffice);
    // The office enters the attendance of a meeting that has none, and changes its
    // own. An attendance that only the documents gave is theirs.
    const attendanceEntered = (entry?.rollCall.length ?? 0) > 0;
    const attendanceFromDocument = !attendanceEntered && Boolean(timeline?.rollCall);
    const outOfAgendaDone = Boolean(entry && (entry.noOutOfAgendaItems || officeItems.length > 0 || entry.summarized));
    const entryStarted = Boolean(entry) && (attendanceEntered || Boolean(entry?.noOutOfAgendaItems) || officeItems.length > 0
        || orderedSubjects.some(subject => holdsEntry(subject, decisions[subject.id])));
    const entryComplete = (attendanceEntered || attendanceFromDocument) && outOfAgendaDone && emptySubjects.length === 0;
    // The law gives five calendar days for the Πίνακας (Ν. 5314/2026, άρθρο 133 §2).
    // Inside them the page asks for the entry; after them it asks only an office
    // that started one to finish it.
    const beforeDeadline = deadlineWindow === 'open';
    const guideAsks = (beforeDeadline && emptySubjects.length > 0) || (entryStarted && !entryComplete);
    // An open attendance form keeps its place: in another one it is a new form, without what is typed.
    const showGuide = entry !== null && hasLoaded && recordSubjects.length > 0 && (attendanceIn === null ? guideAsks : attendanceIn === 'guide');
    const toggleAttendance = () => setAttendanceIn(open => (open !== null ? null : showGuide ? 'guide' : 'card'));
    const guideOpenSteps = showGuide
        ? Number(!(attendanceEntered || attendanceFromDocument)) + Number(!outOfAgendaDone) + Number(emptySubjects.length > 0)
        : 0;
    /** The arrivals and departures of the office at an item: the saved ones, and those that the open form has. */
    const changesAt = (subjectId: string) => {
        const here = [...(entry?.changes ?? []), ...(typedChanges ?? [])].filter(change => change.subjectId === subjectId);
        return [...new Map(here.map(change => [`${change.personId} ${change.kind}`, change])).values()]
            .map(change => ({ name: personName(change.personId) ?? change.personId, kind: change.kind }));
    };
    const attendanceItems = orderedSubjects.map(subject => {
        // The number and the start of the title: a select item has one short line.
        const title = displayName(subject);
        const short = title.length > 48 ? `${title.slice(0, 47)}…` : title;
        return { id: subject.id, withdrawn: subject.withdrawn, label: [getAgendaLabel(tSubject, subject), short].filter(Boolean).join(' · ') };
    });
    const outOfAgendaAnswer: OutOfAgendaAnswer = {
        done: outOfAgendaDone,
        none: Boolean(entry?.noOutOfAgendaItems),
        own: officeItems.map(subject => {
            const next = entry && itemAfter(entry.discussionOrder, subject.id);
            return {
                id: subject.id, title: displayName(subject),
                movesTo: next ? attendanceItems.find(item => item.id === next)?.label ?? '' : null,
                changes: changesAt(subject.id),
            };
        }),
        detail: entry?.summarized ? tPage('entry.outOfAgendaAfterSummary')
            : officeItems.length > 0 ? tPage('entry.guideOutOfAgendaCount', { n: officeItems.length })
                : entry?.noOutOfAgendaItems ? tPage('entry.guideOutOfAgendaNone')
                    : tPage('entry.guideOutOfAgendaDetail'),
        onNone: async () => { await reportEntry(await callEntryAction(() => setNoOutOfAgendaItems(meeting.cityId, meeting.id, true))); },
        onUndoNone: async () => { await reportEntry(await callEntryAction(() => setNoOutOfAgendaItems(meeting.cityId, meeting.id, false))); },
        onRemove: async subjectId => { await reportEntry(await callEntryAction(() => removeOutOfAgendaItem(meeting.cityId, meeting.id, subjectId)), { subjects: true }); },
        onAdd: async title => reportEntry(await callEntryAction(() => addOutOfAgendaItem(meeting.cityId, meeting.id, title)), { subjects: true }),
    };
    const attendancePanel = entry && (
        <AttendancePanel
            cityId={meeting.cityId}
            meetingId={meeting.id}
            members={attendees}
            rollCall={entry.rollCall}
            changes={entry.changes}
            items={attendanceItems}
            discussionOrder={entry.discussionOrder}
            discussionOrderKnown={entry.discussionOrderKnown}
            onChangesTyped={setTypedChanges}
            onSaved={async result => { if (await reportEntry(result)) setAttendanceIn(null); }}
            onClose={() => setAttendanceIn(null)}
        />
    );
    /** How many of the meeting's documents stated each change (`changeKey`): the
     * audit line looks the counts up here instead of `src/lib/minutes` carrying them too. */
    const eventDocumentCounts = useMemo(() => documentCountsByChange(derivation?.events ?? []), [derivation]);

    // A poll reads the documents of a body only by its recorded rules.
    const readsDecisions = conventionsPanel?.rules != null;
    // Zero until the poll history loads, or every past link would ask to be read.
    const toRead = readsDecisions && pollingStatus
        ? linksToRead(Object.values(decisions), id => (extractedData[id]?.votes.length ?? 0) > 0, pollingStatus.lastPollAt)
        : 0;
    const rows: TableRow[] = table.rows.map(row => {
        const subject = row.subject;
        const decision = decisions[subject.id];
        // A decision the office entered still waits for its document, so a
        // document proposed for it is still a question.
        const proposal = decision?.pdfUrl ? undefined : routed.proposalBySubject.get(subject.id);
        const source = subjectById.get(subject.id);
        return {
            subject,
            decision: decision
                ? {
                    number: row.decision?.number ?? (decision.pdfUrl ? tPage('table.linked') : ''),
                    manualBy: decision.createdBy?.name || decision.createdBy?.email || null,
                    document: Boolean(decision.pdfUrl),
                    enteredBy: decision.enteredBy?.name || decision.enteredBy?.email || null,
                }
                : null,
            entered: entry !== null && source !== undefined && holdsEntry(source, decision),
            result: row.result,
            // A linked decision with no result explains itself: its document
            // records no vote, or nobody read it. A row with nothing linked yet
            // has nothing to explain.
            resultHint: row.result === 'noVote' ? tPage('table.noVoteHint')
                : row.result !== 'unread' ? null
                : !isSuperAdmin ? tTable('unreadHint')
                : readsDecisions ? null : tPage('table.unreadNoRulesHint'),
            unread: row.result === 'unread' && isSuperAdmin ? { note: readsDecisions ? tPage('table.unreadNote') : null } : null,
            voteCounts: row.voteCounts ? voteCountsPhrase(tPage, row.voteCounts) : null,
            proposal: proposal
                ? {
                    candidateId: proposal.id,
                    number: candidateNumberOf(proposal),
                    title: proposal.title,
                    likely: isLikelyMatch(proposal),
                }
                : null,
            rejected: rejected[subject.id]
                ? { candidateId: rejected[subject.id].candidateId, number: rejected[subject.id].number }
                : null,
            // Only under the mode: the row is the clerk's table for everyone
            // else, and a line about how a fact was reached is not theirs.
            audit: auditMode
                ? auditSignalFor({
                    issues: issuesBySubject.get(subject.id) ?? [],
                    votes: derivedVotesBySubject.get(subject.id) ?? [],
                    personName,
                })
                : null,
        };
    });

    const query = normalizeText(subjectQuery.trim());
    const matchesQuery = (row: TableRow): boolean => {
        if (!query) return true;
        const subject = subjectById.get(row.subject.id);
        const haystack = [row.subject.name, subject?.agendaItemTitle ?? null];
        const decision = decisions[row.subject.id];
        if (decision) haystack.push(decision.title, decision.ada, decision.decisionNumber, decision.protocolNumber);
        return haystack.some(value => value !== null && value !== undefined && normalizeText(value).includes(query));
    };
    const visibleRows = query ? rows.filter(matchesQuery) : rows;
    const missingCount = visibleRows.filter(row => row.result === 'none').length;
    const auditCount = visibleRows.filter(row => row.audit?.needsCheck).length;

    // The table hides a chip at zero, so a filter still set to the one that just
    // emptied would strand the clerk on an empty table with no control to get
    // back — at the moment the last row is filled in, which is the success path
    // of the whole page. Whether a filter still holds is a function of the
    // counts, not an event, so it is answered here; `filter` stays the choice
    // that was made, and applies again as soon as its rows come back.
    const chipCount: Record<DecisionsFilter, number> = { all: visibleRows.length, missing: missingCount, audit: auditCount };
    const effectiveFilter: DecisionsFilter = chipCount[filter] === 0 ? 'all' : filter;

    // A poll or another admin can fill a row after its proposal was rejected.
    // The rejection is settled then, and a kept entry would show its "Αναίρεση"
    // again the moment the decision is removed later.
    useEffect(() => {
        setRejected(current => {
            const next = Object.fromEntries(Object.entries(current).filter(([subjectId]) => !decisions[subjectId]));
            return Object.keys(next).length === Object.keys(current).length ? current : next;
        });
    }, [decisions]);
    const beforeAgenda = table.beforeAgenda.filter(subject => !query || normalizeText(subject.name).includes(query));

    const decidableSubjects = recordSubjects.filter(s => !s.withdrawn);
    /** Whether anything on this meeting was extracted — an excerpt counts, so a
     * reset stays offered for a decision whose document yielded no vote. */
    const hasExtractions = decidableSubjects.some(s => decisions[s.id]?.excerpt || extractedData[s.id]);

    const conflicts = routed.conflicts.map(({ holderId, candidate }) => {
        const claimantId = candidate.subjectId && candidate.subjectId !== holderId ? candidate.subjectId : null;
        const claimantLabel = claimantId ? labelOfId(claimantId) : null;
        // A subject with no agenda number gets a full-name label too long for
        // a button (`labelOf` above) — the card's buttons fall back to a
        // plain outcome word instead, so they need to know this up front
        // rather than parse it back out of the label.
        const claimantSubject = claimantId ? subjectById.get(claimantId) : undefined;
        return {
            candidateId: candidate.id,
            number: candidateNumberOf(candidate),
            title: candidate.title,
            holder: {
                id: holderId,
                // A holder outside this meeting has no row to name, so the
                // decision's own record of the subject's name stands in.
                label: labelOfId(holderId)
                    ?? tPage('subjectLabel.named', { name: candidate.conflict?.subjectName ?? '' }),
                // A holder outside this meeting has no agenda number either.
                hasAgendaNumber: subjectById.get(holderId)?.agendaItemIndex != null,
            },
            claimant: claimantId && claimantLabel
                ? { id: claimantId, label: claimantLabel, hasAgendaNumber: claimantSubject?.agendaItemIndex != null }
                : null,
        };
    });
    // The unmatched list below the conflicts never offers a decision a conflict already shows.
    const unplacedCandidates = routed.unplaced;
    const unplaced = unplacedCandidates.map(candidate => ({
        candidateId: candidate.id,
        number: candidateNumberOf(candidate),
        title: candidate.title,
        publishedOn: candidate.publishDate ? formatCalendarDate(candidate.publishDate, locale) : '',
    }));
    // An item the office entered waits for nothing from the office: its document
    // links on its own. Under the guide, the empty items are the guide's third
    // question, so the card does not ask about them twice.
    const cardWaiting = {
        proposed: waiting.proposed,
        plain: showGuide ? [] : waiting.plain.filter(subject => !decisions[subject.id]),
    };
    const total = attentionCount(routed, cardWaiting) + guideOpenSteps;
    const estimate = estimateWork(routed, cardWaiting);

    const pollState: DiavgeiaFooterState = pollCadence({
        noDecisions,
        canPoll: Boolean(city.diavgeiaUid) && pollScope.every(entry => entry.scope !== null),
        pollInFlight: Boolean(pollingStatus?.pendingTaskId),
    });
    // The page asks only a person who can start the poll now; for anyone else the reading is still on its way.
    const askedToRead = canEdit && pollState.kind === 'ready' ? toRead : 0;

    // ─── Writes ──────────────────────────────────────────────────────────

    const postAction = async (body: DecisionsAction): Promise<void> => {
        const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw await writeFailure(response);
    };

    const putDecision = async (body: {
        subjectId: string;
        pdfUrl: string;
        ada?: string;
        decisionNumber?: string | null;
        title?: string | null;
        protocolNumber?: string | null;
    }): Promise<void> => {
        const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                subjectId: body.subjectId,
                pdfUrl: body.pdfUrl,
                ...(body.ada ? { ada: body.ada } : {}),
                ...(body.decisionNumber ? { decisionNumber: body.decisionNumber } : {}),
                ...(body.title ? { title: body.title } : {}),
                ...(body.protocolNumber ? { protocolNumber: body.protocolNumber } : {}),
            } satisfies z.input<typeof decisionUpsertSchema>),
        });
        if (!response.ok) throw await writeFailure(response);
    };

    const deleteDecision = async (subjectId: string): Promise<void> => {
        const response = await fetch(
            `/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions?subjectId=${encodeURIComponent(subjectId)}`,
            { method: 'DELETE' },
        );
        if (!response.ok) throw await writeFailure(response);
    };

    const addReceipt = (
        text: string,
        undo?: (receiptId: string) => void,
        open?: Receipt['open'],
    ): string => {
        const id = `receipt-${++receiptSeq.current}`;
        setReceipts(list => [
            ...list,
            { id, text, ...(open ? { open } : {}), ...(undo ? { undo: () => undo(id) } : {}) },
        ].slice(-MAX_RECEIPTS));
        return id;
    };
    const dropReceipt = (receiptId: string) => setReceipts(list => list.filter(r => r.id !== receiptId));

    /**
     * Reload what a write just invalidated.
     *
     * The minutes carry each subject's decision number and excerpt, so a write
     * that changed a subject's decision, or what we read from it, leaves them
     * stale too — the preview would then show an item the DOCX export, which
     * fetches fresh, contains. Answers the fresh decisions, or null when they
     * did not load.
     */
    const refreshAfterWrite = async (changesDecision: boolean): Promise<DecisionsPayload | null> => {
        if (!changesDecision) return fetchDecisions();
        // The minutes wait for each decision and for its reading, so their send line moves too
        const [data] = await Promise.all([fetchDecisions(), fetchMinutes(), refreshMinutesSend()]);
        return data;
    };

    /**
     * Run one write and leave the page truthful whatever it does.
     *
     * A failure inside the row panel stays in the row panel — the design's rule
     * that an outcome with a place of its own never becomes a toast — and the
     * panel's note says the row is unchanged, so only a write that changed
     * nothing may report itself there.
     */
    const runWrite = async (
        busy: { subjectId?: string; candidateId?: string; inPanel?: boolean; changesDecision?: boolean },
        write: () => Promise<void>,
    ): Promise<boolean> => {
        if (busy.subjectId) setBusySubjectId(busy.subjectId);
        if (busy.candidateId) setBusyCandidateId(busy.candidateId);
        if (busy.inPanel) setPanel(p => p && { ...p, error: null });
        try {
            await write();
            await refreshAfterWrite(busy.changesDecision ?? false);
            return true;
        } catch (error) {
            if (busy.inPanel) setPanel(p => p && { ...p, confirm: null, error: failureSentence(error) });
            // The cause belongs under a title that names what failed: on its
            // own, "the ΑΔΑ is already on θέμα 30" reads as a statement of
            // fact rather than as the reason the change did not happen.
            else toast({ title: tPage('writeError'), description: failureSentence(error), variant: 'destructive' });
            return false;
        } finally {
            setBusySubjectId(null);
            setBusyCandidateId(null);
        }
    };

    /**
     * Put back the link the first half of a replace or a move already removed.
     *
     * Those two are sent as a delete and then a link, with no transaction
     * between them (a transactional replace is a recorded follow-up). When the
     * second call fails, a candidate-backed decision can be re-linked from the
     * candidate the delete returned to the unresolved pool — found by its ΑΔΑ,
     * which is the only name the pool and the deleted decision share. A
     * decision no candidate backs cannot come back, and the confirmation said
     * so before the person pressed the button.
     *
     * The reload comes first, before any answer this can give: the delete has
     * already landed by the time this runs, so a path that returns without it
     * would leave the table showing a decision that no longer exists while the
     * toast says the subject has none.
     */
    const relinkAfterFailure = async (subjectId: string, removed: DecisionWithSource): Promise<boolean> => {
        const data = await refreshAfterWrite(true);
        if (!removed.candidateBacked || !removed.ada) return false;
        const candidate = data?.candidates?.find(c => c.ada === removed.ada);
        if (!candidate) return false;
        try {
            await postAction({ action: 'assignCandidate', candidateId: candidate.id, subjectId });
        } catch {
            return false;
        }
        await refreshAfterWrite(true);
        return true;
    };

    /** Delete one link, then make the other: the shared body of replace, move
     * and a manual save over a linked decision. A failure closes the manual
     * sheet too, so the panel's error strip under it can be seen. */
    const replaceLink = async (args: {
        loserSubjectId: string;
        loserDecision: DecisionWithSource;
        winnerSubjectId: string;
        link: () => Promise<void>;
        onDone: () => void;
    }): Promise<void> => {
        setBusySubjectId(args.winnerSubjectId);
        setPanel(p => p && { ...p, error: null });
        try {
            await deleteDecision(args.loserSubjectId);
        } catch (error) {
            setBusySubjectId(null);
            setPanel(p => p && { ...p, confirm: null, manual: null, error: failureSentence(error) });
            return;
        }
        try {
            await args.link();
            await refreshAfterWrite(true);
            args.onDone();
        } catch (error) {
            const restored = await relinkAfterFailure(args.loserSubjectId, args.loserDecision);
            if (restored) {
                setPanel(p => p && { ...p, confirm: null, manual: null, error: failureSentence(error) });
            } else {
                // The panel's note promises the row is unchanged, which is no
                // longer true: say what is actually on the screen instead.
                setPanel(null);
                toast({
                    title: tPage('panel.replaceHalfDone', {
                        number: decisionNumberOf(args.loserDecision, tPage('table.linked')),
                    }),
                    variant: 'destructive',
                });
            }
        } finally {
            setBusySubjectId(null);
        }
    };

    const handleLink = async (subjectId: string, candidateId: string, inPanel: boolean) => {
        const candidate = candidates.find(c => c.id === candidateId);
        const subject = subjectById.get(subjectId);
        if (!candidate || !subject) return;
        if (inPanel) panelRetry.current = () => { void handleLink(subjectId, candidateId, true); };
        const ok = await runWrite({ subjectId, candidateId, inPanel, changesDecision: true }, () =>
            postAction({ action: 'assignCandidate', candidateId, subjectId }));
        if (!ok) return;
        setPanel(null);
        setPickerCandidateId(null);
        addReceipt(
            tPage('receipts.linked', { number: candidateNumberOf(candidate), subject: labelOf(subject) }),
            receiptId => { void handleUndoLink(subjectId, receiptId); },
        );
    };

    const handleUndoLink = async (subjectId: string, receiptId: string) => {
        const ok = await runWrite({ subjectId, changesDecision: true }, () => deleteDecision(subjectId));
        if (ok) dropReceipt(receiptId);
    };

    // A failed search is the step's own state, retried from the step's own
    // button: the panel's error strip and its retry belong to writes.
    const handleAdaSearch = async (subjectId: string, ada: string) => {
        setPanel(p => p && { ...p, error: null });
        try {
            const start = await requestPollDecisions(meeting.cityId, meeting.id, { lookupAdas: [ada] });
            setPanel(p => p && p.subjectId === subjectId ? {
                ...p,
                lookup: start.status === 'started' ? { kind: 'searching', ada, taskId: start.taskId } : { kind: 'blocked' },
            } : p);
            await refreshPollingStatus();
        } catch (error) {
            setPanel(p => p && p.subjectId === subjectId ? { ...p, lookup: { kind: 'failed', ada, cause: failureSentence(error) } } : p);
        }
    };

    const handleManualSave = async (subjectId: string, entry: ManualDecisionEntry) => {
        const subject = subjectById.get(subjectId);
        if (!subject) return;
        panelRetry.current = () => { void handleManualSave(subjectId, entry); };
        const afterSave = async () => {
            setPanel(null);
            addReceipt(tPage('receipts.savedManual', { number: entry.decisionNumber, subject: labelOf(subject) }));
            // The poll reads the uploaded PDF like any linked decision. A poll already
            // running reads it too if it started after the save; otherwise the next one does.
            if (noDecisions) return;
            try {
                const start = await requestPollDecisions(meeting.cityId, meeting.id);
                if (start.status === 'started') await refreshPollingStatus();
            } catch (error) {
                toast({ title: tPage('pollError'), description: failureSentence(error), variant: 'destructive' });
            }
        };
        // A PUT over a candidate-backed decision would overwrite it in place and
        // leave its candidate linked to a row that is now manual: unlink it
        // first, as a replace does. A decision no candidate backs has nothing to
        // release, and the PUT alone replaces it, so a failure leaves it there.
        const current = decisions[subjectId];
        if (current?.candidateBacked) {
            await replaceLink({
                loserSubjectId: subjectId,
                loserDecision: current,
                winnerSubjectId: subjectId,
                link: () => putDecision({ subjectId, ...entry }),
                onDone: () => { void afterSave(); },
            });
            return;
        }
        const ok = await runWrite({ subjectId, inPanel: true, changesDecision: true }, () => putDecision({ subjectId, ...entry }));
        // The failure and its retry are in the panel, under the sheet.
        if (!ok) {
            setPanel(p => p && { ...p, manual: null });
            return;
        }
        await afterSave();
    };

    const handleUnlink = async (subjectId: string) => {
        panelRetry.current = () => { void handleUnlink(subjectId); };
        const ok = await runWrite({ subjectId, inPanel: true, changesDecision: true }, () => deleteDecision(subjectId));
        if (ok) setPanel(null);
    };

    const handleAccept = (subjectId: string, candidateId: string) => {
        void handleLink(subjectId, candidateId, false);
    };

    const handleReject = async (subjectId: string, candidateId: string) => {
        const candidate = candidates.find(c => c.id === candidateId);
        if (!candidate) return;
        const number = candidateNumberOf(candidate);
        const ok = await runWrite({ subjectId, candidateId }, () =>
            postAction({ action: 'dismissCandidate', candidateId }));
        if (!ok) return;
        // The id has to travel with the call, the way `handleUndoLink` and
        // `handleUndoDismiss` take theirs: a closure over the `rejected` map
        // captures the render before this rejection was written to it, so the
        // receipt would never find itself and would keep offering its undo.
        const receiptId = addReceipt(
            tPage('receipts.rejected', { number }),
            id => { void handleUndoReject(subjectId, candidateId, id); },
        );
        setRejected(current => ({ ...current, [subjectId]: { candidateId, number, receiptId } }));
    };

    const handleUndoReject = async (subjectId: string, candidateId: string, receiptId: string | null) => {
        const ok = await runWrite({ subjectId, candidateId }, () =>
            postAction({ action: 'undismissCandidate', candidateId }));
        if (!ok) return;
        if (receiptId) dropReceipt(receiptId);
        setRejected(current => {
            const next = { ...current };
            delete next[subjectId];
            return next;
        });
    };

    const handleDismiss = async (candidateId: string) => {
        const candidate = candidates.find(c => c.id === candidateId);
        if (!candidate) return;
        const number = candidateNumberOf(candidate);
        const ok = await runWrite({ candidateId }, () => postAction({ action: 'dismissCandidate', candidateId }));
        if (!ok) return;
        setPickerCandidateId(null);
        setSetAside(current => ({ ...current, [candidateId]: candidate }));
        addReceipt(
            tPage('receipts.dismissed', { number }),
            receiptId => { void handleUndoDismiss(candidateId, receiptId); },
            { label: number, onOpen: () => openSheet(candidateId, null) },
        );
    };

    const handleUndoDismiss = async (candidateId: string, receiptId: string) => {
        const ok = await runWrite({ candidateId }, () => postAction({ action: 'undismissCandidate', candidateId }));
        if (!ok) return;
        dropReceipt(receiptId);
        setSetAside(current => {
            const next = { ...current };
            delete next[candidateId];
            return next;
        });
    };

    /**
     * Both answers to a conflict go through the one server action that settles
     * it inside a transaction — the page never has to take a decision off one
     * subject and hope the other call lands.
     */
    const resolveConflict = async (candidateId: string, resolution: 'reassign' | 'dismiss') => {
        const conflict = conflicts.find(c => c.candidateId === candidateId);
        if (!conflict) return;
        setBusyCandidateId(candidateId);
        try {
            const outcome = await resolveCandidateConflict(candidateId, resolution);
            await refreshAfterWrite(outcome === 'reassigned');
            // 'noop' means someone else settled it first; the refreshed page
            // already shows what actually happened, so it gets no receipt.
            if (outcome === 'reassigned' && conflict.claimant) {
                addReceipt(tPage('receipts.moved', { number: conflict.number, subject: conflict.claimant.label }));
            } else if (outcome === 'dismissed') {
                addReceipt(tPage('receipts.kept', { number: conflict.number, subject: conflict.holder.label }));
            }
        } catch (error) {
            toast({ title: tPage('writeError'), description: failureSentence(error), variant: 'destructive' });
        } finally {
            setBusyCandidateId(null);
        }
    };

    const handleJumpToTable = () => {
        // A search that matches only linked rows would land the jump on an
        // empty table, having promised the missing ones.
        setSubjectQuery('');
        setFilter('missing');
        setJumpToTableRequest(request => request + 1);
    };

    const toggleAuditSubject = useCallback((subjectId: string) => {
        setOpenAuditSubjectId(open => (open === subjectId ? null : subjectId));
    }, []);

    /**
     * From the issues card to a subject: its issues open under its row, and the
     * row comes into view. The card shows whether or not audit mode is on, and
     * the row exists only under it, so the jump turns the mode on. A search or
     * the missing filter could hide the row, so both give way.
     */
    const selectIssueSubject = (subjectId: string) => {
        if (!auditModePreference) setAuditMode(true);
        setSubjectQuery('');
        if (filter === 'missing') setFilter('all');
        setOpenAuditSubjectId(subjectId);
        setAuditJumpRequest(request => request + 1);
    };

    useEffect(() => {
        if (auditJumpRequest === 0 || !openAuditSubjectId) return;
        const row = Array.from(tableRef.current?.querySelectorAll<HTMLElement>('[data-subject-id]') ?? [])
            .find(element => element.dataset.subjectId === openAuditSubjectId);
        if (row) scrollElementToContainerTop(row, JUMP_TO_TABLE_MARGIN_PX);
    }, [auditJumpRequest, openAuditSubjectId]);

    // Runs after the filter/query change above has committed and the table
    // has re-rendered at its new height, so the measurement below reflects
    // the layout the user actually sees rather than the one before the click.
    useEffect(() => {
        if (jumpToTableRequest === 0) return;
        if (tableRef.current) scrollElementToContainerTop(tableRef.current, JUMP_TO_TABLE_MARGIN_PX);
    }, [jumpToTableRequest]);

    const handlePoll = async (forceExtract: boolean) => {
        setIsPolling(true);
        try {
            const start = await requestPollDecisions(meeting.cityId, meeting.id, forceExtract ? { forceExtract: true } : undefined);
            if (start.status === 'alreadyRunning') toast({ title: tPage('poll.alreadyRunning') });
            await refreshPollingStatus();
        } catch (error) {
            toast({ title: tPage('pollError'), description: failureSentence(error), variant: 'destructive' });
        } finally {
            setIsPolling(false);
        }
    };

    const handleResetExtraction = async (subjectId: string) => {
        setResettingSubjectId(subjectId);
        try {
            await postAction({ action: 'resetExtraction', subjectId });
            toast({ title: tPage('extractionReset') });
            await refreshAfterWrite(true);
        } catch (error) {
            toast({ title: tPage('resetError'), description: failureSentence(error), variant: 'destructive' });
        } finally {
            setResettingSubjectId(null);
        }
    };

    const handleClearExtractedData = async () => {
        if (!confirm(tPage('resetExtractionsConfirm'))) return;
        setIsClearing(true);
        try {
            await postAction({ action: 'clearExtractedData' });
            toast({ title: tPage('resetExtractions') });
            await refreshAfterWrite(true);
        } catch (error) {
            toast({ title: tPage('resetError'), description: failureSentence(error), variant: 'destructive' });
        } finally {
            setIsClearing(false);
        }
    };

    /** Re-run the derivation over the facts already stored, then show what it produced. */
    const handleRederive = async () => {
        setIsRederiving(true);
        try {
            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'rederive' }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await refreshAfterWrite(true);
        } catch (error) {
            toast({ title: tPage('rederive'), description: `${error}`, variant: 'destructive' });
        } finally {
            setIsRederiving(false);
        }
    };

    const handleExportDocx = async () => {
        try {
            await downloadFromUrl(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/minutes`, generateMinutesFileName(city.id, meeting.id));
            toast({ title: t('minutes.exportSuccess') });
        } catch {
            toast({ title: t('minutes.exportError'), variant: 'destructive' });
        }
    };

    const handleExportDecisionsTable = async () => {
        try {
            await downloadFromUrl(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/decisions/table`, `decisions-table-${city.id}-${meeting.id}.docx`);
            toast({ title: tTable('exportSuccess') });
        } catch {
            toast({ title: tTable('exportError'), variant: 'destructive' });
        }
    };

    // ─── The panel, the picker and the sheet ─────────────────────────────

    const openPanel = (subjectId: string, mode: 'link' | 'change' | 'entry') => {
        setPickerCandidateId(null);
        panelRetry.current = null;
        setPanel({ subjectId, mode, query: '', confirm: null, error: null, lookup: { kind: 'idle' }, manual: null, lastManual: null });
    };

    /** A pick in the row panel adds when the row is empty and replaces when it
     * is not. The panel asks for nothing on its own — it does not know that a
     * row has something to lose, which is what makes a replace a question. */
    const handlePanelPick = (subjectId: string, candidateId: string) => {
        const current = decisions[subjectId];
        // An entered decision with no document takes the document: nothing is replaced.
        if (!current?.pdfUrl) {
            void handleLink(subjectId, candidateId, true);
            return;
        }
        setPanel(p => p && {
            ...p,
            confirm: {
                kind: 'replace',
                candidateId,
                current: {
                    number: decisionNumberOf(current, tPage('table.linked')),
                    reversible: current.candidateBacked ?? false,
                },
            },
        });
    };

    const handlePanelConfirm = (subjectId: string, confirm: PanelConfirm) => {
        panelRetry.current = () => handlePanelConfirm(subjectId, confirm);
        if (confirm.kind === 'unlink') {
            void handleUnlink(subjectId);
            return;
        }
        const subject = subjectById.get(subjectId);
        const candidate = candidates.find(c => c.id === confirm.candidateId);
        if (!subject || !candidate) return;
        const loserSubjectId = confirm.kind === 'replace' ? subjectId : subjectByCandidate.get(confirm.candidateId);
        const loserDecision = loserSubjectId ? decisions[loserSubjectId] : undefined;
        // Nothing left to take away — a poll or another admin already emptied
        // the row this was going to displace. What the person asked for is now
        // a plain link, so send that rather than stall on a confirmation the
        // page can no longer act on.
        if (!loserSubjectId || !loserDecision) {
            void handleLink(subjectId, confirm.candidateId, true);
            return;
        }
        void replaceLink({
            loserSubjectId,
            loserDecision,
            winnerSubjectId: subjectId,
            link: () => postAction({ action: 'assignCandidate', candidateId: confirm.candidateId, subjectId }),
            onDone: () => {
                setPanel(null);
                const number = candidateNumberOf(candidate);
                const label = labelOf(subject);
                addReceipt(confirm.kind === 'replace'
                    ? tPage('receipts.linked', { number, subject: label })
                    : tPage('receipts.moved', { number, subject: label }));
            },
        });
    };

    /** The other rows a panel's list can name: every subject of the record,
     * labelled the way the copy expects. */
    const panelSubjects: PanelSubject[] = orderedSubjects.map(subject => ({ id: subject.id, label: labelOf(subject) }));

    const renderPanel = (subjectId: string): ReactNode => {
        if (!canEdit || !panel || panel.subjectId !== subjectId) return null;
        const subject = subjectById.get(subjectId);
        if (!subject) return null;
        const decision = decisions[subjectId];
        const current = panel.mode !== 'link' && decision?.pdfUrl ? decision : undefined;
        const enterable = entry !== null && canEnterItem(subject, decision);
        const present = presentBySubject.get(subjectId) ?? null;
        const nextEmpty = emptySubjects.find(s => s.id !== subjectId);
        const offerableCount = rowCandidates({ subjectId, candidates, subjectByCandidate, subjects: panelSubjects, query: '' }).length;
        // `blocked` is only a poll someone else started: it clears itself the
        // moment that poll ends, since nothing here stored it.
        const lookupState: AdaLookupState = panel.lookup.kind === 'idle' || panel.lookup.kind === 'blocked'
            ? (pollingStatus?.pendingTaskId ? { kind: 'blocked' } : { kind: 'idle' })
            : panel.lookup;
        return (
            <LinkPanel
                key={`${subjectId}-${panel.mode}`}
                startWithEntry={panel.mode === 'entry' || (beforeDeadline && panel.mode === 'link' && offerableCount === 0)}
                renderEntryStep={!enterable ? null : ({ number, toList, toAda, toManual, onClose }) => (
                    <ItemEntryForm
                        cityId={meeting.cityId}
                        meetingId={meeting.id}
                        subject={{ id: subjectId, label: labelOf(subject), title: displayName(subject) }}
                        saved={savedItemEntry(subject, decision, savedPicksOf(subjectId))}
                        initialNumber={number}
                        present={present}
                        members={entryMemberMap}
                        parties={entryParties}
                        hasEntry={holdsEntry(subject, decision)}
                        hasNext={Boolean(nextEmpty)}
                        linkedNumber={decision?.pdfUrl ? decisionNumberOf(decision, tPage('table.linked')) : null}
                        changes={changesAt(subjectId)}
                        orderByNumbers={entry.orderByNumbers}
                        groupByParty={meeting.administrativeBody?.type === 'council'}
                        onSaved={async (result, next) => {
                            if (!(await reportEntry(result))) return;
                            if (next && nextEmpty) openPanel(nextEmpty.id, 'entry'); else setPanel(null);
                        }}
                        onClose={onClose}
                        toList={toList}
                        toAda={toAda}
                        toManual={toManual}
                    />
                )}
                renderTitleForm={entry === null || enterable ? null : ({ onBack }) => (
                    <ItemTitleForm
                        cityId={meeting.cityId}
                        meetingId={meeting.id}
                        subject={{ id: subjectId, title: agendaItemTitleOrName(subject) }}
                        onSaved={async result => { if (await reportEntry(result, { subjects: true })) setPanel(null); }}
                        onCancel={onBack}
                    />
                )}
                subjectLabel={labelOf(subject)}
                hasAgendaNumber={subject.agendaItemIndex !== null}
                current={current
                    ? {
                        id: current.id,
                        number: decisionNumberOf(current, tPage('table.linked')),
                        title: current.title,
                        reversible: current.candidateBacked ?? false,
                        holdsEntry: holdsEntry(subject, current),
                    }
                    : null}
                rows={rowCandidates({
                    subjectId,
                    candidates,
                    subjectByCandidate,
                    subjects: panelSubjects,
                    query: panel.query,
                })}
                query={panel.query}
                onQueryChange={value => setPanel(p => p && { ...p, query: value })}
                confirm={panel.confirm}
                onAskConfirm={confirm => setPanel(p => p && { ...p, confirm })}
                onCancelConfirm={() => setPanel(p => p && { ...p, confirm: null })}
                onConfirm={confirm => handlePanelConfirm(subjectId, confirm)}
                onLink={candidateId => handlePanelPick(subjectId, candidateId)}
                offerableCount={offerableCount}
                renderAdaStep={noDecisions ? null : ({ noCandidates, onBack, onManual, onClose }) => (
                    <AdaLookupStep
                        subjectLabel={labelOf(subject)}
                        noCandidates={noCandidates}
                        state={lookupState}
                        onSearch={ada => { void handleAdaSearch(subjectId, ada); }}
                        onOpenFound={candidateId => openSheet(candidateId, subjectId)}
                        onManual={onManual}
                        onBack={onBack}
                        onClose={onClose}
                    />
                )}
                renderManualStep={({ onBack, toAda, onClose }) => (
                    <ManualDecisionForm
                        subjectLabel={labelOf(subject)}
                        uploadConfig={{ cityId: meeting.cityId, councilMeetingId: meeting.id, identifier: `${meeting.id}_${subjectId}`, kind: 'decision' }}
                        initial={panel.lastManual}
                        onContinue={entry => setPanel(p => p && { ...p, manual: entry, lastManual: entry })}
                        onUseAda={noDecisions ? undefined : ada => { toAda(); void handleAdaSearch(subjectId, ada); }}
                        onBack={onBack}
                        onClose={onClose}
                    />
                )}
                onOpenDocument={documentId => openSheet(documentId, subjectId)}
                onClose={() => setPanel(null)}
                saving={busySubjectId === subjectId}
                error={panel.error}
                onRetry={() => {
                    setPanel(p => p && { ...p, error: null });
                    panelRetry.current?.();
                }}
            />
        );
    };

    const renderPicker = (candidateId: string): ReactNode => {
        const candidate = candidates.find(c => c.id === candidateId);
        if (!canEdit || !candidate) return null;
        const waitingIds = new Set([...waiting.proposed, ...waiting.plain].map(s => s.id));
        const pickerQueryText = normalizeText(pickerQuery.trim());
        const options = orderedSubjects
            .filter(subject => waitingIds.has(subject.id))
            // The resolver's own suggestion first: it is the answer the person
            // is most likely looking for, and the list is otherwise long.
            .sort((a, b) => Number(b.id === candidate.subjectId) - Number(a.id === candidate.subjectId))
            .map(subject => ({
                id: subject.id,
                label: labelOf(subject),
                hasAgendaNumber: subject.agendaItemIndex !== null,
                name: displayName(subject),
                likely: subject.id === candidate.subjectId && isLikelyMatch(candidate),
                waitingAnswer: routed.proposalBySubject.has(subject.id),
            }))
            .filter(option => !pickerQueryText
                || normalizeText(option.label).includes(pickerQueryText)
                || normalizeText(option.name).includes(pickerQueryText));
        return (
            <SubjectPicker
                decisionNumber={candidateNumberOf(candidate)}
                subjects={options}
                query={pickerQuery}
                onQueryChange={setPickerQuery}
                onPick={subjectId => { void handleLink(subjectId, candidateId, false); }}
                onDismiss={() => { void handleDismiss(candidateId); }}
                onClose={() => setPickerCandidateId(null)}
                saving={busyCandidateId === candidateId}
            />
        );
    };

    /**
     * What audit mode adds to the extraction pane: where each derived name came
     * from, the phrase that licensed the inferences, the printed tally beside
     * the derived one, the sentences behind the attendance changes, and this
     * subject's issues as text rather than as tooltips.
     *
     * Null when the mode is off — the ordinary pane above is untouched — and
     * null too when the derivation left this subject nothing to show.
     */
    const renderAuditEvidence = (subjectId: string): ReactNode => {
        if (!auditMode) return null;
        const decision = decisions[subjectId];
        const issues = issuesBySubject.get(subjectId) ?? [];
        const votes = derivedVotesBySubject.get(subjectId) ?? [];
        const attendance = derivedAttendanceBySubject.get(subjectId) ?? [];
        const tally = issues.find(issue => issue.code === 'TALLY_MISMATCH');
        const diffs = tally?.code === 'TALLY_MISMATCH' ? tally.params.diffs : [];
        const changes = (minutes?.attendanceChanges ?? []).flatMap(change => {
            if (change.atSubject.id !== subjectId || !change.rawText) return [];
            const counts = eventDocumentCounts.get(changeKey({ ...change, rawText: change.rawText }))
                ?? { reportingDocuments: null, totalDocuments: null };
            return [{ text: change.rawText, ...counts }];
        });
        const unmatchedNames = decision?.unmatchedNames ?? [];
        const nameOf = (personId: string): string => personName(personId) ?? personId;

        const empty = !decision?.voteResultPhrase && votes.length === 0 && attendance.length === 0
            && diffs.length === 0 && changes.length === 0 && issues.length === 0
            && unmatchedNames.length === 0;
        if (empty) return null;

        return (
            <AuditEvidence
                voteResultPhrase={decision?.voteResultPhrase ?? null}
                votes={votes.map(vote => ({ name: nameOf(vote.personId), origin: vote.origin }))}
                attendance={attendance.map(row => ({ name: nameOf(row.personId), status: row.status, origin: row.origin }))}
                tallyDiffs={diffs}
                changes={changes}
                issues={issues}
                personName={personName}
                unmatchedNames={unmatchedNames}
            />
        );
    };

    /** The extraction results for a linked subject: excerpt, references, roll call, votes.
     * Shown in the view sheet's second tab. */
    const renderExtractedDetails = (subjectId: string): ReactNode => {
        const decision = decisions[subjectId];
        const extracted = extractedData[subjectId];
        const auditEvidence = renderAuditEvidence(subjectId);
        if (!decision?.excerpt && !decision?.references && !extracted && !auditEvidence) return null;
        // The subject's presence from one snapshot: the minutes' subject, whose
        // attendance gives both the absentees and the people the roll call does
        // not name. When the minutes did not load, the decisions request's own
        // rows, with no ΔΗΜΑΡΧΟΣ or ΠΡΟΕΔΡΟΣ line.
        const minutesSubject = minutesById.get(subjectId);
        const subjectRollCall = minutes?.councilComposition && minutesSubject?.attendance
            ? buildSubjectRollCall(minutes.councilComposition, minutesSubject.attendance, minutes.administrativeBody?.type ?? null, minutesSubject.presidedBy)
            : extracted && extracted.attendance.length > 0
                ? buildSubjectRollCall(null, buildAttendance(extracted.attendance, null, (personId, name) => ({ personId, name, party: null, partyLabel: null }), () => null), null, null)
                : null;
        return (
            <div className="space-y-3">
                {decision?.excerpt && (
                    <div>
                        <div className="text-xs font-medium text-muted-foreground mb-1">{tPage('excerpt')}</div>
                        <CollapsibleMarkdown
                            content={decision.excerpt}
                            showMoreLabel={tPage('showMore')}
                            showLessLabel={tPage('showLess')}
                        />
                    </div>
                )}

                {decision?.references && (
                    <div>
                        <div className="text-xs font-medium text-muted-foreground mb-1">{tPage('references')}</div>
                        <CollapsibleMarkdown
                            content={decision.references}
                            showMoreLabel={tPage('showMore')}
                            showLessLabel={tPage('showLess')}
                        />
                    </div>
                )}

                {subjectRollCall && <SubjectPresence rollCall={subjectRollCall} authorityType={city.authorityType} />}

                {extracted && extracted.votes.length > 0 && (() => {
                    const voteResult = calculateVoteResult(extracted.votes);
                    return (
                        <div>
                            <div className="text-xs font-medium text-muted-foreground mb-1">{tPage('votes')}</div>
                            <div className="text-xs text-foreground space-y-1">
                                <span>{voteResultSentence(tSubject, voteResult)}</span>
                                {!voteResult.isUnanimous && (
                                    <div className="flex flex-col gap-1">
                                        <NameList
                                            names={extracted.votes.filter(v => v.voteType === 'FOR').map(v => v.personName)}
                                            label={`${tPage('showNames')} (${voteResult.forCount} ${tPage('voteFor')})`}
                                        />
                                        <NameList
                                            names={extracted.votes.filter(v => v.voteType === 'AGAINST').map(v => v.personName)}
                                            label={`${tPage('showNames')} (${voteResult.againstCount} ${tPage('voteAgainst')})`}
                                        />
                                    </div>
                                )}
                                {/* A unanimous vote can carry λευκό (issue 1029), so its names show either way. */}
                                {voteResult.abstainCount > 0 && (
                                    <NameList
                                        names={extracted.votes.filter(v => v.voteType === 'ABSTAIN').map(v => v.personName)}
                                        label={`${tPage('showNames')} (${voteResult.abstainCount} ${tPage('voteAbstain')})`}
                                    />
                                )}
                                {/* A ΠΑΡΩΝ or ΑΠΟΧΗ declaration is not a vote, so a unanimous vote can still hold one. */}
                                {(voteResult.presentCount > 0 || voteResult.didNotVoteCount > 0) && (
                                    <div className="flex flex-col gap-1">
                                        <NameList
                                            names={extracted.votes.filter(v => v.voteType === 'PRESENT').map(v => v.personName)}
                                            label={`${tSubject('votePresent')} (${voteResult.presentCount})`}
                                        />
                                        <NameList
                                            names={extracted.votes.filter(v => v.voteType === 'DID_NOT_VOTE').map(v => v.personName)}
                                            label={`${tSubject('voteDidNotVote')} (${voteResult.didNotVoteCount})`}
                                        />
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })()}

                {auditEvidence}

                {cityAdmin && (
                    <AdminStrip>
                        <AdminToolButton
                            destructive
                            disabled={resettingSubjectId === subjectId}
                            onClick={() => handleResetExtraction(subjectId)}
                        >
                            {resettingSubjectId === subjectId
                                ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                : <RotateCcw className="h-3.5 w-3.5 mr-1.5" />}
                            {tPage('resetExtraction')}
                        </AdminToolButton>
                    </AdminStrip>
                )}
            </div>
        );
    };

    /** The document the sheet is showing, whether it is a linked decision or a
     * candidate nothing has placed yet — both are opened by id from the same
     * "Άνοιγμα εγγράφου" controls. */
    const view: SheetView | null = (() => {
        if (!viewing) return null;
        const live = candidates.find(c => c.id === viewing.id);
        const candidate = live ?? setAside[viewing.id];
        if (candidate) {
            return {
                title: candidate.title,
                decisionNumber: candidate.decisionNumber,
                pdfUrl: candidate.pdfUrl,
                ada: candidate.ada,
                subjectId: null,
                subjectName: null,
                // A candidate set aside is no longer offered, so it opens to be read only.
                target: canEdit && live && viewing.targetSubjectId ? { subjectId: viewing.targetSubjectId, candidate: live } : null,
            };
        }
        const entry = Object.entries(decisions).find(([, decision]) => decision.id === viewing.id);
        // A decision the office entered has no document to show yet.
        const decision = withDocument(entry?.[1]);
        if (!entry || !decision) return null;
        const subjectId = entry[0];
        const subject = subjectById.get(subjectId);
        return {
            title: decision.title,
            decisionNumber: decisionNumberOf(decision, tPage('table.linked')),
            pdfUrl: decision.pdfUrl,
            ada: decision.ada,
            subjectId,
            subjectName: subject ? displayName(subject) : null,
            target: null,
        };
    })();
    // The sheet stays mounted while it animates out — same dismissable-layer
    // bug as the modal={false} note on the old row menu.
    const lastViewRef = useRef<SheetView | null>(null);
    if (view) lastViewRef.current = view;
    const sheetView = view ?? lastViewRef.current;

    return (
        // The width and the padding the other meeting pages use (see the
        // subject page): a wider container here only narrowed the table.
        <div className="mx-auto max-w-6xl px-3 py-4 md:px-6 md:py-6">
            <div className={TWO_COLUMN_GRID}>
                <div className="min-w-0 space-y-6">
                    <div className="space-y-3 border-b pb-4">
                        {/* The title and its description are one block, so the
                            description wraps inside that block's width instead of
                            running the whole way under the search field.
                            `items-start` is what keeps the search opposite the
                            title rather than opposite the middle of the pair,
                            where it read as the answer to the description. Below
                            `sm` the search takes the full width, which wraps it
                            under the block. */}
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                                <h1 className="text-xl font-semibold">{tPage('title')}</h1>
                                <p className="max-w-2xl text-sm text-muted-foreground">{tPage('description')}</p>
                            </div>
                            <div className="relative w-full sm:w-72 sm:shrink-0">
                                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    placeholder={tPage('searchSubjects')}
                                    className="h-9 w-full pl-10"
                                    value={subjectQuery}
                                    onChange={e => setSubjectQuery(e.target.value)}
                                />
                            </div>
                        </div>
                        {entryLoadFailed && (
                            <p className="text-sm text-amber-700">
                                {tPage('entry.loadFailed')}{' '}
                                <QuietButton className="text-amber-700" onClick={() => setEntryLoadAttempt(n => n + 1)}>{tPage('status.retry')}</QuietButton>
                            </p>
                        )}
                        {minutesFailed && !minutes && (
                            <p className="text-sm text-amber-700">{tPage('minutesLoadFailed')}</p>
                        )}
                        {minutesFailed && minutes && (
                            <p className="text-sm text-amber-700">{tPage('minutesRefreshFailed')}</p>
                        )}
                    </div>

                    {!hasLoaded ? (
                        <div className="flex justify-center p-8">
                            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                        </div>
                    ) : (
                        <>
                            <QuestionsCard
                                canEdit={canEdit}
                                waiting={{ proposed: cardWaiting.proposed.length, plain: cardWaiting.plain.length }}
                                guide={showGuide && entry ? (
                                    <EntryGuide
                                        deadline={beforeDeadline ? formatCalendarDate(tableDeadlineDay(new Date(meeting.dateTime), city.timezone), locale) : null}
                                        attendance={{
                                            done: attendanceEntered || attendanceFromDocument,
                                            fromDocument: attendanceFromDocument,
                                            detail: attendanceFromDocument ? tPage('entry.guideAttendanceFromDocument')
                                                : attendanceEntered ? tPage('entry.attendanceCount', attendanceCount(entry.rollCall, id => entryMemberMap.get(id)?.onBody === true))
                                                    : tPage('entry.guideAttendanceDetail'),
                                        }}
                                        outOfAgenda={{ ...outOfAgendaAnswer, locked: entry.summarized }}
                                        items={{
                                            empty: emptySubjects.length,
                                            detail: tPage('entry.guideItemsDetail', { n: emptySubjects.length }),
                                            next: emptySubjects[0] ? labelOf(emptySubjects[0]) : null,
                                        }}
                                        attendanceOpen={attendanceOpen}
                                        onToggleAttendance={toggleAttendance}
                                        attendancePanel={attendancePanel}
                                        onStartItems={() => { if (emptySubjects[0]) { openPanel(emptySubjects[0].id, 'entry'); handleJumpToTable(); } }}
                                    />
                                ) : null}
                                onJumpToTable={handleJumpToTable}
                                conflicts={conflicts}
                                unplaced={unplaced}
                                pickerCandidateId={pickerCandidateId}
                                renderPicker={renderPicker}
                                receipts={receipts}
                                estimate={estimate}
                                total={total}
                                loadFailed={loadFailed}
                                onRetryLoad={() => { void fetchDecisions(); }}
                                diavgeiaUid={city.diavgeiaUid}
                                authorityType={city.authorityType}
                                pollScope={pollScope}
                                lastCheck={pollingStatus?.lastPollAt
                                    ? formatDate(new Date(pollingStatus.lastPollAt), city.timezone, locale)
                                    : null}
                                pollState={pollState}
                                onPoll={() => { void handlePoll(false); }}
                                polling={isPolling}
                                toRead={askedToRead}
                                onOpenDocument={documentId => openSheet(documentId, null)}
                                onOpenPicker={candidateId => { setPanel(null); setPickerQuery(''); setPickerCandidateId(candidateId); }}
                                onDismiss={candidateId => { void handleDismiss(candidateId); }}
                                onKeepHolder={candidateId => { void resolveConflict(candidateId, 'dismiss'); }}
                                onMoveToClaimant={candidateId => { void resolveConflict(candidateId, 'reassign'); }}
                                busyCandidateId={busyCandidateId}
                            />

                            {attendanceOpen && !showGuide && attendancePanel && (
                                <section className={cn(surfaceCardClass, 'px-5 py-4')}>{attendancePanel}</section>
                            )}

                            <div ref={tableRef}>
                                <DecisionsTable
                                    canEdit={canEdit}
                                    rows={visibleRows}
                                    beforeAgenda={beforeAgenda}
                                    filter={effectiveFilter}
                                    missingCount={missingCount}
                                    auditCount={auditCount}
                                    onFilterChange={setFilter}
                                    openPanelSubjectId={panel?.subjectId ?? null}
                                    onOpenPanel={openPanel}
                                    renderPanel={renderPanel}
                                    onAcceptProposal={handleAccept}
                                    onRejectProposal={(subjectId, candidateId) => { void handleReject(subjectId, candidateId); }}
                                    onUndoReject={(subjectId, candidateId) => {
                                        void handleUndoReject(subjectId, candidateId, rejected[subjectId]?.receiptId ?? null);
                                    }}
                                    onOpenDecision={subjectId => {
                                        const decisionId = decisions[subjectId]?.id;
                                        if (decisionId) openSheet(decisionId, null);
                                    }}
                                    onOpenProposalDocument={openSheet}
                                    busySubjectId={busySubjectId}
                                    openAuditSubjectId={openAuditSubjectId}
                                    onToggleAudit={toggleAuditSubject}
                                    onExplainDerivation={explainDerivation}
                                />
                            </div>
                        </>
                    )}

                    {sheetView && (() => {
                        const target = sheetView.target;
                        const subjectId = target?.subjectId ?? sheetView.subjectId;
                        const subject = subjectId ? subjectById.get(subjectId) : undefined;
                        const holder = target ? subjectByCandidate.get(target.candidate.id) : undefined;
                        const movesFromElsewhere = Boolean(target && holder && holder !== target.subjectId && decisions[holder]);
                        return (
                            <ConfirmSheet
                                open={view !== null}
                                onOpenChange={open => { if (!open) setViewing(null); }}
                                action={target ? 'assign' : 'view'}
                                decisionTitle={sheetView.title}
                                decisionNumber={sheetView.decisionNumber}
                                // `assignExplain` contracts «σε» with the label's article; `viewExplain` quotes the bare name.
                                subjectName={target ? (subject ? labelOf(subject) : null) : sheetView.subjectName}
                                pdfUrl={sheetView.pdfUrl}
                                ada={sheetView.ada}
                                subjectDescription={subject?.description ?? null}
                                agendaItemTitle={subject?.agendaItemTitle ?? null}
                                meetingId={meeting.id}
                                cityId={meeting.cityId}
                                busy={target ? busySubjectId === target.subjectId || busyCandidateId === target.candidate.id : false}
                                sourceNote={tPage('sheet.notOnDiavgeia')}
                                confirmLabel={movesFromElsewhere ? tPage('sheet.moveAction') : tPage('sheet.assignAction')}
                                facts={target ? (
                                    <CandidateFacts
                                        publishDate={target.candidate.publishDate}
                                        declaredDate={target.candidate.meetingDate?.slice(0, 10) ?? null}
                                        meetingDate={localCalendarDate(new Date(meeting.dateTime), city.timezone)}
                                        readStatus={target.candidate.readStatus}
                                        organizationLabel={lookupOrganizations[target.candidate.ada] ?? null}
                                        proposal={target.candidate.subjectId === target.subjectId
                                            ? { confidence: target.candidate.confidence, reasoning: target.candidate.reasoning }
                                            : null}
                                    />
                                ) : undefined}
                                extraContent={!target && sheetView.subjectId ? renderExtractedDetails(sheetView.subjectId) : undefined}
                                onConfirm={() => {
                                    if (!target) return;
                                    setViewing(null);
                                    // The write reports a failure, and asks a move or a replace, in the
                                    // row's panel — so the panel has to be open on that row first.
                                    if (panel?.subjectId !== target.subjectId) {
                                        openPanel(target.subjectId, decisions[target.subjectId] ? 'change' : 'link');
                                    }
                                    if (movesFromElsewhere && holder) {
                                        setPanel(p => p && { ...p, confirm: { kind: 'move', candidateId: target.candidate.id, from: labelOfId(holder) ?? '' } });
                                    } else {
                                        handlePanelPick(target.subjectId, target.candidate.id);
                                    }
                                }}
                                onDismiss={target ? () => { setViewing(null); void handleDismiss(target.candidate.id); } : undefined}
                            />
                        );
                    })()}

                    {panel?.manual && (() => {
                        const subject = subjectById.get(panel.subjectId);
                        const entry = panel.manual;
                        const replaced = decisions[panel.subjectId];
                        return (
                            <ConfirmSheet
                                open
                                onOpenChange={open => { if (!open) setPanel(p => p && { ...p, manual: null }); }}
                                action="link"
                                decisionTitle={entry.title}
                                decisionNumber={entry.decisionNumber}
                                subjectName={subject ? labelOf(subject) : null}
                                pdfUrl={entry.pdfUrl}
                                ada={null}
                                sourceNote={tPage('sheet.notOnDiavgeia')}
                                subjectDescription={subject?.description ?? null}
                                agendaItemTitle={subject?.agendaItemTitle ?? null}
                                meetingId={meeting.id}
                                cityId={meeting.cityId}
                                busy={busySubjectId === panel.subjectId}
                                confirmLabel={tPage('sheet.saveAction')}
                                explainNote={replaced
                                    ? tPage(replaced.candidateBacked ? 'panel.replaceNote' : 'panel.replaceNoteDestructive', {
                                        number: decisionNumberOf(replaced, tPage('table.linked')),
                                    })
                                    : undefined}
                                onConfirm={() => { void handleManualSave(panel.subjectId, entry); }}
                            />
                        );
                    })()}

                    {minutes && (
                        <MinutesPreviewDialog
                            open={previewOpen}
                            onOpenChange={setPreviewOpen}
                            data={minutes}
                            cityAdmin={cityAdmin}
                        />
                    )}

                    {cityAdmin && (
                        <DerivationDialog open={derivationOpen} onOpenChange={setDerivationOpen} />
                    )}
                </div>
                <aside className="min-w-0">
                    <DecisionsRail
                        minutes={minutes}
                        missingMinutesValues={minutes?.missingFixedValues}
                        timeline={timeline}
                        cityAdmin={cityAdmin}
                        canEdit={canEdit}
                        canExport={canExport}
                        readsDecisions={readsDecisions}
                        toRead={askedToRead}
                        isSuperAdmin={isSuperAdmin}
                        minutesAvailable={authorityHasDocument(city, 'minutes')}
                        authorityType={city.authorityType}
                        onPreviewMinutes={() => setPreviewOpen(true)}
                        onExportDocx={handleExportDocx}
                        onExportDecisionsTable={handleExportDecisionsTable}
                        previewDisabled={!minutes}
                        isPolling={isPolling}
                        onPollSkippingCache={noDecisions ? null : () => { void handlePoll(true); }}
                        isClearing={isClearing}
                        onResetExtractions={handleClearExtractedData}
                        showResetExtractions={hasLoaded && hasExtractions}
                        issues={issues}
                        subjectName={subjectLabel}
                        personName={personName}
                        subjectOrder={orderedSubjects.map(subject => subject.id)}
                        openIssueSubjectId={openAuditSubjectId}
                        onSelectIssueSubject={selectIssueSubject}
                        onRederive={handleRederive}
                        isRederiving={isRederiving}
                        onExplainDerivation={explainDerivation}
                        minutesSend={minutesSend && (
                            <MinutesSendLine minutes={minutesSend} cityId={meeting.cityId} meetingId={meeting.id} timezone={city.timezone} isSuperAdmin={isSuperAdmin} />
                        )}
                        auditMode={auditMode}
                        onAuditModeChange={setAuditMode}
                        conventions={conventionsPanel}
                        entry={entry ? {
                            tableCard: (
                                <ProtocolNumberField
                                    cityId={meeting.cityId}
                                    meetingId={meeting.id}
                                    value={entry.protocolNumber}
                                    missingNumbers={missingNumbers}
                                    onChanged={handleEntryChanged}
                                />
                            ),
                            // Under the guide the attendance opens in the guide; here only after it.
                            attendanceAction: attendanceFromDocument || showGuide ? null : (
                                <QuietButton onClick={toggleAttendance}>
                                    {attendanceEntered ? tPage('entry.change') : tPage('entry.guideAttendanceAction')}
                                </QuietButton>
                            ),
                            outOfAgendaCard: hasLoaded && !showGuide && !entry.summarized ? <OutOfAgendaCard answer={outOfAgendaAnswer} /> : null,
                        } : null}
                    />
                </aside>
            </div>
        </div>
    );
}
