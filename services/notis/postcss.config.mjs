/** @type {import('postcss-load-config').Config} */
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
    // After Tailwind: alpha fallbacks for opacity on our hsl(var(--x)) colours (see the plugin).
    '@opencouncil/ui/postcss/tint-fallback': {},
  },
};

export default config;
