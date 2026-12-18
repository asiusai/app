import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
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

export const BrowserSsh = ({ client, disabled, devicePublicKey, busy, terminalEnabled, colorScheme = 'dark' }: BrowserSshProps) => {
  const blocked = !!busy && !terminalEnabled
  const terminalRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<FitAddon | undefined>(undefined)
  const termRef = useRef<Terminal | undefined>(undefined)
  const cleanupRef = useRef<(() => void) | undefined>(undefined)
  const autoConnectedRef = useRef<string | undefined>(undefined)
  const [status, setStatus] = useState('disconnected')
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      theme: colorScheme === 'light' ? { background: '#f4f4f5', foreground: '#18181b', cursor: '#2563eb', selectionBackground: '#93c5fd66' } : { background: '#09090b', foreground: '#f4f4f5', cursor: '#22c55e' },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    termRef.current = terminal
    fitRef.current = fit
    if (terminalRef.current) {
      terminal.open(terminalRef.current)
      fit.fit()
    }

    const resize = () => fit.fit()
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      cleanupRef.current?.()
      terminal.dispose()
    }
  }, [colorScheme])

  const disconnect = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = undefined
    setConnected(false)
    setStatus('disconnected')
  }, [])

  const connect = useCallback(async () => {
    const term = termRef.current
    if (!term) return
    if (disabled || blocked) {
      setStatus(disabled ? 'select an online device first' : busyMessage(busy!))
      return
    }
    const terminal = term
    disconnect()
    terminal.reset()
    terminal.writeln('Opening encrypted device terminal...')
    setStatus('opening')

    try {
      if (!devicePublicKey) throw new Error('select a device first')
      const sessionId = crypto.randomUUID().replaceAll('-', '')
      const deviceKey = devicePublicKey
      const stream = new ByteStream(sessionId, TERMINAL_STREAM, async (payload) => {
        if (!(await client.sendEvent(deviceKey, 'terminal', payload))) throw new Error('terminal transport disconnected')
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
          terminal.write(data, () => stream.consumed(data.length))
        } else if (message.action === 'ack') stream.acknowledged(message.bytes)
        else if (message.action === 'error') {
          const error = new Error(message.error || 'terminal error')
          rejectOpened?.(error)
          terminal.writeln(`\r\n${error.message}`)
          setStatus(error.message)
          setConnected(false)
          cleanupSession?.(false)
        } else if (message.action === 'close') {
          terminal.writeln('\r\nTerminal closed.')
          setStatus('closed')
          setConnected(false)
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
      if (!sent) throw new Error('Device transport is not connected')
      const timer = setTimeout(() => rejectOpened?.(new Error('terminal open timed out')), 10000)
      await opened.finally(() => clearTimeout(timer))

      inputDispose = terminal.onData((data) => {
        writeChain = writeChain.then(() => stream.write(new TextEncoder().encode(data)))
        writeChain.catch((error) => {
          terminal.writeln(`\r\n${error instanceof Error ? error.message : String(error)}`)
          cleanup(false)
          setConnected(false)
          setStatus('disconnected')
        })
      })
      resizeDispose = terminal.onResize(({ cols, rows }) => {
        void client.sendEvent(devicePublicKey, 'terminal', { action: 'resize', sessionId, cols, rows })
      })
      setConnected(true)
      setStatus('connected')
    } catch (error) {
      cleanupRef.current?.()
      cleanupRef.current = undefined
      setConnected(false)
      const message = error instanceof Error ? error.message : String(error)
      setStatus(message)
      term.writeln(`\r\n${message}`)
    }
  }, [client, devicePublicKey, disabled, disconnect, blocked, busy])

  useEffect(() => {
    if (blocked && connected) {
      cleanupRef.current?.()
      cleanupRef.current = undefined
      setConnected(false)
      setStatus(busyMessage(busy!))
    }
  }, [blocked, connected, busy])

  useEffect(() => {
    if (!devicePublicKey || disabled || blocked) return
    if (autoConnectedRef.current === devicePublicKey) return
    autoConnectedRef.current = devicePublicKey
    void connect()
  }, [devicePublicKey, disabled, blocked, connect])

  return (
    <section className={`relative -mx-4 -my-4 overflow-hidden bg-[var(--sheet-bg)]`}>
      <div ref={terminalRef} className="h-[calc(100svh-8rem)] min-h-[28rem] p-3" />
      {!connected ? (
        <div className={`absolute inset-0 grid place-items-center bg-[var(--sheet-bg)]`}>
          <Button variant="primary" className="min-w-40 px-8" onClick={() => void connect()} disabled={disabled || blocked || status === 'opening'}>
            {status === 'opening' ? 'Connecting…' : 'Connect'}
          </Button>
          {status !== 'disconnected' || blocked ? <p className="max-w-sm px-4 text-center text-sm text-[var(--sheet-muted)]">{blocked ? busyMessage(busy!) : status}</p> : null}
        </div>
      ) : null}
    </section>
  )
}
