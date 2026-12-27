import { sortSubjectsByImportance } from '@/lib/utils';
import { DEFAULT_TIMEZONE, formatDate } from '@/lib/formatters/time';
import { getLocalizedName } from '@/lib/formatters/name';
import { localizeText } from '@/lib/serbian';
import Icon from '@/components/icon';
import { CalendarIcon, CalendarX, Building, ChevronRight } from 'lucide-react';
import type { MeetingScheduleStatus } from '@prisma/client';
import { SiYoutube } from 'react-icons/si';
import { CouncilMeetingWithSubjectPreview } from '@/lib/db/meetings';
import { meetingDisplayName } from '@/lib/meetingName';
import { hasPublicRecording, takesPlace } from '@/lib/meetingLifecycleRules';
import { embedLink } from '@/lib/utils/embedParams';

interface EmbedMeetingCardProps {
    /**
     * The preview projection, not the full meeting: the card draws three
     * subject titles and a count, and the full one carries every subject's
     * prose to do it.
     */
    meeting: CouncilMeetingWithSubjectPreview;
    locale: string;
    showSubjects: boolean;
    baseUrl: string;
    cityTimezone?: string;
    translations: EmbedTranslations;
    isUpcoming: boolean;
}

export interface EmbedTranslations {
    subjects: string;
    more: string;
    watchLive: string;
    /** The label of a meeting that does not take place on its date. */
    scheduleStatus: Record<Exclude<MeetingScheduleStatus, 'scheduled'>, string>;
}

export function EmbedMeetingCard({ meeting, locale, showSubjects, baseUrl, cityTimezone, translations: t, isUpcoming }: EmbedMeetingCardProps) {
    const meetingUrl = embedLink(`${baseUrl}/${meeting.cityId}/${meeting.id}`, { surface: 'meetings', cityId: meeting.cityId });
    const sortedSubjects = sortSubjectsByImportance(meeting.subjects, 'importance');
    const topSubjects = sortedSubjects.slice(0, 3);
    const remainingCount = Math.max(0, meeting.subjects.length - 3);

    // A postponed or cancelled meeting has no stream, and neither has a
    // meeting held by circulation.
    const liveUrl = isUpcoming && !meeting.youtubeUrl && takesPlace(meeting) && hasPublicRecording(meeting)
        ? meeting.administrativeBody?.youtubeChannelUrl
        : null;

    return (
        <div
            style={{ borderRadius: 'var(--embed-radius)' }}
            className="embed-card"
        >
            <a
                href={meetingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="embed-card-link"
            >
                <div className="embed-card-title">
                    {meetingDisplayName(meeting, locale, cityTimezone ?? DEFAULT_TIMEZONE)}
                </div>

                <div className="embed-card-meta">
                    {!takesPlace(meeting) && (
                        <span className="embed-card-meta-item">
                            <CalendarX size={13} />
                            {t.scheduleStatus[meeting.scheduleStatus as Exclude<MeetingScheduleStatus, 'scheduled'>]}
                        </span>
                    )}
                    {meeting.administrativeBody && (
                        <span className="embed-card-meta-item">
                            <Building size={13} />
                            {getLocalizedName(meeting.administrativeBody, locale)}
                        </span>
                    )}
                    <span className="embed-card-meta-item">
                        <CalendarIcon size={13} />
                        {formatDate(meeting.dateTime, cityTimezone, locale)}
                    </span>
                </div>

                {showSubjects && topSubjects.length > 0 && (
                    <div className="embed-card-subjects">
                        <div className="embed-subjects-label">{t.subjects}</div>
                        <ol className="embed-subjects-list">
                            {topSubjects.map((subject) => (
                                <li key={subject.id} className="embed-subject-item">
                                    <div
                                        className="embed-subject-icon"
                                        style={{
                                            backgroundColor: subject.topic?.colorHex
                                                ? `${subject.topic.colorHex}20`
                                                : '#e5e7eb',
                                        }}
                                    >
                                        <Icon
                                            name={subject.topic?.icon || 'Hash'}
                                            color={subject.topic?.colorHex || '#9ca3af'}
                                            size={14}
                                        />
                                    </div>
                                    <span>{localizeText(subject.name, locale)}</span>
                                </li>
                            ))}
                        </ol>
                        {remainingCount > 0 && (
                            <span className="embed-card-more">
                                +{remainingCount} {t.more}
                                <ChevronRight size={12} />
                            </span>
                        )}
                    </div>
                )}
            </a>
            {liveUrl && (
                <a
                    href={liveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="embed-card-live"
                >
                    <SiYoutube size={14} aria-hidden />
                    {t.watchLive}
                </a>
            )}
        </div>
    );
}
