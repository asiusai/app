import { expect, test } from 'bun:test'
import { cometLevels } from './led-comet.tsx'

// Rows of the kernel table from vamos/tools/build/generate_boot_led_pattern.py, peak 1285.
const table: [number, number[]][] = [
  [0, [1285, 651, 76, 2, 0, 0, 0, 0]],
  [30, [960, 1285, 429, 34, 1, 0, 0, 0]],
  [90, [0, 0, 6, 97, 577, 1285, 876, 154]],
  [150, [0, 0, 0, 0, 5, 139, 877, 1285]],
]

test.each(table)('frame %i matches the device startup comet', (frame, expected) => {
  expect(cometLevels(frame / 60).map((level) => Math.round(level * 1285))).toEqual(expected)
})
