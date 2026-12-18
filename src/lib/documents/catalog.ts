// What a document template may hold, checked against the list of blocks. The
// list imports the docx library, so this module stays on the server; the
// template page gets the descriptors as data.
import { choiceValues, neededBlocks, type Block, type BlockDescriptor } from './block';
import { BLOCKS } from './blocks';
import type { MinutesFixedSentences, MissingValue } from '@/lib/minutes/types';
import type { DocumentTemplate } from './templates';

/** Each block as the template page shows it, in the order of the list. */
export function blockCatalog(blocks: readonly Block[] = BLOCKS): BlockDescriptor[] {
    return blocks.map(({ type, label, description, settings, needs = [] }) => ({ type, label, description, settings, needs }));
}

/**
 * Why the blocks of a template cannot print, one sentence per fault. Empty
 * when they can: each type exists and stands one time, each setting holds an
 * option of its choice, and each block has the blocks that its settings need.
 *
 * One time: a second copy of the subjects writes the bookmarks of the first,
 * so a page link has two targets. No block of the platform prints a part that
 * a document holds two times.
 */
export function templateProblems(template: Pick<DocumentTemplate, 'blocks'>, blocks: readonly Block[] = BLOCKS): string[] {
    const problems: string[] = [];
    const held = new Set(template.blocks.map(entry => entry.type));
    for (const [index, { type, settings }] of template.blocks.entries()) {
        const block = blocks.find(candidate => candidate.type === type);
        if (!block) {
            problems.push(`Block ${index + 1}: the block "${type}" does not exist`);
            continue;
        }
        if (template.blocks.findIndex(entry => entry.type === type) < index) {
            problems.push(`Block ${index + 1}: the document holds the block "${type}" already`);
        }
        try {
            choiceValues(block, settings);
        } catch (error) {
            problems.push(`Block ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
        for (const needed of neededBlocks(block, settings)) {
            if (!held.has(needed)) problems.push(`Block ${index + 1}: the block "${type}" needs the block "${needed}" in the same document`);
        }
    }
    return problems;
}

/**
 * The values that the document of a template prints without: the missing
 * values of each fixed sentence that a block of the template prints, each
 * value one time. Empty for a template with no such block.
 */
export function missingFixedValues(
    template: Pick<DocumentTemplate, 'blocks'>,
    sentences: MinutesFixedSentences | undefined,
    blocks: readonly Block[] = BLOCKS,
): MissingValue[] {
    if (!sentences) return [];
    const missing = template.blocks.flatMap(({ type }) => {
        const sentence = blocks.find(candidate => candidate.type === type)?.fixedSentence;
        return sentence ? sentences[sentence].missing : [];
    });
    return [...new Set(missing)];
}
