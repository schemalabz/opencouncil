import { birdErrorReason, birdRejectionReason, birdSmsPayload, readBirdSmsReceipt, redactPhones } from '../bird-sms';

describe('readBirdSmsReceipt', () => {
    it('reads a send off the message id', () => {
        expect(readBirdSmsReceipt(202, { id: 'm1', status: 'accepted' })).toEqual({ sent: true, messageId: 'm1' });
    });

    it('names Bird\'s code and message on a refusal, and never the raw body', () => {
        const refused = readBirdSmsReceipt(422, {
            code: 'InvalidReceiver',
            message: 'the receiver is not a mobile number',
            details: { identifierValue: '+306900000001' },
        });
        expect(refused).toEqual({
            sent: false,
            reason: 'HTTP 422: InvalidReceiver — the receiver is not a mobile number (details: identifierValue)',
            retryable: false,
        });
        expect(readBirdSmsReceipt(503, null)).toEqual({ sent: false, reason: 'HTTP 503', retryable: true });
        expect(readBirdSmsReceipt(400, { title: 'Bad Request' })).toMatchObject({ reason: 'HTTP 400: Bad Request' });
    });

    it('hides a number that Bird echoes in its message', () => {
        expect(readBirdSmsReceipt(422, { message: 'receiver +30 694 347 2297 is blocked' })).toMatchObject({
            reason: 'HTTP 422: receiver [number] is blocked',
        });
        expect(readBirdSmsReceipt(200, { id: 'm1', status: 'failed', detail: '00306943472297 unreachable' })).toMatchObject({
            reason: '[number] unreachable',
        });
        expect(redactPhones('code 482913 expired')).toBe('code 482913 expired');
    });

    it('treats a 2xx without a message id, or with a failure status, as not sent', () => {
        expect(readBirdSmsReceipt(200, null)).toMatchObject({ sent: false, retryable: false });
        expect(readBirdSmsReceipt(200, { id: 'm1', status: 'rejected', detail: 'blocked destination' })).toEqual({
            sent: false,
            reason: 'blocked destination',
            retryable: false,
        });
    });

    it('builds the channels-API payload', () => {
        expect(birdSmsPayload('+306900000001', 'γεια')).toEqual({
            receiver: { contacts: [{ identifierValue: '+306900000001' }] },
            body: { type: 'text', text: { text: 'γεια' } },
        });
    });
});

describe('birdErrorReason', () => {
    it("keeps Bird's code and message, hides a number, and drops the rest of the body", () => {
        const body = {
            code: 'InvalidParameter',
            message: 'invalid receiver +30 690 000 0001',
            request: { name: 'Μαρία Παπαδοπούλου', text: 'Τι ψηφίστηκε χθες;' },
        };

        const reason = birdErrorReason(400, body);

        expect(reason).toBe('HTTP 400: InvalidParameter — invalid receiver [number]');
    });

    it('keeps a numeric code', () => {
        expect(birdErrorReason(400, { code: 131026, message: 'Message undeliverable' })).toBe('HTTP 400: 131026 — Message undeliverable');
    });

    it('names the fields in details, two levels deep, without their values', () => {
        const reason = birdErrorReason(422, {
            code: 'InvalidPayload',
            message: 'invalid request',
            details: {
                shortLinks: ['unknown field'],
                template: { parameters: 'Μαρία Παπαδοπούλου +306900000001' },
            },
        });

        expect(reason).toBe('HTTP 422: InvalidPayload — invalid request (details: shortLinks, template.parameters)');
        expect(reason).not.toMatch(/Μαρία|unknown field|6900000001/);
    });

    it('lists at most ten fields, and hides a number used as a field name', () => {
        const details = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, 'x']));
        expect(birdErrorReason(422, { details })).toBe(
            'HTTP 422: (details: f0, f1, f2, f3, f4, f5, f6, f7, f8, f9, … 2 more)',
        );
        expect(birdErrorReason(422, { details: { '+306900000001': 'blocked' } })).toBe('HTTP 422: (details: [number])');
        expect(birdErrorReason(422, { message: 'bad', details: [] })).toBe('HTTP 422: bad');
    });

    it('passes over an empty message or detail to the next text', () => {
        expect(birdErrorReason(400, { code: 'x', message: '', detail: 'd' })).toBe('HTTP 400: x — d');
        expect(birdErrorReason(400, { code: '', message: '', detail: '', title: 'Bad +306900000001' })).toBe('HTTP 400: Bad [number]');
    });

    it('gives the status alone when the body is not JSON', () => {
        expect(birdErrorReason(502, null)).toBe('HTTP 502');
    });
});

describe('birdRejectionReason', () => {
    it('gives the hidden-number detail of a 2xx rejection, and null for any other answer', () => {
        expect(birdRejectionReason({ status: 'rejected', detail: 'blocked +306900000001' })).toBe('blocked [number]');
        expect(birdRejectionReason({ status: 'failed' })).toBe('Bird status: failed');
        expect(birdRejectionReason({ id: 'm1', status: 'accepted' })).toBeNull();
        expect(birdRejectionReason(null)).toBeNull();
    });

    it('passes over an empty detail to the title, and over both to the status', () => {
        expect(birdRejectionReason({ status: 'failed', detail: '', title: 'Template paused' })).toBe('Template paused');
        expect(birdRejectionReason({ status: 'failed', detail: '', title: '' })).toBe('Bird status: failed');
    });
});
