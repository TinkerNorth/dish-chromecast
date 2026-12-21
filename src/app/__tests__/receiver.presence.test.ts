import { describe, expect, test } from 'vitest';
import { SENDER_GRACE_MS } from '../../domain/senderPresence';
import type { TimerPort } from '../receiver';
import { setup } from './receiver.helpers';

describe('createReceiver sender presence', () => {
    test('stops once on STOP without sending a reply and ignores stale stopApplication after shutdown', () => {
        const capturedTasks: (() => void)[] = [];
        const leakyTimers: TimerPort = {
            clear: (): void => undefined,
            schedule: (task): number => {
                capturedTasks.push(task);

                return capturedTasks.length;
            }
        };
        const { cast, receiver } = setup({ timers: leakyTimers });

        cast.emitReady(0);
        receiver.shutdown();
        receiver.shutdown();
        capturedTasks[0]?.();

        expect(cast.stopCalls()).toBe(0);
        expect(cast.listenerCount()).toBe(0);

        const stopRun = setup();

        stopRun.cast.deliver({ data: { type: 'STOP' }, senderId: 's1' });
        stopRun.receiver.shutdown();

        expect(stopRun.cast.sent).toEqual([]);
        expect(stopRun.cast.stopCalls()).toBe(1);
        expect(stopRun.cast.listenerCount()).toBe(0);
    });

    test('manages sender presence, exact 30_000 ms grace period and consecutive grace timer replacement', () => {
        const immediate = setup();

        immediate.cast.emitReady(1);
        immediate.cast.emitSenderDisconnected({
            reason: 'requested',
            remainingSenders: 0,
            senderId: 's1'
        });
        expect(immediate.cast.stopCalls()).toBe(1);

        const stays = setup();

        stays.cast.emitReady(2);
        stays.cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 1,
            senderId: 's2'
        });
        expect(stays.timers.pending()).toBe(0);
        expect(stays.cast.stopCalls()).toBe(0);

        const grace = setup();

        grace.cast.emitReady(0);
        expect(grace.timers.pending()).toBe(1);
        expect(grace.timers.pendingDelays()).toEqual([SENDER_GRACE_MS]);
        expect(grace.timers.scheduledDelays).toEqual([30_000]);

        grace.cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 0,
            senderId: 's1'
        });
        expect(grace.timers.pending()).toBe(1);
        expect(grace.timers.pendingDelays()).toEqual([30_000]);
        expect(grace.timers.scheduledDelays).toEqual([30_000, 30_000]);

        grace.timers.fireAll();
        expect(grace.cast.stopCalls()).toBe(1);
        expect(grace.cast.listenerCount()).toBe(0);

        const reconnected = setup();

        reconnected.cast.emitReady(0);
        expect(reconnected.timers.pending()).toBe(1);
        reconnected.cast.emitSenderConnected();
        reconnected.cast.emitSenderConnected();
        expect(reconnected.timers.pending()).toBe(0);
        expect(reconnected.cast.stopCalls()).toBe(0);

        const shutdown = setup();

        shutdown.cast.emitReady(0);
        shutdown.cast.emitShutdown();
        expect(shutdown.timers.pending()).toBe(0);
        expect(shutdown.cast.listenerCount()).toBe(0);
        expect(shutdown.cast.stopCalls()).toBe(0);
    });
});
