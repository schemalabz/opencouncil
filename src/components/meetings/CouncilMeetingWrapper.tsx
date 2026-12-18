"use client"

import { useState, useEffect, useMemo, createContext, useContext } from 'react'
import { useRouter } from 'next/navigation'
import { BarDataProvider } from '@/components/meetings/bar/BarDataContext';
import { BarHighlightProvider } from '@/components/meetings/bar/BarHighlightContext';
import { BarModeProvider } from '@/components/meetings/bar/PlaybackBar';
import { VideoProvider } from './VideoProvider'
import { TranscriptOptionsProvider } from './options/OptionsContext'
import { SpeakerIdentificationsProvider } from './SpeakerIdentificationsContext'
import { CouncilMeetingDataProvider } from './CouncilMeetingDataContext'
import { HighlightProvider } from './HighlightContext'
import { UtteranceExpansionProvider } from './subject/UtteranceExpansionContext'
import { MeetingData } from '@/lib/getMeetingData'
import { KeyboardShortcuts } from './KeyboardShortcuts'
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext'
import { EditingProvider } from './EditingContext'
import type { Right } from '@/lib/auth/rights'


type CouncilMeetingWrapperProps = {
    rights: Right[],
    canCreateHighlights: boolean,
    meetingData: MeetingData,
    children: React.ReactNode
}

const LayoutContext = createContext<{ isWide: boolean }>({ isWide: false });
export const useLayout = () => useContext(LayoutContext);

export default function CouncilMeetingWrapper({ meetingData, rights, canCreateHighlights, children }: CouncilMeetingWrapperProps) {
    const [isWide, setIsWide] = useState(false);
    const router = useRouter();
    const editsAllowed = rights.includes('admin');

    // On a return to the meeting (back, or a prefetched link) the client
    // router serves the layout from its cache, with the transcript as it was
    // before the reviewer's last edits. Only a reviewer can have such edits,
    // so only a reviewer pays for the second fetch.
    useEffect(() => {
        if (editsAllowed) router.refresh();
    }, [editsAllowed, router]);

    const memoizedUtterances = useMemo(() => {
        return meetingData.transcript.map((u) => u.utterances).flat()
    }, [meetingData.transcript]);

    const memoizedMeeting = useMemo(() => meetingData.meeting, [meetingData.meeting]);

    useEffect(() => {
        const checkSize = () => {
            setIsWide(window.innerWidth > window.innerHeight)
        }

        checkSize()
        window.addEventListener('resize', checkSize)

        return () => window.removeEventListener('resize', checkSize)
    }, [])

    return (
        <LayoutContext.Provider value={{ isWide }}>
            <CouncilMeetingDataProvider data={meetingData}>
                <TranscriptOptionsProvider rights={rights} canCreateHighlights={canCreateHighlights}>
                    <SpeakerIdentificationsProvider>
                    <VideoProvider meeting={memoizedMeeting} utterances={memoizedUtterances}>
                        <BarDataProvider>
                        <BarHighlightProvider>
                        <BarModeProvider>
                        <UtteranceExpansionProvider>
                            <HighlightProvider>
                                <KeyboardShortcutsProvider>
                                    <EditingProvider>
                                        <KeyboardShortcuts />
                                        {children}
                                    </EditingProvider>
                                </KeyboardShortcutsProvider>
                            </HighlightProvider>
                        </UtteranceExpansionProvider>
                        </BarModeProvider>
                        </BarHighlightProvider>
                        </BarDataProvider>
                    </VideoProvider>
                    </SpeakerIdentificationsProvider>
                </TranscriptOptionsProvider>
            </CouncilMeetingDataProvider>
        </LayoutContext.Provider>
    )
}
