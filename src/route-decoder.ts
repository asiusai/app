export type HevcDecoderPreference = 'software' | 'auto'
export type PlaybackDecoder = { codec: string; mode: 'software' | 'browser'; reason?: string }

export function recordingCodec(codec: string) {
  if (/^(hvc1|hev1)(\.|$)/i.test(codec)) return 'HEVC'
  if (/^(avc1|avc3)(\.|$)/i.test(codec)) return 'H.264'
  return codec
}

export function useSoftwareHevc(codec: string, nativeSupported: boolean, preference: HevcDecoderPreference = 'auto') {
  return recordingCodec(codec) === 'HEVC' && (preference === 'software' || !nativeSupported)
}

// iPhone Safari exposes ManagedMediaSource without MediaSource.
export function playbackMediaSource(scope: { MediaSource?: typeof MediaSource; ManagedMediaSource?: typeof MediaSource } = globalThis) {
  const source = scope.MediaSource ?? scope.ManagedMediaSource
  if (!source) throw new Error('This browser does not support recording playback. Update your browser or app.')
  return source
}
