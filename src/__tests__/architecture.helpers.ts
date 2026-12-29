import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Window, type Document } from 'happy-dom';
import postcss, { type AnyNode, type Declaration } from 'postcss';
import * as ts from 'typescript';

export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

export const MAX_CASTOS_SHADOW_BLUR_PX = 24;

const COMPOSITOR_ONLY_PROPERTIES: ReadonlySet<string> = new Set([
    'opacity',
    'transform'
]);

const CSS_LENGTH_TOKEN = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|vh|vw)?$/u;
const CSS_STRING_LITERAL = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu;
const COLOUR_LITERAL =
    /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/iu;
const NAMED_COLOUR =
    /(?<![\w-])(?:aqua|black|blue|cyan|fuchsia|gold|gr[ae]y|green|lime|magenta|maroon|navy|olive|orange|pink|purple|red|silver|teal|violet|white|yellow)(?![\w-])/iu;

const HTML_PARSER_WINDOW = new Window({
    settings: {
        disableJavaScriptFileLoading: true,
        enableCSSFileLoading: false,
        enableJavaScriptEvaluation: false
    }
});
const HTML_PARSER = new HTML_PARSER_WINDOW.DOMParser();

/**
 * Parse an HTML string into a detached happy-dom document.
 * @param html - HTML document text.
 * @returns Parsed DOM document.
 */
function parseHtmlDocument(html: string): Document {
    return HTML_PARSER.parseFromString(html, 'text/html');
}

/**
 * Read a repository file as UTF-8 text with line endings normalised to LF.
 * @param relPath - Path relative to the repository root.
 * @returns File text.
 */
export function readRepoFile(relPath: string): string {
    return readFileSync(join(REPO_ROOT, relPath), 'utf8').replace(
        /\r\n/gu,
        '\n'
    );
}

/**
 * Recursively list repository-relative POSIX file paths below a directory.
 * @param relDir - Directory relative to the repository root.
 * @param keep - Predicate on the repository-relative path.
 * @returns Sorted matching paths.
 */
export function listRepoFiles(
    relDir: string,
    keep: (relPath: string) => boolean
): readonly string[] {
    const absolute = join(REPO_ROOT, relDir);
    const entries = readdirSync(absolute, {
        recursive: true,
        withFileTypes: true
    });

    return entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
            relative(REPO_ROOT, join(entry.parentPath, entry.name))
                .split(sep)
                .join('/')
        )
        .filter(keep)
        .sort();
}

/**
 * List repository root files (not directories, not recursive).
 * @param keep - Predicate on the file name.
 * @returns Sorted matching file names.
 */
export function listRootFiles(
    keep: (name: string) => boolean
): readonly string[] {
    return readdirSync(REPO_ROOT, { withFileTypes: true })
        .filter((entry) => entry.isFile() && keep(entry.name))
        .map((entry) => entry.name)
        .sort();
}

/**
 * Extract the Content-Security-Policy meta content of an HTML document as a
 * directive map.
 * @param html - HTML document text.
 * @returns Map of directive name to its source list, or null without a CSP meta.
 */
export function parseCspMeta(
    html: string
): ReadonlyMap<string, readonly string[]> | null {
    const document = parseHtmlDocument(html);
    const meta = [...document.querySelectorAll('meta')].find(
        (element) =>
            element.getAttribute('http-equiv')?.toLowerCase() ===
            'content-security-policy'
    );
    const policy = meta?.getAttribute('content');

    if (policy === null || policy === undefined) {
        return null;
    }

    const directives = new Map<string, readonly string[]>();

    for (const raw of policy.split(';')) {
        const [name, ...sources] = raw.trim().split(/\s+/u);

        if (name !== undefined && name.length > 0) {
            directives.set(name, Object.freeze(sources));
        }
    }

    return directives;
}

/**
 * List every script element of an HTML document with its attributes text.
 * @param html - HTML document text.
 * @returns Attribute strings of each opening script tag.
 */
export function listScriptTags(html: string): readonly string[] {
    const document = parseHtmlDocument(html);

    return [...document.querySelectorAll('script')].map((script) =>
        [...script.attributes]
            .map((attr) =>
                attr.value === '' ? attr.name : `${attr.name}="${attr.value}"`
            )
            .join(' ')
    );
}

/**
 * Parse a CSS length token into pixels, treating non-px non-zero lengths as
 * unbounded so they are reported.
 * @param token - CSS length token such as 12px or 0.
 * @returns Pixel value.
 */
