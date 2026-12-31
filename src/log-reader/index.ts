import * as capnp from 'capnp-ts'
import * as Log from './capnp/log.capnp'
import { Decompress } from 'fzstd'
import type * as WasmBz2 from '@commaai/wasm-bz2'

// --- Types ---

type CapnpStructClass = {
  _capnp: { displayName: string }
  [key: string]: any
}

const textDecoder = new TextDecoder()

type ProtoField = { method: string; name: string; isMethod: string; capsName: string }
type ProtoInfo = {
  allFields: ProtoField[]
  commonFields: ProtoField[]
  unionFields: ProtoField[]
  unionByWhich: Map<number, ProtoField[]>
}
const protoInfoCache = new WeakMap<object, ProtoInfo>()

const getProtoInfo = (proto: Record<string, any>, struct: CapnpStructClass): ProtoInfo => {
  let cached = protoInfoCache.get(proto)
  if (cached) return cached
  const allFields: ProtoField[] = []
  const commonFields: ProtoField[] = []
  const unionFields: ProtoField[] = []
  for (const method of Object.getOwnPropertyNames(proto)) {
    if (!method.startsWith('get') || method.length <= 3) continue
    const name = method.slice(3)
    let capsName = ''
    let wasLower = false
    for (let i = 0; i < name.length; ++i) {
      if (name[i].toLowerCase() !== name[i]) {
        if (wasLower) capsName += '_'
        wasLower = false
      } else wasLower = true
      capsName += name[i].toUpperCase()
    }
    const field: ProtoField = { method, name, isMethod: `is${name}`, capsName }
    allFields.push(field)
    if (typeof proto[field.isMethod] === 'function' || struct[capsName] !== undefined) unionFields.push(field)
    else commonFields.push(field)
  }
  cached = { allFields, commonFields, unionFields, unionByWhich: new Map() }
  protoInfoCache.set(proto, cached)
  return cached
}

// --- Helpers ---

const defineLazyField = (data: Record<string, any>, capnpObject: any, method: string, name: string) => {
  Object.defineProperty(data, name, {
    enumerable: true,
    configurable: true,
    get: () => {
      let value = capnpObject[method]()

      if (value?.constructor) {
        // Constructor names change in minified browser bundles.
        if (value instanceof capnp.Uint64) {
          const bits = value.toDataView() as DataView
          value = (value instanceof capnp.Int64 ? bits.getBigInt64(0, true) : bits.getBigUint64(0, true)).toString()
        } else if (value instanceof capnp.Data) {
          const uint8 = value.toUint8Array()
          let binary = ''
          const len = uint8.byteLength
          for (let i = 0; i < len; i++) binary += String.fromCharCode(uint8[i])
          value = btoa(binary)
        } else if (value.constructor === capnp.Pointer) {
          try {
            let dataArr = capnp.Data.fromPointer(value).toUint8Array()
            if (dataArr.byteLength > 0 && dataArr[dataArr.byteLength - 1] === 0) {
              dataArr = dataArr.subarray(0, dataArr.byteLength - 1)
            }
            value = textDecoder.decode(dataArr)
          } catch {
            value = undefined
          }
        } else {
          value = toJSON(value)
        }
      }

      Object.defineProperty(data, name, {
        configurable: false,
        writable: false,
        value: value,
      })
      return value
    },
  })
}

