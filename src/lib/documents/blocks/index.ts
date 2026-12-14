// Every block that a document can hold. A new block is one file in this
// directory and one line in this list.
import type { Block } from '../block';
import { attendanceChanges } from './attendanceChanges';
import { discussionOrder } from './discussionOrder';
import { epilogue } from './epilogue';
import { minutesTitlePage } from './minutesTitlePage';
import { preamble } from './preamble';
import { rollCall } from './rollCall';
import { subjectList } from './subjectList';
import { subjects } from './subjects';
import { transcript } from './transcript';
import { transcriptTitlePage } from './transcriptTitlePage';

export const BLOCKS: readonly Block[] = [
    minutesTitlePage,
    rollCall,
    attendanceChanges,
    discussionOrder,
    subjectList,
    preamble,
    subjects,
    epilogue,
    transcriptTitlePage,
    transcript,
];
