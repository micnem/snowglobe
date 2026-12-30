// Merges snow depth from ECMWF (world) and ICON Europe into the coarse animation grid and finer "now" blocks.
import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { latest, readVar, height, iconLookup, sampler, o1280 } from './om.mjs'

const NX = 1440, NY = 721, HOUR = 3.6e6
const EC = 'ecmwf_ifs', IC = 'dwd_icon_eu_native'
/** Share of ICON at a point: 1 inside Europe, fading to 0 over 3° at the edge of its area. */
const iconShare = (b, lon, lat) => Math.max(0, Math.min(1, Math.min(lon - b.x0, b.x1 - lon, lat - b.y0, b.y1 - lat) / 3))
export const depthByte = m => Math.max(0, Math.min(255, Math.round(255 * Math.sqrt(m / 4))))

async function open(model, times) {
  const info = await latest(model), run = new Date(info.reference_time), have = info.valid_times.map(t => Date.parse(t))
  const pick = times.map(t => have.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a))
  if (Math.abs(pick[0] - times[0]) > 3 * HOUR) throw new Error(`${model} run ${info.reference_time} does not cover the present`)
  const [elev, ...depth] = await Promise.all([height(model), ...pick.map(t => readVar(model, run, new Date(t), 'snow_depth'))])
  return { run, elev, depth }
}

/** times: frame times in ms, 3 h apart. Returns depthAt(i) → metres on the 0.25° grid starting at 180°W, NaN at sea. */
export async function loadDepth(times) {
  const key = times.filter((_, i) => i % 4 === 0)
  const [ec, ic, icon] = await Promise.all([open(EC, key), open(IC, key).catch(e => (console.warn('ICON Europe unavailable:', e.message), null)), iconLookup().catch(() => null)])
  const useIcon = ic && icon
  const merged = (field, ifield) => {
    const e = sampler(o1280, field), c = useIcon ? sampler(icon.lookup, ifield) : null
    return (lon, lat) => {
      const w = c ? iconShare(icon.box, lon, lat) : 0, a = w < 1 ? e(lon, lat) : NaN, b = w > 0 ? c(lon, lat) : NaN
      return Number.isNaN(b) ? (Number.isNaN(a) ? e(lon, lat) : a) : Number.isNaN(a) ? b : a * (1 - w) + b * w
    }
  }
  const elev = merged(ec.elev, ic?.elev), sea = new Uint8Array(NX * NY)
  for (let y = 0, k = 0; y < NY; y++) for (let x = 0; x < NX; x++, k++) sea[k] = Number.isNaN(elev(x / 4 - 180, 90 - y / 4)) ? 1 : 0
  const coarse = key.map((_, n) => {
    const at = merged(ec.depth[n], ic?.depth[n]), g = new Float32Array(NX * NY)
    for (let y = 0, k = 0; y < NY; y++) for (let x = 0; x < NX; x++, k++) {
      if (sea[k]) { g[k] = NaN; continue }
      let s = 0, c = 0
      for (const [u, v] of [[-.06, -.06], [.06, -.06], [-.06, .06], [.06, .06]]) { const d = at(x / 4 - 180 + u, Math.max(-90, Math.min(90, 90 - y / 4 + v))); if (d >= 0) { s += d; c++ } }
      g[k] = c ? s / c : 0
    }
    return g
  })
  return {
    runs: { ecmwf: ec.run, icon: useIcon ? ic.run : null },
    depthAt(i) {
      const n = Math.min(coarse.length - 1, Math.floor(i / 4)), m = Math.min(coarse.length - 1, n + 1), t = i / 4 - n
      return coarse[n].map((v, k) => v + (coarse[m][k] - v) * t)
    },
    /** Writes 20° blocks of model height (R, G) and depth now (B) with shared edges. Returns the names of blocks that hold snow. */
    async writeBlocks(out, id) {
      const now = merged(ec.depth[0], ic?.depth[0]), names = []
      const jobs = []
      for (let by = 0; by < 9; by++) for (let bx = 0; bx < 18; bx++) {
        const lon0 = bx * 20 - 180, lat0 = 90 - by * 20
        const inEurope = useIcon && lon0 + 20 > icon.box.x0 && lon0 < icon.box.x1 && lat0 > icon.box.y0 && lat0 - 20 < icon.box.y1
        const n = (inEurope ? 16 : 10) * 20 + 1, px = Buffer.alloc(n * n * 3)
        let any = false
        for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o += 3) {
          const lon = lon0 + i / (n - 1) * 20, lat = lat0 - j / (n - 1) * 20, d = now(lon, lat)
          if (!(d > .002)) { if (!(d >= 0)) continue } else any = true
          const h = Math.max(0, Math.min(65535, Math.round((elev(lon, lat) || 0) + 500)))
          px[o] = h >> 8; px[o + 1] = h & 255; px[o + 2] = depthByte(d)
        }
        if (!any) continue
        names.push(`${bx}-${by}`)
        jobs.push(sharp(px, { raw: { width: n, height: n, channels: 3 } }).webp({ lossless: true, effort: 2 }).toBuffer().then(b => writeFile(new URL(`d-${id}-${bx}-${by}.webp`, out), b)))
      }
      await Promise.all(jobs)
      return names
    },
  }
}
