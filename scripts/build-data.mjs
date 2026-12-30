// Downloads the newest NOAA GFS run, ECMWF and ICON snow depth, IMS snow chart and Swiss station readings and writes compact files to public/data.
import { mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { decodeGrib2 } from './grib2.mjs'
import { buildIms, cleanIms } from './ims.mjs'
import { loadDepth, depthByte } from './depth.mjs'

const OUT = new URL('../public/data/', import.meta.url)
const S3 = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com'
const HOURS = 72, STEP = 3, NX = 1440, NY = 721
const PLACES = 'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_10m_populated_places_simple.geojson'

async function get(url, opt = {}, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(60000) })
      if (r.status === 404) return null
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return Buffer.from(await r.arrayBuffer())
    } catch (e) { if (i === tries) throw e; await new Promise(f => setTimeout(f, 800 * i)) }
  }
}
const fileUrl = (run, f) => {
  const s = run.toISOString(), day = s.slice(0, 10).replaceAll('-', ''), h = s.slice(11, 13)
  return `${S3}/gfs.${day}/${h}/atmos/gfs.t${h}z.pgrb2.0p25.f${String(f).padStart(3, '0')}`
}

async function latestRun() {
  const t = new Date(); t.setUTCHours(Math.floor(t.getUTCHours() / 6) * 6, 0, 0, 0)
  for (let i = 0; i < 6; i++, t.setUTCHours(t.getUTCHours() - 6)) {
    const last = Math.floor((Date.now() - t) / 3.6e6 / STEP) * STEP + HOURS
    if (await get(`${fileUrl(t, last)}.idx`)) return new Date(t)
  }
  throw new Error('no complete GFS run found')
}

async function fields(run, f, want) {
  const url = fileUrl(run, f)
  const idx = (await get(`${url}.idx`)).toString().trim().split('\n').map(l => l.split(':'))
  return Object.fromEntries(await Promise.all(Object.entries(want).map(async ([key, test]) => {
    const i = idx.findIndex(l => test(l[3], l[4], l[5]))
    if (i < 0) throw new Error(`${key} missing in f${f}`)
    const end = idx[i + 1] ? idx[i + 1][1] - 1 : ''
    const g = decodeGrib2(await get(url, { headers: { Range: `bytes=${idx[i][1]}-${end}` } }))
    if (g.nx !== NX || g.ny !== NY) throw new Error('unexpected grid')
    return [key, g.values]
  })))
}

// GFS longitudes run 0..360. Shift so column 0 is 180°W.
const at = (a, x, y) => a[y * NX + (x + NX / 2) % NX]
const byte = v => Math.max(0, Math.min(255, Math.round(v)))
function png(w, h, px) {
  const p = new PNG({ width: w, height: h })
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const c = px(x, y); p.data[o] = c[0]; p.data[o + 1] = c[1]; p.data[o + 2] = c[2]; p.data[o + 3] = 255
  }
  return PNG.sync.write(p, { colorType: 2 })
}
const bilinear = (a, lon, lat) => {
  const x = ((lon + 360) % 360) * 4, y = (90 - lat) * 4, x0 = Math.floor(x), y0 = Math.min(NY - 2, Math.floor(y)), fx = x - x0, fy = y - y0
  const v = (i, j) => a[j * NX + i % NX] || 0
  return (v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx) * (1 - fy) + (v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx) * fy
}

async function stations() {
  const base = 'https://measurement-api.slf.ch/public/api'
  const json = async u => JSON.parse(await get(u))
  const [si, mi, sp, mp] = await Promise.all([json(`${base}/imis/stations`), json(`${base}/imis/measurements`), json(`${base}/study-plot/stations`), json(`${base}/study-plot/measurements`)])
  const pick = (list, meas) => {
    const by = Map.groupBy(meas.filter(m => m.HS != null), m => m.station_code)
    return list.flatMap(s => {
      const m = by.get(s.code)?.sort((a, b) => a.measure_date < b.measure_date ? -1 : 1)
      const last = m?.at(-1)
      if (!last || Date.now() - Date.parse(last.measure_date) > 36 * 3.6e6) return []
      return [{ name: s.label, lon: +s.lon.toFixed(5), lat: +s.lat.toFixed(5), z: s.elevation, hs: Math.max(0, Math.round(last.HS)), ta: last.TA_30MIN_MEAN ?? null, at: last.measure_date }]
    })
  }
  return [...pick(si, mi), ...pick(sp, mp)]
}

const run = await latestRun()
const start = Math.max(3, Math.floor((Date.now() - run) / 3.6e6 / STEP) * STEP)
console.log(`GFS run ${run.toISOString()}, frames f${start} to f${start + HOURS}`)
await mkdir(OUT, { recursive: true })

const stat = await fields(run, 0, { land: (v, l) => v === 'LAND' && l === 'surface' })
const id = run.toISOString().slice(0, 13).replace(/\D/g, '')

const places = JSON.parse(await get(PLACES)).features.map(f => ({ n: f.properties.name, c: f.properties.adm0name, p: f.properties.pop_max, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], fresh: 0 }))
const hours = Array.from({ length: HOURS / STEP + 1 }, (_, i) => start + i * STEP)
const frames = []
const surf = n => (v, l) => v === n && l === 'surface', wind = n => (v, l) => v === n && l === '10 m above ground'

