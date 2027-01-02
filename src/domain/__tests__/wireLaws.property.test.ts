import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { createMonotonicTimestampAnchor } from '../monotonicTimestamp';
import {
    computePercentiles,
    createFpsWindow,
    createInFlightDecodeRing,
    createSampleWindow,
    roundFixed,
    roundOrNull
} from '../rollingStats';
import { isOvertaken, serialDistance } from '../serialNumber';

const SEED = 0x4449_5348;
const NUM_RUNS = Number(process.env['FAST_CHECK_RUNS'] ?? 200);
const FC_OPTS: fc.Parameters<unknown> = {
    endOnFailure: true,
    numRuns: Number.isFinite(NUM_RUNS) && NUM_RUNS > 0 ? NUM_RUNS : 200,
    seed: SEED
};

const U32_ARB = fc.oneof(
    fc.constantFrom(
        0,
        1,
        999,
        1000,
        1001,
        0x7fff_ffff,
        0x8000_0000,
        0xffff_fc17,
        0xffff_ffff
    ),
    fc.integer({ max: 0xffff_ffff, min: 0 })
);

describe('serialNumber property laws', () => {
    test('serialDistance is reflexive, shift-invariant and antisymmetric away from the half-space antipode', async () => {
        await fc.assert(
            fc.property(U32_ARB, U32_ARB, U32_ARB, (a, b, shift) => {
                expect(serialDistance(a, a)).toBe(0);

                const shiftedA = (a + shift) >>> 0;
                const shiftedB = (b + shift) >>> 0;

                expect(serialDistance(shiftedA, shiftedB)).toBe(
                    serialDistance(a, b)
                );

                const ab = serialDistance(a, b);
                const ba = serialDistance(b, a);

                if (ab !== -0x8000_0000) {
                    expect(ab + ba).toBe(0);
                }
            }),
            FC_OPTS
        );
    });

    test('serialDistance is additive and transitive within the positive half-space', async () => {
        const smallStep = fc.integer({ max: 0x3fff_ffff, min: 1 });

        await fc.assert(
            fc.property(U32_ARB, smallStep, smallStep, (a, step1, step2) => {
                const b = (a + step1) >>> 0;
                const c = (b + step2) >>> 0;

                expect(serialDistance(a, b)).toBe(step1);
                expect(serialDistance(b, c)).toBe(step2);
                expect(serialDistance(a, c)).toBe(step1 + step2);
            }),
            FC_OPTS
        );
    });

    test('isOvertaken holds iff newerId is 1..1000 steps ahead modulo 2^32 and is irreflexive and asymmetric', async () => {
        await fc.assert(
            fc.property(
                U32_ARB,
                fc.integer({ max: 2000, min: -2000 }),
                (frameId, delta) => {
                    const newerId = (frameId + delta) >>> 0;
                    const overtaken = isOvertaken(frameId, newerId);

                    expect(isOvertaken(frameId, frameId)).toBe(false);
                    expect(overtaken).toBe(delta >= 1 && delta <= 1000);

                    if (overtaken) {
                        expect(isOvertaken(newerId, frameId)).toBe(false);
                    }
                }
            ),
            FC_OPTS
        );
    });
});

