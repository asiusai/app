import { MediaManifest } from './schema.ts'
import { verifyMediaManifest } from './crypto.ts'
export const MEDIA_INDEX_BYTES = 65536
export async function readMediaIndex(bytes: Uint8Array, owner: string, path: string) {
  if (bytes.length !== MEDIA_INDEX_BYTES) throw new Error('Incomplete recording index')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()
  if (view.getUint32(0) !== MEDIA_INDEX_BYTES || decoder.decode(bytes.subarray(4, 24)) !== 'uuidASIUS-INDEX-V001') throw new Error('Invalid recording index')
  const length = view.getUint32(24)
  if (length > MEDIA_INDEX_BYTES - 28) throw new Error('Invalid recording index length')
  const manifest = MediaManifest.parse(JSON.parse(decoder.decode(bytes.subarray(28, 28 + length))))
  if (manifest.owner !== owner || manifest.path !== path || !(await verifyMediaManifest(manifest))) throw new Error('Invalid device signature on recording index')
  return manifest
}
