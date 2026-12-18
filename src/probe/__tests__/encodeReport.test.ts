import { inflateSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { CapabilityReport } from '../../domain/report';
import { encodeReport, toBase64Url } from '../encodeReport';

const REPORT: CapabilityReport = {
    finishedAt: '2026-12-18T12:00:03.000Z',
    receiverVersion: '0.1.0',
    schema: 1,
    sections: {
        screen: { ok: true, value: { screen: [1920, 1080] } },
        webCodecs: { error: 'no answer within 10000 ms', ok: false }
    },
    startedAt: '2026-12-18T12:00:00.000Z'
};

/**
 * Decode unpadded base64url.
 * @param text - Encoded text.
 * @returns The bytes.
 */
function fromBase64Url(text: string): Buffer {
    return Buffer.from(text, 'base64url');
}

describe('toBase64Url', () => {
    test('uses the URL alphabet without padding', () => {
        expect(toBase64Url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_');
        expect(toBase64Url(new Uint8Array([0x61]))).toBe('YQ');
        expect(toBase64Url(new Uint8Array([]))).toBe('');
    });
});

describe('encodeReport', () => {
    test('compresses with zlib where the device can', async () => {
        const encoded = await encodeReport(
            REPORT,
            globalThis.CompressionStream
        );

        expect(encoded.format).toBe('zlib');
        expect(encoded.data).toMatch(/^[A-Za-z0-9_-]+$/u);
        expect(
            JSON.parse(
                inflateSync(fromBase64Url(encoded.data)).toString('utf8')
            )
        ).toEqual(REPORT);
    });

    test('sends plain JSON where the device cannot compress', async () => {
        const encoded = await encodeReport(REPORT, undefined);

        expect(encoded.format).toBe('json');
        expect(
            JSON.parse(fromBase64Url(encoded.data).toString('utf8'))
        ).toEqual(REPORT);
    });
});
