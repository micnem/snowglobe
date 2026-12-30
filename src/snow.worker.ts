// Paints snow onto individual terrain tiles: how deep, how steep, and lit by a low sun.
import { fitStations, stationDepth, forecastDepth, withChart, coverage, step, type St } from './snowmodel'
const NX = 1440, NY = 721, S = 512
type Setup = { stations: St[]; now: Uint8Array; base: string; id: string; blocks: string[]; ims: { id: string; tiles: string[] } | null }
let stations: St[] = [], setup: Setup, charted: Set<string>, now: Uint8Array, cur: Uint8Array
const FAR = { a: 0, b: 0, near: Infinity }
const waiting = new Map<number, AbortController>()

const lonOf = (x: number, z: number) => x / 2 ** z * 360 - 180
const latOf = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI
function sample(get: (k: number) => number, lon: number, lat: number) {
  const x = (lon + 180) * 4, y = Math.min(NY - 1.001, (90 - lat) * 4), i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j
  const g = (p: number, q: number) => get(q * NX + ((p % NX) + NX) % NX)
  return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v
}
const cm = (b: number) => 400 * (b / 255) ** 2

async function pixels(url: string, signal: AbortSignal) {
  const r = await fetch(url, { signal })
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true })!
  c.drawImage(bmp, 0, 0)
  return { n: bmp.width, px: c.getImageData(0, 0, bmp.width, bmp.height).data }
}
type Px = Awaited<ReturnType<typeof pixels>>
const kept = new Map<string, Promise<Px>>()
/** Shared by many tiles, so these loads are cached and not tied to one tile's abort signal. */
function shared(url: string) {
  let p = kept.get(url)
  if (!p) {
    p = pixels(url, AbortSignal.timeout(30000)); p.catch(() => kept.delete(url)); kept.set(url, p)
    if (kept.size > 24) kept.delete(kept.keys().next().value!)
  }
  return p
}
/** Model depth (cm) and model height (m) now, from 20° blocks. */
async function modelNow(z: number, x: number, y: number) {
  const have = new Map<string, Px>(), names = new Set<string>()
  const key = (lon: number, lat: number) => `${Math.min(17, Math.max(0, Math.floor((lon + 180) / 20)))}-${Math.min(8, Math.max(0, Math.floor((90 - lat) / 20)))}`
  for (const i of [0, .5, 1]) for (const j of [0, .5, 1]) names.add(key(lonOf(x + i, z), latOf(y + j, z)))
  await Promise.all([...names].filter(n => setup.blocks.includes(n)).map(async n => have.set(n, await shared(`${setup.base}d-${setup.id}-${n}.webp`))))
  return (lon: number, lat: number, out: number[]) => {
    const k = key(lon, lat), b = have.get(k)
    out[0] = out[1] = 0
    if (!b) return
    const [bx, by] = k.split('-').map(Number), fx = Math.min(b.n - 1.001, (lon + 180 - bx * 20) / 20 * (b.n - 1)), fy = Math.min(b.n - 1.001, (90 - lat - by * 20) / 20 * (b.n - 1))
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j
    let s = 0
    for (const [q, r, w] of [[0, 0, (1 - u) * (1 - v)], [1, 0, u * (1 - v)], [0, 1, (1 - u) * v], [1, 1, u * v]]) {
      const o = ((j + r) * b.n + i + q) * 4, h = b.px[o] * 256 + b.px[o + 1]
      if (!h) continue // sea
      s += w; out[0] += w * cm(b.px[o + 2]); out[1] += w * (h - 500)
    }
    if (s) { out[0] /= s; out[1] /= s }
  }
}
/** Charted snow share (0 to 1) per pixel of a tile, or null where there is no chart. */
async function chart(z: number, x: number, y: number): Promise<((i: number, j: number) => number) | null> {
  if (!setup.ims || latOf(y + 1, z) < 0) return null
  const up = Math.max(0, z - 6), k = 2 ** up, name = `${z - up}/${x >> up}/${y >> up}`
  if (!charted.has(name)) return () => 0
  const { px } = await shared(`${setup.base}ims-${setup.ims.id}/${name}.webp`), ox = (x % k) * S / k, oy = (y % k) * S / k
  const snow = (a: number, b: number) => { const o = (Math.min(S - 1, Math.max(0, b)) * S + Math.min(S - 1, Math.max(0, a))) * 4; return px[o] > 200 ? px[o + 3] / 255 : 0 }
  return (i, j) => {
    const fx = ox + (i + .5) / k - .5, fy = oy + (j + .5) / k - .5, a = Math.floor(fx), b = Math.floor(fy), u = fx - a, v = fy - b
    return (snow(a, b) * (1 - u) + snow(a + 1, b) * u) * (1 - v) + (snow(a, b + 1) * (1 - u) + snow(a + 1, b + 1) * u) * v
  }
}

async function heights(z: number, x: number, y: number, signal: AbortSignal) {
  for (let up = 0; z - up >= 0; up++) { // fall back to a coarser tile where no detailed terrain exists
    const r = await fetch(`https://tiles.mapterhorn.com/${z - up}/${x >> up}/${y >> up}.webp`, { signal })
    if (r.status === 404 || r.status === 204) continue
    if (!r.ok) throw new Error(`terrain ${r.status}`)
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
    const c = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true })!
    c.drawImage(bmp, 0, 0)
    const p = c.getImageData(0, 0, S, S).data, raw = new Float32Array(S * S)
    for (let i = 0; i < raw.length; i++) raw[i] = p[i * 4] * 256 + p[i * 4 + 1] + p[i * 4 + 2] / 256 - 32768
    if (!up) return raw
    const out = new Float32Array(S * S), k = 2 ** up, ox = (x % k) * S / k, oy = (y % k) * S / k
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const fx = Math.min(S - 1.001, ox + i / k), fy = Math.min(S - 1.001, oy + j / k), a = Math.floor(fx), b = Math.floor(fy), u = fx - a, v = fy - b, o = b * S + a
      out[j * S + i] = (raw[o] * (1 - u) + raw[o + 1] * u) * (1 - v) + (raw[o + S] * (1 - u) + raw[o + S + 1] * u) * v
    }
    return out
  }
  throw new Error('no terrain')
}

