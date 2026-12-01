import type { DeviceParameter } from './openpilot-methods.ts'
import { decodeParameterChunk, encodeParameterChunk, validateParameterValue } from './parameter-values.ts'

export function demoParameters(snapshot: () => Record<string, unknown>, parked: () => boolean, save: (name: string, value: unknown) => void, options: { restricted?: Set<string>; protected?: Set<string> } = {}) {
  const restricted = options.restricted ?? new Set(['SshEnabled', 'AdbEnabled', 'JoystickDebugMode', 'LongitudinalManeuverMode', 'LateralManeuverMode', 'UpdaterTargetBranch'])
  const overrides = new Map<string, string | null>()
  const revisions = new Map<string, number>()
  const uploads = new Map<string, { name: string; revision: string; clear: boolean; parts: Uint8Array[]; offset: number; expires: number }>()
  const samples: Record<string, { type: string; value: string }> = {
    DemoDecimal: { type: 'float', value: '1.25' },
    DemoSettings: { type: 'json', value: '{"enabled":true,"level":2}' },
    DemoTimestamp: { type: 'time', value: '2026-09-25T12:30:00+00:00' },
    DemoBinary: { type: 'bytes', value: 'AQIDBA==' },
    DemoLargeText: { type: 'string', value: 'A larger parameter value.\n'.repeat(400) },
    DemoText: { type: 'string', value: 'Asius demo' },
  }
  const entries = () => {
    const source: Record<string, { type: string; value: string }> = { ...samples }
    for (const [name, value] of Object.entries(snapshot()))
      source[name] = {
        type: typeof value === 'boolean' ? 'bool' : typeof value === 'number' ? (Number.isInteger(value) ? 'int' : 'float') : value && typeof value === 'object' ? 'json' : 'string',
        value: value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''),
      }
    return Object.entries(source)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, definition]): DeviceParameter => {
        const value = overrides.has(name) ? overrides.get(name)! : definition.value
        const size = new TextEncoder().encode(value ?? definition.value).length
        return {
          name,
          type: definition.type,
          value: size <= 256 ? value : null,
          defaultValue: new TextEncoder().encode(definition.value).length <= 256 ? definition.value : null,
          isSet: value !== null,
          size,
          revision: `${revisions.get(name) ?? 0}:${Array.from(definition.value).reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 0)}`,
          readOnlyReason: options.protected?.has(name) ? 'Managed by the device' : null,
          requiresIgnitionOff: restricted.has(name),
        }
      })
  }
  return async (method: string, params: any = {}) => {
    for (const [id, upload] of uploads) if (upload.expires < performance.now()) uploads.delete(id)
    const all = entries()
    if (method === 'getParamCatalog') {
      const remaining = all.filter((param) => !params.after || param.name > params.after)
      const page = remaining.slice(0, params.limit ?? 24)
      return { params: page, next: page.length < remaining.length ? page.at(-1)!.name : null, total: all.length, canEdit: true }
    }
    const parameter = all.find((entry) => entry.name === params.name)
    if (!parameter) throw new Error('Unknown parameter')
    if (params.revision !== parameter.revision) throw new Error('This value changed on the device. Refresh it before saving.')
    if (method === 'readParamValue') {
      const source = snapshot()[parameter.name]
      const text = overrides.get(parameter.name) ?? samples[parameter.name]?.value ?? (typeof source === 'object' && source !== null ? JSON.stringify(source) : String(source ?? ''))
      const bytes = new TextEncoder().encode(text),
        offset = params.offset ?? 0
      if (offset > bytes.length) throw new Error('Invalid parameter offset')
      const part = bytes.subarray(offset, offset + 8192)
      return { chunk: encodeParameterChunk(part), nextOffset: offset + part.length, done: offset + part.length === bytes.length }
    }
    if (method !== 'writeParamValue') throw new Error('Unknown parameter method')
    if (parameter.readOnlyReason) throw new Error(parameter.readOnlyReason)
    if (parameter.requiresIgnitionOff && !parked()) throw new Error('Turn ignition off before editing this parameter.')
    if (!/^[\w-]{1,128}$/.test(params.uploadId) || (!uploads.has(params.uploadId) && uploads.size >= 8)) throw new Error('Invalid parameter upload')
    const upload = uploads.get(params.uploadId) ?? { name: parameter.name, revision: parameter.revision, clear: !!params.clear, parts: [], offset: 0, expires: performance.now() + 60000 }
    if (upload.name !== parameter.name || upload.offset !== params.offset || upload.revision !== params.revision || upload.clear !== !!params.clear) throw new Error('Invalid parameter chunk')
    const bytes = decodeParameterChunk(params.chunk)
    if (bytes.length > 8192 || upload.offset + bytes.length > 16 * 1024 * 1024) throw new Error('Parameter value is too large')
    upload.parts.push(bytes)
    upload.offset += bytes.length
    uploads.set(params.uploadId, upload)
    if (!params.final) return { nextOffset: upload.offset, parameter: null }
    uploads.delete(params.uploadId)
    const joined = new Uint8Array(upload.offset)
    let offset = 0
    for (const part of upload.parts) {
      joined.set(part, offset)
      offset += part.length
    }
    const value = new TextDecoder().decode(joined)
    const error = params.clear ? undefined : validateParameterValue(parameter.type, value)
    if (error) throw new Error(error)
    if (parameter.name in snapshot()) {
      save(parameter.name, params.clear ? null : parameter.type === 'bool' ? value === 'true' : ['int', 'float'].includes(parameter.type) ? Number(value) : parameter.type === 'json' ? JSON.parse(value) : value)
    } else overrides.set(parameter.name, params.clear ? null : value)
    revisions.set(parameter.name, (revisions.get(parameter.name) ?? 0) + 1)
    return { nextOffset: offset, parameter: entries().find((entry) => entry.name === parameter.name)! }
  }
}
