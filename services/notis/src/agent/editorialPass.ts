import { normalizeUsage, usageToCost } from "./pricing";
import { AuthorityType, Deps, EditorialBrief, EditorialSubject, Usage } from "./types";

const TOP_SUBJECTS_FOR_DETAIL = 8;
// The output carries scores + a Greek note for EVERY subject; big κοινότητα
// agendas (35+ items) overflow 8k and a truncated response is unparseable.
// Only actual tokens are billed, so the generous cap costs nothing.
const MAX_TOKENS = 32768;

interface McpMeetingSubject {
  id?: string;
  url?: string;
  subjectId?: string;
  name?: string;
  topic?: { name?: string } | string | null;
  topicLabels?: string[];
  discussionSeconds?: number;
  description?: string | null;
  location?: { text?: string | null; lng?: number | null; lat?: number | null } | string | null;
}

interface McpMeeting {
  id?: string;
  url?: string;
  name?: string;
  dateTime?: string;
  date?: string;
  subjects?: McpMeetingSubject[];
}

/**
 * JSON schema for the model's structured output (scores + notes per subject).
 *
 * `subjectId` is a plain string, not an enum of the meeting's ids. The enum
 * pinned the schema to one meeting and bought nothing: the response is matched
 * by id below, a subject the model omits already reads as unscored, and an id
 * it invents lands in the map unread. What the enum did buy was a 400 on any
 * meeting with no subjects — «Enum must be a non-empty array» — which the
 * poller then retried on every tick for the whole event window.
 */
function briefSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["headline", "subjects"],
    properties: {
      headline: { type: "string" },
      subjects: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["subjectId", "scores", "note", "locationHints"],
          properties: {
            subjectId: { type: "string" },
            scores: {
              type: "object",
              additionalProperties: false,
              required: ["hyperlocal", "citywide", "contention", "novelty", "money"],
              properties: {
                hyperlocal: { type: "integer" },
                citywide: { type: "integer" },
                contention: { type: "integer" },
                novelty: { type: "integer" },
                money: { type: "integer" },
              },
            },
            note: { type: "string" },
            locationHints: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  };
}

/** The headline of a brief for a meeting with no subjects. Not an empty
 *  string: the admin ledger falls back with `??`, which an empty string
 *  passes, and it would render a blank row instead of saying why. */
export const EMPTY_BRIEF_HEADLINE = "Χωρίς θέματα στην ημερήσια διάταξη.";

const clamp = (n: unknown): number => Math.max(0, Math.min(5, Math.round(Number(n) || 0)));

function subjectTopicLabels(s: McpMeetingSubject): string[] {
  if (Array.isArray(s.topicLabels)) return s.topicLabels;
  if (typeof s.topic === "string") return [s.topic];
  if (s.topic && typeof s.topic === "object" && s.topic.name) return [s.topic.name];
  return [];
}

/** The subject's mapped location with coordinates, when the MCP carries them. */
function subjectLocation(
  s: McpMeetingSubject,
): { text: string | null; lng: number; lat: number } | null {
  if (!s.location || typeof s.location !== "object") return null;
  const { text, lng, lat } = s.location;
  if (typeof lng !== "number" || typeof lat !== "number") return null;
  return { text: text ?? null, lng, lat };
}

/**
 * The shared per-meeting editorial pass: fetch the meeting record over MCP
 * (direct tools/call, no model mediation), then one non-agentic model call
 * with structured output to score every subject. Runs once per meeting;
 * per-user wakes read the resulting brief instead of 60 raw subjects.
 */
