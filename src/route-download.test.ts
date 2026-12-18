import { expect, test } from 'bun:test'
import { Input, BlobSource, MP4, EncodedPacketSink } from 'mediabunny'
import { unzipSync } from 'fflate'
import { downloadRouteGroup, joinRouteVideos } from './route-download.ts'
import { segmentUploadState, type RouteBrowserFile } from './route-files.tsx'

const file = (segment: number, name: string, uploaded = true) => ({ path: `routes/00000001--test/${segment}/${name}`, segment, name, size: 3, storage: uploaded ? { uploadedAt: 1 } : undefined }) as RouteBrowserFile

test('segment states require both previews or all files', () => {
  expect(segmentUploadState([file(0, 'qcamera.mp4'), file(0, 'qlog.zst', false)])).toBe('empty')
  expect(segmentUploadState([file(0, 'qcamera.mp4'), file(0, 'qlog.zst'), file(0, 'rlog.zst', false)])).toBe('preview')
  expect(segmentUploadState([file(0, 'qcamera.mp4'), file(0, 'qlog.zst')])).toBe('complete')
})

test('ALL logs retain original segment contents and filenames', async () => {
  const blob = await downloadRouteGroup([file(1, 'qlog.zst'), file(0, 'qlog.zst')], async (f) => new Blob([new Uint8Array([f.segment, 2, 3])]), new AbortController().signal)
  const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  expect(Object.keys(entries)).toEqual(['00000001--test-0-qlog.zst', '00000001--test-1-qlog.zst'])
  expect([...entries['00000001--test-1-qlog.zst']]).toEqual([1, 2, 3])
})

test('joined MP4 retains every encoded packet across the segment boundary', async () => {
  // A stored video without its index box is what downloadStorageVideo returns: the init segment and the fragments.
  const stored = new Uint8Array(await Bun.file(new URL('../public/demo/recordings/00000001--0d3e0d3e0d/files/0/qcamera.mp4', import.meta.url)).arrayBuffer())
  const blob = new Blob([stored.subarray(new DataView(stored.buffer).getUint32(0))])
  const joined = await joinRouteVideos([async () => blob, async () => blob], new AbortController().signal)
  const source = new Input({ source: new BlobSource(blob), formats: [MP4] })
  const result = new Input({ source: new BlobSource(joined), formats: [MP4] })
  try {
    const hashes = async (input: Input) => {
      const track = (await input.getPrimaryVideoTrack())!
      const values: string[] = []
      for await (const packet of new EncodedPacketSink(track).packets()) values.push(new Bun.CryptoHasher('sha256').update(packet.data).digest('hex'))
      return values
    }
    const original = await hashes(source)
    expect(await hashes(result)).toEqual([...original, ...original])
    expect(await result.computeDuration()).toBeCloseTo(2 * (await source.computeDuration()), 1)
  } finally {
    source.dispose()
    result.dispose()
  }
})
