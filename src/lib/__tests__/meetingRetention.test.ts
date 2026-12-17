import { retentionCutoff, playbackForMeeting } from '../meetingRetention';

const now = new Date('2028-02-29T15:00:00Z');

it('keeps the exact anniversary and clamps leap days to February 28', () => {
    const dateTime = new Date('2027-02-28T15:00:00Z');
    expect(retentionCutoff(now)).toEqual(dateTime);
    expect(playbackForMeeting({ dateTime, muxPlaybackId: 'recent' }, now)).toBe('recent');
    expect(playbackForMeeting({ dateTime: new Date(+dateTime - 1), muxPlaybackId: 'old' }, now)).toBeNull();
});
