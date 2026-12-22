import React from 'react';
import { render, act } from '@testing-library/react';
import { unsavedEdits, useUnsavedEditsGuard } from '../unsavedEdits';

function Guard() {
    useUnsavedEditsGuard();
    return null;
}

function fireBeforeUnload(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
}

afterEach(() => {
    unsavedEdits.clear('u-1');
    unsavedEdits.clear('u-2');
});

it('asks the browser to warn while an edit is unsaved, and stops when every edit is saved', () => {
    render(<Guard />);
    expect(fireBeforeUnload()).toBe(false);

    act(() => unsavedEdits.mark('u-1'));
    act(() => unsavedEdits.mark('u-2'));
    expect(fireBeforeUnload()).toBe(true);

    act(() => unsavedEdits.clear('u-1'));
    expect(fireBeforeUnload()).toBe(true);

    act(() => unsavedEdits.clear('u-2'));
    expect(fireBeforeUnload()).toBe(false);
});

it('removes its listener when it unmounts', () => {
    const { unmount } = render(<Guard />);
    act(() => unsavedEdits.mark('u-1'));
    unmount();
    expect(fireBeforeUnload()).toBe(false);
});
