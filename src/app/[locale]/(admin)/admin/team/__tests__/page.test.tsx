/** @jest-environment node */
import TeamAdminPage from '../page';
import { getAdminRealms } from '@/lib/auth';
import { getSuperAdmins } from '@/lib/db/meetingReviewers';

jest.mock('@/lib/auth', () => ({ getAdminRealms: jest.fn(), getCurrentUser: jest.fn().mockResolvedValue({ id: 'viewer' }) }));
jest.mock('@/lib/db/grants', () => ({ listGrants: jest.fn().mockResolvedValue([]), listGrantScopes: jest.fn().mockResolvedValue({}) }));
jest.mock('@/lib/db/meetingReviewers', () => ({ getSuperAdmins: jest.fn() }));
jest.mock('@/components/admin/team/TeamTable', () => ({ TeamTable: () => null }));

const zoe = { id: 'u8', name: 'Zoe', email: 'zoe@example.com' };

describe('the team page of the admin', () => {
    beforeEach(() => jest.mocked(getSuperAdmins).mockReset().mockResolvedValue([zoe]));

    it('gives a superadmin the superadmins', async () => {
        jest.mocked(getAdminRealms).mockResolvedValue(null);
        expect((await TeamAdminPage()).props).toMatchObject({ superadmin: true, superAdmins: [zoe] });
    });

    it('does not read them for a realm admin', async () => {
        jest.mocked(getAdminRealms).mockResolvedValue(['greece']);
        expect((await TeamAdminPage()).props).toMatchObject({ superadmin: false, superAdmins: [] });
        expect(getSuperAdmins).not.toHaveBeenCalled();
    });
});
