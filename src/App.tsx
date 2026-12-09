import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import maplibregl, { Map as MapLibreMap, GeoJSONSource, LngLatBounds } from 'maplibre-gl'
import {
  Search, MapPin, LocateFixed, Layers, SlidersHorizontal, X, Compass,
  Trees, Utensils, Beer, Landmark, Mountain, ShoppingBag, Building2,
  Church, TrainFront, Heart, ExternalLink, LoaderCircle, Sparkles,
  ChevronDown, Menu, Info
} from 'lucide-react'

type Category = {
  id: string
  label: string
  icon: typeof Trees
  color: string
  filters: string[]
}
type Place = {
  id: string
  name: string
  category: string
  lat: number
  lon: number
  address?: string
  website?: string
  openingHours?: string
  tags: Record<string, string>
}
const CATEGORIES: Category[] = [
  { id: 'all', label: 'All places', icon: Compass, color: '#8b9b91', filters: [] },
  { id: 'nature', label: 'Nature', icon: Trees, color: '#55a878', filters: ['leisure=park','leisure=garden','leisure=nature_reserve','natural=water','tourism=camp_site','leisure=playground'] },
  { id: 'food', label: 'Food & cafés', icon: Utensils, color: '#e6a65b', filters: ['amenity=restaurant','amenity=cafe','amenity=fast_food','amenity=food_court','shop=bakery'] },
  { id: 'nightlife', label: 'Bars & nightlife', icon: Beer, color: '#b58be0', filters: ['amenity=bar','amenity=pub','amenity=nightclub','craft=brewery'] },
  { id: 'heritage', label: 'Culture & heritage', icon: Landmark, color: '#d6a65c', filters: ['tourism=museum','tourism=attraction','historic=castle','historic=monument','historic=ruins','amenity=place_of_worship'] },
  { id: 'adventure', label: 'Adventure', icon: Mountain, color: '#6ba9d8', filters: ['tourism=viewpoint','tourism=alpine_hut','sport=climbing','leisure=marina'] },
  { id: 'shopping', label: 'Shopping', icon: ShoppingBag, color: '#df8e9e', filters: ['shop=mall','shop=department_store','shop=supermarket','amenity=marketplace'] },
  { id: 'services', label: 'Services', icon: Building2, color: '#7fa4b9', filters: ['amenity=hospital','amenity=library','amenity=cinema','amenity=theatre'] },
  { id: 'worship', label: 'Places of worship', icon: Church, color: '#c69b70', filters: ['amenity=place_of_worship'] },
  { id: 'transport', label: 'Transport', icon: TrainFront, color: '#83a6a0', filters: ['railway=station','public_transport=station','aeroway=aerodrome'] }
]
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
]
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'
const MIN_ZOOM = 10
const MAX_QUERY_AREA_KM2 = 10000
const REQUEST_TIMEOUT_MS = 20000

class OverpassError extends Error {
  retryAfterMs?: number

