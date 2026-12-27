import { createBrowserProbeRunner } from '../probe/runProbe';
import { createDomStreamStage, requireStreamStage } from '../stream/stage';
import { createStreamEngine } from '../stream/streamEngine';
import type { StreamEnginePort, StreamScope } from '../stream/types';
import { createOverlayRenderer } from '../ui/overlay';
import type { TimerPort } from './receiverRuntime';
import { createStreamHud, type StreamHudPort } from './streamHud';

/**
 * Everything the idle receiver does not need on cold launch: the capability
 * probe runner, the stream engine, the stats HUD and its DOM projector.
 * src/main.ts loads this module with one dynamic import on the first PROBE or
 * STREAM_START, so none of it is parsed on Cast cold launch.
 */
export const lazyParts = Object.freeze({
    createEngine: (scope: StreamScope, doc: Document): StreamEnginePort =>
        createStreamEngine(
            scope,
            createDomStreamStage(doc, requireStreamStage(doc))
        ),
    createHud: (
        scope: StreamScope,
        doc: Document,
        streamEngine: StreamEnginePort,
        timers: TimerPort
    ): StreamHudPort =>
        createStreamHud({
            now: (): number => scope.performance.now(),
            overlay: createOverlayRenderer(doc),
            streamEngine,
            timers
        }),
    createProbe: createBrowserProbeRunner
});

export type LazyParts = typeof lazyParts;
