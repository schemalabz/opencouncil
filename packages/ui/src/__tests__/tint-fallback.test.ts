import postcss, { type PluginCreator } from 'postcss';

const tintFallback = jest.requireActual<PluginCreator<void>>('../../postcss/tint-fallback.cjs');

const run = (css: string) => postcss([tintFallback()]).process(css, { from: undefined }).css;

describe('tint-fallback', () => {
    it('adds an alpha fallback inside a rule (the dev output)', () => {
        const out = run(`.bg-foreground\\/10 {
  background-color: hsl(var(--foreground));
  @supports (color: color-mix(in lab, red, red)) {
    background-color: color-mix(in oklab, hsl(var(--foreground)) 10%, transparent);
  }
}`);
        expect(out).toMatch(/background-color: hsl\(var\(--foreground\)\);\s*background-color: hsl\(var\(--foreground\) \/ 10%\);\s*@supports/);
    });

    it('adds a separate fallback rule before a flattened @supports block (the production output)', () => {
        const out = run(`.bg-foreground, .bg-foreground\\/10 { background-color: hsl(var(--foreground)); }
@supports (color: color-mix(in lab, red, red)) {
  .bg-foreground\\/10 { background-color: color-mix(in oklab, hsl(var(--foreground)) 10%, transparent); }
}`);
        expect(out.replace(/\s+/g, ' ')).toContain('.bg-foreground\\/10 { background-color: hsl(var(--foreground) / 10%); } @supports');
        expect(out).toContain('.bg-foreground, .bg-foreground\\/10 { background-color: hsl(var(--foreground)); }');
    });

    it('leaves values with other colour mixes alone', () => {
        const css = `.x { color: #000; @supports (color: color-mix(in lab, red, red)) { color: color-mix(in oklab, var(--color-black) 50%, transparent); } }`;
        expect(run(css)).toBe(css);
    });
});
