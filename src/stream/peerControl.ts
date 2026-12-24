import { createFpsWindow } from '../domain/rollingStats';
import type { StreamIceOutgoing } from '../domain/protocol';
import type {
    StreamDataChannelLike,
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

                try {
                    await pc.addIceCandidate(toRtcCandidate(item));
                } catch {
                    // One bad candidate says nothing about the next: any of
                    // them can be the one that connects.
                }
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
 * Create a requestAnimationFrame rolling-window cadence tracker with clean
 * cancellation.
 * @param scope - Browser scope providing rAF and performance.now().
 * @returns Frozen RafTracker.
 */
export function createRafTracker(scope: StreamScope): RafTracker {
    const fpsWindow = createFpsWindow();
    let active = false;
    let handle: number | null = null;

    return Object.freeze({
        fps: (): number | null => fpsWindow.fps(scope.performance.now()),
        start: (onFrame?: () => void): void => {
            if (active) {
                return;
            }

            active = true;
            fpsWindow.reset();

            const tick = (): void => {
                if (!active) {
                    return;
                }

                fpsWindow.push(scope.performance.now());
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

/**
 * Detach handlers from and close every session DataChannel, then forget them.
 * close() can throw while a channel is already closing; its handlers are
 * detached first, so teardown continues with the next channel.
 * @param channels - Session DataChannels.
 */
export function closeDataChannels(channels: Set<StreamDataChannelLike>): void {
    for (const channel of channels) {
        channel.onopen = null;
        channel.onmessage = null;

        try {
            channel.close();
        } catch {
            continue;
        }
    }

    channels.clear();
}

/**
 * Detach every RTCPeerConnection handler and close the connection.
 * @param pc - Session peer connection.
 */
export function closePeerConnection(pc: StreamPeerConnectionLike): void {
    pc.onicecandidate = null;
    pc.ondatachannel = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.oniceconnectionstatechange = null;
    pc.close();
}
