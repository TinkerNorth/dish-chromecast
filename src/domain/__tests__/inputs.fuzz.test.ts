import { afterAll, describe, expect, test } from 'vitest';
import {
    createPrng,
    objectPrototypeKeys,
    POLLUTION_KEYS,
    type Prng
} from '../../test/prng';
import {
    deepFreeze,
    describeError,
    toJsonValue,
    type JsonValue
} from '../report';
import {
    buildReportUrl,
    isPrivateIpv4,
    parseDeviceLabel,
    parseReportTarget
} from '../reportTarget';
import {
    computeDeltaPerCount,
    extractWebRtcStats,
    parseMetaChannelMessage,
    type StatsReportLike,
    type WebRtcStatsCursor
} from '../webrtcStats';

const SEEDS: readonly number[] = [5, 13, 31_337, 0xfeedface];
const ITERATIONS = 300;
const PROTOTYPE_KEYS = objectPrototypeKeys();

const URL_FRAGMENTS: readonly string[] = [
    'http://',
    'https://',
    'HTTP://',
    'http:\\\\',
    '10.0.0.2',
    '10.0.0.02',
    '0x0a.0.0.1',
    '012.0.0.1',
    '127.1',
    '172.16.5.4',
    '172.32.0.1',
    '192.168.0.1',
    '8.8.8.8',
    'localhost',
    '[::1]',
    'user:pass@',
    '@',
    ':8765',
    ':0',
    ':65536',
    '/result',
    '/RESULT',
    '/result/',
    '/%72esult',
    '?x=1',
    '#frag',
    ' ',
    '\t',
    '\u0660',
    '.',
    '%2e'
];

const STATS_TYPES: readonly string[] = [
    'candidate-pair',
    'codec',
    'inbound-rtp',
    'media-playout',
    'track',
    'transport',
    'remote-candidate'
];

const STATS_FIELDS: readonly string[] = [
    'codecId',
    'concealedSamples',
    'currentRoundTripTime',
    'decoderImplementation',
    'frameHeight',
    'framesDecoded',
    'framesDropped',
    'framesPerSecond',
    'framesReceived',
    'frameWidth',
    'id',
    'jitterBufferDelay',
    'jitterBufferEmittedCount',
    'jitterBufferMinimumDelay',
    'kind',
    'mimeType',
    'nominated',
    'packetsLost',
    'packetsReceived',
    'remoteSource',
    'selectedCandidatePairId',
    'state',
    'timestamp',
    'totalDecodeTime',
    'totalPlayoutDelay',
    'totalProcessingDelay',
    'totalSamplesCount',
    'trackIdentifier',
    'type'
];

/**
 * Build a candidate report target by splicing URL fragments around a valid
 * private target.
 * @param prng - Seeded generator.
 * @returns Candidate report parameter.
 */
function candidateTarget(prng: Prng): string {
    const parts = ['http://', '10.0.0.2', ':8765', '/result'];
    const edits = prng.int(0, 3);

    for (let index = 0; index < edits; index += 1) {
        const position = prng.int(0, parts.length);
        const fragment = prng.bool(0.8)
            ? prng.pick(URL_FRAGMENTS)
            : prng.string(6);

        if (prng.bool(0.5) && position < parts.length) {
            parts[position] = fragment;
        } else {
            parts.splice(position, 0, fragment);
        }
    }

    return parts.join('');
}

/**
 * Build a random value for a stats field: usually a hostile number, sometimes
 * a string, boolean, null or nested object.
 * @param prng - Seeded generator.
 * @returns Field value.
 */
function statsFieldValue(prng: Prng): unknown {
    const roll = prng.float();

    if (roll < 0.55) {
        return prng.hostileNumber();
    }

    if (roll < 0.75) {
        return prng.pick([...STATS_TYPES, 'video', 'audio', 'succeeded', 'r1']);
    }

    return prng.jsonValue(1);
}

/**
 * Build a random RTCStatsReport-like map with hostile field values.
 * @param prng - Seeded generator.
 * @returns Stats report stand-in.
 */
