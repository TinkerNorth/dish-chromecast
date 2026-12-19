import { describe, expect, test } from 'vitest';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS
} from '../senderPresence';

describe('decideAtReady', () => {
    test.each([1, 2])('stays while %i sender(s) are connected', (senders) => {
        expect(decideAtReady(senders)).toBe('stay');
    });

    test('closes after the grace period when no sender is connected', () => {
        expect(decideAtReady(0)).toBe('close-after-grace');
    });
});

describe('decideWhenSenderLeaves', () => {
    test.each([
        [1, 'requested'],
        [1, 'other'],
        [2, 'requested'],
        [2, 'other']
    ] as const)(
        'stays when %i sender(s) remain (%s)',
        (remainingSenders, reason) => {
            expect(decideWhenSenderLeaves(remainingSenders, reason)).toBe(
                'stay'
            );
        }
    );

    test('closes at once when the last sender requested disconnect', () => {
        expect(decideWhenSenderLeaves(0, 'requested')).toBe('close-now');
    });

    test('gives the grace period when the last sender left for another reason', () => {
        expect(decideWhenSenderLeaves(0, 'other')).toBe('close-after-grace');
    });

    test('waits thirty seconds', () => {
        expect(SENDER_GRACE_MS).toBe(30_000);
    });
});
