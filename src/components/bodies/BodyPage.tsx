"use client";
import { useCallback, useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, ExternalLink, Landmark } from 'lucide-react';
import type { AuthorityType, CityLanguage, Party, Realm } from '@prisma/client';
import type { BodyContacts, PublicAdministrativeBody } from '@/lib/db/types';
import { Link } from '@/i18n/routing';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntityHeader, FactDot } from '@/components/EntityHeader';
import List from '@/components/List';
import { useLocalCollection } from '@/components/collection/useLocalCollection';
import MeetingCardV2 from '@/components/meetings/MeetingCardV2';
import AddMeetingForm from '@/components/meetings/AddMeetingForm';
import { BodyMembersTab } from '@/components/bodies/BodyMembersTab';
import { BodyContactsForm } from '@/components/bodies/BodyContactsForm';
import { BodyAdminsCard } from '@/components/bodies/BodyAdminsCard';
import { BodyClaimLinksCard } from '@/components/bodies/BodyClaimLinksCard';
import { BodyEmbedCard } from '@/components/bodies/BodyEmbedCard';
import type { BodyPageRow } from '@/lib/db/administrativeBodies';
import type { CouncilMeetingWithSubjectPreview } from '@/lib/db/meetings';
import type { PersonWithRelations } from '@/lib/db/people';
import { getLocalizedName } from '@/lib/formatters/name';
import { meetingLabel } from '@/lib/meetingName';
import { meetingsTabHrefForBody } from '@/lib/meetingsTab';
import { bodyOffersFollow, isSecondaryBody } from '@/lib/utils/bodyTier';
import { isYouthCouncil } from '@/lib/utils/youthCouncil';
import { isRoleActive } from '@/lib/utils/roles';
import { getOneBodyTypeLabel, mayStartNewTerm } from '@/lib/utils/administrativeBodies';
import { authorityKey } from '@/lib/utils/authority';
import { cn } from '@/lib/utils';
import { TWO_COLUMN_GRID_NARROW_RAIL } from '@/components/ui/surface-card';
import { RailCard } from '@/components/ui/rail-card';

export const underlineTabClass =
    '-mb-px rounded-none no-underline hover:no-underline border-b-2 border-transparent bg-transparent px-0 pb-2.5 pt-0 text-sm font-semibold text-muted-foreground shadow-none ' +
    'data-[state=active]:border-orange-deep data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none';

export interface BodyPageProps {
    /** The realm decides the fields of the meeting form: a Greek city records a kind, an urgency and a session number. */
    city: { id: string; name: string; name_en: string; timezone: string; realm: Realm; language: CityLanguage; authorityType: AuthorityType; supportsNotifications: boolean };
    body: BodyPageRow;
    meetings: CouncilMeetingWithSubjectPreview[];
    /** Everyone who holds, or held, a role on the body. */
    people: PersonWithRelations[];
    /** The body itself, as the member form wants it. Empty for a reader. */
    formBodies: PublicAdministrativeBody[];
    /** The parties the member form may offer. Empty for an admin of the body alone. */
    parties: Party[];
    /** The settings of the body its admin changes. Null for a reader. */
    contacts: BodyContacts | null;
    /** An admin of the body, of its city, or a superadmin. */
    canEdit: boolean;
    /** An admin of the city or a superadmin: they may also remove the last admin of the body. */
    canEditCity: boolean;
    /** Fixed by the server page, so a card's stage survives hydration. */
    now: Date;
    /**
     * How many meetings the page loads. A list that reaches it holds the
     * latest ones only, and the page says so, with the way to the rest.
     */
    cappedAt: number;
}

/**
 * The page of one administrative body (#829). The meetings and the members
 * are public. The third tab exists for the admins of the body: it holds the
 * contact settings, the list of admins, the claim links of the members and
 * the way to the embed widget, the things a secretary runs without us (#828).
 */
