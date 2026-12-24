import type {
    StreamAudioHandle,
    StreamCanvasHandle,
    StreamStagePort,
    StreamVideoHandle,
    VideoFrameMetadataLike,
    VideoPlaybackQualityLike
} from './types';

/**
 * Read a numeric property from an unknown playback quality object.
 * @param quality - Value returned by getVideoPlaybackQuality().
 * @param key - Field name.
 * @returns Finite number or null.
 */
function readQualityField(quality: object, key: string): number | null {
    const value: unknown = Reflect.get(quality, key);

    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Wrap an HTMLVideoElement in a Chrome 90 safe StreamVideoHandle that
 * feature-detects requestVideoFrameCallback and getVideoPlaybackQuality.
 * @param video - Mounted HTMLVideoElement.
 * @returns Frozen StreamVideoHandle.
 */
function wrapVideoElement(video: HTMLVideoElement): StreamVideoHandle {
    const readRvfc = (): unknown =>
        Reflect.get(video, 'requestVideoFrameCallback');
    const readCancelRvfc = (): unknown =>
        Reflect.get(video, 'cancelVideoFrameCallback');
    const readQualityFn = (): unknown =>
        Reflect.get(video, 'getVideoPlaybackQuality');

    return Object.freeze({
        cancelVideoFrameCallback: (handle: number): void => {
            const cancel = readCancelRvfc();

            if (typeof cancel === 'function') {
                Reflect.apply(cancel, video, [handle]);
            }
        },
        getPlaybackQuality: (): VideoPlaybackQualityLike | null => {
            const getter = readQualityFn();

            if (typeof getter !== 'function') {
                return null;
            }

            const quality: unknown = Reflect.apply(getter, video, []);

            if (typeof quality !== 'object' || quality === null) {
                return null;
            }

            const total = readQualityField(quality, 'totalVideoFrames');
            const dropped = readQualityField(quality, 'droppedVideoFrames');

            if (total === null || dropped === null) {
                return null;
            }

            return Object.freeze({
                droppedVideoFrames: dropped,
                totalVideoFrames: total
            });
        },
        hasRvfc: (): boolean => typeof readRvfc() === 'function',
        onFirstPicture: (listener: () => void): void => {
            video.addEventListener('loadeddata', listener, { once: true });
        },
        pause: (): void => {
            video.pause();
        },
        play: async (): Promise<void> => {
            try {
                await video.play();
            } catch {
                // play() rejects on autoplay policy or when a new srcObject
                // aborts the pending load; autoplay retries on the next track.
            }
        },
        requestVideoFrameCallback: (
            onFrame: (now: number, metadata: VideoFrameMetadataLike) => void
        ): number => {
            const request = readRvfc();

            if (typeof request !== 'function') {
                return 0;
            }

            const handle: unknown = Reflect.apply(request, video, [onFrame]);

            return typeof handle === 'number' ? handle : 0;
        },
        setSrcObject: (stream: unknown): void => {
            Reflect.set(video, 'srcObject', stream);
        }
    });
}

/**
 * Wrap an HTMLAudioElement in a minimal frozen StreamAudioHandle.
 * @param audio - Mounted hidden HTMLAudioElement.
 * @returns Frozen StreamAudioHandle.
 */
function wrapAudioElement(audio: HTMLAudioElement): StreamAudioHandle {
    return Object.freeze({
        pause: (): void => {
            audio.pause();
        },
        play: async (): Promise<void> => {
            try {
                await audio.play();
            } catch {
                // play() rejects on autoplay policy or when srcObject is
                // cleared during teardown; the autoplay attribute retries.
            }
        },
        setSrcObject: (stream: unknown): void => {
            Reflect.set(audio, 'srcObject', stream);
        },
        unmount: (): void => {
            audio.remove();
        }
    });
}

/**
 * Wrap an HTMLCanvasElement in a minimal frozen StreamCanvasHandle.
 * @param canvas - Mounted HTMLCanvasElement.
 * @returns Frozen StreamCanvasHandle.
 */
function wrapCanvasElement(canvas: HTMLCanvasElement): StreamCanvasHandle {
    return Object.freeze({
        getContext: (contextId: string, options?: object): unknown =>
            canvas.getContext(contextId, options),
        getHeight: (): number => canvas.height,
        getWidth: (): number => canvas.width,
        resize: (width: number, height: number): void => {
            canvas.width = width;
            canvas.height = height;
        }
    });
}

/**
 * Find the #streamStage element that mounts fullscreen video or canvas surfaces.
 * @param doc - Page document.
 * @returns The #streamStage HTMLElement.
 */
export function requireStreamStage(doc: Document): HTMLElement {
    const stage = doc.getElementById('streamStage');

    if (stage === null) {
        throw new Error('the page has no #streamStage element');
    }

    return stage;
}

/**
 * Create a DOM-backed StreamStagePort that mounts a fresh canvas or video
 * element per stream session and hides and clears the container on stop.
 * @param doc - Page document.
 * @param stage - Fullscreen stage container element.
 * @returns Frozen StreamStagePort.
 */
export function createDomStreamStage(
    doc: Document,
    stage: HTMLElement
): StreamStagePort {
    return Object.freeze({
        clear: (): void => {
            stage.replaceChildren();
            stage.hidden = true;
        },
        mountAudio: (): StreamAudioHandle => {
            const audio = doc.createElement('audio');

            audio.autoplay = true;
            audio.hidden = true;
            audio.muted = false;
            stage.append(audio);

            return wrapAudioElement(audio);
        },
        mountCanvas: (): StreamCanvasHandle => {
            const canvas = doc.createElement('canvas');

            canvas.className = 'streamSurface';
            stage.replaceChildren(canvas);
            stage.hidden = false;

            return wrapCanvasElement(canvas);
        },
        mountVideo: (muted: boolean): StreamVideoHandle => {
            const video = doc.createElement('video');

            video.autoplay = true;
            video.className = 'streamSurface';
            video.muted = muted;
            video.playsInline = true;
            stage.replaceChildren(video);
            stage.hidden = false;

            return wrapVideoElement(video);
        }
    });
}
