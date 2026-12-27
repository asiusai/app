import { toBase64Url } from './device/helpers.ts'
import { canonical } from './device/session.ts'
import { createStorageIdentity } from './storage/key-wrap.ts'

export const MCP_TOKEN_PREFIX = 'asius_mcp_v1.'

export type GeneratedAgentKey = {
  seed: string
  publicKey: string
  storagePublicKey: string
  token: string
}

/** Generate a fresh 64-byte Asius peer seed in memory, derive its public keys, and build a self-contained MCP Bearer token. */
export async function generateAgentKey(device: string, options: { apiHost?: string; storageHost?: string } = {}): Promise<GeneratedAgentKey> {
  const root = crypto.getRandomValues(new Uint8Array(64))
  let identity: Awaited<ReturnType<typeof createStorageIdentity>> | undefined
  try {
    identity = await createStorageIdentity(root)
    const seed = toBase64Url(root)
    const payload = {
      v: 1,
      s: seed,
      d: device,
      ...(options.apiHost && options.apiHost !== 'https://api.asius.ai' ? { a: options.apiHost.replace(/\/$/, '') } : {}),
      ...(options.storageHost && options.storageHost !== 'https://storage.asius.ai' ? { t: options.storageHost.replace(/\/$/, '') } : {}),
    }
    const token = MCP_TOKEN_PREFIX + toBase64Url(new TextEncoder().encode(canonical(payload)))
    return {
      seed,
      publicKey: identity.publicKey,
      storagePublicKey: identity.storagePublicKey,
      token,
    }
  } finally {
    root.fill(0)
    identity?.signingKey.fill(0)
    identity?.storageKey.fill(0)
  }
}
