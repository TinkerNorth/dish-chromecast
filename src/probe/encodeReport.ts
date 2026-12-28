import { expectDefined, type CapabilityReport } from '../domain/report';
import type { EncodedReport } from '../domain/reportTarget';

export type CompressionStreamCtor = new (
    format: CompressionFormat
) => CompressionStream;

export interface EncodeReportRuntime {
    readonly CompressionStream: CompressionStreamCtor | undefined;
    readonly encodeUtf8: (text: string) => Uint8Array<ArrayBuffer>;
}

const BASE64URL_ALPHABET =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Encode bytes as unpadded base64url (RFC 4648 section 5) in pure ES2021 so
 * encoding never depends on browser globals or Latin-1 string limits.
 * @param bytes - Bytes to encode.
 * @returns Text safe in a URL query.
 */
export function toBase64Url(bytes: Uint8Array): string {
    let output = '';

    for (let index = 0; index < bytes.length; index += 3) {
        const b0 = expectDefined(bytes[index], 'byte');
        const b1 = bytes[index + 1];
        const b2 = bytes[index + 2];
        const bits = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);

        output +=
            BASE64URL_ALPHABET.charAt((bits >> 18) & 0x3f) +
            BASE64URL_ALPHABET.charAt((bits >> 12) & 0x3f) +
            (b1 === undefined
                ? ''
                : BASE64URL_ALPHABET.charAt((bits >> 6) & 0x3f)) +
            (b2 === undefined ? '' : BASE64URL_ALPHABET.charAt(bits & 0x3f));
    }

    return output;
}

/**
 * Write bytes into a stream and close it.
 * @param writer - The stream's writer.
 * @param bytes - Bytes to write.
 * @returns A promise that settles once the stream is closed.
 */
async function pump(
    writer: WritableStreamDefaultWriter<BufferSource>,
    bytes: Uint8Array<ArrayBuffer>
): Promise<void> {
    await writer.write(bytes);
    await writer.close();
}

/**
 * Read a stream to its end.
 * @param reader - The stream's reader.
 * @returns Every chunk joined into one array.
 */
async function drain(
    reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let length = 0;

    for (;;) {
        const { done, value } = await reader.read();

        if (done) {
            break;
        }

        chunks.push(value);
        length += value.length;
    }

    const joined = new Uint8Array(length);
    let offset = 0;

    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
    }

    return joined;
}

/**
 * Deflate bytes through CompressionStream, acquiring both stream locks before
 * starting I/O and aborting or cancelling both sides on failure before
 * releasing the locks.
 * @param Compression - The CompressionStream class.
 * @param bytes - UTF-8 report bytes.
 * @returns The compressed bytes.
 */
async function deflate(
    Compression: CompressionStreamCtor,
    bytes: Uint8Array<ArrayBuffer>
): Promise<Uint8Array> {
    const stream = new Compression('deflate');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    try {
        const [, compressed] = await Promise.all([
            pump(writer, bytes),
            drain(reader)
        ]);

        return compressed;
    } catch (error) {
        await Promise.allSettled([writer.abort(error), reader.cancel(error)]);

        throw error;
    } finally {
        writer.releaseLock();
        reader.releaseLock();
    }
}

/**
 * Encode a report for a URL query: zlib-compressed where the device can
 * compress (CompressionStream 'deflate' exists from Chrome 80), falling back
 * to plain JSON when CompressionStream is absent or fails, then base64url.
 * @param report - The capability report.
 * @param runtime - UTF-8 encoder and optional CompressionStream constructor.
 * @returns The frozen encoded data and its format.
 */
export async function encodeReport(
    report: CapabilityReport,
    runtime: EncodeReportRuntime
): Promise<EncodedReport> {
    const bytes = runtime.encodeUtf8(JSON.stringify(report));
    const Compression = runtime.CompressionStream;

    if (Compression !== undefined) {
        try {
            return Object.freeze({
                data: toBase64Url(await deflate(Compression, bytes)),
                format: 'zlib'
            });
        } catch {
            // Fall back to uncompressed JSON below when deflate fails.
        }
    }

    return Object.freeze({ data: toBase64Url(bytes), format: 'json' });
}
