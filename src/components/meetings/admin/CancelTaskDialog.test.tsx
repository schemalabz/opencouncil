import React from 'react';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { TaskStatus } from '@prisma/client';
import el from '../../../../messages/el/admin.json';
import en from '../../../../messages/en/admin.json';
import fr from '../../../../messages/fr/admin.json';
import sr from '../../../../messages/sr/admin.json';
import { CancelTaskDialog } from './CancelTaskDialog';

jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => <span>now</span> }));

const catalogs = { el, en, fr, sr };

function openedDescription(type: string, locale: keyof typeof catalogs) {
    const task: TaskStatus = { id: 'task', type, status: 'pending', stage: null, percentComplete: null,
        version: 1, createdAt: new Date(0), updatedAt: new Date(0), cityId: 'city', councilMeetingId: 'meeting',
        requestBody: '{}', responseBody: null, failureReason: null };
    const { unmount } = render(
        <NextIntlClientProvider locale={locale} timeZone="UTC" messages={{ admin: catalogs[locale] }}>
            <CancelTaskDialog task={task} open onOpenChange={jest.fn()} onConfirm={jest.fn()} busy={false} error={null} />
        </NextIntlClientProvider>
    );
    const description = document.getElementById(screen.getByRole('dialog').getAttribute('aria-describedby')!)!.textContent;
    unmount();
    return description;
}

const LOST_WORK = {
    el: 'Ό,τι έχει γίνει μέχρι τώρα χάνεται. Μια νέα εκτέλεση ξεκινά από την αρχή και χρεώνεται ξανά.',
    en: 'The work done so far is lost. A new run starts from the beginning and costs again.',
    fr: 'Le travail déjà effectué est perdu. Une nouvelle exécution repart du début et est facturée à nouveau.',
    sr: 'Досадашњи рад се губи. Ново покретање почиње од почетка и поново се наплаћује.',
};

it.each([
    ['el', 'Τίποτα δεν την ξεκινά αυτόματα.', 'Η επόμενη προγραμματισμένη σάρωση μπορεί να την ξεκινήσει ξανά.'],
    ['en', 'Nothing restarts it automatically.', 'The next scheduled poll can start it again.'],
    ['fr', 'Rien ne la relance automatiquement.', 'La prochaine interrogation planifiée peut la relancer.'],
    ['sr', 'Ништа га не покреће аутоматски.', 'Следећа заказана провера може поново да га покрене.'],
] as const)('says in %s whether a schedule starts the cancelled task again', (locale, nothing, scheduled) => {
    expect(openedDescription('transcribe', locale)).toBe(`${LOST_WORK[locale]} ${nothing}`);
    expect(openedDescription('pollDecisions', locale)).toBe(`${LOST_WORK[locale]} ${scheduled}`);
});

it('keeps the text of a stored type that no longer exists', () => {
    expect(openedDescription('retiredTask', 'en')).toBe(`${LOST_WORK.en} Nothing restarts it automatically.`);
});
