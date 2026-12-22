/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import type { Realm } from '@prisma/client'
import el from '../../../../messages/el/about.json'
import en from '../../../../messages/en/about.json'
import fr from '../../../../messages/fr/about.json'
import sr from '../../../../messages/sr/about.json'
import MeetingStory from '../MeetingStory'
import { storyForRealm, type Story } from '../stories'

const REALMS: Realm[] = ['greece', 'france', 'serbia']
const CATALOGS = { el, en, fr, sr }

function story(realm: Realm): Story {
    const found = storyForRealm(realm)
    if (!found) throw new Error(`no story for ${realm}`)
    return found
}

describe.each(REALMS)('the story of %s', (realm) => {
    const { blocks, colors, focus, labels } = story(realm)

    it('has blocks in the order of the meeting, each with a known subject', () => {
        blocks.forEach(([start, end, subject], index) => {
            expect(end).toBeGreaterThanOrEqual(start)
            if (index > 0) expect(start).toBeGreaterThanOrEqual(blocks[index - 1][1])
            expect(subject === -1 || colors[subject] !== undefined).toBe(true)
        })
    })

    it('names the focus, and only subjects that were discussed', () => {
        const discussed = new Set(blocks.map(([, , subject]) => subject))
        expect(labels.map(({ subject }) => subject)).toContain(focus)
        expect(labels.filter(({ subject }) => !discussed.has(subject))).toEqual([])
    })

    it.each(Object.entries(CATALOGS))('has all its copy in %s', (locale, about) => {
        const errors: string[] = []
        renderToStaticMarkup(
            <NextIntlClientProvider locale={locale} timeZone="UTC" messages={{ about }} onError={(error) => errors.push(error.message)}>
                <MeetingStory story={story(realm)} offer={{ stage: 'pending', pilotLine: '' }} onContactClick={() => {}} />
            </NextIntlClientProvider>,
        )
        expect(errors).toEqual([])
    })
})

it('has no story for a realm without a meeting of its own', () => {
    expect(storyForRealm('cyprus')).toBeUndefined()
})
