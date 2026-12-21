import type { DhwaChannels, DhwaPacket } from '../../domain/dhwa';
import { DHWA_CODEC_ID } from '../../domain/dhwa';

/**
 * Flush queued microtasks and one macrotask tick.
 * @returns Promise resolving on the next tick.
 */
export async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}

/**
 * Build a minimal frozen DhwaPacket for pipeline tests.
 * @param overrides - Partial field overrides.
 * @returns Frozen DhwaPacket.
 */
export function makePacket(
    overrides: Partial<{
        readonly channels: DhwaChannels;
        readonly codec: number;
        readonly flags: number;
        readonly frameId: number;
        readonly hostCaptureMs: number;
        readonly payload: Uint8Array;
        readonly sampleRate: number;
    }> = {}
): DhwaPacket {
    const payload = overrides.payload ?? new Uint8Array([0x01, 0x02, 0x03]);

    return Object.freeze({
        channels: overrides.channels ?? 2,
        codec: overrides.codec ?? DHWA_CODEC_ID.OPUS,
        flags: overrides.flags ?? 0,
        frameId: overrides.frameId ?? 0,
        hostCaptureMs: overrides.hostCaptureMs ?? 5000,
        payload,
        payloadLen: payload.byteLength,
        sampleRate: overrides.sampleRate ?? 48_000
    });
}
