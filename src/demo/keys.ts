import { unwrapAccessKey, updateAccessReaders } from '../storage/crypto.ts'
import { createStorageIdentity, type StorageIdentity, type StorageReader } from '../storage/key-wrap.ts'
import type { AccessDocument } from '../storage/schema.ts'
import { demoRecording } from './recording.ts'

// The demo device's root secret is public: the demo device is not a real device.
// tools/demo-recording in the monorepo stores the demo drive with the same seed.
const SEED = 'asius demo device 1'
let device: Promise<StorageIdentity> | undefined

/** The demo device's identity, recording key, and signing key. */
export const demoDeviceIdentity = () => {
  device ??= crypto.subtle.digest('SHA-512', new TextEncoder().encode(SEED)).then((seed) => createStorageIdentity(new Uint8Array(seed)))
  return device
}

/** The access document a device publishes after it authorized these apps: each gets a grant for the recording keys. */
export const demoAccess = async (readers: StorageReader[]) =>
  updateAccessReaders({ identity: await demoDeviceIdentity(), document: demoRecording.access, readers, authorizedApps: readers.map((reader) => reader.publicKey), now: demoRecording.access.updatedAt + 1 })

/** Opens a recording folder key with a reader's own grant, as the app does with its identity. */
export const unwrapDemoKey = (document: AccessDocument, keyId: string, identity: StorageIdentity) => unwrapAccessKey({ document, keyId, identity })
