import { render, screen } from '@testing-library/react';
import { BulkExportActions } from '../BulkExportActions';

const renderWith = (isAllSelected: boolean, isPartiallySelected: boolean) =>
    render(
        <BulkExportActions
            selectedMeetingIds={new Set(isAllSelected || isPartiallySelected ? ['m1'] : [])}
            meetings={[]}
            selectedCityId='c'
            onSelectAll={jest.fn()}
            isAllSelected={isAllSelected}
            isPartiallySelected={isPartiallySelected}
        />,
    );

describe('BulkExportActions select-all', () => {
    it.each([
        [false, true, 'mixed'],
        [true, false, 'true'],
        [false, false, 'false'],
    ])('all=%s, some=%s is announced as %s', (all, some, ariaChecked) => {
        renderWith(all, some);
        expect(screen.getByRole('checkbox', { name: 'Select all meetings' })).toHaveAttribute('aria-checked', ariaChecked);
    });
});
