import { roundOrNull } from '../domain/nlwc';
import type { StreamIceOutgoing } from '../domain/protocol';
import type {
    StreamIceInput,
    StreamPeerConnectionLike,
    StreamScope
} from './types';

const MAX_QUEUED_ICE = 128;

export interface PeerIceControl {
    readonly addIceCandidate: (input: StreamIceInput) => Promise<void>;
    readonly applyAnswer: (sdp: string) => Promise<void>;
    readonly createAndSetOffer: () => Promise<string>;
}

export interface RafTracker {
    readonly fps: () => number | null;
    readonly start: (onFrame?: () => void) => void;
    readonly stop: () => void;
}

/**
 * Convert a validated StreamIceInput into the argument RTCPeerConnection.addIceCandidate expects.
 * @param input - Parsed ICE candidate input.
 * @returns RTCIceCandidateInit or null for end-of-candidates.
 */
function toRtcCandidate(input: StreamIceInput): RTCIceCandidateInit | null {
    if (input.candidate === null) {
        return null;
    }

    return {
        candidate: input.candidate,
        sdpMid: input.sdpMid,
        sdpMLineIndex: input.sdpMLineIndex
    };
}

/**
 * Attach local ICE forwarding, remote answer application and pre-answer remote
 * ICE candidate queueing to an RTCPeerConnection.
 * @param pc - Active RTCPeerConnection.
 * @param sessionId - Stream session identifier.
 * @param onIceCandidate - Callback delivering local ICE messages to the bound sender.
 * @param isStopped - Predicate returning true once the session has been torn down.
 * @returns Frozen PeerIceControl.
 */
export function createPeerIceControl(
    pc: StreamPeerConnectionLike,
    sessionId: string,
    onIceCandidate: (message: StreamIceOutgoing) => void,
    isStopped: () => boolean
): PeerIceControl {
    const queuedIce: StreamIceInput[] = [];
    let endOfCandidatesSent = false;
    let remoteDescriptionSet = false;

    pc.onicecandidate = (event): void => {
        if (isStopped()) {
            return;
        }

        const candidate = event.candidate;

        if (candidate === null || candidate.candidate === '') {
            if (endOfCandidatesSent) {
                return;
            }

            endOfCandidatesSent = true;
            onIceCandidate(
                Object.freeze({
                    candidate: null,
                    sessionId,
                    type: 'STREAM_ICE'
                })
            );

            return;
        }

        onIceCandidate(
            Object.freeze({
                candidate: candidate.candidate,
                sdpMid: candidate.sdpMid ?? null,
                sdpMLineIndex: candidate.sdpMLineIndex ?? null,
                sessionId,
                type: 'STREAM_ICE'
            })
        );
    };

    return Object.freeze({
        addIceCandidate: async (input: StreamIceInput): Promise<void> => {
            if (isStopped()) {
                return;
            }

            if (!remoteDescriptionSet) {
                if (queuedIce.length < MAX_QUEUED_ICE) {
                    queuedIce.push(input);
                }

                return;
            }

            await pc.addIceCandidate(toRtcCandidate(input));
        },
        applyAnswer: async (sdp: string): Promise<void> => {
            if (isStopped()) {
                return;
            }

            await pc.setRemoteDescription({ sdp, type: 'answer' });
            remoteDescriptionSet = true;

            const pending = queuedIce.splice(0);

            for (const item of pending) {
                if (isStopped()) {
                    return;
                }

                await pc.addIceCandidate(toRtcCandidate(item));
            }
        },
        createAndSetOffer: async (): Promise<string> => {
            const offer = await pc.createOffer();
            const sdp = offer.sdp;

            if (typeof sdp !== 'string' || sdp.length === 0) {
                throw new Error('failed to create SDP offer');
            }

            await pc.setLocalDescription({ sdp, type: 'offer' });

            return sdp;
        }
    });
}

/**
 * Create a requestAnimationFrame cadence tracker with clean cancellation.
 * @param scope - Browser scope providing rAF and performance.now().
 * @returns Frozen RafTracker.
 */
export function createRafTracker(scope: StreamScope): RafTracker {
    let active = false;
    let count = 0;
    let handle: number | null = null;
    let startedAtMs = 0;

    return Object.freeze({
        fps: (): number | null => {
            if (count === 0) {
                return null;
            }

            const spanSec = (scope.performance.now() - startedAtMs) / 1000;

            if (spanSec <= 0) {
                return null;
            }

            return roundOrNull(count / spanSec, 2);
        },
        start: (onFrame?: () => void): void => {
            if (active) {
                return;
            }

            active = true;
            count = 0;
            startedAtMs = scope.performance.now();

            const tick = (): void => {
                if (!active) {
                    return;
                }

                count += 1;
                onFrame?.();
                handle = scope.requestAnimationFrame(tick);
            };

            handle = scope.requestAnimationFrame(tick);
        },
        stop: (): void => {
            active = false;

            if (handle !== null) {
                scope.cancelAnimationFrame(handle);
                handle = null;
            }
        }
    });
}
