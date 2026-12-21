import type { StreamHealth } from '../domain/protocol';
import { createLivenessMonitor } from '../domain/streamLiveness';
import { classifyPeerLink } from './guards';
import type { StreamPeerConnectionLike } from './types';

export interface SessionHealth {
    readonly observeLiveness: (
        frames: number,
        pongs: number,
        nowMs: number
    ) => void;
    readonly reportDecoderFailed: () => void;
    readonly watchPeer: (pc: StreamPeerConnectionLike) => void;
}

interface HealthState {
    interrupted: boolean;
    reported: StreamHealth;
    silent: boolean;
}

/**
 * Create the health reporter of one stream session. It folds three cold
 * signals into one health and reports only changes: the liveness check the
 * session runs on its existing clock ping tick, the peer connection's state
 * events, and the decoder giving up. None of it runs per frame.
 *
 * An interrupted connection or a silent link is a stall the session can
 * recover from; a failed connection or decoder is final.
 * @param report - Receives each change of health.
 * @param isStopped - Whether the session has been torn down.
 * @returns Frozen SessionHealth.
 */
export function createSessionHealth(
    report: (health: StreamHealth) => void,
    isStopped: () => boolean
): SessionHealth {
    const liveness = createLivenessMonitor();
    const state: HealthState = {
        interrupted: false,
        reported: 'live',
        silent: false
    };
    const publish = (health: StreamHealth): void => {
        const final =
            state.reported === 'connection-failed' ||
            state.reported === 'decoder-failed';

        if (isStopped() || final || state.reported === health) {
            return;
        }

        state.reported = health;
        report(health);
    };
    const publishLink = (): void => {
        publish(state.interrupted || state.silent ? 'stalled' : 'live');
    };

    return Object.freeze({
        observeLiveness: (
            frames: number,
            pongs: number,
            nowMs: number
        ): void => {
            const verdict = liveness.observe(frames, pongs, nowMs);

            if (verdict !== 'unchanged') {
                state.silent = verdict === 'stalled';
                publishLink();
            }
        },
        reportDecoderFailed: (): void => {
            publish('decoder-failed');
        },
        watchPeer: (pc: StreamPeerConnectionLike): void => {
            const onStateChange = (): void => {
                const link = classifyPeerLink(pc);

                if (link === 'failed') {
                    publish('connection-failed');

                    return;
                }

                state.interrupted = link === 'interrupted';
                publishLink();
            };

            pc.onconnectionstatechange = onStateChange;
            pc.oniceconnectionstatechange = onStateChange;
        }
    });
}
