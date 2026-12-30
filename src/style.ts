import type { StyleSpecification, SourceSpecification, ExpressionSpecification } from 'maplibre-gl'
import type { Station } from './data'

const name: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name']]
const halo = { 'text-color': '#fff', 'text-halo-color': '#1c2744', 'text-halo-width': 1.4 }
export const satUrl = (day: string) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_NDSI_Snow_Cover/default/${day}/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png`

export const mapStyle = (canvas: HTMLCanvasElement, stations: Station[], day: string): StyleSpecification => ({
  version: 8,
  projection: { type: 'globe' },
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    world: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14, attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX (Copernicus data 2016)' },
    swiss: { type: 'raster', tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'], tileSize: 256, minzoom: 9, maxzoom: 19, bounds: [5.95, 45.81, 10.5, 47.81], attribution: '<a href="https://www.swisstopo.admin.ch">©swisstopo</a> (imagery, swissALTI3D)' },
    dem: { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], encoding: 'terrarium', tileSize: 512, maxzoom: 17, attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>' },
    forecast: { type: 'canvas', canvas: canvas as unknown as string, animate: false, coordinates: [[-180, 85.0511], [180, 85.0511], [180, -85.0511], [-180, -85.0511]] } as unknown as SourceSpecification,
    snow: { type: 'raster', tiles: ['snow://0/{z}/{x}/{y}'], tileSize: 512, minzoom: 5, maxzoom: 17, attribution: 'Snow: NOAA, ECMWF and DWD via <a href="https://open-meteo.com">Open-Meteo</a>, <a href="https://www.slf.ch">SLF</a>' },
    pole: { type: 'raster', tiles: ['pole://0/{z}/{x}/{y}'], tileSize: 128, maxzoom: 5 },
    sat: { type: 'raster', tiles: [satUrl(day)], tileSize: 256, maxzoom: 8, attribution: 'NASA GIBS' },
    ims: { type: 'raster', tiles: ['ims://0/{z}/{x}/{y}'], tileSize: 512, maxzoom: 6, bounds: [-180, 0, 180, 85.0511], attribution: '<a href="https://usicecenter.gov/Products/ImsHome">IMS: US National Ice Center</a>' },
    osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    stations: { type: 'geojson', data: { type: 'FeatureCollection', features: stations.map(s => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { t: `${s.hs} cm` } })) } },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#16233f' } },
    { id: 'world', type: 'raster', source: 'world', paint: { 'raster-saturation': -.45, 'raster-brightness-max': ['interpolate', ['linear'], ['zoom'], 2, .62, 9, .8] } },
    { id: 'swiss', type: 'raster', source: 'swiss', minzoom: 10, paint: { 'raster-saturation': -.35, 'raster-brightness-max': .85, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 11, 1] } },
    { id: 'snow', type: 'raster', source: 'snow', minzoom: 5, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5.1, 0, 5.8, 1], 'raster-fade-duration': 200 } },
    { id: 'pole', type: 'raster', source: 'pole', maxzoom: 6, paint: { 'raster-fade-duration': 0 } },
    { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' }, paint: { 'raster-opacity': .9 } },
    { id: 'ims', type: 'raster', source: 'ims', layout: { visibility: 'none' }, paint: { 'raster-opacity': .94 } },
    { id: 'forecast', type: 'raster', source: 'forecast', paint: { 'raster-fade-duration': 0, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 6.5, 1, 9, .35, 12, 0] } },
    { id: 'border', type: 'line', source: 'osm', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#1c2744', 'line-opacity': .55, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, .5, 8, 1.6] } },
    { id: 'lifts', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 11, filter: ['==', ['get', 'class'], 'aerialway'], paint: { 'line-color': '#d9163a', 'line-width': 1.6 } },
    { id: 'peaks', type: 'symbol', source: 'osm', 'source-layer': 'mountain_peak', minzoom: 10.5, filter: ['all', ['has', 'name'], ['has', 'ele']], layout: { 'text-field': ['format', name, {}, '\n', {}, ['concat', ['to-string', ['get', 'ele']], ' m'], { 'font-scale': .8 }], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'ele'], 0]], 'text-padding': 14 }, paint: halo },
    { id: 'stations', type: 'symbol', source: 'stations', minzoom: 8.5, layout: { 'text-field': ['get', 't'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-padding': 6 }, paint: { 'text-color': '#d9163a', 'text-halo-color': '#fff', 'text-halo-width': 2.5 } },
    { id: 'towns', type: 'symbol', source: 'osm', 'source-layer': 'place', minzoom: 3.5, filter: ['match', ['get', 'class'], ['city', 'town', 'village'], true, false], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': ['match', ['get', 'class'], 'city', 15, 13], 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99], 'text-padding': 8 }, paint: halo },
    { id: 'countries', type: 'symbol', source: 'osm', 'source-layer': 'place', maxzoom: 6, filter: ['all', ['==', ['get', 'class'], 'country'], ['<=', ['coalesce', ['get', 'rank'], 9], 3]], layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-max-width': 7 }, paint: halo },
  ],
})
