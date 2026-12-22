import { spreadCrests } from '../HeroMap'

it('separates crests that overlap and leaves the others in place', () => {
    const far = { x: 5000, y: 8000 }
    const [a, b, c, unmoved] = spreadCrests([{ x: 4000, y: 4000 }, { x: 4000, y: 4000 }, { x: 4100, y: 4050 }, far])
    const gaps = [[a, b], [a, c], [b, c]].map(([p, q]) => Math.hypot(p.x - q.x, p.y - q.y))
    expect(Math.min(...gaps)).toBeGreaterThan(700)
    expect(unmoved).toEqual(far)
})