function lengthToPx(token: string): number {
    const value = Number.parseFloat(token);

    if (value === 0) {
        return 0;
    }

    return token.endsWith('px') ? value : Number.POSITIVE_INFINITY;
}

/**
 * Find the name of an enclosing `@keyframes` at-rule if a declaration lives
 * inside one.
 * @param decl - PostCSS declaration node.
 * @returns Keyframes identifier, or null when outside `@keyframes`.
 */
function enclosingKeyframesName(decl: Declaration): string | null {
    let current: AnyNode | undefined = decl.parent;

    while (current !== undefined) {
        if (
            current.type === 'atrule' &&
            current.name.toLowerCase().endsWith('keyframes')
        ) {
            return current.params;
        }

        current = current.parent;
    }

    return null;
}

/**
 * Report CastOS compositing violations for a single PostCSS declaration.
 * @param decl - PostCSS declaration node.
 * @param violations - Mutable violation list.
 */
function checkCastOsDeclaration(decl: Declaration, violations: string[]): void {
    const property = decl.prop.toLowerCase();
    const keyframes = enclosingKeyframesName(decl);

    if (keyframes !== null && !COMPOSITOR_ONLY_PROPERTIES.has(property)) {
        violations.push(`@keyframes ${keyframes} animates ${property}`);
    }

    if (
        property === 'backdrop-filter' ||
        property === '-webkit-backdrop-filter'
    ) {
        violations.push('backdrop-filter is forbidden');
    } else if (property === 'filter' && /\bblur\s*\(/iu.test(decl.value)) {
        violations.push(`filter blur is forbidden: ${decl.value}`);
    } else if (property === 'box-shadow' || property === 'text-shadow') {
        for (const layer of postcss.list.comma(decl.value)) {
            const lengths = postcss.list
                .space(layer)
                .filter((token) => CSS_LENGTH_TOKEN.test(token));
            const blur = lengths[2];

            if (
                blur !== undefined &&
                lengthToPx(blur) > MAX_CASTOS_SHADOW_BLUR_PX
            ) {
                violations.push(
                    `${property} blur ${blur} exceeds ${MAX_CASTOS_SHADOW_BLUR_PX}px`
                );
            }
        }
    } else if (
        property === 'transition' ||
        property === 'transition-property'
    ) {
        for (const layer of postcss.list.comma(decl.value)) {
            const animated = (postcss.list.space(layer)[0] ?? '').toLowerCase();

            if (!COMPOSITOR_ONLY_PROPERTIES.has(animated)) {
                violations.push(`transition on ${animated}`);
            }
        }
    }
}

/**
 * Inspect a stylesheet for constructs known to stall Cast OS (Chromecast)
 * compositing: backdrop-filter, filter blur, large shadow blurs and
 * keyframes or transitions that animate layout properties.
 * @param css - Stylesheet text.
 * @returns Violation messages, empty when the stylesheet is CastOS-safe.
 */
export function findCastOsCssViolations(css: string): readonly string[] {
    const root = postcss.parse(css);
    const violations: string[] = [];

    root.walkDecls((decl) => {
        checkCastOsDeclaration(decl, violations);
    });

    return violations;
}

/**
 * Find colours written as literals in a stylesheet: hex, colour functions and
 * named colours. `transparent`, `currentcolor` and the system keywords name no
 * colour of their own.
 * @param css - Stylesheet text.
 * @returns Offending declarations, empty when every colour is a token.
 */
export function findColourLiterals(css: string): readonly string[] {
    const root = postcss.parse(css);
    const offending: string[] = [];

    root.walkDecls((decl) => {
        const unquoted = decl.value.replace(CSS_STRING_LITERAL, ' ');

        if (COLOUR_LITERAL.test(unquoted) || NAMED_COLOUR.test(unquoted)) {
            offending.push(`${decl.prop}: ${decl.value}`);
        }
    });

    return offending;
}

/**
 * Tell whether a TypeScript statement is erased entirely at compile time.
 * @param statement - Top-level statement.
 * @returns True for interfaces, type aliases and type-only imports/exports.
 */
function isErasedStatement(statement: ts.Statement): boolean {
    if (
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement)
    ) {
        return true;
    }

    if (ts.isImportDeclaration(statement)) {
        return (
            statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
        );
    }

    if (ts.isExportDeclaration(statement)) {
        return statement.isTypeOnly;
    }

    return false;
}

