import { render, screen, waitFor } from '@testing-library/react';
import { EditingModeBar } from '../EditingModeBar';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('../options/OptionsContext', () => ({ useTranscriptOptions: () => ({ options: { editable: true, skipInterval: 5 }, updateOptions: jest.fn() }) }));
jest.mock('../VideoProvider', () => ({ useVideo: () => ({ seekTo: jest.fn(), currentTime: 0 }) }));
jest.mock('../CouncilMeetingDataContext', () => ({ useCouncilMeetingData: () => ({
    transcript: [],
    getSpeakerTag: () => undefined,
    meeting: { id: 'meeting', cityId: 'city' },
}) }));
jest.mock('../HighlightContext', () => ({ useHighlight: () => ({ editingHighlight: null }) }));
jest.mock('../EditingGuideDialog', () => ({ EditingGuideDialog: () => null }));
jest.mock('../GuideButton', () => ({ GuideButton: () => null }));
jest.mock('../transcript/SpeakersOverviewSheet', () => ({ SpeakersOverviewSheet: () => null }));
jest.mock('@/components/reviews/CompleteReviewDialog', () => ({ CompleteReviewDialog: () => null }));

const fetchMock = jest.fn();

function statusWith(tasks: { humanReview: boolean; reviewedByPerson: boolean }) {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ tasks }) });
}

describe('the complete-review button of the editing bar', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        global.fetch = fetchMock;
    });

    it('stays after a minutes correction stood in for the review', async () => {
        statusWith({ humanReview: true, reviewedByPerson: false });
        render(<EditingModeBar />);

        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/cities/city/meetings/meeting/status'));
        expect(await screen.findByTitle('actions.completeReview')).toBeInTheDocument();
    });

    it('goes when a person completed the review', async () => {
        statusWith({ humanReview: true, reviewedByPerson: true });
        render(<EditingModeBar />);

        await waitFor(() => expect(screen.queryByTitle('actions.completeReview')).not.toBeInTheDocument());
    });
});
