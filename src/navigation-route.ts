import { z } from 'zod'
import type { AppClient } from './app-client.ts'
import { Coordinates, Destination, RoutePreview } from './navigation-api.ts'

export const NavigationRouteState = z.object({
  status: z.enum(['idle', 'loading', 'waitingForGps', 'ready', 'error']),
  destination: Coordinates.optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  origin: Coordinates.nullish(),
  lastKnown: z.boolean().optional(),
  error: z.string().optional(),
})
const Chunk = z.object({
  revision: z.string(),
  offset: z.number().int(),
  total: z
    .number()
    .int()
    .positive()
    .max(8 * 1024 * 1024),
  chunk: z.string().max(4096),
  nextOffset: z.number().int(),
  done: z.boolean(),
})

/** Fetch only a changed device revision. Each reply leaves room for live telemetry. */
async function readRouteData(client: AppClient, device: string, method: 'getNavigationRoute' | 'getNavigationPreview', revision: string, signal: AbortSignal) {
  let offset = 0
  let packed: Uint8Array | undefined
  while (true) {
    signal.throwIfAborted()
    const reply = Chunk.parse(await client.callMethod(device, method, { revision, offset }))
    signal.throwIfAborted()
    const bytes = Uint8Array.from(atob(reply.chunk), (value) => value.charCodeAt(0))
    packed ??= new Uint8Array(reply.total)
    if (
      reply.revision !== revision ||
      reply.offset !== offset ||
      reply.total !== packed.length ||
      !bytes.length ||
      reply.nextOffset !== offset + bytes.length ||
      reply.nextOffset > packed.length ||
      reply.done !== (reply.nextOffset === packed.length)
    )
      throw new Error('Route changed during transfer. Retrying.')
    packed.set(bytes, offset)
    offset = reply.nextOffset
    if (reply.done) break
  }
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', packed as Uint8Array<ArrayBuffer>)), (value) => value.toString(16).padStart(2, '0')).join('')
  if (digest !== revision) throw new Error('Route integrity check failed.')
  const reader = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > 8 * 1024 * 1024) throw new Error('Route is too large.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  const data = new Uint8Array(size)
  let index = 0
  for (const chunk of chunks) {
    data.set(chunk, index)
    index += chunk.length
  }
  signal.throwIfAborted()
  return JSON.parse(new TextDecoder().decode(data))
}

export async function readDeviceRoute(client: AppClient, device: string, revision: string, signal: AbortSignal) {
  return RoutePreview.parse(await readRouteData(client, device, 'getNavigationRoute', revision, signal))
}

export async function readDevicePreview(client: AppClient, device: string, destination: Destination, signal: AbortSignal) {
  signal.throwIfAborted()
  const preview = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), origin: Coordinates, lastKnown: z.boolean() }).parse(await client.callMethod(device, 'previewNavigation', destination, 110_000))
  signal.throwIfAborted()
  const { routes } = z.object({ routes: z.array(RoutePreview).min(1).max(3) }).parse(await readRouteData(client, device, 'getNavigationPreview', preview.revision, signal))
  return { ...preview, routes }
}
