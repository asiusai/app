import { useEffect, useRef, useState } from 'react'
import { Pause, Radio } from 'lucide-react'
import type { AppClient } from './app-client.ts'
import { CabanaConnection } from './cabana-connection.ts'
import { CanPanels } from './can-panels.tsx'
import { freezeCanSnapshot, LiveCanData, type LiveCanSnapshot } from './live-can-data.ts'
import { canUseLocalVideo, LocalVideoConnection } from './local-video.ts'
import { Button } from './ui.tsx'
import { useCanDbc } from './use-can-dbc.ts'
import './live-cabana.css'

const emptySnapshot = (): LiveCanSnapshot => ({ messages: [], time: 0, count: 0, catalogVersion: 0 })

export default function LiveCabana({ client, device, connected, deviceConnected = connected, localVideo = false }: { client: AppClient; device: string; connected: boolean; deviceConnected?: boolean; localVideo?: boolean }) {
  const [snapshot, setSnapshot] = useState(emptySnapshot)
  const [paused, setPaused] = useState<LiveCanSnapshot>()
  const [open, setOpen] = useState(false)
  const [receiving, setReceiving] = useState(false)
  const [connectingStatus, setConnectingStatus] = useState('Connecting to CAN…')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [fingerprint, setFingerprint] = useState<string>()
  const [local, setLocal] = useState<LocalVideoConnection>()
  const latest = useRef(snapshot)
  const pausedRef = useRef(false)
  const dbc = useCanDbc(fingerprint)

  // The device hotspot starts only from the user's tap. Leaving Live Cabana releases it.
  useEffect(() => () => void local?.release(), [local])
  const startLocal = () => setLocal(new LocalVideoConnection(client, device))
  const streamReady = connected || local !== undefined

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a fresh stream with a new sequence and history.
  useEffect(() => {
    const data = new LiveCanData()
    latest.current = emptySnapshot()
    pausedRef.current = false
    setSnapshot(latest.current)
    setPaused(undefined)
    setError('')
    setOpen(false)
    setReceiving(false)
    setConnectingStatus(local ? 'Joining device Wi-Fi…' : 'Connecting to CAN…')
    setFingerprint(undefined)
    if (!streamReady) return
    let active = true
    let failed = false
    let receivedAt: number | undefined
    const connection = new CabanaConnection(
      client,
      device,
      (packet) => {
        data.receive(packet)
        receivedAt = performance.now()
      },
      (error) => {
        if (active) {
          failed = true
          setError(error.message)
          setReceiving(false)
        }
      },
      undefined,
      () => {
        if (active) setOpen(true)
      },
      (fingerprint) => {
        if (active) setFingerprint(fingerprint)
      },
      local,
      (message) => {
        if (active) setConnectingStatus(message)
      },
    )
    void connection.start()
    const timer = window.setInterval(() => {
      if (failed) return
      const idle = receivedAt === undefined ? Infinity : (performance.now() - receivedAt) / 1000
      latest.current = data.snapshot(data.time + (Number.isFinite(idle) ? idle : 0))
      if (!pausedRef.current) setSnapshot(latest.current)
      setReceiving(idle < 2 && latest.current.count > 0)
    }, 200)
    const stop = () => connection.stop()
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setRetry((value) => value + 1)
    }
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', restore)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', restore)
      connection.stop()
    }
  }, [client, device, streamReady, local, retry])

  const view = paused ?? snapshot
  const seek = (time: number) => {
    pausedRef.current = true
    setPaused((current) => ({ ...(current ?? freezeCanSnapshot(latest.current)), time }))
  }
  const togglePaused = () => {
    if (pausedRef.current) {
      pausedRef.current = false
      setPaused(undefined)
    } else {
      pausedRef.current = true
      setPaused(freezeCanSnapshot(latest.current))
    }
  }
  const available = streamReady && !error
  const status = error ? 'Disconnected' : !streamReady ? 'Offline' : paused ? 'Paused' : !open ? 'Connecting…' : receiving ? 'Live' : 'Waiting for CAN messages…'
  const showLocalAction = !streamReady && deviceConnected && localVideo && canUseLocalVideo(client, device)
  const retryStream = () => {
    if (local?.released) startLocal()
    else setRetry((value) => value + 1)
  }
  return (
    <div className="live-cabana">
      <div className="live-can-toolbar">
        <span role="status" className={receiving && !paused ? 'live-can-status' : undefined}>
          <Radio size={15} />
          {status}
        </span>
        {dbc?.dbc ? (
          <span className="live-can-dbc" title={`${dbc.dbc.name}.dbc`}>
            {dbc.dbc.name}.dbc
          </span>
        ) : null}
        <span className="live-can-history-label">Last 60 s</span>
        <button disabled={!view.count || !available} onClick={togglePaused}>
          {paused ? <Radio size={16} /> : <Pause size={16} />}
          {paused ? 'Resume live' : 'Pause'}
        </button>
      </div>
      <div className="live-can-grid">
        <CanPanels
          messages={view.messages}
          catalogVersion={view.catalogVersion}
          dbc={dbc?.dbc}
          time={view.time}
          ready={!!paused || (available && receiving)}
          onSeek={seek}
          loading={available && !open ? connectingStatus : undefined}
          error={error}
          onRetry={streamReady ? retryStream : undefined}
          notice={dbc?.error}
          empty={!streamReady ? 'Connect the device to the internet or use device Wi-Fi to view live CAN.' : open && !view.count ? 'Waiting for CAN messages…' : undefined}
          emptyAction={
            showLocalAction ? (
              <Button variant="primary" onClick={startLocal}>
                Use device Wi-Fi
              </Button>
            ) : undefined
          }
        />
      </div>
    </div>
  )
}