export const toJSON = (capnpObject: any, struct?: CapnpStructClass): any => {
  if (typeof capnpObject !== 'object' || !capnpObject._capnp) return capnpObject
  if (Array.isArray(capnpObject)) return capnpObject.map((x) => toJSON(x))
  if (capnpObject.constructor._capnp.displayName.startsWith('List')) {
    const len = capnpObject.getLength()
    const out = new Array(len)
    for (let i = 0; i < len; i++) out[i] = toJSON(capnpObject.get(i))
    return out
  }

  if (!struct) struct = capnpObject.constructor as CapnpStructClass

  const which = capnpObject.which ? capnpObject.which() : -1
  const data: Record<string, any> = {}
  const info = getProtoInfo(Object.getPrototypeOf(capnpObject), struct)

  if (which === -1) {
    for (let i = 0; i < info.allFields.length; i++) {
      const f = info.allFields[i]
      defineLazyField(data, capnpObject, f.method, f.name)
    }
    return data
  }

  for (let i = 0; i < info.commonFields.length; i++) {
    const f = info.commonFields[i]
    defineLazyField(data, capnpObject, f.method, f.name)
  }

  let active = info.unionByWhich.get(which)
  if (active === undefined) {
    active = []
    for (let i = 0; i < info.unionFields.length; i++) {
      const f = info.unionFields[i]
      const isField = capnpObject[f.isMethod]
      // Generated union predicates also handle names such as qRoadEncodeIdx,
      // whose enum spelling cannot be inferred from capitalization reliably.
      if (typeof isField === 'function' ? isField.call(capnpObject) : struct[f.capsName] === which) {
        active.push(f)
      }
    }
    info.unionByWhich.set(which, active)
  }
  for (let i = 0; i < active.length; i++) {
    const f = active[i]
    defineLazyField(data, capnpObject, f.method, f.name)
  }

  return data
}

const readUint32LE = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0

const getMessageSize = (bytes: Uint8Array, offset = 0, byteLength = bytes.length - offset): number | null => {
  if (byteLength < 8) return null
  const segmentCount = readUint32LE(bytes, offset) + 1
  if (segmentCount < 1 || segmentCount > 512) return null
  const headerSize = 4 + segmentCount * 4
  const paddedHeaderSize = (headerSize + 7) & ~7
  if (byteLength < paddedHeaderSize) return null

  let totalBodySize = 0
  for (let i = 0; i < segmentCount; i++) {
    const segmentWords = readUint32LE(bytes, offset + 4 + i * 4)
    totalBodySize += segmentWords * 8
  }
  return paddedHeaderSize + totalBodySize
}

// --- Streaming Logic ---

const ZSTD_MAGIC = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd])

const createZstdDecompressor = (onTruncated: (error: Error) => void) => {
  let decompressor: Decompress

  return new TransformStream<Uint8Array, Uint8Array>({
    start: (controller) => {
      decompressor = new Decompress((chunk) => controller.enqueue(chunk))
    },
    transform: (chunk) => decompressor.push(chunk),
    flush: () => {
      try {
        decompressor.push(new Uint8Array(0), true)
      } catch (error) {
        if (!(error instanceof Error) || (error as Error & { code?: number }).code !== 5) throw error
        // A stream error discards queued output. Drain all complete blocks before
        // reporting the incomplete tail to the reader.
        onTruncated(error)
      }
    },
  })
}

const BZ2_MAGIC = new Uint8Array([0x42, 0x5a, 0x68])

const createBz2Decompressor = () => {
  let ref: WasmBz2.Stream | undefined
  let wasm: typeof import('@commaai/wasm-bz2') | undefined

  return new TransformStream<Uint8Array, Uint8Array>({
    start: async (controller) => {
      wasm = await import('@commaai/wasm-bz2')
      ref = await wasm.start()
      ref.onData((chunk: Uint8Array) => controller.enqueue(chunk))
    },
    transform: (chunk) => {
      if (ref) wasm?.sendNextChunk(ref, chunk)
    },
    flush: async () => {
      if (ref && wasm) {
        wasm.flush(ref)
        await wasm.finish(ref)
      }
    },
  })
}

