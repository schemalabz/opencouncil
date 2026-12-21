/** @jest-environment node */
import fs from 'node:fs'
import path from 'node:path'
import { MUNICIPALITIES_URL, readMunicipalities, searchMunicipalities } from '../municipalities'

const root = process.cwd()
const rows = JSON.parse(fs.readFileSync(path.join(root, 'public', MUNICIPALITIES_URL), 'utf8'))
const greek = readMunicipalities(rows, 'el')

const search = (query: string) => searchMunicipalities(greek, query).map(({ id }) => id)

it('holds every municipality of the population table, with an outline', () => {
    // The table writes "_" where the city ids have "-", and has one id of its own.
    const cityId = (id: string) => (id === 'philotheipsychiko' ? 'filothei-psychiko' : id.replaceAll('_', '-'))
    const table = fs.readFileSync(path.join(root, 'data/greek_municipalities.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((line) => line.split(','))
    const expected = Object.fromEntries(table.map((cells) => [cityId(cells[0]), Number(cells[cells.length - 1])]))
    expect(Object.fromEntries(greek.map(({ id, population }) => [id, population]))).toEqual(expected)
    expect(greek.filter(({ path: outline }) => !/^M[\d-]/.test(outline))).toEqual([])
})

it('uses the Greek names on the Greek site and the English names elsewhere', () => {
    expect(greek.find(({ id }) => id === 'volos')?.name).toBe('Βόλου')
    expect(readMunicipalities(rows, 'fr').find(({ id }) => id === 'volos')?.name).toBe('Volos')
})

it.each([
    ['Βόλος', 'volos'],
    ['Δήμος Βόλου', 'volos'],
    ['Volos', 'volos'],
    ['Αγια π', 'agia-paraskevi'],
    ['Αγίας Παρασκευή', 'agia-paraskevi'],
    ['Αθήνα', 'athens'],
    ['δημος αθηναιων', 'athens'],
])('finds the name in use and the full name: %s', (query, id) => {
    expect(search(query)).toContain(id)
})

it('finds a name from the start of any word, without accents or case', () => {
    expect(search('βολ')).toContain('volos')
    expect(search('ΒΌΛΟΥ')).toEqual(['volos'])
    expect(search('ψυχ')).toEqual(['filothei-psychiko'])
    expect(search('όλου')).not.toContain('volos')
    expect(search('  ')).toHaveLength(greek.length)
    expect(search('Δήμος')).toHaveLength(greek.length)
})
