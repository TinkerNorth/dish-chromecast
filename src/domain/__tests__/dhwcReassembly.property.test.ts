import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
    chunkDhwcFrame,
    decodeDhwcChunk,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    type DhwcChunkMessage
} from '../dhwc';
import {
    createFrameReassembler,
    createKeyframeRequestGate,
    type DhwcFrameReassembler
} from '../dhwcReassembly';

const SEED = 0x4449_5348;
const NUM_RUNS = Number(process.env['FAST_CHECK_RUNS'] ?? 200);
const FC_OPTS: fc.Parameters<unknown> = {
    endOnFailure: true,
    numRuns: Number.isFinite(NUM_RUNS) && NUM_RUNS > 0 ? NUM_RUNS : 200,
    seed: SEED
};

interface ReassemblerModel {
    lastDropped: number;
    readonly maxPending: number;
    nowMs: number;
}

type ReassemblerCommand = fc.Command<ReassemblerModel, DhwcFrameReassembler>;

interface PushChunkParams {
    readonly advanceMs: number;
    readonly chunkCount: number;
    readonly chunkIdx: number;
    readonly flags: number;
    readonly frameOffset: number;
    readonly isReliable: boolean;
    readonly payload: Uint8Array;
}

/**
 * Push one chunk (possibly duplicated, out-of-order, reliable or unreliable,
 * with KEY/DESC/delta flags and u32-wraparound frame IDs) into the reassembler.
 */
class PushChunkCommand implements ReassemblerCommand {
    private readonly params: PushChunkParams;

    public constructor(params: PushChunkParams) {
        this.params = params;
    }

    public check(): boolean {
        return true;
    }

    public run(model: ReassemblerModel, real: DhwcFrameReassembler): void {
        const {
            advanceMs,
            chunkCount,
            chunkIdx,
            flags,
            frameOffset,
            isReliable,
            payload
        } = this.params;

        model.nowMs += advanceMs;

        const frameId = (0xffff_fff8 + frameOffset) >>> 0;
        const message: DhwcChunkMessage = {
            chunkCount,
            chunkIdx: chunkIdx % chunkCount,
            codec: DHWC_CODEC_ID.H264_ANNEXB,
            flags,
            frameId,
            hostDrawMs: model.nowMs,
            payload,
            payloadLen: payload.byteLength
        };
        const frame = real.push(message, model.nowMs, isReliable);
        const dropped = real.droppedIncomplete();

        expect(dropped).toBeGreaterThanOrEqual(model.lastDropped);
        model.lastDropped = dropped;

        if (frame !== null) {
            expect(frame.frameId).toBe(frameId);
            expect(frame.flags).toBe(flags);
            expect(frame.codec).toBe(DHWC_CODEC_ID.H264_ANNEXB);
            expect(frame.payload).toBeInstanceOf(Uint8Array);
        }
    }

    public toString(): string {
        const {
            advanceMs,
            chunkCount,
            chunkIdx,
            flags,
            frameOffset,
            isReliable
        } = this.params;

        return `Push(off=${frameOffset}, idx=${chunkIdx}/${chunkCount}, flags=${flags}, rel=${String(isReliable)}, +${advanceMs}ms)`;
    }
}

/**
 * Advance monotonic time and prune expired incomplete unreliable frames.
 */
class PruneCommand implements ReassemblerCommand {
    private readonly advanceMs: number;

    public constructor(advanceMs: number) {
        this.advanceMs = advanceMs;
    }

    public check(): boolean {
        return true;
    }

    public run(model: ReassemblerModel, real: DhwcFrameReassembler): void {
        model.nowMs += this.advanceMs;

        const expired = real.pruneExpired(model.nowMs);
        const dropped = real.droppedIncomplete();

        expect(expired).toBeGreaterThanOrEqual(0);
        expect(expired).toBeLessThanOrEqual(model.maxPending);
        expect(dropped).toBe(model.lastDropped + expired);
        model.lastDropped = dropped;
    }

    public toString(): string {
        return `Prune(+${this.advanceMs}ms)`;
    }
}

/**
 * Drain queued complete frames waiting behind older frames.
 */
class TakeNextCommand implements ReassemblerCommand {
    private readonly skipPayload: boolean;

    public constructor(skipPayload: boolean) {
        this.skipPayload = skipPayload;
    }

    public check(): boolean {
        return true;
    }

    public run(model: ReassemblerModel, real: DhwcFrameReassembler): void {
        const frame = real.takeNext(this.skipPayload);

        expect(real.droppedIncomplete()).toBe(model.lastDropped);

        if (frame !== null && this.skipPayload) {
            expect(frame.payload.byteLength).toBe(0);
        }
    }

