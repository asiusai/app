import { expect, test } from 'bun:test'
import { signalBits, signalColor, messageActivity, CanActivityTracker } from './route-can-style.ts'
import { compareCanMessages, filterCanMessage, type CanFilters } from './route-can-table.tsx'
import { parseDbc, type DbcSignal } from './route-dbc.ts'

const signal = (name: string, start: number): DbcSignal => ({ name, start, size: 1, little: true, signed: false, factor: 1, offset: 0, unit: '' })
test('signal colors match native Cabana C++ reference values', () => {
  // Generated with CabanaColor::fromHsv and std::hash in the pinned native source.
  expect(signalColor(signal('AccStopMode_B_Dsply', 0))).toEqual([236, 137, 137])
  expect(signalColor(signal('HasDsply_No_Cnt', 1))).toEqual([168, 210, 157])
  expect(signalColor(signal('FcwMsgTxt_D_Rq', 4))).toEqual([191, 201, 126])
  expect(signalColor(signal('immoTarget1Status', 5))).toEqual([167, 236, 229])
})
test('bit ownership respects Intel and Motorola byte boundaries', () => {
  expect(signalBits({ ...signal('test', 6), size: 4 })).toEqual([6, 7, 8, 9])
  expect(signalBits({ ...signal('test', 1), size: 4, little: false })).toEqual([1, 0, 15, 14])
})
test('heatmap counts real transitions without treating new bytes as changes', () => {
  const samples = ['00', '00FF', '01FF'].map((hex, time) => ({ hex, time, valid: true }))
  expect(messageActivity(samples, 2)).toEqual({ bits: [255, ...Array(15).fill(0)], bytes: [255, 0] })
})
test('incremental activity tracker matches full scan across live appends and front prunes', () => {
  const tracker = new CanActivityTracker()
  const samples = ['0000', '0100', '0300', '0301', '0303', '0203', '0202', '0002'].map((hex, time) => ({ hex, time, valid: true }))
  expect(tracker.update(samples, 2, 0, 4)).toEqual(messageActivity(samples.slice(0, 4), 2))
  expect(tracker.update(samples, 2, 0, 8)).toEqual(messageActivity(samples, 2))
  const pruned = samples.slice(3)
  expect(tracker.update(pruned, 2, 3, pruned.length)).toEqual(messageActivity(pruned, 2))
  pruned.push({ hex: 'FF02', time: 8, valid: true })
  expect(tracker.update(pruned, 2, 3, pruned.length)).toEqual(messageActivity(pruned, 2))
})
test('Cabana filters combine names, signals, bus ranges, hex IDs, frequency and bytes', () => {
  const dbc = parseDbc(
    'test',
    `BO_ 406 ACCDATA: 8 IPMA_ADAS
 SG_ Speed : 0|8@1+ (1,0) [0|255] "kph" ECU`,
  )
  const message = { key: '2:406', address: 406, bus: 2, samples: [] }
  const filters: CanFilters = { Name: 'speed', Bus: '0-2', ID: '190-19F', Freq: '', Bytes: '' }
  expect(dbc.messages.get(406)?.node).toBe('IPMA_ADAS')
  expect(filterCanMessage(message, dbc, filters)).toBe(true)
  expect(filterCanMessage(message, dbc, { ...filters, Bus: '0' })).toBe(false)
  expect(filterCanMessage(message, dbc, { ...filters, ID: '0x196' })).toBe(true)
  expect(filterCanMessage(message, dbc, { ...filters, ID: '96' })).toBe(true)
  expect(filterCanMessage(message, dbc, { ...filters, Bytes: '0a FF', Freq: '40-60' }, '000AFF', 50)).toBe(true)
  expect(filterCanMessage(message, dbc, { ...filters, Bytes: 'FE' }, '000AFF')).toBe(false)
  expect(filterCanMessage(message, dbc, { ...filters, Freq: '100-' }, '', 50)).toBe(false)
})
test('unnamed messages stay last in both name sort directions', () => {
  const dbc = parseDbc('test', 'BO_ 2 Zebra: 1 ECU\nBO_ 3 Alpha: 1 ECU')
  const rows = [1, 2, 3].map((address) => ({ key: `0:${address}`, address, bus: 0, samples: [] }))
  expect([...rows].sort((a, b) => compareCanMessages(a, b, dbc, 'Name', false)).map((m) => m.address)).toEqual([3, 2, 1])
  expect([...rows].sort((a, b) => compareCanMessages(a, b, dbc, 'Name', true)).map((m) => m.address)).toEqual([2, 3, 1])
})
