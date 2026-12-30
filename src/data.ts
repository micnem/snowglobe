export type Place = { n: string; c: string; lon: number; lat: number; v: number }
export type Station = { name: string; lon: number; lat: number; z: number; hs: number; ta: number | null; at: string }
export type FrameInfo = { f: number; time: string; cover: number; falling: number; cities: number; top: Place[] }
export type Manifest = { id: string; run: string; frames: FrameInfo[]; fresh: Place[]; stations: Station[]; ims: Ims | null }
/** Observed snow and ice chart: its day, share of northern land under snow, and the tiles that exist. */
export type Ims = { id: string; day: string; cover: number; maxzoom: number; tiles: string[] }
/** px: depth, snowfall rate and temperature bytes (RGBA, 1440x721). wind: u and v bytes (RGBA, 720x361). */
export type Frame = { bmp: ImageBitmap; px: Uint8ClampedArray; wind: Uint8ClampedArray }

export const NX = 1440, NY = 721
const base = `${import.meta.env.BASE_URL}data/`
export const loadManifest = async (): Promise<Manifest> => {
  const r = await fetch(`${base}manifest.json`, { cache: 'no-cache' })
  if (!r.ok || !r.headers.get('content-type')?.includes('json')) throw new Error('No forecast data yet. Run "npm run data" first.')
  return r.json()
}

export const imsTile = async (ims: Ims, tile: string) => {
  const r = await fetch(`${base}ims-${ims.id}/${tile}.webp`)
  if (!r.ok) throw new Error(`IMS ${r.status}`)
  return createImageBitmap(await r.blob())
}

async function image(name: string) {
  const r = await fetch(base + name)
  if (!r.ok) throw new Error(`${name}: ${r.status}`)
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true })!
  c.drawImage(bmp, 0, 0)
  return { bmp, px: c.getImageData(0, 0, bmp.width, bmp.height).data }
}

export const loadOro = async (id: string) => (await image(`oro-${id}.png`)).px

/** Loads forecast frames on demand and keeps only the most recently used ones in memory. */
export class Frames {
  private cache = new Map<number, Promise<Frame>>()
  constructor(private m: Manifest, private keep = 6) {}
  get(i: number): Promise<Frame> {
    let p = this.cache.get(i)
    if (p) this.cache.delete(i)
    else {
      const f = this.m.frames[i].f
      p = Promise.all([image(`f-${this.m.id}-${f}.png`), image(`w-${this.m.id}-${f}.png`)]).then(([a, w]) => ({ ...a, wind: w.px }))
      p.catch(() => this.cache.delete(i))
    }
    this.cache.set(i, p)
    if (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value!)
    return p
  }
}

export const cell = (lon: number, lat: number) =>
  Math.min(NY - 1, Math.max(0, Math.round((90 - lat) * 4))) * NX + ((Math.round((lon + 180) * 4) % NX) + NX) % NX
export const rateOf = (b: number) => 6 * (b / 255) ** 2