describe('monotonicTimestamp property laws', () => {
    test('always emits strictly increasing non-negative integers for arbitrary finite, non-finite and backward hostMs', async () => {
        const hostMsArb = fc.oneof(
            fc.double({ max: 1e9, min: -1e6, noNaN: false }),
            fc.constantFrom(
                Number.NaN,
                Number.POSITIVE_INFINITY,
                Number.NEGATIVE_INFINITY,
                -0,
                0,
                -1
            )
        );
        const stepArb = fc.double({ max: 100_000, min: -100, noNaN: true });
        const eventsArb = fc.array(fc.tuple(hostMsArb, stepArb, fc.boolean()), {
            maxLength: 50,
            minLength: 1
        });

        await fc.assert(
            fc.property(eventsArb, (events) => {
                const anchor = createMonotonicTimestampAnchor();
                let prev = -1;

                for (const [hostMs, fallbackStep, shouldReset] of events) {
                    if (shouldReset) {
                        anchor.reset();
                        prev = -1;
                    }

                    const ts = anchor.next(hostMs, fallbackStep);

                    expect(Number.isFinite(ts)).toBe(true);
                    expect(Number.isInteger(ts)).toBe(true);
                    expect(ts).toBeGreaterThanOrEqual(0);
                    expect(ts).toBeGreaterThan(prev);
                    prev = ts;
                }
            }),
            FC_OPTS
        );
    });

    test('anchors the first finite non-negative hostMs to 0 and preserves positive millisecond deltas', async () => {
        await fc.assert(
            fc.property(
                fc.double({ max: 1e7, min: 0, noNaN: true }),
                fc.double({ max: 10_000, min: 0.001, noNaN: true }),
                (baseMs, deltaMs) => {
                    const anchor = createMonotonicTimestampAnchor();
                    const nextMs = baseMs + deltaMs;
                    const expectedUs = Math.max(
                        1,
                        Math.round((nextMs - baseMs) * 1000)
                    );
                    const actualUs = anchor.next(baseMs, 16_667);

                    expect(actualUs).toBe(0);

                    const nextUs = anchor.next(nextMs, 16_667);

                    expect(nextUs).toBe(expectedUs);
                    expect(
                        Math.abs(
                            nextUs - Math.max(1, Math.round(deltaMs * 1000))
                        )
                    ).toBeLessThanOrEqual(1);
                }
            ),
            FC_OPTS
        );
    });
});

