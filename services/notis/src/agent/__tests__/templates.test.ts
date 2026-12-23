import fs from "node:fs";
import path from "node:path";
import { WakeEvent } from "../types";

const BRIEF = {
  cityId: "athens",
  meetingId: "m",
  generatedAt: "2026-07-29T18:00:00.000Z",
  headline: "h",
  subjects: [],
};
import {
  TEMPLATES,
  TEMPLATE_SUCCESSOR,
  type TemplateName,
  currentTemplate,
  introTemplateFor,
  isWindowOpen,
  linkPathForEvent,
  linkPathForTemplate,
  linkPathFromText,
  renderTemplate,
  templateForEvent,
} from "../templates";

// templateForEvent reads only type (and origin for scheduled); the stub
// skips the meeting payloads.
function ev(type: string): WakeEvent {
  return { type, at: "2026-03-10T10:00:00Z" } as unknown as WakeEvent;
}

describe("templates", () => {
  it("renders variable templates with the fixed shell around the agent text", () => {
    const r = renderTemplate("demos_update_news", "Πέρασε η ανάπλαση.");
    expect(r.body).toBe("Νέα από τον δήμο σου:\n\nΠέρασε η ανάπλαση.\n\nΠερισσότερα στο link.");
    expect(r.footer).toBe("Μήνυμα με τεχνητή νοημοσύνη. ΣΤΟΠ για διακοπή.");
    expect(r.buttons.map((b) => b.label)).toEqual(["Δες περισσότερα", "Πες μου περισσότερα"]);
  });

  it("fixed templates ignore agent text and keep their approved body verbatim", () => {
    const r = renderTemplate("demos_transition", "should be ignored");
    expect(r.body).toContain("Οι ειδοποιήσεις του OpenCouncil αλλάζουν!");
    expect(r.body).not.toContain("ignored");
    expect(r.footer).toBe("Μήνυμα με τεχνητή νοημοσύνη. ΣΤΟΠ για μόνο email.");
  });

  it("opens a thread with the shell that matches how the reader arrived", () => {
    // A transition reader is told the sender changed; a site signup gets the
    // confirmation of what they just asked for.
    expect(introTemplateFor("transition")).toBe("demos_transition");
    expect(introTemplateFor("signup")).toBe("notis_intro");
    const r = renderTemplate("notis_intro", "ignored");
    expect(r.body).toContain("Η εγγραφή σου στις ειδοποιήσεις του OpenCouncil ολοκληρώθηκε.");
    expect(r.buttons.map((b) => b.label)).toEqual(["Περισσότερα", "Τι θα λαμβάνω;"]);
  });

  describe("the shells that name no kind of authority (#994)", () => {
    const successors = Object.entries(TEMPLATE_SUCCESSOR) as [TemplateName, TemplateName][];

    it("a shell gives its place to its successor only when the successor can be sent", () => {
      const none = () => false;
      const all = () => true;
      expect(currentTemplate("notis_intro", none)).toBe("notis_intro");
      expect(currentTemplate("notis_intro", all)).toBe("notis_intro_v2");
      expect(currentTemplate("demos_update_news", none)).toBe("demos_update_news");
      expect(currentTemplate("demos_update_news", all)).toBe("notis_update_news");
      // One id can arrive before the other.
      const onlyNews = (name: TemplateName) => name === "notis_update_news";
      expect(currentTemplate("notis_intro", onlyNews)).toBe("notis_intro");
      expect(currentTemplate("demos_update_news", onlyNews)).toBe("notis_update_news");
      // A shell with no successor stays.
      expect(currentTemplate("demos_update_agenda", all)).toBe("demos_update_agenda");
      expect(currentTemplate("demos_followup", all)).toBe("demos_followup");
    });

    it("a successor says nothing that is true for a municipality only", () => {
      for (const [, successor] of successors) {
        const { body } = renderTemplate(successor, "κείμενο");
        expect(body).not.toMatch(/δήμο|δημοτ|περιφέρει/i);
        // The site says «ενημερώσεις», and so does a shell written after it.
        expect(body).not.toContain("ειδοποιήσεις");
      }
    });

    it("a successor has the wire shape of the shell it replaces", () => {
      // The message row is written for the old shell or the new one from the
      // same data, so both must take the same variables. The category decides
      // the +1 hold and the proactive limit.
      for (const [old, successor] of successors) {
        expect(TEMPLATES[successor].hasVariable).toBe(TEMPLATES[old].hasVariable);
        expect(TEMPLATES[successor].hasLinkPath).toBe(TEMPLATES[old].hasLinkPath);
        expect(TEMPLATES[successor].category).toBe(TEMPLATES[old].category);
        expect(TEMPLATES[successor].footer).toBe(TEMPLATES[old].footer);
        expect(TEMPLATES[successor].buttons).toEqual(TEMPLATES[old].buttons);
        // No chain: a successor has no successor of its own.
        expect(TEMPLATE_SUCCESSOR[successor]).toBeUndefined();
      }
    });

    it("renders the news shell around the agent text", () => {
      expect(renderTemplate("notis_update_news", "Πέρασε η ανάπλαση.").body).toBe(
        "Νέα από την περιοχή σου:\n\nΠέρασε η ανάπλαση.\n\nΠερισσότερα στο link.",
      );
    });
  });

  it("mirrors the categories WhatsApp Manager shows, appeals included", () => {
    // Read from WhatsApp Manager 2026-09-06: the transition and news appeals
    // won; the intro shell stays marketing (notis_intro's appeal is
    // pending). The poller keys the +1 hold off
    // this, so a stale entry either blocks a reachable number or sends a
    // shell Meta refuses.
    expect(TEMPLATES.demos_transition.category).toBe("utility");
    expect(TEMPLATES.demos_update_agenda.category).toBe("utility");
    expect(TEMPLATES.demos_update_news.category).toBe("utility");
    expect(TEMPLATES.demos_followup.category).toBe("utility");
    expect(TEMPLATES.notis_intro.category).toBe("marketing");
  });

  it("maps wake events to the right shell", () => {
    expect(templateForEvent(ev("agenda_processed"))).toBe("demos_update_agenda");
    expect(templateForEvent(ev("meeting_summarized"))).toBe("demos_update_news");
    expect(templateForEvent(ev("heartbeat"))).toBe("demos_update_news");
  });

  it("a scheduled wake's shell follows the schedule's origin — absent means reply", () => {
    expect(templateForEvent({ type: "scheduled", at: "2026-03-10T10:00:00Z", reason: "r" }))
      .toBe("demos_followup");
    expect(
      templateForEvent({
        type: "scheduled", at: "2026-03-10T10:00:00Z", reason: "r", origin: "reply",
      }),
    ).toBe("demos_followup");
    expect(
      templateForEvent({
        type: "scheduled", at: "2026-03-10T10:00:00Z", reason: "r", origin: "proactive",
      }),
    ).toBe("demos_update_news");
  });

  it("24h window: open only within a day of the last user message", () => {
    const now = new Date("2026-07-15T12:00:00.000Z");
    expect(isWindowOpen(undefined, now)).toBe(false);
    expect(isWindowOpen("2026-07-15T00:00:00.000Z", now)).toBe(true);
    expect(isWindowOpen("2026-07-14T11:59:00.000Z", now)).toBe(false);
    expect(isWindowOpen("2026-07-14T12:01:00.000Z", now)).toBe(true);
  });

  it("every template carries a ΣΤΟΠ footer and a quick reply", () => {
    for (const def of Object.values(TEMPLATES)) {
      expect(def.footer).toContain("ΣΤΟΠ");
      expect(def.buttons.some((b) => b.kind === "quick_reply")).toBe(true);
    }
  });

  it("every footer discloses the AI and fits WhatsApp's 60-character cap", () => {
    // Both are contractual: the AI Act wants the disclosure on anything an
    // agent wrote, and Meta rejects a template whose footer runs long.
    for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
      const { footer } = renderTemplate(name, "κείμενο");
      expect(footer).toContain("τεχνητή νοημοσύνη");
      expect(footer).toContain("ΣΤΟΠ");
      expect(footer.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("link_path", () => {
  it("every shell with a URL button that Bird made dynamic declares hasLinkPath", () => {
    // Verified against the Bird console 2026-08-24: the three shells carrying
    // {{demos_text}} also carry {{link_path}}; intro, transition and checkin
    // declare no variables at all. A shell that needs one and does not send it
    // is a terminal 422 — the reader never gets the message.
    expect(TEMPLATES.demos_update_agenda.hasLinkPath).toBe(true);
    expect(TEMPLATES.demos_update_news.hasLinkPath).toBe(true);
    expect(TEMPLATES.demos_followup.hasLinkPath).toBe(true);
    expect(TEMPLATES.demos_transition.hasLinkPath).toBe(false);
    expect(TEMPLATES.notis_intro.hasLinkPath).toBe(false);
    expect(TEMPLATES.demos_checkin.hasLinkPath).toBe(false);
  });

  it("a shell that carries the text variable also carries the link", () => {
    // Bird's own shapes: the shells that talk about a specific meeting are
    // exactly the ones with a dynamic button. If this ever diverges, the
    // divergence is in Bird and this file must be re-checked against it.
    for (const def of Object.values(TEMPLATES)) {
      expect(def.hasLinkPath).toBe(def.hasVariable);
    }
  });

  it("takes the path from the link the agent wrote", () => {
    expect(linkPathFromText("Δες το θέμα: https://opencouncil.gr/athens/jul29_2_2026")).toBe(
      "athens/jul29_2_2026",
    );
    expect(
      linkPathFromText("…στο https://opencouncil.gr/athens/jul29_2_2026/subjects/abc123 ."),
    ).toBe("athens/jul29_2_2026/subjects/abc123");
  });

  it("drops trailing prose punctuation, and Greek quotes", () => {
    expect(linkPathFromText("εδώ: https://opencouncil.gr/athens/aug18_2026.")).toBe(
      "athens/aug18_2026",
    );
    expect(linkPathFromText("«https://opencouncil.gr/athens/aug18_2026»")).toBe("athens/aug18_2026");
    expect(linkPathFromText("(https://www.opencouncil.gr/athens/aug18_2026)")).toBe(
      "athens/aug18_2026",
    );
  });

  it("returns nothing when the body carries no link", () => {
    expect(linkPathFromText("Καμία σύνδεση εδώ.")).toBeUndefined();
    expect(linkPathFromText("https://example.com/athens/x")).toBeUndefined();
    // The bare domain has no path to send.
    expect(linkPathFromText("https://opencouncil.gr/")).toBeUndefined();
  });
});

describe("linkPathForTemplate", () => {
  const meeting = "athens/jul29_2_2026";

  it("deepens the meeting page to the body's one link under it", () => {
    expect(
      linkPathForTemplate(meeting, "Το «Παλάς»: … https://opencouncil.gr/athens/jul29_2_2026/subjects/abc123"),
    ).toBe("athens/jul29_2_2026/subjects/abc123");
  });

  it("keeps the meeting page when the body links two subjects, or somewhere else", () => {
    expect(
      linkPathForTemplate(
        meeting,
        "https://opencouncil.gr/athens/jul29_2_2026/subjects/a και https://opencouncil.gr/athens/jul29_2_2026/subjects/b",
      ),
    ).toBe(meeting);
    expect(linkPathForTemplate(meeting, "Δες https://opencouncil.gr/athens/aug18_2026")).toBe(meeting);
    expect(linkPathForTemplate(meeting, "Χωρίς σύνδεσμο.")).toBe(meeting);
  });

  it("takes the body's first link when the event names no meeting", () => {
    expect(linkPathForTemplate(undefined, "Δες https://opencouncil.gr/athens/aug18_2026.")).toBe("athens/aug18_2026");
    expect(linkPathForTemplate(undefined, "Χωρίς σύνδεσμο.")).toBeUndefined();
  });
});

describe("linkPathForEvent", () => {
  it("names the meeting for the two shells built around one", () => {
    expect(
      linkPathForEvent({
        type: "meeting_summarized",
        at: "2026-07-29T18:00:00.000Z",
        cityId: "athens",
        meetingId: "jul29_2_2026",
        meetingName: "x",
        meetingDate: "2026-07-29T12:00:00.000Z",
        brief: BRIEF,
      }),
    ).toBe("athens/jul29_2_2026");
    expect(
      linkPathForEvent({
        type: "agenda_processed",
        at: "2026-07-14T18:00:00.000Z",
        cityId: "chania",
        meetingId: "jul15_2026",
        meetingName: "x",
        meetingDate: "2026-07-15T12:00:00.000Z",
        brief: BRIEF,
      }),
    ).toBe("chania/jul15_2026");
  });

  it("has nothing to name for a scheduled follow-up", () => {
    // Which is why the body link stays as the second source: this is the one
    // template send with no meeting on its event.
    expect(
      linkPathForEvent({ type: "scheduled", at: "2026-07-29T18:00:00.000Z", reason: "r" }),
    ).toBeUndefined();
    expect(linkPathForEvent({ type: "heartbeat", at: "2026-07-29T18:00:00.000Z" })).toBeUndefined();
  });
});

describe("link path hardening", () => {
  it("drops a query string or fragment", () => {
    // Bird substitutes this into an approved base URL that expects a path.
    expect(linkPathFromText("https://opencouncil.gr/athens/aug18_2026?utm=wa")).toBe(
      "athens/aug18_2026",
    );
    expect(linkPathFromText("https://opencouncil.gr/athens/aug18_2026#top")).toBe(
      "athens/aug18_2026",
    );
  });

  it("encodes identifiers that would break the URL", () => {
    expect(
      linkPathForEvent({
        type: "meeting_summarized",
        at: "2026-07-29T18:00:00.000Z",
        cityId: "a city",
        meetingId: "jul/29",
        meetingName: "x",
        meetingDate: "2026-07-29T12:00:00.000Z",
        brief: BRIEF,
      }),
    ).toBe("a%20city/jul%2F29");
  });
});

describe("quick-reply buttons and the system prompt", () => {
  it("names every quick-reply label the shells can send, so each tap has guidance", () => {
    // The prompt described a button «Τι είναι αυτό;» that no shell carried,
    // while the real «Τι θα λαμβάνω;» tap — the most common first message —
    // had none.
    const prompt = fs.readFileSync(path.join(__dirname, "../../../prompts/system.md"), "utf8");
    for (const def of Object.values(TEMPLATES)) {
      for (const button of def.buttons ?? []) {
        if (button.kind !== "quick_reply") continue;
        expect(prompt).toContain(`«${button.label}»`);
      }
    }
  });
});