export async function editorialPass(
  cityId: string,
  meetingId: string,
  deps: Deps,
  phase: "agenda" | "summary" = "summary",
  authorityType?: AuthorityType,
): Promise<{ brief: EditorialBrief; usage: Usage; costUsd: number }> {
  const raw = (await deps.mcp.call("get_meeting", { cityId, meetingId })) as
    | McpMeeting
    | { meeting?: McpMeeting };
  const meeting: McpMeeting = ("meeting" in raw && raw.meeting ? raw.meeting : raw) as McpMeeting;

  const subjects = (meeting.subjects ?? [])
    .map((s) => ({
      id: String(s.id ?? s.subjectId ?? ""),
      name: String(s.name ?? ""),
      topicLabels: subjectTopicLabels(s),
      discussionSeconds: Number(s.discussionSeconds ?? 0),
      description: s.description ?? null,
      location: subjectLocation(s),
      url: s.url,
    }))
    .filter((s) => s.id)
    .sort((a, b) => b.discussionSeconds - a.discussionSeconds);

  // Nothing to score, so nothing to ask. Λογοδοσία sessions arrive in exactly
  // this shape — an agenda PDF with no numbered items — and a task that marks
  // itself succeeded before it writes its subjects arrives this way for a few
  // seconds too. The caller decides which of the two it is looking at.
  if (subjects.length === 0) {
    return {
      brief: {
        cityId,
        meetingId,
        generatedAt: deps.now().toISOString(),
        headline: EMPTY_BRIEF_HEADLINE,
        ...(meeting.url ? { meetingUrl: meeting.url } : {}),
        subjects: [],
      },
      // Nothing was asked of the model, so nothing was spent.
      usage: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
      costUsd: 0,
    };
  }

  // Enrich the most-discussed subjects with their full record — but only for
  // the post-meeting brief. The agenda brief runs before the meeting: subject
  // details carry outcomes and exchanges that must not leak into a preview.
  const detailed = new Map<string, unknown>();
  if (phase === "summary") {
    const top = subjects.slice(0, TOP_SUBJECTS_FOR_DETAIL).filter((s) => s.discussionSeconds > 0);
    const details = await Promise.all(
      top.map((s) => deps.mcp.call("get_subject", { subjectId: s.id }).catch(() => null)),
    );
    top.forEach((s, i) => {
      if (details[i]) detailed.set(s.id, details[i]);
    });
    // A degraded MCP must not silently yield a detail-free brief.
    const failures = top.length - detailed.size;
    if (failures > 0) {
      console.warn(
        `[notis:editorial] ${failures}/${top.length} subject detail fetches failed for ${cityId}/${meetingId}`,
      );
    }
  }

  const modelInput = {
    phase,
    meeting: {
      id: meetingId,
      cityId,
      name: meeting.name,
      date: meeting.dateTime ?? meeting.date,
      // Only a region is named, so the input of a municipal meeting is what
      // it was.
      ...(authorityType === "region" ? { authority: "region" } : {}),
    },
    subjects: subjects.map((s) => ({
      subjectId: s.id,
      name: s.name,
      topicLabels: s.topicLabels,
      discussionSeconds: s.discussionSeconds,
      description: s.description,
      // Text only for the model — coordinates are attached mechanically below.
      locationText: s.location?.text ?? undefined,
      detail: detailed.get(s.id) ?? undefined,
    })),
  };

  const response = await deps.anthropic.create({
    model: deps.config.model,
    max_tokens: MAX_TOKENS,
    system: [{ type: "text", text: deps.prompts.editorial }],
    messages: [{ role: "user", content: JSON.stringify(modelInput) }],
    output_config: {
      effort: deps.config.effort,
      format: { type: "json_schema", schema: briefSchema() },
    },
  });

  const usage = normalizeUsage(response.usage);

  const textBlock = response.content.find(
    (b): b is { type: "text"; text: string } =>
      typeof b === "object" && b !== null && (b as { type?: string }).type === "text",
  );
  if (!textBlock) {
    throw new Error(`editorialPass: model returned no text content (stop: ${response.stop_reason})`);
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error(
      `editorialPass: brief truncated at max_tokens (${MAX_TOKENS}) — meeting too large for one pass`,
    );
  }
  const parsed = JSON.parse(textBlock.text) as {
    headline: string;
    subjects: Array<{
      subjectId: string;
      scores: Record<string, unknown>;
      note: string;
      locationHints: string[];
    }>;
  };

  const bySubject = new Map(parsed.subjects.map((p) => [p.subjectId, p]));
  const unscored = subjects.filter((s) => !bySubject.has(s.id)).length;
  if (unscored > 0) {
    console.warn(
      `[notis:editorial] model response omitted ${unscored}/${subjects.length} subjects for ${cityId}/${meetingId}`,
    );
  }
  const briefSubjects: EditorialSubject[] = subjects.map((s) => {
    const p = bySubject.get(s.id);
    return {
      subjectId: s.id,
      name: s.name,
      topicLabels: s.topicLabels,
      discussionSeconds: s.discussionSeconds,
      scores: {
        hyperlocal: clamp(p?.scores.hyperlocal),
        citywide: clamp(p?.scores.citywide),
        contention: clamp(p?.scores.contention),
        novelty: clamp(p?.scores.novelty),
        money: clamp(p?.scores.money),
      },
      // An omitted subject must read as unscored, not deliberately unremarkable.
      note: p?.note ?? "(δεν βαθμολογήθηκε — έλειπε από την απάντηση του editorial pass)",
      locationHints: p?.locationHints ?? [],
      ...(s.location ? { location: s.location } : {}),
      ...(s.url ? { url: s.url } : {}),
    };
  });

  const brief: EditorialBrief = {
    cityId,
    meetingId,
    generatedAt: deps.now().toISOString(),
    headline: parsed.headline,
    ...(meeting.url ? { meetingUrl: meeting.url } : {}),
    subjects: briefSubjects,
  };

  return { brief, usage, costUsd: usageToCost(usage, deps.config.model) };
}