describe('rollingStats property laws', () => {
    test('roundFixed normalizes -0 to +0 and roundOrNull returns null on non-finite values', async () => {
        await fc.assert(
            fc.property(
                fc.double({ max: 1e6, min: -1e6, noNaN: true }),
                fc.integer({ max: 4, min: 0 }),
                (value, decimals) => {
                    const rounded = roundFixed(value, decimals);

                    expect(Object.is(rounded, -0)).toBe(false);
                    expect(roundOrNull(value, decimals)).toBe(rounded);
                }
            ),
            FC_OPTS
        );
        expect(Object.is(roundFixed(-0, 3), 0)).toBe(true);
        expect(roundOrNull(null)).toBeNull();
        expect(roundOrNull(Number.NaN)).toBeNull();
        expect(roundOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    });

    test('computePercentiles is permutation-invariant and preserves min <= p50 <= p95 <= max and min <= mean <= max', async () => {
        const sampleArb = fc.array(
            fc.oneof(
                fc.double({ max: 1e5, min: -1e5, noNaN: true }),
                fc.constantFrom(
                    Number.NaN,
                    Number.POSITIVE_INFINITY,
                    Number.NEGATIVE_INFINITY
                )
            ),
            { maxLength: 64, minLength: 0 }
        );

        await fc.assert(
            fc.property(sampleArb, (samples) => {
                const summary = computePercentiles(samples);
                const reversed = computePercentiles([...samples].reverse());
                const finiteCount = samples.filter((value) =>
                    Number.isFinite(value)
                ).length;

                expect(summary).toEqual(reversed);
                expect(summary.count).toBe(finiteCount);

                if (finiteCount === 0) {
                    expect(summary.min).toBeNull();
                    expect(summary.p50).toBeNull();
                    expect(summary.p95).toBeNull();
                    expect(summary.max).toBeNull();
                    expect(summary.mean).toBeNull();

                    return;
                }

                const { max, mean, min, p50, p95 } = summary;

                expect(min).not.toBeNull();
                expect(p50).not.toBeNull();
                expect(p95).not.toBeNull();
                expect(max).not.toBeNull();
                expect(mean).not.toBeNull();

                if (
                    min !== null &&
                    p50 !== null &&
                    p95 !== null &&
                    max !== null &&
                    mean !== null
                ) {
                    expect(min).toBeLessThanOrEqual(p50);
                    expect(p50).toBeLessThanOrEqual(p95);
                    expect(p95).toBeLessThanOrEqual(max);
                    expect(min).toBeLessThanOrEqual(mean);
                    expect(mean).toBeLessThanOrEqual(max);
                }
            }),
            FC_OPTS
        );
    });

    test('createSampleWindow matches computePercentiles over the latest capacity finite samples', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 32, min: 1 }),
                fc.array(fc.double({ max: 1000, min: -1000, noNaN: true }), {
                    maxLength: 80,
                    minLength: 0
                }),
                (capacity, values) => {
                    const window = createSampleWindow(capacity);

                    for (const value of values) {
                        window.push(value);
                    }

                    const expected = computePercentiles(
                        values.slice(-capacity)
                    );

                    expect(window.percentiles()).toEqual(expected);
                }
            ),
            FC_OPTS
        );
    });

    test('createFpsWindow reports positive finite FPS for strictly increasing timestamps within the window', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 2000, min: 100 }),
                fc.array(fc.integer({ max: 50, min: 1 }), {
                    maxLength: 40,
                    minLength: 2
                }),
                (windowMs, deltas) => {
                    const fpsWindow = createFpsWindow(windowMs);
                    let now = 1000;

                    fpsWindow.push(now);

                    for (const delta of deltas) {
                        now += delta;
                        fpsWindow.push(now);
                    }

                    const measured = fpsWindow.fps(now);

                    if (measured !== null) {
                        expect(Number.isFinite(measured)).toBe(true);
                        expect(measured).toBeGreaterThan(0);
                    }

                    fpsWindow.reset();
                    expect(fpsWindow.fps(now)).toBeNull();
                }
            ),
            FC_OPTS
        );
    });

    test('createInFlightDecodeRing obeys a bounded FIFO reference model', async () => {
        const opArb = fc.oneof(
            fc.record({
                arrivalMs: fc.integer({ max: 1000, min: 0 }),
                decodeStartMs: fc.integer({ max: 1000, min: 0 }),
                hostMs: fc.integer({ max: 1000, min: 0 }),
                kind: fc.constant('push' as const),
                timestampUs: fc.integer({ max: 20, min: 0 })
            }),
            fc.record({
                fallbackOldest: fc.boolean(),
                kind: fc.constant('take' as const),
                timestampUs: fc.integer({ max: 20, min: 0 })
            }),
            fc.record({
                kind: fc.constant('clear' as const)
            })
        );

        await fc.assert(
            fc.property(
                fc.integer({ max: 8, min: 1 }),
                fc.array(opArb, { maxLength: 60, minLength: 1 }),
                (capacity, ops) => {
                    const ring = createInFlightDecodeRing(capacity);
                    const model: {
                        readonly arrivalMs: number;
                        readonly decodeStartMs: number;
                        readonly hostMs: number;
                        readonly timestampUs: number;
                    }[] = [];

                    for (const op of ops) {
                        if (op.kind === 'clear') {
                            ring.clear();
                            model.length = 0;
                        } else if (op.kind === 'push') {
                            ring.push(
                                op.timestampUs,
                                op.arrivalMs,
                                op.decodeStartMs,
                                op.hostMs
                            );

                            if (model.length === capacity) {
                                model.shift();
                            }

                            model.push({
                                arrivalMs: op.arrivalMs,
                                decodeStartMs: op.decodeStartMs,
                                hostMs: op.hostMs,
                                timestampUs: op.timestampUs
                            });
                        } else {
                            const actual = ring.take(
                                op.timestampUs,
                                op.fallbackOldest
                            );
                            let idx = model.findIndex(
                                (item) => item.timestampUs === op.timestampUs
                            );

                            if (
                                idx === -1 &&
                                op.fallbackOldest &&
                                model.length > 0
                            ) {
                                idx = 0;
                            }

                            if (idx === -1) {
                                expect(actual).toBeNull();
                            } else {
                                const expected = model.splice(idx, 1)[0];

                                expect(actual).toEqual(
                                    expected === undefined
                                        ? null
                                        : {
                                              arrivalMs: expected.arrivalMs,
                                              decodeStartMs:
                                                  expected.decodeStartMs,
                                              hostMs: expected.hostMs
                                          }
                                );
                            }
                        }
                    }
                }
            ),
            FC_OPTS
        );
    });
});
