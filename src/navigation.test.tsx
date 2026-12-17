import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { DeviceHomeInfo } from './device-home.tsx'
import { homeStateLabel, NavigationGuidance, navigationState } from './navigation.tsx'
import { devicePosition, NavigationInstruction, recentDestinations, sendDestination } from './navigation-api.ts'
import type { AppClient } from './app-client.ts'
import { parseRouteLocation } from './route-location.ts'
import { NavigationMarkerMotion, routeAhead } from './navigation-follow.ts'
import { DemoNavigation } from './demo-navigation.ts'
import { roadSpeedLimit } from './navigation-speed-limit.ts'
import type { RoutePreview } from './navigation-api.ts'
import { routeDirections } from './navigation-directions.ts'

test('directions follow current device guidance and discard mismatched preview turns', () => {
  const route: RoutePreview = {
    distance: 4200,
    duration: 600,
    geometry: {
      coordinates: [
        [24.7, 59.4],
        [24.8, 59.5],
      ],
    },
    legs: [
      {
        steps: [
          { distance: 2600, duration: 360, maneuver: { instruction: 'Head south', type: 'depart' } },
          { distance: 1600, duration: 240, maneuver: { instruction: 'Turn right onto Airport Road', type: 'turn', modifier: 'right' } },
          { distance: 0, duration: 0, maneuver: { instruction: 'Arrive at Airport', type: 'arrive' } },
        ],
      },
    ],
  }
  const instruction = { maneuverPrimaryText: 'Airport Road', maneuverType: 'turn', maneuverModifier: 'right', maneuverDistance: 200, distanceRemaining: 1800, timeRemaining: 240 }
  expect(routeDirections(route)).toHaveLength(3)
  expect(routeDirections(route, instruction).map((step) => step.maneuverPrimaryText)).toEqual(['Airport Road', 'Arrive at Airport'])
  expect(routeDirections(route, { ...instruction, distanceRemaining: 2800 })).toHaveLength(1)
  expect(routeDirections(route, { ...instruction, maneuverModifier: 'left' })).toHaveLength(1)
  expect(routeDirections(undefined, instruction)).toEqual([instruction])
  route.legs![0].steps[0].bannerInstructions = [{ distanceAlongGeometry: 2600, primary: { text: 'Airport Road', type: 'roundabout' } }]
  route.legs![0].steps[1].maneuver = { instruction: 'Exit the roundabout', type: 'exit roundabout', modifier: 'right' }
  expect(routeDirections(route, { ...instruction, maneuverType: 'roundabout', maneuverModifier: undefined })).toHaveLength(2)
})

test('road limits use the matched segment, convert units, and hide unknown or ambiguous data', () => {
  const route: RoutePreview = {
    distance: 200,
    duration: 20,
    geometry: {
      coordinates: [
        [24, 59],
        [24.002, 59],
        [24.004, 59],
      ],
    },
    legs: [
      {
        steps: [],
        annotation: {
          maxspeed: [
            { speed: 50, unit: 'km/h' },
            { speed: 30, unit: 'mph' },
          ],
        },
      },
    ],
  }
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.001, heading: 90 }, route, true)).toBe(50)
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.003, heading: 90 }, route, false)).toBe(30)
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.003, heading: 90 }, route, true)).toBe(48)
  expect(roadSpeedLimit({ latitude: 59.001, longitude: 24.001 }, route, true)).toBeUndefined()
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.001, heading: 270 }, route, true)).toBeUndefined()
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.002 }, route, true)).toBeUndefined()
  expect(roadSpeedLimit(undefined, route, true)).toBeUndefined()
  route.legs![0].annotation!.maxspeed![0] = { unknown: true }
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.001 }, route, true)).toBeUndefined()
  route.legs![0].annotation!.maxspeed![0] = { none: true }
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.001 }, route, true)).toBeUndefined()
  route.legs![0].annotation!.maxspeed!.pop()
  expect(roadSpeedLimit({ latitude: 59, longitude: 24.001 }, route, true)).toBeUndefined()
})

test('navigation sends descriptions and reads history from the selected device', async () => {
  const place = { latitude: 59.4, longitude: 24.7, name: 'Home', address: 'Tallinn' }
  const calls: unknown[][] = []
  const client = {
    callMethod: async (...args: unknown[]) => {
      calls.push(args)
      return args[1] === 'getRecentNavigationDestinations' ? [place] : args[1] === 'setParams' ? { NavigationEnabled: 'ok' } : { success: 1 }
    },
  } as unknown as AppClient
  await sendDestination(client, 'device-a', place)
  expect(calls[0]).toEqual(['device-a', 'setNavigationDestination', { destination: place }])
  expect(await recentDestinations(client, 'device-b')).toEqual([place])
  expect(calls[1]).toEqual(['device-b', 'getRecentNavigationDestinations'])
})

