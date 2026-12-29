import { Prisma } from '@prisma/client';
import { withoutArguments } from '@opencouncil/ui/lib/prisma-errors';
import { isUniqueViolation } from './errors';

// Error shapes recorded from Prisma 7.10.1 with @prisma/adapter-pg against PostgreSQL 16.
const clientUnique = {
    code: 'P2002',
    meta: {
        modelName: 'Notification',
        driverAdapterError: {
            cause: {
                originalCode: '23505',
                kind: 'UniqueConstraintViolation',
                constraint: { index: 'Notification_userId_cityId_meetingId_type_key' },
                table: 'Notification',
            },
        },
    },
};
const rawUnique = {
    code: 'P2010',
    meta: { driverAdapterError: { cause: { originalCode: '23505', kind: 'UniqueConstraintViolation', constraint: { index: 'NotisMessage_birdMessageId_key' } } } },
};
const foreignKey = {
    code: 'P2003',
    meta: { driverAdapterError: { cause: { originalCode: '23503', constraint: { index: 'Party_cityId_fkey' } } } },
};

describe('isUniqueViolation', () => {
    it('recognizes a client call and a raw query', () => {
        expect(isUniqueViolation(clientUnique)).toBe(true);
        expect(isUniqueViolation(rawUnique)).toBe(true);
    });

    it('matches columns against the index name', () => {
        expect(isUniqueViolation(clientUnique, ['userId', 'cityId', 'meetingId', 'type'])).toBe(true);
        expect(isUniqueViolation(rawUnique, ['birdMessageId'])).toBe(true);
        expect(isUniqueViolation(clientUnique, ['email'])).toBe(false);
    });

    it('matches columns against a column list', () => {
        expect(isUniqueViolation({ code: 'P2002', meta: { target: ['email'] } }, ['email'])).toBe(true);
        expect(isUniqueViolation({ code: 'P2002', meta: { driverAdapterError: { cause: { originalCode: '23505', constraint: { fields: ['"email"'] } } } } }, ['userId'])).toBe(false);
    });

    it('recognizes both after the client removed the arguments of the call', () => {
        const rewritten = ({ code, meta }: { code: string; meta: Record<string, unknown> }) =>
            withoutArguments(new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: '7.10.1', meta }));

        expect(isUniqueViolation(rewritten(clientUnique), ['userId', 'cityId', 'meetingId', 'type'])).toBe(true);
        expect(isUniqueViolation(rewritten(rawUnique), ['birdMessageId'])).toBe(true);
        expect(isUniqueViolation(rewritten(rawUnique), ['email'])).toBe(false);
        expect(isUniqueViolation(rewritten(foreignKey))).toBe(false);
    });

    it('rejects other errors', () => {
        expect(isUniqueViolation(foreignKey)).toBe(false);
        expect(isUniqueViolation(new Error('boom'))).toBe(false);
        expect(isUniqueViolation(undefined)).toBe(false);
    });
});
