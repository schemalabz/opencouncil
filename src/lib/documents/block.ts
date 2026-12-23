// What a block of a document is (#1036). A document is an ordered list of
// blocks. A block is one file in ./blocks and one line in ./blocks/index.ts.
import type { MeetingDataForExport } from '@/lib/export/meetings';
import { meetingLabel } from '@/lib/meetingName';
import type { DocxElement } from '@/lib/minutes/markdownToDocx';
import type { MinutesData, MissingValue } from '@/lib/minutes/types';
import type { RoleTitles } from '@/lib/utils/roles';

export type { DocxElement };

/** A name that an admin reads: in Greek, and in English. */
export interface Label {
    el: string;
    en: string;
}

/** A label in the language of the page: Greek on the Greek page, English on each other page. */
export function labelText(label: Label, locale: string): string {
    return locale === 'el' ? label.el : label.en;
}

/**
 * The only kind of setting: one value out of a fixed list. No setting takes
 * text that a person types, so two bodies with the same choices get the same
 * words. The first option is the value of a template that holds none.
 */
export interface Choice {
    label: Label;
    options: readonly [ChoiceOption, ...ChoiceOption[]];
}

interface ChoiceOption {
    value: string;
    label: Label;
    /** The blocks that a document must also hold when a block prints with this option. */
    needs?: readonly string[];
}

export type Choices = Record<string, Choice>;

/** The values that a choice can have. */
export type ChoiceValue<C extends Choice> = C['options'][number]['value'];

/** The value of each choice, by the key of the choice. */
export type ChoiceValues<C extends Choices> = { [K in keyof C]: ChoiceValue<C[K]> };

/** The transcript of a meeting with the people who speak in it. `roleTitles` are in the language of the city. */
export type TranscriptData = MeetingDataForExport & { roleTitles: RoleTitles };

/** What the blocks print from, part by part. */
export interface DocumentData {
    /** The properties of the file and the page headers name the meeting and the municipality. */
    head: { title: string; municipality: string };
    minutes: MinutesData;
    transcript: TranscriptData;
}

/**
 * What a block reads. A block awaits the parts that it prints, and each part
 * loads one time for the whole document. A document that prints no minutes
 * block does not read the minutes.
 */
export type DocumentContext = { [K in keyof DocumentData]: () => Promise<DocumentData[K]> };

export interface Block<C extends Choices = Choices> {
    /** The name that a template holds. Do not change it after a template uses it. */
    type: string;
    label: Label;
    /** What the block prints, in one sentence. The template page shows it beside the name. */
    description: Label;
    settings: C;
    /**
     * The blocks that a document with this block must also hold, whatever its
     * settings are. A link to a part that is not in the document prints an
     * error in Word. A need of one form only is on the option of that form.
     */
    needs?: readonly string[];
    /**
     * The values that the block prints without, for the minutes of a meeting.
     * The minutes card names the missing values of the blocks that the
     * template of a body prints (`missingFixedValues`).
     */
    missingValues?(minutes: MinutesData): MissingValue[];
    /** The paragraphs and the tables of the block, for the meeting of the context. Nothing to print is an empty list. */
    render(context: DocumentContext, settings: ChoiceValues<C>): Promise<DocxElement[]>;
}

/** Gives `render` the values of the block's own choices as its second parameter. */
export function block<const C extends Choices>(definition: Block<C>): Block<C> {
    return definition;
}

/**
 * The value of each choice of a block: the value that the template holds, or
 * the first option. A value that is not an option is an error, and so is a
 * value for a choice that the block does not have.
 */
export function choiceValues(block: Block, held: Record<string, string> = {}): Record<string, string> {
    const unknown = Object.keys(held).find(key => !(key in block.settings));
    if (unknown !== undefined) throw new Error(`The block "${block.type}" has no setting "${unknown}"`);
    return Object.fromEntries(Object.entries(block.settings).map(([key, choice]) => {
        const value = held[key] ?? choice.options[0].value;
        if (!choice.options.some(option => option.value === value)) {
            throw new Error(`"${value}" is not an option of the setting "${key}" of the block "${block.type}"`);
        }
        return [key, value];
    }));
}

/**
 * The blocks that a document must also hold for a block with the settings
 * that a template holds: the needs of the block, then the needs of the option
 * of each choice. The template page reads the same function as the server.
 */
export function neededBlocks(block: Pick<Block, 'settings' | 'needs'>, held: Record<string, string> = {}): string[] {
    const ofOptions = Object.entries(block.settings).flatMap(([key, choice]) =>
        (choice.options.find(option => option.value === held[key]) ?? choice.options[0]).needs ?? []);
    return [...new Set([...(block.needs ?? []), ...ofOptions])];
}

/**
 * A context over the parts in `known`, which the caller holds already. Each
 * other part comes from `load` on its first read. The head comes from a known
 * part when there is one, so that a caller with the minutes in hand reads
 * nothing more.
 */
export function documentContext(
    known: Partial<Pick<DocumentData, 'minutes' | 'transcript'>>,
    load: Partial<DocumentContext> = {},
): DocumentContext {
    const { minutes, transcript } = known;
    const head = minutes
        ? { title: minutes.meeting.name, municipality: minutes.city.name_municipality }
        : transcript && headOfMeeting(transcript.meeting, transcript.city);

    return {
        head: part('head', head, load.head),
        minutes: part('minutes', minutes, load.minutes),
        transcript: part('transcript', transcript, load.transcript),
    };
}

/** One part of a context: the value that the caller holds, or the result of the first call of the loader. */
function part<T>(name: string, held: T | undefined, loader: (() => Promise<T>) | undefined): () => Promise<T> {
    let value: Promise<T> | undefined;
    return () => value ??= (async () => {
        if (held !== undefined) return held;
        if (!loader) throw new Error(`The document context has no ${name}`);
        return loader();
    })();
}

/** The minutes carry the same title (`getMinutesData`), so a document has one head whichever part gives it. */
export function headOfMeeting(meeting: TranscriptData['meeting'], city: TranscriptData['city']): DocumentData['head'] {
    return { title: meetingLabel(meeting, 'el', city.timezone), municipality: city.name_municipality };
}

/**
 * The bookmark at the start of a block in a document with anchors
 * (`renderDocument`). `index` is the place of the block in the template. Word
 * hides a bookmark whose name starts with an underscore.
 */
export function blockAnchor(index: number): string {
    return `_block_${index}`;
}

/** What the template page shows of a block. It holds no function, so the server can send it to the browser. */
export type BlockDescriptor = Pick<Block, 'type' | 'label' | 'description' | 'settings'> & { needs: readonly string[] };
