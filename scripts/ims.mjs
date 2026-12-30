// Turns the newest US National Ice Center IMS snow and ice chart (1 km, northern hemisphere) into web-mercator tiles.
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { fromArrayBuffer } from 'geotiff'
import sharp from 'sharp'

const BASE = 'https://noaadata.apps.nsidc.org/NOAA/G02156/GIS/1km'
const N = 24576, HALF = 12288000, S = 512, MAXZ = 6
const ICE = 3, SNOW = 4, LAND = 2
const COLOUR = { [SNOW]: [247, 251, 255], [ICE]: [150, 190, 226] }

// Polar stereographic, true scale at 60°N, 80°W pointing down.
const A = 6378137, B = 6356257, ECC = Math.sqrt(1 - (B / A) ** 2), rad = Math.PI / 180
const tOf = p => Math.tan(Math.PI / 4 - p / 2) / ((1 - ECC * Math.sin(p)) / (1 + ECC * Math.sin(p))) ** (ECC / 2)
const K = A * Math.cos(60 * rad) / Math.sqrt(1 - (ECC * Math.sin(60 * rad)) ** 2) / tOf(60 * rad)
export const project = (lon, lat) => { const r = K * tOf(lat * rad), l = (lon + 80) * rad; return [r * Math.sin(l), -r * Math.cos(l)] }

const get = async url => {
  const r = await fetch(url, { signal: AbortSignal.timeout(90000) })
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return Buffer.from(await r.arrayBuffer())
}

async function newest() {
  const y = new Date().getUTCFullYear()
  for (const year of [y, y - 1]) {
    const html = (await get(`${BASE}/${year}/`).catch(() => Buffer.alloc(0))).toString()
    const names = [...html.matchAll(/href="(ims(\d{7})_1km_GIS_v[\d.]+\.tif\.gz)"/g)].sort((a, b) => a[2] < b[2] ? -1 : 1)
    if (names.length) return { id: names.at(-1)[2], url: `${BASE}/${year}/${names.at(-1)[1]}` }
  }
  throw new Error('no IMS file found')
}

export async function loadGrid(url) {
  const raw = await promisify(gunzip)(await get(url), { maxOutputLength: 7e8 })
  const img = await (await fromArrayBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))).getImage()
  if (img.getWidth() !== N || img.getHeight() !== N || img.getOrigin()[0] !== -HALF) throw new Error('unexpected IMS grid')
  // Rows are stored uncompressed and in order, so the pixels can be used in place.
  const at = await img.fileDirectory.loadValue('StripOffsets')
  if (img.getSamplesPerPixel() !== 1 || Number(at[N - 1]) - Number(at[0]) !== (N - 1) * N) throw new Error('unexpected IMS layout')
  return raw.subarray(Number(at[0]), Number(at[0]) + N * N)
}
export const classAt = (grid, lon, lat) => { const [x, y] = project(lon, lat); return grid[Math.floor((HALF - y) / 1000) * N + Math.floor((x + HALF) / 1000)] }

function landCover(grid) {
  let land = 0, snow = 0
  for (let j = 2; j < N; j += 4) for (let i = 2; i < N; i += 4) {
    const c = grid[j * N + i]
    if (c !== LAND && c !== SNOW) continue
    const r2 = (i * 1000 - HALF) ** 2 + (j * 1000 - HALF) ** 2, q = r2 / (2 * 6371228 * .9330127) ** 2
    const w = (1 / (1 + q)) ** 2 // undoes the map's area distortion (1 + sin lat)²
    land += w; if (c === SNOW) snow += w
  }
  return snow / land
}

export async function buildIms(out, previous) {
  const { id, url } = await newest()
  if (previous?.id === id) return previous
  const grid = await loadGrid(url), tmp = new URL(`tmp-ims-${id}/`, out), tiles = []
  await rm(tmp, { recursive: true, force: true })
  const size = S * 2 ** MAXZ, sin = new Float64Array(size), cos = new Float64Array(size)
  for (let x = 0; x < size; x++) { const l = ((x + .5) / size * 360 - 100) * rad; sin[x] = Math.sin(l); cos[x] = Math.cos(l) }

  const jobs = new Set(), limit = Math.max(2, availableParallelism() - 2)
  async function save(z, x, y, px) {
    const dir = new URL(`${z}/${x}/`, tmp)
    tiles.push(`${z}/${x}/${y}`)
    while (jobs.size >= limit) await Promise.race(jobs)
    const job = mkdir(dir, { recursive: true }).then(() => sharp(px, { raw: { width: S, height: S, channels: 4 } }).webp({ lossless: true, effort: 1 }).toFile(new URL(`${y}.webp`, dir).pathname))
    jobs.add(job); job.finally(() => jobs.delete(job)).catch(() => {})
  }
  function leaf(x, y) {
    const px = Buffer.alloc(S * S * 4); let any = false
    for (let j = 0; j < S; j++) {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y * S + j + .5) / size))), r = K * tOf(lat)
      for (let i = 0; i < S; i++) {
        const k = x * S + i, gx = Math.floor((r * sin[k] + HALF) / 1000), gy = Math.floor((HALF + r * cos[k]) / 1000)
        if (gx < 0 || gy < 0 || gx >= N || gy >= N) continue
        const c = COLOUR[grid[gy * N + gx]]
        if (!c) continue
        const o = (j * S + i) * 4; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255; any = true
      }
    }
    return any ? px : null
  }
  // Each tile is averaged down from its four children, so coarse zooms show partial cover as partial opacity.
  async function build(z, x, y) {
    let px
    if (z === MAXZ) px = leaf(x, y)
    else for (let q = 0; q < 4; q++) {
      const cx = q & 1, cy = q >> 1
      if (z + 1 > 0 && y * 2 + cy >= 2 ** z) continue // southern hemisphere
      const kid = await build(z + 1, x * 2 + cx, y * 2 + cy)
      if (!kid) continue
      px ??= Buffer.alloc(S * S * 4)
      for (let j = 0; j < S / 2; j++) for (let i = 0; i < S / 2; i++) {
        const a = (j * 2 * S + i * 2) * 4, o = ((j + cy * S / 2) * S + i + cx * S / 2) * 4
        let al = 0, r = 0, g = 0, b = 0
        for (const p of [a, a + 4, a + S * 4, a + S * 4 + 4]) { const w = kid[p + 3]; al += w; r += kid[p] * w; g += kid[p + 1] * w; b += kid[p + 2] * w }
        if (al) { px[o] = r / al; px[o + 1] = g / al; px[o + 2] = b / al; px[o + 3] = al / 4 }
      }
    }
    if (px) await save(z, x, y, px)
    return px
  }
  await build(0, 0, 0)
  await Promise.all(jobs)
  const cover = landCover(grid), day = new Date(Date.UTC(+id.slice(0, 4), 0, +id.slice(4))).toISOString().slice(0, 10)
  await rm(new URL(`ims-${id}`, out), { recursive: true, force: true })
  await rename(tmp, new URL(`ims-${id}`, out))
  return { id, day, cover, maxzoom: MAXZ, tiles }
}
export const cleanIms = async (out, id) => { for (const f of await readdir(out)) if (/^(tmp-)?ims-/.test(f) && f !== `ims-${id}`) await rm(new URL(f, out), { recursive: true }) }
