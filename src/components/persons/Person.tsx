"use client";
import { useLocale, useTranslations } from 'next-intl';
import { captureEvent } from '@/lib/analytics/capture';
import { City, Party, Topic } from '@prisma/client';
import type { PublicAdministrativeBody } from '@/lib/db/types';
import { Button } from '../ui/button';
import FormSheet from '../FormSheet';
import PersonForm from './PersonForm';
import { toast } from '@/hooks/use-toast';
import { useRouter } from 'next/navigation';
import { ExternalLink, FileText, Star, Landmark, ChevronDown } from "lucide-react";
import { useState, useEffect, useMemo } from 'react';
import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Link } from '@/i18n/routing';
import { Statistics } from "@/lib/statistics";
import { getLatestContributionsForSpeaker } from '@/lib/db/contributions';
import { ContributionForPerson } from '@/lib/db/types';
import { ContributionCard, ContributionCardSkeleton } from '@/components/meetings/subject/ContributionCard';
import { isUserAuthorizedToEdit } from '@/lib/actions/auth';
import { motion } from 'framer-motion';
import { ImageOrInitials } from '@/components/ImageOrInitials';
import { PersonWithRelations } from '@/lib/db/people';
import { cn, filterActiveRoles, filterInactiveRoles, formatDateRange, getPartyFromRoles, getRoleText } from '@/lib/utils';
import { getIndependentMemberLabel, isIndependentCouncilMember, isMayorRole, type RoleTitles } from '@/lib/utils/roles';
import { TIER_PARAM } from '@/lib/utils/bodyTier';
import { useRoleTitles } from '@/hooks/useRoleTitles';
import { TWO_COLUMN_GRID_NARROW_RAIL } from '@/components/ui/surface-card';
import { TopicFilter } from '@/components/TopicFilter';
import { RoleWithRelations } from '@/lib/db/types';
import { useSession } from 'next-auth/react';
import { ConfirmDeleteDialog } from '@/components/ui/confirm-delete-dialog';
import { DebugMetadataButton } from '../ui/debug-metadata-button';
import { AdminStrip, AdminToolButton, adminToolClass } from '@/components/admin/AdminStrip';
import { RailCard, RailMeterRow } from '@/components/ui/rail-card';
import { EntityHeader } from '@/components/EntityHeader';
import { FactDot } from '@/components/ui/fact-dot';
import { ContributionsHead } from '@/components/ContributionsHead';
import Icon from '@/components/icon';
import { getLocalizedName } from '@/lib/formatters/name';
import { topicStyle } from '@/lib/topicStyle';
import { topicSurfaceStyle } from '@/components/TopicPill';
import { meetingLabel } from '@/lib/meetingName';

// A role name can be a full sentence (a deputy mayor's portfolio), so the chip
// grows with the text instead of a fixed height that lets the text spill over
// the rows below. One line still measures 24px: 2px border, 8px padding, 14px line.
const headerChipClass = 'inline-flex items-start gap-1.5 rounded-[12px] border px-2.5 py-1 text-[11.5px] font-bold leading-[14px]';

