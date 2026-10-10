/**
 * PostCSS plugin, run after @tailwindcss/postcss.
 *
 * Tailwind 4 writes an opacity modifier on a theme colour as
 *   color-mix(in oklab, hsl(var(--x)) N%, transparent)
 * inside `@supports (color: color-mix(in lab, red, red))`, and puts the colour without alpha
 * in front of it as the fallback. Our colours are `hsl(var(--x))` over HSL channel tokens, which
 * Tailwind cannot resolve at build time, so a browser without color-mix() (Chrome < 111,
 * Safari < 16.2) paints `bg-foreground/10` as solid near-black.
 *
 * For every such declaration this plugin adds a fallback with the alpha written into hsl(),
 * `hsl(var(--x) / N%)`, just before the @supports block. That is what Tailwind 3 emitted, and it
 * works in every browser. It handles both the nested form (dev) and the flattened form that
 * Lightning CSS produces in production, where the opaque fallback may share a rule with other
 * selectors.
 */
const SUPPORTS = /color-mix\(in lab,\s*red,\s*red\)/;
const MIX = /color-mix\(in oklab,\s*hsl\(var\((--[\w-]+)\)\)\s+([\d.]+%),\s*transparent\)/g;

function withAlpha(value) {
    let all = true;
    const out = value.replace(/color-mix\([^()]*(?:\([^()]*(?:\([^()]*\))?[^()]*\)[^()]*)*\)/g, (m) => {
        MIX.lastIndex = 0;
        const hit = MIX.exec(m);
        if (!hit || hit[0] !== m) { all = false; return m; }
        return `hsl(var(${hit[1]}) / ${hit[2]})`;
    });
    return all && out !== value ? out : null;
}

module.exports = () => ({
    postcssPlugin: 'opencouncil-tint-fallback',
    OnceExit(root) {
        root.walkAtRules('supports', (at) => {
            if (!SUPPORTS.test(at.params)) return;
            const parent = at.parent;
            if (parent.type === 'rule') {
                // Nested form: the @supports block sits inside the utility rule.
                at.each((decl) => {
                    if (decl.type !== 'decl') return;
                    const v = withAlpha(decl.value);
                    if (v) at.before(decl.clone({ value: v }));
                });
            } else {
                // Flattened form: @supports holds rules with the same selectors.
                at.each((rule) => {
                    if (rule.type !== 'rule') return;
                    const fallback = rule.clone({ nodes: [] });
                    rule.each((decl) => {
                        if (decl.type !== 'decl') return;
                        const v = withAlpha(decl.value);
                        if (v) fallback.append(decl.clone({ value: v }));
                    });
                    if (fallback.nodes.length) at.before(fallback);
                });
            }
        });
    },
});
module.exports.postcss = true;
