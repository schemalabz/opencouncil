"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useState, useMemo, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Search, Send, UserCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { CouncilMeetingWithAdminBodyAndSubjects } from "@/lib/db/meetings";
import { MeetingDecisionCounts } from "@/lib/db/decisions";
import type { MeetingSentDocuments } from "@/lib/db/types";
import { BadgePicker, BadgePickerOption } from "@/components/ui/badge-picker";
import { ExpandableMeetingRow } from "./ExpandableMeetingRow";
import { BulkExportActions } from "./BulkExportActions";
import { BulkPollDecisionsAction } from "./BulkPollDecisionsAction";
import { StatsCard, StatsCardItem } from "@/components/ui/stats-card";
import { meetingLabel } from '@/lib/meetingName';
import { DEFAULT_TIMEZONE } from '@/lib/formatters/time';

const percentOf = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

interface MeetingsProps {
    meetings: CouncilMeetingWithAdminBodyAndSubjects[];
    currentCityName: string;
    selectedCityId: string;
    /** The base URL of the city's realm domain, where the meeting pages live. */
    citySiteUrl: string;
    decisionCounts: MeetingDecisionCounts;
    sentDocuments: MeetingSentDocuments;
    cityHasDiavgeiaUid: boolean;
}

export default function Meetings({ meetings, currentCityName, selectedCityId, citySiteUrl, decisionCounts, sentDocuments, cityHasDiavgeiaUid }: MeetingsProps) {
    const tCommon = useTranslations('Common');
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedAdminBodyId, setSelectedAdminBodyId] = useState<string | null>(null);
    const [selectedMeetingIds, setSelectedMeetingIds] = useState<Set<string>>(new Set());

    // Reset selection when city changes
    useEffect(() => {
        setSelectedMeetingIds(new Set());
        setSelectedAdminBodyId(null);
        setSearchQuery("");
    }, [selectedCityId]);

    // Get unique administrative bodies from meetings as BadgePicker options
    const adminBodyOptions = useMemo(() => {
        const bodies = meetings
            .map(meeting => meeting.administrativeBody)
            .filter((body): body is NonNullable<typeof body> =>
                body !== null && body !== undefined
            )
            .filter((body, index, self) =>
                self.findIndex(b => b.id === body.id) === index
            );
        return bodies.map(body => ({
            value: body.id,
            label: body.name
        } satisfies BadgePickerOption<string>));
    }, [meetings]);

    // Filter meetings based on search and administrative body
    const filteredMeetings = useMemo(() => {
        let filtered = meetings;

        // Filter by search query
        if (searchQuery) {
            filtered = filtered.filter(meeting =>
                meetingLabel(meeting, 'el', DEFAULT_TIMEZONE).toLowerCase().includes(searchQuery.toLowerCase()) ||
                meeting.administrativeBody?.name.toLowerCase().includes(searchQuery.toLowerCase())
            );
        }

        // Filter by administrative body
        if (selectedAdminBodyId) {
            filtered = filtered.filter(meeting => 
                meeting.administrativeBody?.id === selectedAdminBodyId
            );
        }

        return filtered;
    }, [meetings, searchQuery, selectedAdminBodyId]);

    const handleSelectAll = (checked: boolean) => {
        if (checked) {
            setSelectedMeetingIds(new Set(filteredMeetings.map(m => m.id)));
        } else {
            setSelectedMeetingIds(new Set());
        }
    };

    const handleSelectMeeting = (meetingId: string, checked: boolean) => {
        const newSelection = new Set(selectedMeetingIds);
        if (checked) {
            newSelection.add(meetingId);
        } else {
            newSelection.delete(meetingId);
        }
        setSelectedMeetingIds(newSelection);
    };

    const stats = useMemo(
        () => ({
            totalMeetings: filteredMeetings.length,
            releasedMeetings: filteredMeetings.filter(meeting => meeting.released).length,
            meetingsWithContent: filteredMeetings.filter(meeting => 
                meeting.audioUrl || meeting.videoUrl || meeting.youtubeUrl
            ).length,
        }),
        [filteredMeetings],
    );

    const statsItems: StatsCardItem[] = useMemo(() => [
        {
            title: "Total meetings",
            value: stats.totalMeetings,
            description: "Total count of meetings",
        },
        {
            title: "Released",
            value: stats.releasedMeetings,
            percent: percentOf(stats.releasedMeetings, stats.totalMeetings),
            description: "Meetings that have been released",
        },
        {
            title: "With content",
            value: stats.meetingsWithContent,
            percent: percentOf(stats.meetingsWithContent, stats.totalMeetings),
            description: "Meetings with audio, video, or YouTube content",
        },
    ], [stats]);

    return (
        <>
            <div className='relative max-w-md'>
                <Search className='absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground' />
                <Input
                    placeholder="Search meetings..."
                    className='pl-9'
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                />
            </div>

            {/* Administrative Body Filter */}
            {adminBodyOptions.length > 1 && (
                <BadgePicker
                    options={adminBodyOptions}
                    selectedValues={selectedAdminBodyId ? [selectedAdminBodyId] : []}
                    onSelectionChange={(values) => setSelectedAdminBodyId(values.length > 0 ? values[0] : null)}
                    allLabel={tCommon('allBodies')}
                    collapsible={false}
                />
            )}

            {/* Statistics Cards */}
            <StatsCard items={statsItems} columns={3} />

            <Card>
                <CardHeader>
                    <CardTitle className='flex flex-wrap items-center justify-between gap-3'>
                        <span>Meetings</span>
                        <div className='flex flex-wrap items-center gap-3'>
                            <BulkExportActions
                                selectedMeetingIds={selectedMeetingIds}
                                meetings={filteredMeetings}
                                selectedCityId={selectedCityId}
                                onSelectAll={handleSelectAll}
                                isAllSelected={selectedMeetingIds.size === filteredMeetings.length && filteredMeetings.length > 0}
                                isPartiallySelected={selectedMeetingIds.size > 0 && selectedMeetingIds.size < filteredMeetings.length}
                            />
                            <BulkPollDecisionsAction
                                selectedMeetingIds={selectedMeetingIds}
                                meetings={filteredMeetings}
                                decisionCounts={decisionCounts}
                                selectedCityId={selectedCityId}
                                cityHasDiavgeiaUid={cityHasDiavgeiaUid}
                            />
                            <span className='text-muted-foreground text-sm'>{currentCityName}</span>
                        </div>
                    </CardTitle>
                </CardHeader>
                <CardContent>
                    {filteredMeetings.length === 0 ? (
                        <div className='text-center py-8 text-muted-foreground'>
                            {meetings.length === 0 ? 'No meetings found for this city' : 'No meetings match your search criteria'}
                        </div>
                    ) : (
                        <Table className="min-w-[56rem]">
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-12"></TableHead>
                                    <TableHead className="w-12"></TableHead>
                                    <TableHead>Meeting</TableHead>
                                    <TableHead className="w-44">Status</TableHead>
                                    <TableHead className="w-16 text-center">
                                        <TooltipProvider>
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <span className="inline-flex cursor-help"><UserCheck className="h-4 w-4" aria-label="Human review" /></span>
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                    <p className="max-w-xs">
                                                        Human Review Status - Shows whether the meeting transcript has been manually reviewed and corrected by a human.
                                                        Green checkmark indicates human review is complete.
                                                    </p>
                                                </TooltipContent>
                                            </Tooltip>
                                        </TooltipProvider>
                                    </TableHead>
                                    <TableHead className="w-16 text-center">
                                        <TooltipProvider>
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <span className="inline-flex cursor-help"><Send className="h-3.5 w-3.5" aria-label="Documents sent" /></span>
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                    <p className="max-w-xs">
                                                        Documents Sent - Shows which documents (transcript, minutes) have been emailed to the municipality. Hover a mark for the time and the recipients.
                                                    </p>
                                                </TooltipContent>
                                            </Tooltip>
                                        </TooltipProvider>
                                    </TableHead>
                                    <TableHead className="w-32">Subjects</TableHead>
                                    <TableHead className="w-28">Decisions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {filteredMeetings.map(meeting => (
                                    <ExpandableMeetingRow
                                        key={meeting.id}
                                        meeting={meeting}
                                        selectedCityId={selectedCityId}
                                        citySiteUrl={citySiteUrl}
                                        isSelected={selectedMeetingIds.has(meeting.id)}
                                        onSelect={(checked: boolean) => handleSelectMeeting(meeting.id, checked)}
                                        decisionCounts={decisionCounts[meeting.id]}
                                        sentDocuments={sentDocuments[meeting.id] ?? []}
                                    />
                                ))}
                            </TableBody>
                        </Table>
                    )}
                </CardContent>
            </Card>
        </>
    );
} 