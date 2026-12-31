import { Map as GLMap, Marker, LngLatBounds, type GeoJSONSource } from 'mapbox-gl'
import { memo, useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import type { AppClient } from './app-client.ts'
import { durationLabel, type Coordinates, type RoutePreview } from './navigation-api.ts'
import { NavigationMarkerMotion, bearingBetween, projectRoute, type DevicePosition } from './navigation-follow.ts'
import { mapAccessToken } from './mapbox.ts'
import { placeRouteLabels, sampleLabelPath } from './navigation-route-labels.ts'
import 'mapbox-gl/dist/mapbox-gl.css'

const regionalZoom = 7
const worldView = { center: [0, 20] as [number, number], zoom: 0 }

type Insets = { top: number; right: number; bottom: number; left: number }
type Props = {
  client: AppClient
  position?: DevicePosition
  lastKnownPosition?: Coordinates
  /** Network location: centers the map, at regional zoom, only while no device position exists. */
  approximateCenter?: Coordinates
  destination?: Coordinates
  route?: [number, number][]
  alternatives?: RoutePreview[]
  selectedRoute?: number
  selectionDisabled?: boolean
  onSelectRoute?: (index: number) => void
  navigating?: boolean
  compact?: boolean
  insets?: Insets
  /** False while another view covers the map. The map then skips camera, marker, and paint work. */
  visible?: boolean
}
const line = (coordinates?: [number, number][]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: coordinates && coordinates.length >= 2 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }] : [],
})

const defaultInsets: Insets = { top: 32, right: 32, bottom: 32, left: 32 }

