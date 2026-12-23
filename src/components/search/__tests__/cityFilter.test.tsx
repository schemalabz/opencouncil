import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { Command, CommandList } from '@/components/ui/command';
import { getAdministrativeBodiesWithPublicMeetings } from '@/lib/actions/administrativeBodies';
import { getCitiesForRequestRealm } from '@/lib/db/cities';
import { CityOptions } from '../filterOptionList';
import { useSearchFilterData } from '../hooks/useSearchFilterData';
import type { SearchFilterParams } from '../searchFilterTypes';

jest.mock('next-intl', () => ({
    useTranslations: () => (key: string) => key,
    useLocale: () => 'el',
}));
jest.mock('@/lib/db/cities', () => ({ getCitiesForRequestRealm: jest.fn() }));
jest.mock('@/lib/db/parties', () => ({ getPartiesForCity: jest.fn(async () => []) }));
jest.mock('@/lib/actions/administrativeBodies', () => ({ getAdministrativeBodiesWithPublicMeetings: jest.fn(async () => []) }));
jest.mock('@/lib/db/people', () => ({ getPerson: jest.fn(async () => null), listPeopleOfCity: jest.fn(async () => []) }));
jest.mock('@/hooks/useTopics', () => ({ useTopics: () => ({ topics: [], isLoading: false, error: null }) }));

const getCitiesMock = getCitiesForRequestRealm as jest.MockedFunction<typeof getCitiesForRequestRealm>;
const getBodiesMock = getAdministrativeBodiesWithPublicMeetings as jest.MockedFunction<typeof getAdministrativeBodiesWithPublicMeetings>;

const city = (id: string, name: string, authorityType: 'municipality' | 'region') =>
    ({ id, name, name_en: name, authorityType });
const ATHENS = city('athens', 'Αθήνα', 'municipality');
const CHANIA = city('chania', 'Χανιά', 'municipality');
const ATTICA = city('attica', 'Αττική', 'region');

async function filterData(cities: ReturnType<typeof city>[], filters: SearchFilterParams = {}) {
    getCitiesMock.mockResolvedValue(cities as never);
    const setFilters = jest.fn();
    const hook = renderHook(() => useSearchFilterData(filters, setFilters));
    await waitFor(() => expect(hook.result.current.cities).toHaveLength(cities.length));
    return { data: hook.result.current, setFilters };
}

beforeAll(() => {
    // cmdk scrolls the selected row into view, which jsdom does not have.
    Element.prototype.scrollIntoView = jest.fn();
    global.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
});

describe('the city filter of a realm with municipalities only', () => {
    // No public region: the list and its label stay as they were.
    it('is one plain list under the city label', async () => {
        const { data } = await filterData([ATHENS, CHANIA]);

        expect(data.cityFieldLabel).toBe('city');
        expect(data.cityFieldPlaceholder).toBe('cityPlaceholder');
        expect(data.cityGroups).toEqual([{
            authorityType: 'municipality',
            heading: undefined,
            allLabel: undefined,
            cities: [{ id: 'athens', label: 'Αθήνα' }, { id: 'chania', label: 'Χανιά' }],
        }]);
    });
});