const getSmartLogStream = async (inputStream: ReadableStream<Uint8Array>, onTruncated: (error: Error) => void): Promise<ReadableStream<Uint8Array>> => {
  const reader = inputStream.getReader()
  const { value: firstChunk, done } = await reader.read()

  if (done) {
    reader.releaseLock()
    return new ReadableStream()
  }

  let isZstd = false
  if (firstChunk.length >= 4) {
    isZstd = firstChunk[0] === ZSTD_MAGIC[0] && firstChunk[1] === ZSTD_MAGIC[1] && firstChunk[2] === ZSTD_MAGIC[2] && firstChunk[3] === ZSTD_MAGIC[3]
  }

  let isBz2 = false
  if (firstChunk.length >= 3) {
    isBz2 = firstChunk[0] === BZ2_MAGIC[0] && firstChunk[1] === BZ2_MAGIC[1] && firstChunk[2] === BZ2_MAGIC[2]
  }

  const stitchedStream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(firstChunk)
    },
    pull: async (controller) => {
      try {
        const { value, done } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (e) {
        controller.error(e)
      }
    },
    cancel: (reason) => {
      reader.cancel(reason)
    },
  })

  if (isZstd) return stitchedStream.pipeThrough(createZstdDecompressor(onTruncated))
  if (isBz2) return stitchedStream.pipeThrough(createBz2Decompressor())
  return stitchedStream
}

let eventKindByWhich: Map<number, string> | undefined

export const getEventKindName = (which: number): string | undefined => {
  if (!eventKindByWhich) {
    eventKindByWhich = new Map()
    const proto = Log.Event.prototype as Record<string, any>
    const isMethods: { method: string; name: string }[] = []
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key.startsWith('is') && key.length > 2 && typeof proto[key] === 'function') {
        isMethods.push({ method: key, name: key.slice(2) })
      }
    }
    const msg = new capnp.Message()
    const ev = msg.initRoot(Log.Event)
    for (const value of Object.values(Log.Event_Which)) {
      if (typeof value !== 'number') continue
      capnp.Struct.setUint16(8, value, ev)
      for (let i = 0; i < isMethods.length; i++) {
        if ((ev as any)[isMethods[i].method]()) {
          eventKindByWhich.set(value, isMethods[i].name)
          break
        }
      }
    }
  }
  return eventKindByWhich.get(which)
}

class ChunkBuffer {
  private chunks: Uint8Array[] = []
  private totalLength = 0
  private offset = 0 // Offset in the first chunk
  peekSize = 0
  peekWhich = -1

  add(chunk: Uint8Array) {
    if (chunk.length === 0) return
    this.chunks.push(chunk)
    this.totalLength += chunk.length
  }

  get length() {
    return this.totalLength
  }

  peekHeader(): boolean {
    if (this.totalLength < 8) return false
    const first = this.chunks[0]
    const avail = first.length - this.offset
    if (avail >= 8) {
      const segmentCount = readUint32LE(first, this.offset) + 1
      if (segmentCount < 1 || segmentCount > 512) return false
      const paddedHeaderSize = (4 + segmentCount * 4 + 7) & ~7
      if (avail >= paddedHeaderSize) {
        const seg0Bytes = readUint32LE(first, this.offset + 4) * 8
        let totalBodySize = seg0Bytes
        for (let i = 1; i < segmentCount; i++) {
          totalBodySize += readUint32LE(first, this.offset + 4 + i * 4) * 8
        }
        this.peekSize = paddedHeaderSize + totalBodySize
        let which = -1
        if (seg0Bytes >= 8 && avail >= paddedHeaderSize + 8) {
          const dataStart = this.offset + paddedHeaderSize
          const ptrLo = readUint32LE(first, dataStart)
          const ptrHi = readUint32LE(first, dataStart + 4)
          if ((ptrLo & 3) === 0 && (ptrLo !== 0 || ptrHi !== 0)) {
            const structData = dataStart + 8 + (ptrLo >> 2) * 8
            const dataWords = ptrHi & 0xffff
            if (structData >= dataStart && structData + dataWords * 8 <= dataStart + seg0Bytes && structData + 10 <= first.length) {
              which = dataWords >= 2 ? first[structData + 8] | (first[structData + 9] << 8) : 0
            }
          }
        }
        this.peekWhich = which
        return true
      }
    }
    const size = this.peekMessageSize()
    if (size === null) return false
    this.peekSize = size
    this.peekWhich = -1
    return true
  }

