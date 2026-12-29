import { cityOfGrant } from '../grantScope';

const NO_SCOPE = { city: null, administrativeBody: null, party: null, person: null };
const inChania = { cityId: 'chania', city: { name: 'Χανιά' } };
const chania = { id: 'chania', name: 'Χανιά' };

describe('cityOfGrant', () => {
    it.each([
        ['city', { city: chania }],
        ['body', { administrativeBody: inChania }],
        ['party', { party: inChania }],
        ['person', { person: inChania }],
    ])('gives the city of a %s grant', (_kind, scope) => {
        expect(cityOfGrant({ ...NO_SCOPE, ...scope })).toEqual(chania);
    });

    it('gives no city for a realm grant', () => {
        expect(cityOfGrant(NO_SCOPE)).toBeNull();
    });
});