test('navigation uses the freshest valid receiver and rejects expired coordinates', () => {
  const gps = { hasFix: true, latitude: 59.4, longitude: 24.7, unixTimestampMillis: Date.now() }
  expect(devicePosition({ gpsLocation: gps })).toMatchObject({ latitude: 59.4, longitude: 24.7 })
  expect(devicePosition({ gpsLocation: { ...gps, hasFix: false } })).toBeUndefined()
  expect(devicePosition({ gpsLocation: { ...gps, unixTimestampMillis: Date.now() - 15000 } })).toBeUndefined()
  expect(devicePosition({ gpsLocation: gps, gpsLocationExternal: { ...gps, latitude: 60, unixTimestampMillis: Date.now() + 1 } })?.latitude).toBe(60)
  expect(parseRouteLocation('/device/navigate')).toBeUndefined()
})

test('phone clock offsets do not consume the motion prediction window', () => {
  const now = Date.now()
  const gps = { hasFix: true, latitude: 0, longitude: 0, unixTimestampMillis: now - 3000, sampleMonoTime: 100, speed: 10, bearingDeg: 0 }
  const position = devicePosition({ gpsLocation: gps }, 100.2, now)!
  expect(position.ageMs).toBeCloseTo(200, -1)
  const motion = new NavigationMarkerMotion()
  motion.moveTo({ ...position, heading: 0 }, 0)
  expect(motion.moving(800)).toBe(true)
  expect(motion.sample(800)!.latitude).toBeGreaterThan(motion.sample(400)!.latitude)
  expect(devicePosition({ gpsLocation: gps }, 100.2, now - 11000)).toBeUndefined()
  expect(devicePosition({ gpsLocation: { ...gps, unixTimestampMillis: now } }, 115, now)).toBeUndefined()
  expect(devicePosition({ gpsLocation: { ...gps, sampleMonoTime: undefined, unixTimestampMillis: now + 15000 } })).toBeUndefined()
})

test('guidance clears when disconnected, stale, or ended on another app', () => {
  const home: DeviceHomeInfo = {
    connected: true,
    softwareUpdate: {},
    liveState: {
      receivedAt: Date.now(),
      params: { NavDestination: { latitude: 59, longitude: 24 } },
      services: { deviceState: { started: true }, navInstruction: { maneuverPrimaryText: 'Main Street', maneuverDistance: 300, distanceRemaining: 2300, timeRemaining: 420 } },
    },
  }
  expect(renderToStaticMarkup(<NavigationGuidance home={home} />)).toContain('Main Street')
  home.liveState!.services!.deviceState.started = false
  expect(navigationState(home).instruction).toBeUndefined()
  home.liveState!.services!.deviceState.started = true
  expect(navigationState({ ...home, connected: false }).instruction).toBeUndefined()
  home.liveState!.receivedAt = Date.now() - 10000
  expect(navigationState(home).instruction).toBeUndefined()
  home.liveState!.receivedAt = Date.now()
  home.liveState!.params = {}
  expect(renderToStaticMarkup(<NavigationGuidance home={home} />)).toBe('')
})

test('guidance rejects invalid distances and durations from the device', () => {
  const instruction = { maneuverPrimaryText: 'Main Street', maneuverDistance: 300, distanceRemaining: 2300, timeRemaining: 420 }
  for (const field of ['maneuverDistance', 'distanceRemaining', 'timeRemaining']) {
    for (const value of [NaN, Infinity]) expect(NavigationInstruction.safeParse({ ...instruction, [field]: value }).success).toBe(false)
  }
  for (const field of ['distanceRemaining', 'timeRemaining']) expect(NavigationInstruction.safeParse({ ...instruction, [field]: -1 }).success).toBe(false)
  expect(NavigationInstruction.safeParse({ ...instruction, maneuverDistance: 0, distanceRemaining: 0, timeRemaining: 0 }).success).toBe(true)
  // Just past the maneuver point navd counts below zero until the next step starts: keep the banner at 0 m
  expect(NavigationInstruction.parse({ ...instruction, maneuverDistance: -8 }).maneuverDistance).toBe(0)
})

test('heading uses a valid moving GPS fix and route progress does not invent off-route geometry', () => {
  const gps = { hasFix: true, latitude: 59.4, longitude: 24.7, unixTimestampMillis: Date.now(), speed: 10, bearingDeg: 450, bearingAccuracyDeg: 5 }
  expect(devicePosition({ gpsLocation: gps })?.heading).toBe(90)
  expect(devicePosition({ gpsLocation: { ...gps, speed: 0 } })?.heading).toBeUndefined()
  expect(devicePosition({ gpsLocation: { ...gps, bearingAccuracyDeg: 90 } })?.heading).toBeUndefined()
  const route: [number, number][] = [
    [24.7, 59.4],
    [24.71, 59.4],
    [24.72, 59.4],
  ]
  const ahead = routeAhead({ latitude: 59.4, longitude: 24.705 }, route)
  expect(ahead.coordinates?.[0][0]).toBeCloseTo(24.705)
  expect(ahead.heading).toBeCloseTo(90, 1)
  const away = routeAhead({ latitude: 59.5, longitude: 24.705 }, route)
  expect(away.coordinates).toEqual(route)
  expect(away.heading).toBeUndefined()
})

