# Snowglobe

A 3D globe showing where it is snowing, where snow lies, and the next three days.

```
npm install
npm run data   # downloads the newest forecast and station readings (under a minute)
npm run dev
```

`npm run data` must run again to stay current. NOAA publishes a run every 6 hours and SLF readings change every 30 minutes, so an hourly schedule is sensible. It only writes static files to `public/data`, so the built site needs no server. Building a new IMS chart briefly needs about 2 GB of memory; it is skipped when the chart has not changed.

## Publishing

`.github/workflows/publish.yml` refreshes the data and publishes to GitHub Pages every hour and on each push to `main`. In the repository settings, set Pages > Source to "GitHub Actions". If a refresh fails, the last good version stays online. GitHub pauses scheduled runs after 60 days without a commit; re-enable them from the Actions tab.

## Data

| What | Source |
| --- | --- |
| Snow depth, snowfall, wind, temperature | NOAA GFS, 0.25°, every 3 h |
| Measured depth in Switzerland | SLF (IMIS and study plots) |
| 3D terrain | Mapterhorn tiles. In Switzerland these match swissALTI3D: `npm run check:terrain` compares them with the original files |
| Swiss imagery | swisstopo SWISSIMAGE |
| World imagery | EOX Sentinel-2 cloudless 2016 |
| Observed snow and sea ice | US National Ice Center IMS chart, 1 km, daily, northern hemisphere, usually one or two days old (via NSIDC) |
| Satellite snow | NASA GIBS, VIIRS NOAA-20 |
| Click forecast and search | Open-Meteo (its free service is for non-commercial use) |
| Labels and lifts | OpenFreeMap, OpenStreetMap |

## How the detailed snow is made

From zoom 5, `src/snow.worker.ts` paints snow on each terrain tile. In Switzerland, depth comes from a local fit of station depth against height (`src/snowmodel.ts`). Elsewhere the forecast depth is adjusted for the real height of the ground. Cliffs shed snow and thin snow fades first on sunny slopes. It is an estimate, not a measurement, and must not be used to judge avalanche danger.
