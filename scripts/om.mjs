// Reads fine snow-depth grids (ECMWF IFS 9 km, DWD ICON Europe 7 km) from Open-Meteo's public archive.
import { OmHttpBackend, OmFileReader, FileBackend, OmDataType } from '@openmeteo/file-reader'
const S3 = 'https://openmeteo.s3.amazonaws.com'

export async function retry(f, tries = 4) {
  for (let i = 1; ; i++) try { return await f() } catch (e) { if (i === tries) throw e; await new Promise(r => setTimeout(r, 700 * i)) }
}
const all = r => r.read({ type: OmDataType.FloatArray, ranges: r.getDimensions().map(end => ({ start: 0, end })) })
export const stamp = d => d.toISOString().slice(0, 13) + '00'
export const latest = model => retry(async () => { const r = await fetch(`${S3}/data_spatial/${model}/latest.json`); if (!r.ok) throw new Error(`${model} ${r.status}`); return r.json() })

const hourUrl = (model, run, valid) => {
  const s = run.toISOString()
  return `${S3}/data_spatial/${model}/${s.slice(0, 10).replaceAll('-', '/')}/${s.slice(11, 13)}00Z/${stamp(valid)}.om`
}
/** Newest run, at or before `from`, that has the variable at the first and last given times. Some runs lack it: ECMWF's 06 and 18 UTC runs carry no snow depth. */
export async function findRun(model, from, valids, name) {
  for (let back = 0; back <= 30; back += 3) {
    const run = new Date(+from - back * 3.6e6)
    if (run > valids[0]) continue
    const ok = await Promise.all([valids[0], valids.at(-1)].map(v => retry(async () => {
      const url = hourUrl(model, run, v), r = await fetch(url, { method: 'HEAD' })
      if (r.status === 404 || r.status === 403) return false
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return !!await (await OmFileReader.create(new OmHttpBackend({ url }))).getChildByName(name)
    })))
    if (ok.every(Boolean)) return run
  }
  throw new Error(`no recent ${model} run has ${name}`)
}

/** One variable of one forecast hour, as a flat array in the model's own cell order. */
export const readVar = (model, run, valid, name) => retry(async () => {
  const url = hourUrl(model, run, valid)
  const root = await OmFileReader.create(new OmHttpBackend({ url }))
  const v = await root.getChildByName(name)
  if (!v) throw new Error(`${name} missing in ${url}`)
  return all(v)
})
const wholeFile = path => retry(async () => {
  const r = await fetch(`${S3}/data/${path}`); if (!r.ok) throw new Error(`${path} ${r.status}`)
  return OmFileReader.create(new FileBackend(new Uint8Array(await r.arrayBuffer())))
})
export const height = async model => all(await wholeFile(`${model}/static/HSURF.om`))

// ECMWF's octahedral grid: 2560 rows, 20 cells next to each pole and 4 more per row towards the equator.
const ROWS = 2560, len = r => 20 + 4 * Math.min(r, ROWS - 1 - r)
const first = new Int32Array(ROWS); for (let r = 1; r < ROWS; r++) first[r] = first[r - 1] + len(r - 1)
/** Up to four surrounding cells with weights. */
export function o1280(lon, lat, use) {
  const y = (90 - lat) * (ROWS + .5) / 180 - .75, r0 = Math.max(0, Math.min(ROWS - 2, Math.floor(y))), v = Math.max(0, Math.min(1, y - r0))
  for (let k = 0; k < 2; k++) {
    const r = r0 + k, n = len(r), x = ((lon + 360) % 360) / 360 * n, i = Math.floor(x), u = x - i, w = k ? v : 1 - v
    use(first[r] + i % n, w * (1 - u)); use(first[r] + (i + 1) % n, w * u)
  }
}

/** Looks up ICON Europe's irregular cells through 1/16 degree bins, weighting nearby cells by distance. */
export async function iconLookup() {
  const c = await wholeFile('dwd_icon_eu_native/static/coordinates.om')
  const [lat, lon] = await Promise.all(['lat', 'lon'].map(async n => all(await c.getChildByName(n))))
  const D = 16, X0 = -23.5, Y0 = 29.5, W = (62.5 - X0) * D, H = (70.5 - Y0) * D, head = new Int32Array(W * H).fill(-1), next = new Int32Array(lat.length)
  for (let i = 0; i < lat.length; i++) {
    const x = Math.floor((lon[i] - X0) * D), y = Math.floor((lat[i] - Y0) * D)
    if (x < 0 || y < 0 || x >= W || y >= H) { next[i] = -1; continue }
    next[i] = head[y * W + x]; head[y * W + x] = i
  }
  const lookup = (lo, la, use) => {
    const x = Math.floor((lo - X0) * D), y = Math.floor((la - Y0) * D), k = Math.cos(la * Math.PI / 180)
    if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return
    for (let j = y - 1; j <= y + 1; j++) for (let i = x - 1; i <= x + 1; i++) for (let n = head[j * W + i]; n >= 0; n = next[n]) {
      const d2 = ((lon[n] - lo) * k) ** 2 + (lat[n] - la) ** 2
      if (d2 < .0081) use(n, 1 / (d2 + 1e-4) - 1 / .0082)
    }
  }
  return { lookup, box: { x0: X0, y0: Y0, x1: 62.5, y1: 70.5 } }
}
/** Weighted mean of a field, ignoring missing and sea cells. */
export function sampler(lookup, field) {
  return (lon, lat) => { let s = 0, w = 0; lookup(lon, lat, (k, q) => { const v = field[k]; if (v > -900 && v < 9000) { s += v * q; w += q } }); return w > 0 ? s / w : NaN }
}
