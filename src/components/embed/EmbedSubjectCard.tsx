import { DEFAULT_TIMEZONE, formatDate } from '@/lib/formatters/time';
import { stripMarkdown } from '@/lib/formatters/markdown';
import { getAgendaLabel } from '@/lib/utils/subjects';
import type { HotCardMeeting, HotCardSubject } from '@/lib/hotSubjectCards';
import { SubjectCardContent } from '@/components/subject/SubjectCardContent';
import { SubjectCardFooter } from '@/components/subject/SubjectCardFooter';
import type { SubjectCardStats } from '@/lib/subjectCardStats';
import type { PersonWithRelations } from '@/lib/db/people';
import { embedLink, embedLocalePrefix } from '@/lib/utils/embedParams';
import { localizeText } from '@/lib/serbian';
import { useTranslations } from 'next-intl';
import { meetingLabel } from '@/lib/meetingName';
import { AIGeneratedLabel } from '@/components/AIGeneratedLabel';

interface EmbedSubjectCardProps {
    subject: HotCardSubject;
    meeting: HotCardMeeting;
    /** Subject location text; "Χωρίς τοποθεσία" fallback applied here. */
    locationText: string | null;
    /** Introducer + top speakers for the avatar row. */
    speakers: PersonWithRelations[];
    /** Footer stats (minutes / speaker count / party dots). */
    stats: SubjectCardStats;
    locale: string;
    baseUrl: string;
    cityTimezone?: string;
}

/**
 * Subjects-widget card. Renders the shared {@link SubjectCardContent} (same look
 * as the app's SubjectCard) wrapped in a plain new-tab link. The only client
 * island is the (static) speaker avatar row — no router, prefetch, or video —
 * so the iframe stays light.
 */
export function EmbedSubjectCard({ subject, meeting, locationText, speakers, stats, locale, baseUrl, cityTimezone }: EmbedSubjectCardProps) {
    const t = useTranslations('Subject');
    const subjectUrl = embedLink(`${baseUrl}${embedLocalePrefix(locale)}/${meeting.cityId}/${meeting.id}/subjects/${subject.id}`, { surface: 'subjects', cityId: meeting.cityId });

    return (
        <a href={subjectUrl} target="_blank" rel="noopener noreferrer" className="block hover:no-underline">
            <SubjectCardContent
                title={localizeText(subject.name, locale)}
                topic={subject.topic}
                context={{ meta: formatDate(meeting.dateTime, cityTimezone, locale), meetingName: meetingLabel(meeting, locale, cityTimezone ?? DEFAULT_TIMEZONE, { date: false }) }}
                locationText={locationText ? localizeText(locationText, locale) : t('noLocation')}
                agendaLabel={getAgendaLabel(t, subject)}
                description={subject.description ? localizeText(stripMarkdown(subject.description), locale) : null}
                descriptionNote={<AIGeneratedLabel />}
                footer={<SubjectCardFooter stats={stats} speakers={speakers} minutesText={t('minutesCount', { count: stats.minutes })} />}
                disableHover
                compact
            />
        </a>
    );
}
