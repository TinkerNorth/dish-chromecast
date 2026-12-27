import { describe, expect, test } from 'vitest';
import type { CaptureStrategy } from '../../domain/protocol';
import { createLazyStreamHud } from '../lazyStreamHud';
import type { HudMode, StreamHudPort } from '../streamHud';
import * as streamParts from '../streamParts';
import { flush } from './receiver.helpers';

interface RecordingHud {
    readonly hud: StreamHudPort;
    readonly starts: {
        readonly captureStrategy: CaptureStrategy | null;
        readonly isCurrent: () => boolean;
        readonly mode: HudMode;
    }[];
    readonly stops: () => number;
}

/**
 * Create a HUD that records how it was started and stopped.
 * @returns The recording HUD and its inspection handles.
 */
function createRecordingHud(): RecordingHud {
    const starts: {
        readonly captureStrategy: CaptureStrategy | null;
        readonly isCurrent: () => boolean;
        readonly mode: HudMode;
    }[] = [];
    let stops = 0;

    return {
        hud: {
            start: (mode, isCurrent, captureStrategy = null): void => {
                starts.push({ captureStrategy, isCurrent, mode });
            },
            stop: (): void => {
                stops += 1;
            }
        },
        starts,
        stops: (): number => stops
    };
}

describe('createLazyStreamHud', () => {
    test('loads the HUD on the first start, starts it once loaded and loads it only once', async () => {
        const recording = createRecordingHud();
        const isCurrent = (): boolean => true;
        let loads = 0;
        const hud = createLazyStreamHud(async () => {
            loads += 1;

            return Promise.resolve(recording.hud);
        });

        expect(Object.isFrozen(hud)).toBe(true);
        expect(loads).toBe(0);

        hud.start('pinned', isCurrent, 'virtual');
        expect(recording.starts).toEqual([]);

        await flush();
        expect(loads).toBe(1);
        expect(recording.starts).toEqual([
            { captureStrategy: 'virtual', isCurrent, mode: 'pinned' }
        ]);

        hud.start('intro', isCurrent, 'mirror');
        expect(loads).toBe(1);
        expect(recording.starts).toHaveLength(2);
        expect(recording.starts[1]?.mode).toBe('intro');
        expect(recording.starts[1]?.captureStrategy).toBe('mirror');
    });

    test('stopping before the load only cancels the pending start, and stops the HUD once it is loaded', async () => {
        const recording = createRecordingHud();
        const hud = createLazyStreamHud(async () =>
            Promise.resolve(recording.hud)
        );

        hud.stop();
        expect(recording.stops()).toBe(0);

        hud.start('pinned', () => true);
        hud.stop();
        await flush();
        expect(recording.starts).toEqual([]);
        expect(recording.stops()).toBe(0);

        hud.stop();
        expect(recording.stops()).toBe(1);
    });

    test('concurrent starts share one pending load and only the latest start runs', async () => {
        const recording = createRecordingHud();
        const deferred: { resolve: ((hud: StreamHudPort) => void) | null } = {
            resolve: null
        };
        let loads = 0;
        const hud = createLazyStreamHud(async () => {
            loads += 1;

            return new Promise<StreamHudPort>((resolve) => {
                deferred.resolve = resolve;
            });
        });

        hud.start('intro', () => false, 'mirror');
        hud.start('pinned', () => true, 'virtual');
        expect(loads).toBe(1);

        deferred.resolve?.(recording.hud);
        await flush();

        expect(loads).toBe(1);
        expect(recording.starts.map((start) => start.mode)).toEqual(['pinned']);
        expect(recording.starts[0]?.captureStrategy).toBe('virtual');
        expect(recording.starts[0]?.isCurrent()).toBe(true);
    });

    test('a failed shared load clears pending once and the next start tries again', async () => {
        const recording = createRecordingHud();
        const deferred: { reject: ((error: Error) => void) | null } = {
            reject: null
        };
        let attempts = 0;
        const hud = createLazyStreamHud(async () => {
            attempts += 1;

            if (attempts === 1) {
                return new Promise<StreamHudPort>((_resolve, reject) => {
                    deferred.reject = reject;
                });
            }

            return Promise.resolve(recording.hud);
        });

        hud.start('intro', () => false);
        hud.start('pinned', () => true);
        expect(attempts).toBe(1);

        deferred.reject?.(new Error('chunk failed'));
        await flush();
        expect(recording.starts).toEqual([]);

        hud.start('pinned', () => true);
        await flush();
        expect(attempts).toBe(2);
        expect(recording.starts).toHaveLength(1);
    });
});

describe('the stream bundle', () => {
    test('exposes lazyParts with engine, HUD and probe factories', () => {
        expect(Object.keys(streamParts)).toEqual(['lazyParts']);
        expect(Object.keys(streamParts.lazyParts).sort()).toEqual([
            'createEngine',
            'createHud',
            'createProbe'
        ]);
        expect(typeof streamParts.lazyParts.createEngine).toBe('function');
        expect(typeof streamParts.lazyParts.createHud).toBe('function');
        expect(typeof streamParts.lazyParts.createProbe).toBe('function');
    });
});
