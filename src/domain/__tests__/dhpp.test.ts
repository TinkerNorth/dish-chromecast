import { describe, expect, test } from 'vitest';
import {
    createClockSync,
    decodeClockPacket,
    DHPP_KIND_PING,
    DHPP_KIND_PONG,
    DHPP_PACKET_BYTES,
    encodeClockPacket
} from '../dhpp';

describe('DHPP clock packets and createClockSync', () => {
    test('round-trips 32-byte PING and PONG packets and rejects malformed inputs', () => {
        const ping = encodeClockPacket({
            clientT0Ms: 120.5,
            hostNowMs: 0,
            kind: DHPP_KIND_PING,
            seq: 0x8000_0007
        });

        expect(ping.byteLength).toBe(DHPP_PACKET_BYTES);
        expect([...ping.subarray(0, 4)]).toEqual([0x44, 0x48, 0x50, 0x50]);
        expect(decodeClockPacket(ping)).toEqual({
            clientT0Ms: 120.5,
            hostNowMs: 0,
            kind: DHPP_KIND_PING,
            seq: 0x8000_0007
        });

        const pong = encodeClockPacket({
            clientT0Ms: 120.5,
            hostNowMs: 5000.25,
            kind: DHPP_KIND_PONG,
            seq: 7
        });
        const decodedPong = decodeClockPacket(pong.buffer);

        expect(decodedPong).toEqual({
            clientT0Ms: 120.5,
            hostNowMs: 5000.25,
            kind: DHPP_KIND_PONG,
            seq: 7
        });
        expect(Object.isFrozen(decodedPong)).toBe(false);

        expect(
            decodeClockPacket(new Uint8Array(DHPP_PACKET_BYTES - 1))
        ).toBeNull();

        for (let magicIdx = 0; magicIdx < 4; magicIdx += 1) {
            const badMagic = new Uint8Array(pong);

            badMagic[magicIdx] = 0;
            expect(decodeClockPacket(badMagic)).toBeNull();
        }

        const badKind = new Uint8Array(pong);

        badKind[4] = 9;
        expect(decodeClockPacket(badKind)).toBeNull();

        const badT0 = encodeClockPacket({
            clientT0Ms: Number.NaN,
            hostNowMs: 10,
            kind: DHPP_KIND_PONG,
            seq: 1
        });

        expect(decodeClockPacket(badT0)).toBeNull();

        const badHost = encodeClockPacket({
            clientT0Ms: 10,
            hostNowMs: Number.POSITIVE_INFINITY,
            kind: DHPP_KIND_PONG,
            seq: 1
        });

        expect(decodeClockPacket(badHost)).toBeNull();
    });

    test('tracks best min-RTT offset, converts host time, evicts old samples and resets', () => {
        const sync = createClockSync(2);

        expect(Object.isFrozen(sync)).toBe(true);
        expect(sync.rttMinMs()).toBeNull();
        expect(sync.hostToClientMs(100)).toBeNull();

        expect(sync.recordSample(100, 50, 90)).toBeNull();
        expect(sync.recordSample(Number.NaN, 50, 110)).toBeNull();
        expect(sync.recordSample(100, Number.NaN, 110)).toBeNull();
        expect(sync.recordSample(100, 50, Number.POSITIVE_INFINITY)).toBeNull();

        const first = sync.recordSample(100, 1000, 110);

        expect(first?.rttMs).toBe(10);
        expect(first?.offsetMs).toBe(-895);

        const second = sync.recordSample(200, 1100, 204);

        expect(second?.rttMs).toBe(4);
        expect(sync.rttMinMs()).toBe(4);
        expect(sync.hostToClientMs(1100)).toBe(202);
        expect(sync.hostToClientMs(Number.NaN)).toBeNull();

        sync.recordSample(300, 1200, 320);
        expect(sync.rttMinMs()).toBe(4);

        const fourth = sync.recordSample(400, 1300, 415);

        expect(fourth?.rttMs).toBe(15);
        expect(sync.rttMinMs()).toBe(15);
        expect(sync.hostToClientMs(1300)).toBe(407.5);

        const fifthTie = sync.recordSample(500, 1390, 515);

        expect(fifthTie?.rttMs).toBe(15);
        expect(sync.hostToClientMs(1300)).toBe(407.5);

        // Zero RTT sample is valid and beats any positive RTT.
        const zeroRtt = sync.recordSample(600, 1500, 600);

        expect(zeroRtt?.rttMs).toBe(0);
        expect(sync.rttMinMs()).toBe(0);
    });

    test('counts every accepted sample for the life of the tracker past its window', () => {
        const sync = createClockSync(2);

        expect(sync.totalSamples()).toBe(0);

        sync.recordSample(100, 50, 90);
        sync.recordSample(Number.NaN, 50, 110);
        expect(sync.totalSamples()).toBe(0);

        sync.recordSample(100, 1000, 110);
        sync.recordSample(200, 1100, 204);
        sync.recordSample(300, 1200, 320);
        expect(sync.rttMinMs()).toBe(4);
        expect(sync.totalSamples()).toBe(3);

        sync.recordSample(400, 1300, 415);
        expect(sync.totalSamples()).toBe(4);
    });
});