/**
 * Tell whether a module contains only erasable type declarations and so
 * emits no runtime JavaScript; checked on the AST and by transpiling.
 * @param fileName - File name used for diagnostics.
 * @param sourceText - TypeScript module text.
 * @returns True when the module is type-only.
 */
export function isTypeOnlyModule(
    fileName: string,
    sourceText: string
): boolean {
    const source = ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2021,
        true
    );
    const astTypeOnly = source.statements.every(isErasedStatement);
    const emitted = ts
        .transpileModule(sourceText, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                removeComments: true,
                target: ts.ScriptTarget.ES2021,
                verbatimModuleSyntax: true
            },
            fileName
        })
        .outputText.replace(/export\s*\{\s*\};?/gu, '')
        .trim();

    return astTypeOnly && emitted.length === 0;
}

/**
 * Find calls to a Playwright page.waitForTimeout-style sleep in a module.
 * @param fileName - File name used for diagnostics.
 * @param sourceText - TypeScript module text.
 * @returns One-based line numbers of offending calls.
 */
export function findWaitForTimeoutCalls(
    fileName: string,
    sourceText: string
): readonly number[] {
    const source = ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2021,
        true
    );
    const lines: number[] = [];
    const visit = (node: ts.Node): void => {
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'waitForTimeout'
        ) {
            lines.push(
                source.getLineAndCharacterOfPosition(node.getStart()).line + 1
            );
        }

        ts.forEachChild(node, visit);
    };

    visit(source);

    return lines;
}

/**
 * Return the body of a markdown section up to the next heading of the same or
 * higher level.
 * @param markdown - Markdown document.
 * @param heading - Exact heading line, e.g. "## Verification".
 * @returns Section body, or an empty string when missing.
 */
export function markdownSection(markdown: string, heading: string): string {
    const lines = markdown.split('\n');
    const start = lines.indexOf(heading);

    if (start < 0) {
        return '';
    }

    const level = heading.indexOf(' ');
    const body: string[] = [];

    for (const line of lines.slice(start + 1)) {
        const hashes = /^(#+)\s/u.exec(line)?.[1];

        if (hashes !== undefined && hashes.length <= level) {
            break;
        }

        body.push(line);
    }

    return body.join('\n');
}

/**
 * Extract inline code spans from markdown text.
 * @param markdown - Markdown text.
 * @returns Code span contents in order.
 */
export function inlineCodeSpans(markdown: string): readonly string[] {
    return [...markdown.matchAll(/`([^`\n]+)`/gu)].map(
        (match) => match[1] ?? ''
    );
}

/**
 * Return the source text of a top-level function's body.
 * @param fileName - File name used for diagnostics.
 * @param sourceText - TypeScript module text.
 * @param functionName - Name of a top-level function declaration.
 * @returns The body text, or null when the module declares no such function.
 */
export function functionBodyText(
    fileName: string,
    sourceText: string,
    functionName: string
): string | null {
    const source = ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2021,
        true
    );

    for (const statement of source.statements) {
        if (
            ts.isFunctionDeclaration(statement) &&
            statement.name?.text === functionName &&
            statement.body !== undefined
        ) {
            return statement.body.getText(source);
        }
    }

    return null;
}

/**
 * List the string literal members of a top-level union type alias.
 * @param fileName - File name used for diagnostics.
 * @param sourceText - TypeScript module text.
 * @param typeName - Name of a top-level type alias.
 * @returns Sorted string members, empty when the alias is missing or not a union of strings.
 */
export function stringUnionMembers(
    fileName: string,
    sourceText: string,
    typeName: string
): readonly string[] {
    const source = ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.ES2021,
        true
    );
    const members: string[] = [];

    for (const statement of source.statements) {
        if (
            ts.isTypeAliasDeclaration(statement) &&
            statement.name.text === typeName &&
            ts.isUnionTypeNode(statement.type)
        ) {
            for (const member of statement.type.types) {
                if (
                    ts.isLiteralTypeNode(member) &&
                    ts.isStringLiteral(member.literal)
                ) {
                    members.push(member.literal.text);
                }
            }
        }
    }

    return members.sort();
}

/**
 * Read the rows of a markdown table as cells, skipping its header and rule.
 * @param markdown - Markdown text containing one table.
 * @returns One array of trimmed cells per body row.
 */
export function markdownTableRows(
    markdown: string
): readonly (readonly string[])[] {
    return markdown
        .split('\n')
        .filter((line) => line.startsWith('|'))
        .slice(2)
        .map((line) =>
            line
                .slice(1, -1)
                .split('|')
                .map((cell) => cell.trim())
        );
}
