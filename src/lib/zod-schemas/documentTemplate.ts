import * as z from 'zod';
import { LAYOUT_NAMES } from '@/lib/documents/layouts';

/** How many blocks one document holds at most. The longest reference document has fewer than half of this. */
export const MAX_TEMPLATE_BLOCKS = 60;

// One block of a document template: the type of the block and the value of
// each of its choices. Whether the type and the values exist is the question
// of the block list (templateProblems), which only the server holds.
export const templateBlockSchema = z.object({
    type: z.string().min(1).max(64),
    settings: z.record(z.string().max(64), z.string().max(64)).optional(),
});

export const templateBlocksSchema = z.array(templateBlockSchema).min(1).max(MAX_TEMPLATE_BLOCKS);

export const layoutSchema = z.enum(LAYOUT_NAMES);

/** A document template as a superadmin writes it. */
export const documentTemplateInputSchema = z.object({
    name: z.string().trim().min(2).max(120),
    layout: layoutSchema,
    blocks: templateBlocksSchema,
});

export type DocumentTemplateInput = z.infer<typeof documentTemplateInputSchema>;
