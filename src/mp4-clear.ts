// Reverse the device's signed CENC-AES-CTR packaging. Keep box lengths intact
// so sample offsets remain valid; unused encryption boxes become free space.
type Box = { type: string; start: number; payload: number; end: number }
const invalid = () => new Error('Unsupported or damaged encrypted MP4 metadata.')
function reader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))
  const type = (box: Box, value: string) => bytes.set(new TextEncoder().encode(value), box.start + 4)
  const boxes = (start = 0, end = bytes.length): Box[] => {
    const result: Box[] = []
    while (start < end) {
      if (start + 8 > end) throw invalid()
      let size = view.getUint32(start),
        header = 8
      if (size === 1) {
        if (start + 16 > end) throw invalid()
        size = Number(view.getBigUint64(start + 8))
        header = 16
      }
      if (size === 0) size = end - start
      if (!Number.isSafeInteger(size) || size < header || start + size > end) throw invalid()
      result.push({ type: text(start + 4, 4), start, payload: start + header, end: start + size })
      start += size
    }
    return result
  }
  const child = (parent: Box, name: string) => {
    const box = boxes(parent.payload, parent.end).find((box) => box.type === name)
    if (!box) throw invalid()
    return box
  }
  return { view, text, type, boxes, child }
}

export function clearMp4Init(encrypted: Uint8Array) {
  const bytes = encrypted.slice()
  const { boxes, type, text, child, view } = reader(bytes)
  const walk = (start: number, end: number, depth = 0) => {
    if (depth > 12) throw invalid()
    for (const box of boxes(start, end)) {
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(box.type)) walk(box.payload, box.end, depth + 1)
      if (box.type === 'pssh') type(box, 'free')
      if (box.type !== 'stsd') continue
      const entries = boxes(box.payload + 8, box.end)
      if (view.getUint32(box.payload + 4) !== entries.length) throw invalid()
      for (const entry of entries) {
        if (!['encv', 'enca'].includes(entry.type)) continue
        const audioVersion = entry.type === 'enca' ? view.getUint16(entry.payload + 8) : 0
        if (audioVersion > 1) throw invalid()
        const children = boxes(entry.payload + (entry.type === 'encv' ? 78 : 28 + (audioVersion === 1 ? 16 : 0)), entry.end)
        const sinf = children.find((box) => box.type === 'sinf')
        if (!sinf) throw invalid()
        const original = child(sinf, 'frma'),
          scheme = child(sinf, 'schm'),
          tenc = child(child(sinf, 'schi'), 'tenc')
        if (text(scheme.payload + 4, 4) !== 'cenc' || bytes[tenc.payload] !== 0 || bytes[tenc.payload + 7] !== 16) throw invalid()
        type(entry, text(original.payload, 4))
        type(sinf, 'free')
      }
    }
  }
  walk(0, bytes.length)
  return bytes
}

