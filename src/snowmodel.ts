// Estimates local snow depth from Swiss station readings and the global forecast. Pure functions, no DOM.
export type St = { lon: number; lat: number; z: number; hs: number }
/** Depth in cm at height z is max(0, a + b*z). near is the distance in km to the closest station. */
export type Fit = { a: number; b: number; near: number }

export function fitStations(st: St[], lon: number, lat: number, skip = -1): Fit {
  const kx = 111.3 * Math.cos(lat * Math.PI / 180)
  const near: { d: number; s: St }[] = []
  st.forEach((s, i) => { if (i !== skip) near.push({ d: Math.hypot((s.lon - lon) * kx, (s.lat - lat) * 111.3), s }) })
  near.sort((p, q) => p.d - q.d)
  const use = near.slice(0, 14)
  if (use.length < 4) return { a: 0, b: 0, near: Infinity }
  let w = 0, mz = 0, mh = 0
  const ws = use.map(({ d }) => 1 / (d * d + 60))
  use.forEach(({ s }, i) => { w += ws[i]; mz += ws[i] * s.z; mh += ws[i] * s.hs })
  mz /= w; mh /= w
  // The prior (2.5 cm per 100 m) keeps the slope sane when nearby stations sit at similar heights.
  const prior = w * 250 ** 2
  let szz = prior, szh = prior * .025
  use.forEach(({ s }, i) => { szz += ws[i] * (s.z - mz) ** 2; szh += ws[i] * (s.z - mz) * (s.hs - mh) })
  const b = Math.max(0, Math.min(.12, szh / szz))
  return { a: mh - b * mz, b, near: use[0].d }
}
export const stationDepth = (f: Fit, z: number) => Math.max(0, Math.min(500, f.a + f.b * z))
/** Adjusts a model depth (cm at the model's height zo) to the real height z. Tuned on mountain station readings from three days in December 2026. */
export const forecastDepth = (d: number, z: number, zo: number) => Math.min(600, d * Math.min(1.3, Math.exp((z - zo) / 700)))
/** Applies the IMS chart, where snow runs from 0 (bare) to 1. Stations show deep modelled snow is usually right even where IMS says bare. */
export const withChart = (d: number, snow: number) => snow * Math.max(d, 4) + (1 - snow) * d * (.5 + .5 * step(12, 28, d))
/** How much of the ground looks white: patchy where the chart says bare and the snow is not deep. */
export const coverage = (d: number, snow: number) => snow + (1 - snow) * (.3 + .7 * step(12, 40, d))
export const step = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
