import { streamWordsFor } from '../domain/streamWords';
import { createDomStreamStage, requireStreamStage } from '../stream/stage';
import { createStreamEngine } from '../stream/streamEngine';
import type { StreamEnginePort, StreamScope } from '../stream/types';
import { createOverlayRenderer } from '../ui/overlay';
import type { TimerPort } from './receiverRuntime';
import { createStreamHud, type StreamHudPort } from './streamHud';

/**
 * Everything the idle receiver does not need on cold launch for streaming:
 * the stream engine, the stats HUD and its DOM projector. Kept free of
 * capability-probe code so streaming sessions never download probe modules.
 */
export const streamBundle = Object.freeze({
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
    streamWordsFor
});

export type StreamBundle = typeof streamBundle;
