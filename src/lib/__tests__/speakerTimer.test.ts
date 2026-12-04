import { presetForKeyCode, readSpeakerTimer } from '../speakerTimer';

describe('presetForKeyCode', () => {
    it('maps the digit keys of a preset, on the top row and the keypad', () => {
        expect(presetForKeyCode('Digit1')).toBe(1);
        expect(presetForKeyCode('Numpad5')).toBe(5);
    });

    it('ignores digits without a preset and other keys', () => {
        expect(presetForKeyCode('Digit0')).toBeNull();
        expect(presetForKeyCode('Digit7')).toBeNull();
        expect(presetForKeyCode('KeyR')).toBeNull();
    });
});

describe('readSpeakerTimer', () => {
    it('shows the full countdown before the speaker starts', () => {
        expect(readSpeakerTimer(0, 180)).toEqual({ seconds: 180, warning: false });
    });

    it('turns red in the last 30 seconds of a countdown', () => {
        expect(readSpeakerTimer(149, 180)).toEqual({ seconds: 31, warning: false });
        expect(readSpeakerTimer(150, 180)).toEqual({ seconds: 30, warning: true });
    });

    it('shows 00:00, then the total speaking time in red', () => {
        expect(readSpeakerTimer(180, 180)).toEqual({ seconds: 0, warning: true });
        expect(readSpeakerTimer(181, 180)).toEqual({ seconds: 180, warning: true });
        expect(readSpeakerTimer(195, 180)).toEqual({ seconds: 194, warning: true });
    });

    it('counts up without a countdown, never red', () => {
        expect(readSpeakerTimer(0, null)).toEqual({ seconds: 0, warning: false });
        expect(readSpeakerTimer(900, null)).toEqual({ seconds: 900, warning: false });
    });
});
