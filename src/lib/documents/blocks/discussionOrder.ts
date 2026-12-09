import { Paragraph, TextRun } from 'docx';
import { block } from '../block';
import { FONT_SIZE } from '../docx/style';

/** The order of the discussion, when the body did not follow the order of the agenda. */
export const discussionOrder = block({
    type: 'discussionOrder',
    label: { el: 'Σειρά συζήτησης', en: 'Order of discussion' },
    settings: {},
    async render(context) {
        const { discussionOrderLabel } = await context.minutes();
        if (!discussionOrderLabel) return [];

        return [new Paragraph({
            spacing: { before: 200, after: 200 },
            children: [
                new TextRun({ text: 'Σειρά συζήτησης: ', bold: true, size: FONT_SIZE.BODY }),
                new TextRun({ text: discussionOrderLabel, size: FONT_SIZE.BODY }),
            ],
        })];
    },
});
