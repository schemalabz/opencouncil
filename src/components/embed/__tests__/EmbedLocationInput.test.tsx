import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getPlaceDetails, getPlaceSuggestions } from '@/lib/actions/places';
import { encodeGeohash } from '@/lib/geo';
import { EmbedLocationInput } from '../EmbedLocationInput';

jest.mock('next-intl', () => ({
    useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
jest.mock('@/lib/actions/places', () => ({
    getPlaceSuggestions: jest.fn(),
    getPlaceDetails: jest.fn(),
}));
jest.mock('@/hooks/use-debounce', () => ({ useDebounce: <T,>(value: T) => value }));

const suggestions = jest.mocked(getPlaceSuggestions);
const details = jest.mocked(getPlaceDetails);
const prediction = { place_id: 'p1', description: 'Fira' };
const limitMessage = 'Common.locationSearchLimitExceeded';

function search() {
    const onChange = jest.fn();
    render(<EmbedLocationInput cityName="Thira" value={null} onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Fira' } });
    return onChange;
}

beforeEach(() => jest.clearAllMocks());

it('shows a suggestion and resolves the chosen address', async () => {
    suggestions.mockResolvedValue({ success: true, data: { status: 'OK', predictions: [prediction] } });
    details.mockResolvedValue({
        success: true,
        data: { status: 'OK', result: { formatted_address: 'Fira', geometry: { location: { lat: 36.41, lng: 25.43 } } } },
    });
    const onChange = search();
    fireEvent.click(await screen.findByRole('button', { name: 'Fira' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({
        address: 'Fira',
        geohash: encodeGeohash([25.43, 36.41], 6),
    }));
});

it('treats zero results as a successful empty search', async () => {
    suggestions.mockResolvedValue({ success: true, data: { status: 'ZERO_RESULTS' } });
    const onChange = search();
    await waitFor(() => expect(suggestions).toHaveBeenCalledWith({ input: 'Fira', cityName: 'Thira' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Fira' })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
});

it('shows the service unavailable message when Google denies the request', async () => {
    suggestions.mockResolvedValue({ success: true, data: { status: 'REQUEST_DENIED' } });
    const onChange = search();
    expect(await screen.findByRole('alert')).toHaveTextContent('Common.locationSearchUnavailable');
    expect(onChange).not.toHaveBeenCalled();
});

it('shows a lookup-limit message when suggestions are refused', async () => {
    suggestions.mockResolvedValue({ success: true, data: { status: 'OVER_QUERY_LIMIT' } });
    search();
    expect(await screen.findByRole('alert')).toHaveTextContent(limitMessage);
});

it('shows a lookup-limit message when resolving a selection is refused', async () => {
    suggestions.mockResolvedValue({ success: true, data: { status: 'OK', predictions: [prediction] } });
    let refuse!: () => void;
    details.mockImplementationOnce(() => new Promise(resolve => {
        refuse = () => resolve({ success: true, data: { status: 'OVER_QUERY_LIMIT' } });
    }));
    const onChange = search();
    fireEvent.click(await screen.findByRole('button', { name: 'Fira' }));
    expect(screen.getByRole('textbox')).toBeDisabled();
    refuse();
    expect(await screen.findByRole('alert')).toHaveTextContent(limitMessage);
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(onChange).not.toHaveBeenCalled();
});
