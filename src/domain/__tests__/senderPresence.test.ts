import { describe, expect, test } from 'vitest';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS
} from '../senderPresence';

describe('decideAtReady', () => {
    test('stays while a sender is connected', () => {
        expect(decideAtReady(1)).toBe('stay');
    });

    test('closes after the grace period when no sender is connected', () => {
        expect(decideAtReady(0)).toBe('close-after-grace');
    });
});

describe('decideWhenSenderLeaves', () => {
    test('stays while another sender is connected', () => {
        expect(decideWhenSenderLeaves(1, 'requested_by_sender')).toBe('stay');
    });

    test('closes at once when the last sender closed on purpose', () => {
        expect(decideWhenSenderLeaves(0, 'requested_by_sender')).toBe(
            'close-now'
        );
    });

    test.each(['error', 'unknown'])(
        'gives a sender that vanished (%s) the grace period',
        (reason) => {
            expect(decideWhenSenderLeaves(0, reason)).toBe('close-after-grace');
        }
    );

    test('waits thirty seconds', () => {
        expect(SENDER_GRACE_MS).toBe(30_000);
    });
});
