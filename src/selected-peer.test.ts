import { expect, test } from 'bun:test'
import { isSelectedPeer, selectedDeviceId } from './selected-peer.ts'

test('routes updates by public key when device labels match', () => {
  const selectedPublicKey = 'device-a'
  const updates = [
    { publicKey: 'device-a', label: 'one', dongleId: 'dongle-a' },
    { publicKey: 'device-b', label: 'one', dongleId: 'dongle-b' },
    { publicKey: 'device-a', label: 'one', dongleId: 'dongle-a' },
    { publicKey: 'device-b', label: 'one', dongleId: 'dongle-b' },
  ]

  const displayedDongleIds = updates.filter((update) => isSelectedPeer(selectedPublicKey, update.publicKey)).map((update) => update.dongleId)

  expect(displayedDongleIds).toEqual(['dongle-a', 'dongle-a'])
})

test('rejects updates when no device is selected', () => {
  expect(isSelectedPeer('', 'device-a')).toBe(false)
})

test('shows the selected public key before device state arrives', () => {
  expect(selectedDeviceId('device-b')).toBe('device-b')
  expect(selectedDeviceId('device-b', 'reported-b')).toBe('reported-b')
})