  constructor(message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'OverpassError'
    this.retryAfterMs = retryAfterMs
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function retryAfter(response: Response) {
  const value = response.headers.get('Retry-After')
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(seconds * 1000, 5000))
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, Math.min(date - Date.now(), 5000))
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Request was cancelled', 'AbortError'))
      return
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new DOMException('Request was cancelled', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function requestOverpass(query: string, signal: AbortSignal) {
  const failures: string[] = []
  for (let index = 0; index < OVERPASS.length; index += 1) {
    if (signal.aborted) throw new DOMException('Request was cancelled', 'AbortError')
    let retryDelay: number | undefined
    const endpointController = new AbortController()
    const abortEndpoint = () => endpointController.abort()
    signal.addEventListener('abort', abortEndpoint, { once: true })
    const timeout = window.setTimeout(() => endpointController.abort(), REQUEST_TIMEOUT_MS)
    try {
      const response = await fetch(OVERPASS[index], {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: endpointController.signal
      })
      const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? ''
      if (!response.ok) {
        const statusMessage = response.status === 429
          ? 'Overpass rate limit reached (HTTP 429)'
          : response.status >= 500
            ? `Overpass server error (HTTP ${response.status})`
            : `Overpass request failed (HTTP ${response.status})`
        await response.text()
        throw new OverpassError(statusMessage, retryAfter(response))
      }
      if (!contentType.includes('application/json') && !contentType.includes('+json')) {
        const body = await response.text()
        const isXml = contentType.includes('xml') || /^\s*</.test(body)
        throw new OverpassError(isXml
          ? `Overpass returned an XML error response instead of JSON (HTTP ${response.status})`
          : `Overpass returned an unexpected response type: ${contentType || 'unknown'} (HTTP ${response.status})`)
      }
      const body = await response.text()
      let data: unknown
      try {
        data = JSON.parse(body)
      } catch {
        throw new OverpassError('Overpass returned malformed JSON. Please try again.')
      }
      return parsePlaces(data)
    } catch (error) {
      if (signal.aborted) throw new DOMException('Request was cancelled', 'AbortError')
      const failure = endpointController.signal.aborted
        ? new OverpassError('Request timed out after 20 seconds')
        : error instanceof TypeError
          ? new OverpassError('Network request failed (connection or browser cross-origin restriction)')
          : error
      retryDelay = failure instanceof OverpassError ? failure.retryAfterMs : undefined
      failures.push(`${new URL(OVERPASS[index]).hostname}: ${failure instanceof Error ? failure.message : 'unknown error'}`)
    } finally {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abortEndpoint)
    }
    if (index < OVERPASS.length - 1) {
      await wait(retryDelay ?? 500 * (index + 1), signal)
    }
  }
  throw new OverpassError(`All Overpass endpoints failed: ${failures.join('; ')}`)
}

function categoryFor(tags: Record<string,string>) {
  if (tags.amenity === 'place_of_worship') return 'worship'
  for (const c of CATEGORIES.slice(1)) {
    if (c.filters.some(f => {
      const [k,v] = f.split('=')
      return tags[k] === v
    })) return c.id
  }
  return 'other'
}
function displayCategory(id: string) {
  return CATEGORIES.find(c => c.id === id)?.label ?? 'Place'
}
function featureCollection(places: Place[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: places.map(p => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { id: p.id, name: p.name, category: p.category }
    }))
  }
}
function makeQuery(bounds: LngLatBounds, category: Category) {
  const s = bounds.getSouth(), w = bounds.getWest(), n = bounds.getNorth(), e = bounds.getEast()
  const bbox = `${s},${w},${n},${e}`
  const filters = category.id === 'all'
    ? CATEGORIES.slice(1).flatMap(c => c.filters)
    : category.filters
  const clauses = [...new Set(filters)].map(f => {
    const [k,v] = f.split('=')
    return `nwr["${k}"="${v}"](${bbox});`
  }).join('')
  return `[out:json][timeout:20];(${clauses});out center tags;`
}
function parsePlaces(data: unknown): Place[] {
  if (!isRecord(data) || !Array.isArray(data.elements)) {
    throw new OverpassError('Overpass returned an invalid response: expected an elements list.')
  }
  const seen = new Set<string>()
  const out: Place[] = []
  for (const element of data.elements) {
    if (!isRecord(element) || (typeof element.id !== 'number' && typeof element.id !== 'string')) continue
    const tags = isRecord(element.tags)
      ? Object.fromEntries(Object.entries(element.tags).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
    const center = isRecord(element.center) ? element.center : {}
    const lat = typeof element.lat === 'number' ? element.lat : center.lat
    const lon = typeof element.lon === 'number' ? element.lon : center.lon
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const id = `${String(element.type ?? 'element')}/${element.id}`
    if (seen.has(id)) continue
    seen.add(id)
    const category = categoryFor(tags)
    out.push({
      id, name: tags.name || tags['name:en'] || tags.brand || tags.operator || 'Unnamed place',
      category, lat, lon,
      address: [tags['addr:housenumber'], tags['addr:street'], tags['addr:city']].filter(Boolean).join(' '),
      website: tags.website || tags['contact:website'],
      openingHours: tags.opening_hours,
      tags
    })
  }
  return out
}

export default function App() {
  const mapContainer = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const requestRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const cacheRef = useRef(new Map<string, Place[]>())
  const [activeCategory, setActiveCategory] = useState('all')
  const [places, setPlaces] = useState<Place[]>([])
  const [selected, setSelected] = useState<Place | null>(null)
  const [query, setQuery] = useState('')
  const [locationLabel, setLocationLabel] = useState('Explore the world')
  const [loading, setLoading] = useState(false)
  const [emptyMessage, setEmptyMessage] = useState('Search for a city or zoom in to discover places')
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [mapStyle, setMapStyle] = useState<'street'|'satellite'>('street')
  const [saved, setSaved] = useState<string[]>([])
  const category = useMemo(() => CATEGORIES.find(c => c.id === activeCategory)!, [activeCategory])

  const cancelRequest = useCallback(() => {
    requestRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setLoading(false)
  }, [])

  const loadPlaces = useCallback(async (map: MapLibreMap, cat: Category) => {
    const requestId = ++requestRef.current
    abortRef.current?.abort()
    abortRef.current = null
    const zoom = map.getZoom()
    if (zoom < MIN_ZOOM) {
      setPlaces([])
      setLoading(false)
      setError('')
      setEmptyMessage('Zoom in to a city or neighbourhood to discover individual places.')
      return
    }
    const bounds = map.getBounds()
    const centerLat = (bounds.getSouth() + bounds.getNorth()) / 2
    const heightKm = (bounds.getNorth() - bounds.getSouth()) * 111.32
    const widthKm = (bounds.getEast() - bounds.getWest()) * 111.32 * Math.cos(centerLat * Math.PI / 180)
    if (widthKm * heightKm > MAX_QUERY_AREA_KM2) {
      setPlaces([])
      setLoading(false)
      setError('')
      setEmptyMessage('Zoom in further to search this large map area.')
      return
    }
    if (bounds.getWest() < -180 || bounds.getEast() > 180) {
      setPlaces([])
      setLoading(false)
      setError('')
      setEmptyMessage('Pan away from the international date line to search this map area.')
      return
    }
    const key = `${cat.id}:${bounds.toArray().flat().map(n => n.toFixed(3)).join(',')}`
    const noResultsMessage = cat.id === 'all'
      ? 'No places found in this map area.'
      : `No places found for ${cat.label.toLowerCase()} in this map area.`
    if (cacheRef.current.has(key)) {
      const cached = cacheRef.current.get(key)!
      setPlaces(cached)
      setLoading(false)
      setError('')
      setEmptyMessage(cached.length ? '' : noResultsMessage)
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true); setError('')
    const queryText = makeQuery(bounds, cat)
    try {
      const results = await requestOverpass(queryText, controller.signal)
      if (requestId !== requestRef.current) return
      cacheRef.current.set(key, results)
      setPlaces(results)
      setLoading(false)
      setError('')
      setEmptyMessage(results.length ? '' : noResultsMessage)
    } catch (error) {
      if (requestId !== requestRef.current) return
      setLoading(false)
      setError(error instanceof Error
        ? `${error.message}. Public map-data services may be busy; please try again.`
        : 'Could not load places from the public map-data services. Please try again.')
    } finally {
      if (requestId === requestRef.current) abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return
    const map = new maplibregl.Map({
      container: mapContainer.current,
      style: STYLE_URL,
      center: [78.9629, 22.5937],
      zoom: 4.1,
      attributionControl: false
    })
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
    map.on('load', () => {
      map.addSource('places', { type: 'geojson', data: featureCollection([]) })
      map.addLayer({
        id: 'place-points', type: 'circle', source: 'places',
        paint: {
          'circle-radius': ['interpolate',['linear'],['zoom'],10,4,15,8],
          'circle-color': ['match',['get','category'],
            'nature','#55a878','food','#e6a65b','nightlife','#b58be0','heritage','#d6a65c',
            'adventure','#6ba9d8','shopping','#df8e9e','services','#7fa4b9','#7d9b90'],
          'circle-stroke-width': 1.5, 'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.94
        }
      })
      map.on('click', 'place-points', (e) => {
        const f = e.features?.[0]
        if (!f) return
        const id = String(f.properties?.id ?? '')
        const p = placesRef.current.find(x => x.id === id)
        if (p) setSelected(p)
      })
      map.on('mouseenter', 'place-points', () => { map.getCanvas().style.cursor = 'pointer' })
      map.on('mouseleave', 'place-points', () => { map.getCanvas().style.cursor = '' })
      loadPlaces(map, categoryRef.current)
    })
    map.on('movestart', cancelRequest)
    map.on('moveend', () => loadPlaces(map, categoryRef.current))
    mapRef.current = map
    return () => { map.remove(); mapRef.current = null }
  }, [cancelRequest, loadPlaces])

  const placesRef = useRef<Place[]>([])
  const categoryRef = useRef(category)
  useEffect(() => { placesRef.current = places }, [places])
  useEffect(() => { categoryRef.current = category }, [category])
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const source = map.getSource('places') as GeoJSONSource | undefined
    source?.setData(featureCollection(places))
  }, [places])
  useEffect(() => {
    const map = mapRef.current
    if (map?.isStyleLoaded()) loadPlaces(map, category)
  }, [activeCategory, category, loadPlaces])

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const term = query.trim()
    if (!term) return
    setSearching(true); setError('')
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(term)}`
      const res = await fetch(url, { headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error('Location search is temporarily unavailable')
      const results = await res.json()
      if (!results.length) throw new Error('No matching location found. Try a city, region or country name.')
      const r = results[0]
      const map = mapRef.current
      if (map) {
        const lon = Number(r.lon), lat = Number(r.lat)
        map.flyTo({ center: [lon, lat], zoom: 13, duration: 1300 })
        setLocationLabel(r.display_name.split(',').slice(0,3).join(','))
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Search failed') }
    finally { setSearching(false) }
  }
  const useMyLocation = () => {
    if (!navigator.geolocation) { setError('Location access is not supported by this browser.'); return }
    navigator.geolocation.getCurrentPosition(pos => {
      mapRef.current?.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: 14, duration: 1300 })
      setLocationLabel('Near your current location')
    }, () => setError('Location permission was not granted. You can search for a place instead.'))
  }
  const chooseCategory = (id: string) => {
    cancelRequest()
    setActiveCategory(id); setSelected(null)
  }
  const toggleSaved = (id: string) => setSaved(old => old.includes(id) ? old.filter(x => x !== id) : [...old, id])
  const changeStyle = () => {
    const next = mapStyle === 'street' ? 'satellite' : 'street'
    setMapStyle(next)
    // Satellite tiles are intentionally not enabled without a licensed imagery provider.
    if (next === 'satellite') {
      setError('Satellite imagery needs a separate imagery provider/API key. Street map remains active in this starter.')
      setMapStyle('street')
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => mapRef.current?.flyTo({ center:[78.9629,22.5937], zoom:4.1 })}>
          <span className="brand-mark"><Compass size={21}/></span>
          <span>geo<span className="brand-accent">atlas</span></span>
          <span className="beta">BETA</span>
        </button>
        <form className="searchbar" onSubmit={runSearch}>
          <Search size={18} />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search a city, neighbourhood or place..." />
          {query && <button type="button" className="icon-button" onClick={() => setQuery('')}><X size={16}/></button>}
          <button className="search-submit" disabled={searching}>{searching ? <LoaderCircle className="spin" size={16}/> : 'Explore'}</button>
        </form>
        <div className="top-actions">
          <button className="icon-button location-button" onClick={useMyLocation} title="Use my location"><LocateFixed size={18}/><span>Near me</span></button>
          <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(v => !v)}><Menu size={19}/></button>
        </div>
      </header>

      <section className="workspace">
        <aside className={`sidebar ${sidebarOpen ? 'open' : 'closed'}`}>
          <div className="side-heading">
            <div>
              <div className="eyebrow">DISCOVER YOUR WORLD</div>
              <h1>Find your<br/><em>next place.</em></h1>
            </div>
            <button className="icon-button desktop-hide" onClick={() => setSidebarOpen(false)}><X size={18}/></button>
          </div>
          <p className="intro">Explore places worth knowing about, from local favourites to faraway discoveries.</p>
          <div className="section-title"><span>Explore categories</span><SlidersHorizontal size={15}/></div>
          <div className="category-list">
            {CATEGORIES.map(c => {
              const Icon = c.icon
              return <button key={c.id} className={`category-button ${activeCategory === c.id ? 'active' : ''}`} onClick={() => chooseCategory(c.id)}>
                <span className="category-icon" style={{'--cat-color':c.color} as React.CSSProperties}><Icon size={17}/></span>
                <span>{c.label}</span>
                {activeCategory === c.id && <span className="active-dot"/>}
              </button>
            })}
          </div>
          <div className="sidebar-bottom">
            <div className="location-chip"><MapPin size={14}/><span>{locationLabel}</span></div>
            <div className="data-note"><Info size={14}/><span>Place data from OpenStreetMap contributors. Coverage varies by area.</span></div>
          </div>
        </aside>

        <section className="map-panel">
          <div ref={mapContainer} className="map" />
          <div className="map-topline">
            <div className="map-context"><span className="live-dot"/><span>{category.label}</span><span className="context-separator">·</span><span>{places.length ? `${places.length} places found` : 'Explore the map'}</span></div>
            <button className="map-tool" onClick={changeStyle}><Layers size={16}/> Map style</button>
          </div>
          {loading && <div className="loading-pill"><LoaderCircle size={15} className="spin"/> Finding places...</div>}
          {error && <div className="error-pill"><Info size={15}/><span>{error}</span><button onClick={() => setError('')}><X size={14}/></button></div>}
          {places.length === 0 && !loading && !error && <div className="map-hint"><Sparkles size={16}/><span>{emptyMessage}</span></div>}
          {selected && <div className="place-card">
            <button className="close-card" onClick={() => setSelected(null)}><X size={17}/></button>
            <div className="place-card-category">{displayCategory(selected.category)}</div>
            <h2>{selected.name}</h2>
            {selected.address && <p><MapPin size={14}/>{selected.address}</p>}
            {selected.openingHours && <p><Info size={14}/>{selected.openingHours}</p>}
            <div className="place-card-actions">
              <button onClick={() => toggleSaved(selected.id)} className={saved.includes(selected.id) ? 'saved' : ''}><Heart size={15} fill={saved.includes(selected.id) ? 'currentColor' : 'none'}/>{saved.includes(selected.id) ? 'Saved' : 'Save place'}</button>
              {selected.website && <a href={selected.website} target="_blank" rel="noreferrer">Website <ExternalLink size={13}/></a>}
              <button onClick={() => mapRef.current?.flyTo({center:[selected.lon,selected.lat],zoom:16})}>Zoom in</button>
            </div>
            <div className="osm-credit">Source: OpenStreetMap · {selected.id}</div>
          </div>}
          <div className="map-footer"><span>© OpenStreetMap contributors</span><span>Map tiles © OpenFreeMap</span></div>
        </section>
      </section>
    </main>
  )
}
