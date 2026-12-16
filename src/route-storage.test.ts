import { expect, test } from 'bun:test'
import { storageLabel, storageNotice } from './route-storage.tsx'
import type { StorageStatus } from './storage/schema.ts'

const status: StorageStatus = { uploadAllowed: true, blocked: false, usedBytes: 18_400_000_000, reservedBytes: 0, limitBytes: 20_000_000_000, retentionDays: 30, preserved: [], canManage: true }
test('route storage uses fixed decimal GB and includes reservations when checking the limit', () => {
  expect(storageLabel(status.usedBytes, status.limitBytes)).toBe('18.4 / 20 GB')
  expect(storageLabel(0, status.limitBytes)).toBe('0.0 / 20 GB')
  expect(storageNotice(status)).toBe('')
  expect(storageNotice({ ...status, reservedBytes: 1_600_000_000 })).toContain('storage is full')
  expect(storageNotice({ ...status, uploadAllowed: false })).toContain('enable Asius services')
  expect(storageNotice({ ...status, uploadAllowed: false, blocked: true })).toContain('blocked new uploads')
})
