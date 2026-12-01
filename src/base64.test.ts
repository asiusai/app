import { expect, test } from 'bun:test'
import { fromBase64, toBase64 } from './base64'

test('terminal input preserves Unicode and control characters', () => {
  const input = 'Tere, õäöü! 日本語 🐉\r\n\x1b[A\0'
  expect(toBase64(input)).toBe(Buffer.from(input).toString('base64'))
  expect(new TextDecoder().decode(fromBase64(toBase64(input)))).toBe(input)
})

test('terminal output preserves all bytes in large frames', () => {
  const bytes = Uint8Array.from({ length: 256 * 1024 }, (_, index) => index % 256)
  const encoded = Buffer.from(bytes).toString('base64')
  expect(toBase64(bytes)).toBe(encoded)
  expect(fromBase64(encoded)).toEqual(bytes)
  expect(toBase64('')).toBe('')
  expect(fromBase64('')).toEqual(new Uint8Array())
})
