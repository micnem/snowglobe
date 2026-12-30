// Paints snow onto individual terrain tiles: how deep, how steep, and lit by a low sun.
import { fitStations, stationDepth, forecastDepth, step, type St } from './snowmodel'
const NX = 1440, NY = 721, S = 512
let stations: St[] = [], oro: Uint8ClampedArray, now: Uint8Array, cur: Uint8Array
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
  const h = await heights(z, x, y, signal)
  // Slow-changing inputs are worked out on a coarse grid, then blended per pixel.
  const K = 6, G = 8 * 2 ** Math.max(0, 8 - z), grid = new Float32Array((G + 1) ** 2 * K)
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const lon = lonOf(x + i / G, z), lat = latOf(y + j / G, z), f = lon > 5 && lon < 11.5 && lat > 45 && lat < 48.6 ? fitStations(stations, lon, lat) : FAR
    const dc = sample(k => cm(cur[k]), lon, lat), dn = sample(k => cm(now[k]), lon, lat)
    grid.set([f.a, f.b, 1 - step(18, 45, f.near), dc, dc - dn, sample(k => oro[k * 4] * 256 + oro[k * 4 + 1], lon, lat)], (j * (G + 1) + i) * K)
  }
  const lat = latOf(y + .5, z), m = 40075016.7 * Math.cos(lat * Math.PI / 180) / (S * 2 ** z), south = lat >= 0 ? 1 : -1
  const img = new ImageData(S, S), px = img.data, q = new Float32Array(K), c = [0, 0, 0]
  for (let j = 0; j < S; j++) {
    const gy = (j + .5) / S * G, b = Math.min(G - 1, Math.floor(gy)), v = gy - b
    for (let i = 0; i < S; i++) {
      const gx = (i + .5) / S * G, a = Math.min(G - 1, Math.floor(gx)), u = gx - a, o = (b * (G + 1) + a) * K, o2 = o + (G + 1) * K
      for (let k = 0; k < K; k++) q[k] = (grid[o + k] * (1 - u) + grid[o + K + k] * u) * (1 - v) + (grid[o2 + k] * (1 - u) + grid[o2 + K + k] * u) * v
      const n = j * S + i, e = h[n]
      let d = 0
      if (q[2] > 0) d += q[2] * Math.max(0, stationDepth({ a: q[0], b: q[1], near: 0 }, e) + q[4])
      if (q[2] < 1) d += (1 - q[2]) * forecastDepth(q[3], e, q[5])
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
      px[p] = c[0]; px[p + 1] = c[1]; px[p + 2] = c[2]; px[p + 3] = 246 * step(1, 26, d)
    }
  }
  return createImageBitmap(img)
}

self.onmessage = async ({ data: q }: MessageEvent) => {
  if (q.type === 'init') { stations = q.stations; oro = q.oro; now = cur = q.now; return }
  if (q.type === 'frame') { cur = q.depth; return }
  if (q.type === 'abort') { waiting.get(q.id)?.abort(); return }
  const ac = new AbortController(); waiting.set(q.id, ac)
  try {
    const bmp = await tile(q.z, q.x, q.y, q.colour, ac.signal)
    self.postMessage({ id: q.id, bmp }, { transfer: [bmp] })
  } catch (e) { self.postMessage({ id: q.id, error: String(e) }) }
  waiting.delete(q.id)
}
