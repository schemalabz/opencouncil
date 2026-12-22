import type { Realm } from '@prisma/client'
import { Dumbbell, Landmark, type LucideIcon } from 'lucide-react'
import chania from './chania.json'
import nis from './nis.json'
import rennes from './rennes.json'

/** The meetings that the page can tell, each with its copy under `about.story.meetings`. */
export type StoryId = 'chania' | 'rennes' | 'nis';

/** A public meeting of the realm, as static data: a sales page must not wait for a transcript. */
export interface Story {
    id: StoryId
    /** The length of the recording. */
    length: string
    /** The colour of the topic of each subject. A block and a label name their subject by its index here. */
    colors: string[]
    /** The subject whose page the story opens. */
    focus: number
    /** Start and end of each stretch of speech in seconds, and its subject (-1: none). */
    blocks: number[][]
    /** The subjects that get a name in the chart: the longest ones, and the focus. */
    labels: Array<{ id: string; subject: number }>
    /** The page of the focus subject on the domain of the realm. */
    path: string
    /** A photo of the subject, or the place of the subject on the map. */
    picture: { photo: string } | { lng: number; lat: number }
    topicIcon: LucideIcon
}

const STORIES: Partial<Record<Realm, Story>> = {
    greece: {
        ...chania,
        id: 'chania',
        path: '/chania/nov25_2026/subjects/cmwz6dxzz0qal120lkjbob26k',
        picture: { photo: '/about/chania-market.jpg' },
        topicIcon: Landmark,
    },
    france: {
        ...rennes,
        id: 'rennes',
        path: '/rennes/apr27_2026/subjects/cmqqzissh02cyf0yhk26mbxqq',
        picture: { lng: -1.6664199, lat: 48.0883004 },
        topicIcon: Dumbbell,
    },
    serbia: {
        ...nis,
        id: 'nis',
        path: '/nis/mar17_2026/subjects/cmsepbos3040so3iipwi6xfg5',
        picture: { lng: 21.9657468, lat: 43.3084356 },
        topicIcon: Landmark,
    },
}

/** Undefined for a realm with no meeting to show: a link to a city of another realm is a 404. */
export function storyForRealm(realm: Realm): Story | undefined {
    return STORIES[realm]
}
