/**
 * The files that a person or an assistant uploads straight to our bucket, for
 * a meeting: what each kind accepts, how its file is named, and who may
 * upload it. The browser's drop zone, its upload routes and the MCP upload
 * tools all read this one table.
 */
import { LOGO_IMAGE_TYPES } from '@/lib/utils/imageUpload';
import type * as z from 'zod';
import type { AuthorizationScope } from '@/lib/auth';
import type { Right } from '@/lib/auth/rights';
import type { uploadConfigSchema } from '@/lib/zod-schemas/upload';

/** Content types accepted for logo uploads (cities, parties); the reason for the set is with the list. */
export const ALLOWED_LOGO_CONTENT_TYPES = LOGO_IMAGE_TYPES;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** The formats a meeting file can take. The extension names the format of a picked or dropped file. */
export const UPLOAD_FORMATS = {
    pdf: { contentType: 'application/pdf', extension: 'pdf' },
    docx: { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
    mp4: { contentType: 'video/mp4', extension: 'mp4' },
    mov: { contentType: 'video/quicktime', extension: 'mov' },
    mkv: { contentType: 'video/x-matroska', extension: 'mkv' },
    mp3: { contentType: 'audio/mpeg', extension: 'mp3' },
    wav: { contentType: 'audio/wav', extension: 'wav' },
    m4a: { contentType: 'audio/mp4', extension: 'm4a' },
    aac: { contentType: 'audio/aac', extension: 'aac' },
} as const;
export type UploadFormat = keyof typeof UPLOAD_FORMATS;

/**
 * The meeting files, the formats the task server reads for each, and their
 * size limits.
 * - agenda: processAgenda reads a PDF or a .docx (documentConversion in
 *   opencouncil-tasks). It refuses a legacy .doc: convert one to PDF first.
 * - decision: the decision reading reads a PDF.
 * - municipalMinutes: fixFromMinutes reads a PDF or a .docx, as processAgenda
 *   does (#876). The file is private: a municipality can give us minutes that
 *   it does not publish. The task server gets a signed URL to read it.
 * - recording: video in MP4, QuickTime or Matroska, or audio in MP3, WAV,
 *   M4A or AAC. The task server turns every source into an mp4 and an mp3
 *   (downloadYTV in opencouncil-tasks), and it has transcribed each of these.
 * A PDF reaches Claude base64-encoded, in a request of at most 32 MB, so the
 * task server stops at 20 MiB (MAX_DOCUMENT_BYTES). A recording of a whole
 * day of sittings at 1080p stays well under 40 GiB.
 */
export const UPLOAD_KINDS = {
    agenda: { formats: ['pdf', 'docx'], maxBytes: 20 * MiB },
    decision: { formats: ['pdf'], maxBytes: 20 * MiB },
    municipalMinutes: { formats: ['pdf', 'docx'], maxBytes: 20 * MiB, private: true },
    recording: { formats: ['mp4', 'mov', 'mkv', 'mp3', 'wav', 'm4a', 'aac'], maxBytes: 40 * GiB },
} as const satisfies Record<string, { formats: readonly UploadFormat[]; maxBytes: number; private?: true }>;
export type UploadKind = keyof typeof UPLOAD_KINDS;

/** The names of the kinds and formats, as the non-empty tuples a zod enum takes. */
export const UPLOAD_KIND_NAMES = Object.keys(UPLOAD_KINDS) as [UploadKind, ...UploadKind[]];
export const UPLOAD_FORMAT_NAMES = Object.keys(UPLOAD_FORMATS) as [UploadFormat, ...UploadFormat[]];

/** The format of a file of this kind, read from its name; null when the kind does not take it. */
export function uploadFormatOfFile(kind: UploadKind, filename: string): UploadFormat | null {
    const extension = filename.toLowerCase().split('.').pop();
    const formats: readonly UploadFormat[] = UPLOAD_KINDS[kind].formats;
    return formats.find(format => UPLOAD_FORMATS[format].extension === extension) ?? null;
}

/** The `accept` list of a file input for this kind: the extensions and the content types it takes. */
export function uploadAccept(kind: UploadKind): string {
    return UPLOAD_KINDS[kind].formats
        .flatMap(format => [`.${UPLOAD_FORMATS[format].extension}`, UPLOAD_FORMATS[format].contentType])
        .join(',');
}

export type UploadConfig = z.output<typeof uploadConfigSchema>;

/** How a client sends a file to the bucket: startUpload in lib/uploads makes it. */
export interface UploadPlan {
    key: string
    /** Where the file is, once uploaded. The file of a private kind is not readable there without a signature. */
    publicUrl: string
    method: 'PUT'
    /** The headers that every PUT must send, exactly as given. */
    headers: Record<string, string>
    /** The size of every part but the last one, which takes the rest of the file. */
    partSize: number
    parts: { partNumber: number; uploadUrl: string }[]
    expiresIn: number
    /** What completeUpload needs after the parts. Null for one PUT, which needs nothing more. */
    completion: { uploadId: string; token: string } | null
}

/**
 * The readable parts of the name of an upload, `{cityId}_{bodyId}_{identifier}_{kind}`,
 * before the random part that keeps every key new.
 *
 * The name follows the scope that authorized the upload (#828). A file for an
 * existing meeting is named after that meeting, whatever identifier the
 * caller sent: an admin of one body must not get a key that names a meeting
 * of another body. A file for a meeting that does not exist yet carries the
 * id of its body, so two bodies never share a name for the same date.
 *
 * The name is for a person who reads the bucket. It does not prove which
 * meeting owns a file: the key of a private file also carries a digest of
 * the exact ids (startUpload and isMeetingUpload in lib/uploads).
 */
export function uploadNameParts(config: UploadConfig): string[] {
    return [
        config.cityId,
        !config.councilMeetingId && config.administrativeBodyId ? config.administrativeBodyId : undefined,
        config.councilMeetingId ?? config.identifier,
        config.kind,
    ].filter((part): part is string => Boolean(part));
}

/** The right an upload of this kind needs: a decision is a record, the other files are the meeting's. */
export function uploadRight(kind: UploadKind): Right {
    return kind === 'decision' ? 'records.edit' : 'meeting.manage'
}

/**
 * Who may upload under a config: who holds the right of the kind on the
 * meeting when the config names one, on the body when it names a body for a
 * meeting not yet created, and on the city otherwise.
 */
export function uploadAuthorizationScope(config: UploadConfig): AuthorizationScope {
    if (config.councilMeetingId) return { cityId: config.cityId, councilMeetingId: config.councilMeetingId }
    if (config.administrativeBodyId) return { cityId: config.cityId, administrativeBodyId: config.administrativeBodyId }
    return { cityId: config.cityId }
}
