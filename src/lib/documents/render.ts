import { Document, Packer, type FileChild } from 'docx';
import { blockAnchor, choiceValues, type Block, type DocumentContext } from './block';
import { BLOCKS } from './blocks';
import { Anchored } from './docx/anchored';
import { LAYOUTS } from './docx/layout';
import type { DocumentTemplate } from './templates';

/**
 * The DOCX of a template for the meeting of the context: each block in the
 * order of the template, inside the pages of the layout.
 *
 * - `blocks`: the list that the template names its blocks from.
 * - `anchors`: each block that prints starts with a bookmark (`blockAnchor`),
 *   so a preview can show the start of a block.
 */
export async function renderDocument(
    template: DocumentTemplate,
    context: DocumentContext,
    { blocks = BLOCKS, anchors = false }: { blocks?: readonly Block[]; anchors?: boolean } = {},
): Promise<Buffer> {
    const children: FileChild[] = [];
    for (const [index, { type, settings }] of template.blocks.entries()) {
        const block = blocks.find(candidate => candidate.type === type);
        if (!block) throw new Error(`The template "${template.name}" names the block "${type}", which does not exist`);
        const [first, ...rest] = await block.render(context, choiceValues(block, settings));
        if (first) children.push(anchors ? new Anchored(first, blockAnchor(index)) : first, ...rest);
    }

    const head = await context.head();
    return Packer.toBuffer(new Document({
        creator: 'OpenCouncil',
        // With no value here the library writes its own «Un-named».
        lastModifiedBy: 'OpenCouncil',
        title: head.title,
        description: template.name,
        ...LAYOUTS[template.layout](head, children),
    }));
}
