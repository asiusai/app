import { expect, test } from 'bun:test'
import { demoParameters } from './demo-parameters.ts'
import { loadParameterCatalog, loadParameterValue, saveParameterValue, validateParameterValue } from './parameter-values.ts'
import type { AppClient } from './app-client.ts'
import type { DeviceParameter } from './openpilot-methods.ts'

test('typed values reject invalid numbers and preserve exact large integers', () => {
  expect(validateParameterValue('int', '1152921504606846976')).toBeUndefined()
  for (const value of ['NaN', 'Infinity', '0x10', '1e999']) expect(validateParameterValue('float', value)).toBeDefined()
  expect(validateParameterValue('json', '{"x":1e999}')).toBeDefined()
  expect(validateParameterValue('json', '{"enabled":true}')).toBeUndefined()
  expect(validateParameterValue('bytes', 'AQIDBA==')).toBeUndefined()
  expect(validateParameterValue('bytes', 'AQI!')).toBeDefined()
  expect(validateParameterValue('bytes', 'A'.repeat(16 * 1024 * 1024))).toBeUndefined()
})

test('catalog pagination, chunk reads/writes, conflicts, clearing and cancellation', async () => {
  let parked = true
  const values: Record<string, unknown> = { ...Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`Fork${i}`, i])), SshEnabled: false }
  const call = demoParameters(
    () => values,
    () => parked,
    (name, value) => {
      values[name] = value
    },
  )
  const client = { callMethod: (_device: string, method: string, params: unknown) => call(method, params) } as AppClient
  const signal = new AbortController().signal
  let parameters: DeviceParameter[] = []
  await loadParameterCatalog(client, 'device', signal, (values) => {
    parameters = values
  })
  expect(parameters).toHaveLength(77)
  let parameter = parameters.find((value) => value.name === 'DemoLargeText')!
  expect(parameter.revision.length).toBeLessThan(64)
  expect((await loadParameterValue(client, 'device', parameter, signal)).length).toBeGreaterThan(8192)
  const text = '🙂ä'.repeat(4000)
  const saved = await saveParameterValue(client, 'device', parameter, text, signal)
  expect(await loadParameterValue(client, 'device', saved, signal)).toBe(text)
  await expect(saveParameterValue(client, 'device', parameter, 'stale', signal)).rejects.toThrow('changed')
  parameter = await saveParameterValue(client, 'device', saved, null, signal)
  expect(parameter.isSet).toBe(false)
  parked = false
  expect((await saveParameterValue(client, 'device', parameter, 'new', signal)).isSet).toBe(true)
  const ssh = parameters.find((value) => value.name === 'SshEnabled')!
  expect(ssh.requiresIgnitionOff).toBe(true)
  await expect(saveParameterValue(client, 'device', ssh, 'true', signal)).rejects.toThrow('ignition off')
  parked = true
  expect((await saveParameterValue(client, 'device', ssh, 'true', signal)).value).toBe('true')
  const abort = new AbortController()
  abort.abort()
  await expect(loadParameterCatalog(client, 'device', abort.signal, () => {})).rejects.toThrow()
})
