import { inflateSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';
import type { CapabilityReport } from '../../domain/report';
import {
    encodeReport,
    toBase64Url,
    type EncodeReportRuntime
} from '../encodeReport';

const REPORT: CapabilityReport = {
    finishedAt: '2026-12-18T12:00:03.000Z',
    receiverVersion: '0.1.0',
    schema: 1,
    sections: {
        apis: { ok: true, value: { webGpu: false } },
        audio: { ok: true, value: { available: true } },
        decodingInfo: { ok: true, value: { available: true } },
        frameRate: { ok: true, value: { fps: 60 } },
        identity: { ok: true, value: { note: 'café 🎬 日本語' } },
        mediaSource: { ok: true, value: { available: true } },
        screen: { ok: true, value: { screen: [1920, 1080] } },
        video: { ok: true, value: { available: true } },
        webCodecs: { error: 'no answer within 10000 ms', ok: false },
        webGl: { ok: true, value: { available: true } },
        webRtc: { ok: true, value: { available: true } }
    },
    startedAt: '2026-12-18T12:00:00.000Z'
};

const encodeUtf8 = (text: string): Uint8Array<ArrayBuffer> =>
    new TextEncoder().encode(text);

/**
 * Decode unpadded base64url.
 * @param text - Encoded text.
 * @returns The decoded bytes.
 */
function fromBase64Url(text: string): Buffer {
    return Buffer.from(text, 'base64url');
}

/**
 * Build an EncodeReportRuntime with the supplied CompressionStream.
 * @param compression - Optional CompressionStream constructor.
 * @returns The runtime.
 */
function runtimeWith(
    compression: typeof CompressionStream | undefined
): EncodeReportRuntime {
    return {
        CompressionStream: compression,
        encodeUtf8
    };
}

describe('toBase64Url', () => {
    test('encodes 0, 1 and 2 padding cases, URL characters and empty bytes', () => {
        expect(toBase64Url(new Uint8Array([]))).toBe('');
        expect(toBase64Url(new Uint8Array([0x61]))).toBe('YQ');
        expect(toBase64Url(new Uint8Array([0x61, 0x62]))).toBe('YWI');
        expect(toBase64Url(new Uint8Array([0x61, 0x62, 0x63]))).toBe('YWJj');
        expect(toBase64Url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_');
        expect(toBase64Url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
        expect(toBase64Url(new Uint8Array([0xff]))).toBe('_w');
    });

    test('round-trips non-ASCII UTF-8 bytes cleanly', () => {
        const text = 'café 🎬 日本語 - Cast';
        const encoded = toBase64Url(encodeUtf8(text));

        expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
        expect(fromBase64Url(encoded).toString('utf8')).toBe(text);
    });

    test('encodes multi-chunk payloads across chunk and mod-3 boundaries identically to Node base64url', () => {
        for (const length of [3071, 3072, 3073, 4095, 4096, 4097, 6144, 8192]) {
            const bytes = new Uint8Array(length);

            for (let index = 0; index < length; index += 1) {
                bytes[index] = (index * 31 + 17) & 0xff;
            }

            expect(toBase64Url(bytes)).toBe(
                Buffer.from(bytes).toString('base64url')
            );
        }
    });
});

describe('encodeReport', () => {
    test('compresses with zlib and freezes the encoded report', async () => {
        const encoded = await encodeReport(
            REPORT,
            runtimeWith(globalThis.CompressionStream)
        );

        expect(encoded.format).toBe('zlib');
        expect(encoded.data).toMatch(/^[A-Za-z0-9_-]+$/u);
        expect(Object.isFrozen(encoded)).toBe(true);
        expect(
            JSON.parse(
                inflateSync(fromBase64Url(encoded.data)).toString('utf8')
            )
        ).toEqual(REPORT);
    });

    test('reassembles multi-chunk CompressionStream output in order', async () => {
        /**
         * Fake CompressionStream that emits two separate chunks regardless of input.
         */
        class MultiChunkCompressionStream {
            public readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            public readonly writable: WritableStream<BufferSource>;

            public constructor() {
                this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
                    start(controller): void {
                        controller.enqueue(new Uint8Array([1, 2]));
                        controller.enqueue(new Uint8Array([3, 4, 5]));
                        controller.close();
                    }
                });
                this.writable = new WritableStream<BufferSource>({
                    write(): void {
                        return;
                    }
                });
            }
        }

        const encoded = await encodeReport(
            REPORT,
            runtimeWith(MultiChunkCompressionStream)
        );

        expect(encoded).toEqual({
            data: toBase64Url(new Uint8Array([1, 2, 3, 4, 5])),
            format: 'zlib'
        });
        expect(Object.isFrozen(encoded)).toBe(true);
    });

    test('falls back to frozen plain JSON when CompressionStream is absent', async () => {
        const encoded = await encodeReport(REPORT, runtimeWith(undefined));

        expect(encoded.format).toBe('json');
        expect(Object.isFrozen(encoded)).toBe(true);
        expect(
            JSON.parse(fromBase64Url(encoded.data).toString('utf8'))
        ).toEqual(REPORT);
    });

    test('falls back to frozen plain JSON when CompressionStream constructor throws', async () => {
        /**
         * Fake CompressionStream whose constructor rejects deflate.
         */
        class ThrowingCompressionStream {
            public readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            public readonly writable: WritableStream<BufferSource>;

            public constructor() {
                this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>();
                this.writable = new WritableStream<BufferSource>();
                throw new RangeError('deflate unsupported');
            }
        }

        const encoded = await encodeReport(
            REPORT,
            runtimeWith(ThrowingCompressionStream)
        );

        expect(encoded.format).toBe('json');
        expect(Object.isFrozen(encoded)).toBe(true);
        expect(
            JSON.parse(fromBase64Url(encoded.data).toString('utf8'))
        ).toEqual(REPORT);
    });

    test('falls back to frozen plain JSON and releases stream locks when compression write fails mid-stream', async () => {
        const cancelled = vi.fn<() => void>();
        const created: {
            readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            readonly writable: WritableStream<BufferSource>;
        }[] = [];

        /**
         * Fake CompressionStream that fails during write and tracks cleanup.
         */
        class FailingCompressionStream {
            public readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            public readonly writable: WritableStream<BufferSource>;

            public constructor() {
                this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
                    cancel(): void {
                        cancelled();
                    },
                    pull(): Promise<void> {
                        return new Promise(() => undefined);
                    }
                });
                this.writable = new WritableStream<BufferSource>({
                    write(): Promise<void> {
                        return Promise.reject(new Error('stream broken'));
                    }
                });
                created.push({
                    readable: this.readable,
                    writable: this.writable
                });
            }
        }

        const encoded = await encodeReport(
            REPORT,
            runtimeWith(FailingCompressionStream)
        );

        expect(encoded.format).toBe('json');
        expect(Object.isFrozen(encoded)).toBe(true);
        expect(
            JSON.parse(fromBase64Url(encoded.data).toString('utf8'))
        ).toEqual(REPORT);
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(created[0]?.readable.locked).toBe(false);
        expect(created[0]?.writable.locked).toBe(false);
    });

    test('aborts writable stream and releases locks when readable pull fails mid-stream', async () => {
        const aborted = vi.fn<() => void>();
        const created: {
            readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            readonly writable: WritableStream<BufferSource>;
        }[] = [];

        /**
         * Fake CompressionStream whose readable side rejects while write resolves asynchronously.
         */
        class ReadFailingCompressionStream {
            public readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
            public readonly writable: WritableStream<BufferSource>;

            public constructor() {
                this.readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
                    pull(): Promise<void> {
                        return Promise.reject(new Error('read broken'));
                    }
                });
                this.writable = new WritableStream<BufferSource>({
                    abort(): void {
                        aborted();
                    },
                    write(): Promise<void> {
                        return new Promise((resolve) => {
                            setTimeout(resolve, 0);
                        });
                    }
                });
                created.push({
                    readable: this.readable,
                    writable: this.writable
                });
            }
        }

        const encoded = await encodeReport(
            REPORT,
            runtimeWith(ReadFailingCompressionStream)
        );

        expect(encoded.format).toBe('json');
        expect(Object.isFrozen(encoded)).toBe(true);
        expect(
            JSON.parse(fromBase64Url(encoded.data).toString('utf8'))
        ).toEqual(REPORT);
        expect(aborted).toHaveBeenCalledTimes(1);
        expect(created[0]?.readable.locked).toBe(false);
        expect(created[0]?.writable.locked).toBe(false);
    });
});
