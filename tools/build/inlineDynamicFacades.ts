import type { Plugin } from 'vite';

const DYNAMIC_FACADE_RE =
    /^(?:import"[^"]+";)*export\{([A-Za-z0-9_$]+) as ([A-Za-z0-9_$]+)\}from"\.\/([^"]+)";?$/u;
const PASSTHROUGH_PRELOAD_RE =
    /([A-Za-z0-9_$]+)\(async\(\)=>\{let\{([A-Za-z0-9_$]+):([A-Za-z0-9_$]+)\}=await import\(([^)]+)\);return\{\2:\3\}\},\[\],import\.meta\.url\)/gu;
const TRAILING_EXPORT_RE = /export\{([^}]+)\};?\s*$/u;

export interface FacadeChunkItem {
    code: string;
    readonly isDynamicEntry: boolean;
    readonly isEntry: boolean;
    readonly type: 'chunk';
}

export interface FacadeAssetItem {
    readonly type: 'asset';
}

export type FacadeBundle = Record<string, FacadeAssetItem | FacadeChunkItem>;

export interface InlineDynamicFacadesPlugin extends Pick<
    Plugin,
    'apply' | 'name'
> {
    readonly generateBundle: {
        readonly handler: (_options: unknown, bundle: FacadeBundle) => void;
        readonly order: 'post';
    };
}

interface DynamicFacade {
    readonly internalAlias: string;
    readonly publicName: string;
    readonly targetFile: string;
}

interface ExportEntry {
    readonly exported: string;
    readonly local: string;
}

interface TrailingExportBlock {
    readonly entries: readonly string[];
    readonly index: number;
}

/**
 * Escape special regular expression characters in a literal text fragment.
 * @param text - Literal fragment to match.
 * @returns Escaped regular expression source string.
 */
export function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Parse a single minified export entry (`local` or `local as exported`).
 * @param entry - Entry from inside an `export{...}` list.
 * @returns Local identifier and exported alias.
 */
function parseExportEntry(entry: string): ExportEntry {
    const separator = entry.indexOf(' as ');

    if (separator === -1) {
        return { exported: entry, local: entry };
    }

    return {
        exported: entry.slice(separator + 4),
        local: entry.slice(0, separator)
    };
}

/**
 * Locate and split the trailing `export{...}` block of a chunk, if present.
 * @param code - Emitted chunk source code.
 * @returns Split entries and start offset, or null when no trailing export block exists.
 */
function findTrailingExport(code: string): TrailingExportBlock | null {
    let found: TrailingExportBlock | null = null;

    code.replace(
        TRAILING_EXPORT_RE,
        (_match: string, list: string, offset: number): string => {
            found = { entries: list.split(','), index: offset };

            return '';
        }
    );

    return found;
}

/**
 * Match a pure 1-line dynamic-entry re-export facade chunk.
 * @param code - Facade chunk source code.
 * @returns Parsed facade descriptor, or null when the chunk is not a pure facade.
 */
function parseDynamicFacade(code: string): DynamicFacade | null {
    let parsed: DynamicFacade | null = null;

    code.trim().replace(
        DYNAMIC_FACADE_RE,
        (
            _match: string,
            internalAlias: string,
            publicName: string,
            targetFile: string
        ): string => {
            parsed = { internalAlias, publicName, targetFile };

            return '';
        }
    );

    return parsed;
}

/**
 * Collect the source code of every chunk in a bundle except the excluded key.
 * @param bundle - Output bundle map.
 * @param excludedKey - Bundle key to omit.
 * @returns Source texts of all other chunks.
 */
function collectOtherChunkCodes(
    bundle: Readonly<FacadeBundle>,
    excludedKey: string
): readonly string[] {
    const codes: string[] = [];

    for (const [otherKey, other] of Object.entries(bundle)) {
        if (otherKey !== excludedKey && other.type === 'chunk') {
            codes.push(other.code);
        }
    }

    return codes;
}

/**
 * Tell whether any non-facade chunk statically imports internalAlias (or a
 * namespace import) from targetFile.
 * @param otherChunkCodes - Source code of every other chunk in the bundle.
 * @param targetFile - Target chunk filename inside assets/.
 * @param internalAlias - Minified export alias on targetFile.
 * @returns True when internalAlias must stay exported for static importers.
 */