function randomStatsReport(prng: Prng): StatsReportLike {
    const entries = new Map<string, unknown>();
    const count = prng.int(0, 8);

    for (let index = 0; index < count; index += 1) {
        const id = prng.pick(['r1', 'r2', 'c1', 'p1', 't1', prng.string(3)]);
        const fields: [string, unknown][] = [['type', prng.pick(STATS_TYPES)]];
        const fieldCount = prng.int(0, 10);

        for (let field = 0; field < fieldCount; field += 1) {
            fields.push([
                prng.bool(0.1)
                    ? prng.pick(POLLUTION_KEYS)
                    : prng.pick(STATS_FIELDS),
                statsFieldValue(prng)
            ]);
        }

        entries.set(
            id,
            prng.bool(0.05) ? prng.jsonValue(1) : Object.fromEntries(fields)
        );
    }

    return entries;
}

/**
 * Tell whether a value is null or a finite number.
 * @param value - Candidate metric.
 * @returns True for null or finite numbers.
 */
function isNullOrFinite(value: unknown): boolean {
    return (
        value === null || (typeof value === 'number' && Number.isFinite(value))
    );
}

/**
 * Build a random object graph with cycles, Dates, Errors, typed arrays,
 * bigints, symbols and functions.
 * @param prng - Seeded generator.
 * @param depth - Remaining nesting depth.
 * @returns Value of unknown shape.
 */
function hostileGraph(prng: Prng, depth: number): unknown {
    const roll = prng.int(0, 9);

    if (depth <= 0 || roll < 3) {
        return prng.pick([
            prng.jsonValue(0),
            10n ** BigInt(prng.int(0, 40)),
            Symbol('s'),
            (): number => 1,
            new Date(prng.hostileNumber()),
            new Error(prng.string(8)),
            new Float32Array([prng.hostileNumber(), prng.hostileNumber()]),
            new DataView(new ArrayBuffer(4))
        ]);
    }

    const node: Record<string, unknown> = {};
    const array: unknown[] = [];

    for (let index = 0; index < prng.int(0, 4); index += 1) {
        node[prng.bool(0.2) ? prng.pick(POLLUTION_KEYS) : prng.string(6)] =
            hostileGraph(prng, depth - 1);
        array.push(hostileGraph(prng, depth - 1));
    }

    node['self'] = node;
    array.push(array, node);

    return prng.bool(0.5) ? node : array;
}

