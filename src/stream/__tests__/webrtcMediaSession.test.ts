import { describe, expect, test } from 'vitest';
import {
    createFakeDataChannel,
    createFakeStage,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import { startWebRtcMediaSession } from '../webrtcMediaSession';

describe('startWebRtcMediaSession', () => {
    test('rejects when RTCPeerConnection or MediaStream is unavailable', async () => {
        const noPc = createFakeStreamEnv({ noPeerConnection: true });
        const stage = createFakeStage();

        await expect(
            startWebRtcMediaSession(noPc.scope, stage.port, {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webrtc-media',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: 'video',
                sessionId: 's-1',
                unorderedVideo: false
            })
        ).rejects.toThrow('WebRTC is not supported on this device');

        const noMs = createFakeStreamEnv({ noMediaStream: true });

        await expect(
            startWebRtcMediaSession(noMs.scope, stage.port, {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webrtc-media',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: 'video',
                sessionId: 's-2',
                unorderedVideo: false
            })
        ).rejects.toThrow('WebRTC is not supported on this device');
    });

    test('runs full webrtc-media lifecycle with audio, hints, meta ping/pong, rVFC E2E matching, stats and teardown', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        let renderingCalls = 0;
        const started = await startWebRtcMediaSession(env.scope, stage.port, {
            audio: true,
            audioRender: 'auto',
            hintMs: 10,
            mode: 'webrtc-media',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => {
                renderingCalls += 1;
            },
            present: 'immediate',
            render: 'video',
            sessionId: 's-1',
            unorderedVideo: false
        });
        const pc = env.pcs[0];

        expect(pc).toBeDefined();
        expect(started.offer).toEqual({
            sdp: 'v=0\r\n;fake-offer',
            sessionId: 's-1'
        });
        expect(pc?.transceivers.map((tr) => tr.kind)).toEqual([
            'video',
            'audio'
        ]);
        expect(pc?.transceivers[0]?.receiver.playoutDelayHint).toBe(0.01);
        expect(pc?.transceivers[0]?.receiver.jitterBufferTarget).toBe(10);

        const metaChannel = pc?.channels[0];

        expect(metaChannel?.label).toBe('meta');
        metaChannel?.emitOpen();
        env.fireTimeouts();
        env.fireIntervals();
        expect(metaChannel?.sent.length).toBeGreaterThanOrEqual(6);

        metaChannel?.setSendThrows(true);
        env.fireIntervals();
        metaChannel?.setSendThrows(false);

        metaChannel?.setReadyState('closed');
        env.fireIntervals();
        metaChannel?.setReadyState('open');

        metaChannel?.emitMessage('not-json');
        metaChannel?.emitMessage(
            JSON.stringify({ senderNowMs: 5000, t: 'pong', t0: 998 })
        );
        metaChannel?.emitMessage(
            JSON.stringify({ drawMs: 5010, rtpTs: 90_000, t: 'frame' })
        );

        const incomingMeta = createFakeDataChannel('meta', 'open');
        const otherDc = createFakeDataChannel('other', 'open');

        pc?.emitDataChannel(otherDc);
        pc?.emitDataChannel(incomingMeta);
        incomingMeta.setCloseThrows(true);

        let trackStopped = 0;

        pc?.emitTrack({
            kind: 'video',
            stop: (): void => {
                trackStopped += 1;
            }
        });
        pc?.emitTrack(
            {
                kind: 'audio',
                stop: (): void => {
                    trackStopped += 1;
                }
            },
            { playoutDelayHint: null }
        );
        pc?.emitTrack(
            { kind: 'video' },
            { jitterBufferTarget: null, playoutDelayHint: null }
        );

        expect(renderingCalls).toBe(1);
        expect(stage.playCalls()).toBe(3);

        stage.emitRvfc(1020, {
            expectedDisplayTime: 1026,
            presentationTime: 1020,
            receiveTime: 1018,
            rtpTimestamp: 90_000
        });
        env.advanceTime(16);
        stage.emitRvfc(1036, {
            receiveTime: 0,
            rtpTimestamp: 90_000
        });

        env.advanceTime(500);
        env.fireRaf();
        stage.setPlaybackQuality({
            droppedVideoFrames: 1,
            totalVideoFrames: 60
        });
        pc?.setConnectionState('connected');
        pc?.setStats(
            new Map<string, unknown>([
                ['c1', { mimeType: 'video/H264', type: 'codec' }],
                [
                    'v1',
                    {
                        codecId: 'c1',
                        frameHeight: 1080,
                        framesDecoded: 60,
                        framesDropped: 1,
                        framesPerSecond: 60,
                        framesReceived: 61,
                        frameWidth: 1920,
                        kind: 'video',
                        timestamp: 1500,
                        type: 'inbound-rtp'
                    }
                ]
            ])
        );

        await started.session.applyAnswer('v=0\r\n;answer');
        await started.session.addIceCandidate({
            candidate: 'candidate:1 1 UDP 1 192.0.2.1 5000 typ host',
            sdpMid: '0',
            sdpMLineIndex: 0
        });

        const snapshot = await started.session.getMetrics();

        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(snapshot.mode).toBe('webrtc-media');
        expect(snapshot.state).toBe('connected');
        expect(snapshot.metrics).toMatchObject({
            codec: 'video/H264',
            e2eP50Ms: 17,
            fps: 60,
            frameHeight: 1080,
            framesDecoded: 60,
            framesDropped: 1,
            framesReceived: 61,
            frameWidth: 1920,
            playbackDropped: 1,
            playbackTotal: 60,
            rttMs: 2,
            rvfcFps: 62.5,
            rxInternalMs: 8
        });

        // After a long pause and steady 60 FPS rVFC frames, rolling rvfcFps reports 60.0.
        env.advanceTime(3000);

        for (let idx = 0; idx < 65; idx += 1) {
            const now = env.scope.performance.now();

            stage.emitRvfc(now, { presentationTime: now });
            env.advanceTime(1000 / 60);
        }

        const rolledSnapshot = await started.session.getMetrics();

        expect(rolledSnapshot.metrics).toMatchObject({
            rvfcFps: 60
        });

        started.session.stop();
        started.session.stop();
        expect(trackStopped).toBe(2);
        expect(pc?.closed()).toBe(true);
        expect(stage.clearCalls()).toBe(1);

        const afterStop = await started.session.getMetrics();

        expect(afterStop).toEqual({
            metrics: null,
            mode: 'webrtc-media',
            sessionId: 's-1',
            state: 'closed'
        });
    });

    test('cleans up on offer failure, handles no-rVFC devices and guards post-stop callbacks', async () => {
        const failEnv = createFakeStreamEnv({
            pcOptions: { offerThrows: new Error('offer failed') }
        });
        const failStage = createFakeStage({ hasRvfc: false });

        await expect(
            startWebRtcMediaSession(failEnv.scope, failStage.port, {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webrtc-media',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: 'video',
                sessionId: 's-fail',
                unorderedVideo: false
            })
        ).rejects.toThrow('offer failed');
        expect(failStage.clearCalls()).toBe(1);

        const env = createFakeStreamEnv();
        const stage = createFakeStage({ hasRvfc: true });
        const started = await startWebRtcMediaSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            hintMs: null,
            mode: 'webrtc-media',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: 'video',
            sessionId: 's-stop-guard',
            unorderedVideo: false
        });
        const pc = env.pcs[0];
        const metaChannel = pc?.channels[0];
        const savedOnOpen = metaChannel?.onopen;
        const savedOnMessage = metaChannel?.onmessage;
        const savedOnTrack = pc?.ontrack;
        const savedOnDc = pc?.ondatachannel;

        stage.emitRvfc(1000, {
            presentationTime: 1000,
            rtpTimestamp: 123
        });

        const preSyncMetrics = await started.session.getMetrics();

        expect(preSyncMetrics.metrics).toMatchObject({
            e2eP50Ms: null,
            playbackDropped: null,
            playbackTotal: null,
            rvfcFps: null
        });

        const rvfcHolder: {
            onFrame: ((now: number, meta: object) => void) | null;
        } = { onFrame: null };
        const leakyStage = createFakeStage({ hasRvfc: true });
        const leakyMountVideo = leakyStage.port.mountVideo;
        const patchedStage = {
            ...leakyStage.port,
            mountVideo: (
                muted: boolean
            ): ReturnType<typeof leakyMountVideo> => {
                const handle = leakyMountVideo(muted);

                return {
                    ...handle,
                    cancelVideoFrameCallback: (): void => undefined,
                    requestVideoFrameCallback: (
                        onFrame: (now: number, meta: object) => void
                    ): number => {
                        rvfcHolder.onFrame = onFrame;

                        return 7;
                    }
                };
            }
        };
        const leakySession = await startWebRtcMediaSession(
            env.scope,
            patchedStage,
            {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webrtc-media',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: 'video',
                sessionId: 's-rvfc-guard',
                unorderedVideo: false
            }
        );
        const leakyPc = env.pcs[1];
        const leakyMeta = leakyPc?.channels[0];

        leakyMeta?.emitMessage(
            JSON.stringify({ drawMs: 500, rtpTs: null, t: 'frame' })
        );
        rvfcHolder.onFrame?.(1000, { presentationTime: 1000 });
        leakySession.session.stop();
        rvfcHolder.onFrame?.(1016, { presentationTime: 1016 });

        started.session.stop();
        savedOnOpen?.();
        savedOnMessage?.({ data: '{}' });
        savedOnTrack?.({ track: { kind: 'video' } });
        savedOnDc?.({ channel: createFakeDataChannel('meta') });
    });
});