export default function BodyPage({ city, body, meetings, people, formBodies, parties, contacts, canEdit, canEditCity, now, cappedAt }: BodyPageProps) {
    const t = useTranslations('body');
    const tCommon = useTranslations('Common');
    const tMeetings = useTranslations('CouncilMeeting');
    const locale = useLocale();

    const name = getLocalizedName(body, locale);
    const typeLabel = getOneBodyTypeLabel(body.type, city, tCommon);

    const members = useMemo(
        () => people.filter(person => person.roles.some(role => role.administrativeBodyId === body.id && isRoleActive(role))),
        [people, body.id],
    );

    const searchKeys = useCallback((meeting: CouncilMeetingWithSubjectPreview) => [
        meetingLabel(meeting, 'el', city.timezone),
        meetingLabel(meeting, 'en', city.timezone),
        meetingLabel(meeting, locale, city.timezone),
        ...meeting.subjects.map(subject => subject.name),
    ], [city.timezone, locale]);
    // The meetings of one body are a bounded set: the page loads them whole
    // and the list searches them in the browser. Past the cap, the meetings
    // tab of the city pages through every one of them.
    const meetingsState = useLocalCollection(meetings, { searchKeys });
    const capped = meetings.length >= cappedAt;

    return (
        <div className="min-h-screen bg-background">
            <div className="container mx-auto px-4 py-4 sm:py-6 lg:py-8 space-y-6 sm:space-y-8">
                <Breadcrumb className="mb-4 sm:mb-6">
                    <BreadcrumbList>
                        <BreadcrumbItem>
                            <BreadcrumbLink asChild>
                                <Link href="/">{t('breadcrumbHome')}</Link>
                            </BreadcrumbLink>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbLink asChild>
                                <Link href={`/${city.id}`}>{getLocalizedName(city, locale)}</Link>
                            </BreadcrumbLink>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbLink href={`/${city.id}/bodies/${body.id}`}>{name}</BreadcrumbLink>
                        </BreadcrumbItem>
                    </BreadcrumbList>
                </Breadcrumb>

                <EntityHeader
                    avatar={(
                        <span
                            className="flex h-[84px] w-[84px] shrink-0 items-center justify-center rounded-[21.5%] bg-[hsl(var(--orange))]/[0.10] text-orange-deep"
                            aria-hidden
                        >
                            <Landmark className="h-9 w-9" />
                        </span>
                    )}
                    name={name}
                    // A body often carries the name of its type; the badge then says nothing new.
                    badges={typeLabel !== name && (
                        <span className="inline-flex items-center rounded-full border border-border px-2.5 py-0.5 text-xs font-semibold">
                            {typeLabel}
                        </span>
                    )}
                    facts={(
                        <>
                            <span>{t('membersCount', { count: members.length })}</span>
                            <FactDot />
                            <span>{t('meetingsCount', { count: body._count.meetings })}</span>
                            {body.place && (
                                <>
                                    <FactDot />
                                    <span>{body.place}</span>
                                </>
                            )}
                            {body.youtubeChannelUrl && (
                                <>
                                    <FactDot />
                                    <a href={body.youtubeChannelUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
                                        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                                        {t('channel')}
                                    </a>
                                </>
                            )}
                            {/* The way to the follow of a secondary body (#829): the signup, with its tick on. The municipality's own card covers a primary body. */}
                            {bodyOffersFollow(body, { hasReleasedMeeting: body._count.meetings > 0 }) && (
                                <>
                                    <FactDot />
                                    <Link href={`/${city.id}/notifications?step=2&body=${body.id}`} className="inline-flex items-center gap-1 hover:underline">
                                        <Bell className="h-3.5 w-3.5" aria-hidden />
                                        {t('follow')}
                                    </Link>
                                </>
                            )}
                        </>
                    )}
                />

                <div className={cn("mt-8", TWO_COLUMN_GRID_NARROW_RAIL)}>
                    <Tabs defaultValue="meetings" className="min-w-0">
                        <TabsList className="h-auto w-full justify-start gap-6 overflow-x-visible rounded-none border-b border-border bg-transparent p-0">
                            <TabsTrigger value="meetings" className={underlineTabClass}>
                                {t('tabMeetings')}
                                <span className="ml-1.5 font-normal text-muted-foreground">({meetings.length})</span>
                            </TabsTrigger>
                            <TabsTrigger value="members" className={underlineTabClass}>
                                {t('tabMembers')}
                                <span className="ml-1.5 font-normal text-muted-foreground">({members.length})</span>
                            </TabsTrigger>
                            {canEdit && (
                                <TabsTrigger value="admin" className={underlineTabClass}>
                                    {t('tabAdmin')}
                                </TabsTrigger>
                            )}
                        </TabsList>
                        <TabsContent value="meetings" className="mt-6">
                            <List
                                state={meetingsState}
                                editable={canEdit}
                                ItemComponent={MeetingCardV2}
                                itemProps={{ cityTimezone: city.timezone, now }}
                                FormComponent={AddMeetingForm}
                                formProps={{ cityId: city.id, realm: city.realm, authorityType: city.authorityType, timezone: city.timezone, allowedBodyIds: [body.id] }}
                                t={tMeetings}
                                showCount
                                smColumns={1}
                                mdColumns={2}
                                lgColumns={2}
                            />
                            {capped && (
                                <p className="mt-4 text-sm text-muted-foreground">
                                    {t('latestOnly', { count: cappedAt })}{' '}
                                    <Link href={meetingsTabHrefForBody(city, body, tCommon)} className="underline hover:text-foreground">
                                        {t('allMeetings')}
                                    </Link>
                                </p>
                            )}
                        </TabsContent>
                        <TabsContent value="members" className="mt-6">
                            <BodyMembersTab
                                canEditImage={!isYouthCouncil(body)}
                                cityId={city.id}
                                roleCity={city}
                                bodyId={body.id}
                                people={people}
                                members={members}
                                canEdit={canEdit}
                                canStartNewTerm={mayStartNewTerm(body)}
                                formBodies={formBodies}
                                parties={parties}
                            />
                        </TabsContent>
                        {canEdit && (
                            <TabsContent value="admin" className="mt-6 space-y-8">
                                {contacts && <BodyContactsForm cityId={city.id} authorityType={city.authorityType} bodyId={body.id} contacts={contacts} secondary={isSecondaryBody(body)} />}
                                <BodyAdminsCard cityId={city.id} authorityType={city.authorityType} bodyId={body.id} canRemoveLast={canEditCity} />
                                <BodyClaimLinksCard cityId={city.id} authorityType={city.authorityType} bodyId={body.id} />
                                <BodyEmbedCard cityId={city.id} bodyId={body.id} />
                            </TabsContent>
                        )}
                    </Tabs>

                    <aside className="space-y-4">
                        <RailCard title={t('aboutTitle')}>
                            <p className="text-sm text-muted-foreground">
                                {isSecondaryBody(body) ? t(authorityKey('aboutSecondary', city), { type: typeLabel }) : t(authorityKey('aboutPrimary', city), { type: typeLabel })}
                            </p>
                        </RailCard>
                    </aside>
                </div>
            </div>
        </div>
    );
}
