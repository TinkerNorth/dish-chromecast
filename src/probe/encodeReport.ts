import type { CapabilityReport } from '../domain/report';
import type { EncodedReport } from '../domain/reportTarget';

/**
 * Encode bytes as unpadded base64url.
 * @param bytes - Bytes to encode.
 * @returns Text safe in a URL query.
 */
export function toBase64Url(bytes: Uint8Array): string {
    let binary = '';

    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }

    return btoa(binary)
        .replace(/\+/gu, '-')
        .replace(/\//gu, '_')
        .replace(/=+$/u, '');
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
 * Encode a report for a URL query: zlib-compressed where the device can
 * compress (CompressionStream 'deflate' exists from Chrome 80), plain JSON
 * otherwise, then base64url.
 * @param report - The capability report.
 * @param Compression - The CompressionStream class, when the device has it.
 * @returns The encoded data and its format.
 */
export async function encodeReport(
    report: CapabilityReport,
    Compression: typeof CompressionStream | undefined
): Promise<EncodedReport> {
    const bytes = new TextEncoder().encode(JSON.stringify(report));

    if (Compression === undefined) {
        return { data: toBase64Url(bytes), format: 'json' };
    }

    const stream = new Compression('deflate');
    const [, compressed] = await Promise.all([
        pump(stream.writable.getWriter(), bytes),
        drain(stream.readable.getReader())
    ]);

    return { data: toBase64Url(compressed), format: 'zlib' };
}