    public toString(): string {
        return `TakeNext(skip=${String(this.skipPayload)})`;
    }
}

/**
 * Drain drop reports and confirm a second immediate drain returns empty.
 */
class DrainDropsCommand implements ReassemblerCommand {
    public check(): boolean {
        return true;
    }

    public run(_model: ReassemblerModel, real: DhwcFrameReassembler): void {
        const drops = real.drainDrops();

        for (const drop of drops) {
            expect(['incomplete-frame', 'reassembly-timeout']).toContain(
                drop.reason
            );
            expect(Number.isInteger(drop.frameId)).toBe(true);
        }

        expect(real.drainDrops()).toEqual([]);
    }

    public toString(): string {
        return 'DrainDrops()';
    }
}

/**
 * Query whether a non-overtaken keyframe is currently arriving.
 */
class IsKeyframeArrivingCommand implements ReassemblerCommand {
    private readonly advanceMs: number;
    private readonly lostOffset: number | null;

    public constructor(lostOffset: number | null, advanceMs: number) {
        this.lostOffset = lostOffset;
        this.advanceMs = advanceMs;
    }

    public check(): boolean {
        return true;
    }

    public run(model: ReassemblerModel, real: DhwcFrameReassembler): void {
        model.nowMs += this.advanceMs;

        const lostId =
            this.lostOffset === null
                ? null
                : (0xffff_fff8 + this.lostOffset) >>> 0;
        const arriving = real.isKeyframeArriving(lostId, model.nowMs);

        expect(typeof arriving).toBe('boolean');
        expect(real.droppedIncomplete()).toBe(model.lastDropped);
    }

    public toString(): string {
        return `IsKeyframeArriving(lost=${String(this.lostOffset)}, +${this.advanceMs}ms)`;
    }
}

/**
 * Reset the reassembler and confirm drop counters and queues clear completely.
 */
class ResetReassemblerCommand implements ReassemblerCommand {
    public check(): boolean {
        return true;
    }

    public run(model: ReassemblerModel, real: DhwcFrameReassembler): void {
        real.reset();
        model.lastDropped = 0;
        expect(real.droppedIncomplete()).toBe(0);
        expect(real.drainDrops()).toEqual([]);
        expect(real.takeNext()).toBeNull();
        expect(real.pruneExpired(model.nowMs + 1000)).toBe(0);
    }

    public toString(): string {
        return 'Reset()';
    }
}

