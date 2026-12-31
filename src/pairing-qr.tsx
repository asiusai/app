import scannerWasm from 'zxing-wasm/reader/zxing_reader.wasm?url'
import QRCode from 'qrcode'
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button, IconButton } from './ui.tsx'
import { blankPoster } from './blank-poster.ts'

export const QRScanner = ({ onUrl, caption = 'Scan the QR code' }: { onUrl: (url: string) => boolean; caption?: string }) => {
  const videoRef = useRef<HTMLVideoElement>(null)
  const onUrlRef = useRef(onUrl)
  onUrlRef.current = onUrl
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry camera permission after a user action
  useEffect(() => {
    let disposed = false
    let stream: MediaStream | undefined
    let frame = 0
    const stop = () => {
      disposed = true
      cancelAnimationFrame(frame)
      stream?.getTracks().forEach((track) => track.stop())
      if (videoRef.current) videoRef.current.srcObject = null
    }
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use a camera. Open this page on your paired phone.')
        const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader')
        if (disposed) return
        await prepareZXingModule({ overrides: { locateFile: () => scannerWasm }, fireImmediately: true })
        if (disposed) return
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
        if (disposed || !videoRef.current) return stop()
        const video = videoRef.current
        video.srcObject = stream
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) throw new Error('This browser cannot read camera frames.')
        await video.play()
        let lastScan = -Infinity
        const scan = async (now: number) => {
          if (disposed) return
          try {
            // Keep full camera resolution without decoding every display frame.
            if (now - lastScan < 125 || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
              frame = requestAnimationFrame(scan)
              return
            }
            lastScan = now
            if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
              canvas.width = video.videoWidth
              canvas.height = video.videoHeight
            }
            context.drawImage(video, 0, 0)
            const codes = await readBarcodes(context.getImageData(0, 0, canvas.width, canvas.height), { formats: ['QRCode'], textMode: 'Plain' })
            if (disposed) return
            const value = codes[0]?.text
            if (value) {
              if (onUrlRef.current(value)) return stop()
              setError('This is not the QR code for this step. Try another code.')
            }
          } catch (failure) {
            if (disposed) return
            stop()
            setError(failure instanceof Error ? failure.message : 'Could not scan the QR code.')
            return
          }
          if (!disposed) frame = requestAnimationFrame(scan)
        }
        if (!disposed) frame = requestAnimationFrame(scan)
      } catch (failure) {
        if (disposed) return
        stop()
        const name = failure instanceof Error ? failure.name : ''
        setError(name === 'NotAllowedError' ? 'Allow camera access to scan the QR code.' : name === 'NotFoundError' ? 'No camera found on this device.' : failure instanceof Error ? failure.message : 'Could not open the camera.')
      }
    }
    setError('')
    void start()
    return stop
  }, [attempt])
  return (
    <div className="grid gap-3">
      <div className="relative aspect-square max-h-[min(48svh,24rem)] overflow-hidden rounded-2xl bg-black">
        <video ref={videoRef} muted playsInline poster={blankPoster} className="h-full w-full object-cover" />
        <div className="pointer-events-none absolute inset-0 grid place-items-center pb-9">
          <div className="size-[58%] rounded-xl border-2 border-white/80" />
        </div>
        <span className="absolute bottom-2.5 left-1/2 max-w-[calc(100%-24px)] -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-center text-xs leading-tight text-white">{caption}</span>
      </div>
      {error ? (
        <div role="alert" className="text-sm text-red-400">
          <p>{error}</p>
          <Button variant="secondary" className="mt-2" onClick={() => setAttempt((value) => value + 1)}>
            Try camera again
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** Copies a link without showing it: a check and a short note confirm the copy. */
export const CopyLinkButton = ({ url }: { url: string }) => {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(url)
      setStatus('copied')
    } catch {
      setStatus('error')
    }
    timer.current = setTimeout(() => setStatus('idle'), 2000)
  }
  return (
    <span className="relative flex items-center">
      <span role="status" className="copy-link-status" data-tone={status === 'error' ? 'error' : undefined} data-visible={status !== 'idle' || undefined}>
        {status === 'copied' ? 'Copied' : status === 'error' ? 'Could not copy' : ''}
      </span>
      <IconButton label="Copy link" onClick={() => void copy()} className="copy-link-button" data-copied={status === 'copied' || undefined}>
        {status === 'copied' ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
      </IconButton>
    </span>
  )
}

export const PairingQRCode = ({ url }: { url: string }) => {
  const [dataUrl, setDataUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    setDataUrl('')
    setFailed(false)
    void QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 4, width: 400 })
      .then((value) => {
        if (alive) setDataUrl(value)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [url])
  return (
    <div className="grid justify-items-center">
      <div className="grid aspect-square w-full max-w-72 place-items-center overflow-hidden rounded-xl bg-white">
        {dataUrl ? <img className="size-full" src={dataUrl} alt="Pairing QR code" /> : <span className="p-4 text-sm text-[var(--sheet-dim)]">{failed ? 'Could not create QR code. Reload and try again.' : 'Creating QR code...'}</span>}
      </div>
    </div>
  )
}
