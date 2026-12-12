import { act, renderHook } from '@testing-library/react';
import { toast } from '@/hooks/use-toast';
import { useMapActions } from './useMapActions';

jest.mock('@/components/map/map', () => ({ DEFAULT_MAP_STYLE: 'street', SATELLITE_MAP_STYLE: 'satellite' }));
jest.mock('@/lib/landing/analytics', () => ({ captureLanding: jest.fn(), captureLandingAction: jest.fn() }));
jest.mock('@/hooks/use-toast', () => ({ toast: jest.fn() }));
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

const fetchMock = jest.fn();
const originalFetch = global.fetch;

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock;
});

afterEach(() => {
    global.fetch = originalFetch;
});

function renderMap() {
    return renderHook(() => useMapActions({
        mapInstance: null,
        isMobile: false,
        defaultView: { center: [25.43, 36.41], zoom: 10 },
    }));
}

it.each([
    [429, undefined],
    [200, { status: 'OVER_QUERY_LIMIT' }],
])('shows the retry message for a lookup refusal (HTTP %s, %j)', async (status, body) => {
    fetchMock.mockResolvedValue({ status, ok: status === 200, json: async () => body });
    const { result } = renderMap();
    await act(async () => {
        result.current.locateAddress('Fira');
    });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'locationSearchUnavailable' }));
    expect(result.current.addressPoint).toBeNull();
});

it.each(['ZERO_RESULTS', 'REQUEST_DENIED'])('keeps the ordinary behaviour for %s', async (status) => {
    fetchMock.mockResolvedValue({ status: 200, ok: true, json: async () => ({ status }) });
    const { result } = renderMap();
    await act(async () => {
        result.current.locateAddress('Fira');
    });
    expect(toast).not.toHaveBeenCalled();
    expect(result.current.addressPoint).toBeNull();
});

it('sets the address point on success', async () => {
    const point = { lng: 25.43, lat: 36.41 };
    fetchMock.mockResolvedValue({ status: 200, ok: true, json: async () => point });
    const { result } = renderMap();
    await act(async () => {
        result.current.locateAddress('Fira');
    });
    expect(toast).not.toHaveBeenCalled();
    expect(result.current.addressPoint).toEqual(point);
});
