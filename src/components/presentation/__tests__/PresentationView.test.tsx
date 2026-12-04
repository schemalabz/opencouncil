import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CityWithGeometry } from "@/lib/db/cities";
import type { CouncilMeetingWithAdminBody } from "@/lib/db/meetings";
import type { SubjectWithRelations } from "@/lib/db/subject";
import PresentationView from "../PresentationView";

// Keys come back with their values, so a label names its subject or preset.
jest.mock("next-intl", () => ({
    useTranslations: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key,
    useLocale: () => "el",
}));
jest.mock("@/i18n/routing", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("next/image", () => ({ __esModule: true, default: () => null }));
// The slide transition only fades; render the slides straight away.
jest.mock("framer-motion", () => ({
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    motion: { div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div> },
}));

const city = { id: "vrilissia", name: "Βριλήσσια", name_en: "Vrilissia", timezone: "Europe/Athens", logoImage: null } as unknown as CityWithGeometry;
const meeting = {
    id: "sep30_3_2026", cityId: "vrilissia", name: "Δημοτικό Συμβούλιο", name_en: null, kind: null, urgent: false,
    sessionNumber: null, dateTime: new Date("2026-09-30T16:00:00Z"), administrativeBody: null,
} as unknown as CouncilMeetingWithAdminBody;
const subject = (n: number) => ({
    id: `s${n}`, name: `Θέμα ${n}`, name_en: null, agendaItemIndex: n, introducedBy: null,
}) as unknown as SubjectWithRelations;

const clock = () => document.querySelector("button.font-mono")?.textContent;
const position = () => screen.queryByText(/^position /)?.textContent;
const press = (code: string) => fireEvent.keyDown(window, { code, key: code === "Space" ? " " : code });
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

describe("PresentationView speaker timer", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        render(<PresentationView meeting={meeting} city={city} agendaSubjects={[subject(1), subject(2)]} backHref="/vrilissia/sep30_3_2026" />);
    });
    afterEach(() => jest.useRealTimers());

    it("resets a running timer on the next subject and keeps the preset", () => {
        press("ArrowRight");
        press("Digit5");
        wait(10_000);
        expect(clock()).toBe("04:50");

        press("ArrowRight");
        expect(position()).toBe('position {"index":2,"total":2}');
        expect(clock()).toBe("05:00");
    });

    it("keeps the running clock in the clock-only view, where the slide keys do nothing", () => {
        press("ArrowRight");
        press("Space");
        wait(5_000);
        expect(clock()).toBe("02:55");

        fireEvent.click(screen.getByRole("button", { name: /clockOnly/ }));
        expect(position()).toBeUndefined();
        press("ArrowRight");
        press("PageDown");
        wait(5_000);
        expect(clock()).toBe("02:50");

        press("KeyC");
        expect(position()).toBe('position {"index":1,"total":2}');
        expect(clock()).toBe("02:50");
    });

    it("moves the slide on a modified arrow and leaves a modified timer key to the browser", () => {
        fireEvent.keyDown(window, { code: "ArrowRight", key: "ArrowRight", altKey: true });
        expect(position()).toBe('position {"index":1,"total":2}');

        fireEvent.keyDown(window, { code: "Digit5", key: "5", ctrlKey: true });
        expect(clock()).toBe("03:00");
        fireEvent.keyDown(window, { code: "KeyC", key: "c", ctrlKey: true });
        expect(position()).toBe('position {"index":1,"total":2}');
    });

    it("leaves the timer keys off on the intro slide, which shows no timer", () => {
        press("Space");
        press("Digit2");
        press("ArrowRight");
        expect(clock()).toBe("03:00");
    });
});
