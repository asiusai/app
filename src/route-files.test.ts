import { expect, test } from 'bun:test'
import { routeFiles } from './route-files.tsx'

test('missing route recordings use the device filenames', () => {
  const files = routeFiles([{ path: 'routes/test-route/0/qlog.zst', name: 'qlog.zst', segment: 0, contentType: 'application/zstd', plaintextLength: 10, encryptedLength: 26, checksumSha256: 'A'.repeat(43), registeredAt: 0 }], 'test-route')
  expect(files.map((file) => file.name).sort()).toEqual(['dcamera.mp4', 'ecamera.mp4', 'fcamera.mp4', 'qcamera.mp4', 'qlog.zst', 'rlog.zst'])
  expect(files.find((file) => file.name === 'qcamera.mp4')).toMatchObject({ path: 'routes/test-route/0/qcamera.mp4', expected: true })
})
