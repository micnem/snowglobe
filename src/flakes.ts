import type { Map as GLMap } from 'maplibre-gl'
import { cell, rateOf, NX, NY, type Frame } from './data'

type P = { lon: number; lat: number; age: number; life: number; r: number }
type F = { x: number; y: number; z: number; w: number }

/** Snowflakes: drifting with the wind over snowing regions when far out, falling through the scene when close. */
export class Flakes {
  on = true
  private g: CanvasRenderingContext2D
  private ps: P[] = []
  private near: F[] = []
  private spots: number[] = []
  private frame?: Frame
  private last = 0
  private still = matchMedia('(prefers-reduced-motion: reduce)').matches
  constructor(private map: GLMap, el: HTMLCanvasElement) {
    this.g = el.getContext('2d')!
    const fit = () => { const d = Math.min(2, devicePixelRatio); el.width = innerWidth * d; el.height = innerHeight * d; this.g.setTransform(d, 0, 0, d, 0, 0) }
    addEventListener('resize', fit); fit()
    map.on('moveend', () => this.scan())
    requestAnimationFrame(t => this.tick(t))
  }
  setFrame(f: Frame) { if (f !== this.frame) { this.frame = f; this.scan() } }

  private visible(lon: number, lat: number) {
    const c = this.map.getCenter(), R = Math.PI / 180, z = this.map.getZoom()
    const cos = Math.sin(lat * R) * Math.sin(c.lat * R) + Math.cos(lat * R) * Math.cos(c.lat * R) * Math.cos((lon - c.lng) * R)
    const r = 512 * 2 ** z / (2 * Math.PI) / Math.cos(c.lat * R)
    return cos > r / (r + 1.5 * innerHeight) + .02
  }
  /** Lists forecast cells with snowfall that are on screen. */
  private scan() {
    this.spots = []
    if (!this.frame || this.map.getZoom() > 9.5) return
    const px = this.frame.px, all: number[] = []
    for (let k = 0; k < NX * NY; k++) if (px[k * 4 + 1] > 32) all.push(k)
    const keep = Math.max(1, all.length / 9000)
    for (let i = Math.random() * keep; i < all.length; i += this.map.getZoom() < 4 ? keep : 1) {
      const k = all[Math.floor(i)], lon = (k % NX) / 4 - 180, lat = 90 - Math.floor(k / NX) / 4
      if (Math.abs(lat) > 84 || Math.random() > Math.cos(lat * Math.PI / 180) || !this.visible(lon, lat)) continue
      const p = this.map.project([lon, lat])
      if (p.x > -60 && p.y > -60 && p.x < innerWidth + 60 && p.y < innerHeight + 60) this.spots.push(k)
    }
  }
  private tick(t: number) {
    const dt = Math.min(.05, (t - this.last) / 1000); this.last = t
    this.g.clearRect(0, 0, innerWidth, innerHeight)
    if (this.on && this.frame) this.map.getZoom() > 9 ? this.fall(this.still ? 0 : dt) : this.drift(this.still ? 0 : dt)
    requestAnimationFrame(n => this.tick(n))
  }
  private wind(lon: number, lat: number) {
    const x = Math.floor((lon + 180) * 2) % 720, y = Math.floor((90 - lat) * 2), o = (y * 720 + (x + 720) % 720) * 4, w = this.frame!.wind
    return [(w[o] - 128) / 3, (w[o + 1] - 128) / 3]
  }
  private drift(dt: number) {
    const { g, map, ps, spots } = this, z = map.getZoom()
    const want = Math.min(innerWidth < 860 ? 700 : 1800, spots.length * 8), deg = 360 / (512 * 2 ** z)
    if (ps.length > want) ps.length = want
    while (ps.length < want) ps.push({ lon: 0, lat: 0, age: 9, life: 0, r: 1 })
    g.fillStyle = '#fff'
    for (const p of ps) {
      p.age += dt
      if (p.age > p.life) {
        const k = spots[Math.floor(Math.random() * spots.length)]
        p.lon = (k % NX + Math.random() - .5) / 4 - 180; p.lat = 90 - (Math.floor(k / NX) + Math.random() - .5) / 4
        p.life = 1.5 + Math.random() * 3; p.age = this.still ? p.life / 2 : 0; p.r = .7 + Math.random() * 1.1
      }
      if (!this.visible(p.lon, p.lat)) continue
      const [u, v] = this.wind(p.lon, p.lat), cos = Math.cos(p.lat * Math.PI / 180)
      p.lon += u * deg * dt * 2 / Math.max(.2, cos); p.lat += v * deg * dt * 2
      if (Math.abs(p.lat) > 85) { p.age = 99; continue }
      const s = map.project([p.lon, p.lat])
      g.globalAlpha = Math.sin(Math.PI * Math.min(1, p.age / p.life))
      g.beginPath(); g.arc(s.x, s.y, p.r, 0, 7); g.fill()
    }
    g.globalAlpha = 1
  }
  private fall(dt: number) {
    const c = this.map.getCenter(), rate = rateOf(this.frame!.px[cell(c.lng, c.lat) * 4 + 1])
    const want = rate < .05 ? 0 : Math.min(900, 120 + rate * 350), { g, near } = this, W = innerWidth, H = innerHeight
    if (near.length > want) near.length = want
    while (near.length < want) near.push({ x: Math.random() * W, y: Math.random() * H, z: Math.random(), w: Math.random() * 6 })
    if (!near.length) return
    const [u, v] = this.wind(c.lng, c.lat), b = this.map.getBearing() * Math.PI / 180, side = u * Math.cos(b) - v * Math.sin(b)
    g.fillStyle = '#fff'
    for (const f of near) {
      const k = .3 + f.z * f.z; f.w += dt * 1.6
      f.x = (f.x + (side * 14 + Math.sin(f.w) * 18) * k * dt + W) % W; f.y = (f.y + 130 * k * dt) % H
      g.globalAlpha = .35 + .5 * f.z; g.beginPath(); g.arc(f.x, f.y, .7 + f.z * f.z * 2.6, 0, 7); g.fill()
    }
    g.globalAlpha = 1
  }
}
