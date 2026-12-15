import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import AddressSearchBar from "@/components/consultations/views/AddressSearchBar";
import { LocationSelector } from "../LocationSelector";
import type { CityWithGeometry } from "@/lib/db/cities";

// No debounce in tests: the search runs on the next render.
jest.mock("@/hooks/use-debounce", () => ({ useDebounce: <T,>(value: T) => value }));
jest.mock("@/lib/realm", () => ({ getRealmGeocoding: () => ({ country: "GR", language: "el" }) }));
jest.mock("@/lib/google-maps", () => ({ getPlaceSuggestions: jest.fn(), getPlaceDetails: jest.fn() }));
jest.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

import { getPlaceDetails, getPlaceSuggestions } from "@/lib/google-maps";
import { refusedLookup, suggestionsFrom } from "@/lib/google/placesShape";
import { useLocationSearch } from "../useLocationSearch";

const suggestions = getPlaceSuggestions as jest.Mock;
const details = getPlaceDetails as jest.Mock;
const city = { name: "Παπάγος - Χολαργός", realm: "greece", geometry: null } as unknown as CityWithGeometry;
const voutsina = { id: "s1", placeId: "p1", text: "Βουτσινά 41, Χολαργός" };

beforeEach(() => jest.clearAllMocks());

it.each([
    ["onboarding", <LocationSelector key="onboarding" city={city} selectedLocations={[]} onSelect={jest.fn()} onRemove={jest.fn()} />, "textbox", "locationSearchLimitExceeded"],
    ["consultation map", <AddressSearchBar key="consultation" city={city} address={null} onAddress={jest.fn()} />, "combobox", "Δοκιμάστε ξανά σε λίγο."],
] as const)("shows the retry message in the %s address field", async (_screenName, field, role, message) => {
    suggestions.mockResolvedValue(suggestionsFrom(refusedLookup()));
    render(field);
    fireEvent.change(screen.getByRole(role), { target: { value: "Βουτσινά" } });
    expect(await screen.findByText(message, { exact: false })).toBeVisible();
});

describe("useLocationSearch", () => {
    it("searches from the third character and exposes the suggestions", async () => {
        suggestions.mockResolvedValue({ data: [voutsina] });
        const { result } = renderHook(() => useLocationSearch(city));

        act(() => result.current.changeInput("Βο"));
        expect(suggestions).not.toHaveBeenCalled();

        act(() => result.current.changeInput("Βουτσινά"));
        await waitFor(() => expect(result.current.suggestions).toEqual([voutsina]));
        expect(suggestions).toHaveBeenCalledWith("Βουτσινά", city.name, undefined, { country: "GR", language: "el" });
        expect(result.current.busy).toBe(false);
    });

    it("says the search is unavailable when Google denies the request", async () => {
        suggestions.mockResolvedValue({ data: [], error: { type: "API_ERROR", status: "REQUEST_DENIED", message: "expired" } });
        const { result } = renderHook(() => useLocationSearch(city));

        act(() => result.current.changeInput("Βουτσινά"));
        await waitFor(() => expect(result.current.error).toEqual({ kind: "unavailable" }));
    });

    it("says that the limit is reached when a limit refuses the suggestions", async () => {
        suggestions.mockResolvedValue(suggestionsFrom(refusedLookup()));
        const { result } = renderHook(() => useLocationSearch(city));

        act(() => result.current.changeInput("Βουτσινά"));
        await waitFor(() => expect(result.current.error).toEqual({ kind: "limitExceeded" }));
    });

    it("drops a reply that arrives after the reader cleared the box", async () => {
        let reply: (value: { data: typeof voutsina[] }) => void = () => undefined;
        suggestions.mockReturnValue(new Promise(resolve => { reply = resolve; }));
        const { result } = renderHook(() => useLocationSearch(city));

        act(() => result.current.changeInput("Βουτσινά"));
        await waitFor(() => expect(suggestions).toHaveBeenCalledTimes(1));
        act(() => result.current.clear());
        await act(async () => { reply({ data: [voutsina] }); });

        expect(result.current.suggestions).toEqual([]);
        expect(result.current.busy).toBe(false);
    });

    it("resolves a suggestion to a point and clears the search", async () => {
        suggestions.mockResolvedValue({ data: [voutsina] });
        details.mockResolvedValue({ ok: true, place: { text: "Βουτσινά 41, Χολαργός 155 61", coordinates: [23.79, 37.99] } });
        const { result } = renderHook(() => useLocationSearch(city));
        act(() => result.current.changeInput("Βουτσινά"));
        await waitFor(() => expect(result.current.suggestions).toHaveLength(1));

        let location: Awaited<ReturnType<typeof result.current.select>> = null;
        await act(async () => { location = await result.current.select(voutsina); });

        expect(location).toEqual({ text: "Βουτσινά 41, Χολαργός 155 61", coordinates: [23.79, 37.99] });
        expect(result.current.inputValue).toBe("");
        expect(result.current.suggestions).toEqual([]);
    });

    it("returns nothing and explains when the place has no details", async () => {
        details.mockResolvedValue({ ok: false, reason: "unavailable" });
        const { result } = renderHook(() => useLocationSearch(city));

        let location: Awaited<ReturnType<typeof result.current.select>> = { text: "", coordinates: [0, 0] };
        await act(async () => { location = await result.current.select(voutsina); });

        expect(location).toBeNull();
        expect(result.current.error).toEqual({ kind: "detailsUnavailable" });
    });

    // Past a limit, another suggestion fails the same way: the reader must
    // be told to try again later, not to pick another one.
    it("says that the limit is reached when the lookup of a pick is refused", async () => {
        details.mockResolvedValue({ ok: false, reason: "limitExceeded" });
        const { result } = renderHook(() => useLocationSearch(city));

        await act(async () => { await result.current.select(voutsina); });

        expect(result.current.error).toEqual({ kind: "limitExceeded" });
    });
});