describe('untrusted input parsers seeded fuzzing', () => {
    afterAll(() => {
        expect(objectPrototypeKeys()).toEqual(PROTOTYPE_KEYS);
    });

    test.each(SEEDS)(
        'parseReportTarget only ever accepts canonical private IPv4 /result targets (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const raw = prng.bool(0.9)
                    ? candidateTarget(prng)
                    : prng.string(40);
                const label = `seed ${seed} iteration ${iteration} raw ${JSON.stringify(raw)}`;
                const target = parseReportTarget(raw);

                if (target === null) {
                    expect(raw, label).toBe('');
                    continue;
                }

                expect(Object.isFrozen(target), label).toBe(true);

                if (!target.ok) {
                    expect(target.reason.length, label).toBeGreaterThan(0);
                    continue;
                }

                const hostname = target.host.split(':')[0] ?? '';

                expect(isPrivateIpv4(hostname), label).toBe(true);
                expect(target.url, label).toBe(`http://${target.host}/result`);
                expect(raw, label).toMatch(
                    /^http:\/\/[0-9.]+(?::[0-9]+)?\/result$/u
                );
                expect(
                    buildReportUrl(target, 'tv', { data: 'x', format: 'json' }),
                    label
                ).toBe(`http://${target.host}/result?device=tv&f=json&d=x`);
            }
        }
    );

    test.each(SEEDS)(
        'parseDeviceLabel and isPrivateIpv4 never throw and keep labels safe (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const raw = prng.bool(0.1) ? null : prng.string(40);
                const label = `seed ${seed} iteration ${iteration}`;

                expect(parseDeviceLabel(raw), label).toMatch(
                    /^[A-Za-z0-9_-]{1,32}$/u
                );
                expect(
                    typeof isPrivateIpv4(
                        prng.pick([prng.string(15), candidateTarget(prng)])
                    ),
                    label
                ).toBe('boolean');
            }
        }
    );

    test.each(SEEDS)(
        'toJsonValue turns hostile object graphs into frozen JSON without throwing (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (
                let iteration = 0;
                iteration < ITERATIONS / 3;
                iteration += 1
            ) {
                const label = `seed ${seed} iteration ${iteration}`;
                const value: JsonValue = toJsonValue(hostileGraph(prng, 4));
                const text = JSON.stringify(value);

                expect(typeof text, label).toBe('string');
                expect(JSON.stringify(JSON.parse(text)), label).toBe(text);
                expect(deepFreeze(value), label).toBe(value);
                expect(
                    value === null ||
                        typeof value !== 'object' ||
                        Object.isFrozen(value),
                    label
                ).toBe(true);
            }
        }
    );

    test.each(SEEDS)(
        'describeError always yields a non-empty single line (seed %i)',
        (seed) => {
            const prng = createPrng(seed);
            const hostileError = new Error('boom');

            Object.defineProperty(hostileError, 'message', {
                get: (): never => {
                    throw new Error('getter trap');
                }
            });

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const candidate = prng.pick<unknown>([
                    prng.jsonValue(2),
                    new Error(prng.string(30)),
                    new RangeError(''),
                    hostileError,
                    Object.create(null),
                    Symbol('x')
                ]);
                const text = describeError(candidate);

                expect(
                    text.length,
                    `seed ${seed} iteration ${iteration}`
                ).toBeGreaterThan(0);
                expect(text, `seed ${seed} iteration ${iteration}`).not.toMatch(
                    /[\r\n]/u
                );
            }
        }
    );

    test.each(SEEDS)(
        'extractWebRtcStats yields only finite-or-null metrics from hostile stats (seed %i)',
        (seed) => {
            const prng = createPrng(seed);
            let cursor: WebRtcStatsCursor | null = null;

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const label = `seed ${seed} iteration ${iteration}`;
                const extracted = extractWebRtcStats(
                    randomStatsReport(prng),
                    cursor,
                    prng.hostileNumber()
                );

                cursor = prng.bool(0.8) ? extracted.cursor : null;

                for (const [key, metric] of Object.entries(extracted)) {
                    if (
                        key !== 'cursor' &&
                        key !== 'codec' &&
                        key !== 'decoderImplementation'
                    ) {
                        expect(isNullOrFinite(metric), `${label} ${key}`).toBe(
                            true
                        );
                    }
                }
            }
        }
    );

    test.each(SEEDS)(
        'meta channel messages and delta helpers reject hostile input cleanly (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const label = `seed ${seed} iteration ${iteration}`;
                const raw = prng.pick([
                    prng.string(30),
                    JSON.stringify(prng.jsonValue(2)),
                    JSON.stringify({
                        drawMs: prng.hostileNumber(),
                        rtpTs: prng.hostileNumber(),
                        t: 'frame'
                    }),
                    JSON.stringify({
                        senderNowMs: prng.hostileNumber(),
                        t: 'pong',
                        t0: prng.hostileNumber()
                    }),
                    '{"__proto__":{"t":"pong"},"senderNowMs":1,"t0":1}'
                ]);
                const message = parseMetaChannelMessage(raw);

                if (message !== null) {
                    expect(Object.isFrozen(message), label).toBe(true);
                    expect(['frame', 'pong'], label).toContain(message.t);
                }

                expect(
                    isNullOrFinite(
                        computeDeltaPerCount(
                            prng.hostileNumber(),
                            prng.hostileNumber(),
                            prng.hostileNumber(),
                            prng.hostileNumber(),
                            prng.pick([1, 1000, prng.hostileNumber()])
                        )
                    ),
                    label
                ).toBe(true);
            }
        }
    );
});
