import { describe, expect, test } from 'vitest';
import { parseCommand, SATELLITE_NAMESPACE } from '../protocol';

describe('SATELLITE_NAMESPACE', () => {
    test('is a Cast custom namespace', () => {
        expect(SATELLITE_NAMESPACE).toBe(
            'urn:x-cast:com.tinkernorth.satellite'
        );
    });
});

describe('parseCommand', () => {
    test.each(['PING', 'PROBE', 'STOP'] as const)('accepts %s', (type) => {
        expect(parseCommand({ type })).toEqual({
            command: { requestId: null, type },
            ok: true
        });
    });

    test('keeps a well-formed request id', () => {
        expect(
            parseCommand({ requestId: 'probe-1:a.b_c', type: 'PROBE' })
        ).toEqual({
            command: { requestId: 'probe-1:a.b_c', type: 'PROBE' },
            ok: true
        });
    });

    test.each(['text', null, ['PING']])('refuses %s', (data) => {
        expect(parseCommand(data)).toEqual({
            error: 'message must be a JSON object',
            ok: false,
            requestId: null
        });
    });

    test.each([7, '', 'has space', 'x'.repeat(65)])(
        'refuses the request id %s',
        (requestId) => {
            expect(parseCommand({ requestId, type: 'PING' })).toEqual({
                error: 'requestId must be 1-64 letters, digits or _.:-',
                ok: false,
                requestId: null
            });
        }
    );

    test('refuses an unknown type and still names the request', () => {
        expect(parseCommand({ requestId: 'r1', type: 'PLAY' })).toEqual({
            error: 'unknown message type',
            ok: false,
            requestId: 'r1'
        });
    });
});
