import { cityIdSchema } from '@/lib/zod-schemas/city';
import { cityIdFromText, cityIdWhileTyping } from '../cityId';

describe('cityIdWhileTyping', () => {
    it.each([
        ['test-', 'test-'],
        ['test-i', 'test-i'],
        ['test ', 'test-'],
        ['test--', 'test-'],
        ['-', ''],
        ['Test-Ipeiros', 'test-ipeiros'],
        ['test2', 'test'],
        ['τεστ', ''],
    ])('keeps what a person types in %j as %j', (typed, id) => {
        expect(cityIdWhileTyping(typed)).toBe(id);
    });

    it('lets a person type an id with a dash, one key at a time', () => {
        let id = '';
        for (const key of 'test-ipeiros') id = cityIdWhileTyping(id + key);
        expect(id).toBe('test-ipeiros');
    });
});

describe('cityIdFromText', () => {
    it.each([
        ['Cape Town', 'cape-town'],
        ['  Prague   Six ', 'prague-six'],
        ['test-', 'test'],
        ['-test', 'test'],
        ['Saint-Denis 93', 'saint-denis'],
        ['Κεντρική Μακεδονία', ''],
    ])('gives the id of %j as %j', (text, id) => {
        expect(cityIdFromText(text)).toBe(id);
    });

    it('gives an id that the schema accepts', () => {
        expect(cityIdSchema.safeParse(cityIdFromText('Cape Town')).success).toBe(true);
    });
});
