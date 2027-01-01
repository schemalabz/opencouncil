import { redactTask } from './redactTask';

const transcribe = {
    id: 't1',
    type: 'transcribe',
    requestBody: JSON.stringify({
        youtubeUrl: 'https://youtube.com/watch?v=x',
        voiceprints: [{ personId: 'p1', voiceprint: 'AAAA' }, { personId: 'p2', voiceprint: 'BBBB' }],
        callbackUrl: 'https://opencouncil.gr/api/cities/athens/meetings/m1/taskStatuses/t1?token=secret',
    }),
    responseBody: null,
};
const request = (task: { requestBody: string }) => JSON.parse(task.requestBody);

describe('redactTask', () => {
    it('removes the callback token for every reader', () => {
        for (const voiceprints of [true, false]) {
            expect(request(redactTask(transcribe, { voiceprints })).callbackUrl).toBe('https://opencouncil.gr/api/cities/athens/meetings/m1/taskStatuses/t1');
        }
    });

    it('names the people of the request for a reader that may see them', () => {
        const out = request(redactTask(transcribe, { voiceprints: true }));
        expect(out.voiceprints).toEqual([{ personId: 'p1' }, { personId: 'p2' }]);
        expect(out.voiceprintCount).toBeUndefined();
    });

    it('gives any other reader the number of people', () => {
        const out = request(redactTask(transcribe, { voiceprints: false }));
        expect(out.voiceprints).toBeUndefined();
        expect(out.voiceprintCount).toBe(2);
        expect(out.youtubeUrl).toBe('https://youtube.com/watch?v=x');
    });

    it('keeps the audio and the duration of a generateVoiceprint result', () => {
        const task = { ...transcribe, type: 'generateVoiceprint', responseBody: JSON.stringify({ audioUrl: 'https://cdn/a.mp3', voiceprint: 'AAAA', duration: 30 }) };
        expect(JSON.parse(redactTask(task, { voiceprints: true }).responseBody!)).toEqual({ audioUrl: 'https://cdn/a.mp3', duration: 30 });
    });

    it('keeps the result of any other task, and the other columns', () => {
        const task = { ...transcribe, type: 'summarize', responseBody: '{ "subjects": [] }' };
        expect(redactTask(task, { voiceprints: true })).toMatchObject({ id: 't1', type: 'summarize', responseBody: '{ "subjects": [] }' });
        expect(redactTask(transcribe, { voiceprints: true }).responseBody).toBeNull();
    });

    it('returns a body that is not a JSON object as it is', () => {
        for (const body of ['not json', '[1,2]']) {
            const task = { type: 'generateVoiceprint', requestBody: body, responseBody: body };
            expect(redactTask(task, { voiceprints: false })).toEqual(task);
        }
    });
});
