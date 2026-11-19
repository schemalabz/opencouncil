import { fireEvent, render, screen } from '@testing-library/react';
import SearchPage from '../SearchPage';
import { search as searchFn } from '@/lib/search';

const push = jest.fn();
const replace = jest.fn();
let mockSearchParams = new URLSearchParams();

// Stable across renders, as in Next: the page keys its search on these.
const mockRouter = { push, replace };
const mockToast = { toast: jest.fn() };

jest.mock('next/navigation', () => ({
    useRouter: () => mockRouter,
    useSearchParams: () => mockSearchParams,
}));

jest.mock('next-intl', () => ({
    useTranslations: () => (key: string, params?: Record<string, unknown>) =>
        params ? `${key}:${JSON.stringify(params)}` : key,
}));

jest.mock('@/i18n/routing', () => ({ Link: () => null }));
jest.mock('@/components/ui/search-input-pill', () => ({
    SearchInputPill: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
        <input aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
    ),
}));
jest.mock('@/lib/landing/landingCore', () => ({ SEARCH_FIELD_STYLE: {} }));
jest.mock('@/components/landing/v2/controls', () => ({ FilterIconButton: () => null }));
jest.mock('../SearchFilters', () => ({ __esModule: true, default: () => null }));
jest.mock('../SearchFilterSections', () => ({ __esModule: true, default: () => null }));
jest.mock('../hooks/useSearchFilterData', () => ({ useSearchFilterData: () => null }));
jest.mock('@/hooks/useBodyScrollLock', () => ({ useBodyScrollLock: () => {} }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => mockToast }));
jest.mock('@/lib/db/cities', () => ({ getCity: jest.fn() }));
jest.mock('@/lib/db/people', () => ({ getPerson: jest.fn() }));
jest.mock('@/lib/db/parties', () => ({ getParty: jest.fn() }));
jest.mock('@/components/subject/SubjectListContainer', () => ({ SubjectListContainer: () => <div data-testid="results" /> }));
jest.mock('posthog-js', () => ({ __esModule: true, default: { capture: jest.fn(), captureException: jest.fn() } }));
jest.mock('@/lib/search', () => ({ search: jest.fn() }));

const searchMock = searchFn as jest.MockedFunction<typeof searchFn>;
const scrollIntoView = jest.fn();

/** A search of `total` results, opened at the given URL. Resolves once the results are on screen. */
async function open(query: string, total: number) {
    mockSearchParams = new URLSearchParams(query);
    searchMock.mockResolvedValue({ results: [{ id: 's1' }], total, derivedFilters: {} } as unknown as Awaited<ReturnType<typeof searchFn>>);
    render(<SearchPage />);
    await screen.findByTestId('results');
}

const lastParams = () => new URLSearchParams(String(replace.mock.calls.at(-1)?.[0]).slice(1));

beforeEach(() => {
    replace.mockClear();
    searchMock.mockReset();
});

// The mark of a literal query belongs to the query it came with.
describe('SearchPage, the mark of a literal query', () => {
    it('keeps the mark for Enter on the same text, and drops it when the reader types another query', async () => {
        await open('query=Ανάπλαση πλατείας Συντάγματος&literal=1', 5);
        const box = screen.getByLabelText('search');

        fireEvent.submit(box.closest('form') as HTMLFormElement);
        expect(lastParams().get('literal')).toBe('1');

        fireEvent.change(box, { target: { value: 'σχολεία Άργους' } });
        fireEvent.submit(box.closest('form') as HTMLFormElement);
        expect(lastParams().get('query')).toBe('σχολεία Άργους');
        expect(lastParams().has('literal')).toBe(false);
    });
});
