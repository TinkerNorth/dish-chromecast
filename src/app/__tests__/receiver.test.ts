import { describe, expect, test } from 'vitest';
import { SATELLITE_NAMESPACE } from '../../domain/protocol';
import type { CapabilityReport } from '../../domain/report';
import {
    createFakeCastRuntime,
    createFakeRenderer,
    createFakeTimers
} from '../../test/fakes';
import { createReceiver, type ProbeRunner } from '../receiver';

const REPORT: CapabilityReport = {
    finishedAt: 't2',
    receiverVersion: '0.1.0',
    schema: 1,
    sections: { screen: { ok: true, value: { screen: [1920, 1080] } } },
    startedAt: 't1'
};

/**
 * Wire a receiver to fakes.
 * @param runProbe - The probe runner the receiver calls.
 * @returns The receiver and its fakes.
 */
function setup(
    runProbe: ProbeRunner = (onSection) => {
        onSection('screen', { ok: true, value: { screen: [1920, 1080] } });

        return Promise.resolve(REPORT);
    }
): {
    readonly cast: ReturnType<typeof createFakeCastRuntime>;
    readonly receiver: ReturnType<typeof createReceiver>;
    readonly screen: ReturnType<typeof createFakeRenderer>;
    readonly timers: ReturnType<typeof createFakeTimers>;
} {
    const cast = createFakeCastRuntime();
    const screen = createFakeRenderer();
    const timers = createFakeTimers();
    const receiver = createReceiver({
        castRuntime: cast.port,
        renderer: screen.renderer,
        runProbe,
        timers: timers.port,
        version: '0.1.0'
    });

    receiver.start();

    return { cast, receiver, screen, timers };
}

/**
 * Let pending promise callbacks run.
 * @returns A promise that settles after queued work.
 */
async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}

describe('createReceiver', () => {
    test('starts CAF on the Satellite namespace and shows its version', () => {
        const { cast, screen } = setup();

        expect(cast.startedWith).toEqual([SATELLITE_NAMESPACE]);
        expect(screen.versions).toEqual(['Satellite Cast receiver 0.1.0']);
        expect(screen.statuses).toEqual(['Starting']);
    });

    test('answers PING with its phase and version', () => {
        const { cast } = setup();

        cast.deliver({
            data: { requestId: 'p1', type: 'PING' },
            senderId: 's1'
        });
        cast.emitReady(1);
        cast.deliver({ data: { type: 'PING' }, senderId: 's1' });

        expect(cast.sent).toEqual([
            {
                message: {
                    phase: 'starting',
                    requestId: 'p1',
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: SATELLITE_NAMESPACE,
                senderId: 's1'
            },
            {
                message: {
                    phase: 'ready',
                    requestId: null,
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: SATELLITE_NAMESPACE,
                senderId: 's1'
            }
        ]);
    });

    test('answers a refused message with ERROR', () => {
        const { cast } = setup();

        cast.deliver({
            data: { requestId: 'r9', type: 'PLAY' },
            senderId: 's2'
        });

        expect(cast.sent).toEqual([
            {
                message: {
                    message: 'unknown message type',
                    requestId: 'r9',
                    type: 'ERROR'
                },
                namespace: SATELLITE_NAMESPACE,
                senderId: 's2'
            }
        ]);
    });

    test('probes once for requests that overlap and answers each sender', async () => {
        let calls = 0;
        const { cast, screen } = setup((onSection) => {
            calls += 1;
            onSection('screen', { error: 'gone', ok: false });

            return Promise.resolve(REPORT);
        });

        cast.deliver({
            data: { requestId: 'a', type: 'PROBE' },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'b', type: 'PROBE' },
            senderId: 's2'
        });
        await flush();

        expect(calls).toBe(1);
        expect(cast.sent.map((sent) => [sent.senderId, sent.message])).toEqual([
            ['s1', { report: REPORT, requestId: 'a', type: 'CAPABILITIES' }],
            ['s2', { report: REPORT, requestId: 'b', type: 'CAPABILITIES' }]
        ]);
        expect(screen.rows).toEqual([['screen', 'error: gone']]);
        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Ready'
        ]);

        cast.deliver({ data: { type: 'PROBE' }, senderId: 's1' });
        await flush();

        expect(calls).toBe(2);
    });

    test('answers a failed probe with ERROR', async () => {
        const { cast } = setup(() => Promise.reject(new Error('probe broke')));

        cast.deliver({ data: { type: 'PROBE' }, senderId: 's1' });
        await flush();

        expect(cast.sent.map((sent) => sent.message)).toEqual([
            { message: 'probe broke', requestId: null, type: 'ERROR' }
        ]);
    });

    test('stops the application on STOP and unbinds once', () => {
        const { cast, receiver } = setup();

        cast.deliver({ data: { type: 'STOP' }, senderId: 's1' });
        receiver.shutdown();

        expect(cast.stopCalls()).toBe(1);
        expect(cast.listenerCount()).toBe(0);
    });

    test('closes at once when the last sender leaves on purpose', () => {
        const { cast } = setup();

        cast.emitReady(1);
        cast.emitSenderDisconnected({
            reason: 'requested_by_sender',
            remainingSenders: 0
        });

        expect(cast.stopCalls()).toBe(1);
    });

    test('stays while another sender is connected', () => {
        const { cast, timers } = setup();

        cast.emitReady(2);
        cast.emitSenderDisconnected({ reason: 'error', remainingSenders: 1 });

        expect(timers.pending()).toBe(0);
        expect(cast.stopCalls()).toBe(0);
    });

    test('closes after the grace period when no sender comes back', () => {
        const { cast, timers } = setup();

        cast.emitReady(1);
        cast.emitSenderDisconnected({ reason: 'unknown', remainingSenders: 0 });

        expect(timers.pending()).toBe(1);

        timers.fireAll();

        expect(cast.stopCalls()).toBe(1);
        expect(cast.listenerCount()).toBe(0);
    });

    test('keeps running when a sender connects within the grace period', () => {
        const { cast, timers } = setup();

        cast.emitReady(0);

        expect(timers.pending()).toBe(1);

        cast.emitSenderConnected();
        cast.emitSenderConnected();

        expect(timers.pending()).toBe(0);
        expect(cast.stopCalls()).toBe(0);
    });

    test('cleans up on SHUTDOWN without stopping again', () => {
        const { cast, timers } = setup();

        cast.emitReady(0);
        cast.emitShutdown();

        expect(timers.pending()).toBe(0);
        expect(cast.listenerCount()).toBe(0);
        expect(cast.stopCalls()).toBe(0);
    });
});
