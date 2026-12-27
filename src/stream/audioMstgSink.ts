import {
    isAudioMstgCtor,
    isMediaStreamCtor,
    isMstgWriterSaturated,
    stopMstgMedia
} from './guards';
import type {
    StreamAudioDataLike,
    StreamAudioSink,
    StreamScope,
    StreamStagePort
} from './types';

const MSTG_MAX_LEAD_MS = 45;
const MSTG_UNDERFLOW_RESET_MS = 40;

/**
 * Compute the playback duration of an AudioData frame in milliseconds,
 * preferring its duration and falling back to frames / sampleRate.
 * @param audioData - Decoded AudioData.
 * @returns Frame duration in milliseconds, or 0 when unknown.
 */
function audioFrameDurationMs(audioData: StreamAudioDataLike): number {
    const rawDurationUs = audioData.duration;

    if (Number.isFinite(rawDurationUs) && rawDurationUs > 0) {
        return rawDurationUs / 1000;
    }

    if (audioData.sampleRate > 0 && audioData.numberOfFrames > 0) {
        return (audioData.numberOfFrames / audioData.sampleRate) * 1000;
    }

    return 0;
}

/**
 * Create a wall-clock pacer that re-anchors after an underflow gap and
 * refuses frames leading real time by more than MSTG_MAX_LEAD_MS.
 * @returns Predicate admitting and accounting for each audio frame.
 */
function createMstgPacer(): (nowMs: number, frameDurMs: number) => boolean {
    let playOriginMs: number | null = null;
    let writtenDurationMs = 0;

    return (nowMs: number, frameDurMs: number): boolean => {
        if (playOriginMs === null) {
            playOriginMs = nowMs;
            writtenDurationMs = 0;
        } else {
            const elapsedMs = Math.max(0, nowMs - playOriginMs);

            if (writtenDurationMs < elapsedMs - MSTG_UNDERFLOW_RESET_MS) {
                playOriginMs = nowMs;
                writtenDurationMs = 0;
            } else if (
                writtenDurationMs + frameDurMs >
                elapsedMs + MSTG_MAX_LEAD_MS
            ) {
                return false;
            }
        }

        writtenDurationMs += frameDurMs;

        return true;
    };
}

/**
 * Create a MediaStreamTrackGenerator audio sink feeding a hidden audio element
 * so multichannel PCM bypasses AudioContext.destination.maxChannelCount.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @returns Frozen StreamAudioSink backed by MSTG.
 */
export function createMstgAudioSink(
    scope: StreamScope,
    stage: StreamStagePort
): StreamAudioSink {
    if (
        !isAudioMstgCtor(scope.MediaStreamTrackGenerator) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw new Error('Audio MediaStreamTrackGenerator unavailable');
    }

    const generator = new scope.MediaStreamTrackGenerator({ kind: 'audio' });
    const writer = generator.writable.getWriter();
    const stream = new scope.MediaStream([generator]);
    const audioEl = stage.mountAudio();
    const admitPacedFrame = createMstgPacer();

    audioEl.setSrcObject(stream);
    void audioEl.play();

    let destroyed = false;
    let dropped = 0;
    let inFlightWrites = 0;

    const writeAudioData = async (
        clone: StreamAudioDataLike
    ): Promise<void> => {
        try {
            await writer.write(clone);
        } catch {
            clone.close();
            dropped += 1;
        } finally {
            inFlightWrites -= 1;
        }
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            stopMstgMedia(writer, generator, audioEl);
        },
        droppedCount: (): number => dropped,
        mode: 'mstg',
        outputLatencyMs: (): number | null => null,
        play: (audioData: StreamAudioDataLike): void => {
            if (destroyed) {
                return;
            }

            if (
                isMstgWriterSaturated(writer, inFlightWrites) ||
                !admitPacedFrame(
                    scope.performance.now(),
                    audioFrameDurationMs(audioData)
                )
            ) {
                dropped += 1;

                return;
            }

            const clone = audioData.clone();

            inFlightWrites += 1;
            void writeAudioData(clone);
        }
    });
}
