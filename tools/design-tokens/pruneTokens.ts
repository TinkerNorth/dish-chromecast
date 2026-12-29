import postcss, { type ChildNode } from 'postcss';

const TOKEN_PROP = /^--dish-[a-z0-9-]+$/u;
const TOKEN_USE = /(?<=var\(\s*)--dish-[a-z0-9-]+/gu;
const LIGHT_THEME_SELECTOR = /\[data-theme\s*=\s*["']?light["']?\]/iu;
const LIGHT_COLOR_SCHEME_MEDIA = /prefers-color-scheme\s*:\s*light\b/iu;

/**
 * Extract every `--dish-*` custom property name referenced via `var(...)` in a
 * CSS declaration value.
 * @param value - Comment-free CSS declaration value.
 * @returns Referenced `--dish-*` token names.
 */
function extractTokenRefs(value: string): readonly string[] {
    return [...value.matchAll(TOKEN_USE)].map(([name]) => name);
}

/**
 * Remove rules and block at-rules whose bodies contain no remaining
 * declarations or nested rules (bottom-up).
 * @param nodes - PostCSS child node list to prune in place.
 */
function pruneEmptyContainers(nodes: readonly ChildNode[]): void {
    for (const child of [...nodes]) {
        if (
            (child.type === 'rule' || child.type === 'atrule') &&
            child.nodes !== undefined
        ) {
            pruneEmptyContainers(child.nodes);

            if (child.nodes.every((node) => node.type === 'comment')) {
                child.remove();
            }
        }
    }
}

/**
 * List the design tokens a stylesheet reads.
 * @param css - Stylesheet text.
 * @returns Custom property names, each once.
 */
export function usedTokens(css: string): ReadonlySet<string> {
    const root = postcss.parse(css);
    const names = new Set<string>();

    root.walkDecls((decl) => {
        for (const name of extractTokenRefs(decl.value)) {
            names.add(name);
        }
    });

    return names;
}

/**
 * Cut the design system's token file down to what one page ships: the dark
 * theme, because a TV is dark whatever its setting says, and only the custom
 * properties the page reads, or that one of those refers to. Every value
 * stays the one in the token file.
 * @param tokensCss - The design system's dish-tokens.css.
 * @param pageCss - Stylesheet that reads the tokens.
 * @returns The token rules the page needs.
 */
export function pruneTokens(tokensCss: string, pageCss: string): string {
    const used = new Set(usedTokens(pageCss));
    const root = postcss.parse(tokensCss);

    root.walkAtRules('media', (atRule) => {
        if (LIGHT_COLOR_SCHEME_MEDIA.test(atRule.params)) {
            atRule.remove();
        }
    });

    root.walkRules((rule) => {
        if (
            rule.selectors.every((selector) =>
                LIGHT_THEME_SELECTOR.test(selector)
            )
        ) {
            rule.remove();
        }
    });

    const tokenValues = new Map<string, string[]>();

    root.walkDecls(TOKEN_PROP, (decl) => {
        const values = tokenValues.get(decl.prop);

        if (values === undefined) {
            tokenValues.set(decl.prop, [decl.value]);
        } else {
            values.push(decl.value);
        }
    });

    // A set visits what is added to it while it is walked.
    for (const name of used) {
        for (const value of tokenValues.get(name) ?? []) {
            for (const reference of extractTokenRefs(value)) {
                used.add(reference);
            }
        }
    }

    const missing = [...used].filter((name) => !tokenValues.has(name));

    if (missing.length > 0) {
        throw new Error(`dish-tokens.css has no ${missing.join(', ')}`);
    }

    root.walkDecls(TOKEN_PROP, (decl) => {
        if (!used.has(decl.prop)) {
            decl.remove();
        }
    });

    pruneEmptyContainers(root.nodes);

    return root.toString();
}
