import { expect, test } from 'bun:test'
import { defaultServerUrls, loadServerUrls, normalizeServerUrls, relayUrl, saveServerUrls, SERVER_URLS_STORAGE_KEY, hostedServerUrls, usesHostedServices } from './server-urls.ts'

test('server URLs persist together and normalize ports and trailing slashes', () => {
  const values = { api: ' https://API.example:443/ ', storage: 'https://storage.example:8443/' }
  const storage = new Map<string, string>()
  saveServerUrls(values, { setItem: (key, value) => storage.set(key, value) })
  expect(storage.has(SERVER_URLS_STORAGE_KEY)).toBe(true)
  expect(loadServerUrls({ getItem: (key) => storage.get(key) ?? null })).toEqual({ api: 'https://api.example', storage: 'https://storage.example:8443' })
})

test('the relay uses the API host over WebSocket', () => {
  expect(relayUrl('https://api.example:8443')).toBe('wss://api.example:8443')
  expect(relayUrl('')).toBe('')
  expect(relayUrl('http://127.0.0.1:8787')).toBe('ws://127.0.0.1:8787')
})

test('reject unsafe protocols, credentials, URL suffixes and paths', () => {
  for (const storage of [
    'http://storage.example',
    'https://user@storage.example',
    'https://storage.example/api',
    'https://storage.example?x',
    'https://storage.example#',
    'https://storage.example\\other',
    'https://storage.example/\nfoo',
    'not a URL',
  ]) {
    expect(() => normalizeServerUrls({ ...defaultServerUrls, storage })).toThrow('Storage URL')
  }
  for (const api of ['wss://api.example', 'http://api.example', 'https://api.example/path']) {
    expect(() => normalizeServerUrls({ ...defaultServerUrls, api })).toThrow('API URL')
  }
})

test('missing, corrupt and blocked storage keep defaults; failed saves surface errors', () => {
  for (const value of [null, '{', 'null', '{}', '{"storage":"http://example.com","api":"wss://example.com"}']) {
    expect(loadServerUrls({ getItem: () => value })).toEqual(defaultServerUrls)
  }
  expect(
    loadServerUrls({
      getItem: () => {
        throw new Error('blocked')
      },
    }),
  ).toEqual(defaultServerUrls)
  expect(() =>
    saveServerUrls(
      { ...defaultServerUrls },
      {
        setItem: () => {
          throw new Error('full')
        },
      },
    ),
  ).toThrow('full')
})

test('empty service URLs explicitly disable the API and storage without using defaults', () => {
  expect(normalizeServerUrls({ api: '', storage: '' })).toEqual({ api: '', storage: '' })
  expect(loadServerUrls({ getItem: () => '{"api":"","storage":""}' })).toEqual({ api: '', storage: '' })
})

test('hosted registration applies to either hosted endpoint but not custom or disabled services', () => {
  expect(usesHostedServices(hostedServerUrls)).toBe(true)
  expect(usesHostedServices({ api: hostedServerUrls.api, storage: '' })).toBe(true)
  expect(usesHostedServices({ api: 'https://custom.example', storage: hostedServerUrls.storage })).toBe(true)
  expect(usesHostedServices({ api: 'https://custom.example', storage: 'https://custom.example' })).toBe(false)
  expect(usesHostedServices({ api: '', storage: '' })).toBe(false)
  expect(normalizeServerUrls({ api: '  ', storage: ' ' })).toEqual({ api: '', storage: '' })
})
