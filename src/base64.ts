const encoder = new TextEncoder()

export const toBase64 = (data: Uint8Array | string) => {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export const fromBase64 = (data: string) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
