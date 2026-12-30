import type { Station } from './data'
const $ = (id: string) => document.getElementById(id)!
let turn = 0
$('close').onclick = () => { turn++; $('point').hidden = true }
const cm = (v: number) => v > 0 && v < 10 ? v.toFixed(1) : String(Math.round(v))

/** Shows the local forecast for one spot, plus the closest Swiss snow station when there is one. */
export async function openPoint(lon: number, lat: number, name: string | undefined, stations: Station[]) {
  const mine = ++turn, where = `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(2)}°${lon < 0 ? 'W' : 'E'}`
  $('point').hidden = false
  $('pname').textContent = name ?? where
  $('pmeta').textContent = 'Loading the local forecast…'
  $('pbody').replaceChildren()
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m&hourly=snowfall,snow_depth&forecast_hours=72&timezone=auto`)
    if (!r.ok) throw new Error(String(r.status))
    const d = await r.json()
    if (mine !== turn) return
    const fall = (d.hourly.snowfall as (number | null)[]).map(v => v ?? 0), depth = d.hourly.snow_depth[0] as number | null
    const sum = fall.reduce((a, b) => a + b, 0), top = Math.max(1, ...fall)
    $('pmeta').textContent = `${name ? where + ', ' : ''}${Math.round(d.elevation)} m above sea level`
    const days = [0, 24, 48].map(i => new Date(d.hourly.time[i] + 'Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }))
    $('pbody').innerHTML = `<div class="figs"><div><b>${depth == null ? '–' : cm(depth * 100) + ' cm'}</b>on the ground</div><div><b>${cm(sum)} cm</b>new in 3 days</div><div><b>${Math.round(d.current.temperature_2m)}°C</b>right now</div></div>
      ${sum ? `<div class="hours" role="img" aria-label="Hourly snowfall, peaking at ${cm(top)} centimetres an hour">${fall.map(v => `<i style="height:${v / top * 100}%"></i>`).join('')}</div><div class="days">${days.map(x => `<span>${x}</span>`).join('')}</div>` : '<p>No snow expected in the next three days.</p>'}`
  } catch {
    if (mine !== turn) return
    $('pmeta').textContent = 'The local forecast is unavailable right now.'
  }
  const near = stations.map(s => ({ s, km: Math.hypot((s.lon - lon) * 111.3 * Math.cos(lat * Math.PI / 180), (s.lat - lat) * 111.3) })).sort((a, b) => a.km - b.km)[0]
  if (near && near.km < 30) {
    const p = document.createElement('p'); p.className = 'st'
    p.textContent = `${near.s.hs} cm measured at ${near.s.name}, ${near.s.z} m, ${near.km < 1 ? 'less than 1' : Math.round(near.km)} km away.`
    $('pbody').append(p)
  }
}