async function frame(i) {
  const f = hours[i], six = f % 6 === 0
  const ave = n => (v, l, t) => v === n && l === 'surface' && t === `${f - (six ? 6 : 3)}-${f} hour ave fcst`
  const d = await fields(run, f, { depth: surf('SNOD'), rate: ave('PRATE'), flag: ave('CSNOW'), t: (v, l) => v === 'TMP' && l === '2 m above ground', u: wind('UGRD'), v: wind('VGRD') })
  const prev = six ? await fields(run, f - 3, Object.fromEntries(['PRATE', 'CSNOW'].map(n => [n, (v, l, t) => v === n && l === 'surface' && t === `${f - 6}-${f - 3} hour ave fcst`]))) : null
  // Six-hour averages include the previous three hours; remove them.
  const last3 = (six, p, k) => p ? Math.max(0, 2 * six[k] - p[k]) : six[k]
  const snow = new Float32Array(NX * NY) // mm water per hour, over the 3 h that end at this frame
  for (let k = 0; k < snow.length; k++) snow[k] = last3(d.rate, prev?.PRATE, k) * 3600 * Math.min(1, last3(d.flag, prev?.CSNOW, k))

  // Land depth comes from the finer models; GFS fills in snow lying on sea ice.
  const depth = fine.depthAt(i)
  for (let y = 0, k = 0; y < NY; y++) for (let x = 0; x < NX; x++, k++) if (Number.isNaN(depth[k])) depth[k] = at(d.depth, x, y) || 0

  await writeFile(new URL(`f-${id}-${f}.png`, OUT), png(NX, NY, (x, y) => [
    depthByte(depth[y * NX + x]), byte(255 * Math.sqrt(at(snow, x, y) / 6)), byte((at(d.t, x, y) - 273.15 + 70) * 2)]))
  await writeFile(new URL(`w-${id}-${f}.png`, OUT), png(720, 361, (x, y) => [byte(at(d.u, x * 2, y * 2) * 3 + 128), byte(at(d.v, x * 2, y * 2) * 3 + 128), 0]))

  let land = 0, cover = 0, falling = 0
  for (let y = 0; y < 360; y++) { // northern hemisphere
    const w = Math.cos((90 - y / 4) * Math.PI / 180)
    for (let x = 0; x < NX; x++) { const k = y * NX + x; if (stat.land[k] < .5) continue; land += w; if (depth[y * NX + (x + NX / 2) % NX] >= .02) cover += w; if (snow[k] >= .1) falling += w }
  }
  const near = places.map(p => { const r = bilinear(snow, p.lon, p.lat); if (i) p.fresh += r * 3; return { p, r } }).filter(x => x.r >= .1).sort((a, b) => b.r - a.r)
  frames[i] = { f, time: new Date(+run + f * 3.6e6).toISOString(), cover: cover / land, falling: falling / land, cities: near.length,
    top: near.slice(0, 12).map(({ p, r }) => ({ n: p.n, c: p.c, lon: p.lon, lat: p.lat, v: +r.toFixed(2) })) }
  process.stdout.write('.')
}
const old = await readFile(new URL('manifest.json', OUT), 'utf8').then(JSON.parse).catch(() => null)
const imsJob = buildIms(OUT, old?.ims).catch(e => (console.warn('\nIMS chart unavailable, keeping the last one:', e.message), old?.ims ?? null))
const fine = await loadDepth(hours.map(f => +run + f * 3.6e6))
const blocks = await fine.writeBlocks(OUT, id)
let next = 0
await Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (next < hours.length) await frame(next++) }))

const ims = await imsJob
const st = await stations().catch(e => (console.warn('\nSLF stations unavailable:', e.message), []))
const fresh = places.sort((a, b) => b.fresh - a.fresh).slice(0, 12).map(p => ({ n: p.n, c: p.c, lon: p.lon, lat: p.lat, v: +p.fresh.toFixed(1) }))
await writeFile(new URL('manifest.json', OUT), JSON.stringify({ id, run, built: new Date(), frames, fresh, stations: st, ims, blocks }))
await cleanIms(OUT, ims?.id)
for (const f of await readdir(OUT)) if (/^(f|w|d|oro)-/.test(f) && (!f.includes(id) || f.startsWith('oro'))) await rm(new URL(f, OUT))
// Drop frames of this run that are already in the past.
for (const f of await readdir(OUT)) { const m = f.match(/^[fw]-\d+-(\d+)\.png$/); if (m && !hours.includes(+m[1])) await rm(new URL(f, OUT)) }
console.log(`\n${frames.length} frames, ${st.length} Swiss stations, snow on ${(frames[0].cover * 100).toFixed(1)}% of northern land, snowing in ${frames[0].cities} places`)
console.log(`ECMWF run ${fine.runs.ecmwf.toISOString()}, ICON Europe run ${fine.runs.icon?.toISOString() ?? 'none'}, ${blocks.length} depth blocks`)
if (ims) console.log(`IMS chart of ${ims.day}: snow on ${(ims.cover * 100).toFixed(1)}% of northern land, ${ims.tiles.length} tiles`)
