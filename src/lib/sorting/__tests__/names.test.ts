import { compareNames } from '@/lib/sorting/names';

describe('compareNames', () => {
    it('puts Greek before Latin, whatever the default locale of the machine is', () => {
        // A bare localeCompare gives the opposite order on a server in English.
        expect(['Open bus στην πόλη', 'Θέμα 26 ημερήσιας διάταξης'].sort(compareNames))
            .toEqual(['Θέμα 26 ημερήσιας διάταξης', 'Open bus στην πόλη']);
    });
});
