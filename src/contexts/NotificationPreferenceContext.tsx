"use client";

import React, { createContext, useContext, useMemo, useState } from 'react';
import type { CityNotificationPreference } from '@/lib/db/notifications';

type NotificationPreferenceContextValue = {
    notificationPreference: CityNotificationPreference | null;
    /** Show what a save on this page answered. The layout keeps the preference of its own load. */
    setNotificationPreference: (preference: CityNotificationPreference | null) => void;
};

const NotificationPreferenceContext = createContext<NotificationPreferenceContextValue | undefined>(undefined);

export function NotificationPreferenceProvider({
    children,
    notificationPreference: loaded,
}: {
    children: React.ReactNode;
    notificationPreference: CityNotificationPreference | null;
}) {
    const [notificationPreference, setNotificationPreference] = useState(loaded);
    // A new load of the layout replaces what a save answered before it.
    const [lastLoaded, setLastLoaded] = useState(loaded);
    if (lastLoaded !== loaded) {
        setLastLoaded(loaded);
        setNotificationPreference(loaded);
    }

    const value = useMemo(
        () => ({ notificationPreference, setNotificationPreference }),
        [notificationPreference],
    );
    return (
        <NotificationPreferenceContext.Provider value={value}>
            {children}
        </NotificationPreferenceContext.Provider>
    );
}

export function useNotificationPreferenceState(): NotificationPreferenceContextValue {
    const context = useContext(NotificationPreferenceContext);
    if (context === undefined) {
        throw new Error('useNotificationPreferenceState must be used within a NotificationPreferenceProvider');
    }
    return context;
}

export function useNotificationPreference() {
    return useNotificationPreferenceState().notificationPreference;
}