export async function clearMp4Fragment(encrypted: Uint8Array, key: CryptoKey, fileOffset: number, signal: AbortSignal) {
  const bytes = encrypted.slice()
  const { view, boxes, child, type } = reader(bytes)
  const flags = (box: Box) => view.getUint32(box.payload) & 0xffffff
  const top = boxes()
  const mdats = top.filter((box) => box.type === 'mdat')
  // Parse and check every sample first. Samples cover disjoint ranges, so they then decrypt in parallel.
  const samples: { iv: Uint8Array<ArrayBuffer>; ranges: { start: number; size: number }[] }[] = []
  const unused: Box[] = []
  for (const moof of top.filter((box) => box.type === 'moof')) {
    for (const traf of boxes(moof.payload, moof.end).filter((box) => box.type === 'traf')) {
      const children = boxes(traf.payload, traf.end),
        tfhd = child(traf, 'tfhd'),
        senc = child(traf, 'senc')
      const tf = flags(tfhd),
        sf = flags(senc)
      if (sf !== 0 && sf !== 2) throw invalid()
      let cursor = tfhd.payload + 8
      let base = moof.start
      if (tf & 1) {
        base = Number(view.getBigUint64(cursor)) - fileOffset
        cursor += 8
      } else if (!(tf & 0x20000)) throw invalid()
      if (tf & 2) cursor += 4
      if (tf & 8) cursor += 4
      const defaultSize = tf & 16 ? view.getUint32(cursor) : undefined
      let previousEnd: number | undefined
      let aux = senc.payload + 8,
        count = 0
      const declaredCount = view.getUint32(senc.payload + 4)
      for (const trun of children.filter((box) => box.type === 'trun')) {
        const f = flags(trun),
          sampleCount = view.getUint32(trun.payload + 4)
        if (sampleCount > declaredCount - count) throw invalid()
        let at = trun.payload + 8
        let offset = previousEnd
        if (f & 1) {
          offset = base + view.getInt32(at)
          at += 4
        }
        if (offset === undefined) throw invalid()
        if (f & 4) at += 4
        for (let index = 0; index < sampleCount; index++) {
          signal.throwIfAborted()
          if (f & 0x100) at += 4
          const size = f & 0x200 ? view.getUint32(at) : defaultSize
          if (f & 0x200) at += 4
          if (f & 0x400) at += 4
          if (f & 0x800) at += 4
          if (size === undefined || !mdats.some((mdat) => offset! >= mdat.payload && offset! + size <= mdat.end) || aux + 16 > senc.end || at > trun.end) throw invalid()
          const iv = bytes.slice(aux, aux + 16)
          aux += 16
          const ranges: { start: number; size: number }[] = []
          if (sf & 2) {
            if (aux + 2 > senc.end) throw invalid()
            const subsamples = view.getUint16(aux)
            aux += 2
            let sampleOffset = offset
            for (let sub = 0; sub < subsamples; sub++) {
              if (aux + 6 > senc.end) throw invalid()
              sampleOffset += view.getUint16(aux)
              const length = view.getUint32(aux + 2)
              aux += 6
              if (sampleOffset + length > offset + size) throw invalid()
              if (length) ranges.push({ start: sampleOffset, size: length })
              sampleOffset += length
            }
            if (sampleOffset !== offset + size) throw invalid()
          } else if (size) ranges.push({ start: offset, size })
          if (ranges.length) samples.push({ iv, ranges })
          offset += size
          count++
        }
        if (at !== trun.end) throw invalid()
        previousEnd = offset
      }
      if (count !== declaredCount || aux !== senc.end) throw invalid()
      for (const box of children) if (['senc', 'saio', 'saiz'].includes(box.type)) unused.push(box)
    }
  }
  signal.throwIfAborted()
  // WebCrypto copies its input when called, so every sample reads ciphertext before any write.
  const cleared = await Promise.all(
    samples.map(({ iv, ranges }) => {
      let ciphertext: Uint8Array<ArrayBuffer>
      if (ranges.length === 1) ciphertext = bytes.subarray(ranges[0].start, ranges[0].start + ranges[0].size)
      else {
        ciphertext = new Uint8Array(ranges.reduce((sum, range) => sum + range.size, 0))
        let joined = 0
        for (const range of ranges) {
          ciphertext.set(bytes.subarray(range.start, range.start + range.size), joined)
          joined += range.size
        }
      }
      return crypto.subtle.decrypt({ name: 'AES-CTR', counter: iv, length: 128 }, key, ciphertext)
    }),
  )
  signal.throwIfAborted()
  samples.forEach(({ ranges }, index) => {
    const clear = new Uint8Array(cleared[index])
    let joined = 0
    for (const range of ranges) {
      bytes.set(clear.subarray(joined, joined + range.size), range.start)
      joined += range.size
    }
  })
  for (const box of unused) type(box, 'free')
  return bytes
}
