export interface UnitRow {
    readonly exemption: string;
    readonly floor: string;
    readonly layer: string;
    readonly suites: readonly string[];
    readonly testCount: number;
    readonly unit: string;
}

export interface LayerSummary {
    readonly floor: string;
    readonly layer: string;
    readonly suiteCount: number;
    readonly testCount: number;
    readonly unitCount: number;
}

export interface SuiteCountRow {
    readonly path: string;
    readonly testCount: number;
}

export interface RenderTestMapInput {
    readonly contractSuites: readonly SuiteCountRow[];
    readonly e2eSpecs: readonly SuiteCountRow[];
    readonly exemptions: Readonly<Record<string, string>>;
    readonly layerSummaries: readonly LayerSummary[];
    readonly totalSuites: number;
    readonly totalTests: number;
    readonly totalUnits: number;
    readonly units: readonly UnitRow[];
}

const HOT_PATH_ROWS: readonly (readonly string[])[] = Object.freeze([
    [
        'WebCodecs DC video receive, reassembly, decode and present',
        '`src/domain/dhwc.ts`, `dhwcReassembly.ts`, `serialNumber.ts`, `src/stream/webcodecsDc*.ts`, `renderers.ts`',
        '`src/stream/__tests__/framePath.laws.test.ts`, `src/app/__tests__/receiver.hotpath.test.ts`, ESLint `LAYER_ZONES`',
        '`dhwcReassembly.property.test.ts`, `framing.fuzz.test.ts`, `wireLaws.property.test.ts`, StrykerJS domain gate',
        '`e2e/receiver.webcodecs-dc.spec.ts`, `e2e/bundle.spec.ts`'
    ],
    [
        'WebCodecs DC & hybrid WebRTC audio decode and sinks',
        '`src/domain/dhwa.ts`, `opusHead.ts`, `src/stream/audio*.ts`, `webAudioSink.ts`',
        '`src/stream/__tests__/framePath.laws.test.ts`, `audioRenderers.test.ts`, `audioMstgSink.test.ts`, `webAudioSink.test.ts`',
        '`framing.fuzz.test.ts`, StrykerJS domain gate',
        '`e2e/receiver.audio.spec.ts`, `e2e/receiver.webrtc-media.spec.ts`'
    ],
    [
        'WebRTC media receive, meta pong and rVFC metrics',
        '`src/domain/dhpp.ts`, `webrtcStats.ts`, `streamLiveness.ts`, `src/stream/webrtc*.ts`, `sessionHealth.ts`',
        '`src/stream/__tests__/framePath.laws.test.ts`, `src/app/__tests__/receiver.hotpath.test.ts`, `architecture.test.ts`',
        '`framing.fuzz.test.ts`, `wireLaws.property.test.ts`, StrykerJS domain gate',
        '`e2e/receiver.webrtc-media.spec.ts`, `e2e/receiver.pc-sender.spec.ts`, `e2e/receiver.robustness.spec.ts`'
    ],
    [
        'Frame-path ICE and keyframe relays (read snapshot, never dispatch)',
        '`src/app/receiverStreamEffects.ts`, `src/app/receiverRuntime.ts`',
        '`src/__tests__/architecture.test.ts` (relay body check), `src/app/__tests__/receiver.hotpath.test.ts`',
        '`receiverReducer.property.test.ts` (stateful `fc.commands` model)',
        '`e2e/receiver.webcodecs-dc.spec.ts`, `e2e/receiver.webrtc-media.spec.ts`'
    ],
    [
        'Cold-boot receiver chunk isolation and gzip budgets',
        '`src/main.ts`, `src/app/streamBundle.ts`, `lazyStreamEngine.ts`, `lazyStreamHud.ts`, `lazyProbeRunner.ts`',
        '`tools/build/__tests__/bundleBudget.test.ts`, `src/app/__tests__/streamBundle.test.ts`',
        '`scripts/check-bundle-budget.mjs` (post-build gate)',
        '`e2e/bundle.spec.ts`'
    ]
]);

/**
 * Deterministic locale-independent UTF-16/ASCII code-unit string comparator.
 * @param a - Left string.
 * @param b - Right string.
 * @returns -1, 0, or 1 in strict code-unit order.
 */
export function compareAscii(a: string, b: string): number {
    if (a < b) {
        return -1;
    }

    return a > b ? 1 : 0;
}

