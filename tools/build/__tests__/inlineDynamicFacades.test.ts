import { describe, expect, test } from 'vitest';
import {
    addPublicExport,
    escapeRegExp,
    inlineDynamicFacadesPlugin,
    isExportImportedElsewhere,
    type FacadeBundle,
    type FacadeChunkItem
} from '../inlineDynamicFacades.ts';

interface MakeChunkOptions {
    readonly isDynamicEntry?: boolean;
    readonly isEntry?: boolean;
}

/**
 * Create a synthetic mutable chunk entry for inlineDynamicFacades tests.
 * @param code - Chunk JavaScript text.
 * @param options - Entry and dynamic-entry flags.
 * @returns Synthetic FacadeChunkItem.
 */
function makeChunk(
    code: string,
    options: MakeChunkOptions = {}
): FacadeChunkItem {
    return {
        code,
        isDynamicEntry: options.isDynamicEntry ?? false,
        isEntry: options.isEntry ?? false,
        type: 'chunk'
    };
}

describe('escapeRegExp', () => {
    test('escapes every regular expression metacharacter', () => {
        const raw = 'a.b*c+d?e^f$g{1}(2)|[3]\\';
        const re = new RegExp(`^${escapeRegExp(raw)}$`, 'u');

        expect(re.test(raw)).toBe(true);
        expect(re.test('axbxc')).toBe(false);
    });
});

describe('isExportImportedElsewhere', () => {
    test('detects named, aliased, and namespace static imports of the target chunk', () => {
        expect(
            isExportImportedElsewhere(
                ['import{a,b as c}from"./target-1.js";'],
                'target-1.js',
                'a'
            )
        ).toBe(true);
        expect(
            isExportImportedElsewhere(
                ['import { b as renamed } from "./target-1.js";'],
                'target-1.js',
                'b'
            )
        ).toBe(true);
        expect(
            isExportImportedElsewhere(
                ['import * as ns from "./target-1.js";'],
                'target-1.js',
                'anything'
            )
        ).toBe(true);
        expect(
            isExportImportedElsewhere(
                ['import{b as renamed}from"./target-1.js";'],
                'target-1.js',
                'renamed'
            )
        ).toBe(false);
        expect(
            isExportImportedElsewhere(
                ['import{a}from"./other-2.js";'],
                'target-1.js',
                'a'
            )
        ).toBe(false);
        expect(isExportImportedElsewhere([], 'target-1.js', 'a')).toBe(false);
    });
});

describe('addPublicExport', () => {
    test('returns null when no trailing export block or matching alias exists', () => {
        expect(addPublicExport('const x=1;', 'a', 'pub', false)).toBeNull();
        expect(
            addPublicExport('const x=1;export{x as b};', 'a', 'pub', false)
        ).toBeNull();
    });

    test('replaces the internal alias when no static importer needs it', () => {
        expect(
            addPublicExport(
                'const fn=()=>{};const y=1;export{fn as a,y as b};',
                'a',
                'createStream',
                false
            )
        ).toBe('const fn=()=>{};const y=1;export{fn as createStream,y as b};');
    });

    test('keeps the internal alias alongside the public name when statically imported', () => {
        expect(
            addPublicExport(
                'const fn=()=>{};export{fn as a};',
                'a',
                'createStream',
                true
            )
        ).toBe('const fn=()=>{};export{fn as a,fn as createStream};');
    });

    test('avoids redundant aliasing when local name matches public name or alias matches public name', () => {
        expect(
            addPublicExport(
                'const createStream=()=>{};export{createStream as a};',
                'a',
                'createStream',
                false
            )
        ).toBe('const createStream=()=>{};export{createStream};');
        expect(
            addPublicExport(
                'const createStream=()=>{};export{createStream};',
                'createStream',
                'createStream',
                true
            )
        ).toBe('const createStream=()=>{};export{createStream};');
    });
});

