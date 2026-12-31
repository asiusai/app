import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import manifest from './dbc/manifest.json'
import { decodeSignals, parseDbc } from './route-dbc.ts'

test('decodes Motorola and Intel fields, signed scaling, units and value labels', () => {
  const dbc = parseDbc(
    'fixture',
    `BO_ 291 TEST: 8 ECU
 SG_ LITTLE : 0|16@1+ (1,0) [0|65535] "" ECU
 SG_ BIG : 23|12@0- (0.5,-10) [-1034|1013] "deg" ECU
 SG_ ENUM : 32|8@1+ (1,0) [0|255] "" ECU
VAL_ 291 ENUM 1 "ON" 2 "OFF";`,
  )
  expect(decodeSignals(dbc.messages.get(291)!, '3412FFE001000000')).toEqual([
    { name: 'LITTLE', value: '4660', unit: '' },
    { name: 'BIG', value: '-11.0', unit: 'deg' },
    { name: 'ENUM', value: 'ON', unit: '' },
  ])
  expect(decodeSignals(dbc.messages.get(291)!, '3412')).toEqual([])
})

test('signal precision follows DBC scale and offset, including trailing zeros and exponents', () => {
  const dbc = parseDbc(
    'test',
    `BO_ 100 TEST: 2 ECU
 SG_ SPEED : 0|12@1+ (0.08,-40) [0|200] "kph" ECU
 SG_ OFFSET : 0|8@1+ (1,0.125) [0|200] "" ECU
 SG_ SMALL : 0|8@1+ (1e-7,0) [0|1] "" ECU`,
  )
  const message = dbc.messages.get(100)!
  expect(decodeSignals(message, '0C03')[0]?.value).toBe('22.40')
  expect(decodeSignals(message, '0D03')[0]?.value).toBe('22.48')
  expect(decodeSignals(message, '0000').map((signal) => signal.value)).toEqual(['-40.00', '0.125', '0.0000000'])
  expect(decodeSignals(message, '0100')[2]?.value).toBe('0.0000001')
})

test('multiplexed messages expose only the selected branch', () => {
  const dbc = parseDbc(
    'fixture',
    `BO_ 100 MUX: 2 ECU
 SG_ SELECT M : 0|4@1+ (1,0) [0|15] "" ECU
 SG_ FIRST m1 : 8|8@1+ (1,0) [0|255] "" ECU
 SG_ SECOND m2 : 8|8@1+ (2,0) [0|510] "" ECU`,
  )
  expect(decodeSignals(dbc.messages.get(100)!, '020A').map((signal) => [signal.name, signal.value])).toEqual([
    ['SELECT', '2'],
    ['SECOND', '20'],
  ])
})

test('preserves 64-bit integers and rejects unsupported float encodings', () => {
  const text = `BO_ 100 BIG: 8 ECU
 SG_ INTEGER : 0|64@1+ (1,0) [0|0] "" ECU`
  expect(decodeSignals(parseDbc('fixture', text).messages.get(100)!, 'FFFFFFFFFFFFFFFF')[0]?.value).toBe('18446744073709551615')
  const unsupported = parseDbc('fixture', `${text}\nSIG_VALTYPE_ 100 INTEGER : 2;`)
  expect(decodeSignals(unsupported.messages.get(100)!, 'FFFFFFFFFFFFFFFF')).toEqual([])
  expect(unsupported.messages.get(100)?.unsupported).toBe(true)
})

test('decodes 1-bit, 31-bit, and 32-bit signed/unsigned Intel and Motorola boundaries', () => {
  const dbc = parseDbc(
    'bounds',
    `BO_ 200 B: 8 ECU
 SG_ U32_LE : 0|32@1+ (1,0) [0|4294967295] "" ECU
 SG_ S32_LE : 0|32@1- (1,0) [-2147483648|2147483647] "" ECU
 SG_ S1 : 32|1@1- (1,0) [-1|0] "" ECU
 SG_ S31_BE : 39|31@0- (1,0) [-1073741824|1073741823] "" ECU`,
  )
  const msg = dbc.messages.get(200)!
  expect(decodeSignals(msg, 'ffffffff01000000')).toEqual([
    { name: 'U32_LE', value: '4294967295', unit: '' },
    { name: 'S32_LE', value: '-1', unit: '' },
    { name: 'S1', value: '-1', unit: '' },
    { name: 'S31_BE', value: '8388608', unit: '' },
  ])
  expect(decodeSignals(msg, '0000008080000000')).toEqual([
    { name: 'U32_LE', value: '2147483648', unit: '' },
    { name: 'S32_LE', value: '-2147483648', unit: '' },
    { name: 'S1', value: '0', unit: '' },
    { name: 'S31_BE', value: '-1073741824', unit: '' },
  ])
})

test('the pinned inventory includes every mapped DBC and identifies Tesla and the demo car', () => {
  expect(manifest.fingerprints.TESLA_MODEL_3).toBe('tesla_model3_party')
  expect(manifest.fingerprints.FORD_BRONCO_SPORT_MK1).toBe('ford_lincoln_base_pt')
  for (const name of new Set(Object.values(manifest.fingerprints))) {
    const text = readFileSync(new URL(`./dbc/${name}.dbc`, import.meta.url), 'utf8')
    expect(createHash('sha256').update(text).digest('hex')).toBe(manifest.sha256[name as keyof typeof manifest.sha256])
    expect(parseDbc(name, text).messages.size).toBeGreaterThan(0)
  }
})