const RAMP: [number, number[]][] = [[5, [204, 237, 250]], [30, [140, 199, 245]], [100, [69, 135, 230]], [200, [82, 71, 191]], [400, [122, 33, 140]]]
function ramp(d: number, c: number[]) {
  let i = 0; while (i < RAMP.length - 2 && d > RAMP[i + 1][0]) i++
  const [d0, a] = RAMP[i], [d1, b] = RAMP[i + 1], t = Math.max(0, Math.min(1, (d - d0) / (d1 - d0)))
  c[0] = a[0] + (b[0] - a[0]) * t; c[1] = a[1] + (b[1] - a[1]) * t; c[2] = a[2] + (b[2] - a[2]) * t
}

async function tile(z: number, x: number, y: number, colour: boolean, signal: AbortSignal) {
  const [h, model, charts] = await Promise.all([heights(z, x, y, signal), modelNow(z, x, y), chart(z, x, y)]), md = [0, 0]
  // Slow-changing inputs are worked out on a coarse grid, then blended per pixel.
  const K = 6, G = 8 * 2 ** Math.max(0, 9 - z), grid = new Float32Array((G + 1) ** 2 * K)
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const lon = lonOf(x + i / G, z), lat = latOf(y + j / G, z), f = lon > 5 && lon < 11.5 && lat > 45 && lat < 48.6 ? fitStations(stations, lon, lat) : FAR
    const dc = sample(k => cm(cur[k]), lon, lat), dn = sample(k => cm(now[k]), lon, lat)
    model(lon, lat, md)
    grid.set([f.a, f.b, 1 - step(18, 45, f.near), md[0], dc - dn, md[1]], (j * (G + 1) + i) * K)
  }
  const lat = latOf(y + .5, z), m = 40075016.7 * Math.cos(lat * Math.PI / 180) / (S * 2 ** z), south = lat >= 0 ? 1 : -1
  const img = new ImageData(S, S), px = img.data, q = new Float32Array(K), c = [0, 0, 0]
  for (let j = 0; j < S; j++) {
    const gy = (j + .5) / S * G, b = Math.min(G - 1, Math.floor(gy)), v = gy - b
    for (let i = 0; i < S; i++) {
      const gx = (i + .5) / S * G, a = Math.min(G - 1, Math.floor(gx)), u = gx - a, o = (b * (G + 1) + a) * K, o2 = o + (G + 1) * K
      for (let k = 0; k < K; k++) q[k] = (grid[o + k] * (1 - u) + grid[o + K + k] * u) * (1 - v) + (grid[o2 + k] * (1 - u) + grid[o2 + K + k] * u) * v
      const n = j * S + i, e = h[n]
      let d = 0, seen = 1
      if (q[2] > 0) d += q[2] * Math.max(0, stationDepth({ a: q[0], b: q[1], near: 0 }, e) + q[4])
      if (q[2] < 1) {
        let f = forecastDepth(q[3], e, q[5])
        if (charts) { const s = charts(i, j); f = withChart(f, s); seen = q[2] + (1 - q[2]) * coverage(f, s) }
        d += (1 - q[2]) * Math.max(0, f + q[4])
      }
      if (d < .5) continue
      const x0 = i ? n - 1 : n, x1 = i < S - 1 ? n + 1 : n, y0 = j ? n - S : n, y1 = j < S - 1 ? n + S : n
      const ex = (h[x1] - h[x0]) / ((x1 - x0) * m), sy = (h[y1] - h[y0]) / ((y1 - y0) / S * m)
      const len = Math.sqrt(1 + ex * ex + sy * sy), slope = Math.acos(1 / len) * 57.3
      d *= 1 - .92 * step(40, 63, slope) // cliffs shed snow
      d *= 1 - .4 * Math.max(0, -sy * south / len) * Math.exp(-d / 60) // thin snow melts first facing the sun
      const light = Math.max(0, (.5 * ex + .5 * sy + .72) / len) // low sun from the north-west
      const s = .5 + .62 * light
      if (colour) { ramp(d, c); c[0] *= s; c[1] *= s; c[2] *= s }
      else { const t = Math.min(1, Math.max(0, (light - .12) / .62)); c[0] = 104 + 151 * t; c[1] = 130 + 124 * t; c[2] = 184 + 71 * t }
      const p = n * 4
      px[p] = c[0]; px[p + 1] = c[1]; px[p + 2] = c[2]; px[p + 3] = 246 * seen * step(.5, 18, d)
    }
  }
  return createImageBitmap(img)
}

self.onmessage = async ({ data: q }: MessageEvent) => {
  if (q.type === 'init') { setup = q; stations = q.stations; charted = new Set(q.ims?.tiles); now = q.now; cur = q.cur; return }
  if (q.type === 'frame') { cur = q.depth; return }
  if (q.type === 'abort') { waiting.get(q.id)?.abort(); return }
  const ac = new AbortController(); waiting.set(q.id, ac)
  try {
    const bmp = await tile(q.z, q.x, q.y, q.colour, ac.signal)
    self.postMessage({ id: q.id, bmp }, { transfer: [bmp] })
  } catch (e) { self.postMessage({ id: q.id, error: String(e) }) }
  waiting.delete(q.id)
}
