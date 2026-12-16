/** Protocol versions, one constant each. Registry: vamos docs/vamosd.md. The current numbers are final for 1.0. */

/** App session messages (field v): src/device/session.ts. */
export const SESSION_PROTOCOL = 7
/** Bluetooth wire: plain hello, status characteristic, frames. */
export const BLUETOOTH_PROTOCOL = 1
/** Live-state status stream packets. */
export const STATUS_PROTOCOL = 1
/** Storage documents and key grants: the shared API schema. */
export { STORAGE_PROTOCOL } from '@asiusai/api/schema'
/** Every Asius device type starts with this prefix (asius-v0, asius-v1, ...). The app accepts all of them. */
export const DEVICE_TYPE_PREFIX = 'asius-'
