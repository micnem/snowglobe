# Snowglobe

A 3D globe showing where it is snowing, where snow lies, and the next three days.

```
npm install
npm run data   # downloads the newest forecast and station readings (under a minute)
npm run dev
```

`npm run data` must run again to stay current. NOAA publishes a run every 6 hours and SLF readings change every 30 minutes, so an hourly schedule is sensible. It only writes static files to `public/data`, so the built site needs no server. A refresh with a new IMS chart briefly needs about 3 GB of memory; it is skipped when the chart has not changed.

## Publishing

`.github/workflows/publish.yml` refreshes the data and publishes to GitHub Pages every hour and on each push to `main`. In the repository settings, set Pages > Source to "GitHub Actions". If a refresh fails, the last good version stays online. GitHub pauses scheduled runs after 60 days without a commit; re-enable them from the Actions tab.

## Data

| What | Source |
| --- | --- |
| Snow depth | ECMWF IFS (9 km, world) and DWD ICON (7 km, Europe), from Open-Meteo's public archive, CC BY 4.0. NOAA GFS for snow on sea ice |
| Snowfall, wind, temperature | NOAA GFS, 0.25°, every 3 h |
| Measured depth in Switzerland | SLF (IMIS and study plots) |
| 3D terrain | Mapterhorn tiles. In Switzerland these match swissALTI3D: `npm run check:terrain` compares them with the original files |
| Swiss imagery | swisstopo SWISSIMAGE |
| World imagery | EOX Sentinel-2 cloudless 2016 |
| Observed snow and sea ice | US National Ice Center IMS chart, 1 km, daily, northern hemisphere, usually one or two days old (via NSIDC) |
| Satellite snow | NASA GIBS, VIIRS NOAA-20 |
| Click forecast and search | Open-Meteo (its free service is for non-commercial use) |
| Labels and lifts | OpenFreeMap, OpenStreetMap |

## How the detailed snow is made

From zoom 5, `src/snow.worker.ts` paints snow on each terrain tile. In Switzerland, depth comes from a local fit of station depth against height (`src/snowmodel.ts`). Elsewhere, model depth is adjusted from the model's ground height to the real one. The IMS chart then thins out light snow where it saw bare ground, and adds a dusting where it saw snow the model lacks.

Checked on 23 and 26 December 2026 against about 775 automatic mountain stations in the western US, the mean error was 14 to 15 cm, against 27 to 33 cm with GFS alone. Around US towns above 600 m it was about 1.5 cm worse than GFS, usually too deep. At Swiss stations, without using their readings, it was 28 cm against 36 cm. The height adjustment was tuned on half of the US and world stations, so those figures are slightly flattering.

Cliffs shed snow and thin snow fades first on sunny slopes. It is an estimate, not a measurement, and must not be used to judge avalanche danger.
