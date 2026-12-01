export const hostedServerUrls = { api: 'https://api.asius.ai', storage: 'https://storage.asius.ai' } as const
export const usesHostedServices = (urls: ServerUrls) => urls.api === hostedServerUrls.api || urls.storage === hostedServerUrls.storage
/** The API origin serves the relay, registration and navigation. Storage holds recordings. */
export type ServerUrls = { api: string; storage: string }
/** The relay uses the API host over WebSocket. An empty API URL disables the relay. Local test builds can use http. */
export const relayUrl = (api: string) => api.replace(/^http/, 'ws')
export const SERVER_URLS_STORAGE_KEY = 'asius-server-urls'

const env = import.meta.env as Record<string, string | undefined>
export const defaultServerUrls: Readonly<ServerUrls> = {
  api: env.VITE_API_ORIGIN ?? 'https://api.asius.ai',
  storage: env.VITE_STORAGE_API_ORIGIN ?? 'https://storage.asius.ai',
}

export function normalizeServerUrls(values: ServerUrls): ServerUrls {
  const normalize = (value: string, service: keyof ServerUrls) => {
    if (typeof value === 'string' && !value.trim()) return ''
    const protocol = 'https:'
    const message = `${service === 'api' ? 'API' : 'Storage'} URL must use ${protocol}// with a host and optional port.`
    let url: URL
    try {
      if (typeof value !== 'string' || /[\\\s?#@]/.test(value.trim()) || !/^[a-z]+:\/\/[^/]+\/?$/i.test(value.trim())) throw new Error(message)
      url = new URL(value.trim())
    } catch {
      throw new Error(message)
    }
    if (url.protocol !== protocol || !url.hostname || url.username || url.password || url.pathname !== '/') throw new Error(message)
    return url.origin
  }
  return { api: normalize(values.api, 'api'), storage: normalize(values.storage, 'storage') }
}

export function loadServerUrls(storage?: Pick<Storage, 'getItem'>): ServerUrls {
  try {
    const saved = (storage ?? localStorage).getItem(SERVER_URLS_STORAGE_KEY)
    if (saved) return normalizeServerUrls(JSON.parse(saved))
  } catch {
    // Corrupt or unavailable storage must not prevent app startup.
  }
  return { ...defaultServerUrls }
}

export function saveServerUrls(values: ServerUrls, storage: Pick<Storage, 'setItem'> = localStorage) {
  const normalized = normalizeServerUrls(values)
  storage.setItem(SERVER_URLS_STORAGE_KEY, JSON.stringify(normalized))
}

// Keep each page on one set of servers until all its sessions and clients restart.
export const serverUrls: Readonly<ServerUrls> = loadServerUrls()
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === SERVER_URLS_STORAGE_KEY || event.key === null) {
      const next = loadServerUrls()
      if (next.api !== serverUrls.api || next.storage !== serverUrls.storage) window.location.reload()
    }
  })
}
