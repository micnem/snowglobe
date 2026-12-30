// Compares the terrain tiles used by the map with original swissALTI3D files from swisstopo.
import { fromUrl } from 'geotiff'
import proj4 from 'proj4'
import sharp from 'sharp'
proj4.defs('LV95', '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs')
const spots = { Matterhorn: [7.6585, 45.9764], Zermatt: [7.7480, 46.0207], Eiger: [8.0053, 46.5776], Davos: [9.8360, 46.8027], Säntis: [9.3433, 47.2494], Bern: [7.4474, 46.9480] }
const Z = 16
const rows = await Promise.all(Object.entries(spots).map(async ([name, [lon, lat]]) => {
  const [e, n] = proj4('EPSG:4326', 'LV95', [lon, lat])
  const id = `${Math.floor(e / 1000)}-${Math.floor(n / 1000)}`
  const stac = await (await fetch(`https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items?bbox=${lon - 1e-4},${lat - 1e-4},${lon + 1e-4},${lat + 1e-4}`)).json()
  const item = stac.features.filter(f => f.id.endsWith(id)).sort((a, b) => a.id < b.id ? 1 : -1)[0]
  const asset = Object.values(item.assets).find(a => a.href.endsWith('_2_2056_5728.tif'))
  const img = await (await fromUrl(asset.href)).getImage()
  const [ox, oy] = img.getOrigin(), raster = (await img.readRasters())[0], w = img.getWidth()
  const N = 2 ** Z, fx = (lon + 180) / 360 * N, fy = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N
  const tx = Math.floor(fx), ty = Math.floor(fy)
  const { data, info } = await sharp(Buffer.from(await (await fetch(`https://tiles.mapterhorn.com/${Z}/${tx}/${ty}.webp`)).arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const diffs = []
  for (let py = 4; py < 512; py += 24) for (let px = 4; px < 512; px += 24) {
    const lo = (tx + (px + .5) / 512) / N * 360 - 180, la = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + (py + .5) / 512) / N))) * 180 / Math.PI
    const [E, Nn] = proj4('EPSG:4326', 'LV95', [lo, la]), cx = Math.floor((E - ox) / 2), cy = Math.floor((oy - Nn) / 2)
    if (cx < 0 || cy < 0 || cx >= w || cy >= img.getHeight()) continue
    const h = raster[cy * w + cx]; if (h < 0) continue
    const o = (py * info.width + px) * 3
    diffs.push(Math.abs(data[o] * 256 + data[o + 1] + data[o + 2] / 256 - 32768 - h))
  }
  diffs.sort((a, b) => a - b)
  return { name, source: item.id, points: diffs.length, 'median diff m': +diffs[diffs.length >> 1]?.toFixed(2), 'p90 diff m': +diffs[Math.floor(diffs.length * .9)]?.toFixed(2) }
}))
console.table(rows)