  skip(size: number): void {
    let remaining = size
    this.totalLength -= size
    while (remaining > 0) {
      const first = this.chunks[0]
      const avail = first.length - this.offset
      if (remaining < avail) {
        this.offset += remaining
        return
      }
      remaining -= avail
      this.chunks.shift()
      this.offset = 0
    }
  }

  peekMessageSize(): number | null {
    if (this.totalLength < 8) return null
    const first = this.chunks[0]
    const avail = first.length - this.offset
    if (avail >= 8) {
      const segmentCount = readUint32LE(first, this.offset) + 1
      if (segmentCount < 1 || segmentCount > 512) return null
      const headerSize = 4 + segmentCount * 4
      const paddedHeaderSize = (headerSize + 7) & ~7
      if (avail >= paddedHeaderSize) {
        let totalBodySize = 0
        for (let i = 0; i < segmentCount; i++) {
          totalBodySize += readUint32LE(first, this.offset + 4 + i * 4) * 8
        }
        return paddedHeaderSize + totalBodySize
      }
    }
    const countPeek = this.peek(4)
    if (!countPeek) return null
    const segmentCount = readUint32LE(countPeek, 0) + 1
    if (segmentCount < 1 || segmentCount > 512) return null
    const headerSize = 4 + segmentCount * 4
    const paddedHeaderSize = (headerSize + 7) & ~7
    const headerPeek = this.peek(paddedHeaderSize)
    if (!headerPeek) return null
    return getMessageSize(headerPeek)
  }

  // Peek at the first 'size' bytes without consuming
  peek(size: number): Uint8Array | null {
    if (this.totalLength < size) return null

    // Optimization: if the first chunk has enough data, return a subarray view
    if (this.chunks[0].length - this.offset >= size) {
      return this.chunks[0].subarray(this.offset, this.offset + size)
    }

    // Otherwise, we need to stitch chunks together
    const result = new Uint8Array(size)
    let copied = 0
    let currentChunkIdx = 0
    let currentOffset = this.offset

    while (copied < size) {
      const chunk = this.chunks[currentChunkIdx]
      const remaining = chunk.length - currentOffset
      const toCopy = Math.min(remaining, size - copied)

      result.set(chunk.subarray(currentOffset, currentOffset + toCopy), copied)

      copied += toCopy
      currentOffset += toCopy
      if (currentOffset === chunk.length) {
        currentChunkIdx++
        currentOffset = 0
      }
    }
    return result
  }

  // Consume 'size' bytes, returning them as a single Uint8Array
  read(size: number): Uint8Array | null {
    if (this.totalLength < size) return null

    // Optimization: if the first chunk has enough data
    if (this.chunks[0].length - this.offset >= size) {
      const result = this.chunks[0].subarray(this.offset, this.offset + size)
      this.offset += size
      this.totalLength -= size

      // Cleanup empty first chunk
      if (this.offset === this.chunks[0].length) {
        this.chunks.shift()
        this.offset = 0
      }
      return result
    }

    // Otherwise, stitch and consume
    const result = new Uint8Array(size)
    let copied = 0

    while (copied < size) {
      const chunk = this.chunks[0]
      const remaining = chunk.length - this.offset
      const toCopy = Math.min(remaining, size - copied)

      result.set(chunk.subarray(this.offset, this.offset + toCopy), copied)

      copied += toCopy
      this.offset += toCopy
      this.totalLength -= toCopy

      if (this.offset === chunk.length) {
        this.chunks.shift()
        this.offset = 0
      }
    }
    return result
  }
}

