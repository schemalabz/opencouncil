// Every block that a document can hold. A new block is one file in this
// directory and one line in this list.
import type { Block } from '../block';
import { attendanceChanges } from './attendanceChanges';
import { committeeComposition } from './committeeComposition';
import { discussionOrder } from './discussionOrder';
import { epilogue } from './epilogue';
import { invitationParagraph } from './invitationParagraph';
import { minutesTitlePage } from './minutesTitlePage';
import { preamble } from './preamble';
import { presentAbsentTable } from './presentAbsentTable';
import { quorumStart } from './quorumStart';
import { rollCall } from './rollCall';
import { signatures } from './signatures';
import { subjectList } from './subjectList';
import { subjects } from './subjects';
import { transcript } from './transcript';
import { transcriptTitlePage } from './transcriptTitlePage';

export const BLOCKS: readonly Block[] = [
    minutesTitlePage,
    invitationParagraph,
    committeeComposition,
    rollCall,
    presentAbsentTable,
    quorumStart,
    attendanceChanges,
    discussionOrder,
    subjectList,
    preamble,
    subjects,
    epilogue,
    signatures,
    transcriptTitlePage,
    transcript,
];