test('demo navigation owns the selected route and its next maneuver, and clears on stop', async () => {
  const destination = { latitude: 59.4, longitude: 24.72, name: 'Main Street', address: 'Tallinn' }
  const route = {
    distance: 1100,
    duration: 120,
    geometry: {
      coordinates: [
        [24.7, 59.4],
        [24.71, 59.4],
        [24.72, 59.4],
      ],
    },
    legs: [
      {
        steps: [
          { distance: 500, duration: 60, maneuver: { type: 'depart', instruction: 'Head east' }, bannerInstructions: [{ distanceAlongGeometry: 500, primary: { text: 'Main Street', type: 'turn', modifier: 'right' } }] },
          { distance: 600, duration: 60, maneuver: { type: 'turn', modifier: 'right', instruction: 'Turn right onto Main Street' } },
          { distance: 0, duration: 0, maneuver: { type: 'arrive', instruction: 'You have arrived' } },
        ],
      },
    ],
  }
  const demo = new DemoNavigation(
    async () => Response.json({ routes: [route] }),
    () => 0,
  )
  await demo.navigate(destination)
  expect(demo.tick(true).instruction?.maneuverPrimaryText).toBe('Main Street')
  expect(demo.tick(true).instruction?.maneuverDistance).toBeCloseTo(500, 0)
  expect(demo.state().status).toBe('ready')
  demo.stop()
  expect(demo.tick(true).instruction).toBeUndefined()
  expect(demo.state().status).toBe('idle')
})

test('map marker predicts delayed fixes and blends corrections without a full sample delay', () => {
  const motion = new NavigationMarkerMotion()
  const start = { latitude: 0, longitude: 0, heading: 359, speed: 10, sampleTime: 1000, ageMs: 200 }
  motion.moveTo(start, 0)
  expect(motion.sample(800)!.latitude * 111320).toBeCloseTo(10, 1)
  const end = { ...start, latitude: 10 / 111320, heading: 1, sampleTime: 2000 }
  const before = motion.sample(1000)!
  expect(motion.moveTo(end, 1000)).toBe(250)
  expect(motion.sample(1000)!.latitude).toBeCloseTo(before.latitude, 9)
  expect(motion.sample(1250)!.latitude * 111320).toBeCloseTo(14.5, 1)
  expect(motion.sample(1250)!.heading).toBe(1)
  expect(motion.moveTo(end, 1600)).toBeUndefined()
  expect(motion.sample(9000)!.latitude * 111320).toBeCloseTo(35, 1)
  expect(motion.moving(9000)).toBe(false)
  motion.reset()
  expect(motion.sample(11000)).toBeUndefined()
})

test('prediction stops at a fresh stop and never extends its horizon for repeated fixes', () => {
  const motion = new NavigationMarkerMotion()
  const fix = { latitude: 59, longitude: 24, heading: 90, speed: 12, sampleTime: 1 }
  motion.moveTo(fix, 0)
  const frozen = motion.sample(2600)
  motion.moveTo(fix, 2700)
  expect(motion.sample(5000)).toEqual(frozen)
  motion.moveTo({ ...fix, speed: 0, sampleTime: 2 }, 6000)
  expect(motion.sample(7000)!.longitude).toBe(24)
  motion.moveTo({ ...fix, latitude: 60, sampleTime: 3 }, 8000)
  expect(motion.sample(8000)!.latitude).toBe(60)
})

test('prediction follows a nearby route bend and refuses a road with the opposite heading', () => {
  const route: [number, number][] = [
    [0, 0],
    [0.0001, 0],
    [0.0001, 0.001],
  ]
  const motion = new NavigationMarkerMotion()
  motion.moveTo({ latitude: 0, longitude: 0, heading: 90, speed: 10, sampleTime: 1 }, 0, route)
  expect(motion.sample(2000)!.latitude).toBeGreaterThan(0)
  expect(motion.sample(2000)!.longitude).toBeCloseTo(0.0001, 8)
  expect(motion.sample(2000)!.heading).toBe(0)
  motion.reset()
  motion.moveTo({ latitude: 0, longitude: 0, heading: 270, speed: 10, sampleTime: 1 }, 0, route)
  expect(motion.sample(1000)!.longitude).toBeLessThan(0)
})

test('home status says Starting until the installed software connects', () => {
  const now = 1_000_000
  const stack = { url: 'https://github.com/asiusai/openpilot', branch: 'master', path: '/data/openpilot', installedAt: 1, name: null }
  const home: DeviceHomeInfo = { connected: true, softwareUpdate: {}, stack, liveState: { receivedAt: now } }
  expect(homeStateLabel(home, now)).toBe('Starting')
  expect(homeStateLabel({ ...home, stack: { ...stack, name: 'openpilot', version: '1.0' } }, now)).toBe('Parked')
  expect(homeStateLabel({ ...home, stack: null }, now)).toBe('Parked')
  expect(homeStateLabel({ ...home, liveState: { receivedAt: now - 6000 } }, now)).toBe('Connecting')
  expect(homeStateLabel({ ...home, connected: false }, now)).toBe('Offline')
  expect(homeStateLabel({ ...home, stack: { ...stack, name: 'openpilot' }, liveState: { receivedAt: now, services: { deviceState: { started: true } } } } as DeviceHomeInfo, now)).toBeUndefined()
})
