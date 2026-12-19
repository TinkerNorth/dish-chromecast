import { describe, expect, test } from 'vitest';
import { NORTHERN_LIGHT_NAMESPACE, parseCommand } from '../protocol';

describe('NORTHERN_LIGHT_NAMESPACE', () => {
    test('is a Cast custom namespace', () => {
        expect(NORTHERN_LIGHT_NAMESPACE).toBe(
            'urn:x-cast:com.tinkernorth.northernlight'
        );
    });
});

describe('parseCommand', () => {
    test.each(['PING', 'PROBE', 'STOP'] as const)(
        'accepts %s without a requestId and freezes the output',
        (type) => {
            const result = parseCommand({ type });

            expect(result).toEqual({
                command: { requestId: null, type },
                ok: true
            });
            expect(Object.isFrozen(result)).toBe(true);

            if (result.ok) {
                expect(Object.isFrozen(result.command)).toBe(true);
            }
        }
    );

    test('accepts null and explicit undefined requestId as absent', () => {
        expect(parseCommand({ requestId: null, type: 'PING' })).toEqual({
            command: { requestId: null, type: 'PING' },
            ok: true
        });
        expect(parseCommand({ requestId: undefined, type: 'STOP' })).toEqual({
            command: { requestId: null, type: 'STOP' },
            ok: true
        });
    });

    test.each(['a', 'probe-1:a.b_c', 'x'.repeat(64)])(
        'accepts valid requestId %s',
        (requestId) => {
            expect(parseCommand({ requestId, type: 'PROBE' })).toEqual({
                command: { requestId, type: 'PROBE' },
                ok: true
            });
        }
    );

    test('strips extra fields without mutating the input object', () => {
        const input = {
            extra: 'ignored',
            requestId: 'r1',
            type: 'PING'
        };
        const result = parseCommand(input);

        expect(result).toEqual({
            command: { requestId: 'r1', type: 'PING' },
            ok: true
        });
        expect(input).toEqual({
            extra: 'ignored',
            requestId: 'r1',
            type: 'PING'
        });
    });

    test.each(['text', 42, true, null, undefined, ['PING']])(
        'refuses non-record payload %s and freezes the refusal',
        (data) => {
            const result = parseCommand(data);

            expect(result).toEqual({
                error: 'message must be a JSON object',
                ok: false,
                requestId: null
            });
            expect(Object.isFrozen(result)).toBe(true);
        }
    );

    test.each([7, true, {}, '', 'has space', 'bad/id', 'x'.repeat(65)])(
        'refuses malformed requestId %s',
        (requestId) => {
            const result = parseCommand({ requestId, type: 'PING' });

            expect(result).toEqual({
                error: 'requestId must be 1-64 letters, digits or _.:-',
                ok: false,
                requestId: null
            });
            expect(Object.isFrozen(result)).toBe(true);
        }
    );

    test('checks requestId before command type on combined errors', () => {
        expect(parseCommand({ requestId: '', type: 'PLAY' })).toEqual({
            error: 'requestId must be 1-64 letters, digits or _.:-',
            ok: false,
            requestId: null
        });
    });

    test.each(['PLAY', 'ping', 'probe', 'stop', '', 123, undefined])(
        'refuses unknown type %s and preserves a valid requestId',
        (type) => {
            const result = parseCommand({ requestId: 'r1', type });

            expect(result).toEqual({
                error: 'unknown message type',
                ok: false,
                requestId: 'r1'
            });
            expect(Object.isFrozen(result)).toBe(true);
        }
    );

    test('ignores prototype-inherited type and requestId properties', () => {
        const inheritedType: unknown = Object.create({ type: 'PING' });

        expect(parseCommand(inheritedType)).toEqual({
            error: 'unknown message type',
            ok: false,
            requestId: null
        });

        const inheritedRequestId: unknown = Object.create(
            { requestId: 'invalid space' },
            { type: { enumerable: true, value: 'PING' } }
        );

        expect(parseCommand(inheritedRequestId)).toEqual({
            command: { requestId: null, type: 'PING' },
            ok: true
        });
    });
});