function NavigationMap({
  client,
  position,
  lastKnownPosition,
  approximateCenter,
  destination,
  route,
  alternatives,
  selectedRoute,
  selectionDisabled = false,
  onSelectRoute,
  navigating = false,
  compact = false,
  insets = defaultInsets,
  visible = true,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const state = useRef({ position, lastKnownPosition, approximateCenter, destination, route, alternatives, selectedRoute, selectionDisabled, onSelectRoute, navigating, insets, visible })
  state.current = { position, lastKnownPosition, approximateCenter, destination, route, alternatives, selectedRoute, selectionDisabled, onSelectRoute, navigating, insets, visible }
  const update = useRef<(fit?: boolean) => void>(() => {})
  const following = useRef(true)
  const [free, setFree] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!host.current) return
    const themeRoot = host.current.closest('.device-app')
    const carBrowser = /Tesla|QtCarBrowser/i.test(navigator.userAgent)
    const limitAnimationRate = carBrowser || client.native
    const mapStyle = () => `mapbox://styles/mapbox/${themeRoot?.classList.contains('theme-light') ? 'streets-v12' : 'dark-v11'}`
    const initial = state.current.position ?? state.current.lastKnownPosition ?? state.current.approximateCenter
    let followTimer: ReturnType<typeof setTimeout> | undefined
    const resumeAfterIdle = () => {
      clearTimeout(followTimer)
      followTimer = setTimeout(() => {
        following.current = true
        setFree(false)
        update.current(true)
      }, 5000)
    }
    let instance: GLMap
    try {
      instance = new GLMap({
        container: host.current,
        accessToken: mapAccessToken,
        center: initial ? [initial.longitude, initial.latitude] : worldView.center,
        zoom: state.current.position ? 13 : initial ? regionalZoom : worldView.zoom,
        minZoom: 0,
        maxZoom: 19,
        maxPitch: 0,
        ...(carBrowser ? { fadeDuration: 0 } : {}),
        interactive: !compact,
        attributionControl: false,
        renderWorldCopies: false,
        style: mapStyle(),
      })
    } catch {
      setFailed(true)
      return
    }
    let viewportWidth = host.current.clientWidth
    let viewportHeight = host.current.clientHeight
    let ready = false
    let previousHeading: number | undefined
    let wasNavigating = false
    let hadPosition = false
    let positioned = false
    let lastOverview: Coordinates | undefined
    const car = document.createElement('div')
    car.className = 'navigation-car-marker'
    car.setAttribute('aria-label', 'Device location')
    const carMarker = new Marker({ element: car, rotationAlignment: 'map', pitchAlignment: 'map' })
    const markerMotion = new NavigationMarkerMotion()
    let markerFrame = 0
    let displayedPosition: ReturnType<NavigationMarkerMotion['sample']>
    let lastRoute: [number, number][] | undefined
    let lastAlternatives: RoutePreview[] | undefined
    let routeLabels: { marker: Marker; button: HTMLButtonElement; path: [number, number][] }[] = []
    const layoutRouteLabels = () => {
      if (!routeLabels.length) return
      const padding = safePadding()
      const anchors = placeRouteLabels(
        routeLabels.map((label) => label.path),
        (coordinate) => {
          const point = instance.project(coordinate)
          return [point.x, point.y]
        },
        { left: padding.left, top: padding.top, right: viewportWidth - padding.right, bottom: viewportHeight - padding.bottom },
        routeLabels.map(({ button }) => ({ width: button.offsetWidth, height: button.offsetHeight })),
      )
      routeLabels.forEach(({ marker }, index) => marker.setLngLat(anchors[index]))
    }
    let cameraTransitionUntil = 0
    let lastFrameAt = -Infinity
    let lastRouteProgress = -1
    // update() and drawRoute() can project the same fix onto the same route. Project it once.
    let lastProjection: { point: Coordinates; route: [number, number][]; value: ReturnType<typeof projectRoute> } | undefined
    const projectOnce = (point: Coordinates, route: [number, number][]) => {
      if (lastProjection?.point === point && lastProjection.route === route) return lastProjection.value
      const value = projectRoute(point, route)
      lastProjection = { point, route, value }
      return value
    }
    const drawRoute = (point = displayedPosition) => {
      const { route, navigating } = state.current
      if (!instance.getLayer('route-ahead')) return
      const progress = point && route && navigating ? projectOnce(point, route) : undefined
      const fraction = progress && progress.distance < 60 && progress.total > 0 ? progress.renderProgress : 0
      if (Math.abs(fraction - lastRouteProgress) < 1e-7) return
      lastRouteProgress = fraction
      // Update two shader uniforms, without rebuilding a gradient texture per tile.
      instance.setPaintProperty('route-ahead', 'line-trim-offset', [0, Math.min(1, fraction)])
    }
    const drawMarker = (now: number) => {
      markerFrame = 0
      // A covered map does no frame work. update() syncs it when it shows again.
      if (!state.current.visible) return
      // Reduce phone and car display work while moving the marker, camera and line together.
      if (limitAnimationRate && now - lastFrameAt < 1000 / 30 - 1) {
        markerFrame = requestAnimationFrame(drawMarker)
        return
      }
      lastFrameAt = now
      const point = markerMotion.sample(now)
      displayedPosition = point
      if (point) {
        carMarker.setLngLat([point.longitude, point.latitude]).setRotation(point.heading)
        const { navigating, route, destination } = state.current
        if (following.current && now >= cameraTransitionUntil && (navigating || (!route?.length && !destination))) {
          const padding = safePadding()
          const available = Math.max(100, viewportHeight - padding.top - padding.bottom)
          instance.jumpTo({ center: [point.longitude, point.latitude], ...(navigating ? { bearing: point.heading, padding: { ...padding, top: padding.top + available * 0.36 } } : {}) })
        }
      }
      // Trim the line at the same interpolated fix as the arrow, not the next GPS fix.
      drawRoute(point)
      if (markerMotion.moving(now)) markerFrame = requestAnimationFrame(drawMarker)
    }
    const target = document.createElement('div')
    target.className = 'navigation-destination-marker'
    target.setAttribute('aria-label', 'Destination')
    const destinationMarker = new Marker({ element: target })
    const safePadding = () => {
      // Keep a usable map viewport when a keyboard or search results cover it.
      const value = state.current.insets
      const height = viewportHeight
      const width = viewportWidth
      const yScale = Math.min(1, Math.max(0, height - 100) / Math.max(1, value.top + value.bottom))
      const xScale = Math.min(1, Math.max(0, width - 100) / Math.max(1, value.left + value.right))
      return { top: value.top * yScale, bottom: value.bottom * yScale, left: value.left * xScale, right: value.right * xScale }
    }
    update.current = (fit = false) => {
      if (!state.current.visible) {
        cancelAnimationFrame(markerFrame)
        markerFrame = 0
        return
      }
      if (!ready || !host.current?.clientHeight || !host.current.clientWidth) return
      const { position, lastKnownPosition, destination, route, alternatives, navigating } = state.current
      const cameraPosition = position ?? lastKnownPosition
      const projection = position && route ? projectOnce(position, route) : undefined
      const segment = projection && projection.distance < 60 ? projection.index : undefined
      const routeHeading = segment !== undefined && route ? bearingBetween({ longitude: route[segment][0], latitude: route[segment][1] }, { longitude: route[segment + 1][0], latitude: route[segment + 1][1] }) : undefined
      const heading = position?.heading ?? routeHeading ?? previousHeading ?? 0
      if (position?.heading !== undefined || routeHeading !== undefined) previousHeading = heading
      car.classList.toggle('has-heading', !!position && (navigating || position.heading !== undefined))
      car.classList.toggle('is-stale', !position)
      car.setAttribute('aria-label', position ? 'Device location' : 'Last device location')
      const motionDuration = position ? markerMotion.moveTo({ ...position, heading, speed: previousHeading === undefined ? 0 : position.speed }, performance.now(), navigating ? route : undefined) : undefined
      if (position) {
        if (motionDuration !== undefined) {
          cancelAnimationFrame(markerFrame)
          drawMarker(performance.now())
        }
        carMarker.addTo(instance)
      } else {
        cancelAnimationFrame(markerFrame)
        markerMotion.reset()
        displayedPosition = undefined
        if (lastKnownPosition) carMarker.setLngLat([lastKnownPosition.longitude, lastKnownPosition.latitude]).setRotation(0).addTo(instance)
        else carMarker.remove()
      }
      if (destination) destinationMarker.setLngLat([destination.longitude, destination.latitude]).addTo(instance)
      else destinationMarker.remove()
      if (lastRoute !== route) {
        for (const id of ['route', 'route-ahead']) (instance.getSource(id) as GeoJSONSource).setData(line(route))
        lastRoute = route
      }
      if (lastAlternatives !== alternatives) {
        ;(instance.getSource('route-options') as GeoJSONSource).setData({
          type: 'FeatureCollection',
          features: (alternatives ?? []).map((option, index) => ({ type: 'Feature', properties: { index }, geometry: { type: 'LineString', coordinates: option.geometry.coordinates } })),
        })
        lastAlternatives = alternatives
        for (const { marker } of routeLabels) marker.remove()
        routeLabels = (alternatives ?? []).map((option, index) => {
          const element = document.createElement('div')
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'navigation-route-time'
          button.textContent = durationLabel(option.duration)
          button.setAttribute('aria-label', `${index === 0 ? 'Recommended route' : `Alternative route ${index}`}, ${durationLabel(option.duration)}`)
          button.addEventListener('click', (event) => {
            event.stopPropagation()
            if (!state.current.selectionDisabled) state.current.onSelectRoute?.(index)
          })
          element.append(button)
          const path = sampleLabelPath(option.geometry.coordinates)
          const marker = new Marker({ element, anchor: 'bottom', offset: [0, -8] }).setLngLat(path[Math.floor(path.length / 2)]).addTo(instance)
          return { marker, button, path }
        })
        layoutRouteLabels()
        following.current = true
        setFree(false)
      }
      routeLabels.forEach(({ button }, index) => {
        button.setAttribute('aria-pressed', String(index === (state.current.selectedRoute ?? 0)))
        button.disabled = state.current.selectionDisabled
      })
      drawRoute()
      const padding = safePadding()
      if (navigating && !wasNavigating) {
        clearTimeout(followTimer)
        following.current = true
        setFree(false)
      }
      const overview = !position && !destination && !route?.length ? lastKnownPosition ?? state.current.approximateCenter : undefined
      if (overview && following.current && (fit || overview.latitude !== lastOverview?.latitude || overview.longitude !== lastOverview?.longitude)) {
        instance.jumpTo({ center: [overview.longitude, overview.latitude], zoom: regionalZoom, bearing: 0, pitch: 0, padding })
        lastOverview = overview
      } else if (navigating && position && following.current && (fit || !wasNavigating || !hadPosition)) {
        cameraTransitionUntil = performance.now() + 500
        const available = Math.max(100, host.current.clientHeight - padding.top - padding.bottom)
        instance.easeTo({
          center: [position.longitude, position.latitude],
          zoom: 16.5,
          bearing: heading,
          pitch: 0,
          padding,
          // Place the device below center to show more of the road ahead.
          offset: [0, available * 0.18],
          duration: 500,
          easing: (t) => t,
        })
      } else if ((!navigating || !position) && following.current && (fit || wasNavigating !== navigating || hadPosition !== !!position)) {
        cameraTransitionUntil = performance.now() + (positioned ? 650 : 0)
        if (route?.length || destination) {
          const bounds = new LngLatBounds()
          for (const point of route ?? []) bounds.extend(point)
          for (const option of alternatives ?? []) for (const point of option.geometry.coordinates) bounds.extend(point)
          if (destination) bounds.extend([destination.longitude, destination.latitude])
          if (cameraPosition) bounds.extend([cameraPosition.longitude, cameraPosition.latitude])
          instance.fitBounds(bounds, { padding, linear: true, bearing: 0, pitch: 0, maxZoom: !position && !route?.length ? regionalZoom : 15, duration: positioned ? 650 : 0 })
        } else if (position) {
          instance.easeTo({ center: [position.longitude, position.latitude], zoom: 13, bearing: 0, pitch: 0, padding, duration: positioned ? 650 : 0 })
        } else if (!overview) {
          instance.jumpTo({ ...worldView, bearing: 0, pitch: 0, padding })
        }
      }
      if (!overview) lastOverview = undefined
      wasNavigating = navigating
      hadPosition = !!position
      positioned ||= !!cameraPosition || !!destination
    }
    instance.on('style.load', () => {
      lastRoute = undefined
      lastAlternatives = undefined
      lastRouteProgress = -1
      for (const id of ['route', 'route-ahead']) instance.addSource(id, { type: 'geojson', data: line(), lineMetrics: true })
      instance.addSource('route-options', { type: 'geojson', data: line() })
      instance.addLayer({ id: 'route-options', type: 'line', source: 'route-options', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9caec4', 'line-width': 8 } })
      instance.addLayer({ id: 'route-options-hit', type: 'line', source: 'route-options', paint: { 'line-color': '#9caec4', 'line-width': 28, 'line-opacity': 0 } })
      // Streets has road geometry above its first labels. Keep guidance above the basemap.
      instance.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#293f66', 'line-width': compact ? 6 : 10 } })
      instance.addLayer({
        id: 'route-ahead',
        type: 'line',
        source: 'route-ahead',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#4e9eff', 'line-width': compact ? 4 : 6 },
      })
      ready = true
      setLoaded(true)
      update.current(true)
    })
    instance.on('error', () => setFailed(true))
    instance.on('idle', () => setFailed(false))
    instance.on('click', 'route-options-hit', (event) => {
      const { alternatives, selectedRoute, selectionDisabled, onSelectRoute } = state.current
      if (!alternatives || !onSelectRoute || selectionDisabled) return
      const indexes = new Set(event.features?.map((feature) => Number(feature.properties?.index)))
      const options = alternatives
        .map((option, index) => ({ index, distance: projectRoute({ longitude: event.lngLat.lng, latitude: event.lngLat.lat }, option.geometry.coordinates)?.distance ?? Infinity }))
        .filter((option) => indexes.has(option.index))
        .sort((a, b) => (Math.abs(a.distance - b.distance) < 1 ? Number(b.index === selectedRoute) - Number(a.index === selectedRoute) || a.index - b.index : a.distance - b.distance))
      if (options.length) onSelectRoute(options[0].index)
    })
    instance.on('mouseenter', 'route-options-hit', () => {
      instance.getCanvas().style.cursor = 'pointer'
    })
    instance.on('mouseleave', 'route-options-hit', () => {
      instance.getCanvas().style.cursor = ''
    })
    for (const event of ['dragstart', 'zoomstart', 'rotatestart'] as const)
      instance.on(event, (event) => {
        if (!('originalEvent' in event) || !event.originalEvent) return
        following.current = false
        setFree(true)
        resumeAfterIdle()
      })
    instance.on('move', () => {
      if (!following.current) resumeAfterIdle()
    })
    instance.on('moveend', layoutRouteLabels)
    const observer = new ResizeObserver(() => {
      if (!host.current?.clientHeight) return
      viewportWidth = host.current!.clientWidth
      viewportHeight = host.current!.clientHeight
      instance.resize()
      update.current(true)
    })
    observer.observe(host.current)
    let currentStyle = mapStyle()
    const themeObserver = new MutationObserver(() => {
      const nextStyle = mapStyle()
      if (nextStyle === currentStyle) return
      currentStyle = nextStyle
      ready = false
      setLoaded(false)
      instance.setStyle(nextStyle)
    })
    if (themeRoot) themeObserver.observe(themeRoot, { attributes: true, attributeFilter: ['class'] })
    return () => {
      clearTimeout(followTimer)
      cancelAnimationFrame(markerFrame)
      observer.disconnect()
      themeObserver.disconnect()
      carMarker.remove()
      destinationMarker.remove()
      for (const { marker } of routeLabels) marker.remove()
      instance.remove()
      following.current = true
    }
  }, [client, compact])
  // biome-ignore lint/correctness/useExhaustiveDependencies: only coordinate changes should move the map
  useEffect(
    () => update.current(),
    [position?.latitude, position?.longitude, position?.heading, position?.sampleTime, position?.speed, lastKnownPosition?.latitude, lastKnownPosition?.longitude, approximateCenter?.latitude, approximateCenter?.longitude],
  )
  const overview = alternatives ?? route
  // biome-ignore lint/correctness/useExhaustiveDependencies: route and inset changes refit the visible map area
  useEffect(() => update.current(true), [overview, destination?.latitude, destination?.longitude, navigating, insets.top, insets.bottom, insets.left, insets.right])
  // biome-ignore lint/correctness/useExhaustiveDependencies: selection updates the line and label without moving the overview
  useEffect(() => update.current(), [route, selectedRoute, selectionDisabled])
  // Sync once when the map shows again after the live view covered it.
  useEffect(() => {
    if (visible) update.current(true)
  }, [visible])
  return (
    <div
      className={`navigation-map ${compact ? 'navigation-map-small' : ''}`}
      data-loaded={loaded}
      data-route={!!route?.length}
      data-alternatives={alternatives?.length ?? 0}
      data-selected-route={selectedRoute}
      data-navigating={navigating}
      data-following={!free}
    >
      <div ref={host} className="navigation-map-canvas" aria-label="Navigation map" />
      {failed ? <span className="navigation-map-error">Map unavailable</span> : null}
    </div>
  )
}

export default memo(NavigationMap)