export function isExportImportedElsewhere(
    otherChunkCodes: readonly string[],
    targetFile: string,
    internalAlias: string
): boolean {
    const importRe = new RegExp(
        `import\\s*(?:\\*\\s*as\\s*[A-Za-z0-9_$]+|\\{([^}]*)\\})\\s*from\\s*["']\\./${escapeRegExp(targetFile)}["']`,
        'gu'
    );
    const memberRe = new RegExp(
        `(?:^|,)\\s*${escapeRegExp(internalAlias)}(?:\\s+as\\s+[A-Za-z0-9_$]+)?\\s*(?:,|$)`,
        'u'
    );

    for (const code of otherChunkCodes) {
        for (const match of code.matchAll(importRe)) {
            const specifiers = match[1];

            if (specifiers === undefined || memberRe.test(specifiers)) {
                return true;
            }
        }
    }

    return false;
}

/**
 * Resolve the local identifier inside a chunk's trailing export block for a
 * minified alias, replacing it with the public alias or appending the public
 * alias alongside it when another chunk still imports the internal alias.
 * @param targetCode - Target chunk source code.
 * @param internalAlias - Alias exported by the target chunk.
 * @param publicName - Export name required by callers of the facade chunk.
 * @param keepInternal - True when another non-facade chunk still imports internalAlias.
 * @returns Updated target chunk code, or null if the export block or alias was not found.
 */
export function addPublicExport(
    targetCode: string,
    internalAlias: string,
    publicName: string,
    keepInternal: boolean
): string | null {
    const exportBlock = findTrailingExport(targetCode);

    if (exportBlock === null) {
        return null;
    }

    const foundIndex = exportBlock.entries.findIndex(
        (entry) => parseExportEntry(entry).exported === internalAlias
    );
    const matchedEntry = exportBlock.entries[foundIndex];

    if (matchedEntry === undefined) {
        return null;
    }

    const localName = parseExportEntry(matchedEntry).local;
    const aliasEntry =
        localName === publicName ? localName : `${localName} as ${publicName}`;
    const updatedEntries =
        keepInternal && internalAlias !== publicName
            ? [...exportBlock.entries, aliasEntry]
            : exportBlock.entries.map((entry, index) =>
                  index === foundIndex ? aliasEntry : entry
              );

    return `${targetCode.slice(0, exportBlock.index)}export{${updatedEntries.join(',')}};`;
}

/**
 * Fold pure 1-line dynamic-entry facade chunks into their target chunks and
 * delete the folded facades from the bundle.
 * @param bundle - Output bundle map to update in place.
 * @returns List of `[fromPath, toPath]` relative import rewrites.
 */
