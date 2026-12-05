import { render, screen } from '@testing-library/react';
import GeoSetItem, { CheckboxState } from '../GeoSetItem';

const renderWith = (checkboxState: CheckboxState) =>
    render(
        <GeoSetItem
            id='parks'
            name='Πάρκα'
            color='#16a34a'
            checkboxState={checkboxState}
            isExpanded={false}
            geometries={[]}
            enabledGeometries={new Set()}
            onToggleGeoSet={jest.fn()}
            onToggleExpansion={jest.fn()}
            onToggleGeometry={jest.fn()}
            onOpenGeoSetDetail={jest.fn()}
            onOpenGeometryDetail={jest.fn()}
        />,
    );

describe('GeoSetItem layer checkbox', () => {
    it.each([
        ['indeterminate', 'mixed'],
        ['checked', 'true'],
        ['unchecked', 'false'],
    ] as const)('%s is announced as %s', (checkboxState, ariaChecked) => {
        renderWith(checkboxState);
        expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', ariaChecked);
    });
});
