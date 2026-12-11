/**
 * Directory map: Leaflet + same-origin tiles at `/map-tiles/{z}/{x}/{y}.png` so the browser never
 * leaves the app origin (CSP `img-src 'self'`, e2e external-network guard). nginx relays to OSM
 * when the operator names itself in `MAP_TILE_USER_AGENT` and answers 404 otherwise, which leaves
 * the markers on an empty background; Vite preview serves a blank tile. Markers use DivIcon — no
 * CDN icon URLs.
 */
import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { BoundingBox, DirectoryEntry } from '@kenelafia/api-contract'
import { bookingPath, profilePath } from './route'
import { P, fmt } from './strings'
import { clockTime, longDay, specialtyLabel } from './format'

const TILE_URL = '/map-tiles/{z}/{x}/{y}.png'
const DEFAULT_CENTER: L.LatLngExpression = [12.6392, -8.0029]
const DEFAULT_ZOOM = 5

interface DirectoryMapProps {
  entries: readonly DirectoryEntry[]
  /** Prior "search this area" viewport to restore. */
  box?: BoundingBox
  onBounds: (box: BoundingBox) => void
}

/** Default export so DirectoryPage can lazy-load this chunk. */
function DirectoryMap({ entries, box, onBounds }: DirectoryMapProps) {
  const host = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markersRef = useRef<L.LayerGroup | null>(null)
  const onBoundsRef = useRef(onBounds)
  onBoundsRef.current = onBounds

  useEffect(() => {
    if (!host.current || mapRef.current) return
    const map = L.map(host.current, {
      zoomControl: true,
      attributionControl: true,
    })
    L.tileLayer(TILE_URL, {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    markersRef.current = L.layerGroup().addTo(map)
    map.on('moveend', () => {
      const b = map.getBounds()
      onBoundsRef.current({
        north: b.getNorth(),
        south: b.getSouth(),
        east: b.getEast(),
        west: b.getWest(),
      })
    })
    mapRef.current = map
    // Report initial bounds once Leaflet has a laid-out size.
    requestAnimationFrame(() => {
      map.invalidateSize()
      const b = map.getBounds()
      onBoundsRef.current({
        north: b.getNorth(),
        south: b.getSouth(),
        east: b.getEast(),
        west: b.getWest(),
      })
    })
    return () => {
      map.remove()
      mapRef.current = null
      markersRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const markers = markersRef.current
    if (!map || !markers) return
    markers.clearLayers()
    const withPoint = entries.filter(
      (e): e is DirectoryEntry & { latitude: number; longitude: number } =>
        e.latitude !== undefined && e.longitude !== undefined,
    )
    for (const entry of withPoint) {
      const marker = L.marker([entry.latitude, entry.longitude], { icon: pinIcon() })
      marker.bindPopup(popupHtml(entry), { maxWidth: 280 })
      markers.addLayer(marker)
    }
    if (box) {
      map.fitBounds(
        [
          [box.south, box.west],
          [box.north, box.east],
        ],
        { padding: [24, 24], maxZoom: 14 },
      )
    } else if (withPoint.length > 0) {
      const bounds = L.latLngBounds(withPoint.map((e) => [e.latitude, e.longitude] as L.LatLngTuple))
      map.fitBounds(bounds.pad(0.15), { maxZoom: 12 })
    } else {
      map.setView(DEFAULT_CENTER, DEFAULT_ZOOM)
    }
    requestAnimationFrame(() => map.invalidateSize())
  }, [entries, box])

  return (
    <div className="directory-map flex flex-col gap-2">
      <div
        ref={host}
        className="directory-map-canvas h-[min(70vh,32rem)] w-full overflow-hidden rounded-lg border border-line"
        role="region"
        aria-label={P.directory.mapRegion}
      />
      <p className="text-xs text-muted">{P.directory.mapAttribution}</p>
    </div>
  )
}

function pinIcon(): L.DivIcon {
  return L.divIcon({
    className: 'directory-map-pin',
    html: '<span class="directory-map-pin-dot"></span>',
    iconSize: [22, 22],
    iconAnchor: [11, 22],
    popupAnchor: [0, -18],
  })
}

function popupHtml(entry: DirectoryEntry & { latitude: number; longitude: number }): string {
  const place = [entry.address, entry.city].filter(Boolean).join(', ')
  const specialties = entry.specialties.map((code) => specialtyLabel(code)).join(' · ')
  const opening =
    entry.firstOpening != null
      ? fmt(P.directory.firstOpening, {
          date: longDay(entry.firstOpening.slice(0, 10)),
          time: clockTime(entry.firstOpening),
        })
      : P.directory.noOpening
  const bookHref = bookingPath(entry.siteId)
  const profileHref = profilePath(entry.siteId)
  const book =
    entry.firstOpening != null
      ? `<a href="${escapeAttr(bookHref)}">${escapeHtml(P.profile.book)}</a>`
      : `<a href="${escapeAttr(profileHref)}">${escapeHtml(P.directory.profile)}</a>`
  return [
    `<strong>${escapeHtml(entry.siteName)}</strong>`,
    place ? `<div>${escapeHtml(place)}</div>` : '',
    specialties ? `<div>${escapeHtml(specialties)}</div>` : '',
    `<div>${escapeHtml(opening)}</div>`,
    book,
  ].join('')
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replaceAll("'", '&#39;')
}

export default DirectoryMap
