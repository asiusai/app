import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { LoaderCircle, RotateCw } from 'lucide-react'
import { fromBase64 } from './base64'
import { ByteStream, TERMINAL_STREAM } from './device/byte-stream.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from './app-client.ts'
import { Button } from './ui.tsx'
import { busyMessage } from './device-errors.ts'

type BrowserSshProps = {
  client: AppClient
  disabled?: boolean
  devicePublicKey?: string
  colorScheme?: 'light' | 'dark'
  /** Busy reason the device reports. The device refuses new terminal sessions while busy. */
  busy?: string
  terminalEnabled?: boolean
}

/** A "terminal" byte stream message (device/byte-stream.ts). Remote SSH uses the same stream. */
type TerminalEvent = {
  action?: 'opened' | 'data' | 'ack' | 'close' | 'error'
  sessionId?: string
  data?: string
  bytes?: number
  error?: string
}

type TerminalState = 'opening' | 'connected' | 'closed' | 'error'

const terminalTheme = (colorScheme: 'light' | 'dark') =>
  colorScheme === 'light' ? { background: '#f4f4f5', foreground: '#18181b', cursor: '#2563eb', selectionBackground: '#93c5fd66' } : { background: '#09090b', foreground: '#f4f4f5', cursor: '#22c55e' }