describe('inlineDynamicFacadesPlugin', () => {
    test('folds pure facades, unwraps passthrough preloads, strips dead helpers, and prunes unused exports', () => {
        const plugin = inlineDynamicFacadesPlugin();
        const entry = makeChunk(
            [
                'const p=e=>e();',
                'const a=1,q=e=>e();',
                'const r=e=>e(),b=2;',
                'const keep=e=>e();',
                'keep(()=>1);',
                'p(async()=>{let{startStream:s}=await import("./facade-1.js");return{startStream:s}},[],import.meta.url);',
                'q(async()=>{let{runProbe:x}=await import("./facade-2.js");return{runProbe:x}},[],import.meta.url);',
                'r(async()=>{let{other:o}=await import("./other.js");return{other:o}},[],import.meta.url);',
                'keep(async()=>{let{z:k}=await import("./keep.js");return{z:k}},[],import.meta.url);'
            ].join(''),
            { isEntry: true }
        );
        const staticImporter = makeChunk(
            'import{b}from"./probe-1.js";import{used}from"./shared-1.js";console.log(b,used);',
            { isEntry: true }
        );
        const streamTarget = makeChunk(
            'const fn=()=>{};const dead=1;export{fn as a,dead as d};'
        );
        const probeTarget = makeChunk('const pr=()=>{};export{pr as b};');
        const sharedChunk = makeChunk(
            'const u=1;const unused=2;export{u as used,unused as x};'
        );
        const allUnusedChunk = makeChunk('const z=1;export{z as u};');
        const noExportChunk = makeChunk('const sideEffect=1;');
        const bundle: FacadeBundle = {
            'assets/all-unused.js': allUnusedChunk,
            'assets/facade-1.js': makeChunk(
                'import"./screen.js";export{a as startStream}from"./stream-1.js";',
                { isDynamicEntry: true }
            ),
            'assets/facade-2.js': makeChunk(
                'export{b as runProbe}from"./probe-1.js";',
                { isDynamicEntry: true }
            ),
            'assets/facade-missing-alias.js': makeChunk(
                'export{nope as run}from"./stream-1.js";',
                { isDynamicEntry: true }
            ),
            'assets/facade-missing-target.js': makeChunk(
                'export{a as run}from"./gone.js";',
                { isDynamicEntry: true }
            ),
            'assets/facade-non-facade.js': makeChunk(
                'const local=1;export{local};',
                { isDynamicEntry: true }
            ),
            'assets/facade-to-asset.js': makeChunk(
                'export{a as run}from"./style.css";',
                { isDynamicEntry: true }
            ),
            'assets/index-1.js': entry,
            'assets/no-export.js': noExportChunk,
            'assets/probe-1.js': probeTarget,
            'assets/shared-1.js': sharedChunk,
            'assets/static-importer.js': staticImporter,
            'assets/stream-1.js': streamTarget,
            'assets/style.css': { type: 'asset' }
        };

        expect(plugin.apply).toBe('build');
        expect(plugin.name).toBe('inline-dynamic-facades');
        expect(plugin.generateBundle.order).toBe('post');

        plugin.generateBundle.handler({}, bundle);

        expect(bundle['assets/facade-1.js']).toBeUndefined();
        expect(bundle['assets/facade-2.js']).toBeUndefined();
        expect(bundle['assets/facade-missing-alias.js']).toBeDefined();
        expect(bundle['assets/facade-missing-target.js']).toBeDefined();
        expect(bundle['assets/facade-non-facade.js']).toBeDefined();
        expect(bundle['assets/facade-to-asset.js']).toBeDefined();

        expect(streamTarget.code).toBe(
            'const fn=()=>{};const dead=1;export{fn as startStream};'
        );
        expect(probeTarget.code).toBe(
            'const pr=()=>{};export{pr as b,pr as runProbe};'
        );
        expect(sharedChunk.code).toBe(
            'const u=1;const unused=2;export{u as used};'
        );
        expect(allUnusedChunk.code).toBe('const z=1;export{z as u};');
        expect(noExportChunk.code).toBe('const sideEffect=1;');

        expect(entry.code).toContain('import("./stream-1.js")');
        expect(entry.code).toContain('import("./probe-1.js")');
        expect(entry.code).not.toContain('const p=e=>e();');
        expect(entry.code).toContain('const a=1;');
        expect(entry.code).toContain('const b=2;');
        expect(entry.code).toContain('const keep=e=>e();');
    });
});
