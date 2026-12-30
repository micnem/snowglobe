import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import './style.css'
import { loadManifest, imsTile, base, Frames, NX, type Frame, type Place } from './data'
import { Overlay } from './overlay'
import { Flakes } from './flakes'
import { mapStyle, satUrl } from './style'
import { openPoint } from './point'

maplibregl.setWorkerUrl(workerUrl)
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const box = (id: string) => $<HTMLInputElement>(id)

const PEAKS = [
  { n: 'Matterhorn', c: 'Zermatt, 4478 m', lon: 7.6655, lat: 45.9795, zoom: 13.4, pitch: 70, bearing: 222 },
  { n: 'Eiger, Mönch and Jungfrau', c: 'Grindelwald, 4158 m', lon: 7.985, lat: 46.578, zoom: 12.7, pitch: 70, bearing: 165 },
  { n: 'Piz Bernina', c: 'Engadin, 4048 m', lon: 9.92, lat: 46.395, zoom: 12.9, pitch: 68, bearing: 190 },
  { n: 'Säntis', c: 'Appenzell, 2502 m', lon: 9.345, lat: 47.253, zoom: 13.2, pitch: 68, bearing: 160 },
  { n: 'Aletsch Glacier', c: 'Valais, longest in the Alps', lon: 8.045, lat: 46.46, zoom: 12.2, pitch: 68, bearing: 335 },
  { n: 'Davos', c: 'Graubünden, 1560 m', lon: 9.83, lat: 46.80, zoom: 12.6, pitch: 62, bearing: 40 },
  { n: 'Pilatus', c: 'Lucerne, 2128 m', lon: 8.26, lat: 46.985, zoom: 13, pitch: 66, bearing: 190 },
]