/**
 * Format a Prettier-aligned GitHub Flavored Markdown table.
 * @param headers - Column headings.
 * @param rows - Table body rows.
 * @param rightAligned - Zero-based column indices to right-align.
 * @returns Formatted Markdown table lines joined with LF.
 */
export function formatMarkdownTable(
    headers: readonly string[],
    rows: readonly (readonly string[])[],
    rightAligned: ReadonlySet<number> = new Set()
): string {
    const widths = headers.map((header, idx) =>
        Math.max(
            3,
            header.length,
            ...rows.map((row) => (row[idx] ?? '').length)
        )
    );
    const formatRow = (cells: readonly string[]): string =>
        `| ${widths
            .map((width, idx) => {
                const cell = cells[idx] ?? '';

                return rightAligned.has(idx)
                    ? cell.padStart(width, ' ')
                    : cell.padEnd(width, ' ');
            })
            .join(' | ')} |`;
    const divider = `| ${widths
        .map((width, idx) =>
            rightAligned.has(idx)
                ? `${'-'.repeat(width - 1)}:`
                : '-'.repeat(width)
        )
        .join(' | ')} |`;

    return [formatRow(headers), divider, ...rows.map(formatRow)].join('\n');
}

/**
 * Render the complete generated `docs/TEST_MAP.md` document.
 * @param args - Computed layer, unit, suite and test-count data.
 * @returns Prettier-compatible Markdown document ending with a newline.
 */
export function renderTestMapMarkdown(args: RenderTestMapInput): string {
    const summaryTable = formatMarkdownTable(
        ['Layer', 'Units', 'Suites', 'Tests', 'Floor'],
        [
            ...args.layerSummaries.map((row) => [
                `\`${row.layer}\``,
                String(row.unitCount),
                String(row.suiteCount),
                String(row.testCount),
                row.floor
            ]),
            [
                '**Total**',
                `**${args.totalUnits}**`,
                `**${args.totalSuites}**`,
                `**${args.totalTests}**`,
                '100% V8 + StrykerJS + >=95% Python branch + E2E'
            ]
        ],
        new Set([1, 2, 3])
    );
    const unitTable = formatMarkdownTable(
        ['Layer', 'Unit', 'Covering Suite(s)', 'Tests', 'Floor', 'Exemption'],
        args.units.map((row) => [
            `\`${row.layer}\``,
            `\`${row.unit}\``,
            row.suites.length === 0
                ? '(exempt)'
                : row.suites.map((suite) => `\`${suite}\``).join(', '),
            String(row.testCount),
            row.floor,
            row.exemption === '' ? '-' : row.exemption
        ]),
        new Set([3])
    );
    const contractTable = formatMarkdownTable(
        ['Layer', 'Suite', 'Tests'],
        [
            ...args.contractSuites.map((suite) => [
                '`contracts`',
                `\`${suite.path}\``,
                String(suite.testCount)
            ]),
            ...args.e2eSpecs.map((spec) => [
                '`e2e`',
                `\`${spec.path}\``,
                String(spec.testCount)
            ])
        ],
        new Set([2])
    );
    const exemptionTable = formatMarkdownTable(
        ['Unit', 'Reason'],
        Object.entries(args.exemptions)
            .sort(([a], [b]) => compareAscii(a, b))
            .map(([unit, reason]) => [`\`${unit}\``, reason])
    );
    const hotPathTable = formatMarkdownTable(
        [
            'Hot Path',
            'Modules',
            'Boundary & Law Guards',
            'Property / Fuzz / Mutation',
            'E2E & Budget'
        ],
        HOT_PATH_ROWS
    );

    return [
        '# Test Map',
        '',
        'Generated by `npm run generate:test-map` (`scripts/generate-test-map.mjs` over `tools/build/testMap.ts`). Do not edit by hand; CI fails when this file is stale (`npm run check:test-map`).',
        '',
        '## Layer Summary',
        '',
        summaryTable,
        '',
        '## Hot Paths',
        '',
        hotPathTable,
        '',
        '## Production Units and Covering Suites',
        '',
        unitTable,
        '',
        '## Contract and End-to-End Suites',
        '',
        contractTable,
        '',
        '## Coverage Exemptions',
        '',
        exemptionTable,
        ''
    ].join('\n');
}