export const BrowserSsh = ({ client, disabled, devicePublicKey, busy, terminalEnabled, colorScheme = 'dark' }: BrowserSshProps) => {
  const blocked = !!busy && !terminalEnabled
  const terminalRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<FitAddon | undefined>(undefined)
  const termRef = useRef<Terminal | undefined>(undefined)
  const cleanupRef = useRef<(() => void) | undefined>(undefined)
  const autoConnectedRef = useRef<string | undefined>(undefined)
  const [state, setState] = useState<TerminalState>('opening')
  const [errorMessage, setErrorMessage] = useState('')
  const [hasOutput, setHasOutput] = useState(false)

  // Mount xterm once; theme updates apply in place without tearing down the session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme is synced in the effect below
  useEffect(() => {
    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      theme: terminalTheme(colorScheme),
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    termRef.current = terminal
    fitRef.current = fit
    const host = terminalRef.current
    if (host) {
      terminal.open(host)
      fit.fit()
    }

    const resize = () => {
      try {
        fit.fit()
      } catch {
        // Ignore fit while hidden or zero-sized.
      }
    }
    const observer = host ? new ResizeObserver(resize) : undefined
    if (host) observer?.observe(host)
    window.addEventListener('resize', resize)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      cleanupRef.current?.()
      cleanupRef.current = undefined
      terminal.dispose()
      termRef.current = undefined
      fitRef.current = undefined
    }
  }, [])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = terminalTheme(colorScheme)
  }, [colorScheme])

  const connect = useCallback(async () => {
    const terminal = termRef.current
    if (!terminal) return
    if (disabled || blocked || !devicePublicKey) return

    cleanupRef.current?.()
    cleanupRef.current = undefined
    terminal.reset()
    try {
      fitRef.current?.fit()
    } catch {}
    setState('opening')
    setErrorMessage('')
    setHasOutput(false)

    try {
      const sessionId = crypto.randomUUID().replaceAll('-', '')
      const deviceKey = devicePublicKey
      const stream = new ByteStream(sessionId, TERMINAL_STREAM, async (payload) => {
        if (!(await client.sendEvent(deviceKey, 'terminal', payload))) throw new Error('Terminal transport disconnected')
      })
      let inputDispose: { dispose: () => void } | undefined
      let resizeDispose: { dispose: () => void } | undefined
      let cleanupSession: ((notify?: boolean) => void) | undefined
      let cleaned = false
      let writeChain = Promise.resolve()
      let resolveOpened: (() => void) | undefined
      let rejectOpened: ((error: Error) => void) | undefined
      const opened = new Promise<void>((resolve, reject) => {
        resolveOpened = resolve
        rejectOpened = reject
      })
      const unsubscribe = client.subscribeEvents((name, payload, from) => {
        if (name !== 'terminal' || from !== devicePublicKey || !payload || typeof payload !== 'object') return
        const message = payload as TerminalEvent
        if (message.sessionId !== sessionId) return
        if (message.action === 'opened') resolveOpened?.()
        else if (message.action === 'data' && message.data) {
          const data = fromBase64(message.data)
          setHasOutput(true)
          terminal.write(data, () => stream.consumed(data.length))
        } else if (message.action === 'ack') stream.acknowledged(message.bytes)
        else if (message.action === 'error') {
          const error = new Error(message.error || 'Terminal error')
          rejectOpened?.(error)
          setErrorMessage(error.message)
          setState('error')
          cleanupSession?.(false)
        } else if (message.action === 'close') {
          setErrorMessage('')
          setState('closed')
          cleanupSession?.(false)
        }
      })
      const cleanup = (notify = true) => {
        if (cleaned) return
        cleaned = true
        stream.close()
        inputDispose?.dispose()
        resizeDispose?.dispose()
        unsubscribe()
        if (notify) void client.sendEvent(devicePublicKey, 'terminal', { action: 'close', sessionId })
      }
      cleanupSession = cleanup
      cleanupRef.current = cleanup

      const sent = await client.sendEvent(devicePublicKey, 'terminal', { action: 'open', sessionId, cols: terminal.cols || 80, rows: terminal.rows || 24 })
      if (!sent) throw new Error('Device is not connected')
      const timer = setTimeout(() => rejectOpened?.(new Error('Terminal timed out')), 10000)
      await opened.finally(() => clearTimeout(timer))

      inputDispose = terminal.onData((data) => {
        writeChain = writeChain.then(() => stream.write(new TextEncoder().encode(data)))
        writeChain.catch((error) => {
          cleanup(false)
          setErrorMessage(error instanceof Error ? error.message : String(error))
          setState('error')
        })
      })
      resizeDispose = terminal.onResize(({ cols, rows }) => {
        void client.sendEvent(devicePublicKey, 'terminal', { action: 'resize', sessionId, cols, rows })
      })
      setState('connected')
      terminal.focus()
    } catch (error) {
      cleanupRef.current?.()
      cleanupRef.current = undefined
      setErrorMessage(error instanceof Error ? error.message : String(error))
      setState('error')
    }
  }, [client, devicePublicKey, disabled, blocked])

  useEffect(() => {
    if (!blocked || state !== 'connected') return
    cleanupRef.current?.()
    cleanupRef.current = undefined
    setState('closed')
  }, [blocked, state])

  useEffect(() => {
    if (!devicePublicKey || disabled || blocked) return
    if (autoConnectedRef.current === devicePublicKey) return
    autoConnectedRef.current = devicePublicKey
    void connect()
  }, [devicePublicKey, disabled, blocked, connect])

  const unavailableMessage = blocked ? busyMessage(busy!) : disabled ? 'Connect to the device to open a terminal.' : ''
  const showBanner = !unavailableMessage && (state === 'closed' || state === 'error')

  return (
    <section className="relative -mx-4 -my-4 flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--sheet-bg)]">
      <div ref={terminalRef} className={`min-h-[24rem] flex-1 p-3 transition-opacity duration-150 ${unavailableMessage || (state === 'opening' && !hasOutput) ? 'opacity-0' : 'opacity-100'}`} />
      {unavailableMessage ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-[var(--sheet-muted)]" role="status">
          {unavailableMessage}
        </div>
      ) : state === 'opening' && !hasOutput ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm text-[var(--sheet-muted)]" role="status">
          <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
          Opening terminal…
        </div>
      ) : null}
      {showBanner ? (
        <div className="flex items-center justify-between gap-3 border-t border-[var(--sheet-border)] bg-[var(--sheet-panel)] px-4 py-2.5 text-sm">
          <span className={state === 'error' ? 'text-[var(--sheet-danger-text)]' : 'text-[var(--sheet-muted)]'} role={state === 'error' ? 'alert' : 'status'}>
            {state === 'error' ? errorMessage || 'Terminal disconnected.' : 'Terminal session ended.'}
          </span>
          <Button variant="secondary" className="min-h-9 shrink-0 px-3 text-sm" onClick={() => void connect()}>
            <RotateCw size={14} aria-hidden="true" />
            Reconnect
          </Button>
        </div>
      ) : null}
    </section>
  )
}
