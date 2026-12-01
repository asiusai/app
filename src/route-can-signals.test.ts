import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CanSignalTimeline } from './route-can-signals.ts'
import { decodeSignals, parseDbc } from './route-dbc.ts'
import type { RouteCanSample } from './route-can-data.ts'

const definition = parseDbc('tesla_model3_party', readFileSync(new URL('./dbc/tesla_model3_party.dbc', import.meta.url), 'utf8')).messages.get(0x221)!
// Consecutive VCFRONT_LVPowerState packets from the reported recording.
const samples: RouteCanSample[] = [
  { time: 180.126, hex: '6105555501024076', valid: true },
  { time: 180.176, hex: '6055551554515138', valid: true },
  { time: 180.226, hex: '6105555501026096', valid: true },
]

test('multiplexed Tesla signals retain their latest values when the packet group changes', () => {
  expect(definition.signals).toHaveLength(31)
  expect(samples.map((sample) => decodeSignals(definition, sample.hex).length)).toEqual([9, 26, 9])
  const timeline = new CanSignalTimeline(samples, definition)
  expect(timeline.at(180.125).size).toBe(0)
  expect(timeline.at(180.15).size).toBe(9)
  expect(timeline.at(180.2).size).toBe(31)
  const current = timeline.at(180.3)
  expect(current.size).toBe(31)
  expect(current.get('VCFRONT_parkLVState')).toMatchObject({ value: 'LV_ON', time: 180.176 })
  expect(current.get('VCFRONT_pcsLVState')?.time).toBe(180.226)
  expect(current.get('VCFRONT_LVPowerStateIndex')).toMatchObject({ value: 'Mux1', time: 180.226 })
})

test('backward seeks and unloaded segments never show future or previous-position values', () => {
  const timeline = new CanSignalTimeline(samples, definition)
  timeline.at(181)
  const earlier = timeline.at(180.15)
  expect(earlier.size).toBe(9)
  expect(earlier.has('VCFRONT_parkLVState')).toBe(false)
  expect(earlier.get('VCFRONT_pcsLVState')?.time).toBe(180.126)
  expect(timeline.at(-Infinity).size).toBe(0)
  expect(timeline.at(180.2).size).toBe(31)
})