describe('the city filter of a realm with a region', () => {
    it('groups the cities by kind, the municipalities first', async () => {
        const { data } = await filterData([ATTICA, ATHENS, CHANIA]);

        expect(data.cityFieldLabel).toBe('authority');
        expect(data.cityFieldPlaceholder).toBe('authorityPlaceholder');
        expect(data.cityGroups).toEqual([
            {
                authorityType: 'municipality',
                heading: 'cityGroup.municipality',
                allLabel: 'allOfKind.municipality',
                cities: [{ id: 'athens', label: 'Αθήνα' }, { id: 'chania', label: 'Χανιά' }],
            },
            {
                authorityType: 'region',
                heading: 'cityGroup.region',
                allLabel: 'allOfKind.region',
                cities: [{ id: 'attica', label: 'Αττική' }],
            },
        ]);
    });

    it('labels the field with the kind that the URL names', async () => {
        const { data } = await filterData([ATTICA, ATHENS], { authorityType: 'region' });

        expect(data.selectedAuthorityType).toBe('region');
        expect(data.cityLabel).toBe('allOfKind.region');
    });

    it('labels the field with the city when the URL names a city too', async () => {
        const { data } = await filterData([ATTICA, ATHENS], { authorityType: 'region', cityId: 'athens' });

        expect(data.selectedAuthorityType).toBeUndefined();
        expect(data.cityLabel).toBe('Αθήνα');
    });

    it('reads a kind that is not one as no filter', async () => {
        const { data } = await filterData([ATTICA, ATHENS], { authorityType: 'prefecture' });

        expect(data.selectedAuthorityType).toBeUndefined();
        expect(data.cityLabel).toBeNull();
    });

    // A city and a kind are two answers to one question.
    it('replaces the city with the kind, and the kind with the city', async () => {
        const { data, setFilters } = await filterData([ATTICA, ATHENS]);

        act(() => data.onAuthorityTypeChange('region'));
        expect(setFilters).toHaveBeenLastCalledWith(expect.objectContaining({ authorityType: 'region', cityId: undefined, personId: undefined }));

        act(() => data.onCityChange('athens'));
        expect(setFilters).toHaveBeenLastCalledWith(expect.objectContaining({ authorityType: undefined, cityId: 'athens' }));

        act(() => data.clearAll());
        expect(setFilters).toHaveBeenLastCalledWith(expect.objectContaining({ authorityType: undefined, cityId: undefined }));
    });

    // The clear control removes what the field shows: the city when there is one, else the kind.
    it('clears the city and what belongs to it, and keeps a kind that the URL holds', async () => {
        const { data, setFilters } = await filterData([ATTICA, ATHENS], { authorityType: 'region', cityId: 'athens' });

        act(() => data.onCityClear());

        // By its keys: a patch deletes each key that it names, and a matcher
        // that compares values reads an absent key as an undefined one.
        expect(Object.keys(setFilters.mock.lastCall[0]).sort()).toEqual(['adminBodyId', 'adminBodyType', 'cityId', 'partyId', 'personId', 'tier']);
    });

    it('clears the kind when the field shows the kind', async () => {
        const { data, setFilters } = await filterData([ATTICA, ATHENS], { authorityType: 'region' });

        act(() => data.onCityClear());

        expect(Object.keys(setFilters.mock.lastCall[0])).toEqual(['authorityType']);
    });

    // The mock translator returns the key, so the key shows which label a kind reads.
    it.each([
        ['attica', 'regionBodyType_council'],
        ['athens', 'adminBodyType_council'],
    ])('words the body types of %s as %s', async (cityId, label) => {
        getCitiesMock.mockResolvedValue([ATTICA, ATHENS] as never);
        getBodiesMock.mockResolvedValueOnce([{ id: 'b1', name: 'Συμβούλιο', name_en: 'Council', type: 'council', tier: 'primary' }] as never);

        const hook = renderHook(() => useSearchFilterData({ cityId, adminBodyType: 'council' }, jest.fn()));
        await waitFor(() => expect(hook.result.current.bodyGroups).toHaveLength(1));
        await waitFor(() => expect(hook.result.current.selectedCity?.id).toBe(cityId));

        expect(hook.result.current.bodyGroups[0].typeLabel).toBe(label);
        expect(hook.result.current.adminBodyLabel).toBe(label);
    });

    it('offers every authority of a kind as a row of its group', async () => {
        const { data } = await filterData([ATTICA, ATHENS]);
        const onCityChange = jest.fn();
        const onAuthorityTypeChange = jest.fn();
        const onSelected = jest.fn();

        render(
            <Command>
                <CommandList>
                    <CityOptions
                        cityGroups={data.cityGroups}
                        selectedCityId={undefined}
                        selectedAuthorityType={undefined}
                        onCityChange={onCityChange}
                        onAuthorityTypeChange={onAuthorityTypeChange}
                        onSelected={onSelected}
                    />
                </CommandList>
            </Command>
        );

        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
            'allOfKind.municipality', 'Αθήνα', 'allOfKind.region', 'Αττική',
        ]);

        fireEvent.click(screen.getByText('allOfKind.region'));
        expect(onAuthorityTypeChange).toHaveBeenCalledWith('region');

        fireEvent.click(screen.getByText('Αττική'));
        expect(onCityChange).toHaveBeenCalledWith('attica');
        expect(onSelected).toHaveBeenCalledTimes(2);
    });
});