describe('createFrameReassembler stateful property model', () => {
    test('maintains bounded drops, monotonic counters, clean drains and reset invariants across arbitrary command sequences', async () => {
        const commandsArb = fc.commands(
            [
                fc
                    .tuple(
                        fc.integer({ max: 20, min: 0 }),
                        fc.integer({ max: 4, min: 1 }),
                        fc.integer({ max: 3, min: 0 }),
                        fc.constantFrom(0, DHWC_FLAG.KEY, DHWC_FLAG.DESC),
                        fc.boolean(),
                        fc.integer({ max: 120, min: 0 }),
                        fc.uint8Array({ maxLength: 32, minLength: 0 })
                    )
                    .map(
                        ([
                            frameOffset,
                            chunkCount,
                            chunkIdx,
                            flags,
                            isReliable,
                            advanceMs,
                            payload
                        ]) =>
                            new PushChunkCommand({
                                advanceMs,
                                chunkCount,
                                chunkIdx,
                                flags,
                                frameOffset,
                                isReliable,
                                payload
                            })
                    ),
                fc
                    .integer({ max: 300, min: 0 })
                    .map((advanceMs) => new PruneCommand(advanceMs)),
                fc
                    .boolean()
                    .map((skipPayload) => new TakeNextCommand(skipPayload)),
                fc.constant(new DrainDropsCommand()),
                fc
                    .tuple(
                        fc.option(fc.integer({ max: 20, min: 0 }), {
                            nil: null
                        }),
                        fc.integer({ max: 300, min: 0 })
                    )
                    .map(
                        ([lostOffset, advanceMs]) =>
                            new IsKeyframeArrivingCommand(lostOffset, advanceMs)
                    ),
                fc.constant(new ResetReassemblerCommand())
            ],
            { maxCommands: 60 }
        );

        await fc.assert(
            fc.property(
                fc.integer({ max: 8, min: 1 }),
                fc.integer({ max: 80, min: 10 }),
                commandsArb,
                (maxPending, maxAgeMs, commands) => {
                    const setup = (): {
                        readonly model: ReassemblerModel;
                        readonly real: DhwcFrameReassembler;
                    } => ({
                        model: { lastDropped: 0, maxPending, nowMs: 100 },
                        real: createFrameReassembler(maxPending, maxAgeMs)
                    });

                    fc.modelRun(setup, commands);
                }
            ),
            FC_OPTS
        );
    });

    test('delivers every unexpired complete frame byte-identically under arbitrary chunk permutation and duplication', async () => {
        await fc.assert(
            fc.property(
                fc.uint8Array({ maxLength: 2048, minLength: 0 }),
                fc.integer({ max: 256, min: 16 }),
                fc.boolean(),
                fc.integer({ max: 0xffff_ffff, min: 0 }),
                fc.array(fc.integer({ max: 255, min: 0 }), {
                    maxLength: 32,
                    minLength: 1
                }),
                (payload, maxChunkPayload, isReliable, frameId, permSeed) => {
                    const encoded = chunkDhwcFrame(
                        {
                            codec: DHWC_CODEC_ID.VP9,
                            flags: DHWC_FLAG.KEY,
                            frameId,
                            hostDrawMs: 10,
                            payload
                        },
                        Math.max(
                            maxChunkPayload,
                            Math.ceil(payload.byteLength / 255),
                            1
                        )
                    );
                    const chunks = encoded
                        .map((bytes) => decodeDhwcChunk(bytes))
                        .filter(
                            (chunk): chunk is DhwcChunkMessage => chunk !== null
                        );
                    const indexed = chunks.map((chunk, idx) => ({
                        chunk,
                        key: permSeed[idx % permSeed.length] ?? idx
                    }));

                    indexed.sort((left, right) => left.key - right.key);

                    const reassembler = createFrameReassembler(8, 80);
                    const delivered: Uint8Array[] = [];

                    // Duplicate the first chunk of a multi-chunk frame to verify idempotence.
                    const first = indexed[0]?.chunk;
                    const ordered = indexed.map((entry) => entry.chunk);
                    const stream =
                        ordered.length >= 2 && first !== undefined
                            ? [first, ...ordered]
                            : ordered;

                    for (const chunk of stream) {
                        const out = reassembler.push(chunk, 100, isReliable);

                        if (out !== null) {
                            delivered.push(Uint8Array.from(out.payload));
                        }
                    }

                    expect(delivered).toEqual([payload]);
                    expect(reassembler.droppedIncomplete()).toBe(0);
                }
            ),
            FC_OPTS
        );
    });

    test('never expires reliable incomplete frames regardless of elapsed time', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 100, min: 1 }),
                fc.integer({ max: 10_000, min: 1 }),
                fc.uint8Array({ maxLength: 64, minLength: 1 }),
                (ageLimitMs, elapsedMs, chunkPayload) => {
                    const reassembler = createFrameReassembler(8, ageLimitMs);
                    const chunk0: DhwcChunkMessage = {
                        chunkCount: 2,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_ANNEXB,
                        flags: 0,
                        frameId: 1,
                        hostDrawMs: 10,
                        payload: chunkPayload,
                        payloadLen: chunkPayload.byteLength
                    };

                    expect(reassembler.push(chunk0, 10, true)).toBeNull();
                    expect(
                        reassembler.pruneExpired(10 + ageLimitMs + elapsedMs)
                    ).toBe(0);
                    expect(reassembler.droppedIncomplete()).toBe(0);
                }
            ),
            FC_OPTS
        );
    });
});

describe('createKeyframeRequestGate property laws', () => {
    test('enforces the minimum interval and counts exact grants across arbitrary timestamps', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 1000, min: 0 }),
                fc.array(
                    fc.oneof(
                        fc.integer({ max: 5000, min: 0 }),
                        fc.constantFrom(
                            Number.NaN,
                            Number.POSITIVE_INFINITY,
                            Number.NEGATIVE_INFINITY
                        )
                    ),
                    { maxLength: 40, minLength: 1 }
                ),
                (minIntervalMs, timestamps) => {
                    const gate = createKeyframeRequestGate(minIntervalMs);
                    let lastGranted: number | null = null;
                    let expectedCount = 0;

                    for (const nowMs of timestamps) {
                        const granted = gate.tryAcquire(nowMs);

                        if (!Number.isFinite(nowMs)) {
                            expect(granted).toBe(false);
                        } else if (
                            lastGranted !== null &&
                            nowMs - lastGranted < minIntervalMs
                        ) {
                            expect(granted).toBe(false);
                        } else {
                            expect(granted).toBe(true);
                            lastGranted = nowMs;
                            expectedCount += 1;
                        }

                        expect(gate.count()).toBe(expectedCount);
                    }

                    gate.reset();
                    expect(gate.count()).toBe(0);
                }
            ),
            FC_OPTS
        );
    });
});