async function start() {
  const m = await loadManifest()
  const nowIndex = Math.max(0, Math.min(m.frames.length - 1, (Date.now() - Date.parse(m.frames[0].time)) / 1.08e7))
  let t = nowIndex, playing = false
  const frames = new Frames(m), overlay = new Overlay(innerWidth < 860 ? 2048 : 4096)
  const [now, first] = await Promise.all([frames.get(0), frames.get(Math.round(t))])

  // Detailed snow tiles are painted in workers from terrain plus depth estimates.
  const depthOf = (f: Frame) => Uint8Array.from({ length: f.px.length / 4 }, (_, i) => f.px[i * 4])
  const pool = [0, 1, 2].map(() => new Worker(new URL('./snow.worker.ts', import.meta.url), { type: 'module' }))
  const jobs = new Map<number, { ok: (b: ImageBitmap) => void; no: (e: Error) => void }>()
  let job = 0, rev = 0, shown = Math.round(t)
  for (const w of pool) {
    w.postMessage({ type: 'init', stations: m.stations, now: depthOf(now), cur: depthOf(first), base: new URL(base, location.href).href, id: m.id, blocks: m.blocks, ims: m.ims })
    w.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); data.bmp ? j?.ok(data.bmp) : j?.no(new Error(data.error)) }
  }
  maplibregl.addProtocol('snow', async ({ url }, ac) => {
    const [z, x, y] = url.split('/').slice(3).map(Number), id = ++job, w = pool[id % pool.length]
    const data = await new Promise<ImageBitmap>((ok, no) => {
      jobs.set(id, { ok, no })
      ac.signal.addEventListener('abort', () => w.postMessage({ type: 'abort', id }))
      w.postMessage({ type: 'tile', id, z, x, y, colour: box('l-depth').checked })
    })
    return { data }
  })

  // Web mercator stops at 85°, but the globe stretches the edge row of each tile to the pole. Paint that row.
  // The tiles are tiny images so they are never shrunk, which would blur the row away.
  maplibregl.addProtocol('pole', async ({ url }) => {
    const [z, , y] = url.split('/').slice(3).map(Number), c = new OffscreenCanvas(8, 8), g = c.getContext('2d')!
    const px = (await frames.get(Math.round(t))).px
    for (const [edge, row, lat] of [[0, 0, 86], [2 ** z - 1, 7, -86]]) if (y === edge) {
      let s = 0; for (let x = 0; x < NX; x++) s += px[((90 - lat) * 4 * NX + x) * 4]
      const d = 4 * (s / NX / 255) ** 2
      g.fillStyle = `rgba(${box('l-depth').checked ? d > .3 ? '130,190,245' : '180,225,248' : '247,251,255'},${Math.min(1, d / .1) * .94})`
      g.fillRect(0, row, 8, 1)
    }
    return { data: c.transferToImageBitmap() }
  })

  const ims = m.ims, charted = new Set(ims?.tiles)
  $('imsrow').hidden = !ims
  maplibregl.addProtocol('ims', async ({ url }) => {
    const tile = url.split('/').slice(3).join('/')
    if (ims && charted.has(tile)) return { data: await imsTile(ims, tile) }
    const blank = new OffscreenCanvas(1, 1); blank.getContext('2d')
    return { data: blank.transferToImageBitmap() }
  })

  const day = new Date(Date.now() - 864e5)
  const iso = () => day.toISOString().slice(0, 10)
  const map = new maplibregl.Map({
    container: 'map', style: mapStyle(overlay.canvas, m.stations, iso()), center: [12, 50], zoom: innerWidth < 860 ? 1.2 : 2.3,
    maxPitch: 80, maxZoom: 17.5, hash: true, attributionControl: { compact: innerWidth < 860 },
  })
  if (import.meta.env.DEV) Object.assign(window, { map })
  const flakes = new Flakes(map, $<HTMLCanvasElement>('flakes'))
  const ready = new Promise<void>(ok => map.once('style.load', () => ok()))

  /** True while the modelled snow is shown, not one of the observed views that replace it. */
  const modelled = () => box('l-cover').checked && !box('l-sat').checked && !box('l-ims').checked
  let drawing = false, again = false
  async function draw() {
    if (drawing) { again = true; return }
    drawing = true
    const i = Math.min(m.frames.length - 2, Math.floor(t))
    try {
      const [a, b] = await Promise.all([frames.get(i), frames.get(i + 1)])
      if (playing && i + 2 < m.frames.length) void frames.get(i + 2).catch(() => {})
      const z = map.getZoom()
      overlay.draw(a, b, t - i, { cover: modelled() ? Math.max(0, Math.min(1, 6 - z)) : 0, fall: +box('l-fall').checked, depth: box('l-depth').checked })
      const src = map.getSource('forecast') as maplibregl.CanvasSource | undefined
      if (src) { src.play(); map.triggerRepaint(); map.once('render', () => { if (!playing) src.pause() }) }
      flakes.setFrame(t - i < .5 ? a : b)
    } catch (e) { console.error(e) }
    drawing = false
    if (again) { again = false; void draw() }
  }
  function repaintSnow() {
    rev++
    for (const s of ['snow', 'pole']) (map.getSource(s) as maplibregl.RasterTileSource).setTiles([`${s}://${rev}/{z}/{x}/{y}`])
  }
  async function settle() { // refresh the detailed tiles once the time stops moving
    const i = Math.round(t)
    if (i === shown) return
    shown = i
    const depth = depthOf(await frames.get(i))
    for (const w of pool) w.postMessage({ type: 'frame', depth })
    repaintSnow()
  }

  const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }), hm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
  let tab = 'now', listKey = ''
  function text() {
    const at = new Date(Date.parse(m.frames[0].time) + t * 1.08e7), h = Math.round((t - nowIndex) * 3), f = m.frames[Math.round(t)]
    $('clock').replaceChildren(h ? `${fmt.format(at)}, ${hm.format(at)}` : 'Now', el('small', h ? `${h > 0 ? 'in' : ''} ${Math.abs(h)} h${h < 0 ? ' ago' : ''}` : `${fmt.format(at)}, ${hm.format(at)}`))
    box('t').value = String(t)
    box('t').setAttribute('aria-valuetext', `${fmt.format(at)} ${hm.format(at)}`)
    $('headline').textContent = `Snow covers ${Math.round(f.cover * 100)}% of northern land`
    $('summary').textContent = `${h > 0 ? 'Forecast: snow' : 'Snow is'} falling in ${f.cities} of the world's towns and cities.`
    list()
  }
  function el(tag: string, txt: string) { const e = document.createElement(tag); e.textContent = txt; return e }
  function list() {
    const key = tab + (tab === 'now' ? Math.round(t) : '')
    if (key === listKey) return
    listKey = key
    const now = m.frames[Math.round(t)].top
    const rows: { p: Place | typeof PEAKS[number]; v: string }[] = tab === 'swiss' ? PEAKS.map(p => ({ p, v: '' })) : tab === 'now' ? now.map(p => ({ p, v: `${cm1(p.v)} cm/h` })) : m.fresh.map(p => ({ p, v: `${Math.round(p.v)} cm` }))
    $('list').replaceChildren(...rows.map(({ p, v }) => {
      const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('span')
      s.append(p.n, el('small', p.c)); b.append(s, el('b', v)); li.append(b)
      b.onclick = () => 'pitch' in p ? go(p.lon, p.lat, p.zoom, p.pitch, p.bearing) : (go(p.lon, p.lat, 9.5, 55, 0), point(p.lon, p.lat, p.n))
      return li
    }))
    $('listnote').textContent = tab === 'swiss' ? 'Real 3D terrain from swisstopo. Drag with the right button to tilt.' : tab === 'now' ? 'Heaviest at the time shown below, assuming 1 mm of water makes 1 cm.' : 'New snow expected, assuming 1 mm of water makes 1 cm.'
  }
  const cm1 = (v: number) => v < 1 ? v.toFixed(1) : v.toFixed(v < 10 ? 1 : 0)
  function go(lon: number, lat: number, zoom: number, pitch: number, bearing: number) {
    map.flyTo({ center: [lon, lat], zoom, pitch, bearing, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 5000 })
  }
  const point = (lon: number, lat: number, name?: string) => openPoint(lon, lat, name, m.stations)

  function legend() {
    const parts: string[] = []
    if (box('l-fall').checked) parts.push('<div><div class="ramp" style="background:linear-gradient(90deg,#ff6b9e55,#ff6b9e,#d90d54)"></div><div class="ends"><span>Light snowfall</span><span>Heavy</span></div></div>')
    if (box('l-sat').checked) parts.push('<div>Satellite: where NASA saw snow that day. Gaps are cloud or polar night.</div>')
    else if (ims && box('l-ims').checked) parts.push(`<div>Snow (white) and ice (blue) on ${fmt.format(new Date(ims.day))}, charted by US analysts from satellite and other data. It covered ${Math.round(ims.cover * 100)}% of northern land. Northern hemisphere only.</div>`)
    else if (modelled() && box('l-depth').checked) parts.push('<div><div class="ramp" style="background:linear-gradient(90deg,#ccedfa,#8cc7f5 20%,#4587e6 45%,#5247bf 70%,#7a218c)"></div><div class="ends"><span>5 cm</span><span>1 m</span><span>4 m</span></div></div>')
    if (map.getZoom() > 8.5) parts.push(`<div>Red figures are measured depths at SLF stations.${modelled() ? ' Snow between them is estimated.' : ''}</div>`)
    $('legend').innerHTML = parts.join('')
  }
  function layers() {
    const sat = box('l-sat').checked
    map.setLayoutProperty('snow', 'visibility', modelled() ? 'visible' : 'none')
    map.setLayoutProperty('sat', 'visibility', sat ? 'visible' : 'none')
    map.setLayoutProperty('pole', 'visibility', modelled() ? 'visible' : 'none')
    map.setLayoutProperty('ims', 'visibility', box('l-ims').checked ? 'visible' : 'none')
    flakes.on = box('l-fall').checked
    $('satday').hidden = !sat
    $('sdate').textContent = fmt.format(day)
    legend(); void draw()
  }

  // Controls
  const t0 = Date.parse(m.frames[0].time), span = (m.frames.length - 1) * 1.08e7, mid = new Date(t0)
  mid.setHours(24, 0, 0, 0)
  for (; +mid < t0 + span; mid.setDate(mid.getDate() + 1)) {
    const e = el('span', mid.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }))
    e.style.left = `${(+mid - t0) / span * 100}%`; $('days').append(e)
  }
  box('t').max = String(m.frames.length - 1)
  let wait = 0
  const moved = () => { text(); void draw(); clearTimeout(wait); wait = window.setTimeout(settle, 350) }
  box('t').oninput = () => { play(false); t = +box('t').value; moved() }
  let prev = 0
  function play(on: boolean) {
    if (on === playing) return
    playing = on
    $('play').setAttribute('aria-label', on ? 'Pause forecast' : 'Play forecast')
    $('play').querySelector('path')!.setAttribute('d', on ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4v16l13-8z')
    if (on) { if (t >= m.frames.length - 1.01) t = 0; prev = performance.now(); requestAnimationFrame(run) }
  }
  function run(n: number) {
    if (!playing) return
    if (!drawing) t = Math.min(m.frames.length - 1, t + Math.min(.1, (n - prev) / 1000) * 1.6)
    prev = n
    if (t >= m.frames.length - 1) play(false)
    moved(); if (playing) requestAnimationFrame(run)
  }
  $('play').onclick = () => play(!playing)
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-list]')) b.onclick = () => {
    tab = b.dataset.list!
    document.querySelectorAll('[data-list]').forEach(x => x.setAttribute('aria-pressed', String(x === b)))
    list()
  }
  const shift = (d: number) => {
    const n = new Date(+day + d * 864e5); if (+n > Date.now()) return
    day.setTime(+n); (map.getSource('sat') as maplibregl.RasterTileSource).setTiles([satUrl(iso())]); layers()
  }
  $('sprev').onclick = () => shift(-1); $('snext').onclick = () => shift(1)
  let typed = 0
  box('q').oninput = () => { clearTimeout(typed); typed = window.setTimeout(find, 250) }
  $('search').onsubmit = e => { e.preventDefault(); $('results').querySelector('button')?.click() }
  async function find() {
    const q = box('q').value.trim(), ul = $('results')
    if (q.length < 2) { ul.hidden = true; return }
    let hits: { name: string; admin1?: string; country?: string; longitude: number; latitude: number }[] | null = null
    try { hits = (await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&name=${encodeURIComponent(q)}`)).json()).results ?? [] } catch { /* shown below */ }
    if (q !== box('q').value.trim()) return
    ul.hidden = false
    ul.replaceChildren(...(hits?.length ? hits.map(h => {
      const li = document.createElement('li'), b = document.createElement('button')
      b.type = 'button'; b.append(h.name + ' ', el('small', [h.admin1, h.country].filter(Boolean).join(', ')))
      b.onclick = () => { ul.hidden = true; box('q').value = h.name; go(h.longitude, h.latitude, 11, 60, 0); point(h.longitude, h.latitude, h.name) }
      li.append(b); return li
    }) : [el('li', hits ? 'No place with that name.' : 'Search is unavailable right now.')]))
  }
  text()

  await ready
  const relief = () => { // 3D terrain only matters, and only costs anything, when close
    const near = map.getZoom() > 7.5
    if (near !== !!map.getTerrain()) { map.setTerrain(near ? { source: 'dem', exaggeration: 1 } : null); legend() }
  }
  let lastCover = -1
  map.on('zoom', () => {
    relief()
    const c = Math.max(0, Math.min(1, 6 - map.getZoom()))
    if (c !== lastCover) { lastCover = c; void draw() }
  })
  map.on('zoomend', legend)
  map.on('click', e => { $('results').hidden = true; point(e.lngLat.wrap().lng, e.lngLat.lat) })
  for (const id of ['l-fall', 'l-cover']) box(id).onchange = layers
  for (const [id, other] of [['l-ims', 'l-sat'], ['l-sat', 'l-ims']]) box(id).onchange = () => { box(other).checked = false; layers() }
  box('l-depth').onchange = () => { layers(); repaintSnow() }
  layers(); relief(); void draw()
}
start().catch(e => { console.error(e); $('summary').textContent = e.message })
