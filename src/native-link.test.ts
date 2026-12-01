import { expect, test } from 'bun:test'
import { nativeLinkPath } from './native-link.ts'

test('native links accept app routes and reject proxy documents and foreign origins', () => {
  expect(nativeLinkPath('https://app.asius.ai/pair#token=abc')).toBe('/pair#token=abc')
  expect(nativeLinkPath('https://app.asius.ai/pair/approve#screen=abc')).toBe('/pair/approve#screen=abc')
  expect(nativeLinkPath('https://app.asius.ai/pair/phone')).toBe('/pair/phone')
  expect(nativeLinkPath('https://app.asius.ai/pair/qr')).toBe('/pair/qr')
  expect(nativeLinkPath('https://app.asius.ai/3kjfVhjCZQuJfJYAcEEuMNXKEZ73jwENyj7mdm4WtF3M/routes')).toBe('/3kjfVhjCZQuJfJYAcEEuMNXKEZ73jwENyj7mdm4WtF3M/routes')
  for (const url of [
    'https://evil.test/pair',
    'https://app.asius.ai.evil.test/pair',
    'http://app.asius.ai/pair',
    'javascript:alert(1)',
    'https://app.asius.ai/_capacitor_http_interceptor_?u=https://evil.test',
    'https://app.asius.ai/%5fcapacitor_http_interceptor_?u=x',
    'https://app.asius.ai//evil.test',
    'https://user@app.asius.ai/pair',
  ])
    expect(nativeLinkPath(url)).toBeUndefined()
})
