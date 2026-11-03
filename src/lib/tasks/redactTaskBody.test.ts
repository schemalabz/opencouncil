import { redactTaskBody } from './redactTaskBody';

const body = JSON.stringify({
    youtubeUrl: 'https://youtube.com/watch?v=x',
    voiceprints: [{ personId: 'p1', voiceprint: 'AAAA' }, { personId: 'p2', voiceprint: 'BBBB' }],
    callbackUrl: 'https://opencouncil.gr/api/cities/athens/meetings/m1/taskStatuses/t1?token=secret',
});

describe('redactTaskBody', () => {
    it('removes the callback token for every reader', () => {
        for (const voiceprints of [true, false]) {
            const out = JSON.parse(redactTaskBody(body, { voiceprints }));
            expect(out.callbackUrl).toBe('https://opencouncil.gr/api/cities/athens/meetings/m1/taskStatuses/t1');
        }
    });

    it('keeps the voiceprints for a reader that may see them', () => {
        const out = JSON.parse(redactTaskBody(body, { voiceprints: true }));
        expect(out.voiceprints).toHaveLength(2);
        expect(out.voiceprintCount).toBeUndefined();
    });

    it('replaces the voiceprints with their count for any other reader', () => {
        const out = JSON.parse(redactTaskBody(body, { voiceprints: false }));
        expect(out.voiceprints).toBeUndefined();
        expect(out.voiceprintCount).toBe(2);
        expect(out.youtubeUrl).toBe('https://youtube.com/watch?v=x');
    });

    it('returns a body that is not a JSON object as it is', () => {
        expect(redactTaskBody('not json', { voiceprints: false })).toBe('not json');
        expect(redactTaskBody('[1,2]', { voiceprints: false })).toBe('[1,2]');
    });
});
