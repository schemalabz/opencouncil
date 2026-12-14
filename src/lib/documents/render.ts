import { Document, Packer } from 'docx';
import { choiceValues, type Block, type DocumentContext, type DocxElement } from './block';
import { BLOCKS } from './blocks';
import { LAYOUTS } from './docx/layout';
import type { DocumentTemplate } from './templates';

/**
 * The DOCX of a template for the meeting of the context: each block in the
 * order of the template, inside the pages of the layout. `blocks` is the list
 * that the template names its blocks from.
 */
export async function renderDocument(
    template: DocumentTemplate,
    context: DocumentContext,
    blocks: readonly Block[] = BLOCKS,
): Promise<Buffer> {
    const children: DocxElement[] = [];
    for (const { type, settings } of template.blocks) {
        const block = blocks.find(candidate => candidate.type === type);
        if (!block) throw new Error(`The template "${template.name}" names the block "${type}", which does not exist`);
        children.push(...await block.render(context, choiceValues(block, settings)));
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
