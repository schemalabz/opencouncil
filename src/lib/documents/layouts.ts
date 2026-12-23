/**
 * The names of the page layouts. A stored template holds one as text, so a new
 * layout needs no migration. The renderer of each name is in ./docx/layout.ts.
 * The names are apart from it because the browser reads them, and the docx
 * library stays on the server.
 */
export const LAYOUT_NAMES = ['plain', 'book', 'pageNumber'] as const;

export type Layout = (typeof LAYOUT_NAMES)[number];
