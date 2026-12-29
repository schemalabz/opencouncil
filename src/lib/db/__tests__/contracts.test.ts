/** @jest-environment node */

const mockOfferFindMany = jest.fn();

jest.mock('../prisma', () => ({
    __esModule: true,
    default: { offer: { findMany: (...args: unknown[]) => mockOfferFindMany(...args) } },
}));

import { getContracts } from '../contracts';

describe('getContracts', () => {
    const signed = { OR: [{ agreed: true }, { adam: { not: null } }] };

    beforeEach(() => mockOfferFindMany.mockReset().mockResolvedValue([
        { id: 'signed', agreed: false, adam: '26SYMV000000001' },
        { id: 'empty-adam', agreed: false, adam: '' },
    ]));

    it.each([
        ['every city', undefined, signed],
        ['one city', 'sample-city', { cityId: 'sample-city', ...signed }],
    ])('reads the signed offers of %s, and leaves out an empty ΑΔΑΜ', async (_case, cityId, where) => {
        expect((await getContracts(cityId)).map(({ id }) => id)).toEqual(['signed']);
        expect(mockOfferFindMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    });
});