function foldFacadeChunks(bundle: FacadeBundle): readonly [string, string][] {
    const rewrites: [string, string][] = [];

    for (const [key, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk' || !item.isDynamicEntry) {
            continue;
        }

        const facade = parseDynamicFacade(item.code);

        if (facade === null) {
            continue;
        }

        const target = bundle[`assets/${facade.targetFile}`];

        if (target?.type !== 'chunk') {
            continue;
        }

        const otherChunkCodes = collectOtherChunkCodes(bundle, key);
        const keepInternal = isExportImportedElsewhere(
            otherChunkCodes,
            facade.targetFile,
            facade.internalAlias
        );
        const updatedCode = addPublicExport(
            target.code,
            facade.internalAlias,
            facade.publicName,
            keepInternal
        );

        if (updatedCode === null) {
            continue;
        }

        target.code = updatedCode;

        const facadeBase = key.replace(/^assets\//u, '');

        rewrites.push([`./${facadeBase}`, `./${facade.targetFile}`]);
        Reflect.deleteProperty(bundle, key);
    }

    return rewrites;
}

/**
 * Remove declarations of passthrough preload helpers that are no longer called
 * anywhere in a chunk after unwrapping `helper(async () => ... import(...))`.
 * @param code - Chunk source code after unwrapping preload calls.
 * @param helpers - Helper identifier names seen in unwrapped calls.
 * @returns Chunk source code with unused helper declarations removed.
 */
function stripUnusedPreloadHelpers(
    code: string,
    helpers: ReadonlySet<string>
): string {
    let cleaned = code;

    for (const helper of helpers) {
        const escaped = escapeRegExp(helper);

        if (!new RegExp(`\\b${escaped}\\(`, 'u').test(cleaned)) {
            cleaned = cleaned
                .replace(
                    new RegExp(
                        `(?:const|let|var) ${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\);`,
                        'u'
                    ),
                    ''
                )
                .replace(
                    new RegExp(
                        `((?:const|let|var)\\s+)${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\),`,
                        'u'
                    ),
                    '$1'
                )
                .replace(
                    new RegExp(
                        `,${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\)(?=[,;])`,
                        'u'
                    ),
                    ''
                );
        }
    }

    return cleaned;
}

/**
 * Rewrite folded facade import specifiers and unwrap passthrough preload
 * wrappers inside every chunk of the bundle.
 * @param bundle - Output bundle map to update in place.
 * @param rewrites - Relative import path replacements from folded facades.
 */
function rewriteChunkImports(
    bundle: FacadeBundle,
    rewrites: readonly [string, string][]
): void {
    for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') {
            continue;
        }

        let code = item.code;

        for (const [fromPath, toPath] of rewrites) {
            if (code.includes(fromPath)) {
                code = code.replaceAll(fromPath, toPath);
            }
        }

        const helpers = new Set<string>();

        code = code.replace(
            PASSTHROUGH_PRELOAD_RE,
            (
                _match: string,
                helper: string,
                _exp: string,
                _local: string,
                spec: string
            ): string => {
                helpers.add(helper);

                return `import(${spec})`;
            }
        );

        item.code = stripUnusedPreloadHelpers(code, helpers);
    }
}

/**
 * Tell whether one trailing export entry of a non-entry chunk is still needed
 * by either a dynamic importer or a static importer.
 * @param entry - Single entry from an `export{...}` block.
 * @param targetFile - Target chunk filename inside assets/.
 * @param otherCodes - Source code of all other chunks.
 * @param hasDynamicImporter - True when another chunk dynamically imports targetFile.
 * @returns True when the export entry must be kept.
 */
function isExportNeeded(
    entry: string,
    targetFile: string,
    otherCodes: readonly string[],
    hasDynamicImporter: boolean
): boolean {
    const { exported } = parseExportEntry(entry);

    if (exported.length > 2 && hasDynamicImporter) {
        return true;
    }

    return isExportImportedElsewhere(otherCodes, targetFile, exported);
}

/**
 * Drop exports on non-entry chunks that are no longer referenced after folding
 * dynamic facade chunks.
 * @param bundle - Output bundle map to update in place.
 */
function pruneUnusedExports(bundle: FacadeBundle): void {
    for (const [key, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk' || item.isEntry) {
            continue;
        }

        const exportBlock = findTrailingExport(item.code);

        if (exportBlock === null) {
            continue;
        }

        const targetFile = key.replace(/^assets\//u, '');
        const otherCodes = collectOtherChunkCodes(bundle, key);
        const dynamicImportRe = new RegExp(
            `import\\([^)]*${escapeRegExp(targetFile)}`,
            'u'
        );
        const hasDynamicImporter = otherCodes.some((code) =>
            dynamicImportRe.test(code)
        );
        const kept = exportBlock.entries.filter((entry) =>
            isExportNeeded(entry, targetFile, otherCodes, hasDynamicImporter)
        );

        if (kept.length > 0) {
            item.code = `${item.code.slice(0, exportBlock.index)}export{${kept.join(',')}};`;
        }
    }
}

/**
 * Folds pure 1-line dynamic-entry re-export facades produced by codeSplitting
 * groups directly into their target chunk and rewrites callers to import the
 * target chunk directly.
 * @returns Build-only post Vite plugin.
 */
export function inlineDynamicFacadesPlugin(): InlineDynamicFacadesPlugin {
    return {
        apply: 'build',
        generateBundle: {
            handler(_options: unknown, bundle: FacadeBundle): void {
                const rewrites = foldFacadeChunks(bundle);

                rewriteChunkImports(bundle, rewrites);
                pruneUnusedExports(bundle);
            },
            order: 'post'
        },
        name: 'inline-dynamic-facades'
    };
}