export async function forEachLogMessage(
  bytes: Uint8Array,
  onMessage: (msgBytes: Uint8Array, which: number) => void,
  shouldRead?: (which: number) => boolean,
  onSkip?: (which: number) => void,
): Promise<void> {
  if (bytes.byteLength === 0) return
  const buffer = new ChunkBuffer()
  const drain = () => {
    while (true) {
      let msgSize: number | null
      let which = -1
      if (shouldRead) {
        if (!buffer.peekHeader()) break
        msgSize = buffer.peekSize
        which = buffer.peekWhich
      } else {
        msgSize = buffer.peekMessageSize()
      }
      if (!msgSize || buffer.length < msgSize) break
      if (shouldRead && which !== -1 && !shouldRead(which)) {
        buffer.skip(msgSize)
        onSkip?.(which)
        continue
      }
      const msgBytes = buffer.read(msgSize)
      if (!msgBytes) throw new Error('Unexpected buffer underflow')
      onMessage(msgBytes, which)
    }
  }

  const isBz2 = bytes.byteLength >= 3 && bytes[0] === BZ2_MAGIC[0] && bytes[1] === BZ2_MAGIC[1] && bytes[2] === BZ2_MAGIC[2]
  if (isBz2) {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(createBz2Decompressor())
    const reader = stream.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (value) {
          buffer.add(value)
          drain()
        }
        if (done) break
      }
    } finally {
      reader.releaseLock()
    }
    return
  }

  const isZstd = bytes.byteLength >= 4 && bytes[0] === ZSTD_MAGIC[0] && bytes[1] === ZSTD_MAGIC[1] && bytes[2] === ZSTD_MAGIC[2] && bytes[3] === ZSTD_MAGIC[3]
  if (isZstd) {
    let truncated: Error | undefined
    const decompressor = new Decompress((chunk) => {
      buffer.add(chunk)
      drain()
    })
    try {
      decompressor.push(bytes, true)
    } catch (error) {
      if (!(error instanceof Error) || (error as Error & { code?: number }).code !== 5) throw error
      truncated = error
    }
    drain()
    if (truncated) throw truncated
    return
  }

  buffer.add(bytes)
  drain()
}

export async function forEachLogEvent(
  bytes: Uint8Array,
  onEvent: (event: Log.Event) => void,
  shouldRead?: (which: number) => boolean,
  onSkip?: (which: number) => void,
): Promise<void> {
  await forEachLogMessage(
    bytes,
    (msgBytes) => {
      const message = new capnp.Message(msgBytes, false)
      onEvent(message.getRoot(Log.Event))
    },
    shouldRead,
    onSkip,
  )
}

export async function* LogReader<T = any>(
  stream: ReadableStream<Uint8Array>,
  project: (event: Log.Event) => T | undefined = toJSON,
  shouldRead?: (which: number) => boolean,
): AsyncGenerator<T, void, unknown> {
  let truncated: Error | undefined
  stream = await getSmartLogStream(stream, (error) => {
    truncated = error
  })
  const reader = stream.getReader()
  const buffer = new ChunkBuffer()

  try {
    while (true) {
      // Read loop
      const { done, value } = await reader.read()
      if (value) buffer.add(value)

      // Process loop
      while (true) {
        let msgSize: number | null
        let which = -1
        if (shouldRead) {
          if (!buffer.peekHeader()) break
          msgSize = buffer.peekSize
          which = buffer.peekWhich
        } else {
          msgSize = buffer.peekMessageSize()
        }
        if (!msgSize || buffer.length < msgSize) break

        if (shouldRead && which !== -1 && !shouldRead(which)) {
          buffer.skip(msgSize)
          continue
        }

        // We have the full message!
        const msgBytes = buffer.read(msgSize)
        if (!msgBytes) throw new Error('Unexpected buffer underflow') // Should not happen due to check above

        const message = new capnp.Message(msgBytes, false)
        const event = message.getRoot(Log.Event)
        const value = project(event)
        if (value !== undefined) yield value
      }

      if (done) break
    }
    if (truncated) throw truncated
  } finally {
    reader.releaseLock()
  }
}
