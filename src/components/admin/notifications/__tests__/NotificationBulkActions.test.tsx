import { render, screen } from '@testing-library/react';
import { NotificationBulkActions } from '../NotificationBulkActions';

const renderWith = (isAllSelected: boolean, isPartiallySelected: boolean) =>
    render(
        <NotificationBulkActions
            selectedMeetingKeys={new Set(isAllSelected || isPartiallySelected ? ['c-m1'] : [])}
            meetings={[]}
            onSelectAll={jest.fn()}
            isAllSelected={isAllSelected}
            isPartiallySelected={isPartiallySelected}
            onActionComplete={jest.fn()}
        />,
    );

describe('NotificationBulkActions select-all', () => {
    it.each([
        [false, true, 'mixed'],
        [true, false, 'true'],
        [false, false, 'false'],
    ])('all=%s, some=%s is announced as %s', (all, some, ariaChecked) => {
        renderWith(all, some);
        expect(screen.getByRole('checkbox', { name: 'Select all meetings' })).toHaveAttribute('aria-checked', ariaChecked);
    });
});
