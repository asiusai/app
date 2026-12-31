import { Map as GLMap, Marker, LngLatBounds, type RasterTileSource } from 'mapbox-gl'
import { useEffect, useRef, useState } from 'react'
import { mapAccessToken, mapApiUrl } from './mapbox.ts'
import type { Journey } from './route-journey.ts'
import { insetMap, journeyPosition } from './route-journey.ts'
import 'mapbox-gl/dist/mapbox-gl.css'

/**
 * `fixed` maps sit on the video: the view never pans or zooms. Clicking the path and dragging
 * the playhead still seek. `inset` is the bottom corner view: it only shows the route, sized
 * by `insetMap`, so every platform and the clip export look the same.
 */
const nearestPoint = <T extends { latitude: number; longitude: number }>(points: T[], lng: number, lat: number): T => {
  const cosLat = Math.cos((lat * Math.PI) / 180)
  let best = points[0]
  let bestDist = Infinity
  for (const point of points) {
    const dLat = point.latitude - lat
    const dLng = (point.longitude - lng) * cosLat
    const dist = dLat * dLat + dLng * dLng
    if (dist < bestDist) {
      bestDist = dist
      best = point
    }
  }
  return best
}

export default function RouteMap({
  journey,
  time,
  onSeek,
  onDraggingChange,
  inset = false,
  fixed = false,
}: {
  journey: Journey
  time: number
  onSeek?: (time: number) => void
  onDraggingChange?: (dragging: boolean) => void
  inset?: boolean
  fixed?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const marker = useRef<Marker>(undefined)
  const dragging = useRef(false)
  const seek = useRef(onSeek)
  seek.current = onSeek
  const position = useRef(time)
  position.current = time
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!host.current || !journey.gps.length) return
    setNotice('')
    const themeRoot = host.current.closest('.device-app') ?? document.documentElement
    const isLight = () => themeRoot.classList.contains('theme-light') || themeRoot.getAttribute('data-theme') === 'light'
    let light = isLight()
    const tiles = () => [`${mapApiUrl}/styles/v1/mapbox/${light ? 'streets-v12' : 'dark-v11'}/tiles/512/{z}/{x}/{y}?access_token=${mapAccessToken}`]
    let instance: GLMap
    try {
      instance = new GLMap({
        container: host.current,
        accessToken: mapAccessToken,
        // Keep recorded geometry independent of network style and tile loading.
        style: {
          version: 8,
          sources: {
            basemap: {
              type: 'raster',
              tiles: tiles(),
              tileSize: 512,
              maxzoom: 19,
              attribution: '<a href="https://www.mapbox.com/about/maps/">© Mapbox</a> <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a> <a href="https://apps.mapbox.com/feedback/">Improve this map</a>',
            },
            route: {
              type: 'geojson',
              data: {
                type: 'FeatureCollection',
                features: journey.paths.flatMap((path, index) =>
                  path.length < 2 ? [] : [{ type: 'Feature' as const, properties: { path: index }, geometry: { type: 'LineString' as const, coordinates: path.map((point) => [point.longitude, point.latitude]) } }],
                ),
              },
            },
          },
          layers: [
            { id: 'background', type: 'background', paint: { 'background-color': isLight() ? '#f4f4f5' : '#22262b' } },
            { id: 'basemap', type: 'raster', source: 'basemap' },
            { id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#3889ff', 'line-width': 5, 'line-opacity': 0.95 }, layout: { 'line-join': 'round', 'line-cap': 'round' } },
          ],
        },
        center: [journey.gps[0].longitude, journey.gps[0].latitude],
        zoom: 2,
        maxZoom: 19,
        maxPitch: 0,
        dragRotate: false,
        renderWorldCopies: false,
        attributionControl: false,
        interactive: !inset,
      })
    } catch {
      setNotice('Map unavailable. Playback is still available.')
      return
    }
    instance.touchZoomRotate.disableRotation()
    if (fixed) for (const handler of [instance.dragPan, instance.scrollZoom, instance.boxZoom, instance.doubleClickZoom, instance.touchZoomRotate, instance.keyboard]) handler.disable()
    const updateTheme = () => {
      if (isLight() === light) return
      if (!instance.getLayer('background')) return
      light = isLight()
      instance.setPaintProperty('background', 'background-color', light ? '#f4f4f5' : '#22262b')
      ;(instance.getSource('basemap') as RasterTileSource).setTiles(tiles())
    }
    const themeObserver = new MutationObserver(updateTheme)
    themeObserver.observe(themeRoot, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    instance.on('load', updateTheme)
    instance.on('error', () => setNotice('Map tiles unavailable. Recorded path is still shown.'))
    instance.on('sourcedata', (event) => {
      if (event.sourceId === 'basemap' && event.sourceDataType === 'content' && event.tile) setNotice('')
    })
    if (!inset)
      instance.on('click', 'route', (event) => {
        const path = journey.paths[Number(event.features?.[0]?.properties?.path)]
        if (!path?.length) return
        const nearest = nearestPoint(path, event.lngLat.lng, event.lngLat.lat)
        seek.current?.(Math.max(0, nearest.time))
      })
    const bounds = new LngLatBounds()
    for (const point of journey.gps) bounds.extend([point.longitude, point.latitude])
    const container = host.current
    // The inset scales with its width: line, markers, and padding are shares of it.
    const layout = () => {
      instance.resize()
      if (!inset) return
      const width = container.clientWidth
      for (const [name, share] of Object.entries(insetMap)) container.style.setProperty(`--route-map-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, `${share * width}px`)
      if (instance.getLayer('route')) instance.setPaintProperty('route', 'line-width', insetMap.line * width)
      instance.fitBounds(bounds, { padding: insetMap.padding * width, maxZoom: 16, duration: 0 })
    }
    if (!inset) instance.fitBounds(bounds, { padding: 40, maxZoom: 16, duration: 0 })
    const endpoints = (
      [
        [journey.gps[0], '#34d399', 'Start'],
        [journey.gps.at(-1)!, '#f4f4f5', 'End'],
      ] as const
    ).map(([point, color, title]) => {
      const element = document.createElement('div')
      element.className = 'route-map-endpoint'
      element.style.background = color
      element.title = title
      return new Marker({ element }).setLngLat([point.longitude, point.latitude]).addTo(instance)
    })
    const element = document.createElement('div')
    element.className = 'route-map-playhead'
    if (!inset) element.title = 'Drag to seek video'
    element.append(document.createElement('span'))
    const playhead = new Marker({ element, draggable: !inset }).setLngLat([journey.gps[0].longitude, journey.gps[0].latitude]).addTo(instance)
    marker.current = playhead
    const point = journeyPosition(journey.gps, position.current)
    element.style.visibility = point ? '' : 'hidden'
    if (point) playhead.setLngLat([point.longitude, point.latitude])
    let selected = journey.gps[0]
    let lastSeekTime: number | undefined
    playhead.on('dragstart', () => {
      lastSeekTime = undefined
      dragging.current = true
      onDraggingChange?.(true)
    })
    playhead.on('drag', () => {
      const location = playhead.getLngLat()
      selected = nearestPoint(journey.gps, location.lng, location.lat)
      playhead.setLngLat([selected.longitude, selected.latitude])
      if (selected.time !== lastSeekTime) {
        lastSeekTime = selected.time
        seek.current?.(Math.max(0, selected.time))
      }
    })
    playhead.on('dragend', () => {
      dragging.current = false
      onDraggingChange?.(false)
      seek.current?.(Math.max(0, selected.time))
    })
    layout()
    instance.on('style.load', layout)
    const observer = new ResizeObserver(layout)
    observer.observe(container)
    return () => {
      observer.disconnect()
      themeObserver.disconnect()
      dragging.current = false
      onDraggingChange?.(false)
      playhead.remove()
      marker.current = undefined
      for (const endpoint of endpoints) endpoint.remove()
      instance.remove()
    }
  }, [journey, onDraggingChange, inset, fixed])
  useEffect(() => {
    if (!marker.current || dragging.current) return
    const point = journeyPosition(journey.gps, time)
    marker.current.getElement().style.visibility = point ? '' : 'hidden'
    if (point) marker.current.setLngLat([point.longitude, point.latitude])
  }, [journey, time])
  return (
    <div className="route-map-wrap">
      <div ref={host} className="route-map" role="region" aria-label={inset ? 'Route map inset' : 'Recorded route map'} />
      {notice ? <span className="route-map-notice">{notice}</span> : null}
    </div>
  )
}