export default function PersonC({ city, person, parties, administrativeBodies, statistics, contributionTopics, editableBodyIds, canEditImage }: {
    city: City,
    person: PersonWithRelations,
    parties: Party[],
    administrativeBodies: PublicAdministrativeBody[],
    statistics: Statistics,
    contributionTopics: Topic[],
    /**
     * The bodies the viewer may give roles on: absent for a city admin, the
     * admin's bodies for a body admin, empty for a person who claimed their
     * own page and edits name and photo only.
     */
    editableBodyIds?: string[],
    /** Whether the viewer may set the photo (see lib/db/personImage.ts). */
    canEditImage: boolean,
}) {
    const t = useTranslations('Person');
    const tCommon = useTranslations('Common');
    const tCity = useTranslations('City');
    const router = useRouter();
    const [searchQuery, setSearchQuery] = useState("");
    const [contributions, setContributions] = useState<ContributionForPerson[]>([]);
    const [page, setPage] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    // The identity band's fact: the career-wide total, untouched by the list's
    // topic filter — totalCount tracks whatever the list currently shows.
    const [careerCount, setCareerCount] = useState(0);
    const [canEdit, setCanEdit] = useState(false);
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
    const [isLoadingContributions, setIsLoadingContributions] = useState(false);
    const { data: session } = useSession();
    const isSuperAdmin = session?.user?.isSuperAdmin ?? false;
    const locale = useLocale();
    const roleTitles = useRoleTitles(city);
    const activeRoles = filterActiveRoles(person.roles as RoleWithRelations[]);
    const personParty = getPartyFromRoles(person.roles);
    const speakingMinutes = Math.round((statistics?.speakingSeconds ?? 0) / 60);
    // filterInactiveRoles means "not active now", which also matches a term that
    // has not started yet. A future term is not a past one.
    const pastRoles = filterInactiveRoles(person.roles as RoleWithRelations[])
        .filter(role => !role.startDate || new Date(role.startDate) <= new Date());
    const topTopics = useMemo(
        () => (statistics?.topics ?? [])
            .filter(stat => stat.speakingSeconds > 0)
            .sort((a, b) => b.speakingSeconds - a.speakingSeconds)
            .slice(0, 5),
        [statistics],
    );

    // Topic chips reflect the actual contributions list (already sorted server-side).
    const relevantTopics = contributionTopics;

    const isIndependent = useMemo(() => isIndependentCouncilMember(person.roles), [person.roles]);

    useEffect(() => {
        const checkEditPermissions = async () => {
            const hasPermission = await isUserAuthorizedToEdit({ personId: person.id });
            setCanEdit(hasPermission);
        };
        checkEditPermissions();
    }, [person.id]);

    useEffect(() => {
        const fetchLatestContributions = async () => {
            try {
                setIsLoadingContributions(true);
                setContributions([]);
                const { results, total } = await getLatestContributionsForSpeaker(
                    person.id,
                    1,
                    5,
                    selectedTopicId,
                );
                setContributions(results);
                setTotalCount(total);
                if (!selectedTopicId) setCareerCount(total);
                setPage(1);
            } catch (error) {
                console.error('Error fetching contributions:', error);
            } finally {
                setIsLoadingContributions(false);
            }
        };
        fetchLatestContributions();
    }, [person.id, selectedTopicId]);

    useEffect(() => {
        const loadMoreContributions = async () => {
            if (page === 1) return;
            try {
                setIsLoadingContributions(true);
                const { results } = await getLatestContributionsForSpeaker(
                    person.id,
                    page,
                    5,
                    selectedTopicId,
                );
                setContributions(prev => [...prev, ...results]);
            } catch (error) {
                console.error('Error loading more contributions:', error);
            } finally {
                setIsLoadingContributions(false);
            }
        };
        loadMoreContributions();
    }, [person.id, page, selectedTopicId]);

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault();
        captureEvent('profile_search', { page: 'person', query_length: searchQuery.length, city_id: city.id });
        const params = new URLSearchParams();
        params.set('query', searchQuery);
        params.set('personId', person.id);
        // The search covers the person in every tier, as the page of the person does.
        params.set(TIER_PARAM, 'all');
        router.push(`/search?${params.toString()}`);
    };

    const onDelete = async () => {
        try {
            const response = await fetch(`/api/cities/${city.id}/people/${person.id}`, {
                method: 'DELETE',
            });

            if (response.ok) {
                toast({
                    title: t('personDeleted', { name: person.name }),
                });
                setConfirmingDelete(false);
                router.push(`/${city.id}`);
            } else {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Failed to delete person');
            }
        } catch (error) {
            console.error('Error deleting person:', error);
            toast({
                title: error instanceof Error ? error.message : 'An unexpected error occurred',
                variant: 'destructive'
            });
        }
    }

    // Handler for topic selection
    const handleTopicSelect = (topicId: string | null) => {
        captureEvent('profile_filter', { page: 'person', kind: 'topic', value_id: topicId, active: topicId !== null, city_id: city.id });
        setSelectedTopicId(topicId);
    };

    return (
        <div className="min-h-screen bg-background">
            <div className="container mx-auto px-4 py-4 sm:py-6 lg:py-8 space-y-6 sm:space-y-8">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5 }}
                    className="space-y-6 sm:space-y-8"
                >
                    {/* Breadcrumb */}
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
                                    <Link href={`/${city.id}`}>{city.name}</Link>
                                </BreadcrumbLink>
                            </BreadcrumbItem>
                            <BreadcrumbSeparator />
                            <BreadcrumbItem>
                                <BreadcrumbLink asChild>
                                    <Link href={`/${city.id}/people`}>{tCity('people')}</Link>
                                </BreadcrumbLink>
                            </BreadcrumbItem>
                            <BreadcrumbSeparator />
                            <BreadcrumbItem>
                                <BreadcrumbLink href={`/${city.id}/persons/${person.id}`}>{person.name}</BreadcrumbLink>
                            </BreadcrumbItem>
                        </BreadcrumbList>
                    </Breadcrumb>

                    {/* Identity band: the party-ringed face beside the name, the roles as
                        the app's chip language, and a line of countable facts — the old hero
                        said nothing a reader could compare. Admin controls live in the
                        hazard-striped corner every back-of-house control now uses. */}
                    <EntityHeader
                        avatar={(
                            <span className="block h-[84px] w-[84px] shrink-0">
                            <ImageOrInitials
                                imageUrl={person.image}
                                name={person.name}
                                color={personParty?.colorHex}
                                width={84}
                                height={84}
                            />
                        </span>
                        )}
                        name={person.name}
                        badges={(
                            <>
                            {activeRoles.map(role => {
                                if (role.partyId && role.party) {
                                    return (
                                        <Link
                                            key={role.id}
                                            href={`/${city.id}/parties/${role.partyId}`}
                                            onClick={() => captureEvent('party_opened', { surface: 'person_chip', city_id: city.id, party_id: role.partyId })}
                                            className={cn(headerChipClass, 'hover:no-underline')}
                                            style={topicSurfaceStyle(role.party.colorHex)}
                                        >
                                            {role.isHead && <Star className="mt-px h-3 w-3 shrink-0" aria-hidden />}
                                            {getLocalizedName(role.party, locale)}
                                            {role.isHead && ` · ${t('partyLeaderShort')}`}
                                        </Link>
                                    );
                                }
                                return (
                                    <span
                                        key={role.id}
                                        className={cn(headerChipClass, 'border-transparent bg-muted text-muted-foreground')}
                                    >
                                        {isMayorRole(role)
                                            ? <Star className="mt-px h-3 w-3 shrink-0 text-orange-deep" aria-hidden />
                                            : <Landmark className="mt-px h-3 w-3 shrink-0" aria-hidden />}
                                        {getRoleText(role, roleTitles)}
                                    </span>
                                );
                            })}
                            {isIndependent && (
                                <span className="text-sm italic text-muted-foreground">{getIndependentMemberLabel(roleTitles)}</span>
                            )}
                            </>
                        )}
                        facts={(
                            <>
                            {careerCount > 0 && <span>{t('statementsFact', { count: careerCount })}</span>}
                            {careerCount > 0 && speakingMinutes > 0 && <FactDot />}
                            {speakingMinutes > 0 && <span>{t('speakingFact', { minutes: speakingMinutes })}</span>}
                            {person.profileUrl && (
                                <>
                                    {(careerCount > 0 || speakingMinutes > 0) && <FactDot />}
                                    <a
                                        href={person.profileUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                                    >
                                        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                                        {t('biography')}
                                    </a>
                                </>
                            )}
                            </>
                        )}
                        admin={(canEdit || isSuperAdmin) && (
                        <AdminStrip className="shrink-0 self-start">
                            {canEdit && (
                                <>
                                    <FormSheet
                                        FormComponent={PersonForm}
                                        formProps={editableBodyIds
                                            ? {
                                                person,
                                                cityId: person.cityId,
                                                authorityType: city.authorityType,
                                                parties: [],
                                                administrativeBodies: administrativeBodies.filter(body => editableBodyIds.includes(body.id)),
                                                canEditRoles: editableBodyIds.length > 0,
                                                roleTypes: ['administrativeBody' as const],
                                                canEditImage,
                                            }
                                            : { person, cityId: person.cityId, authorityType: city.authorityType, parties, administrativeBodies, canEditImage }}
                                        title={t('editPerson')}
                                        type="edit"
                                        triggerVariant="ghost"
                                        triggerSize="sm"
                                        triggerClassName={adminToolClass}
                                    />
                                    {isSuperAdmin && (
                                        <>
                                            <AdminToolButton destructive onClick={() => setConfirmingDelete(true)}>
                                                {t('deletePerson')}
                                            </AdminToolButton>
                                            <ConfirmDeleteDialog
                                                open={confirmingDelete}
                                                onOpenChange={setConfirmingDelete}
                                                title={t('deletePerson')}
                                                description={t('deletePersonConfirm')}
                                                itemName={person.name}
                                                onConfirm={onDelete}
                                            />
                                        </>
                                    )}
                                </>
                            )}
                            {isSuperAdmin && (
                                <DebugMetadataButton data={person} title="Person Metadata" tooltip="View person metadata" />
                            )}
                        </AdminStrip>
                        )}
                    />

                    <div className={TWO_COLUMN_GRID_NARROW_RAIL}>
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.4 }}
                        className="relative min-w-0"
                    >
                        <ContributionsHead
                            className="mb-3"
                            title={t('recentContributions')}
                            count={totalCount}
                            placeholder={tCommon('search')}
                            searchValue={searchQuery}
                            onSearchChange={setSearchQuery}
                            onSearchSubmit={handleSearch}
                        />

                        {relevantTopics.length > 0 && (
                            <TopicFilter 
                                topics={relevantTopics}
                                selectedTopicId={selectedTopicId}
                                onSelectTopic={handleTopicSelect}
                            />
                        )}

                        {isLoadingContributions && contributions.length === 0 ? (
                            <div className="space-y-3 sm:space-y-4" aria-busy>
                                {[0, 1, 2].map(i => <ContributionCardSkeleton key={i} />)}
                            </div>
                        ) : (
                            <div className="space-y-3 sm:space-y-4">
                                {contributions.map((contribution, index) => (
                                    <motion.div
                                        key={contribution.id}
                                        initial={{ opacity: 0, y: 20 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ delay: 0.1 * index }}
                                    >
                                        <ContributionCard
                                            roleCity={city}
                                            contribution={contribution}
                                            subjectId={contribution.subject.id}
                                            meeting={{
                                                id: contribution.subject.councilMeetingId,
                                                cityId: contribution.subject.cityId,
                                                released: contribution.subject.councilMeeting.released,
                                            }}
                                            speaker={contribution.speaker}
                                            speakerUnverified={!contribution.transcriptReviewed}
                                            contextHeader={{
                                                // The card prints the date next to it.
                                                meetingName: meetingLabel(contribution.subject.councilMeeting, locale, city.timezone, { date: false }),
                                                adminBodyName: contribution.subject.councilMeeting.administrativeBody?.name ?? null,
                                                meetingDate: contribution.subject.councilMeeting.dateTime,
                                                subjectName: contribution.subject.name,
                                                agendaItemIndex: contribution.subject.agendaItemIndex,
                                                nonAgendaReason: contribution.subject.nonAgendaReason,
                                                withdrawnOrNoDecisionSetByOffice: contribution.subject.withdrawnOrNoDecisionSetByOffice,
                                                withdrawn: contribution.subject.withdrawn,
                                                topic: contribution.subject.topic
                                                    ? {
                                                        name: contribution.subject.topic.name,
                                                        colorHex: contribution.subject.topic.colorHex,
                                                        icon: contribution.subject.topic.icon,
                                                    }
                                                    : null,
                                            }}
                                            showPlayButton={false}
                                            showSpeaker={false}
                                            disableSpeakerNavigation
                                            sourcePage="person"
                                        />
                                    </motion.div>
                                ))}

                                {contributions.length === 0 && !isLoadingContributions && (
                                    <div className="flex flex-col items-center justify-center py-12 px-4 border rounded-lg bg-card/50">
                                        <FileText className="w-8 h-8 sm:w-12 sm:h-12 text-muted-foreground mb-4" />
                                        <div className="text-muted-foreground text-center space-y-2">
                                            <p className="text-sm sm:text-base">{t('noSegmentsFound')}</p>
                                            <p className="text-xs sm:text-sm max-w-md mx-auto">{t('tryDifferentFilter')}</p>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {isLoadingContributions && contributions.length > 0 && (
                            <div className="flex justify-center items-center py-4">
                                <div className="h-6 w-6 sm:h-8 sm:w-8 animate-spin rounded-full border-4 border-primary border-t-transparent"></div>
                            </div>
                        )}

                        {!isLoadingContributions && contributions.length < totalCount && (
                            <Button
                                onClick={() => {
                                    captureEvent('profile_load_more', { page: 'person', next_page: page + 1, city_id: city.id });
                                    setPage(prevPage => prevPage + 1);
                                }}
                                variant="outline"
                                className="mt-6 w-full sm:w-auto"
                                disabled={isLoadingContributions}
                            >
                                {isLoadingContributions ? (
                                    <>
                                        <div className="h-4 w-4 mr-2 animate-spin rounded-full border-2 border-current border-t-transparent"></div>
                                        {t('loading')}
                                    </>
                                ) : t('loadMore')}
                            </Button>
                        )}
                    </motion.div>

                    {/* The rail answers the two questions the old page buried: what is
                        this person's seat, and what do they actually talk about. The
                        topic bars use the real per-topic speaking time from statistics —
                        each bar is scaled against the person's own top topic. */}
                    <aside className="min-w-0 space-y-4 lg:pt-13">
                        <RailCard title={t('rolesCard')}>
                            <ul className="space-y-2.5">
                                {activeRoles.map(role => <RoleRow key={role.id} role={role} roleTitles={roleTitles} tCommon={tCommon} />)}
                                {activeRoles.length === 0 && (
                                    <li className="text-sm text-muted-foreground">
                                        {isIndependent ? getIndependentMemberLabel(roleTitles) : '—'}
                                    </li>
                                )}
                            </ul>
                            {pastRoles.length > 0 && (
                                <details className="group mt-3 border-t border-border pt-3">
                                    <summary className="cursor-pointer list-none text-[12.5px] font-semibold text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                                        {t('pastTerms', { count: pastRoles.length })}
                                        <ChevronDown className="ml-1 inline h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
                                    </summary>
                                    <ul className="mt-2.5 space-y-2.5 opacity-70">
                                        {pastRoles.map(role => <RoleRow key={role.id} role={role} roleTitles={roleTitles} tCommon={tCommon} />)}
                                    </ul>
                                </details>
                            )}
                        </RailCard>

                        {topTopics.length > 0 && (
                            <RailCard title={t('topTopicsCard')}>
                                <ul className="space-y-3">
                                    {topTopics.map(({ item: topic, speakingSeconds }) => (
                                        <RailMeterRow
                                            key={topic.id}
                                            icon={(
                                                <span className="flex shrink-0" aria-hidden>
                                                    <Icon name={topic.icon ?? 'tag'} size={14} color={topicStyle(topic.colorHex).icon} />
                                                </span>
                                            )}
                                            label={getLocalizedName(topic, locale)}
                                            value={`${Math.max(1, Math.round(speakingSeconds / 60))}′`}
                                            ratio={speakingSeconds / topTopics[0].speakingSeconds}
                                            color={topic.colorHex}
                                        />
                                    ))}
                                </ul>
                            </RailCard>
                        )}
                    </aside>
                    </div>
                </motion.div>
            </div>
        </div>
    );
}

/**
 * One row of the roles rail: a glyph for the arena the role lives in — the
 * orange star for leading the city, the party's colour dot, a landmark for an
 * administrative body — then the same label the site's role badges render,
 * with the term's dates underneath.
 *
 * Two translators: the label is `Person` copy, the date range is `Common` copy —
 * `from` and `until` exist in no other namespace.
 */
function RoleRow({ role, roleTitles, tCommon }: {
    role: RoleWithRelations;
    roleTitles: RoleTitles;
    tCommon: ReturnType<typeof useTranslations>;
}) {
    const dates = formatDateRange(
        role.startDate ? new Date(role.startDate) : null,
        role.endDate ? new Date(role.endDate) : null,
        tCommon,
    );
    return (
        <li className="flex items-start gap-2">
            {role.party ? (
                <span
                    className="mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: role.party.colorHex }}
                    aria-hidden
                />
            ) : isMayorRole(role) ? (
                <Star className="mt-[3px] h-3.5 w-3.5 shrink-0 text-orange-deep" aria-hidden />
            ) : (
                <Landmark className="mt-[3px] h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-semibold leading-snug">{getRoleText(role, roleTitles)}</span>
                {dates && <span className="block text-[11.5px] text-muted-foreground">{dates}</span>}
            </span>
        </li>
    );
}
