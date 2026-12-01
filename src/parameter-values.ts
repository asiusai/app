import { ParamCatalog, ParamChunk, ParamWriteResult, type DeviceParameter } from './openpilot-methods.ts'
import type { AppClient } from './app-client.ts'

export const parameterTypes: Record<string, string> = { bool: 'Boolean', int: 'Integer', float: 'Decimal', string: 'Text', time: 'Date & time', json: 'JSON', bytes: 'Binary' }
export const initialParameterValue = (param: DeviceParameter) => param.value ?? param.defaultValue ?? { bool: 'false', int: '0', float: '0', json: '{}', bytes: '', time: '', string: '' }[param.type] ?? ''
export const encodeParameterChunk = (bytes: Uint8Array) => {
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(text)
}
export const decodeParameterChunk = (chunk: string) => Uint8Array.from(atob(chunk), (character) => character.charCodeAt(0))

export function validateParameterValue(type: string, value: string): string | undefined {
  if (type === 'bool') return ['true', 'false'].includes(value) ? undefined : 'Choose on or off.'
  if (type === 'int') return /^[+-]?\d+$/.test(value) ? undefined : 'Enter a whole number.'
  if (type === 'float') return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) && Number.isFinite(Number(value)) ? undefined : 'Enter a finite number.'
  if (type === 'time') return value.includes('T') && Number.isFinite(Date.parse(value)) ? undefined : 'Enter a date and time.'
  if (type === 'json') {
    try {
      const parsed = JSON.parse(value, (_key, item) => {
        if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Invalid number')
        return item
      })
      if (parsed !== null && typeof parsed === 'object') return
    } catch {}
    return 'Enter a valid JSON object or array.'
  }
  if (type === 'bytes') return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value) ? undefined : 'Enter valid base64 data or choose a binary file.'
  return type === 'string' ? undefined : 'This parameter type is not supported.'
}

export async function loadParameterCatalog(client: AppClient, device: string, signal: AbortSignal, receive: (params: DeviceParameter[], total: number) => void) {
  const entries = new Map<string, DeviceParameter>()
  let after = ''
  for (;;) {
    signal.throwIfAborted()
    const page = ParamCatalog.parse(await client.callMethod(device, 'getParamCatalog', { after, limit: 24 }))
    signal.throwIfAborted()
    for (const parameter of page.params) entries.set(parameter.name, parameter)
    receive([...entries.values()], page.total)
    if (!page.next) return
    if (page.next <= after) throw new Error('The device returned an invalid parameter page.')
    after = page.next
  }
}

export async function loadParameterValue(client: AppClient, device: string, parameter: DeviceParameter, signal: AbortSignal) {
  if (parameter.size <= 256) return initialParameterValue(parameter)
  const parts: Uint8Array[] = []
  let offset = 0
  for (;;) {
    signal.throwIfAborted()
    const value = ParamChunk.parse(await client.callMethod(device, 'readParamValue', { name: parameter.name, revision: parameter.revision, offset }))
    signal.throwIfAborted()
    const bytes = decodeParameterChunk(value.chunk)
    if (value.nextOffset !== offset + bytes.length || (!value.done && !bytes.length)) throw new Error('The device returned an incomplete value. Refresh and try again.')
    parts.push(bytes)
    offset = value.nextOffset
    if (value.done) break
  }
  const bytes = new Uint8Array(offset)
  let position = 0
  for (const part of parts) {
    bytes.set(part, position)
    position += part.length
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export async function saveParameterValue(client: AppClient, device: string, parameter: DeviceParameter, value: string | null, signal: AbortSignal) {
  if (value !== null) {
    const error = validateParameterValue(parameter.type, value)
    if (error) throw new Error(error)
  }
  const bytes = new TextEncoder().encode(value ?? '')
  if (bytes.length > 16 * 1024 * 1024) throw new Error('Parameter value exceeds 16 MB.')
  const uploadId = crypto.randomUUID()
  let offset = 0
  for (;;) {
    signal.throwIfAborted()
    const part = bytes.subarray(offset, offset + 8192)
    const final = offset + part.length === bytes.length
    const result = ParamWriteResult.parse(await client.callMethod(device, 'writeParamValue', { name: parameter.name, revision: parameter.revision, uploadId, offset, chunk: encodeParameterChunk(part), final, clear: value === null }))
    signal.throwIfAborted()
    if (result.nextOffset !== offset + part.length) throw new Error('The device did not accept this value. Refresh and try again.')
    offset = result.nextOffset
    if (final) {
      if (!result.parameter) throw new Error('The device did not confirm the saved value. Refresh before retrying.')
      return result.parameter
    }
  }
}
