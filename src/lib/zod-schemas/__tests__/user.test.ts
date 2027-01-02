import {
    createAdminUserSchema,
    inviteGrantRequestSchema,
    updateAdminUserSchema,
} from '../user';

describe('createAdminUserSchema', () => {
    const validBase = {
        email: 'test@example.com',
        name: 'Test User',
        isSuperAdmin: false,
    };

    it('should accept flat cityId in administers', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{ cityId: 'abc123' }],
        });
        expect(result.success).toBe(true);
    });

    it('should accept flat partyId in administers', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{ partyId: 'party-id' }],
        });
        expect(result.success).toBe(true);
    });

    it('should accept flat personId in administers', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{ personId: 'person-id' }],
        });
        expect(result.success).toBe(true);
    });

    it('should reject Prisma relation syntax { city: { connect: { id } } }', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{ city: { connect: { id: 'abc123' } } }],
        });
        // The refine requires exactly one of cityId/partyId/personId to be truthy.
        // None are set, so this must fail.
        expect(result.success).toBe(false);
    });

    it('should reject an administers entry with no IDs', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{}],
        });
        expect(result.success).toBe(false);
    });

    it('should reject an administers entry with multiple IDs', () => {
        const result = createAdminUserSchema.safeParse({
            ...validBase,
            administers: [{ cityId: 'abc', partyId: 'xyz' }],
        });
        expect(result.success).toBe(false);
    });

    it('defaults the role to admin and accepts every other role', () => {
        const parsed = createAdminUserSchema.parse({ ...validBase, administers: [{ cityId: 'abc' }, { role: 'viewer', cityId: 'abc' }] });
        expect(parsed.administers).toEqual([{ role: 'admin', cityId: 'abc' }, { role: 'viewer', cityId: 'abc' }]);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ role: 'owner', cityId: 'abc' }] }).success).toBe(false);
    });

    it('accepts a realm as a scope of its own, and never beside another scope', () => {
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ realm: 'greece' }] }).success).toBe(true);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ realm: 'atlantis' }] }).success).toBe(false);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ realm: 'greece', cityId: 'abc' }] }).success).toBe(false);
    });

    it('should accept no administers field', () => {
        const result = createAdminUserSchema.safeParse(validBase);
        expect(result.success).toBe(true);
    });

    it('should accept empty administers array', () => {
        const result = createAdminUserSchema.safeParse({ ...validBase, administers: [] });
        expect(result.success).toBe(true);
    });

    it('rejects a non-admin role on a party or a person, and accepts admin there', () => {
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ role: 'records', partyId: 'party-id' }] }).success).toBe(false);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ role: 'viewer', personId: 'person-id' }] }).success).toBe(false);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ role: 'admin', partyId: 'party-id' }] }).success).toBe(true);
        expect(createAdminUserSchema.safeParse({ ...validBase, administers: [{ role: 'admin', personId: 'person-id' }] }).success).toBe(true);
    });
});

describe('updateAdminUserSchema', () => {
    it('should require id', () => {
        const result = updateAdminUserSchema.safeParse({ email: 'x@example.com' });
        expect(result.success).toBe(false);
    });

    it('should accept flat cityId in administers', () => {
        const result = updateAdminUserSchema.safeParse({
            id: 'user-1',
            administers: [{ cityId: 'abc123' }],
        });
        expect(result.success).toBe(true);
    });

    it('should reject Prisma relation syntax in administers', () => {
        const result = updateAdminUserSchema.safeParse({
            id: 'user-1',
            administers: [{ city: { connect: { id: 'abc123' } } }],
        });
        expect(result.success).toBe(false);
    });

    it('should accept partial update without administers', () => {
        const result = updateAdminUserSchema.safeParse({
            id: 'user-1',
            name: 'New Name',
        });
        expect(result.success).toBe(true);
    });
});

describe('inviteGrantRequestSchema', () => {
    const invite = { email: 'clerk@example.org', role: 'viewer', scope: { partyId: 'party-1' } };

    it('rejects a non-admin role on a party or a person', () => {
        expect(inviteGrantRequestSchema.safeParse(invite).success).toBe(false);
        expect(inviteGrantRequestSchema.safeParse({ ...invite, scope: { personId: 'person-1' } }).success).toBe(false);
        expect(inviteGrantRequestSchema.safeParse({ ...invite, role: 'admin' }).success).toBe(true);
    });
});
