import { render } from '@testing-library/react';
import { Video } from '../Video';

const mockMeeting = { id: 'm', dateTime: new Date('2000-01-01'), videoUrl: 'https://cdn/v.mp4',
    audioUrl: 'https://cdn/a.mp3', muxPlaybackId: 'still-present' };
jest.mock('../VideoProvider', () => ({
    useVideo: () => ({ meeting: mockMeeting, playerRef: { current: null }, currentTimeRef: { current: 0 } }),
}));
jest.mock('../CouncilMeetingDataContext', () => ({
    useCouncilMeetingData: () => ({ city: { timezone: 'UTC' }, meeting: mockMeeting }),
}));
jest.mock('../options/OptionsContext', () => ({ usePlaybackSpeed: () => ({ playbackSpeed: 1 }) }));
jest.mock('@/lib/meetingName', () => ({ meetingLabel: () => 'Meeting' }));
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('@mux/mux-video-react', () => () => { throw new Error('Unexpected Mux player'); });

it.each(['https://cdn/v.mp4', ''])('uses native playback before cleanup (%s)', videoUrl => {
    Object.assign(mockMeeting, { videoUrl: videoUrl || null });
    const { container } = render(<Video />);
    expect(container.querySelector('video')).toHaveAttribute('src', videoUrl || mockMeeting.audioUrl);
});
